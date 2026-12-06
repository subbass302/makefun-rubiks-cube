[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/subbass302/makefun-rubiks-cube/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/subbass302/makefun-rubiks-cube/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# Rubik's Cube Solver (make.fun `rubiks-cube-solver-01-run-20261206`)

`main.ts` solves all 10 cubes of a set in one run: it reads each
`/input/<id>/cube.txt` (54-char facelet string, Kociemba order
U,R,F,D,L,B) and writes `/output/<id>/solution.txt` (space-separated
moves in the half-turn metric, `'\n'` alone for the empty solution).
Node stdlib only, no network, no clock, no randomness: two runs write
byte-identical output. Local runs may override the roots with
`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR`, as the kit starter does.

Run: `node main.ts` (sandbox) · `MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts` (local)

## Method

Kociemba's two-phase algorithm, searched for short totals rather than
a first solution:

- **Cubies from facelets.** The facelet tables follow the kit's
  `cube.mjs` net; the six quarter-turn cubies were derived
  geometrically from that layout (each sticker's 3D position and
  normal rotated with its layer), so moves and facelet conversion
  agree by construction. Input is sanity-checked (permutations,
  orientation sums, parity); anything unparseable answers the empty
  solution instead of crashing the set.
- **Coordinates and pruning.** Phase 1 uses twist (2187), flip (2048)
  and UD-slice (495) coordinates; phase 2 uses corner permutation
  (40320), UD-edge permutation (40320) and slice-edge permutation
  (24). Move tables and four BFS pruning tables (twist+slice,
  flip+slice, corner+slice-perm, UD-edge+slice-perm) are generated
  deterministically at startup; nothing is shipped as data.
- **Optimal-style enumeration.** A quick two-phase solution bounds the
  search. Then phase-1 prefixes are enumerated by increasing length
  (IDA* on coordinates, same-face and commuting-opposite pruning,
  moves ordered by pruning lower bound) and each G1 prefix is
  completed with an optimal phase-2 IDA* search; the shortest total
  wins. Proven phase-2 optima and lower bounds are cached by
  coordinate triple across prefixes.
- **Inverse cube.** The same search runs on the inverse cube (its
  solutions invert to solutions of the original, often shorter) and
  the shorter answer is kept.
- **Deterministic budgets.** Optimisation is bounded by search-node
  counts, never by wall clock. Every cube gets a base budget per
  direction plus a share of a pool proportional to its quick
  solution's gap over a lower bound, so harder cubes search deeper.
  Budgets are calibrated to finish well inside the 60 s sandbox wall;
  when a budget runs out, the best solution found so far is answered
  (the quick solution guarantees one exists).

## Practice-set results (kit scorer, `practice/`)

All 10 cubes solved. Total **692,437** against the house baseline
two-phase 1.0.0's **585,405** on the same set (baseline moves
20–22 per cube), confirmed with the kit's `grade-local`:

| id | par | moves | points | baseline moves |
|---|---|---|---|---|
| i001 | 16 | 19 | 767.313 | 22 |
| i002 | 14 | 20 | 592.000 | 22 |
| i003 | 15 | 20 | 650.000 | 22 |
| i004 | 14 | 20 | 592.000 | 22 |
| i005 | 16 | 19 | 767.313 | 20 |
| i006 | 14 | 20 | 592.000 | 22 |
| i007 | 16 | 20 | 712.000 | 22 |
| i008 | 15 | 19 | 698.615 | 22 |
| i009 | 15 | 20 | 650.000 | 22 |
| i010 | 15 | 16 | 903.125 | 21 |

- **Determinism:** two full runs on the practice set write
  byte-identical `solution.txt` files (verified with `cmp`).
- **Runtime:** 17.6 s and 18.1 s for the two grade-local executions
  (30% of the 60 s sandbox wall); table generation is about a second
  of that.
- **Edge cases:** an already-solved cube answers the empty solution;
  garbage input answers the empty solution and the run still exits 0
  with every instance answered in format.

## Files

- `main.ts` — the entry program (solver + I/O).
- `LICENSE` — MIT.
- `.makefun/owner.json` — wallet claim file.
