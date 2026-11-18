"""A tiny durable job store.

3D generation is slow — a hosted text-to-3D call can take minutes, and an
OpenSCAD CSG rebuild on a complex part can take tens of seconds. Blocking an
agent's tool call on that is how you blow a context window or a timeout, so
every generation goes through a job record the agent can poll.
"""

from __future__ import annotations

import contextlib
import json
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path

from .platform_support import atomic_write

QUEUED, RUNNING, SUCCEEDED, FAILED = "queued", "running", "succeeded", "failed"
#: The caller asked for this job to stop and it stopped. Distinct from `failed`:
#: nothing went wrong, and retrying is a decision, not a repair.
CANCELLED = "cancelled"
#: The work may or may not exist remotely. Distinct from `failed` on purpose:
#: retrying a `failed` job is normal, retrying an `uncertain` one costs money.
UNCERTAIN = "uncertain"

# One lock for the whole process, not one per store instance. Each `_store()`
# call builds a new JobStore, so a per-instance lock serialised nothing between
# concurrent tool calls — the comment claimed process-wide safety it did not have.
_PROCESS_LOCK = threading.Lock()


# ---------------------------------------------------------------------------
# heartbeat ticker (one thread for the whole process)
# ---------------------------------------------------------------------------
_ACTIVE_LOCK = threading.Lock()
#: job_id -> (store root, last touch, interval)
_ACTIVE: dict[str, tuple[Path, float, float]] = {}
_TICKER_STARTED = False
_TICKER_LOCK = threading.Lock()


def _start_ticker() -> None:
    global _TICKER_STARTED
    with _TICKER_LOCK:
        if _TICKER_STARTED:
            return
        _TICKER_STARTED = True
        threading.Thread(target=_ticker_loop, name="forge3d-heartbeat",
                         daemon=True).start()


def _ticker_loop() -> None:
    """Touch every registered job that is due, then sleep for the shortest gap.

    The cadence adapts to the smallest registered interval so a caller asking for
    a fast heartbeat gets one, while a production server with 20 s intervals is
    not woken every 50 ms.
    """
    while True:
        with _ACTIVE_LOCK:
            due = list(_ACTIVE.items())
            cadence = min((entry[2] for entry in _ACTIVE.values()), default=1.0)
        time.sleep(min(max(cadence, 0.05), 2.0))

        now = time.time()
        for job_id, (root, last, interval) in due:
            if now - last < interval:
                continue
            try:
                store = JobStore(root)
                job = store.get(job_id)
                if job is None or job.terminal:
                    with _ACTIVE_LOCK:
                        _ACTIVE.pop(job_id, None)
                    continue
                store.touch(job_id)
            except Exception:  # noqa: BLE001 - a heartbeat must never break a job
                continue
            with _ACTIVE_LOCK:
                if job_id in _ACTIVE:
                    _ACTIVE[job_id] = (root, now, interval)


@dataclass
class Job:
    id: str
    backend: str
    status: str = QUEUED
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    spec: dict = field(default_factory=dict)
    output: str | None = None
    error: str | None = None
    log: str = ""
    meta: dict = field(default_factory=dict)
    #: Set by `cancel_job`. A flag on the record rather than an in-process
    #: object, so a cancel survives a restart and works across processes that
    #: share the work directory. The pipeline polls it between stages.
    cancel_requested: bool = False

    @property
    def terminal(self) -> bool:
        return self.status in (SUCCEEDED, FAILED, CANCELLED, UNCERTAIN)

    def to_dict(self) -> dict:
        return asdict(self)


class JobStore:
    def __init__(self, root: Path) -> None:
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        # MCP servers call tools from a threadpool, so two jobs can be written
        # concurrently. The lock is module-level (see _PROCESS_LOCK) so it is
        # shared by every store instance; atomic replace means a reader never
        # sees a half-written record.
        self._lock = _PROCESS_LOCK

    def _path(self, job_id: str) -> Path:
        return self.root / f"{job_id}.json"

    def create(self, backend: str, spec: dict) -> Job:
        job = Job(id=uuid.uuid4().hex[:12], backend=backend, spec=spec)
        self.save(job)
        return job

    def save(self, job: Job) -> Job:
        job.updated_at = time.time()
        with self._lock:
            atomic_write(self._path(job.id), json.dumps(job.to_dict(), indent=2))
        return job

    def get(self, job_id: str) -> Job | None:
        p = self._path(job_id)
        if not p.exists():
            return None
        return Job(**json.loads(p.read_text(encoding="utf-8")))

    def list(self, limit: int = 20) -> list[Job]:
        """Most recent jobs first, tolerant of concurrent writers.

        A record can be replaced between the glob and the stat — `os.replace`
        removes the temp name — so both the sort key and the read have to treat a
        vanished file as "skip", not as an error. This raced under three parallel
        generations and took the whole call down.
        """
        stamped = []
        for path in self.root.glob("*.json"):
            try:
                stamped.append((path.stat().st_mtime, path))
            except OSError:
                continue
        stamped.sort(key=lambda pair: pair[0], reverse=True)

        out = []
        for _mtime, path in stamped[:limit]:
            try:
                out.append(Job(**json.loads(path.read_text(encoding="utf-8"))))
            except (OSError, json.JSONDecodeError, TypeError):
                continue
        return out

    def request_cancel(self, job_id: str) -> tuple[Job | None, bool]:
        """Ask a job to stop. Returns (job, accepted).

        `accepted` is False when the job already reached a terminal state — a
        cancel that arrives after the model was written must not rewrite history
        into "cancelled", because the file exists and the caller may already be
        using it.
        """
        with self._lock:
            job = self.get(job_id)
            if job is None:
                return None, False
            if job.terminal:
                return job, False
            job.cancel_requested = True
            job.status = CANCELLED if job.status == QUEUED else job.status
            atomic_write(self._path(job.id), json.dumps(job.to_dict(), indent=2))
            return job, True

    def cancel_requested(self, job_id: str) -> bool:
        """Has a cancel been asked for? Cheap, and safe to call between stages."""
        try:
            job = self.get(job_id)
        except (OSError, json.JSONDecodeError, TypeError):
            return False
        return bool(job and job.cancel_requested)

    def cancelled(self, job: Job, stage: str = "") -> Job:
        """Record a job as cancelled at `stage` and persist it."""
        job.cancel_requested = True
        job.status = CANCELLED
        job.error = f"cancelled by the caller{f' during {stage}' if stage else ''}"
        job.meta = {**(job.meta or {}), "cancelled_at_stage": stage or "unknown"}
        return self.save(job)

    def finish(self, job: Job, output: str | None, log: str = "", meta: dict | None = None) -> Job:
        job.status = SUCCEEDED if output else FAILED
        job.output = output
        job.log = log[-8000:]
        job.meta = meta or {}
        return self.save(job)

    def fail(self, job: Job, error: str) -> Job:
        job.status = FAILED
        job.error = error
        return self.save(job)

    def touch(self, job_id: str) -> None:
        """Refresh a job's timestamp without disturbing its status.

        A long generation writes nothing for minutes, so `recover_stale` would
        eventually mark a perfectly healthy job as interrupted. This is the
        heartbeat that prevents it.
        """
        with self._lock:
            job = self.get(job_id)
            # A finished job must not be refreshed: touching it after completion
            # kept `updated_at` moving and made "has this job stopped?" untestable.
            if job is None or job.terminal:
                return
            job.updated_at = time.time()
            atomic_write(self._path(job.id), json.dumps(job.to_dict(), indent=2))

    def auto_heartbeat(self, job_id: str, interval: float = 20.0) -> None:
        """Register a job to be kept fresh until it reaches a terminal state.

        One shared ticker per process, not one thread per job. A thread per job
        slept for a full interval before its first check, so every generation left
        a live thread behind for at least 20 s — under load that exhausted the
        thread pool, and it took the test suite down with `can't start new thread`.
        """
        with _ACTIVE_LOCK:
            _ACTIVE[job_id] = (self.root, time.time(), max(0.05, float(interval)))
        _start_ticker()

    @contextlib.contextmanager
    def heartbeat(self, job_id: str, interval: float = 30.0):
        """Keep `job_id` fresh while a slow operation runs."""
        stop = threading.Event()

        def beat() -> None:
            while not stop.wait(interval):
                try:
                    self.touch(job_id)
                except Exception:  # noqa: BLE001 - a heartbeat must never break a job
                    return

        thread = threading.Thread(target=beat, name=f"heartbeat-{job_id}", daemon=True)
        thread.start()
        try:
            yield
        finally:
            stop.set()
            thread.join(timeout=2)

    def recover_stale(self, max_age_seconds: int = 900) -> list[str]:
        """Mark jobs orphaned by a restart as failed instead of `running` forever.

        Without this, a process that dies mid-generation leaves a job that looks
        alive forever, and an agent polling `get_job` waits on something that will
        never finish. Called at the start of every generation.
        """
        recovered = []
        now = time.time()
        for job in self.list(limit=200):
            if job.status == RUNNING and job.cancel_requested:
                # A cancel that landed on a job whose process then died: record
                # it as cancelled, not as interrupted.
                job.status = CANCELLED
                job.error = "cancelled by the caller (server restarted before it stopped)"
                self.save(job)
                recovered.append(job.id)
                continue
            if job.status in (QUEUED, RUNNING) and (now - job.updated_at) > max_age_seconds:
                job.status = FAILED
                job.error = (f"interrupted: no progress for {int(now - job.updated_at)}s "
                             "(server restarted or crashed mid-generation)")
                self.save(job)
                recovered.append(job.id)
        return recovered
