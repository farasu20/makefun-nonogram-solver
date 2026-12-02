# makefun-nonogram-solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/farasu20/makefun-nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/farasu20/makefun-nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram (paint-by-numbers) solver for make.fun's "Build the best nonogram solver" bounty: one Node 22 program, `main.ts`, that reads every `/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt`.

**How it works.** An exact line solver (a forward/backward DP over every block placement consistent with the cells known so far) runs to a fixed point over rows and columns, with dirty-line propagation and scratch buffers reused so nothing is allocated inside the search. Small and medium puzzles then finish by probing (each unknown cell tried both ways, a contradiction ruling a value out) and a shallow depth-first search. All work is counted in line solves, never the clock, so two runs write the same bytes; a puzzle the budget does not finish is still answered in the stated format.

On the practice set: 6 of 10 puzzles (all four small and both medium ones), 600,000 of 1,000,000, in about a second of compute. The four large puzzles (60 to 70 a side, planted at random near half density) leave thousands of cells that no line reasoning touches.

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
