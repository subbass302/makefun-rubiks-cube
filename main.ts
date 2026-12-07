// Rubik's Cube solver for make.fun `rubiks-cube-solver-01-run-20261206`.
//
// Two-phase (Kociemba) solver with optimal-style enumeration:
//   phase 1 drives twist / flip / UD-slice coordinates to the G1 subgroup,
//   phase 2 solves corner perm / UD-edge perm / slice-edge perm with the
//   10 G1 moves. A quick two-phase solution seeds the incumbent; then
//   phase-1 prefixes are enumerated level by level in increasing length
//   and each G1 leaf is completed with an optimal phase-2 IDA* search,
//   keeping the shortest total found.
//
//   The enumeration is the hot path, so it is built for node throughput:
//   iterative frames over coordinate tables, exact phase-1 distances
//   within 5 moves of G1, corner-permutation bounds (exact 18-move corner
//   distance plus a reachability lower bound on the phase-2 corner cost),
//   children ordered by those corner bounds, and leaves processed in
//   lower-bound order in chunks. Phase 2 uses an exact distance table
//   within 6 moves and a per-cube result cache. Both directions (cube and
//   inverse) share the incumbent; enumeration resumes from a saved stack
//   when extra budget arrives in later rounds.
//
//   The optimisation is bounded by a deterministic node budget (never by
//   wall clock), so two runs produce byte-identical output. Budgets are
//   calibrated against the practice set to finish inside the 60 s
//   sandbox wall with margin.
//
// Input : /input/<id>/cube.txt  - 54-char facelet string, order U,R,F,D,L,B
// Output: /output/<id>/solution.txt - space-separated moves (HTM),
//         empty file means the empty solution.
// Local runs may override the roots with MAKEFUN_INPUT_DIR /
// MAKEFUN_OUTPUT_DIR. Node stdlib only, no network, no randomness.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------- cubie representation ----------
// Corners: URF UFL ULB UBR DFR DLF DBL DRB (0..7)
// Edges  : UR UF UL UB DR DF DL DB FR FL BL BR (0..11)
// Faces  : U=0 R=1 F=2 D=3 L=4 B=5. Move m = face*3 + (power-1),
// power 1 = clockwise quarter, 2 = half, 3 = counter-clockwise quarter.
const FACE_LETTER = ['U', 'R', 'F', 'D', 'L', 'B'];
const MOVE_SUFFIX = ['', '2', "'"];
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const CORNER_COLOR = [
  [0, 1, 2], [0, 2, 4], [0, 4, 5], [0, 5, 1],
  [3, 2, 1], [3, 4, 2], [3, 5, 4], [3, 1, 5],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const EDGE_COLOR = [
  [0, 1], [0, 2], [0, 4], [0, 5], [3, 1], [3, 2],
  [3, 4], [3, 5], [2, 1], [2, 4], [5, 4], [5, 1],
];
// Quarter-turn cubies for U,R,F,D,L,B, derived geometrically from the
// facelet layout above (each sticker's 3D position + normal rotated with
// its layer), so moves and facelet conversion agree by construction.
const BASE_MOVE = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function identityCubie() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
function cloneCubie(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
// Returns a*b (apply move cubie b to cube a).
function multiply(a, b) {
  const r = identityCubie();
  for (let i = 0; i < 8; i++) {
    r.cp[i] = a.cp[b.cp[i]];
    r.co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    r.ep[i] = a.ep[b.ep[i]];
    r.eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return r;
}
const MOVE_CUBIE = [];
for (let face = 0; face < 6; face++) {
  let cur = identityCubie();
  for (let power = 1; power <= 3; power++) {
    cur = multiply(cur, BASE_MOVE[face]);
    MOVE_CUBIE[face * 3 + power - 1] = cloneCubie(cur);
  }
}
function applyMove(cubie, m) {
  return multiply(cubie, MOVE_CUBIE[m]);
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------- facelet string -> cubie ----------
function faceletToCubie(str) {
  if (!str || str.length < 54) return null;
  const col = new Array(54);
  for (let i = 0; i < 54; i++) {
    const f = FACE_LETTER.indexOf(str[i]);
    if (f < 0) return null;
    col[i] = f;
  }
  const c = identityCubie();
  for (let i = 0; i < 8; i++) {
    const f = CORNER_FACELET[i];
    const cc = [col[f[0]], col[f[1]], col[f[2]]];
    let ori = -1;
    for (let k = 0; k < 3; k++) if (cc[k] === 0 || cc[k] === 3) ori = k;
    if (ori < 0) return null;
    const r0 = cc[ori], r1 = cc[(ori + 1) % 3], r2 = cc[(ori + 2) % 3];
    let found = -1;
    for (let j = 0; j < 8; j++) {
      if (CORNER_COLOR[j][0] === r0 && CORNER_COLOR[j][1] === r1 && CORNER_COLOR[j][2] === r2) found = j;
    }
    if (found < 0) return null;
    c.cp[i] = found;
    c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const f = EDGE_FACELET[i];
    const c0 = col[f[0]], c1 = col[f[1]];
    let found = -1, ori = 0;
    for (let j = 0; j < 12; j++) {
      if (EDGE_COLOR[j][0] === c0 && EDGE_COLOR[j][1] === c1) { found = j; ori = 0; }
      if (EDGE_COLOR[j][0] === c1 && EDGE_COLOR[j][1] === c0) { found = j; ori = 1; }
    }
    if (found < 0) return null;
    c.ep[i] = found;
    c.eo[i] = ori;
  }
  // Solvability sanity: permutations, orientation sums, parity.
  const seenC = new Set(c.cp), seenE = new Set(c.ep);
  if (seenC.size !== 8 || seenE.size !== 12) return null;
  let coSum = 0, eoSum = 0;
  for (let i = 0; i < 8; i++) coSum += c.co[i];
  for (let i = 0; i < 12; i++) eoSum += c.eo[i];
  if (coSum % 3 !== 0 || eoSum % 2 !== 0) return null;
  const parity = (p) => {
    let inv = 0;
    for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) inv++;
    return inv % 2;
  };
  if (parity(c.cp) !== parity(c.ep)) return null;
  return c;
}

// ---------- coordinates ----------
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 12; k++) {
    BINOM[n][k] = k === 0 || k === n ? 1 : (k > n ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]);
  }
}
const SLICE_GOAL = 494; // positions {8,9,10,11} under colex ranking

function twistCoord(c) {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + c.co[i];
  return v;
}
function flipCoord(c) {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + c.eo[i];
  return v;
}
function sliceCoord(c) {
  let v = 0, k = 0;
  for (let j = 0; j < 12; j++) {
    if (c.ep[j] >= 8) { v += BINOM[j][k + 1]; k++; }
  }
  return v;
}
function permCoord(p) {
  let v = 0;
  for (let i = 0; i < p.length; i++) {
    let cnt = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) cnt++;
    v = v * (p.length - i) + cnt;
  }
  return v;
}
function cornerCoord(c) { return permCoord(c.cp); }
function udEdgeCoord(c) { return permCoord(c.ep.slice(0, 8)); }
function slicePermCoord(c) { return permCoord(c.ep.slice(8, 12).map((x) => x - 8)); }

function cubieFromTwist(t) {
  const c = identityCubie();
  let sum = 0;
  for (let i = 0; i < 7; i++) { c.co[i] = t % 3; sum += c.co[i]; t = Math.floor(t / 3); }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
function cubieFromFlip(f) {
  const c = identityCubie();
  let sum = 0;
  for (let i = 0; i < 11; i++) { c.eo[i] = f % 2; sum += c.eo[i]; f = Math.floor(f / 2); }
  c.eo[11] = sum % 2;
  return c;
}
function cubieFromSlice(s) {
  const c = identityCubie();
  const pos = [0, 0, 0, 0];
  let idx = s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (BINOM[p + 1][k] <= idx) p++;
    pos[k - 1] = p;
    idx -= BINOM[p][k];
  }
  const isSlicePos = new Set(pos);
  let si = 8, ui = 0;
  for (let j = 0; j < 12; j++) c.ep[j] = isSlicePos.has(j) ? si++ : ui++;
  return c;
}
function permFromCoord(v, n) {
  const elems = [];
  for (let i = 0; i < n; i++) elems.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = [1, 1, 2, 6, 24, 120, 720, 5040, 40320][n - 1 - i];
    const k = Math.floor(v / f);
    v -= k * f;
    p[i] = elems.splice(k, 1)[0];
  }
  return p;
}
function cubieFromCorner(v) {
  const c = identityCubie();
  c.cp = permFromCoord(v, 8);
  return c;
}
function cubieFromUdEdge(v) {
  const c = identityCubie();
  const p = permFromCoord(v, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  return c;
}
function cubieFromSlicePerm(v) {
  const c = identityCubie();
  const p = permFromCoord(v, 4);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i];
  return c;
}

// ---------- move & pruning tables (built once, deterministically) ----------
const P2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U,U2,U',R2,F2,D,D2,D',L2,B2
const twistMove = new Int32Array(2187 * 18);
const flipMove = new Int32Array(2048 * 18);
const sliceMove = new Int32Array(495 * 18);
const cornerMove = new Int32Array(40320 * 10);
const udMove = new Int32Array(40320 * 10);
const slicePermMove = new Int32Array(24 * 10);
for (let t = 0; t < 2187; t++) {
  const c = cubieFromTwist(t);
  for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistCoord(applyMove(c, m));
}
for (let f = 0; f < 2048; f++) {
  const c = cubieFromFlip(f);
  for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = flipCoord(applyMove(c, m));
}
for (let s = 0; s < 495; s++) {
  const c = cubieFromSlice(s);
  for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceCoord(applyMove(c, m));
}
for (let v = 0; v < 40320; v++) {
  const cc = cubieFromCorner(v);
  const uc = cubieFromUdEdge(v);
  for (let k = 0; k < 10; k++) {
    cornerMove[v * 10 + k] = cornerCoord(applyMove(cc, P2_MOVES[k]));
    udMove[v * 10 + k] = udEdgeCoord(applyMove(uc, P2_MOVES[k]));
  }
}
for (let v = 0; v < 24; v++) {
  const c = cubieFromSlicePerm(v);
  for (let k = 0; k < 10; k++) slicePermMove[v * 10 + k] = slicePermCoord(applyMove(c, P2_MOVES[k]));
}
// Corner permutation under all 18 moves: lets the phase-1 enumeration
// track the corner coordinate incrementally instead of rebuilding the
// cubie at every G1 leaf.
const cornerMove18 = new Int32Array(40320 * 18);
for (let v = 0; v < 40320; v++) {
  const c = cubieFromCorner(v);
  for (let m = 0; m < 18; m++) cornerMove18[v * 18 + m] = cornerCoord(applyMove(c, m));
}
function permCoordRange(p, off, n, sub) {
  let v = 0;
  for (let i = 0; i < n; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (p[off + j] < p[off + i]) cnt++;
    v = v * (n - i) + cnt;
  }
  return v;
}

function buildPrune(sizeX, sizeY, moveX, moveY, moveCount, startX, startY) {
  const dist = new Int8Array(sizeX * sizeY).fill(-1);
  const queue = [startX * sizeY + startY];
  dist[startX * sizeY + startY] = 0;
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const x = Math.floor(cur / sizeY), y = cur % sizeY;
    const d = dist[cur];
    for (let m = 0; m < moveCount; m++) {
      const nx = moveX[x * moveCount + m];
      const ny = moveY[y * moveCount + m];
      const ni = nx * sizeY + ny;
      if (dist[ni] < 0) { dist[ni] = d + 1; queue.push(ni); }
    }
  }
  return dist;
}
const pruneTwistSlice = buildPrune(2187, 495, twistMove, sliceMove, 18, 0, SLICE_GOAL);
const pruneFlipSlice = buildPrune(2048, 495, flipMove, sliceMove, 18, 0, SLICE_GOAL);
const pruneCornerSlice = buildPrune(40320, 24, cornerMove, slicePermMove, 10, 0, 0);
const pruneUdSlice = buildPrune(40320, 24, udMove, slicePermMove, 10, 0, 0);

// Phase-1 lower bound from the two slice projections. Kept to two
// small tables so the enumeration hot loop stays cache-resident; the
// exact-distance table below strengthens it near G1.
function phase1LB(twist, flip, slice) {
  const a = pruneTwistSlice[twist * 495 + slice];
  const b = pruneFlipSlice[flip * 495 + slice];
  return a > b ? a : b;
}
function phase2LB(corner, ud, sp) {
  const a = pruneCornerSlice[corner * 24 + sp];
  const b = pruneUdSlice[ud * 24 + sp];
  return a > b ? a : b;
}

// Exact phase-1 distances within 5 moves of G1, by BFS over the
// (twist, flip, slice) coordinate graph. Inside that radius the exact
// distance replaces the pruning-table bound, which cuts the deep part
// of the enumeration tree (where most nodes live) to only branches that
// can still reach G1 in the remaining depth. A state absent from the
// table is at distance >= 6. Stored in a small typed-array hash table
// and consulted once per enumeration node (at entry), not per child;
// the table is kept cache-sized because entry checks are hot.
const EXACT1_DEPTH = 5;
const H1_SIZE = 1 << 18;
const H1_MASK = H1_SIZE - 1;
const h1Keys = new Uint32Array(H1_SIZE).fill(0xFFFFFFFF);
const h1Vals = new Int8Array(H1_SIZE);
function h1Index(key) {
  let i = (Math.imul(key, 2654435761) >>> 10) & H1_MASK;
  for (;;) {
    const k = h1Keys[i];
    if (k === 0xFFFFFFFF || k === key) return i;
    i = (i + 1) & H1_MASK;
  }
}
{
  h1Keys[h1Index(SLICE_GOAL)] = SLICE_GOAL; // twist 0, flip 0
  h1Vals[h1Index(SLICE_GOAL)] = 0;
  let frontier = [[0, 0, SLICE_GOAL]];
  for (let d = 1; d <= EXACT1_DEPTH; d++) {
    const next = [];
    for (const [t, f, s] of frontier) {
      for (let m = 0; m < 18; m++) {
        const nt = twistMove[t * 18 + m];
        const nf = flipMove[f * 18 + m];
        const ns = sliceMove[s * 18 + m];
        const key = (nt * 2048 + nf) * 495 + ns;
        const i = h1Index(key);
        if (h1Keys[i] === 0xFFFFFFFF) {
          h1Keys[i] = key;
          h1Vals[i] = d;
          next.push([nt, nf, ns]);
        }
      }
    }
    frontier = next;
  }
}
function phase1ExactLB(twist, flip, slice) {
  const key = (twist * 2048 + flip) * 495 + slice;
  const i = h1Index(key);
  return h1Keys[i] === key ? h1Vals[i] : EXACT1_DEPTH + 1;
}

// Exact phase-2 solutions within 6 moves of solved, by BFS over the
// (corner, ud, slice-perm) coordinate graph under the 10 G1 moves.
// A hit returns an optimal completion immediately; a miss proves the
// optimum is at least 7, which strengthens the phase-2 lower bound.
const EXACT2_DEPTH = 6;
const exact2 = new Map();
{
  exact2.set(0, []);
  let frontier = [[0, 0, 0, []]];
  for (let d = 1; d <= EXACT2_DEPTH; d++) {
    const next = [];
    for (const [c, u, s, path] of frontier) {
      for (let k = 0; k < 10; k++) {
        const nc = cornerMove[c * 10 + k];
        const nu = udMove[u * 10 + k];
        const ns = slicePermMove[s * 10 + k];
        const key = (nc * 40320 + nu) * 24 + ns;
        if (!exact2.has(key)) {
          const np = path.concat(P2_MOVES[k]);
          exact2.set(key, np);
          next.push([nc, nu, ns, np]);
        }
      }
    }
    frontier = next;
  }
}
function phase2LBX(corner, ud, sp) {
  const a = phase2LB(corner, ud, sp);
  const p = exact2.get((corner * 40320 + ud) * 24 + sp);
  const b = p === undefined ? EXACT2_DEPTH + 1 : p.length;
  return a > b ? a : b;
}

// Total-length lower bounds for pruning the phase-1 enumeration.
// cornerDist18[c]: distance of the corner permutation to identity
// under all 18 moves. Any solution must solve the corners, so moves
// already spent plus this distance bounds the total solution length
// from below.
// cornerReachLB[k][c]: smallest phase-2 lower bound (over slice perms)
// of any corner coordinate reachable from c within k moves. At a node
// with k phase-1 moves left, the eventual G1 leaf's corner is within
// k corner moves, so d1 + cornerReachLB[k][corner] bounds the total.
const cornerDist18 = (() => {
  const dist = new Int8Array(40320).fill(-1);
  const queue = [0];
  dist[0] = 0;
  let head = 0;
  while (head < queue.length) {
    const c = queue[head++];
    const d = dist[c] + 1;
    for (let m = 0; m < 18; m++) {
      const nc = cornerMove18[c * 18 + m];
      if (dist[nc] < 0) { dist[nc] = d; queue.push(nc); }
    }
  }
  return dist;
})();
const cornerReachLB = (() => {
  const g0 = new Int8Array(40320);
  for (let c = 0; c < 40320; c++) {
    let mn = 127;
    for (let sp = 0; sp < 24; sp++) {
      const v = pruneCornerSlice[c * 24 + sp];
      if (v < mn) mn = v;
    }
    g0[c] = mn;
  }
  const g = new Int8Array(33 * 40320);
  g.set(g0, 0);
  for (let k = 1; k <= 32; k++) {
    const prevOff = (k - 1) * 40320, curOff = k * 40320;
    for (let c = 0; c < 40320; c++) {
      let mn = g[prevOff + c];
      const cb = c * 18;
      for (let m = 0; m < 18; m++) {
        const v = g[prevOff + cornerMove18[cb + m]];
        if (v < mn) mn = v;
      }
      g[curOff + c] = mn;
    }
  }
  return g;
})();


// ---------- search ----------
// Deterministic work budgets, counted in search nodes, never in
// wall-clock time. Every cube gets a base budget per direction (forward
// + inverse) plus a share of a pool in proportion to its quick
// solution's gap over a lower bound, so hard cubes get more search.
// Cubes whose search completes early return their unused nodes to a
// second round for the cubes still short of their lower bound.
// Calibrated so the whole set finishes well inside the 60 s sandbox
// wall (the grader's machine can be slower than this one).
const BASE_BUDGET = 1450000;
const POOL_BUDGET = 29500000;
const BUDGET_CAP = 12500000;
let nodesLeft = 0;
let aborted = false;
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
// Per-depth scratch for move ordering (no allocation in the search).
const S1M = [], S1L = [], S2M = [], S2L = [];
for (let d = 0; d < 16; d++) { S1M.push(new Int32Array(18)); S1L.push(new Int8Array(18)); }
for (let d = 0; d < 32; d++) { S2M.push(new Int32Array(10)); S2L.push(new Int8Array(10)); }
function sortMoves(mv, lb, n) {
  for (let i = 1; i < n; i++) {
    const m = mv[i], l = lb[i];
    let j = i - 1;
    while (j >= 0 && (lb[j] > l || (lb[j] === l && mv[j] > m))) {
      mv[j + 1] = mv[j]; lb[j + 1] = lb[j]; j--;
    }
    mv[j + 1] = m; lb[j + 1] = l;
  }
}
function applySeq(start, seq) {
  let c = start;
  for (const m of seq) c = applyMove(c, m);
  return c;
}
// Allocation-free applySeq for leaf evaluation: ping-pong scratch
// cubies. The returned cubie is scratch space; read its coordinates
// before the next call.
const SCRATCH_A = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
const SCRATCH_B = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
function multiplyInto(out, a, b) {
  for (let i = 0; i < 8; i++) {
    out.cp[i] = a.cp[b.cp[i]];
    out.co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    out.ep[i] = a.ep[b.ep[i]];
    out.eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
}
function applySeqFast(start, seq) {
  let cur = SCRATCH_A, nxt = SCRATCH_B;
  for (let i = 0; i < 8; i++) { cur.cp[i] = start.cp[i]; cur.co[i] = start.co[i]; }
  for (let i = 0; i < 12; i++) { cur.ep[i] = start.ep[i]; cur.eo[i] = start.eo[i]; }
  for (const m of seq) {
    multiplyInto(nxt, cur, MOVE_CUBIE[m]);
    const tmp = cur; cur = nxt; nxt = tmp;
  }
  return cur;
}

function moveAllowed(face, prevFace) {
  if (face === prevFace) return false;
  // Opposite faces commute: keep a canonical order to skip duplicates.
  if (prevFace >= 0 && face % 3 === prevFace % 3 && face < prevFace) return false;
  return true;
}

// Phase-2 results repeat across phase-1 prefixes (same G1 coordinates),
// so proven optima and lower bounds are cached by coordinate triple.
// The cache only ever stores completed searches, and its contents are a
// deterministic function of the search order.
const PHASE2_CACHE = new Map();
const PHASE2_CACHE_MAX = 300000;

function invertMoves(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const face = Math.floor(moves[i] / 3);
    const power = (moves[i] % 3) + 1;
    out.push(face * 3 + ((4 - power) % 4) - 1);
  }
  return out;
}

// Phase-2 IDA*: returns move array (length <= maxDepth) or null.
function searchPhase2(corner, ud, sp, maxDepth) {
  const key = (corner * 40320 + ud) * 24 + sp;
  const exact = exact2.get(key);
  if (exact !== undefined) {
    // Stored path runs from solved to this state; invert to solve.
    return exact.length <= maxDepth ? invertMoves(exact) : null;
  }
  const hit = PHASE2_CACHE.get(key);
  if (hit) {
    if (hit.path) return hit.path.length <= maxDepth ? hit.path.slice() : null;
    if (hit.lb > maxDepth) return null;
  }
  const lb = Math.max(phase2LBX(corner, ud, sp), hit ? hit.lb : 0);
  for (let depth = lb; depth <= maxDepth; depth++) {
    const path = [];
    if (dfs2(depth, corner, ud, sp, -1, path)) {
      if (PHASE2_CACHE.size >= PHASE2_CACHE_MAX) PHASE2_CACHE.clear();
      PHASE2_CACHE.set(key, { path: path.slice(), lb: path.length });
      return path.slice();
    }
    if (aborted) return null;
  }
  if (PHASE2_CACHE.size >= PHASE2_CACHE_MAX) PHASE2_CACHE.clear();
  PHASE2_CACHE.set(key, { path: null, lb: maxDepth + 1 });
  return null;
}
function dfs2(depthLeft, corner, ud, sp, prevFace, path) {
  if (aborted) return false;
  if (--nodesLeft < 0) { aborted = true; return false; }
  if (depthLeft === 0) return corner === 0 && ud === 0 && sp === 0;
  if (phase2LB(corner, ud, sp) > depthLeft) return false;
  if (depthLeft <= EXACT2_DEPTH) {
    // Inside the exact radius the table decides: append the optimal
    // completion, or prune when none fits. The appended tail may
    // start with the previous face; compress() merges that later and
    // the sequence still solves, so the shortcut is sound.
    const p = exact2.get((corner * 40320 + ud) * 24 + sp);
    if (p === undefined || p.length > depthLeft) return false;
    const tail = invertMoves(p);
    for (const m of tail) path.push(m);
    return true;
  }
  // Try moves in order of increasing lower bound: good completions are
  // found early, which makes the node budget go further.
  const mv = S2M[path.length], lb = S2L[path.length];
  let n = 0;
  for (let k = 0; k < 10; k++) {
    const face = Math.floor(P2_MOVES[k] / 3);
    if (!moveAllowed(face, prevFace)) continue;
    mv[n] = k;
    lb[n] = phase2LB(cornerMove[corner * 10 + k], udMove[ud * 10 + k], slicePermMove[sp * 10 + k]);
    n++;
  }
  sortMoves(mv, lb, n);
  for (let i = 0; i < n; i++) {
    const k = mv[i];
    const m = P2_MOVES[k];
    path.push(m);
    if (dfs2(depthLeft - 1, cornerMove[corner * 10 + k], udMove[ud * 10 + k], slicePermMove[sp * 10 + k], Math.floor(m / 3), path)) return true;
    path.pop();
    if (aborted) return false;
  }
  return false;
}

// Phase-1 lower bound for a node with `depthLeft` moves to go: the
// exact distance inside the BFS radius, the pruning tables outside it.
function phase1Bound(twist, flip, slice, depthLeft) {
  if (depthLeft <= EXACT1_DEPTH) return phase1ExactLB(twist, flip, slice);
  return phase1LB(twist, flip, slice);
}

// Phase-1 enumeration at exact depth d1, on coordinates only (the cubie
// is rebuilt from the path only when G1 is reached). onG1(path) is called
// for every phase-1 prefix that reaches G1; return true from it to stop.
function enumeratePhase1(start, d1, onG1) {
  const path = [];
  const t0 = twistCoord(start), f0 = flipCoord(start), s0 = sliceCoord(start);
  return dfs1(d1, t0, f0, s0, -1, path, onG1);
}
function dfs1(depthLeft, twist, flip, slice, prevFace, path, onG1) {
  if (aborted) return false;
  if (--nodesLeft < 0) { aborted = true; return false; }
  if (depthLeft === 0) {
    if (twist === 0 && flip === 0 && slice === SLICE_GOAL) return onG1(path);
    return false;
  }
  if (phase1Bound(twist, flip, slice, depthLeft) > depthLeft) return false;
  // Note: prefixes may pass through G1 and leave again before ending
  // there; those paths can beat staying inside, so all 18 moves stay
  // available at every depth.
  const mv = S1M[path.length], lb = S1L[path.length];
  let n = 0;
  for (let i = 0; i < ALL_MOVES.length; i++) {
    const m = ALL_MOVES[i];
    const face = Math.floor(m / 3);
    if (!moveAllowed(face, prevFace)) continue;
    mv[n] = m;
    lb[n] = phase1Bound(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m], depthLeft - 1);
    n++;
  }
  sortMoves(mv, lb, n);
  for (let i = 0; i < n; i++) {
    const m = mv[i];
    path.push(m);
    const stop = dfs1(
      depthLeft - 1,
      twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m],
      Math.floor(m / 3), path, onG1,
    );
    path.pop();
    if (stop || aborted) return stop;
  }
  return false;
}

// Level enumeration: iterative DFS over phase-1 prefixes of exact
// length d1, with G1 leaves completed by phase 2 in chunks. Children
// are ordered by their phase-1 lower bound so promising prefixes
// come first; each
// chunk of leaves is sorted by phase-2 lower bound before completion,
// so a budget that runs out mid-level has still spent its phase-2
// work on the best prefixes found so far. Strong bounds run once per
// node at frame entry (exact phase-1 distance inside its radius,
// three-table bound outside it, plus the two total-length corner
// bounds); the child loop uses only small cache-sized tables.
const FR_T = new Int32Array(40), FR_F = new Int32Array(40), FR_S = new Int32Array(40);
const FR_C = new Int32Array(40), FR_PF = new Int32Array(40);
const FR_N = new Int32Array(40), FR_IDX = new Int32Array(40);
const FR_MV = [], FR_KEY = [];
for (let d = 0; d < 40; d++) { FR_MV.push(new Int32Array(18)); FR_KEY.push(new Int32Array(18)); }
const PATH_ARR = new Int32Array(40);
const CHUNK_LEAVES = 500;
// Allowed moves per previous face (index prevFace + 1), precomputed
// so the child loop needs no per-move face arithmetic.
const MOVES_BY_PREV = [];
for (let pf = -1; pf < 6; pf++) {
  const list = [];
  for (let m = 0; m < 18; m++) if (moveAllowed(Math.floor(m / 3), pf)) list.push(m);
  MOVES_BY_PREV.push(list);
}

// Expand the frame at `depth`: entry bounds, then the ordered child
// list. Returns the child count (0 when pruned).
function expandFrame(depth, d1, bestLen) {
  const twist = FR_T[depth], flip = FR_F[depth], slice = FR_S[depth];
  const corner = FR_C[depth], prevFace = FR_PF[depth];
  const depthLeft = d1 - depth;
  FR_IDX[depth] = 0;
  if (phase1Bound(twist, flip, slice, depthLeft) > depthLeft) { FR_N[depth] = 0; return 0; }
  if (depth + cornerDist18[corner] >= bestLen) { FR_N[depth] = 0; return 0; }
  if (d1 + cornerReachLB[depthLeft * 40320 + corner] >= bestLen) { FR_N[depth] = 0; return 0; }
  const mv = FR_MV[depth], keyA = FR_KEY[depth];
  const allowed = MOVES_BY_PREV[prevFace + 1];
  let n = 0;
  for (let i = 0; i < allowed.length; i++) {
    const m = allowed[i];
    const nt = twistMove[twist * 18 + m];
    const nf = flipMove[flip * 18 + m];
    const ns = sliceMove[slice * 18 + m];
    // Child pre-checks: the two slice projections, plus the corner
    // total-length bounds (cheaper here than after descending). The
    // ordering key estimates the child's total-length bound from the
    // corner side, bringing low-lb2 leaves into early chunks.
    const a = pruneTwistSlice[nt * 495 + ns];
    const b = pruneFlipSlice[nf * 495 + ns];
    if ((a > b ? a : b) > depthLeft - 1) continue;
    const ncorner = cornerMove18[corner * 18 + m];
    const cd = cornerDist18[ncorner];
    if (depth + 1 + cd >= bestLen) continue;
    const cr = cornerReachLB[(depthLeft - 1) * 40320 + ncorner];
    if (d1 + cr >= bestLen) continue;
    mv[n] = m;
    keyA[n] = cd + cr;
    n++;
  }
  // Insertion sort by (key, move): child lists are short and nearly
  // ordered by construction; deterministic.
  for (let i = 1; i < n; i++) {
    const m = mv[i], k = keyA[i];
    let j = i - 1;
    while (j >= 0 && (keyA[j] > k || (keyA[j] === k && mv[j] > m))) {
      mv[j + 1] = mv[j]; keyA[j + 1] = keyA[j]; j--;
    }
    mv[j + 1] = m; keyA[j + 1] = k;
  }
  FR_N[depth] = n;
  return n;
}

// Enumerate one level, resumably. `ctx` carries the incumbent across
// chunks and levels: { best, bestLen }. `ds` carries the enumeration
// state across budget rounds: when the budget runs out mid-level, the
// DFS stack and any unprocessed leaves are saved into ds and the next
// round continues exactly there, instead of re-enumerating the level.
// Returns true when the level was fully enumerated.
function saveFrames(ds, depth, leaves, leafIdx, sorted) {
  ds.frT = FR_T.slice(); ds.frF = FR_F.slice(); ds.frS = FR_S.slice();
  ds.frC = FR_C.slice(); ds.frPF = FR_PF.slice();
  ds.frN = FR_N.slice(); ds.frIdx = FR_IDX.slice();
  ds.frMV = FR_MV.map((a) => a.slice());
  ds.frKey = FR_KEY.map((a) => a.slice());
  ds.pathArr = PATH_ARR.slice();
  ds.depth = depth;
  ds.leaves = leaves;
  ds.leafIdx = leafIdx;
  ds.sorted = sorted;
}
function restoreFrames(ds) {
  FR_T.set(ds.frT); FR_F.set(ds.frF); FR_S.set(ds.frS);
  FR_C.set(ds.frC); FR_PF.set(ds.frPF);
  FR_N.set(ds.frN); FR_IDX.set(ds.frIdx);
  for (let d = 0; d < 40; d++) { FR_MV[d].set(ds.frMV[d]); FR_KEY[d].set(ds.frKey[d]); }
  PATH_ARR.set(ds.pathArr);
}
function enumerateLevel(start, d1, ctx, ds) {
  if (d1 === 0) {
    // Degenerate level: the empty prefix, a leaf iff start is in G1.
    if (twistCoord(start) === 0 && flipCoord(start) === 0 && sliceCoord(start) === SLICE_GOAL) {
      const corner = cornerCoord(start), ud = udEdgeCoord(start), sp = slicePermCoord(start);
      if (phase2LBX(corner, ud, sp) < ctx.bestLen) {
        const p2 = searchPhase2(corner, ud, sp, ctx.bestLen - 1);
        if (p2 !== null) {
          const cand = compress(p2);
          if (cand.length < ctx.bestLen) { ctx.best = cand; ctx.bestLen = cand.length; }
        }
      }
    }
    return true;
  }
  let depth, leaves, leafIdx, sorted;
  if (ds.started && ds.d1 === d1) {
    restoreFrames(ds);
    depth = ds.depth;
    leaves = ds.leaves;
    leafIdx = ds.leafIdx;
    sorted = ds.sorted;
  } else {
    FR_T[0] = twistCoord(start); FR_F[0] = flipCoord(start); FR_S[0] = sliceCoord(start);
    FR_C[0] = cornerCoord(start); FR_PF[0] = -1;
    expandFrame(0, d1, ctx.bestLen);
    depth = 0;
    leaves = [];
    leafIdx = 0;
    sorted = false;
    ds.started = true;
    ds.d1 = d1;
  }
  // Complete pending leaves (sorted by phase-2 lower bound) until
  // they run out or the budget does. Returns with aborted set when
  // the budget ran out mid-chunk; leafIdx then points at the next
  // unprocessed leaf.
  const processPending = () => {
    if (!sorted) {
      leaves.sort((x, y) => {
        if (x.lb2 !== y.lb2) return x.lb2 - y.lb2;
        if (x.k1 !== y.k1) return x.k1 - y.k1;
        return x.k2 - y.k2;
      });
      sorted = true;
      leafIdx = 0;
    }
    while (leafIdx < leaves.length) {
      const leaf = leaves[leafIdx];
      if (d1 + leaf.lb2 >= ctx.bestLen) { leafIdx = leaves.length; break; }
      const p2 = searchPhase2(leaf.corner, leaf.ud, leaf.sp, ctx.bestLen - d1 - 1);
      if (aborted) break; // leaf not consumed; resume reprocesses it
      if (p2 !== null) {
        const cand = compress(leaf.path.concat(p2));
        if (cand.length < ctx.bestLen) { ctx.best = cand; ctx.bestLen = cand.length; }
      }
      leafIdx++;
    }
    if (leafIdx >= leaves.length) { leaves = []; leafIdx = 0; sorted = false; }
  };
  processPending();
  if (aborted) { saveFrames(ds, depth, leaves, leafIdx, sorted); return false; }
  while (depth >= 0) {
    if (FR_IDX[depth] >= FR_N[depth]) { depth--; continue; }
    if (nodesLeft <= 0) { aborted = true; break; } // check before consuming the child
    nodesLeft--;
    const m = FR_MV[depth][FR_IDX[depth]++];
    const nt = twistMove[FR_T[depth] * 18 + m];
    const nf = flipMove[FR_F[depth] * 18 + m];
    const ns = sliceMove[FR_S[depth] * 18 + m];
    const ncorner = cornerMove18[FR_C[depth] * 18 + m];
    PATH_ARR[depth] = m;
    if (depth + 1 === d1) {
      // Child bounds already guarantee G1 here; verify cheaply anyway.
      if (nt === 0 && nf === 0 && ns === SLICE_GOAL) {
        const path = [];
        let k1 = 0, k2 = 0;
        for (let k = 0; k < d1; k++) {
          const mv = PATH_ARR[k];
          path.push(mv);
          if (k < 10) k1 = k1 * 18 + mv; else k2 = k2 * 18 + mv;
        }
        const cubie = applySeqFast(start, path);
        const ud = permCoordRange(cubie.ep, 0, 8, 0);
        const sp = permCoordRange(cubie.ep, 8, 4, 8);
        leaves.push({ path, corner: ncorner, ud, sp, lb2: phase2LBX(ncorner, ud, sp), k1, k2 });
        sorted = false;
        if (leaves.length >= CHUNK_LEAVES) {
          processPending();
          if (aborted) break;
        }
      }
      continue;
    }
    depth++;
    FR_T[depth] = nt; FR_F[depth] = nf; FR_S[depth] = ns; FR_C[depth] = ncorner;
    FR_PF[depth] = Math.floor(m / 3);
    expandFrame(depth, d1, ctx.bestLen);
  }
  if (aborted) { saveFrames(ds, depth, leaves, leafIdx, sorted); return false; }
  processPending();
  if (aborted) { saveFrames(ds, depth, leaves, leafIdx, sorted); return false; }
  ds.started = false;
  return true;
}

function compress(moves) {
  const out = [];
  for (const m of moves) {
    const face = Math.floor(m / 3), power = (m % 3) + 1;
    if (out.length > 0 && Math.floor(out[out.length - 1] / 3) === face) {
      const prevPower = (out[out.length - 1] % 3) + 1;
      const sum = (prevPower + power) % 4;
      out.pop();
      if (sum !== 0) out.push(face * 3 + sum - 1);
    } else {
      out.push(m);
    }
  }
  return out;
}

function inverseCubie(c) {
  const inv = identityCubie();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}

// Quick solution in one direction: shortest phase-1 prefix, then an
// optimal phase 2 for it. Budget-free and fast; also yields lb1, a
// lower bound on any solution length in this direction.
function quickDirection(start) {
  nodesLeft = Number.MAX_SAFE_INTEGER;
  aborted = false;
  let best = null;
  const lb1 = phase1LB(twistCoord(start), flipCoord(start), sliceCoord(start));
  for (let d1 = lb1; best === null && d1 <= 12; d1++) {
    enumeratePhase1(start, d1, (path) => {
      const cubie = applySeq(start, path);
      const p2 = searchPhase2(cornerCoord(cubie), udEdgeCoord(cubie), slicePermCoord(cubie), 24);
      if (p2 !== null) { best = compress(path.concat(p2)); return true; }
      return false;
    });
  }
  return { best, lb1 };
}

// One direction of the two-phase search. Phase-1 prefixes are
// enumerated level by level and completed in order of increasing
// phase-2 lower bound, so the node budget is spent on the prefixes
// most likely to beat the incumbent. `seedBest` is an incumbent length
// to beat; only strictly shorter solutions replace it. Returns the
// best solution found (null when the incumbent wins), the nodes used,
// and whether the enumeration completed (which proves no shorter
// solution exists in this direction).
function solveDirection(start, quick, seedBest, budget, ds) {
  let best = quick.best;
  const lb1 = quick.lb1;
  if (best === null) return { best: null, lb1, used: 0, complete: false };
  let bestLen = Math.min(best.length, seedBest);
  if (best.length > bestLen) best = null; // incumbent wins so far
  nodesLeft = budget;
  aborted = false;
  let complete = true;
  const ctx = { best, bestLen };
  // Levels completed in earlier rounds are skipped: they were
  // enumerated under a looser (or equal) incumbent, so their leaf
  // processing already covered every leaf that could beat the
  // current one. The partial level where the budget ran out resumes
  // from its saved stack.
  for (let d1 = Math.max(lb1, ds.levelsDone + 1); d1 < ctx.bestLen; d1++) {
    if (nodesLeft <= 0) { complete = false; break; }
    const done = enumerateLevel(start, d1, ctx, ds);
    if (done) ds.levelsDone = d1;
    else complete = false;
    if (aborted) { complete = false; break; }
  }
  if (ctx.bestLen <= ds.levelsDone + 1) complete = true;
  const used = budget - Math.max(0, nodesLeft);
  return { best: ctx.best, lb1, used, complete };
}

// Forward + inverse with the same per-direction budget. The returned lb
// bounds any solution of the cube (an inverted solution solves the
// inverse cube at the same length), so best.length - lb is the most the
// answer could still improve.
function solveBoth(start, budget, seedBest, quickF, quickI, dsF, dsI) {
  // seedBest is the incumbent length (best quick solution either way);
  // both directions search only for strictly shorter solutions, which
  // tightens every pruning bound from the start. Returns the best
  // improvement found, or null when the incumbent stands.
  let best = null;
  let bestLen = seedBest;
  const fwd = solveDirection(start, quickF, bestLen, budget, dsF);
  if (fwd.best !== null && fwd.best.length < bestLen) { best = fwd.best; bestLen = fwd.best.length; }
  const inv = solveDirection(inverseCubie(start), quickI, bestLen, budget, dsI);
  if (inv.best !== null) {
    const cand = compress(invertMoves(inv.best));
    if (cand.length < bestLen) { best = cand; bestLen = cand.length; }
  }
  return {
    best,
    lb: Math.max(fwd.lb1, inv.lb1),
    used: fwd.used + inv.used,
    complete: fwd.complete && inv.complete,
  };
}

function moveName(m) {
  return FACE_LETTER[Math.floor(m / 3)] + MOVE_SUFFIX[m % 3];
}

// ---------- main ----------
function main() {
  const inputRoot = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputRoot = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  let ids = [];
  try {
    ids = readdirSync(inputRoot)
      .filter((name) => {
        try { return statSync(join(inputRoot, name)).isDirectory(); } catch { return false; }
      })
      .sort();
  } catch { ids = []; }
  if (ids.length === 0) ids = ['i001', 'i002', 'i003', 'i004', 'i005', 'i006', 'i007', 'i008', 'i009', 'i010'];
  const jobs = ids.map((id) => {
    let cubie = null;
    try {
      const raw = readFileSync(join(inputRoot, id, 'cube.txt'), 'utf8');
      const cleaned = raw.replace(/[^URFDLB]/g, '').slice(0, 54);
      cubie = cleaned.length === 54 ? faceletToCubie(cleaned) : null;
    } catch { cubie = null; }
    return { id, cubie, best: null, lb: 0, budget: BASE_BUDGET, complete: false };
  });
  // Quick solutions first (cheap): their gaps over the lower bound set
  // each cube's share of the optimisation pool.
  let gapSum = 0;
  for (const job of jobs) {
    if (!job.cubie) continue;
    if (isSolved(job.cubie)) { job.best = []; job.complete = true; continue; }
    job.quickF = quickDirection(job.cubie);
    job.quickI = quickDirection(inverseCubie(job.cubie));
    let quickLen = 100;
    if (job.quickF.best) quickLen = Math.min(quickLen, job.quickF.best.length);
    if (job.quickI.best) quickLen = Math.min(quickLen, job.quickI.best.length);
    job.lb = Math.max(job.quickF.lb1, job.quickI.lb1);
    job.gap = Math.max(0, quickLen - job.lb);
    gapSum += job.gap;
    // Incumbent: the shorter quick solution (inverse one inverted).
    job.best = job.quickF.best;
    if (job.quickI.best) {
      const candI = compress(invertMoves(job.quickI.best));
      if (!job.best || candI.length < job.best.length) job.best = candI;
    }
    job.dsF = { levelsDone: -1 };
    job.dsI = { levelsDone: -1 };
  }
  // Round 1: base budget plus a gap-proportional share of the pool.
  const POOL_ROUND1 = POOL_BUDGET;
  let leftover = 0;
  for (const job of jobs) {
    if (!job.cubie || !job.best || job.complete) continue;
    const share = gapSum > 0 ? Math.floor((POOL_ROUND1 * job.gap) / gapSum) : 0;
    job.budget = Math.min(BUDGET_CAP, BASE_BUDGET + share);
    const r = solveBoth(job.cubie, job.budget, job.best.length, job.quickF, job.quickI, job.dsF, job.dsI);
    if (r.best !== null && r.best.length < job.best.length) job.best = r.best;
    job.lb = r.lb;
    job.complete = r.complete || job.best.length <= job.lb;
    leftover += 2 * job.budget - r.used;
  }
  // Later rounds: nodes returned by finished cubes go to the cubes
  // still short of their lower bound, in proportion to the remaining
  // gap. Directions resume their enumeration where the budget ran
  // out, so the extra nodes buy new search directly.
  for (let round = 0; round < 3 && leftover > 0; round++) {
    const open = jobs.filter((j) => j.cubie && j.best && !j.complete && j.best.length > j.lb);
    if (open.length === 0) break;
    let gap2 = 0;
    for (const j of open) gap2 += j.best.length - j.lb;
    let spent = 0;
    for (const job of open) {
      const share = Math.floor((leftover * (job.best.length - job.lb)) / gap2);
      const budget2 = Math.floor(share / 2);
      if (budget2 <= 0) continue;
      const r = solveBoth(job.cubie, budget2, job.best.length, job.quickF, job.quickI, job.dsF, job.dsI);
      spent += r.used;
      if (r.best !== null && r.best.length < job.best.length) job.best = r.best;
      job.complete = r.complete || job.best.length <= job.lb;
    }
    leftover -= spent;
    if (spent === 0) break;
  }
  for (const job of jobs) {
    const outDir = join(outputRoot, job.id);
    const outFile = join(outDir, 'solution.txt');
    // '\n' alone is the empty solution, in format (as the starter writes).
    const text = job.best ? job.best.map(moveName).join(' ') + '\n' : '\n';
    try {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(outFile, text, 'utf8');
    } catch { /* keep going */ }
  }
}
main();
