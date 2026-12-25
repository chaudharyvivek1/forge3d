"""Reference side of the port check.

Builds every ported model with the real Python package and writes the numbers
the browser port has to reproduce to a JSON file. Run from the repository root:

    python3 docs/port-check/check.py
    node docs/port-check/check.mjs

`check.mjs` rebuilds the same cases with docs/geometry.js and compares vertex
count, triangle count, extents, surface area, volume and watertightness.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "examples"))

from forge3d.geometry.planets import PlanetParams, generate_planet  # noqa: E402
from forge3d.geometry.surfaces import build_shape  # noqa: E402

OUT = Path(__file__).resolve().parent / "python_stats.json"

CASES: list[tuple[str, dict, int]] = [
    # every one of the 15 families from geometry/surfaces.py at the default resolution
    *[(name, {}, 96) for name in (
        "supershape", "spherical_harmonic", "superellipsoid", "torus_knot", "lissajous",
        "spring", "seashell", "involute_gear", "twisted_prism", "lathe", "mobius",
        "helicoid", "catenoid", "menger_sponge", "bumpy_sphere",
    )],
    # parameter variations
    ("supershape", {"m": 8, "n1": 0.5, "n2": 1.0, "n3": 1.0}, 64),
    ("spherical_harmonic", {"seed": 7, "terms": 5}, 64),
    ("spherical_harmonic", {"seed": 11, "terms": 6}, 64),
    ("spherical_harmonic", {"seed": 4, "terms": 3}, 64),
    ("involute_gear", {"teeth": 12, "module": 0.3, "thickness": 0.6, "pressure_angle": 25}, 128),
    ("torus_knot", {"p": 3, "q": 4, "R": 2.5, "tube": 0.3}, 64),
    ("lissajous", {"a": 5, "b": 2, "c": 7, "delta": 0.7, "radius": 0.1}, 80),
    ("menger_sponge", {"level": 1, "size": 3.0}, 32),
    ("bumpy_sphere", {"radius": 1.2, "amplitude": 0.3, "freq_u": 8, "freq_v": 3}, 48),
    ("lathe", {"profile": [[0, 0], [1, 0], [0.5, 1], [0, 2]]}, 48),
    ("twisted_prism", {"sides": 5, "radius": 0.8, "height": 3.0, "twist": 2.0}, 48),
    ("catenoid", {"c": 0.4, "height": 1.5}, 48),
]


def main() -> int:
    cases: list[dict] = []

    for name, params, res in CASES:
        m = build_shape(name, params, res)
        cases.append({
            "name": name, "params": params, "res": res,
            "v": len(m.vertices), "f": len(m.faces),
            "ext": [round(float(x), 6) for x in m.extents],
            "area": round(float(m.area), 6), "vol": round(float(m.volume), 6),
            "water": bool(m.is_watertight),
        })

    # planet: terrain only (crater sites are jittered by numpy's PCG64 in Python
    # and by a JS PRNG in the browser, so only the noise path can be compared)
    for seed in (3, 7, 11):
        for amp in (0.035, 0.06):
            mesh, _ = generate_planet(PlanetParams(
                radius=100.0, seed=seed, subdivisions=4,
                terrain_amplitude=amp, crater_density=0.0, canyon=False,
            ))
            cases.append({
                "name": "planet",
                "params": {"seed": seed, "subdivisions": 4, "radius": 100.0,
                           "terrain_amplitude": amp, "roughness": 1.0, "crater_density": 0.0,
                           "canyon": False, "canyon_depth": 0.05, "palette": "mars"},
                "res": 96,
                "v": len(mesh.vertices), "f": len(mesh.faces),
                "ext": [round(float(x), 6) for x in mesh.extents],
                "area": round(float(mesh.area), 6), "vol": round(float(mesh.volume), 6),
                "water": bool(mesh.is_watertight),
            })

    # procedural chair (examples/procedural_chair.py)
    import procedural_chair

    chair = procedural_chair.build()
    cases.append({
        "name": "procedural_chair", "params": {}, "res": 96,
        "v": len(chair.vertices), "f": len(chair.faces),
        "ext": [round(float(x), 6) for x in chair.extents],
        "area": round(float(chair.area), 6), "vol": round(float(chair.volume), 6),
        "water": bool(chair.is_watertight), "bodies": len(chair.split()),
    })

    OUT.write_text(json.dumps(cases))
    print(f"wrote {len(cases)} cases to {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
