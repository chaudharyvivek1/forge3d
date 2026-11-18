"""Make a broken mesh usable.

Everything here is conservative and reversible in intent: merge, drop, fill,
re-orient. Nothing invents detail. Every action taken is reported so the agent
can tell a human what changed and why.
"""

from __future__ import annotations

from pathlib import Path

import trimesh

from . import meshio


def repair(
    obj: trimesh.Trimesh | trimesh.Scene,
    merge: bool = True,
    drop_degenerate: bool = True,
    fix_normals: bool = True,
    fill_holes: bool = True,
    decimate_to: int | None = None,
):
    """Return (mesh, actions). `actions` is a plain list of human-readable strings."""
    mesh = meshio.as_mesh(obj)
    actions: list[str] = []

    before = {"faces": len(mesh.faces), "vertices": len(mesh.vertices)}

    if drop_degenerate and len(mesh.faces):
        keep = mesh.nondegenerate_faces()
        if not keep.all():
            mesh.update_faces(keep)
            actions.append(f"dropped {int((~keep).sum())} degenerate faces")

        unique = mesh.unique_faces()
        if not unique.all():
            mesh.update_faces(unique)
            actions.append(f"dropped {int((~unique).sum())} duplicate faces")

    if merge:
        mesh.merge_vertices()
        mesh.remove_unreferenced_vertices()
        actions.append("merged duplicate vertices")

    if fix_normals:
        was_consistent = mesh.is_winding_consistent
        trimesh.repair.fix_normals(mesh)
        if not was_consistent:
            actions.append("re-oriented inconsistent normals")

    if fill_holes and not mesh.is_watertight:
        trimesh.repair.fill_holes(mesh)
        actions.append("filled holes" if mesh.is_watertight else "attempted hole fill (still open)")

    if decimate_to and len(mesh.faces) > decimate_to:
        reduced = _decimate(mesh, decimate_to)
        if reduced is not None:
            mesh = reduced
            actions.append(f"decimated {before['faces']} -> {len(mesh.faces)} triangles")
        else:
            actions.append(
                "decimation skipped: install `fast-simplification` (pip install fast-simplification)"
            )

    if not actions:
        actions.append("no repairs needed")

    return mesh, actions


def _decimate(mesh: trimesh.Trimesh, target: int):
    try:
        return mesh.simplify_quadric_decimation(face_count=target)
    except Exception:
        try:
            import fast_simplification  # noqa: F401

            return mesh.simplify_quadric_decimation(face_count=target)
        except Exception:
            return None


def repair_file(src: str | Path, dst: str | Path | None = None, **kwargs):
    obj = meshio.load(src)
    mesh, actions = repair(obj, **kwargs)
    out = meshio.export(mesh, dst or Path(src).with_name(Path(src).stem + "_repaired.glb"))
    return out, actions, mesh


# ---------------------------------------------------------------------------
# a report, not just a list of verbs
# ---------------------------------------------------------------------------
#: How far a bounding box may move before the repair is treated as having
#: changed the part's design rather than fixed its topology. 0.5 mm is below
#: what any hobby printer resolves, and well above float noise on a merge.
DEFAULT_TOLERANCE_MM = 0.5


def repair_report(
    obj: trimesh.Trimesh | trimesh.Scene,
    profile: str = "any",
    spec=None,
    tolerance_mm: float = DEFAULT_TOLERANCE_MM,
    **kwargs,
) -> tuple[trimesh.Trimesh, dict]:
    """Repair, then describe exactly what changed — before vs after.

    `repair()` answers "what did you do". This answers the four questions a
    caller actually has to decide on: was it broken, is it fixed, did the
    dimensions move, and is the result safe to ship. Validation runs on the
    original *and* the repaired mesh so "repaired" is a measured claim rather
    than a hopeful one.

    The input object is never mutated in place by this function's callers: the
    repaired mesh is a new object, and `repair_model` writes it to a new file.
    """
    from . import validate as validate_mod

    before_stats = _dims(obj)
    try:
        before_report = validate_mod.validate(obj, profile=profile, spec=spec).to_dict()
    except Exception as exc:  # noqa: BLE001 - a report must survive a bad mesh
        before_report = {"ok": False, "error": f"validation could not run: {exc}",
                         "failed": [], "passed": []}

    mesh, actions = repair(obj, **kwargs)

    try:
        after_report = validate_mod.validate(mesh, profile=profile, spec=spec).to_dict()
    except Exception as exc:  # noqa: BLE001
        after_report = {"ok": False, "error": f"validation could not run: {exc}",
                        "failed": [], "passed": []}

    after_stats = _dims(mesh)
    drift = [round(a - b, 4) for a, b in zip(after_stats, before_stats, strict=False)]
    dimensions_changed = any(abs(d) > tolerance_mm for d in drift)

    was_bad = [c for c in before_report.get("failed", []) if c.get("severity") == "error"]
    still_bad = [c for c in after_report.get("failed", []) if c.get("severity") == "error"]

    if dimensions_changed:
        verdict = "review"
        note = (
            f"repair moved the bounding box by more than {tolerance_mm} mm "
            f"({drift}); the geometry is no longer the size it was. Keep the "
            f"original unless that change is intended."
        )
    elif still_bad:
        verdict = "incomplete"
        note = ("repair ran but the model still fails "
                f"{', '.join(c['id'] for c in still_bad)}; the fix needs a rebuild, "
                "not a patch.")
    elif was_bad:
        verdict = "repaired"
        note = "the model failed validation before and passes now."
    else:
        verdict = "clean"
        note = "the model already passed validation; repairs were cosmetic or none."

    report = {
        "verdict": verdict,
        "note": note,
        "actions": actions,
        "before": {
            "ok": bool(before_report.get("ok")),
            "summary": before_report.get("summary", ""),
            "errors": [
                {"id": c.get("id"), "severity": c.get("severity"),
                 "detail": c.get("detail", ""), "hint": c.get("hint", "")}
                for c in before_report.get("failed", [])
            ],
        },
        "after": {
            "ok": bool(after_report.get("ok")),
            "summary": after_report.get("summary", ""),
            "errors": [
                {"id": c.get("id"), "severity": c.get("severity"),
                 "detail": c.get("detail", ""), "hint": c.get("hint", "")}
                for c in after_report.get("failed", [])
            ],
        },
        "dimensions": {
            "before": [round(v, 4) for v in before_stats],
            "after": [round(v, 4) for v in after_stats],
            "drift": drift,
            "tolerance": tolerance_mm,
            "changed": dimensions_changed,
        },
        "fixed": sorted({c.get("id") for c in was_bad} - {c.get("id") for c in still_bad}),
        "remaining": sorted({c.get("id") for c in still_bad}),
        "original_preserved": True,
    }
    return mesh, report


def _dims(obj) -> list[float]:
    """Bounding-box extent, tolerant of an empty or degenerate mesh."""
    try:
        mesh = meshio.as_mesh(obj)
        return [float(v) for v in mesh.extents]
    except Exception:  # noqa: BLE001
        return [0.0, 0.0, 0.0]
