"""Who is calling, and what may they touch.

Until v0.7.0 the HTTP transport had exactly one credential: a shared bearer
token. That answers *authentication* ("is this caller allowed in at all") and
says nothing about *authorization* ("may this caller read that model, or run
code on this host"). One leaked token meant one caller who could do everything,
and every caller could read every other caller's meshes, because they all shared
a single work directory.

This module adds the missing half, in the smallest shape that is honest:

    Principal   an identity — an id, a set of scopes, and whether it is the
                local owner (stdio server, CLI, the legacy shared token).
    Registry    the keys that map to principals. Keys are compared by SHA-256
                digest in constant time; the plaintext key is never logged,
                never echoed, and never stored.
    Scopes      read / write / exec / admin — coarse on purpose. A fine-grained
                permission matrix for 21 tools is a config file nobody maintains.
    Tenancy     when `FORGE3D_MULTI_TENANT=1`, each principal's work directory
                is a subtree of the server's: `<workdir>/tenants/<id>`. Ownership
                is then enforced by the filesystem *and* by the path checks in
                `server._need` / `server._safe_out`, not by convention.

What this deliberately is NOT: an account system, a database, or an OAuth
server. There are no users, no passwords, no sessions. A deployment that needs
those should terminate auth in a reverse proxy and mint one key per upstream
identity — see docs/security.md, which states the remaining limits plainly.
"""

from __future__ import annotations

import contextlib
import contextvars
import hashlib
import hmac
import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path

#: Coarse capability set. Order matters only for display.
SCOPES = ("read", "write", "exec", "admin")

#: Scope required to call each MCP tool. A tool absent from this map is treated
#: as `write`, so a new tool is closed by default rather than silently open.
TOOL_SCOPES: dict[str, str] = {
    # --- read: no files written, no code run -----------------------------
    "list_backends": "read",
    "plan_model": "read",
    "get_job": "read",
    "list_jobs": "read",
    "inspect_model": "read",
    "validate_model": "read",
    "model_card": "read",
    "list_shapes": "read",
    "list_providers": "read",
    "checklist": "read",
    # --- write: creates or modifies artefacts in the caller's own space ---
    "create_model": "write",
    "create_shape": "write",
    "create_planet": "write",
    "repair_model": "write",
    "convert_model": "write",
    "render_model": "write",
    "make_viewer": "write",
    "make_scene_viewer": "write",
    "review_model": "write",
    "create_handoff": "write",
    "cancel_job": "write",
    # --- admin: discloses the host's own inventory and configuration -----
    "doctor": "admin",
}

#: Tools that additionally need `exec` when the work runs caller-supplied code.
EXEC_TOOLS = frozenset({"create_model", "create_shape", "create_planet", "review_model"})


class AuthError(PermissionError):
    """The caller is known but not allowed to do this."""


@dataclass(frozen=True)
class Principal:
    """An identity. Immutable so it cannot be widened halfway through a request."""

    id: str
    scopes: frozenset[str] = field(default_factory=lambda: frozenset(SCOPES))
    label: str = ""
    #: True for the local owner: stdio transport, the CLI, or the legacy shared
    #: token. Local principals are never confined to a tenant subtree — that is
    #: what keeps `forge3d demo` and every existing deployment working.
    local: bool = False

    def can(self, scope: str) -> bool:
        return scope in self.scopes or "admin" in self.scopes

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "label": self.label,
            "scopes": sorted(self.scopes),
            "local": self.local,
        }


#: The identity used when nothing authenticated a request: a stdio MCP server
#: started by the user, or the CLI. It owns the machine, so it holds every scope.
LOCAL_OWNER = Principal(id="local", scopes=frozenset(SCOPES), label="local owner", local=True)

_current: contextvars.ContextVar[Principal] = contextvars.ContextVar(
    "forge3d_principal", default=LOCAL_OWNER
)


def current() -> Principal:
    """The principal for the work in flight. Falls back to the local owner."""
    return _current.get()


@contextlib.contextmanager
def use(principal: Principal):
    """Run a block as `principal`. Restores the previous identity on exit."""
    token = _current.set(principal)
    try:
        yield principal
    finally:
        _current.reset(token)


def require(scope: str) -> None:
    """Raise AuthError unless the current principal holds `scope`."""
    if not current().can(scope):
        raise AuthError(
            f"this API key lacks the {scope!r} scope "
            f"(it has: {', '.join(sorted(current().scopes)) or 'none'})"
        )


# ---------------------------------------------------------------------------
# the key registry
# ---------------------------------------------------------------------------
def _digest(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


_SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


def safe_id(value: str) -> str:
    """A directory-name-safe principal id.

    Ids come from configuration, which is trusted, but they become path
    components — so a `../` in one must not be able to walk out of the work
    directory. Anything that is not a plain token is replaced by its digest.
    """
    return value if _SAFE_ID.match(value or "") else "p_" + _digest(value or "")[:16]


class ApiKeyRegistry:
    """Keys -> principals, loaded from the environment.

    Two accepted shapes, because both are natural to write by hand:

        FORGE3D_API_KEYS='{"sk-abc": {"id": "alice", "scopes": ["read"]}}'

        FORGE3D_API_KEYS_FILE=/etc/forge3d/keys.json
        {"keys": [{"key": "sk-abc", "id": "alice", "scopes": ["read", "write"]}]}

    A key may also be given as a pre-hashed `sha256:` value, so the plaintext
    never has to sit in the environment of a long-lived process.
    """

    def __init__(self, entries: dict[str, Principal]) -> None:
        self._by_digest = entries

    def __len__(self) -> int:
        return len(self._by_digest)

    def __bool__(self) -> bool:
        return bool(self._by_digest)

    @property
    def multi_tenant(self) -> bool:
        """Tenancy is a property of the registry, not a separate switch.

        One key means one owner, and splitting one owner's work directory in two
        helps nobody; two or more keys means two or more parties, and they must
        not share a directory.
        """
        return len(self._by_digest) > 1

    # -- construction ----------------------------------------------------
    @classmethod
    def from_mapping(cls, raw: dict) -> ApiKeyRegistry:
        entries: dict[str, Principal] = {}
        items = raw.get("keys") if isinstance(raw.get("keys"), list) else None
        pairs: list[tuple[str, dict]] = []
        if items is not None:
            pairs = [(str(item.get("key", "")), item) for item in items if isinstance(item, dict)]
        else:
            pairs = [(str(k), v) for k, v in raw.items() if isinstance(v, dict)]

        for key, spec in pairs:
            if not key:
                continue
            principal_id = str(spec.get("id") or spec.get("name") or "").strip()
            if not principal_id:
                raise ValueError(f"API key entry {principal_id!r} has no 'id'")
            scopes = spec.get("scopes") or spec.get("scope") or ["read", "write"]
            if isinstance(scopes, str):
                scopes = [s.strip() for s in scopes.replace(",", " ").split()]
            unknown = sorted(set(scopes) - set(SCOPES))
            if unknown:
                raise ValueError(
                    f"unknown scope(s) {unknown} for key {principal_id!r}; "
                    f"choose from {list(SCOPES)}"
                )
            digest = key[len("sha256:"):] if key.startswith("sha256:") else _digest(key)
            entries[digest.lower()] = Principal(
                id=principal_id,
                scopes=frozenset(scopes),
                label=str(spec.get("label") or ""),
            )
        return cls(entries)

    @classmethod
    def from_env(cls) -> ApiKeyRegistry | None:
        """Load from FORGE3D_API_KEYS_FILE, else FORGE3D_API_KEYS, else None."""
        path = os.environ.get("FORGE3D_API_KEYS_FILE")
        if path:
            try:
                raw = json.loads(Path(path).read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as exc:
                raise ValueError(f"could not read FORGE3D_API_KEYS_FILE={path}: {exc}") from None
            return cls.from_mapping(raw)

        inline = os.environ.get("FORGE3D_API_KEYS")
        if inline:
            try:
                raw = json.loads(inline)
            except json.JSONDecodeError as exc:
                raise ValueError(f"FORGE3D_API_KEYS is not valid JSON: {exc}") from None
            return cls.from_mapping(raw)
        return None

    # -- use -------------------------------------------------------------
    def authenticate(self, presented: str | None) -> Principal | None:
        """Resolve a presented key, in constant time with respect to the keys.

        Every stored digest is compared, not just a looked-up one: an early exit
        on the first byte that differs is how a token oracle gets built.
        """
        if not presented:
            return None
        digest = _digest(presented)
        found: Principal | None = None
        for known, principal in self._by_digest.items():
            if hmac.compare_digest(known, digest):
                found = principal
        return found

    def describe(self) -> list[dict]:
        """Key ids and scopes — never the keys themselves."""
        return [p.to_dict() for p in self._by_digest.values()]


def registry() -> ApiKeyRegistry | None:
    """The process-wide registry, or None when no keys are configured."""
    return ApiKeyRegistry.from_env()


# ---------------------------------------------------------------------------
# tenancy
# ---------------------------------------------------------------------------
def tenant_root(base: Path, principal: Principal | None = None) -> Path:
    """Where this principal's artefacts live.

    Local owner: the work directory itself, unchanged. Authenticated principals
    on a multi-key server: `<workdir>/tenants/<id>`. A single-key server keeps
    one directory, because there is one party.
    """
    who = principal or current()
    reg = registry()
    if who.local or reg is None or not reg.multi_tenant:
        return Path(base)
    return Path(base) / "tenants" / safe_id(who.id)
