// Nonogram solver for make.fun nonogram-solver-01. Reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt.
// Line solving to a fixed point, then probing (each unknown cell tried both ways), then depth-first search with a
// work budget counted in line solves, never the clock. Pure: no clock, no network, no randomness.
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

/** Everything a search needs; one instance per puzzle, so nothing is allocated inside the search. */
class Solver {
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

  /** Line solving to a fixed point on grid (in place), from the dirty lines given (all by default). */
  propagate(grid: Uint8Array, all = false): 'solved' | 'stuck' | 'contradiction' {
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
        if (unknown === 0) continue;
        this.work++;
        if (!solveLine(rowBuf, rows[y]!.length, rows[y]!, rowOut, sR)) return 'contradiction';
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
        if (unknown === 0) continue;
        this.work++;
        if (!solveLine(colBuf, cols[x]!.length, cols[x]!, colOut, sC)) return 'contradiction';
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
    return 'solved';
  }

  /** Set one cell on a copy and propagate: {grid, status}. */
  trial(grid: Uint8Array, cell: number, value: number): { grid: Uint8Array; status: 'solved' | 'stuck' | 'contradiction' } {
    const g = grid.slice();
    g[cell] = value;
    const dr = this.dr;
    const dc = this.dc;
    dr.fill(0);
    dc.fill(0);
    dr[(cell / this.p.width) | 0] = 1;
    dc[cell % this.p.width] = 1;
    return { grid: g, status: this.propagate(g) };
  }

  /** Probing: each unknown cell tried both ways; a contradiction rules a value out; agreements are kept. */
  /** Probing under the budget: 'budget' when the work ran out before the puzzle was settled. */
  probe(grid: Uint8Array, budget: number): 'solved' | 'stuck' | 'contradiction' | 'budget' {
    for (let moved = true; moved;) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        if (this.work > budget) return 'budget';
        const a = this.trial(grid, cell, FILLED);
        if (a.status === 'solved') {
          grid.set(a.grid);
          return 'solved';
        }
        const b = this.trial(grid, cell, EMPTY);
        if (b.status === 'solved' && a.status === 'contradiction') {
          grid.set(b.grid);
          return 'solved';
        }
        if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
        if (a.status === 'contradiction') {
          grid.set(b.grid);
        } else if (b.status === 'contradiction') {
          grid.set(a.grid);
        } else {
          let changed = false;
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
              grid[i] = a.grid[i]!;
              changed = true;
            }
          }
          if (!changed) continue;
        }
        moved = true;
        const r = this.propagate(grid, true);
        if (r !== 'stuck') return r;
      }
    }
    return 'stuck';
  }

  /** The first unknown cell of the line with the fewest unknown cells. */
  branchCell(grid: Uint8Array): number {
    const { width: W, height: H } = this.p;
    let best = -1;
    let bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    return best;
  }

  /** Depth-first search: line solve, probe, else branch. Answers the solved grid, or null within the budget. */
  best: Uint8Array | null = null;

  search(grid: Uint8Array, budget: number, probing: boolean): Uint8Array | null {
    const stack: { grid: Uint8Array; cell: number; value: number }[] = [];
    let cur = grid;
    let status = this.propagate(cur, true);
    this.best = cur;
    for (;;) {
      if (status === 'contradiction') {
        // backtrack
        for (;;) {
          const top = stack.pop();
          if (!top) return null;
          cur = top.grid;
          if (top.value === FILLED) {
            const g = cur.slice();
            g[top.cell] = EMPTY;
            stack.push({ grid: cur, cell: top.cell, value: EMPTY });
            cur = g;
            this.dr.fill(0);
            this.dc.fill(0);
            this.dr[(top.cell / this.p.width) | 0] = 1;
            this.dc[top.cell % this.p.width] = 1;
            status = this.propagate(cur);
            break;
          }
        }
        if (this.work > budget) return null;
        continue;
      }
      if (status === 'solved') return cur;
      if (this.work > budget) return null;
      if (status === 'stuck' && this.best !== null && this.unknowns(cur) < this.unknowns(this.best)) this.best = cur;
      if (probing) {
        status = this.probe(cur, budget);
        if (status === 'budget') return null;
        if (status === 'contradiction') continue;
        if (status === 'solved') return cur;
      }
      const cell = this.branchCell(cur);
      if (cell < 0) return cur;
      stack.push({ grid: cur, cell, value: FILLED });
      const g = cur.slice();
      g[cell] = FILLED;
      this.dr.fill(0);
      this.dc.fill(0);
      this.dr[(cell / this.p.width) | 0] = 1;
      this.dc[cell % this.p.width] = 1;
      cur = g;
      status = this.propagate(cur);
    }
  }

  unknowns(g: Uint8Array): number {
    let n = 0;
    for (let i = 0; i < g.length; i++) if (g[i] === UNKNOWN) n++;
    return n;
  }
}

function gridText(p: Puzzle, grid: Uint8Array): string {
  const out: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

/**
 * One puzzle's answer. Line solving first; then probing (small and medium puzzles, where it is cheap and finishes
 * the puzzle); then a depth-first search under a work budget counted in line solves, never the clock, so two runs
 * agree. A puzzle the budget does not finish is answered with its partial grid, the unknown cells empty.
 */
function solve(p: Puzzle, budget: number): Uint8Array {
  const s = new Solver(p);
  const grid = new Uint8Array(p.width * p.height);
  // Large puzzles (60 to 70 a side, planted at random near half density) have thousands of cells no line
  // reasoning touches: a search under any budget within the wall settles almost none of them, so there it only
  // wastes work. Small and medium puzzles finish by probing plus a shallow search.
  const large = p.width * p.height > 2500;
  const r = s.search(grid, large ? 0 : budget, !large);
  if (r) return r;
  // search() answered null within its budget: write the most propagated grid it reached, in the stated format.
  const out = r ?? (s.best ?? grid).slice();
  for (let i = 0; i < out.length; i++) if (out[i] === UNKNOWN) out[i] = EMPTY;
  return out;
}

for (const id of readdirSync(I).sort()) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const grid = solve(puzzle, 200_000);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
