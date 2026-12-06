// Rubik's Cube solver for rubiks-cube-solver-01 (make.fun, program/v1).
//
// A from-scratch implementation of the classic two-phase method (Herbert
// Kociemba's published algorithm): phase 1 drives the cube into the subgroup
// <U, D, R2, L2, F2, B2> using the (twist, flip, slice) coordinates, phase 2
// finishes inside that subgroup with the (corner permutation, edge
// permutation, slice permutation) coordinates. All move and pruning tables
// are generated programmatically at startup; both phases use IDA* search.
// On top of the plain method, an optimisation loop enumerates phase-1
// solutions by increasing length and keeps the shortest total, and the whole
// search is also run on the inverse cube. All budgets are node counts, never
// the clock, so two runs produce byte-identical output.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. Faces U, R, F, D, L, B; corners URF, UFL, ULB, UBR, DFR, DLF,
// DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR. A move
// number is face * 3 + power (0 = quarter clockwise, 1 = half, 2 = counter).
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';

// The six basic quarter turns as cubie permutations/orientation deltas (the
// cube's definition, shared with the task's generator and checker).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet layout of the net (positions in the 54-letter string), used to read
// cube.txt into cubie form.
const f9 = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f9('U', 9), f9('R', 1), f9('F', 3)], [f9('U', 7), f9('F', 1), f9('L', 3)],
  [f9('U', 1), f9('L', 1), f9('B', 3)], [f9('U', 3), f9('B', 1), f9('R', 3)],
  [f9('D', 3), f9('F', 9), f9('R', 7)], [f9('D', 1), f9('L', 9), f9('F', 7)],
  [f9('D', 7), f9('B', 9), f9('L', 7)], [f9('D', 9), f9('R', 9), f9('B', 7)],
];
const EDGE_FACELET = [
  [f9('U', 6), f9('R', 2)], [f9('U', 8), f9('F', 2)], [f9('U', 4), f9('L', 2)], [f9('U', 2), f9('B', 2)],
  [f9('D', 6), f9('R', 8)], [f9('D', 2), f9('F', 8)], [f9('D', 4), f9('L', 8)], [f9('D', 8), f9('B', 8)],
  [f9('F', 6), f9('R', 4)], [f9('F', 4), f9('L', 6)], [f9('B', 6), f9('L', 4)], [f9('B', 4), f9('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Cubie arrays are plain number arrays: cp[8], co[8], ep[12], eo[12].
function fromFacelets(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    for (let j = 0; j < 8; j++) {
      const cc = CORNER_COLOR[j];
      if (cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2) { cp[i] = j; break; }
    }
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    for (let j = 0; j < 12; j++) {
      const ec = EDGE_COLOR[j];
      if (ec[0] === a && ec[1] === b) { ep[i] = j; eo[i] = 0; break; }
      if (ec[0] === b && ec[1] === a) { ep[i] = j; eo[i] = 1; break; }
    }
  }
  return { cp, co, ep, eo };
}

// Move tables at the cubie level: MOVE_CP[m][i] etc. for the 18 moves.
const MOVE_CP = [], MOVE_CO = [], MOVE_EP = [], MOVE_EO = [];
for (let face = 0; face < 6; face++) {
  let cur = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let p = 0; p < 3; p++) {
    const b = BASIC[face];
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let i = 0; i < 8; i++) { ncp[i] = cur.cp[b.cp[i]]; nco[i] = (cur.co[b.cp[i]] + b.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { nep[i] = cur.ep[b.ep[i]]; neo[i] = (cur.eo[b.ep[i]] + b.eo[i]) % 2; }
    cur = { cp: ncp, co: nco, ep: nep, eo: neo };
    MOVE_CP.push(cur.cp); MOVE_CO.push(cur.co); MOVE_EP.push(cur.ep); MOVE_EO.push(cur.eo);
  }
}

function applyMove(c, m) {
  const mcp = MOVE_CP[m], mco = MOVE_CO[m], mep = MOVE_EP[m], meo = MOVE_EO[m];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[mcp[i]]; co[i] = (c.co[mcp[i]] + mco[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[mep[i]]; eo[i] = (c.eo[mep[i]] + meo[i]) % 2; }
  return { cp, co, ep, eo };
}

const INV_MOVE = [];
for (let m = 0; m < 18; m++) INV_MOVE.push((m - (m % 3)) + [2, 1, 0][m % 3]);

function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates. Phase 1: twist (3^7), flip (2^11), slice (C(12,4), the set of
// positions holding the four middle-slice edges). Phase 2: corner permutation
// (8!), permutation of the eight U/D edges (8!), slice permutation (4!).
// ---------------------------------------------------------------------------

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495;
const N_CPERM = 40320, N_EPERM = 40320, N_SPERM = 24;
const SLICE_SOLVED = 494; // slice edges on positions 8..11 in this ranking

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const BINOM = [];
for (let n = 0; n <= 12; n++) { BINOM.push([]); for (let k = 0; k <= 12; k++) BINOM[n].push(k > n ? 0 : FACT[n] / (FACT[k] * FACT[n - k])); }

function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function flipOf(eo) { let t = 0; for (let i = 0; i < 11; i++) t = t * 2 + eo[i]; return t; }
function sliceOf(ep) {
  let s = 0, seen = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { s += BINOM[i][seen + 1]; seen++; }
  return s;
}
function permRank(a, n) {
  let r = 0;
  for (let i = 0; i < n; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++; r += c * FACT[n - 1 - i]; }
  return r;
}
function permUnrank(r, n, base) {
  const a = new Array(n), avail = [];
  for (let i = 0; i < n; i++) avail.push(base + i);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; const k = (r / f) | 0; r -= k * f; a[i] = avail.splice(k, 1)[0]; }
  return a;
}

// Representative cubes for building coordinate move tables.
function cubeForTwist(t) {
  const co = new Array(8).fill(0); let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; t = (t / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co, ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
}
function cubeForFlip(t) {
  const eo = new Array(12).fill(0); let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = t % 2; t = (t / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo };
}
function cubeForSlice(s) {
  // Positions of the slice edges from the combination rank, filled in order.
  const isSlicePos = new Array(12).fill(false);
  let r = s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (BINOM[p + 1][k] <= r) p++;
    isSlicePos[p] = true; r -= BINOM[p][k];
  }
  const ep = new Array(12); let ud = 0, sl = 8;
  for (let i = 0; i < 12; i++) ep[i] = isSlicePos[i] ? sl++ : ud++;
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
}

// Coordinate move tables, generated once: table[coord * 18 + move].
function buildCoordTable(size, rep, read) {
  const tab = new Int32Array(size * 18);
  for (let c = 0; c < size; c++) {
    const cube = rep(c);
    for (let m = 0; m < 18; m++) tab[c * 18 + m] = read(applyMove(cube, m));
  }
  return tab;
}

let twistMove, flipMove, sliceMove, cpermMove, epermMove, spermMove;
let pruneTS, pruneFS, pruneCS, pruneES;
let tablesReady = false;

function buildTables() {
  if (tablesReady) return;
  tablesReady = true;
  twistMove = buildCoordTable(N_TWIST, cubeForTwist, (c) => twistOf(c.co));
  flipMove = buildCoordTable(N_FLIP, cubeForFlip, (c) => flipOf(c.eo));
  sliceMove = buildCoordTable(N_SLICE, cubeForSlice, (c) => sliceOf(c.ep));
  cpermMove = buildCoordTable(N_CPERM, (r) => ({ cp: permUnrank(r, 8, 0), co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) }), (c) => permRank(c.cp, 8));
  epermMove = buildCoordTable(N_EPERM, (r) => {
    const ep = permUnrank(r, 8, 0); ep.push(8, 9, 10, 11);
    return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
  }, (c) => permRank(c.ep.slice(0, 8), 8));
  spermMove = buildCoordTable(N_SPERM, (r) => {
    const tail = permUnrank(r, 4, 8);
    return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, ...tail], eo: new Array(12).fill(0) };
  }, (c) => permRank(c.ep.slice(8).map((x) => x - 8), 4));

  pruneTS = buildPrune(N_TWIST, N_SLICE, twistMove, sliceMove, 0, SLICE_SOLVED, null);
  pruneFS = buildPrune(N_FLIP, N_SLICE, flipMove, sliceMove, 0, SLICE_SOLVED, null);
  pruneCS = buildPrune(N_CPERM, N_SPERM, cpermMove, spermMove, 0, 0, P2_MOVES);
  pruneES = buildPrune(N_EPERM, N_SPERM, epermMove, spermMove, 0, 0, P2_MOVES);
  // Extra tables for the unrestricted completion search (all 18 moves).
}

// Breadth-first distances over a product coordinate (a, b). The queue keeps
// the two components in parallel arrays so the inner loop needs no division.
function buildPrune(nA, nB, moveA, moveB, startA, startB, moveSet) {
  const dist = new Uint8Array(nA * nB).fill(255);
  const qa = new Int32Array(nA * nB);
  const qb = new Int32Array(nA * nB);
  let qh = 0, qt = 0;
  dist[startA * nB + startB] = 0;
  qa[qt] = startA; qb[qt] = startB; qt++;
  const moves = moveSet ?? ALL_MOVES;
  while (qh < qt) {
    const a = qa[qh], b = qb[qh]; qh++;
    const d = dist[a * nB + b] + 1;
    const aBase = a * 18, bBase = b * 18;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const na = moveA[aBase + m], nb = moveB[bBase + m];
      const nxt = na * nB + nb;
      if (dist[nxt] === 255) { dist[nxt] = d; qa[qt] = na; qb[qt] = nb; qt++; }
    }
  }
  return dist;
}

const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------------------
// Search. IDA* over the coordinates with the pruning tables; a shared node
// budget (counted in expanded nodes) bounds the optimisation work.
// ---------------------------------------------------------------------------

const BUDGET_ERR = new Error('budget');
const TP_BUDGET = 6000000;   // nodes per orientation for the two-phase pass

function mergePass(moves) {
  // Merge adjacent turns of the same face (the only length reduction a
  // concatenation at the phase boundary can need).
  const st = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    if (st.length > 0 && ((st[st.length - 1] / 3) | 0) === face) {
      const q = (st[st.length - 1] % 3) + 1 + (m % 3) + 1; // total quarter turns
      st.pop();
      if (q % 4 !== 0) st.push(face * 3 + ((q % 4) - 1));
    } else st.push(m);
  }
  return st;
}

// Phase-2 IDA*: shortest solution of at most `limit` moves for the given
// phase-2 coordinates, or null. Path is left in `path` on success.
function phase2Solve(cperm, eperm, sperm, limit, budget) {
  const path = [];
  let nextBound = Infinity;
  function dfs(cp, ep, sp, depth, bound, lastFace) {
    if (++budget.n > budget.limit) throw BUDGET_ERR;
    const h = Math.max(pruneCS[cp * 24 + sp], pruneES[ep * 24 + sp]);
    const f = depth + h;
    if (f > bound) { if (f < nextBound) nextBound = f; return false; }
    if (h === 0) return true;
    const lastAxis = lastFace % 3;
    for (let i = 0; i < P2_MOVES.length; i++) {
      const m = P2_MOVES[i];
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      if (lastFace >= 0 && face % 3 === lastAxis && face < lastFace) continue;
      path.push(m);
      if (dfs(cpermMove[cp * 18 + m], epermMove[ep * 18 + m], spermMove[sp * 18 + m], depth + 1, bound, face)) return true;
      path.pop();
    }
    return false;
  }
  let bound = Math.max(pruneCS[cperm * 24 + sperm], pruneES[eperm * 24 + sperm]);
  while (bound <= limit) {
    nextBound = Infinity;
    if (dfs(cperm, eperm, sperm, 0, bound, -1)) return path.slice();
    bound = nextBound;
  }
  return null;
}

// Enumerate phase-1 sequences of length exactly d1 ending in the subgroup;
// cb(path, cubeAfter) may return true to stop the enumeration early. Internal
// nodes track only the three coordinates (no cubie arithmetic); the leaf
// cube is rebuilt from the path when a goal is reached.
function enumPhase1(cubie, d1, budget, cb) {
  const path = [];
  function dfs(tw, fl, sl, depth, lastFace) {
    if (++budget.n > budget.limit) throw BUDGET_ERR;
    const rem = d1 - depth;
    const h = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
    if (h > rem) return false;
    if (h === 0) {
      // At the goal early: the prefix is a shorter solution, handled at its
      // own depth. Exactly at depth d1 it is this depth's goal.
      if (rem > 0) return false;
      let after = cubie;
      for (let i = 0; i < path.length; i++) after = applyMove(after, path[i]);
      return cb(path, after);
    }
    const lastAxis = lastFace % 3;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      if (lastFace >= 0 && face % 3 === lastAxis && face < lastFace) continue;
      path.push(m);
      const stop = dfs(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth + 1, face);
      path.pop();
      if (stop) return true;
    }
    return false;
  }
  dfs(twistOf(cubie.co), flipOf(cubie.eo), sliceOf(cubie.ep), 0, -1);
}

function firstSolution(cubie, budget, ctx) {
  const tw = twistOf(cubie.co), fl = flipOf(cubie.eo), sl = sliceOf(cubie.ep);
  const h1 = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
  for (let d1 = h1; d1 <= 20; d1++) {
    let done = false;
    enumPhase1(cubie, d1, budget, (path1, after) => {
      const cp2 = permRank(after.cp, 8);
      const ep2 = permRank(after.ep.slice(0, 8), 8);
      const sp2 = permRank(after.ep.slice(8).map((x) => x - 8), 4);
      const sol2 = phase2Solve(cp2, ep2, sp2, 30, budget);
      if (sol2 !== null) { ctx.emit(path1.concat(sol2)); done = true; }
      return done;
    });
    if (done) return;
  }
}

// Full optimisation search over one cube orientation (the cube itself or its
// inverse). ctx.emit(moves) is called with every improving candidate's raw
// concatenation; ctx.bestLen() gives the incumbent total length.
function runSearch(cubie, budget, ctx) {
  const tw = twistOf(cubie.co), fl = flipOf(cubie.eo), sl = sliceOf(cubie.ep);
  const h1 = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
  for (let d1 = h1; d1 <= 20; d1++) {
    if (d1 >= ctx.bestLen()) break;
    enumPhase1(cubie, d1, budget, (path1, after) => {
      const cp2 = permRank(after.cp, 8);
      const ep2 = permRank(after.ep.slice(0, 8), 8);
      const sp2 = permRank(after.ep.slice(8).map((x) => x - 8), 4);
      const h2 = Math.max(pruneCS[cp2 * 24 + sp2], pruneES[ep2 * 24 + sp2]);
      const limit2 = ctx.bestLen() === Infinity ? 30 : ctx.bestLen() - d1 - 1 + (path1.length > 0 ? 1 : 0);
      if (h2 <= limit2) {
        const sol2 = phase2Solve(cp2, ep2, sp2, limit2, budget);
        if (sol2 !== null) ctx.emit(path1.concat(sol2));
      }
      return d1 >= ctx.bestLen();
    });
  }
}

function solveCubie(cubie) {
  buildTables();
  let best = null;
  const ctx = {
    bestLen: () => (best === null ? Infinity : best.length),
    emit: (moves) => {
      const merged = mergePass(moves);
      if (best === null || merged.length < best.length) best = merged;
    },
  };
  const variants = [cubie, invertCube(cubie)];
  for (let v = 0; v < 2; v++) {
    // Solve the inverse cube in round 2; a solution t1..tk of the inverse
    // maps back to inverse(tk)..inverse(t1) on the original, same length.
    const vctx = v === 0 ? ctx : {
      bestLen: ctx.bestLen,
      emit: (moves) => ctx.emit(moves.slice().reverse().map((m) => INV_MOVE[m])),
    };
    // Pass 0: guarantee an incumbent solution for this orientation.
    if (best === null) {
      try { firstSolution(variants[v], { n: 0, limit: TP_BUDGET }, vctx); } catch (e) { if (e !== BUDGET_ERR) throw e; }
    }
    // Pass 1: plain two-phase optimisation.
    try { runSearch(variants[v], { n: 0, limit: TP_BUDGET }, vctx); } catch (e) { if (e !== BUDGET_ERR) throw e; }
    if (best !== null && best.length <= 14) break; // 14 <= every par: perfect
  }
  return best;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cubie = fromFacelets(s);
    const sol = solveCubie(cubie);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (sol === null ? [] : sol).map(moveName).join(' ') + '\n');
  }
}

main();
