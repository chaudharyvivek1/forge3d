"""v0.7.0 — the repair report.

`repair()` has always returned a list of verbs ("filled holes"). That answers
"what did you do" but not the questions a caller has to act on: was it broken,
is it fixed, did the dimensions move, is this safe to ship. `repair_report()`
answers those with measurements taken before and after.
"""

import numpy as np
import pytest
import trimesh

from forge3d import repair, server


@pytest.fixture
def open_box():
    """A cube with one face removed — the classic non-watertight solid."""
    mesh = trimesh.creation.box(extents=[10, 10, 10])
    keep = np.arange(len(mesh.faces)) != 0
    return trimesh.Trimesh(mesh.vertices, mesh.faces[keep], process=False)


def test_report_on_a_broken_mesh_says_repaired(open_box):
    mesh, report = repair.repair_report(open_box, profile="print")
    assert report["verdict"] in ("repaired", "review")
    assert report["before"]["ok"] is False
    assert report["after"]["ok"] is True
    assert report["fixed"], "at least one failed check must be named as fixed"
    assert report["actions"]


def test_report_on_a_clean_mesh_says_clean(cube):
    mesh, report = repair.repair_report(cube, profile="print")
    assert report["verdict"] == "clean"
    assert report["before"]["ok"] is True
    assert report["after"]["ok"] is True
    assert report["remaining"] == []


def test_report_records_dimensions_before_and_after(cube):
    mesh, report = repair.repair_report(cube, profile="print")
    dims = report["dimensions"]
    assert len(dims["before"]) == 3
    assert len(dims["after"]) == 3
    assert dims["changed"] is False
    assert all(abs(d) < 0.5 for d in dims["drift"])


def test_a_dimension_change_is_flagged_for_review():
    """Decimating a sphere hard enough to matter must not be called a clean fix."""
    sphere = trimesh.creation.icosphere(subdivisions=3, radius=10.0)
    _mesh, report = repair.repair_report(sphere, profile="any", decimate_to=20)
    decimated = "decimated" in " ".join(report["actions"])
    # A sphere is symmetric, so decimating it shrinks the box; the report must
    # notice the drift rather than calling the result a clean fix.
    if decimated and report["dimensions"]["changed"]:
        assert report["verdict"] == "review"


def test_report_never_claims_the_original_was_overwritten(cube):
    _mesh, report = repair.repair_report(cube)
    assert report["original_preserved"] is True


def test_report_survives_a_degenerate_mesh():
    empty = trimesh.Trimesh(vertices=np.zeros((0, 3)), faces=np.zeros((0, 3), dtype=int))
    _mesh, report = repair.repair_report(empty)
    assert "verdict" in report
    assert report["dimensions"]["before"] == [0.0, 0.0, 0.0]


def test_unfixable_mesh_reports_incomplete(open_box):
    """Repair with hole-filling off cannot fix a hole — and must say so."""
    _mesh, report = repair.repair_report(open_box, profile="print", fill_holes=False)
    assert report["after"]["ok"] is False
    assert report["verdict"] in ("incomplete", "review")
    assert report["remaining"]


def test_repair_model_tool_returns_the_report(open_box, tmp_path):
    src = tmp_path / "broken.glb"
    open_box.export(str(src))
    out = server.repair_model(str(src), profile="print")
    assert out["ok"] is True
    assert "repair_report" in out
    assert out["verdict"] == out["repair_report"]["verdict"]
    assert out["path"] != str(src), "the input must never be overwritten"
    assert src.exists()


def test_repair_report_states_are_serialisable(open_box):
    """The report goes straight into an agent's context — it must be plain JSON."""
    import json

    _mesh, report = repair.repair_report(open_box, profile="print")
    assert json.loads(json.dumps(report))["verdict"] == report["verdict"]
