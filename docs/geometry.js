/*
 * forge3d — browser geometry kernel
 * ---------------------------------------------------------------
 * A line-for-line JavaScript port of src/forge3d/geometry/surfaces.py:
 * the same 15 equation-defined shape families, the same ring-stitching
 * mesh builder, the same parameter names and defaults as list_shapes().
 *
 * Pure ES module, no dependencies. Runs in the page and in node.
 */

export const TAU = Math.PI * 2;

/* ------------------------------------------------------------------ */
/* small numeric helpers                                               */
/* ------------------------------------------------------------------ */

export function linspace(a, b, n, endpoint = true) {
  const out = new Float64Array(n);
  if (n === 1) { out[0] = a; return out; }
  const d = endpoint ? (b - a) / (n - 1) : (b - a) / n;
  for (let i = 0; i < n; i++) out[i] = a + i * d;
  return out;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const sgnPow = (v, e) => Math.sign(v) * Math.pow(Math.abs(v), e);

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = norm(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/* ------------------------------------------------------------------ */
/* mesh cleanup — the JS counterpart of trimesh's process=True          */
/* ------------------------------------------------------------------ */

/** Weld coincident vertices, drop degenerate + duplicate faces, drop orphans. */
function finalize(positions, faces, dedupe = true) {
  // 1. weld by quantised position (trimesh.merge_vertices)
  const keyToNew = new Map();
  const remap = new Int32Array(positions.length / 3);
  const newPos = [];
  for (let i = 0; i < remap.length; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const key = `${Math.round(x * 1e6)},${Math.round(y * 1e6)},${Math.round(z * 1e6)}`;
    let v = keyToNew.get(key);
    if (v === undefined) {
      v = newPos.length / 3;
      keyToNew.set(key, v);
      newPos.push(x, y, z);
    }
    remap[i] = v;
  }
  // 2. remap faces, drop degenerate (repeated index or zero area) and duplicates
  const seen = new Set();
  const outFaces = [];
  for (let f = 0; f < faces.length; f += 3) {
    const a = remap[faces[f]], b = remap[faces[f + 1]], c = remap[faces[f + 2]];
    if (a === b || b === c || a === c) continue;
    const ax = newPos[a * 3], ay = newPos[a * 3 + 1], az = newPos[a * 3 + 2];
    const ux = newPos[b * 3] - ax, uy = newPos[b * 3 + 1] - ay, uz = newPos[b * 3 + 2] - az;
    const vx = newPos[c * 3] - ax, vy = newPos[c * 3 + 1] - ay, vz = newPos[c * 3 + 2] - az;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (Math.hypot(cx, cy, cz) < 1e-14) continue;
    if (dedupe) {
      const sorted = [a, b, c].sort((p, q) => p - q).join(',');
      if (seen.has(sorted)) continue;
      seen.add(sorted);
    }
    outFaces.push(a, b, c);
  }
  // 3. drop unreferenced vertices
  const used = new Int32Array(newPos.length / 3).fill(-1);
  const finalPos = [];
  const finalFaces = new Int32Array(outFaces.length);
  for (let i = 0; i < outFaces.length; i++) {
    const old = outFaces[i];
    if (used[old] === -1) {
      used[old] = finalPos.length / 3;
      finalPos.push(newPos[old * 3], newPos[old * 3 + 1], newPos[old * 3 + 2]);
    }
    finalFaces[i] = used[old];
  }
  return { positions: Float64Array.from(finalPos), indices: Uint32Array.from(finalFaces) };
}


/** Make every face wind consistently (trimesh.repair.fix_winding), then
 *  flip the whole shell when its signed volume comes out negative. */
export function fixWinding(mesh) {
  const { positions: P, indices: F } = mesh;
  const nf = F.length / 3;
  const edges = new Map();          // "lo,hi" -> [[face, dir], ...]
  const addEdge = (p, q, f) => {
    const k = p < q ? `${p},${q}` : `${q},${p}`;
    const dir = p < q ? 1 : -1;
    let arr = edges.get(k);
    if (!arr) { arr = []; edges.set(k, arr); }
    arr.push([f, dir]);
  };
  for (let f = 0; f < nf; f++) {
    const a = F[f * 3], b = F[f * 3 + 1], c = F[f * 3 + 2];
    addEdge(a, b, f); addEdge(b, c, f); addEdge(c, a, f);
  }
  const flip = (f) => { const t = F[f * 3 + 1]; F[f * 3 + 1] = F[f * 3 + 2]; F[f * 3 + 2] = t; };
  const seen = new Uint8Array(nf);
  const components = [];
  for (let start = 0; start < nf; start++) {
    if (seen[start]) continue;
    seen[start] = 1;
    const comp = [start];
    const queue = [start];
    while (queue.length) {
      const f = queue.pop();
      const tri = [F[f * 3], F[f * 3 + 1], F[f * 3 + 2]];
      for (let e = 0; e < 3; e++) {
        const p = tri[e], q = tri[(e + 1) % 3];
        const k = p < q ? `${p},${q}` : `${q},${p}`;
        const dirF = p < q ? 1 : -1;
        for (const [g, dirG] of edges.get(k) || []) {
          if (g === f || seen[g]) continue;
          seen[g] = 1;
          if (dirG === dirF) flip(g);   // same direction on a shared edge = inconsistent
          comp.push(g);
          queue.push(g);
        }
      }
    }
    components.push(comp);
  }
  // orient each connected shell outward on its own (a multi-body mesh has
  // no single "outside"), then keep the largest shell's sign as the global one
  const shellVolume = (faces) => {
    let vol = 0;
    for (const f of faces) {
      const a = F[f * 3], b = F[f * 3 + 1], c = F[f * 3 + 2];
      const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
      const bx = P[b * 3], by = P[b * 3 + 1], bz = P[b * 3 + 2];
      const cx = P[c * 3], cy = P[c * 3 + 1], cz = P[c * 3 + 2];
      vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    }
    return vol;
  };
  for (const comp of components) if (shellVolume(comp) < 0) for (const f of comp) flip(f);
  return mesh;
}

/* ------------------------------------------------------------------ */
/* mesh primitives — the three builders every shape is made of          */
/* ------------------------------------------------------------------ */

/**
 * Stitch a stack of rings into a mesh. rings: array of rings, each an
 * array of [x,y,z]. capStart/capEnd: 'flat' | 'apex' | null. loop: close
 * the last ring back to the first (tubes that have no ends).
 */
export function ringsToMesh(rings, capStart = 'flat', capEnd = 'flat', loop = false) {
  const n = rings.length, nu = rings[0].length;
  const positions = [];
  const idx = [];
  for (let r = 0; r < n; r++) {
    const row = new Int32Array(nu);
    for (let i = 0; i < nu; i++) {
      row[i] = positions.length / 3;
      positions.push(rings[r][i][0], rings[r][i][1], rings[r][i][2]);
    }
    idx.push(row);
  }
  const mean = (r) => {
    let x = 0, y = 0, z = 0;
    for (const p of rings[r]) { x += p[0]; y += p[1]; z += p[2]; }
    const m = rings[r].length;
    return [x / m, y / m, z / m];
  };
  const addVertex = (p) => { const v = positions.length / 3; positions.push(p[0], p[1], p[2]); return v; };

  if (capStart === 'apex') idx[0].fill(addVertex(mean(0)));
  if (capEnd === 'apex') idx[n - 1].fill(addVertex(mean(n - 1)));

  const faces = [];
  const rows = [];
  for (let r = 0; r < n - 1; r++) rows.push(r);
  if (loop) rows.push(n - 1);
  for (const r of rows) {
    const r2 = (r + 1) % n;
    const a = idx[r], b = idx[r2];
    for (let i = 0; i < nu; i++) {
      const i2 = (i + 1) % nu;
      faces.push(a[i], b[i], b[i2]);
      faces.push(a[i], b[i2], a[i2]);
    }
  }
  if (capStart === 'flat') {
    const c = addVertex(mean(0)), ring = idx[0];
    for (let i = 0; i < nu; i++) { const i2 = (i + 1) % nu; faces.push(c, ring[i2], ring[i]); }
  }
  if (capEnd === 'flat') {
    const c = addVertex(mean(n - 1)), ring = idx[n - 1];
    for (let i = 0; i < nu; i++) { const i2 = (i + 1) % nu; faces.push(c, ring[i], ring[i2]); }
  }
  return fixWinding(finalize(positions, faces));
}

/** A star-shaped surface r(theta, phi), capped at both poles. */
function sphericalSurface(radiusFn, nu, nv) {
  const theta = linspace(0, TAU, nu, false);
  const phi = linspace(1e-3, Math.PI - 1e-3, nv);
  const rings = [];
  for (let j = 0; j < nv; j++) {
    const p = phi[j], sp = Math.sin(p), cp = Math.cos(p);
    const ring = [];
    for (let i = 0; i < nu; i++) {
      const t = theta[i], r = radiusFn(t, p);
      ring.push([r * sp * Math.cos(t), r * sp * Math.sin(t), r * cp]);
    }
    rings.push(ring);
  }
  return ringsToMesh(rings, 'apex', 'apex');
}

/** Sweep a circle along a polyline with parallel-transport frames. */
function tubeFromCurve(points, radius, sides, loop = false) {
  const n = points.length;
  const tangents = [];
  for (let i = 0; i < n; i++) {
    let g;
    if (i === 0) g = [points[1][0] - points[0][0], points[1][1] - points[0][1], points[1][2] - points[0][2]];
    else if (i === n - 1) g = [points[n - 1][0] - points[n - 2][0], points[n - 1][1] - points[n - 2][1], points[n - 1][2] - points[n - 2][2]];
    else g = [(points[i + 1][0] - points[i - 1][0]) / 2, (points[i + 1][1] - points[i - 1][1]) / 2, (points[i + 1][2] - points[i - 1][2]) / 2];
    tangents.push(unit(g));
  }
  let seed = [1, 0, 0];
  if (Math.abs(dot(seed, tangents[0])) > 0.9) seed = [0, 1, 0];
  const normals = [unit(cross(tangents[0], seed))];
  for (let i = 1; i < n; i++) {
    const prev = tangents[i - 1], cur = tangents[i];
    let axis = cross(prev, cur);
    const sinA = norm(axis);
    if (sinA < 1e-9) { normals.push(normals[i - 1]); continue; }
    axis = axis.map((c) => c / sinA);
    const cosA = clamp(dot(prev, cur), -1, 1);
    const angle = Math.atan2(sinA, cosA);
    const v = normals[i - 1];
    const ca = Math.cos(angle), sa = Math.sin(angle);
    const av = cross(axis, v), dv = dot(axis, v);
    normals.push(unit([
      v[0] * ca + av[0] * sa + axis[0] * dv * (1 - ca),
      v[1] * ca + av[1] * sa + axis[1] * dv * (1 - ca),
      v[2] * ca + av[2] * sa + axis[2] * dv * (1 - ca),
    ]));
  }
  const binormals = tangents.map((t, i) => cross(t, normals[i]));
  const angles = linspace(0, TAU, sides, false);
  const rings = [];
  for (let i = 0; i < n; i++) {
    const ring = [];
    for (let k = 0; k < sides; k++) {
      const c = radius * Math.cos(angles[k]), s = radius * Math.sin(angles[k]);
      ring.push([
        points[i][0] + c * normals[i][0] + s * binormals[i][0],
        points[i][1] + c * normals[i][1] + s * binormals[i][1],
        points[i][2] + c * normals[i][2] + s * binormals[i][2],
      ]);
    }
    rings.push(ring);
  }
  return loop ? ringsToMesh(rings, null, null, true) : ringsToMesh(rings, 'flat', 'flat');
}

/** Solid of revolution: spin a 2D profile (x = radius, y = height) around Y. */
function revolve(profile, segments) {
  const angles = linspace(0, TAU, segments, false);
  const rings = profile.map(([r, y]) => Array.from(angles, (a) => [r * Math.cos(a), y, r * Math.sin(a)]));
  const start = profile[0][0] < 1e-9 ? 'apex' : 'flat';
  const end = profile[profile.length - 1][0] < 1e-9 ? 'apex' : 'flat';
  return ringsToMesh(rings, start, end);
}

/** Extrude a closed polygon, optionally twisting it along the axis. */
function extrudePolygon(points2d, height, twist = 0) {
  const c = Math.cos(twist), s = Math.sin(twist);
  const bottom = points2d.map(([x, y]) => [x, y, 0]);
  const top = points2d.map(([x, y]) => [x * c - y * s, x * s + y * c, height]);
  return ringsToMesh([bottom, top], 'flat', 'flat');
}

/* ------------------------------------------------------------------ */
/* the 15 shape builders                                               */
/* ------------------------------------------------------------------ */

function supershape(p, nu, nv) {
  const m1 = +p.m, n1 = +p.n1, n2 = +p.n2, n3 = +p.n3;
  const m2 = p.m2 !== undefined ? +p.m2 : m1;
  const n1b = p.n1b !== undefined ? +p.n1b : n1;
  const n2b = p.n2b !== undefined ? +p.n2b : n2;
  const n3b = p.n3b !== undefined ? +p.n3b : n3;
  const scale = p.scale !== undefined ? +p.scale : 1;
  return sphericalSurface((t, ph) => {
    const a = Math.pow(Math.abs(Math.cos((m1 * t) / 4)), n2) + Math.pow(Math.abs(Math.sin((m1 * t) / 4)), n3);
    const r1 = Math.pow(a, -1 / n1);
    const b = Math.pow(Math.abs(Math.cos((m2 * ph) / 4)), n2b) + Math.pow(Math.abs(Math.sin((m2 * ph) / 4)), n3b);
    const r2 = Math.pow(b, -1 / n1b);
    return scale * r1 * r2;
  }, nu, nv);
}

// Seeds 1..12 are the exact term lists numpy.random.default_rng(seed)
// draws in surfaces.py (integers(2,7), uniform(0.08,0.22), uniform(0,TAU)),
// precomputed so the browser builds the same blob as Python.
const SH_TERMS = {"1": [[4, 0.213065, 0.905782], [4, 0.212811, 1.959295], [6, 0.195878, 2.571074], [4, 0.156943, 0.173159], [6, 0.15534, 2.071765], [5, 0.19038, 1.905029]], "2": [[6, 0.121789, 5.115931], [3, 0.092868, 3.770543], [6, 0.106306, 0.346496], [5, 0.118496, 4.130773], [3, 0.101009, 2.718299], [4, 0.173702, 2.656434]], "3": [[6, 0.113153, 5.034556], [2, 0.161503, 0.591428], [3, 0.147067, 1.003669], [4, 0.182841, 0.714222], [4, 0.152344, 2.705716], [3, 0.162152, 4.635972]], "4": [[5, 0.151586, 6.13392], [6, 0.091317, 3.816129], [3, 0.192266, 1.096591], [3, 0.202029, 3.417685], [3, 0.146801, 2.704888], [6, 0.190453, 6.183616]], "5": [[5, 0.193112, 3.237886], [6, 0.120012, 0.338857], [3, 0.137186, 0.284472], [3, 0.086826, 6.278009], [2, 0.112831, 2.732856], [5, 0.216386, 5.640275]], "6": [[4, 0.128058, 2.318918], [4, 0.13243, 6.2043], [2, 0.174405, 2.073222], [5, 0.175188, 0.772658], [5, 0.199027, 0.055894], [2, 0.217027, 5.196213]], "7": [[6, 0.20561, 4.873777], [5, 0.111529, 1.886], [3, 0.080737, 5.15993], [6, 0.19159, 2.940122], [6, 0.11898, 1.601393], [3, 0.142311, 3.17017]], "8": [[5, 0.218219, 2.002519], [3, 0.190397, 5.465721], [2, 0.141303, 2.34205], [3, 0.094974, 3.009429], [6, 0.116, 1.160703], [3, 0.107141, 5.11343]], "9": [[4, 0.120154, 3.789692], [6, 0.188855, 4.49923], [6, 0.200455, 5.769457], [6, 0.083722, 2.74731], [5, 0.089122, 0.03535], [4, 0.196287, 6.17827]], "10": [[5, 0.109075, 5.205273], [6, 0.100899, 3.222046], [2, 0.176465, 5.288857], [2, 0.139571, 6.012543], [3, 0.12735, 3.61761], [6, 0.185462, 5.196847]], "11": [[2, 0.149899, 3.779326], [2, 0.084016, 0.929447], [4, 0.089859, 0.815394], [6, 0.212766, 3.90741], [6, 0.151595, 4.164765], [3, 0.118543, 0.866879]], "12": [[5, 0.212545, 1.189535], [3, 0.105101, 2.198419], [4, 0.173862, 0.723065], [3, 0.205483, 5.391793], [5, 0.155805, 0.671366], [2, 0.116114, 2.619435]]};

function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shTermsFor(seed, terms) {
  let table = SH_TERMS[seed];
  if (!table) {                       // seeds outside 1..12: in-browser PRNG
    const rnd = mulberry32(seed * 2654435761);
    table = [];
    for (let k = 0; k < 6; k++) table.push([2 + Math.floor(rnd() * 5), 0.08 + rnd() * 0.14, rnd() * TAU]);
  }
  return table.slice(0, terms);
}

function sphericalHarmonic(p, nu, nv) {
  const seed = Math.trunc(p.seed ?? 3), terms = Math.trunc(p.terms ?? 3), scale = +(p.scale ?? 1);
  const chosen = shTermsFor(seed, terms);
  return sphericalSurface((t, ph) => {
    let r = 1;
    for (const [m, amp, phase] of chosen) r += amp * Math.sin(m * t + phase) * Math.pow(Math.sin(ph), Math.max(1, Math.floor(m / 2)));
    return scale * Math.max(r, 0.25);
  }, nu, nv);
}

function superellipsoid(p, nu, nv) {
  const e1 = +(p.e1 ?? 0.5), e2 = +(p.e2 ?? 0.5);
  const a = +(p.a ?? 1), b = +(p.b ?? 1), c = +(p.c ?? 1);
  const theta = linspace(0, TAU, nu, false);
  const phi = linspace(-Math.PI / 2 + 1e-4, Math.PI / 2 - 1e-4, nv);
  const rings = [];
  for (let j = 0; j < nv; j++) {
    const pp = phi[j];
    const ring = [];
    for (let i = 0; i < nu; i++) {
      const tt = theta[i];
      ring.push([
        a * sgnPow(Math.cos(pp), e1) * sgnPow(Math.cos(tt), e2),
        b * sgnPow(Math.cos(pp), e1) * sgnPow(Math.sin(tt), e2),
        c * sgnPow(Math.sin(pp), e1),
      ]);
    }
    rings.push(ring);
  }
  return ringsToMesh(rings, 'apex', 'apex');
}

function torusKnot(p, nu, nv) {
  const pp = Math.trunc(p.p ?? 2), q = Math.trunc(p.q ?? 3);
  const R = +(p.R ?? 2), tube = +(p.tube ?? 0.35);
  const samples = Math.trunc(p.samples ?? Math.max(240, nu * 4));
  const t = linspace(0, TAU, samples);
  const pts = Array.from(t, (v) => [
    (R + tube * Math.cos(q * v)) * Math.cos(pp * v),
    (R + tube * Math.cos(q * v)) * Math.sin(pp * v),
    tube * Math.sin(q * v),
  ]);
  return tubeFromCurve(pts, tube, Math.max(8, Math.floor(nv / 3)), true);
}

function lissajous(p, nu, nv) {
  const a = Math.trunc(p.a ?? 3), b = Math.trunc(p.b ?? 4), c = Math.trunc(p.c ?? 5);
  const delta = +(p.delta ?? Math.PI / 2), radius = +(p.radius ?? 0.18), scale = +(p.scale ?? 1);
  const samples = Math.trunc(p.samples ?? Math.max(320, nu * 4));
  const t = linspace(0, TAU, samples);
  const pts = Array.from(t, (v) => [
    Math.sin(a * v + delta) * scale,
    Math.sin(b * v) * scale,
    Math.sin(c * v + delta / 2) * scale,
  ]);
  return tubeFromCurve(pts, radius, Math.max(8, Math.floor(nv / 3)), true);
}

function spring(p, nu, nv) {
  const turns = +(p.turns ?? 5), radius = +(p.radius ?? 1), pitch = +(p.pitch ?? 0.5), wire = +(p.wire ?? 0.15);
  const samples = Math.trunc(p.samples ?? Math.max(200, nu * 3));
  const t = linspace(0, TAU * turns, samples);
  const pts = Array.from(t, (v) => [radius * Math.cos(v), radius * Math.sin(v), pitch * v]);
  return tubeFromCurve(pts, wire, Math.max(8, Math.floor(nv / 3)), false);
}

function seashell(p, nu, nv) {
  const turns = +(p.turns ?? 3.2), growth = +(p.growth ?? 0.28), base = +(p.base_radius ?? 0.12);
  const scale = +(p.scale ?? 1);
  const samples = Math.trunc(p.samples ?? Math.max(260, nu * 3));
  const t = linspace(0, TAU * turns, samples);
  const pts = Array.from(t, (v) => {
    const s = base * Math.exp(growth * v);
    return [s * Math.cos(v), s * Math.sin(v), s * 0.55];
  });
  const wire = Math.max(0.02, +(p.wire ?? 0.06) * scale);
  return tubeFromCurve(pts, wire, Math.max(8, Math.floor(nv / 3)), false);
}

function involuteGear(p, nu, nv) {
  const teeth = Math.trunc(p.teeth ?? 20), module = +(p.module ?? 0.2);
  const thickness = +(p.thickness ?? 0.4);
  const pressure = ((+(p.pressure_angle ?? 20)) * Math.PI) / 180;

  const pitchR = (module * teeth) / 2;
  const addendum = module, dedendum = 1.25 * module;
  const dedendumR = pitchR - dedendum;
  const baseR = pitchR * Math.cos(pressure);

  const tMax = Math.sqrt((pitchR + addendum) ** 2 / baseR ** 2 - 1);
  const samples = Math.max(6, Math.floor(nu / 8));
  const flank = Array.from(linspace(0, tMax, samples), (t) => [
    baseR * (Math.cos(t) + t * Math.sin(t)),
    baseR * (Math.sin(t) - t * Math.cos(t)),
  ]);
  const flankAngle = Math.atan2(flank[flank.length - 1][1], flank[flank.length - 1][0]);
  const pitchAngle = TAU / teeth, halfTooth = pitchAngle / 4;

  const oneTooth = flank.map(([x, y]) => {
    const ang = Math.atan2(y, x), r = Math.hypot(x, y);
    return [r * Math.cos(ang - flankAngle + halfTooth), r * Math.sin(ang - flankAngle + halfTooth)];
  });
  const mirrored = oneTooth.slice().reverse().map(([x, y]) => [x, -y]);
  const profile = [];
  for (let i = 0; i < teeth; i++) {
    const off = i * pitchAngle, co = Math.cos(off), so = Math.sin(off);
    for (const [x, y] of oneTooth) profile.push([x * co - y * so, x * so + y * co]);
    for (const [x, y] of mirrored.slice().reverse()) profile.push([x * co - y * so, x * so + y * co]);
    const gap = off + pitchAngle / 2;
    profile.push([dedendumR * Math.cos(gap), dedendumR * Math.sin(gap)]);
  }
  return extrudePolygon(profile, thickness);
}

function twistedPrism(p, nu, nv) {
  const sides = Math.trunc(p.sides ?? 6), radius = +(p.radius ?? 1), height = +(p.height ?? 2);
  const twist = +(p.twist ?? Math.PI / 3);
  const angles = linspace(0, TAU, sides, false);
  const pts = Array.from(angles, (a) => [radius * Math.cos(a), radius * Math.sin(a)]);
  return extrudePolygon(pts, height, twist);
}

const VASE_PROFILE = [[0, 0], [0.6, 0], [0.75, 0.5], [0.45, 1.4], [0.7, 2.0], [0.5, 2.4], [0, 2.4]];

function lathe(p, nu, nv) {
  const profile = Array.isArray(p.profile) && p.profile.length ? p.profile : VASE_PROFILE;
  return revolve(profile, Math.max(24, nu));
}

function mobius(p, nu, nv) {
  const radius = +(p.radius ?? 1), width = +(p.width ?? 0.4), twists = +(p.twists ?? 1);
  const u = linspace(0, TAU, nu), v = linspace(-width, width, nv);
  const rings = [];
  for (let j = 0; j < nv; j++) {
    const ring = [];
    for (let i = 0; i < nu; i++) {
      const uu = u[i], vv = v[j], c = Math.cos((twists * uu) / 2);
      ring.push([(radius + vv * c) * Math.cos(uu), (radius + vv * c) * Math.sin(uu), vv * Math.sin((twists * uu) / 2)]);
    }
    rings.push(ring);
  }
  return ringsToMesh(rings, null, null);
}

function helicoid(p, nu, nv) {
  const radius = +(p.radius ?? 1), pitch = +(p.pitch ?? 0.4), turns = +(p.turns ?? 1);
  const u = linspace(0, TAU * turns, nu), v = linspace(-radius, radius, nv);
  const rings = [];
  for (let j = 0; j < nv; j++) {
    const ring = [];
    for (let i = 0; i < nu; i++) ring.push([v[j] * Math.cos(u[i]), v[j] * Math.sin(u[i]), pitch * u[i]]);
    rings.push(ring);
  }
  return ringsToMesh(rings, null, null);
}

function catenoid(p, nu, nv) {
  const c = +(p.c ?? 0.6), height = +(p.height ?? 1);
  const u = linspace(0, TAU, nu, false), v = linspace(-height, height, nv);
  const rings = [];
  for (let j = 0; j < nv; j++) {
    const r = c * Math.cosh(v[j] / c);
    const ring = [];
    for (let i = 0; i < nu; i++) ring.push([r * Math.cos(u[i]), r * Math.sin(u[i]), v[j]]);
    rings.push(ring);
  }
  return ringsToMesh(rings, null, null);
}

function mengerSponge(p) {
  const level = Math.trunc(p.level ?? 2), size = +(p.size ?? 3);
  let cells = [[0, 0, 0]], step = size;
  for (let l = 0; l < level; l++) {
    step /= 3;
    const next = [];
    for (const [cx, cy, cz] of cells) {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const zeros = (dx === 0 ? 1 : 0) + (dy === 0 ? 1 : 0) + (dz === 0 ? 1 : 0);
        if (zeros >= 2) continue;
        next.push([cx + dx * step, cy + dy * step, cz + dz * step]);
      }
    }
    cells = next;
  }
  const positions = [], faces = [];
  const h = step / 2;
  const cubeV = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]];
  const cubeF = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6], [0, 4, 7], [0, 7, 3], [1, 2, 6], [1, 6, 5]];
  for (const [cx, cy, cz] of cells) {
    const base = positions.length / 3;
    for (const [vx, vy, vz] of cubeV) positions.push(cx + vx * h, cy + vy * h, cz + vz * h);
    for (const [a, b, c] of cubeF) faces.push(base + a, base + b, base + c);
  }
  return fixWinding(finalize(positions, faces, false));
}

function bumpySphere(p, nu, nv) {
  const radius = +(p.radius ?? 1), amplitude = +(p.amplitude ?? 0.15);
  const freqU = +(p.freq_u ?? 6), freqV = +(p.freq_v ?? 4);
  return sphericalSurface((t, ph) => radius * (1 + amplitude * Math.sin(freqU * t) * Math.sin(freqV * ph)), nu, nv);
}

/* ------------------------------------------------------------------ */
/* registry — mirrors forge3d.geometry.surfaces.SHAPES                 */
/* ------------------------------------------------------------------ */

export const SHAPES = {"supershape": {"name": "supershape", "equation": "r(θ) = (|cos(mθ/4)|^n2 + |sin(mθ/4)|^n3)^(-1/n1),  r(θ,φ) = r(θ)·r(φ)", "params": {"m": 6, "n1": 0.3, "n2": 0.6, "n3": 0.6, "scale": 1.0}, "closed": true, "family": "surface", "notes": "One equation for flowers, stars, gears and organic blobs. Start with m=6,n1=0.3."}, "spherical_harmonic": {"name": "spherical_harmonic", "equation": "r(θ,φ) = 1 + Σ aᵢ·sin(mᵢθ + φᵢ)·sin(φ)^(mᵢ/2)", "params": {"seed": 3, "terms": 3, "scale": 1.0}, "closed": true, "family": "surface", "notes": "Seeded lumpy blobs. Change `seed` for a different one."}, "superellipsoid": {"name": "superellipsoid", "equation": "|x/a|^(2/e1) + |y/b|^(2/e1) + |z/c|^(2/e1) = 1  (e1,e2 shape it)", "params": {"e1": 0.5, "e2": 0.5, "a": 1.0, "b": 1.0, "c": 1.0}, "closed": true, "family": "surface", "notes": "e=0.2 → boxy, e=1.0 → ellipsoid, e=2 → lens."}, "torus_knot": {"name": "torus_knot", "equation": "x=(R+r·cos qφ)cos pφ, y=(R+r·cos qφ)sin pφ, z=r·sin qφ", "params": {"p": 2, "q": 3, "R": 2.0, "tube": 0.35}, "closed": true, "family": "swept", "notes": "p,q coprime gives a true knot. (2,3) trefoil, (3,4), (5,2)."}, "lissajous": {"name": "lissajous", "equation": "x=sin(at+δ), y=sin(bt), z=sin(ct+δ/2)", "params": {"a": 3, "b": 4, "c": 5, "delta": 1.5708, "radius": 0.18}, "closed": true, "family": "swept", "notes": "Frequencies decide the knot. Coprime triples are the interesting ones."}, "spring": {"name": "spring", "equation": "x=R·cos t, y=R·sin t, z=pitch·t", "params": {"turns": 5, "radius": 1.0, "pitch": 0.5, "wire": 0.15}, "closed": true, "family": "swept", "notes": "Real helical spring; printable, watertight."}, "seashell": {"name": "seashell", "equation": "ρ(t) = ρ₀·e^(b·t), swept as a tube", "params": {"turns": 3.2, "growth": 0.28, "base_radius": 0.12, "wire": 0.06}, "closed": true, "family": "swept", "notes": "Logarithmic spiral with growing radius — the shape shells actually have."}, "involute_gear": {"name": "involute_gear", "equation": "involute: x=r(cos t + t·sin t), y=r(sin t − t·cos t)", "params": {"teeth": 20, "module": 0.2, "thickness": 0.4, "pressure_angle": 20}, "closed": true, "family": "mechanical", "notes": "Real meshing tooth profile. pitch diameter = module × teeth."}, "twisted_prism": {"name": "twisted_prism", "equation": "regular n-gon extruded with a twist about z", "params": {"sides": 6, "radius": 1.0, "height": 2.0, "twist": 1.0472}, "closed": true, "family": "solid_of_revolution", "notes": "Columns, towers, drill flutes."}, "lathe": {"name": "lathe", "equation": "surface of revolution of a 2D profile [(radius, height), ...]", "params": {"profile": null}, "closed": true, "family": "solid_of_revolution", "notes": "Give it a profile to make vases, bolts, bowls, chess pieces."}, "bumpy_sphere": {"name": "bumpy_sphere", "equation": "r(θ,φ) = R·(1 + A·sin(f_u θ)·sin(f_v φ))", "params": {"radius": 1.0, "amplitude": 0.15, "freq_u": 6, "freq_v": 4}, "closed": true, "family": "surface", "notes": "Simplest useful deformation; good for testing a pipeline."}, "mobius": {"name": "mobius", "equation": "x=(R+v·cos(u/2))cos u, y=(R+v·cos(u/2))sin u, z=v·sin(u/2)", "params": {"radius": 1.0, "width": 0.4, "twists": 1}, "closed": false, "family": "surface", "notes": "One side, one edge. OPEN surface — not a printable solid."}, "helicoid": {"name": "helicoid", "equation": "x=v·cos u, y=v·sin u, z=c·u", "params": {"radius": 1.0, "pitch": 0.4, "turns": 1.0}, "closed": false, "family": "surface", "notes": "Minimal surface, screw form. OPEN."}, "catenoid": {"name": "catenoid", "equation": "x=c·cosh(v/c)·cos u, y=c·cosh(v/c)·sin u, z=v", "params": {"c": 0.6, "height": 1.0}, "closed": false, "family": "surface", "notes": "The only minimal surface of revolution. OPEN at both ends."}, "menger_sponge": {"name": "menger_sponge", "equation": "recursive removal of the centre cross, 20 cubes per level", "params": {"level": 2, "size": 3.0}, "closed": false, "family": "fractal", "notes": "Multi-body: 20^level separate closed boxes, not one manifold."}};

const BUILDERS = {
  supershape, spherical_harmonic: sphericalHarmonic, superellipsoid, torus_knot: torusKnot,
  lissajous, spring, seashell, involute_gear: involuteGear, twisted_prism: twistedPrism,
  lathe, mobius, helicoid, catenoid, menger_sponge: mengerSponge, bumpy_sphere: bumpySphere,
};

export function listShapes() {
  return Object.values(SHAPES).map((s) => ({ ...s }));
}

/** Build one shape by name — the same signature as build_shape(). */
export function buildShape(name, params = {}, resolution = 96) {
  const key = String(name || '').trim().toLowerCase();
  const spec = SHAPES[key];
  if (!spec) throw new Error(`unknown shape ${name}; choose from ${Object.keys(SHAPES).join(', ')}`);
  const merged = { ...spec.params, ...params };
  const nu = Math.max(12, Math.min(512, Math.trunc(resolution)));
  const nv = Math.max(8, Math.min(256, Math.floor(nu / 2)));
  const mesh = BUILDERS[key](merged, nu, nv);
  mesh.name = key;
  mesh.params = merged;
  return mesh;
}

/* ------------------------------------------------------------------ */
/* stats + the in-browser mirror of validate_model()                   */
/* ------------------------------------------------------------------ */

export const FACE_BUDGET = { print: 2_000_000, web: 250_000, game: 60_000 };

export function stats(mesh) {
  const { positions: P, indices: F } = mesh;
  const nv = P.length / 3, nf = F.length / 3;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nv; i++) {
    for (let k = 0; k < 3; k++) {
      const v = P[i * 3 + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  let area = 0, volume = 0, degenerate = 0;
  const edgeCount = new Map(), directed = new Map();
  const parent = new Int32Array(nv).map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };

  for (let f = 0; f < nf; f++) {
    const a = F[f * 3], b = F[f * 3 + 1], c = F[f * 3 + 2];
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
    const bx = P[b * 3], by = P[b * 3 + 1], bz = P[b * 3 + 2];
    const cx = P[c * 3], cy = P[c * 3 + 1], cz = P[c * 3 + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const a2 = Math.hypot(nx, ny, nz);
    if (a2 < 1e-12) degenerate++;
    area += a2 / 2;
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    union(a, b); union(b, c);
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const k = p < q ? `${p},${q}` : `${q},${p}`;
      edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
      const d = `${p},${q}`;
      directed.set(d, (directed.get(d) || 0) + 1);
    }
  }
  let boundaryEdges = 0, nonManifoldEdges = 0;
  for (const c of edgeCount.values()) { if (c === 1) boundaryEdges++; else if (c > 2) nonManifoldEdges++; }
  let windingConsistent = true;
  for (const c of directed.values()) if (c > 1) { windingConsistent = false; break; }

  const bodies = new Set();
  for (let f = 0; f < nf; f++) bodies.add(find(F[f * 3]));
  for (let i = 0; i < nv; i++) if (parent[i] === i) bodies.add(i);

  const extents = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const closed = edgeCount.size > 0 && boundaryEdges === 0 && nonManifoldEdges === 0;
  return {
    vertices: nv, faces: nf, extents, min, max, area, volume,
    degenerate, boundaryEdges, nonManifoldEdges,
    isWatertight: closed, isWindingConsistent: windingConsistent,
    bodyCount: bodies.size,
  };
}

/**
 * validate() from src/forge3d/validate.py, ported to the browser for the
 * checks that do not need trimesh. Same check ids, same severities, same
 * face budgets. UVs and LODs are reported honestly as absent.
 */
export function validate(mesh, profile = 'print') {
  profile = String(profile || 'any').toLowerCase();
  if (!['print', 'web', 'game', 'cad', 'any'].includes(profile)) profile = 'any';
  const st = stats(mesh);
  const checks = [];
  const add = (id, ok, severity, detail, hint) => checks.push({ id, ok: !!ok, severity, detail, hint });

  add('geometry_present', st.faces > 0, 'error', `${st.faces} triangles`,
    'build() returned nothing usable — check the source before regenerating.');
  add('dimensions_nonzero', Math.max(...st.extents) > 1e-6, 'error',
    `extents ${st.extents.map((e) => +e.toFixed(4)).join(', ')}`,
    'the model collapsed to a plane or a point; check your units and boolean order.');
  add('no_degenerate_faces', st.degenerate === 0, profile === 'print' || profile === 'cad' ? 'error' : 'warn',
    `${st.degenerate} zero-area triangles`,
    'call repair_model — it drops degenerate faces and merges duplicate vertices.');

  const budget = FACE_BUDGET[profile];
  if (budget) add('face_budget', st.faces <= budget, profile === 'web' || profile === 'game' ? 'error' : 'warn',
    `${st.faces} / ${budget} triangles`,
    'call repair_model with decimate=true, or rebuild with a coarser mesh.');

  if (profile === 'print' || profile === 'cad') {
    add('watertight', st.isWatertight, 'error',
      st.isWatertight ? 'surface is closed' : `${st.boundaryEdges} open edge(s), ${st.nonManifoldEdges} non-manifold`,
      'a slicer cannot infer solid from an open surface — repair_model with fill_holes=true.');
    add('winding_consistent', st.isWindingConsistent, 'error',
      st.isWindingConsistent ? 'normals point outward consistently' : 'inconsistent normals',
      'inside-out faces print as holes — repair_model fixes winding.');
    add('positive_volume', st.volume > 0, 'error', `volume ${st.volume.toFixed(3)} (model units³)`,
      'zero or negative volume usually means flipped normals or a non-closed shell.');
    add('single_body', st.bodyCount <= 1, 'warn', `${st.bodyCount} disconnected bodies`,
      'loose shells print as separate parts — boolean-union them or accept multi-part output.');
  }
  if (profile === 'web') {
    add('uv_mapping', false, 'warn', 'no UV coordinates',
      'without UVs you cannot texture in the browser; a hosted text-to-3D backend usually provides them.');
    add('single_body', st.bodyCount <= 8, 'warn', `${st.bodyCount} bodies`,
      'many bodies means many draw calls; merge before shipping to mobile web.');
  }
  if (profile === 'game') {
    add('lod_headroom', st.faces <= (budget || 60_000), 'warn', `${st.faces} triangles before decimation`,
      'ship a decimated LOD chain: 100% / 50% / 20% of the source triangle count.');
    add('single_body', st.bodyCount <= 4, 'warn', `${st.bodyCount} bodies`,
      'each body is a draw call and a separate skinning target.');
  }

  const errors = checks.filter((c) => !c.ok && c.severity === 'error');
  const warns = checks.filter((c) => !c.ok && c.severity === 'warn');
  return {
    ok: errors.length === 0, profile, checks, stats: st,
    summary: errors.length
      ? `FAIL — ${errors.length} error(s), ${warns.length} warning(s) for the ${profile} profile`
      : warns.length
        ? `PASS with ${warns.length} warning(s) — ${profile} profile (${warns.map((c) => c.id).join(', ')})`
        : `PASS — ${profile} profile`,
  };
}

/** Binary STL bytes for a mesh (little-endian, 80-byte header + 50 bytes/triangle). */
export function toSTL(mesh, name = 'forge3d') {
  const { positions: P, indices: F } = mesh;
  const nf = F.length / 3;
  const buf = new ArrayBuffer(84 + nf * 50);
  const dv = new DataView(buf);
  const header = `${name} — forge3d browser playground`;
  for (let i = 0; i < Math.min(80, header.length); i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, nf, true);
  let o = 84;
  for (let f = 0; f < nf; f++) {
    const a = F[f * 3], b = F[f * 3 + 1], c = F[f * 3 + 2];
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
    const bx = P[b * 3], by = P[b * 3 + 1], bz = P[b * 3 + 2];
    const cx = P[c * 3], cy = P[c * 3 + 1], cz = P[c * 3 + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    dv.setFloat32(o, nx / l, true); dv.setFloat32(o + 4, ny / l, true); dv.setFloat32(o + 8, nz / l, true);
    o += 12;
    for (const [x, y, z] of [[ax, ay, az], [bx, by, bz], [cx, cy, cz]]) {
      dv.setFloat32(o, x, true); dv.setFloat32(o + 4, y, true); dv.setFloat32(o + 8, z, true); o += 12;
    }
    dv.setUint16(o, 0, true); o += 2;
  }
  return new Uint8Array(buf);
}
