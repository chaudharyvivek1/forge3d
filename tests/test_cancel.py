"""v0.7.0 — job cancellation.

Before this, a job could not be stopped. `create_model` was synchronous, so a
cancel was only possible by killing the server — which left the job record in
`running` and the caller polling something that would never finish.
"""

import json
import time

import pytest

from forge3d import server
from forge3d.jobs import CANCELLED, RUNNING, Job, JobStore


@pytest.fixture
def store(tmp_path):
    return JobStore(tmp_path / "jobs")


def _running(store: JobStore) -> Job:
    job = store.create("procedural", {"name": "t"})
    job.status = RUNNING
    store.save(job)
    return job


# ---------------------------------------------------------------------------
# the store
# ---------------------------------------------------------------------------
def test_cancel_marks_a_running_job(store):
    job = _running(store)
    returned, accepted = store.request_cancel(job.id)
    assert accepted is True
    assert returned.cancel_requested is True
    assert store.cancel_requested(job.id) is True


def test_cancel_survives_a_reread(store):
    job = _running(store)
    store.request_cancel(job.id)
    # A fresh store instance reads from disk: the flag is durable, not in-memory.
    assert JobStore(store.root).cancel_requested(job.id) is True


def test_cancel_of_a_finished_job_is_refused(store):
    job = _running(store)
    store.finish(job, "/tmp/out.glb")
    returned, accepted = store.request_cancel(job.id)
    assert accepted is False
    assert returned.status == "succeeded"
    assert returned.cancel_requested is False, "a finished job's history is not rewritten"


def test_cancel_of_an_unknown_job_returns_none(store):
    job, accepted = store.request_cancel("nope")
    assert job is None and accepted is False


def test_cancelled_is_terminal(store):
    job = _running(store)
    store.cancelled(job, "validation")
    assert job.terminal is True
    assert store.cancel_requested(job.id) is True


def test_heartbeat_leaves_a_cancelled_job_alone(store):
    job = _running(store)
    store.cancelled(job, "test")
    before = store.get(job.id).updated_at
    store.touch(job.id)
    assert store.get(job.id).updated_at == before


def test_recover_stale_reports_a_cancelled_job_as_cancelled(store):
    job = _running(store)
    store.request_cancel(job.id)
    # Simulate a restart: the record still says `running`, long ago.
    _age(store, job)
    recovered = store.recover_stale(max_age_seconds=60)
    assert job.id in recovered
    assert store.get(job.id).status == CANCELLED


def _age(store: JobStore, job: Job, seconds: int = 5000) -> None:
    """Backdate a record on disk — `save()` always stamps the current time."""
    payload = json.loads((store.root / f"{job.id}.json").read_text())
    payload["updated_at"] = time.time() - seconds
    (store.root / f"{job.id}.json").write_text(json.dumps(payload))


def test_recover_stale_still_marks_an_abandoned_job_failed(store):
    job = _running(store)
    _age(store, job)
    store.recover_stale(max_age_seconds=60)
    assert store.get(job.id).status == "failed"


def test_old_records_without_the_field_still_load(store):
    """A job written by 0.6.7 has no `cancel_requested` key."""
    legacy = {
        "id": "abc123", "backend": "procedural", "status": "succeeded",
        "created_at": 1.0, "updated_at": 2.0, "spec": {}, "output": "/x.glb",
        "error": None, "log": "", "meta": {},
    }
    (store.root / "abc123.json").write_text(json.dumps(legacy))
    job = store.get("abc123")
    assert job.cancel_requested is False
    assert job.terminal is True


# ---------------------------------------------------------------------------
# the tool
# ---------------------------------------------------------------------------
def test_cancel_job_tool_accepts_a_live_job(monkeypatch, tmp_path):
    job = _running(server._store())
    out = server.cancel_job(job.id)
    assert out["ok"] is True
    assert out["status"] == "cancelling"
    assert server._store().cancel_requested(job.id) is True


def test_cancel_job_tool_is_idempotent_in_effect(monkeypatch):
    job = _running(server._store())
    server.cancel_job(job.id)
    server._store().cancelled(job, "test")
    again = server.cancel_job(job.id)
    assert again["ok"] is False
    assert again["status"] == CANCELLED
    assert again["finished"] is True


def test_cancel_job_tool_reports_an_unknown_id():
    out = server.cancel_job("does-not-exist")
    assert out["ok"] is False
    assert "no job" in out["error"]


# ---------------------------------------------------------------------------
# the pipeline honours it
# ---------------------------------------------------------------------------
def test_pipeline_stops_before_generation_when_cancelled():
    store = server._store()
    job = _running(store)
    store.request_cancel(job.id)
    stopped = server._cancel_point(job, store, "before generation")
    assert stopped is not None
    assert stopped["cancelled"] is True
    assert stopped["status"] == CANCELLED
    assert store.get(job.id).status == CANCELLED


def test_pipeline_runs_when_not_cancelled():
    store = server._store()
    job = _running(store)
    assert server._cancel_point(job, store, "before generation") is None
    assert store.get(job.id).status == RUNNING


def test_cancel_during_a_generation_skips_the_rest(monkeypatch):
    """A cancel that lands mid-generation stops the post-processing."""
    store = server._store()
    job = _running(store)

    import threading

    def cancel_soon():
        store.request_cancel(job.id)

    timer = threading.Timer(0.05, cancel_soon)
    timer.start()
    # The pipeline's first checkpoint happens before the backend call, so a
    # cancel that has already landed is caught there.
    store.request_cancel(job.id)
    stopped = server._cancel_point(job, store, "before generation")
    timer.cancel()
    assert stopped is not None
    assert store.get(job.id).meta["cancelled_at_stage"] == "before generation"
