// Rubik's Cube solver for make.fun `rubiks-cube-solver-01-run-20261206`.
//
// Two-phase (Kociemba) solver with optimal-style enumeration:
//   phase 1 drives twist / flip / UD-slice coordinates to the G1 subgroup,
//   phase 2 solves corner perm / UD-edge perm / slice-edge perm with the
//   10 G1 moves. A quick two-phase solution is found first, then phase-1
//   prefixes are enumerated in increasing length and each is completed
//   with an optimal phase-2 IDA* search, keeping the shortest total.
//   The optimisation is bounded by a deterministic node budget (never by
//   wall clock), so two runs produce byte-identical output.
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

// ---------- search ----------
// Deterministic work budgets, counted in search nodes, never in
// wall-clock time. Every cube gets a base budget per direction (forward
// + inverse) plus a share of a pool in proportion to its quick
// solution's gap over a lower bound, so hard cubes get more search.
// Calibrated so the whole set finishes well inside the 60 s sandbox
// wall (the grader's machine can be slower than this one).
const BASE_BUDGET = 1750000;
const POOL_BUDGET = 45000000;
const BUDGET_CAP = 15000000;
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

// Phase-2 IDA*: returns move array (length <= maxDepth) or null.
function searchPhase2(corner, ud, sp, maxDepth) {
  const key = (corner * 40320 + ud) * 24 + sp;
  const hit = PHASE2_CACHE.get(key);
  if (hit) {
    if (hit.path) return hit.path.length <= maxDepth ? hit.path.slice() : null;
    if (hit.lb > maxDepth) return null;
  }
  const lb = Math.max(phase2LB(corner, ud, sp), hit ? hit.lb : 0);
  for (let depth = lb; depth <= maxDepth; depth++) {
    const path = [];
    if (dfs2(depth, corner, ud, sp, -1, path)) {
      if (PHASE2_CACHE.size >= PHASE2_CACHE_MAX) PHASE2_CACHE.clear();
      PHASE2_CACHE.set(key, { path: path.slice(), lb: depth });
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
  if (phase1LB(twist, flip, slice) > depthLeft) return false;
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
    lb[n] = phase1LB(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m]);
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
function invertMoves(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const face = Math.floor(moves[i] / 3);
    const power = (moves[i] % 3) + 1;
    out.push(face * 3 + ((4 - power) % 4) - 1);
  }
  return out;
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

// One direction of the two-phase search: quick solution first, then
// phase-1 prefixes enumerated by increasing length, each completed with
// an optimal phase-2 search, under the node budget. `seedBest` is an
// incumbent length to beat; only strictly shorter solutions replace it.
// Returns { best, lb1 }: best is null when the incumbent wins.
function solveDirection(start, seedBest, budget) {
  const q = quickDirection(start);
  let best = q.best;
  const lb1 = q.lb1;
  if (best === null) return { best: null, lb1 }; // unreachable for a solvable cube
  let bestLen = Math.min(best.length, seedBest);
  if (best.length > bestLen) best = null; // incumbent wins so far
  nodesLeft = budget;
  aborted = false;
  for (let d1 = lb1; d1 < bestLen && !aborted; d1++) {
    enumeratePhase1(start, d1, (path) => {
      const cubie = applySeq(start, path);
      const corner = cornerCoord(cubie), ud = udEdgeCoord(cubie), sp = slicePermCoord(cubie);
      if (d1 + phase2LB(corner, ud, sp) >= bestLen) return false;
      const p2 = searchPhase2(corner, ud, sp, bestLen - d1 - 1);
      if (p2 !== null) {
        const cand = compress(path.concat(p2));
        if (cand.length < bestLen) { best = cand; bestLen = cand.length; }
      }
      return false;
    });
  }
  return { best, lb1 };
}

// Forward + inverse with the same per-direction budget. The returned lb
// bounds any solution of the cube (an inverted solution solves the
// inverse cube at the same length), so best.length - lb is the most the
// answer could still improve.
function solveBoth(start, budget, seedBest) {
  const fwd = solveDirection(start, seedBest, budget);
  let best = fwd.best;
  let bestLen = best ? best.length : seedBest;
  const inv = solveDirection(inverseCubie(start), bestLen, budget);
  if (inv.best !== null) {
    const cand = compress(invertMoves(inv.best));
    if (cand.length < bestLen) { best = cand; bestLen = cand.length; }
  }
  return { best, lb: Math.max(fwd.lb1, inv.lb1) };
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
    return { id, cubie, best: null, lb: 0, budget: BASE_BUDGET };
  });
  // Quick solutions first (cheap): their gaps over the lower bound set
  // each cube's share of the optimisation pool.
  let gapSum = 0;
  for (const job of jobs) {
    if (!job.cubie) continue;
    if (isSolved(job.cubie)) { job.best = []; continue; }
    const qf = quickDirection(job.cubie);
    const qi = quickDirection(inverseCubie(job.cubie));
    let quickLen = 100;
    if (qf.best) quickLen = Math.min(quickLen, qf.best.length);
    if (qi.best) quickLen = Math.min(quickLen, qi.best.length);
    job.lb = Math.max(qf.lb1, qi.lb1);
    job.gap = Math.max(0, quickLen - job.lb);
    gapSum += job.gap;
  }
  for (const job of jobs) {
    if (!job.cubie || job.best) continue;
    const share = gapSum > 0 ? Math.floor((POOL_BUDGET * job.gap) / gapSum) : 0;
    job.budget = Math.min(BUDGET_CAP, BASE_BUDGET + share);
    const r = solveBoth(job.cubie, job.budget, 100);
    job.best = r.best;
    job.lb = r.lb;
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
