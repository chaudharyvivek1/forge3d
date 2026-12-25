# The forge3d browser playground

**Live:** <https://chaudharyvivek1.github.io/forge3d/>

A single static page that runs the geometry side of forge3d in the browser: pick a
model family, move its parameters, and the mesh is rebuilt, measured and validated on
every frame. No server, no install, no Python process, no CDN.

![The playground: shape picker and parameters on the left, the model card and validate_model() panel over the viewport](demo/playground.png)

| Gallery — every family at once | A planet from `geometry/planets.py` |
|---|---|
| ![gallery](demo/playground-gallery.png) | ![planet](demo/playground-planet.png) |

---

## Quick start

| You want | Do this |
|---|---|
| Open it | <https://chaudharyvivek1.github.io/forge3d/> |
| Open one shape directly | `…/forge3d/#shape=planet&profile=print` |
| Open the gallery directly | `…/forge3d/#view=gallery` |
| Run it locally | `python3 -m http.server -d docs 8765` then <http://localhost:8765/> |

No build step: the page is `docs/index.html` + `docs/playground.js` + `docs/geometry.js`,
with three.js r169 vendored under `docs/vendor/`.

---

## The page, piece by piece

**Left sidebar — what gets built**

- **Shape family** — all 19 families, grouped by kind (surface, swept, solid of
  revolution, mechanical, fractal, procedural). Picking one resets its parameters to
  the defaults from `list_shapes()`.
- **Equation** — the closed-form (or algorithm) that defines the family, straight from
  the Python `ShapeSpec.equation`.
- **Parameters** — one slider per parameter, with the same names and defaults as the
  Python spec. Booleans are checkboxes (`planet.canyon`), strings are dropdowns
  (`planet.palette`), and `lathe.profile` picks one of four preset outlines.
- **resolution** — the `nu`/`nv` grid of the mesh builder, 24–192 (the Python default
  is 96). For `planet` the resolution comes from its own `subdivisions` parameter.
- **validation profile** — `print`, `web`, `game`, `cad` or `any`; this decides which
  `validate_model()` checks run and which face budget applies.

**Model card (top left of the viewport) — what got built**

Triangles, vertices, extents in millimetres, volume, surface area, body count,
watertightness, and the wall-clock build time in this browser.

**`validate_model()` panel (top right) — what the project thinks of it**

The checks from `src/forge3d/validate.py`, with the same ids, severities and face
budgets. See [Validation](#validation) below.

**Toolbar — how you look at it**

| Button | What it does |
|---|---|
| `auto-rotate` | turntable (key **R** is reset view, **W** wireframe, **G** grid, **S** snapshot) |
| `wireframe` | draw the triangle edges |
| `grid` | ground grid + shadow catcher, scaled to the model |
| `gallery` | every family on one screen, each spinning; **click one to open it** |
| `iso` `front` `side` `top` | camera presets around the current model |
| `reset view` | re-frame the model |
| `snapshot PNG` | save the current viewport |
| `download STL` | binary STL of the current mesh (84-byte header + 50 bytes per triangle) |
| `export viewer HTML` | a single self-contained page with this mesh baked in — the `make_viewer` counterpart |

Drag to orbit, scroll to zoom, right-drag to pan (three.js `OrbitControls`).

---

## The 19 model families

15 are ports of `src/forge3d/geometry/surfaces.py` (same names, same parameters, same
defaults). Two more come from other parts of the repo, and two are playground-only
additions — labelled so you know which is which.

| Family | Kind | Source in the repo | Parameters (defaults) |
|---|---|---|---|
| `supershape` | surface | `surfaces.py` | `m` 6, `n1` 0.3, `n2` 0.6, `n3` 0.6, `scale` 1 |
| `spherical_harmonic` | surface | `surfaces.py` | `seed` 3, `terms` 3, `scale` 1 |
| `superellipsoid` | surface | `surfaces.py` | `e1` 0.5, `e2` 0.5, `a` `b` `c` 1 |
| `bumpy_sphere` | surface | `surfaces.py` | `radius` 1, `amplitude` 0.15, `freq_u` 6, `freq_v` 4 |
| `mobius` | surface (open) | `surfaces.py` | `radius` 1, `width` 0.4, `twists` 1 |
| `helicoid` | surface (open) | `surfaces.py` | `radius` 1, `pitch` 0.4, `turns` 1 |
| `catenoid` | surface (open) | `surfaces.py` | `c` 0.6, `height` 1 |
| `torus_knot` | swept | `surfaces.py` | `p` 2, `q` 3, `R` 2, `tube` 0.35 |
| `lissajous` | swept | `surfaces.py` | `a` 3, `b` 4, `c` 5, `delta` π/2, `radius` 0.18 |
| `spring` | swept | `surfaces.py` | `turns` 5, `radius` 1, `pitch` 0.5, `wire` 0.15 |
| `seashell` | swept | `surfaces.py` | `turns` 3.2, `growth` 0.28, `base_radius` 0.12, `wire` 0.06 |
| `involute_gear` | mechanical | `surfaces.py` | `teeth` 20, `module` 0.2, `thickness` 0.4, `pressure_angle` 20 |
| `twisted_prism` | solid of revolution | `surfaces.py` | `sides` 6, `radius` 1, `height` 2, `twist` π/3 |
| `lathe` | solid of revolution | `surfaces.py` | `profile` — 4 presets (vase, pawn, bottle, bowl) |
| `menger_sponge` | fractal | `surfaces.py` | `level` 2, `size` 3 |
| `planet` | procedural | `geometry/planets.py` | `seed` 7, `subdivisions` 4, `radius` 100, `terrain_amplitude` 0.035, `roughness` 1, `crater_density` 0.55, `canyon` off, `canyon_depth` 0.05, `palette` mars |
| `procedural_chair` | procedural | `examples/procedural_chair.py` | `SEAT_W` 420, `SEAT_D` 400, `SEAT_H` 45, `SEAT_Z` 430, `BACK_H` 400, `BACK_T` 28, `LEG_W` 34, `LEG_INSET` 22 |
| `klein_bottle` | surface | **playground addition** | `a` 2 |
| `sierpinski_tetrahedron` | fractal | **playground addition** | `level` 3, `size` 2 |

### planet

`geometry/planets.py`, ported: a unit icosphere displaced by 3D value-noise fBm
(6 octaves plus 4 detail octaves), analytic bowl-and-rim craters at Fibonacci-sphere
sites, and an optional great-circle canyon with noisy walls. Vertex colours come from
the same height field, so the albedo and the silhouette always agree.

- `palette` — `mars`, `moon`, and `ice` (the third is a playground addition).
- Craters are jittered by a JS PRNG instead of numpy's PCG64, so a seed gives the
  same terrain but different crater sites than Python. `crater_density: 0` is
  bit-identical to Python.
- The colour ramp is sRGB→linear converted before it goes to three.js, so it looks
  like the palette rather than washed out.

### procedural_chair

`examples/procedural_chair.py`, ported: seat, 8°-tilted backrest, four legs and two
cross braces, each a box placed from the millimetre dimensions above. It is eight
disconnected bodies by design, so the print profile warns `single_body` — the honest
answer for a chair made of boxes.

### klein_bottle and sierpinski_tetrahedron

Playground-only additions, not in `surfaces.py`:

- `klein_bottle` — the figure-8 immersion. It has no boundary (0 open edges), but the
  surface passes through itself, so the seam is non-manifold: `validate_model` reports
  non-manifold edges and inconsistent winding. That is the correct verdict for a
  self-intersecting immersion, not a bug.
- `sierpinski_tetrahedron` — 4<sup>level</sup> separate closed tetrahedra, multi-body
  like `menger_sponge`.

---

## Validation

The panel is `validate()` from `src/forge3d/validate.py`, ported for the checks that
do not need trimesh. Same ids, same severities, same budgets:

| Check | Severity | Profiles | Detail |
|---|---|---|---|
| `geometry_present` | error | all | triangle count > 0 |
| `dimensions_nonzero` | error | all | largest extent > 1e-6 |
| `no_degenerate_faces` | error (print, cad) / warn | all | zero-area triangles |
| `face_budget` | error (web, game) / warn | all | print 2,000,000 · web 250,000 · game 60,000 triangles |
| `watertight` | error | print, cad | every edge shared by exactly two faces |
| `winding_consistent` | error | print, cad | no directed edge used twice |
| `positive_volume` | error | print, cad | signed volume > 0 |
| `single_body` | warn | print, cad (≤1), web (≤8), game (≤4) | connected components over shared edges |
| `uv_mapping` | warn | web | always reported as absent — a procedural mesh has no UVs |
| `lod_headroom` | warn | game | triangles before decimation |

Not ported (they need trimesh or a `ModelSpec`): `repair_model`, `repair_report`,
spec conformance (`dimensions_match_spec`, `units_plausible`), texture/UV analysis.
The page never pretends to have run those.

Body count is computed the way `trimesh.split()` does it — connected components of
**faces** over shared edges, not shared vertices — so a Menger sponge reports 400
bodies at level 2 and a Sierpinski tetrahedron 64 at level 3.

---

## The code

```
docs/
  index.html              the page: layout, styles, the about section
  playground.js           controls, three.js scene, gallery, STL + viewer export
  geometry.js             the port: builders, stats(), validate(), toSTL()
  vendor/three/           three.js r169 (module + OrbitControls + RoomEnvironment)
  port-check/check.py     builds the Python reference numbers
  port-check/check.mjs    rebuilds them in JS and diffs
```

### `geometry.js` API

```js
import { SHAPES, listShapes, buildShape, stats, validate, toSTL, icosphere } from './geometry.js';

const mesh = buildShape('torus_knot', { p: 3, q: 4 }, 96);
// → { positions: Float64Array, indices: Uint32Array, colors?: Float32Array, name, params }

stats(mesh);            // vertices, faces, extents, area, volume, degenerate, boundaryEdges,
                        // nonManifoldEdges, isWatertight, isWindingConsistent, bodyCount
validate(mesh, 'print'); // { ok, profile, checks: [{ id, ok, severity, detail, hint }], summary }
toSTL(mesh, 'torus_knot'); // Uint8Array — binary STL
```

`buildShape(name, params, resolution)` takes the same arguments as the Python
`build_shape(name, params, resolution)`; `resolution` clamps to 12–512 like Python.

### Adding a family

1. Write a builder in `geometry.js` that returns `{ positions, indices }` (a
   `Float64Array` of xyz triples and a `Uint32Array` of triangle indices) — the
   primitives `ringsToMesh`, `sphericalSurface`, `tubeFromCurve`, `revolve`,
   `extrudePolygon` and `finalize` + `fixWinding` cover everything the existing
   families need.
2. Add it to `BUILDERS`.
3. Add an entry to `SHAPES` with `equation`, `params` (defaults), `closed`, `family`,
   `notes` — the sidebar, the gallery and the sliders all read from there.
4. Add slider bounds to `RANGES` in `playground.js` (the table is UI-only).
5. `node docs/port-check/check.mjs` to confirm you broke nothing.

---

## Fidelity — what matches Python, and what does not

**Checked and identical.** `python3 docs/port-check/check.py && node docs/port-check/check.mjs`
rebuilds 34 cases — all 15 surface families, 12 parameter variations, 6 planets and
the chair — and compares vertex count, triangle count, extents, surface area, volume,
watertightness and body count. All 34 match.

The port keeps the same ring-stitching mesh builder (`ringsToMesh`), the same
parallel-transport tube frames, the same winding repair (BFS over shared edges, then
invert a negative shell), and the same vertex welding (1e-6 quantisation vs trimesh's
default).

**Deliberately different, and said so on the page:**

| Thing | Why |
|---|---|
| `spherical_harmonic` with `seed` outside 1–12 | numpy's `default_rng(seed)` is precomputed and embedded for seeds 1–12 (exact match); other seeds use a small JS PRNG and give a different, same-character blob |
| `planet` craters and canyon orientation | jitter comes from numpy's PCG64 in Python and a JS PRNG here; set `crater_density: 0` and `canyon: off` for a bit-identical planet |
| Rendering | three.js PBR with a room environment; the Python side has its own CPU preview renderer (`forge3d.render`) |
| `planet` vertex colours | sRGB→linear converted for three.js |
| Mesh cleanup | trimesh's `process=True` also drops duplicate faces; the JS `finalize()` does the same, except for multi-body builders (Menger, chair, Sierpinski) where Python's `concatenate` keeps them |

---

## Limitations

- **No repair.** The playground validates; it does not run `repair_model`, `decimate`,
  hole filling or winding fixes. Rebuild at another resolution instead.
- **No UVs, no textures, no GLB export.** STL and a single-file HTML viewer only.
- **Two families are not in the Python package** (`klein_bottle`,
  `sierpinski_tetrahedron`) — the page labels them as playground additions.
- **Resolution caps.** Surface families cap at 512 (the Python clamp); the planet
  caps at `subdivisions` 6 (≈ 41k vertices) so a phone can still drag a slider.
- **Validation is the geometry half of `validate_model`.** `ModelSpec` conformance
  (target dimensions, units plausibility) needs a brief, which this page does not have.

---

## How the site is published

`.github/workflows/pages.yml` uploads `docs/` with `actions/upload-pages-artifact` and
deploys it with `actions/deploy-pages` on every push to `main` that touches `docs/`.
GitHub Pages must be enabled once in **Settings → Pages → Source: GitHub Actions**.

The page is plain static files with relative URLs, so it also works from any static
host or a local `http.server`.
