/*
 * forge3d browser playground — the page logic.
 * Geometry + validation live in geometry.js (a port of the Python package);
 * this file is the Three.js viewer and the controls around it.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { SHAPES, buildShape, validate, stats, toSTL } from './geometry.js';

/* ------------------------------------------------------------------ */
/* parameter ranges for the sliders (same parameter names as the       */
/* Python ShapeSpec defaults; only the UI bounds live here)            */
/* ------------------------------------------------------------------ */
const RANGES = {
  supershape: { m: [1, 16, 1], n1: [0.1, 4, 0.05], n2: [0.1, 3, 0.05], n3: [0.1, 3, 0.05], scale: [0.3, 2, 0.05] },
  spherical_harmonic: { seed: [1, 12, 1], terms: [1, 6, 1], scale: [0.3, 2, 0.05] },
  superellipsoid: { e1: [0.1, 2, 0.05], e2: [0.1, 2, 0.05], a: [0.3, 2, 0.05], b: [0.3, 2, 0.05], c: [0.3, 2, 0.05] },
  torus_knot: { p: [1, 9, 1], q: [1, 9, 1], R: [0.5, 4, 0.05], tube: [0.05, 1, 0.02] },
  lissajous: { a: [1, 9, 1], b: [1, 9, 1], c: [1, 9, 1], delta: [0, 6.28, 0.05], radius: [0.05, 0.4, 0.01] },
  spring: { turns: [1, 10, 0.5], radius: [0.3, 2, 0.05], pitch: [0.1, 1.5, 0.02], wire: [0.02, 0.4, 0.01] },
  seashell: { turns: [1, 6, 0.1], growth: [0.05, 0.5, 0.01], base_radius: [0.03, 0.4, 0.01], wire: [0.02, 0.2, 0.01] },
  involute_gear: { teeth: [6, 40, 1], module: [0.05, 0.5, 0.01], thickness: [0.1, 1.5, 0.05], pressure_angle: [14, 30, 1] },
  twisted_prism: { sides: [3, 12, 1], radius: [0.3, 2, 0.05], height: [0.5, 4, 0.05], twist: [0, 6.28, 0.05] },
  lathe: {},
  mobius: { radius: [0.4, 2, 0.05], width: [0.1, 1, 0.02], twists: [1, 5, 1] },
  helicoid: { radius: [0.3, 2, 0.05], pitch: [0.1, 1.5, 0.05], turns: [0.5, 4, 0.1] },
  catenoid: { c: [0.2, 1.5, 0.02], height: [0.2, 2, 0.05] },
  menger_sponge: { level: [1, 3, 1], size: [1, 5, 0.5] },
  bumpy_sphere: { radius: [0.3, 2, 0.05], amplitude: [0, 0.5, 0.01], freq_u: [1, 12, 1], freq_v: [1, 12, 1] },
  planet: { seed: [1, 20, 1], subdivisions: [3, 6, 1], radius: [50, 150, 5], terrain_amplitude: [0.01, 0.09, 0.005], roughness: [0.4, 2.5, 0.1], crater_density: [0, 1, 0.05], canyon_depth: [0, 0.15, 0.005] },
  procedural_chair: { SEAT_W: [300, 620, 10], SEAT_D: [300, 560, 10], SEAT_H: [20, 80, 5], SEAT_Z: [300, 520, 10], BACK_H: [250, 600, 10], BACK_T: [12, 60, 2], LEG_W: [20, 60, 2], LEG_INSET: [0, 60, 2] },
  klein_bottle: { a: [0.5, 4, 0.1] },
  sierpinski_tetrahedron: { level: [1, 4, 1], size: [1, 4, 0.5] },
};

const PALETTE_OPTIONS = ['mars', 'moon', 'ice'];

const LATHE_PROFILES = {
  'vase (default)': [[0, 0], [0.6, 0], [0.75, 0.5], [0.45, 1.4], [0.7, 2.0], [0.5, 2.4], [0, 2.4]],
  'chess pawn': [[0, 0], [0.5, 0], [0.5, 0.15], [0.2, 0.3], [0.15, 0.7], [0.3, 1.0], [0.35, 1.2], [0.2, 1.35], [0, 1.5]],
  'bottle': [[0, 0], [0.55, 0], [0.55, 1.2], [0.25, 1.5], [0.22, 2.0], [0.3, 2.05], [0, 2.05]],
  'bowl': [[0, 0.15], [0.35, 0], [0.95, 0.45], [1.0, 0.55], [0.45, 0.14], [0, 0.3]],
};

const FIXED_OPTIONS = { 'vase (default)': LATHE_PROFILES['vase (default)'] };

/* ------------------------------------------------------------------ */
/* state                                                               */
/* ------------------------------------------------------------------ */
const state = {
  shape: 'supershape',
  params: {},
  resolution: 96,
  profile: 'print',
  autoRotate: true,
  wireframe: false,
  grid: true,
  gallery: false,
};

let mesh = null;
let report = null;

/* ------------------------------------------------------------------ */
/* Three.js scene                                                      */
/* ------------------------------------------------------------------ */
const stage = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
stage.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0d10);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 10000);
camera.position.set(2.2, 1.7, 2.8);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.autoRotate = true;
controls.autoRotateSpeed = 1.1;

const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
keyLight.position.set(4, 7, 5);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.bias = -0.0006;
scene.add(keyLight);
scene.add(new THREE.DirectionalLight(0x9fc0ff, 0.7).translateX(-6).translateY(3).translateZ(-4));
scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x14171c, 0.55));

const grid = new THREE.GridHelper(10, 20, 0x2a3444, 0x1a2029);
grid.material.transparent = true;
grid.material.opacity = 0.75;
scene.add(grid);

const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.ShadowMaterial({ opacity: 0.3 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

const material = new THREE.MeshStandardMaterial({
  color: 0x9fb4d8, metalness: 0.35, roughness: 0.32, envMapIntensity: 0.9, side: THREE.DoubleSide,
});
const meshObject = new THREE.Mesh(new THREE.BufferGeometry(), material);
meshObject.castShadow = true;
meshObject.receiveShadow = true;
scene.add(meshObject);

function resize() {
  const w = stage.clientWidth || 1, h = stage.clientHeight || 1;
  renderer.setSize(w, h, false);
  renderer.domElement.style.width = w + 'px';
  renderer.domElement.style.height = h + 'px';
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(stage);

const VIEW_DIRS = {
  iso: [0.72, 0.5, 0.72],
  front: [0, 0, 1],
  side: [1, 0, 0],
  top: [0, 1, 0.0001],
};
let lastFit = { centre: new THREE.Vector3(), dist: 1 };

function setView(name = 'iso') {
  if (state.gallery) return;
  const d = VIEW_DIRS[name] || VIEW_DIRS.iso;
  const { centre, dist } = lastFit;
  camera.position.set(centre.x + dist * d[0], centre.y + dist * d[1], centre.z + dist * d[2]);
  controls.target.copy(centre);
  controls.update();
}

function frameModel() {
  const st = stats(mesh);
  const centre = new THREE.Vector3(
    (st.min[0] + st.max[0]) / 2, (st.min[1] + st.max[1]) / 2, (st.min[2] + st.max[2]) / 2,
  );
  const maxDim = Math.max(...st.extents) || 1;
  const dist = (maxDim / (2 * Math.tan((camera.fov * Math.PI) / 360))) * 1.9;
  lastFit = { centre, dist };
  camera.near = maxDim / 500;
  camera.far = maxDim * 500;
  camera.position.set(centre.x + dist * 0.72, centre.y + dist * 0.5, centre.z + dist * 0.72);
  controls.target.copy(centre);
  camera.updateProjectionMatrix();
  controls.update();
  grid.scale.setScalar(maxDim / 5);
  grid.position.y = st.min[1];
  ground.position.y = st.min[1];
  meshObject.position.set(-centre.x, -centre.y, -centre.z);
}

/* ---- gallery: every family at once, one click opens one ---- */
const galleryGroup = new THREE.Group();
galleryGroup.visible = false;
scene.add(galleryGroup);
let galleryBuilt = false;

function labelSprite(text) {
  const c = document.createElement('canvas');
  c.width = 320; c.height = 64;
  const ctx = c.getContext('2d');
  ctx.font = '600 30px ui-sans-serif, system-ui, sans-serif';
  ctx.fillStyle = '#c8d6ea';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 160, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sprite.scale.set(1.7, 0.34, 1);
  return sprite;
}

function buildGallery() {
  if (galleryBuilt) return;
  const names = Object.keys(SHAPES);
  const cols = Math.ceil(Math.sqrt(names.length));
  const rows = Math.ceil(names.length / cols);
  const cell = 2.4;
  names.forEach((name, k) => {
    const m = buildShape(name, {}, 40);
    const st = stats(m);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(m.positions), 3));
    geom.setIndex(new THREE.BufferAttribute(m.indices, 1));
    if (m.colors) geom.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(m.colors), 3));
    geom.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: m.colors ? 0xffffff : 0x9fb4d8, vertexColors: !!m.colors,
      metalness: m.colors ? 0 : 0.35, roughness: m.colors ? 0.9 : 0.32, side: THREE.DoubleSide,
    });
    const obj = new THREE.Mesh(geom, mat);
    obj.position.set(-(st.min[0] + st.max[0]) / 2, -(st.min[1] + st.max[1]) / 2, -(st.min[2] + st.max[2]) / 2);
    const spin = new THREE.Group();
    spin.add(obj);
    const maxExt = Math.max(...st.extents) || 1;
    spin.scale.setScalar(1.5 / maxExt);
    const col = k % cols, row = Math.floor(k / cols);
    const holder = new THREE.Group();
    holder.add(spin);
    const label = labelSprite(name);
    label.position.set(0, -0.98, 0);
    holder.add(label);
    holder.position.set((col - (cols - 1) / 2) * cell, -(row - (rows - 1) / 2) * cell, 0);
    holder.userData = { name, spin };
    galleryGroup.add(holder);
  });
  galleryBuilt = true;
}

function enterGallery() {
  buildGallery();
  state.gallery = true;
  meshObject.visible = false;
  grid.visible = false;
  ground.visible = false;
  galleryGroup.visible = true;
  controls.autoRotate = false;
  document.body.classList.add('gallery-mode');
  const n = Object.keys(SHAPES).length;
  const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
  const width = 2.4 * cols + 1.6;
  const height = 2.4 * rows + 2.0;
  const dist = Math.max(width / camera.aspect, height) / (2 * Math.tan((camera.fov * Math.PI) / 360)) * 1.14;
  controls.target.set(0, 1.85, 0);
  camera.position.set(0, 1.85, dist);
  camera.near = 0.1; camera.far = 200;
  camera.updateProjectionMatrix();
  controls.update();
  document.getElementById('btn-gallery').classList.add('on');
}

function exitGallery() {
  state.gallery = false;
  galleryGroup.visible = false;
  meshObject.visible = true;
  grid.visible = state.grid;
  ground.visible = state.grid;
  controls.autoRotate = state.autoRotate;
  document.getElementById('btn-gallery').classList.remove('on');
  document.body.classList.remove('gallery-mode');
  frameModel();
}

const raycaster = new THREE.Raycaster();
let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!state.gallery || !downAt) return;
  const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]);
  downAt = null;
  if (moved > 6) return;                       // a drag, not a click
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObjects(galleryGroup.children, true);
  if (!hits.length) return;
  let node = hits[0].object;
  while (node && !node.userData.name) node = node.parent;
  if (node) {
    exitGallery();
    shapeSelect.value = node.userData.name;
    selectShape(node.userData.name);
  }
});

function animate() {
  requestAnimationFrame(animate);
  if (state.gallery) {
    for (const holder of galleryGroup.children) holder.userData.spin.rotation.y += 0.008;
  }
  controls.update();
  renderer.render(scene, camera);
}
animate();

/* ------------------------------------------------------------------ */
/* build → validate → show                                             */
/* ------------------------------------------------------------------ */
let pending = false;
function scheduleRebuild(reframe = false) {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    rebuild(reframe);
  });
}

function rebuild(reframe = false) {
  const t0 = performance.now();
  try {
    mesh = buildShape(state.shape, state.params, state.resolution);
  } catch (err) {
    document.getElementById('equation').textContent = String(err.message || err);
    return;
  }
  const ms = performance.now() - t0;
  report = validate(mesh, state.profile);

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(mesh.positions), 3));
  geom.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  const hasColours = !!mesh.colors;      // planet: vertex colours from the height field
  if (hasColours) geom.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(mesh.colors), 3));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  meshObject.geometry.dispose();
  meshObject.geometry = geom;
  material.vertexColors = hasColours;
  material.color.set(hasColours ? 0xffffff : 0x9fb4d8);
  material.metalness = hasColours ? 0.0 : 0.35;
  material.roughness = hasColours ? 0.9 : 0.32;
  material.needsUpdate = true;

  if (reframe) frameModel();
  renderStats(ms);
  renderReport();
}

/* ------------------------------------------------------------------ */
/* HUD                                                                 */
/* ------------------------------------------------------------------ */
const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');

function renderStats(ms) {
  const st = report.stats;
  const closed = st.isWatertight;
  const rows = [
    ['triangles', st.faces.toLocaleString('en-IN')],
    ['vertices', st.vertices.toLocaleString('en-IN')],
    ['extents', st.extents.map((e) => fmt(e)).join(' × ') + ' mm'],
    ['volume', closed ? fmt(st.volume, 3) + ' mm³' : 'n/a — open surface'],
    ['area', fmt(st.area) + ' mm²'],
    ['bodies', String(st.bodyCount)],
    ['watertight', closed ? 'yes' : `no — ${st.boundaryEdges} open edge(s)`],
    ['build time', fmt(ms, 1) + ' ms (this browser)'],
  ];
  document.getElementById('card').innerHTML = rows
    .map(([k, v]) => `<div class="row"><span>${k}</span><b>${v}</b></div>`).join('');
}

function renderReport() {
  const el = document.getElementById('checks');
  const verdict = document.getElementById('verdict');
  verdict.textContent = report.summary;
  verdict.className = 'verdict ' + (report.ok ? 'pass' : 'fail');
  el.innerHTML = report.checks.map((c) => {
    const status = c.ok ? 'pass' : c.severity === 'error' ? 'error' : 'warn';
    const label = c.ok ? 'ok' : c.severity;
    return `<li class="${status}"><span class="badge">${label}</span><code>${c.id}</code> ${c.detail}</li>`;
  }).join('');
}

/* ------------------------------------------------------------------ */
/* controls                                                            */
/* ------------------------------------------------------------------ */
const shapeSelect = document.getElementById('shape');
const paramsBox = document.getElementById('params');

const FAMILY_ORDER = ['surface', 'swept', 'solid_of_revolution', 'mechanical', 'fractal', 'procedural'];
const byFamily = new Map();
for (const key of Object.keys(SHAPES)) {
  const fam = SHAPES[key].family || 'surface';
  if (!byFamily.has(fam)) byFamily.set(fam, []);
  byFamily.get(fam).push(key);
}
for (const fam of [...new Set([...FAMILY_ORDER, ...byFamily.keys()])]) {
  if (!byFamily.has(fam)) continue;
  const og = document.createElement('optgroup');
  og.label = `${fam.replace(/_/g, ' ')} (${byFamily.get(fam).length})`;
  for (const key of byFamily.get(fam)) {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = key;
    og.appendChild(opt);
  }
  shapeSelect.appendChild(og);
}
shapeSelect.value = state.shape;

function defaultParams(name) {
  return JSON.parse(JSON.stringify(SHAPES[name].params));
}

function buildParamControls() {
  const spec = SHAPES[state.shape];
  paramsBox.innerHTML = '';
  const ranges = RANGES[state.shape] || {};
  for (const [name, def] of Object.entries(spec.params)) {
    if (typeof def === 'boolean') {
      const row = document.createElement('div');
      row.className = 'ctl ctl-check';
      row.innerHTML = `<label for="p-${name}">${name}<output>${state.params[name]}</output></label>`;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = `p-${name}`;
      cb.checked = !!state.params[name];
      cb.onchange = () => {
        state.params[name] = cb.checked;
        row.querySelector('output').textContent = String(cb.checked);
        scheduleRebuild(false);
      };
      row.appendChild(cb);
      paramsBox.appendChild(row);
      continue;
    }
    if (typeof def === 'string') {
      const row = document.createElement('div');
      row.className = 'ctl';
      row.innerHTML = `<label for="p-${name}">${name}</label>`;
      const sel = document.createElement('select');
      sel.id = `p-${name}`;
      for (const o of PALETTE_OPTIONS) {
        const opt = document.createElement('option');
        opt.value = o;
        opt.textContent = o;
        sel.appendChild(opt);
      }
      sel.value = state.params[name] ?? def;
      sel.onchange = () => { state.params[name] = sel.value; scheduleRebuild(false); };
      row.appendChild(sel);
      paramsBox.appendChild(row);
      continue;
    }
    if (Array.isArray(def) || def === null) {
      // lathe profile: pick one of the preset outlines
      const row = document.createElement('div');
      row.className = 'ctl';
      row.innerHTML = `<label for="p-${name}">${name}</label>`;
      const sel = document.createElement('select');
      sel.id = `p-${name}`;
      for (const pname of Object.keys(LATHE_PROFILES)) {
        const o = document.createElement('option');
        o.value = pname;
        o.textContent = pname;
        sel.appendChild(o);
      }
      sel.onchange = () => { state.params[name] = LATHE_PROFILES[sel.value]; scheduleRebuild(false); };
      row.appendChild(sel);
      paramsBox.appendChild(row);
      continue;
    }
    const [min, max, step] = ranges[name] || [0, 1, 0.01];
    const row = document.createElement('div');
    row.className = 'ctl';
    const id = `p-${name}`;
    row.innerHTML = `<label for="${id}">${name}<output>${state.params[name] ?? def}</output></label>`;
    const input = document.createElement('input');
    input.type = 'range';
    input.id = id;
    input.min = min; input.max = max; input.step = step;
    input.value = state.params[name] ?? def;
    const out = row.querySelector('output');
    input.oninput = () => {
      const v = Number(input.value);
      state.params[name] = v;
      out.textContent = Number.isInteger(step) ? String(v) : v.toFixed(2);
      scheduleRebuild(false);
    };
    row.appendChild(input);
    paramsBox.appendChild(row);
  }
}

function selectShape(name) {
  state.shape = name;
  shapeSelect.value = name;
  try { history.replaceState(null, '', `#shape=${encodeURIComponent(name)}`); } catch { /* file:// */ }
  state.params = defaultParams(name);
  const spec = SHAPES[name];
  document.getElementById('equation').textContent = spec.equation;
  document.getElementById('notes').textContent = spec.notes;
  document.getElementById('closedTag').textContent = spec.closed ? 'closed manifold' : 'open surface';
  document.getElementById('closedTag').className = 'tag ' + (spec.closed ? 'closed' : 'open');
  buildParamControls();
  rebuild(true);
}

shapeSelect.onchange = () => selectShape(shapeSelect.value);

document.getElementById('res').oninput = (e) => {
  state.resolution = Number(e.target.value);
  document.getElementById('resOut').textContent = String(state.resolution);
  scheduleRebuild(false);
};

document.getElementById('profile').onchange = (e) => {
  state.profile = e.target.value;
  try { history.replaceState(null, '', `#shape=${encodeURIComponent(state.shape)}&profile=${state.profile}`); } catch { /* file:// */ }
  report = validate(mesh, state.profile);
  renderReport();
};

/* toolbar */
const btnRotate = document.getElementById('btn-rotate');
const btnWire = document.getElementById('btn-wire');
const btnGrid = document.getElementById('btn-grid');

btnRotate.onclick = () => {
  state.autoRotate = !state.autoRotate;
  controls.autoRotate = state.autoRotate;
  btnRotate.classList.toggle('on', state.autoRotate);
};
btnWire.onclick = () => {
  state.wireframe = !state.wireframe;
  material.wireframe = state.wireframe;
  btnWire.classList.toggle('on', state.wireframe);
};
btnGrid.onclick = () => {
  state.grid = !state.grid;
  grid.visible = state.grid;
  ground.visible = state.grid;
  btnGrid.classList.toggle('on', state.grid);
};
document.getElementById('btn-reset').onclick = () => { if (state.gallery) enterGallery(); else frameModel(); };
document.getElementById('btn-gallery').onclick = () => { if (state.gallery) exitGallery(); else enterGallery(); };
for (const btn of document.querySelectorAll('[data-view]')) {
  btn.onclick = () => { if (state.gallery) exitGallery(); setView(btn.dataset.view); };
}
document.getElementById('btn-shot').onclick = () => {
  renderer.render(scene, camera);
  download(`forge3d-${state.shape}.png`, renderer.domElement.toDataURL('image/png'));
};
document.getElementById('btn-stl').onclick = () => {
  const bytes = toSTL(mesh, state.shape);
  download(`forge3d-${state.shape}.stl`, new Blob([bytes], { type: 'model/stl' }));
};
document.getElementById('btn-viewer').onclick = () => {
  const html = viewerHtml(mesh, state.shape, state.params);
  download(`forge3d-${state.shape}-viewer.html`, new Blob([html], { type: 'text/html' }));
};

function download(name, data) {
  const a = document.createElement('a');
  a.href = typeof data === 'string' ? data : URL.createObjectURL(data);
  a.download = name;
  a.click();
  if (typeof data !== 'string') setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  const k = e.key.toLowerCase();
  if (k === 'w') btnWire.click();
  else if (k === 'g') btnGrid.click();
  else if (k === 's') document.getElementById('btn-shot').click();
  else if (k === 'r') frameModel();
});

/* ------------------------------------------------------------------ */
/* make_viewer: one self-contained HTML file with this mesh baked in    */
/* ------------------------------------------------------------------ */
function viewerHtml(m, name, params) {
  const pos = new Float32Array(m.positions), idx = new Uint32Array(m.indices);
  const b64 = (buf) => {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const st = stats(m);
  const colLine = m.colors ? `const C = "${b64(new Float32Array(m.colors).buffer)}";\n` : '';
  const colAttr = m.colors ? 'geom.setAttribute("color", new THREE.BufferAttribute(toF32(C), 3));\n' : '';
  const matLine = m.colors
    ? 'new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, metalness: 0.0, roughness: 0.9, side: THREE.DoubleSide })'
    : 'new THREE.MeshStandardMaterial({ color: 0x9fb4d8, metalness: 0.35, roughness: 0.32, side: THREE.DoubleSide })';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${name} — forge3d viewer</title>
<style>
html,body{margin:0;height:100%;background:#0b0d10;overflow:hidden;font-family:ui-sans-serif,system-ui,sans-serif}
#hud{position:fixed;top:14px;left:14px;padding:12px 14px;border-radius:12px;background:rgba(16,19,24,.78);
border:1px solid rgba(255,255,255,.08);color:#e8ecf2;font-size:12px;line-height:1.6;backdrop-filter:blur(10px)}
#hud h1{margin:0 0 6px;font-size:13px;font-weight:600}
#hud span{color:#9aa4b2}
</style></head><body>
<div id="hud"><h1>${name}</h1>
<span>${st.faces} triangles · ${st.vertices} vertices · ${st.extents.map((e) => e.toFixed(2)).join(' × ')} mm</span><br>
<span>drag to orbit · scroll to zoom</span></div>
<script type="importmap">{"imports":{"three":"https://unpkg.com/three@0.169.0/build/three.module.js","three/addons/":"https://unpkg.com/three@0.169.0/examples/jsm/"}}</script>
<script type="module">
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
const P = "${b64(pos.buffer)}", I = "${b64(idx.buffer)}";
${colLine}
const toF32 = (s) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Float32Array(u.buffer); };
const toU32 = (s) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Uint32Array(u.buffer); };
const positions = toF32(P), indices = toU32(I);
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x0b0d10);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.01, 10000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.autoRotate = true; controls.autoRotateSpeed = 1.1;
scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x14171c, 0.6));
const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(4, 7, 5); scene.add(key);
const geom = new THREE.BufferGeometry();
geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
geom.setIndex(new THREE.BufferAttribute(indices, 1));
${colAttr}geom.computeVertexNormals();
const mesh = new THREE.Mesh(geom, ${matLine});
scene.add(mesh);
geom.computeBoundingBox();
const c = geom.boundingBox.getCenter(new THREE.Vector3()), s = geom.boundingBox.getSize(new THREE.Vector3());
const d = Math.max(s.x, s.y, s.z) / (2 * Math.tan(camera.fov * Math.PI / 360)) * 1.9;
mesh.position.copy(c).negate();
controls.target.set(0, 0, 0); camera.position.set(d * 0.72, d * 0.5, d * 0.72); controls.update();
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
(function tick() { requestAnimationFrame(tick); controls.update(); renderer.render(scene, camera); })();
<\/script></body></html>`;
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */
resize();
// a link can point at one shape and profile: #shape=involute_gear&profile=web
const hash = new URLSearchParams(location.hash.slice(1));
const wantedShape = hash.get('shape');
const wantedProfile = hash.get('profile');
if (wantedProfile && ['print', 'web', 'game', 'cad', 'any'].includes(wantedProfile)) state.profile = wantedProfile;
selectShape(wantedShape && SHAPES[wantedShape] ? wantedShape : 'supershape');
if (hash.get('view') === 'gallery') enterGallery();
document.getElementById('res').value = state.resolution;
document.getElementById('resOut').textContent = String(state.resolution);
document.getElementById('profile').value = state.profile;
document.getElementById('shapeCount').textContent = String(Object.keys(SHAPES).length);
