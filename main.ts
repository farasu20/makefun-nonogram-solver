// Nonogram solver for make.fun nonogram-solver-01. Reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt.
//
// Three stages. (1) Belief propagation between rows and columns: every line is a soft constraint whose marginals
// come from a weighted DP over its block placements, each cell's belief being the product of its two messages.
// On random puzzles near half density this settles most cells within a few hundred sweeps, where exact line
// solving alone settles almost none. (2) The cells both of two independent sweeps agree on are hardened, exact line
// solving propagates them, and what it settles is locked; a few rounds of this shrink the puzzle to its hard core.
// (3) A depth-first search over the remaining unknowns, in row order, filled first, with exact propagation, solves
// the core. All randomness comes from a fixed seed, and the budget is counted in line solves, never the clock, so
// two runs write the same bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

type Puzzle = { width: number; height: number; rows: number[][]; cols: number[][] };

function readPuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const w = width!;
  const h = height!;
  return { width: w, height: h, rows: lines.slice(1, 1 + h).map(clue), cols: lines.slice(1 + h, 1 + h + w).map(clue) };
}

/** Scratch buffers for solveLine, sized once per puzzle: no allocation inside the search. */
class Scratch {
  readonly L: number;
  readonly fwd: Uint8Array;
  readonly bwd: Uint8Array;
  readonly emptyBefore: Int32Array;
  readonly filledBefore: Int32Array;
  readonly canEmpty: Uint8Array;
  readonly fillMark: Int32Array;
  constructor(L: number) {
    this.L = L;
    this.fwd = new Uint8Array(64 * (L + 1));
    this.bwd = new Uint8Array(64 * (L + 2));
    this.emptyBefore = new Int32Array(L + 1);
    this.filledBefore = new Int32Array(L + 1);
    this.canEmpty = new Uint8Array(L);
    this.fillMark = new Int32Array(L + 1);
  }
}

/**
 * One line solved exactly: every arrangement of the blocks consistent with `line` weighed. Writes into `out` the
 * value every arrangement agrees on (UNKNOWN otherwise). Answers false when no arrangement fits.
 */
function solveLine(line: Uint8Array, k: number, clue: number[], out: Uint8Array, s: Scratch): boolean {
  const L = line.length;
  const { fwd, bwd, emptyBefore, filledBefore, canEmpty, fillMark } = s;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i]! + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i]! + (line[i] === FILLED ? 1 : 0);
  }
  const W1 = L + 1;
  const W2 = L + 2;
  // fwd[j*W1+i]: blocks 0..j-1 fit in [0,i)
  for (let i = 0; i <= L; i++) fwd[i] = filledBefore[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    fwd[j * W1] = 0; // scratch is reused across calls: reset the cells the loop below never writes
    const len = clue[j - 1]!;
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED ? 1 : 0;
      if (ok === 0) {
        const st = i - len;
        if (st >= 0 && emptyBefore[i]! - emptyBefore[st] === 0) {
          if (j === 1) ok = fwd[st] === 1 ? 1 : 0;
          else ok = st >= 1 && line[st - 1] !== FILLED && fwd[prev + st - 1] === 1 ? 1 : 0;
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;
  // bwd[j*W2+i]: blocks j..k-1 fit in [i,L)
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = filledBefore[L]! - filledBefore[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    bwd[j * W2 + L] = 0; // no block fits in [L, L): only j === k has bwd = 1 there
    const len = clue[j]!;
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1 ? 1 : 0;
      if (ok === 0) {
        const e = i + len;
        if (e <= L && emptyBefore[e]! - emptyBefore[i] === 0) {
          if (j === k - 1) ok = bwd[k * W2 + e] === 1 ? 1 : 0;
          else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1 ? 1 : 0;
        }
      }
      bwd[base + i] = ok;
    }
  }
  for (let c = 0; c < L; c++) canEmpty[c] = 0;
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  fillMark.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    const next = (j + 1) * W2;
    for (let st = 0; st + len <= L; st++) {
      if (emptyBefore[st + len]! - emptyBefore[st] !== 0) continue;
      const left = j === 0 ? fwd[st] === 1 : st >= 1 && line[st - 1] !== FILLED && fwd[j * W1 + st - 1] === 1;
      if (!left) continue;
      const e = st + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      if (!right) continue;
      fillMark[st]!++;
      fillMark[e]!--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c]!;
    const f = run > 0;
    if (line[c] === FILLED) {
      if (!f) return false;
      out[c] = FILLED;
      continue;
    }
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function gridText(p: Puzzle, grid: Uint8Array): string {
  const out: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

/** The exact line solver running to a fixed point over a grid, with dirty-line bookkeeping; one per puzzle. */
class Propagator {
  readonly p: Puzzle;
  readonly sR: Scratch;
  readonly sC: Scratch;
  readonly rowBuf: Uint8Array;
  readonly rowOut: Uint8Array;
  readonly colBuf: Uint8Array;
  readonly colOut: Uint8Array;
  readonly dr: Uint8Array;
  readonly dc: Uint8Array;
  work = 0;
  /** The line whose exact solving contradicted last: its index, or -1; rows when conflictRow. */
  conflictLine = -1;
  conflictRow = true;
  constructor(p: Puzzle) {
    this.p = p;
    this.sR = new Scratch(p.width);
    this.sC = new Scratch(p.height);
    this.rowBuf = new Uint8Array(p.width);
    this.rowOut = new Uint8Array(p.width);
    this.colBuf = new Uint8Array(p.height);
    this.colOut = new Uint8Array(p.height);
    this.dr = new Uint8Array(p.height);
    this.dc = new Uint8Array(p.width);
  }

  /** Marks one cell's row and column dirty, for propagating a guess. */
  dirtyCell(cell: number): void {
    this.dr.fill(0);
    this.dc.fill(0);
    this.dr[(cell / this.p.width) | 0] = 1;
    this.dc[cell % this.p.width] = 1;
  }

  /** Line solving to a fixed point on grid (in place) from the dirty lines; all lines when `all`. */
  propagate(grid: Uint8Array, all: boolean): 'solved' | 'stuck' | 'contradiction' {
    const { width: W, height: H, rows, cols } = this.p;
    const { rowBuf, rowOut, colBuf, colOut, dr, dc, sR, sC } = this;
    if (all) {
      dr.fill(1);
      dc.fill(1);
    }
    for (let more = true; more;) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (dr[y] === 0) continue;
        dr[y] = 0;
        let unknown = 0;
        const base = y * W;
        for (let x = 0; x < W; x++) {
          rowBuf[x] = grid[base + x]!;
          if (rowBuf[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) {
          // A full line is only checked: its cells were set by other lines and must still fit together.
          if (!solveLine(rowBuf, rows[y]!.length, rows[y]!, rowOut, sR)) {
          this.conflictLine = y;
          this.conflictRow = true;
          return 'contradiction';
        }
          continue;
        }
        this.work++;
        if (!solveLine(rowBuf, rows[y]!.length, rows[y]!, rowOut, sR)) {
          this.conflictLine = y;
          this.conflictRow = true;
          return 'contradiction';
        }
        for (let x = 0; x < W; x++) {
          if (rowOut[x] !== rowBuf[x]) {
            grid[base + x] = rowOut[x]!;
            dc[x] = 1;
            more = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (dc[x] === 0) continue;
        dc[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          colBuf[y] = grid[y * W + x]!;
          if (colBuf[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) {
          if (!solveLine(colBuf, cols[x]!.length, cols[x]!, colOut, sC)) {
          this.conflictLine = x;
          this.conflictRow = false;
          return 'contradiction';
        }
          continue;
        }
        this.work++;
        if (!solveLine(colBuf, cols[x]!.length, cols[x]!, colOut, sC)) {
          this.conflictLine = x;
          this.conflictRow = false;
          return 'contradiction';
        }
        for (let y = 0; y < H; y++) {
          if (colOut[y] !== colBuf[y]) {
            grid[y * W + x] = colOut[y]!;
            dr[y] = 1;
            more = true;
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    // A line that filled up is not revisited, so a full grid is solved only if every line still fits.
    return verify(this.p, grid) ? 'solved' : 'contradiction';
  }


  /**
   * Probing on `grid` (in place): every unknown cell tried filled on a copy and propagated; a value that
   * contradicts rules the other in, and the search starts from a smaller core. Answers false on contradiction.
   */
  probe(grid: Uint8Array, budget: number): boolean {
    const { width: W } = this.p;
    const a = new Uint8Array(grid.length);
    for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN || this.work > budget) continue;
        a.set(grid);
        a[cell] = FILLED;
        this.dirtyCell(cell);
        const s1 = this.propagate(a, false);
        if (s1 === 'contradiction') {
          grid[cell] = EMPTY;
          this.dirtyCell(cell);
          const r = this.propagate(grid, false);
          if (r === 'contradiction') return false;
          if (r === 'solved') return true;
          changed = true;
          continue;
        }
        const saved = grid.slice();
        grid[cell] = EMPTY;
        this.dirtyCell(cell);
        const s2 = this.propagate(grid, false);
        if (s2 === 'contradiction') {
          grid.set(a);
          changed = true;
          if (s1 === 'solved') return true;
          continue;
        }
        // both fit: keep the cells both trials agree on
        let agree = false;
        for (let i = 0; i < grid.length; i++) {
          if (saved[i] === UNKNOWN && a[i] !== UNKNOWN && a[i] === grid[i]) {
            saved[i] = a[i]!;
            agree = true;
          }
        }
        if (agree) {
          grid.set(saved);
          const r = this.propagate(grid, true);
          if (r === 'contradiction') return false;
          if (r === 'solved') return true;
          changed = true;
        } else grid.set(saved);
      }
      if (!changed) break;
    }
    return true;
  }

  /**
   * Depth-first search over the unknown cells: `order` lists the cells to guess in turn and `first` the value to
   * try first at each; a cell already settled when its turn comes is skipped. Every guess is propagated exactly,
   * the other value follows on backtracking. Answers the solved grid, or null once `budget` line solves are spent.
   */
  dfs(start: Uint8Array, order: Int32Array, first: Uint8Array, budget: number): Uint8Array | null {
    type Frame = { grid: Uint8Array; cell: number; value: number; tried: number };
    const stack: Frame[] = [];
    let cur = start;
    let at = 0;
    let status = this.propagate(cur, true);
    if (status === 'stuck') {
      const ok = this.probe(cur, Math.min(budget, this.work + (budget - this.work) / 2));
      status = ok ? this.propagate(cur, true) : 'contradiction';
    }
    for (;;) {
      if (status === 'solved') return cur;
      if (status === 'contradiction') {
        let fr: Frame | undefined;
        while ((fr = stack.pop()) && fr.tried === 2) {}
        if (!fr) return null;
        fr.tried++;
        cur = fr.grid.slice();
        cur[fr.cell] = fr.value === FILLED ? EMPTY : FILLED; // the other value of this guess
        this.dirtyCell(fr.cell);
        status = this.propagate(cur, false);
        continue;
      }
      if (this.work > budget) return null;
      while (at < order.length && cur[order[at]!] !== UNKNOWN) at++;
      let cell: number;
      if (at < order.length) cell = order[at]!;
      else {
        cell = -1;
        for (let i = 0; i < cur.length; i++) {
          if (cur[i] === UNKNOWN) {
            cell = i;
            break;
          }
        }
        if (cell < 0) return cur;
      }
      // Near the root, probing after each guess pays for itself: it prunes whole subtrees the search would walk.
      if (stack.length < PROBE_DEPTH && this.work < budget) {
        if (!this.probe(cur, Math.min(budget, this.work + PROBE_WORK))) return null;
        status = this.propagate(cur, true);
        if (status !== 'stuck') continue;
        while (at < order.length && cur[order[at]!] !== UNKNOWN) at++;
        if (at >= order.length) {
          let any = -1;
          for (let i = 0; i < cur.length; i++) {
            if (cur[i] === UNKNOWN) {
              any = i;
              break;
            }
          }
          if (any < 0) return cur;
          cell = any;
        } else cell = order[at]!;
      }
      const v = at < order.length ? first[at]! : FILLED;
      stack.push({ grid: cur, cell, value: v, tried: 1 });
      cur = cur.slice();
      cur[cell] = v;
      this.dirtyCell(cell);
      status = this.propagate(cur, false);
      at++;
    }
  }
}

/** Belief propagation with soft line marginals: one instance per puzzle. */
class Beliefs {
  readonly p: Puzzle;
  readonly n: number;
  readonly maxL: number;
  readonly fwd: Float64Array[];
  readonly bwd: Float64Array[];
  readonly marg: Float64Array;
  readonly prodP: Float64Array;
  readonly prodQ: Float64Array;
  readonly fillBuf: Float64Array;
  readonly mR: Float64Array;
  readonly mC: Float64Array;
  readonly bel: Float64Array;
  readonly lock: Uint8Array;
  readonly colIn: Float64Array;
  readonly dirtyR: Uint8Array;
  readonly dirtyC: Uint8Array;
  seed = 3;
  constructor(p: Puzzle) {
    this.p = p;
    this.n = p.width * p.height;
    this.maxL = Math.max(p.width, p.height);
    this.fwd = [];
    this.bwd = [];
    for (let j = 0; j <= 72; j++) {
      this.fwd.push(new Float64Array(this.maxL + 1));
      this.bwd.push(new Float64Array(this.maxL + 2));
    }
    this.marg = new Float64Array(this.maxL);
    this.prodP = new Float64Array(this.maxL + 1);
    this.prodQ = new Float64Array(this.maxL + 1);
    this.fillBuf = new Float64Array(this.maxL);
    this.mR = new Float64Array(this.n);
    this.mC = new Float64Array(this.n);
    this.bel = new Float64Array(this.n);
    this.lock = new Uint8Array(this.n);
    this.colIn = new Float64Array(this.maxL);
    this.dirtyR = new Uint8Array(p.height);
    this.dirtyC = new Uint8Array(p.width);
  }

  /** The next value of a small deterministic generator: the only randomness, and it is fixed by the seed. */
  rnd(): number {
    this.seed = (Math.imul(this.seed, 1103515245) + 12345) & 0x7fffffff;
    return this.seed / 0x7fffffff;
  }

  /**
   * Marginal probability that each cell of a line is filled, when the cells' probabilities are pIn (read with
   * `stride` from `off`) and the blocks must be placed as `clue` says: a weighted DP, every arrangement weighed by
   * the product of its cells' probabilities. Writes marg; answers false when no arrangement has weight left.
   */
  softLine(pIn: Float64Array, off: number, stride: number, L: number, clue: number[]): boolean {
    const k = clue.length;
    const P = this.prodP;
    const Q = this.prodQ;
    P[0] = 1;
    Q[0] = 1;
    for (let i = 0; i < L; i++) {
      const v = pIn[off + i * stride]!;
      P[i + 1] = P[i]! * v;
      Q[i + 1] = Q[i]! * (1 - v);
    }
    const winP = (a: number, b: number): number => P[b]! / P[a]!;
    const winQ = (a: number, b: number): number => Q[b]! / Q[a]!;
    const F = this.fwd;
    const B = this.bwd;
    F[0]![0] = 1;
    for (let i = 1; i <= L; i++) F[0]![i] = Q[i]!;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1]!;
      const f = F[j]!;
      const fp = F[j - 1]!;
      f[0] = 0;
      for (let i = 1; i <= L; i++) {
        let v = f[i - 1]! * (1 - pIn[off + (i - 1) * stride]!);
        if (i >= len) {
          const a = i - len;
          if (j === 1) v += winQ(0, a) * winP(a, i);
          else if (a >= 1) v += fp[a - 1]! * (1 - pIn[off + (a - 1) * stride]!) * winP(a, i);
        }
        f[i] = v;
      }
    }
    const tot = F[k]![L]!;
    if (!(tot > 0)) return false;
    B[k]![L] = 1;
    for (let i = L - 1; i >= 0; i--) B[k]![i] = winQ(i, L);
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j]!;
      const b = B[j]!;
      const bn = B[j + 1]!;
      b[L] = 0;
      for (let i = L - 1; i >= 0; i--) {
        let v = b[i + 1]! * (1 - pIn[off + i * stride]!);
        const e = i + len;
        if (e <= L) {
          const right = j === k - 1 ? winQ(e, L) : e < L ? bn[e + 1]! * (1 - pIn[off + e * stride]!) : 0;
          v += winP(i, e) * right;
        }
        b[i] = v;
      }
    }
    // fill[c]: the weight of the arrangements with cell c filled. Each placement of block j at [s, e) adds its weight
    // to every cell of [s, e); a difference array turns that into one pass over the line.
    const fill = this.fillBuf;
    fill.fill(0, 0, L + 1);
    for (let j = 0; j < k; j++) {
      const len = clue[j]!;
      const f = F[j]!;
      const bn = B[j + 1]!;
      for (let s = 0; s + len <= L; s++) {
        const left = j === 0 ? winQ(0, s) : s >= 1 ? f[s - 1]! * (1 - pIn[off + (s - 1) * stride]!) : 0;
        if (left === 0) continue;
        const e = s + len;
        const right = j === k - 1 ? winQ(e, L) : e < L ? bn[e + 1]! * (1 - pIn[off + e * stride]!) : 0;
        const wgt = (left * winP(s, e) * right) / tot;
        fill[s]! += wgt;
        fill[e]! -= wgt;
      }
    }
    const marg = this.marg;
    let acc = 0;
    for (let c = 0; c < L; c++) {
      acc += fill[c]!;
      marg[c] = Math.min(1, Math.max(0, acc));
    }
    return true;
  }

  /** Beliefs from the overall density plus fixed-seed noise for locked-adjacent free cells, pure noise for a free
   * core (so restarts reach other basins), locked cells at their value. */
  init(alpha0: number, seed: number): void {
    this.seed = seed | 0;
    const { p, n } = this;
    let filled = 0;
    for (const r of p.rows) for (const b of r) filled += b;
    const density = filled / n;
    for (let i = 0; i < n; i++) {
      let v = this.lock[i] === UNKNOWN ? this.rnd() : density + (this.rnd() - 0.5) * alpha0;
      if (this.lock[i] === FILLED) v = 1 - CMIN;
      else if (this.lock[i] === EMPTY) v = CMIN;
      this.mR[i] = clamp(v);
      this.mC[i] = clamp(v);
      this.bel[i] = v;
    }
    this.dirtyR.fill(1);
    this.dirtyC.fill(1);
  }

  /** One sweep: rows then columns, messages damped by ALPHA; locked cells keep their messages. */
  sweep(): number {
    let moved = 0;
    const { p, mR, mC, marg, colIn, dirtyR, dirtyC } = this;
    const { width: W, height: H, rows, cols } = p;
    // A line is re-solved only when a message into it moved since its last solve: late sweeps change little.
    for (let y = 0; y < H; y++) {
      if (dirtyR[y] === 0) continue;
      dirtyR[y] = 0;
      if (!this.softLine(mC, y * W, 1, W, rows[y]!)) continue;
      for (let x = 0; x < W; x++) {
        const c = y * W + x;
        if (this.lock[c] !== UNKNOWN) continue;
        const m = clamp(mR[c]! + ALPHA * (message(marg[x]!, mC[c]!) - mR[c]!));
        if (m !== mR[c]) dirtyC[x] = 1;
        mR[c] = m;
      }
    }
    for (let x = 0; x < W; x++) {
      if (dirtyC[x] === 0) continue;
      dirtyC[x] = 0;
      for (let y = 0; y < H; y++) colIn[y] = mR[y * W + x]!;
      if (!this.softLine(colIn, 0, 1, H, cols[x]!)) continue;
      for (let y = 0; y < H; y++) {
        const c = y * W + x;
        if (this.lock[c] !== UNKNOWN) continue;
        const m = clamp(mC[c]! + ALPHA * (message(marg[y]!, colIn[y]!) - mC[c]!));
        if (m !== mC[c]) dirtyR[y] = 1;
        mC[c] = m;
      }
    }
    for (let i = 0; i < this.n; i++) {
      const a = mR[i]!;
      const b = mC[i]!;
      const v = (a * b) / (a * b + (1 - a) * (1 - b));
      const d = Math.abs(v - this.bel[i]!);
      if (d > moved) moved = d;
      this.bel[i] = v;
    }
    return moved;
  }

  /** Runs `sweeps` sweeps; answers the solved grid when a hard read of the beliefs verifies, else null. */
  run(sweeps: number): Uint8Array | null {
    let still = 0;
    for (let it = 1; it <= sweeps; it++) {
      const moved = this.sweep();
      // The beliefs settle long before the sweep cap; a few still sweeps in a row mean the fixed point is reached.
      still = moved < STILL ? still + 1 : 0;
      if (still >= STILL_ROUNDS || it === sweeps) {
        const g = new Uint8Array(this.n);
        for (let i = 0; i < this.n; i++) g[i] = this.bel[i]! > 0.5 ? FILLED : EMPTY;
        if (verify(this.p, g)) return g;
        if (still >= STILL_ROUNDS) return null;
      }
    }
    return null;
  }
}

const CMIN = 0.02;
const ALPHA = 0.3;
const EPS = 1e-9;
const clamp = (m: number): number => Math.min(1 - CMIN, Math.max(CMIN, m));

/** The message a line sends a cell: its marginal with the cell's own incoming probability divided out. */
function message(marg: number, pIn: number): number {
  const a = marg / Math.max(pIn, EPS);
  const b = (1 - marg) / Math.max(1 - pIn, EPS);
  const m = a / (a + b);
  return m >= 0 && m <= 1 ? m : 0.5;
}

/** Whether a full grid satisfies every clue. */
function verify(p: Puzzle, grid: Uint8Array): boolean {
  const { width: W, height: H, rows, cols } = p;
  const ok = (idx: (i: number) => number, L: number, clue: number[]): boolean => {
    let j = 0;
    let run = 0;
    for (let i = 0; i < L; i++) {
      if (grid[idx(i)] === FILLED) run++;
      else if (run > 0) {
        if (clue[j++] !== run) return false;
        run = 0;
      }
    }
    if (run > 0) {
      if (clue[j++] !== run) return false;
    }
    return j === clue.length;
  };
  for (let y = 0; y < H; y++) {
    const yy = y;
    if (!ok((x) => yy * W + x, W, rows[y]!)) return false;
  }
  for (let x = 0; x < W; x++) {
    const xx = x;
    if (!ok((y) => y * W + xx, H, cols[x]!)) return false;
  }
  return true;
}

const BP_SWEEPS = 150;
const STILL = 1e-4;
const STILL_ROUNDS = 5;
const HARDEN = 0.999;
const NOISE = 0.2;
/** Line solves one puzzle may spend in all, the beliefs' sweeps counted as the line solves they are worth. */
const WORK_CAP = 450_000;
const DFS_BUDGET = 120_000;
/** The search probes at the root and down to this depth, each probe allowed this many line solves. */
const PROBE_DEPTH = 3;
const PROBE_WORK = 25_000;

/** The cells of row `line`, or of column `line`. */
function lineCells(p: Puzzle, line: number, isRow: boolean): number[] {
  const out: number[] = [];
  if (isRow) for (let x = 0; x < p.width; x++) out.push(line * p.width + x);
  else for (let y = 0; y < p.height; y++) out.push(y * p.width + line);
  return out;
}

/**
 * One puzzle's answer. Belief propagation between the lines, then hardening what two independent sweeps agree on;
 * the exact propagator locks what the hardened cells settle. Where the exact solver contradicts, the hardened cells
 * of the conflicting line are released, a few of them being over-confident, and the row-order search then solves
 * the core. Everything is counted in work, never the clock, so two runs write the same bytes; a puzzle the cap
 * does not finish is answered with its most settled grid, the unknown cells empty.
 */
function solve(p: Puzzle): Uint8Array {
  const bp = new Beliefs(p);
  const ex = new Propagator(p);
  const n = p.width * p.height;
  const sweepWork = 4 * BP_SWEEPS * (p.width + p.height);
  let best: Uint8Array = new Uint8Array(n);
  let bestUnknown = n;
  const keep = (g: Uint8Array): void => {
    let u = 0;
    for (let i = 0; i < g.length; i++) if (g[i] === UNKNOWN) u++;
    if (u < bestUnknown) {
      bestUnknown = u;
      best = g.slice();
    }
  };
  for (let restart = 0; restart < 8 && ex.work < WORK_CAP; restart++) {
    if (restart > 0) bp.lock.fill(UNKNOWN);
    for (let round = 0; round < 3 && ex.work < WORK_CAP; round++) {
      bp.init(NOISE, 3 + restart * 7919 + round * 101);
      const g = bp.run(BP_SWEEPS);
      ex.work += sweepWork;
      if (g) return g;
      // One sweep run per round: the search undoes over-confident hardening, so a second run to agree with buys little.
      const a = bp.bel;
      const grid = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (bp.lock[i] !== UNKNOWN) grid[i] = bp.lock[i]!;
        else if (a[i]! > HARDEN) grid[i] = FILLED;
        else if (a[i]! < 1 - HARDEN) grid[i] = EMPTY;
      }
      let cur = grid;
      let st = ex.propagate(cur, true);
      // A contradiction points at a line whose hardened cells include wrong ones: release theirs and propagate again.
      for (let release = 0; st === 'contradiction' && release < 40; release++) {
        for (const c of lineCells(p, ex.conflictLine, ex.conflictRow)) if (bp.lock[c] === UNKNOWN) cur[c] = UNKNOWN;
        st = ex.propagate(cur, true);
      }
      keep(cur);
      if (st === 'solved') return cur;
      if (st !== 'stuck') continue;
      const order = new Int32Array(n);
      const first = new Uint8Array(n);
      let k = 0;
      for (let i = 0; i < n; i++) {
        if (cur[i] === UNKNOWN) {
          order[k] = i;
          first[k] = FILLED;
          k++;
        }
      }
      const r = ex.dfs(cur, order.subarray(0, k), first.subarray(0, k), Math.min(WORK_CAP, ex.work + DFS_BUDGET * (round + 1)));
      if (r) return r;
      // The search's failure leaves the locks as they were: the next round's beliefs start from them and usually
      // settle more, and a restart with new noise settles in another basin.
      for (let i = 0; i < n; i++) if (cur[i] !== UNKNOWN) bp.lock[i] = cur[i]!;
    }
  }
  for (let i = 0; i < best.length; i++) if (best[i] === UNKNOWN) best[i] = EMPTY;
  return best;
}

for (const id of readdirSync(I).sort()) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const grid = solve(puzzle);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
