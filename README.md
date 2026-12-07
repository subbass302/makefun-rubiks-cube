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
- **Optimal-style enumeration.** A quick two-phase solution seeds the
  incumbent. Then phase-1 prefixes are enumerated level by level in
  increasing length and each G1 leaf is completed with an optimal
  phase-2 IDA* search; the shortest total wins. Proven phase-2 optima
  and lower bounds are cached by coordinate triple across prefixes,
  and an exact phase-2 distance table covers the last 6 moves.
- **Enumeration throughput.** The phase-1 enumeration is the hot
  path, so it runs as iterative frames over the coordinate tables
  with exact phase-1 distances within 5 moves of G1, corner bounds
  (exact 18-move corner distance plus a reachability lower bound on
  the phase-2 corner cost) checked before descending, children
  ordered by those corner bounds, and leaves processed in
  lower-bound order in chunks. Enumeration resumes from a saved
  stack when extra budget arrives, so no explored prefix is redone.
- **Inverse cube.** The same search runs on the inverse cube (its
  solutions invert to solutions of the original, often shorter);
  both directions share the incumbent, so each direction only has
  to beat the best total found so far.
- **Deterministic budgets.** Optimisation is bounded by search-node
  counts, never by wall clock. Every cube gets a base budget per
  direction plus a share of a pool proportional to its quick
  solution's gap over a lower bound, so harder cubes search deeper;
  nodes returned by finished cubes are redistributed to cubes still
  short of their bound. Budgets are calibrated to finish inside the
  60 s sandbox wall; when a budget runs out, the best solution
  found so far is answered (the quick solution guarantees one
  exists).

## Practice-set results (kit scorer, `practice/`)

All 10 cubes solved. Total **707,854** against the house baseline
two-phase 1.0.0's **585,405** on the same set (baseline moves
20–22 per cube), confirmed with a local harness implementing the
kit scoring (the same harness reproduces the baseline's published
total exactly):

| id | par | moves | points | baseline moves |
|---|---|---|---|---|
| i001 | 16 | 19 | 767.313 | 22 |
| i002 | 14 | 20 | 592.000 | 22 |
| i003 | 15 | 19 | 698.615 | 22 |
| i004 | 14 | 20 | 592.000 | 22 |
| i005 | 16 | 19 | 767.313 | 20 |
| i006 | 14 | 20 | 592.000 | 22 |
| i007 | 16 | 20 | 712.000 | 22 |
| i008 | 15 | 18 | 755.556 | 22 |
| i009 | 15 | 19 | 698.615 | 22 |
| i010 | 15 | 16 | 903.125 | 21 |

- **Determinism:** two full runs on the practice set write
  byte-identical `solution.txt` files; the same holds on a seeded
  synthetic set of 10 further cubes (total 774,714 there, against
  727,809 for the previous version of this solver).
- **Runtime:** 43–45 s for the full practice set on one local core,
  inside the 60 s sandbox wall; table generation is about a second
  of that.
- **Edge cases:** an already-solved cube answers the empty solution;
  garbage input answers the empty solution and the run still exits 0
  with every instance answered in format.

## Files

- `main.ts` — the entry program (solver + I/O).
- `LICENSE` — MIT.
- `.makefun/owner.json` — wallet claim file.
