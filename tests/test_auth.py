"""v0.7.0 — principals, scopes, tenancy.

Every test here would have failed against v0.6.7, where the only credential was
one shared bearer token and every caller shared one work directory.
"""

import asyncio
import json
import os
import socket
import threading
import time

import pytest

from forge3d import auth, config, server
from forge3d.http_server import HttpConfig, PrincipalAuthMiddleware, build_app


def _registry(**entries) -> auth.ApiKeyRegistry:
    return auth.ApiKeyRegistry.from_mapping(
        {key: {"id": key, "scopes": scopes} for key, scopes in entries.items()}
    )


# ---------------------------------------------------------------------------
# the registry
# ---------------------------------------------------------------------------
def test_mapping_form_parses_keys_and_scopes():
    reg = auth.ApiKeyRegistry.from_mapping(
        {"sk-alice": {"id": "alice", "scopes": ["read", "write"], "label": "Alice"}}
    )
    principal = reg.authenticate("sk-alice")
    assert principal is not None
    assert principal.id == "alice"
    assert principal.label == "Alice"
    assert principal.scopes == frozenset({"read", "write"})


def test_list_form_parses_keys():
    reg = auth.ApiKeyRegistry.from_mapping(
        {"keys": [{"key": "sk-bob", "id": "bob", "scopes": "read write"}]}
    )
    assert reg.authenticate("sk-bob").scopes == frozenset({"read", "write"})


def test_unknown_scope_is_rejected_loudly():
    with pytest.raises(ValueError, match="unknown scope"):
        auth.ApiKeyRegistry.from_mapping({"k": {"id": "x", "scopes": ["superuser"]}})


def test_entry_without_id_is_rejected():
    with pytest.raises(ValueError, match="no 'id'"):
        auth.ApiKeyRegistry.from_mapping({"k": {"scopes": ["read"]}})


def test_prehashed_keys_are_accepted():
    import hashlib

    digest = hashlib.sha256(b"sk-secret").hexdigest()
    reg = auth.ApiKeyRegistry.from_mapping(
        {"sha256:" + digest: {"id": "carol", "scopes": ["read"]}}
    )
    assert reg.authenticate("sk-secret").id == "carol"
    assert reg.authenticate("sk-other") is None


def test_authenticate_rejects_empty_and_wrong():
    reg = _registry(**{"sk-a": ["read"]})
    assert reg.authenticate(None) is None
    assert reg.authenticate("") is None
    assert reg.authenticate("sk-b") is None


def test_describe_never_returns_key_material():
    reg = auth.ApiKeyRegistry.from_mapping(
        {"sk-supersecret": {"id": "alice", "scopes": ["read"]}}
    )
    blob = json.dumps(reg.describe())
    assert "sk-supersecret" not in blob
    assert reg.describe()[0]["id"] == "alice"


def test_multi_tenant_only_when_more_than_one_key():
    assert _registry(**{"a": ["read"]}).multi_tenant is False
    assert _registry(**{"a": ["read"], "b": ["read"]}).multi_tenant is True


def test_bad_env_json_is_an_error_not_a_fallback(monkeypatch):
    monkeypatch.setenv("FORGE3D_API_KEYS", "{not json")
    with pytest.raises(ValueError, match="not valid JSON"):
        auth.registry()


def test_env_file_is_used(monkeypatch, tmp_path):
    path = tmp_path / "keys.json"
    path.write_text(json.dumps({"keys": [{"key": "sk-x", "id": "x", "scopes": ["read"]}]}))
    monkeypatch.setenv("FORGE3D_API_KEYS_FILE", str(path))
    monkeypatch.delenv("FORGE3D_API_KEYS", raising=False)
    assert auth.registry().authenticate("sk-x").id == "x"


# ---------------------------------------------------------------------------
# scopes
# ---------------------------------------------------------------------------
def test_local_owner_holds_every_scope():
    assert all(auth.LOCAL_OWNER.can(scope) for scope in auth.SCOPES)


def test_require_raises_for_a_missing_scope():
    read_only = auth.Principal(id="ro", scopes=frozenset({"read"}))
    with auth.use(read_only):
        auth.require("read")
        with pytest.raises(auth.AuthError, match="'write'"):
            auth.require("write")
    # and the identity is restored afterwards
    assert auth.current() is auth.LOCAL_OWNER


def test_admin_implies_every_scope():
    admin = auth.Principal(id="root", scopes=frozenset({"admin"}))
    assert admin.can("write") and admin.can("exec")


def test_every_registered_tool_has_a_scope():
    names = {t.name for t in asyncio.run(server.mcp.list_tools())}
    missing = sorted(n for n in names if n not in auth.TOOL_SCOPES)
    assert not missing, f"tools with no declared scope (defaulting to write): {missing}"
    stale = sorted(set(auth.TOOL_SCOPES) - names)
    assert not stale, f"scope table names tools that no longer exist: {stale}"


def test_scope_guard_denies_a_read_only_key():
    from fastmcp.exceptions import ToolError

    guard = server.ScopeGuard()

    class Ctx:
        class message:
            name = "create_model"

    async def call_next(_ctx):
        raise AssertionError("must not be reached")

    with (
        auth.use(auth.Principal(id="ro", scopes=frozenset({"read"}))),
        pytest.raises(ToolError, match="forbidden"),
    ):
        asyncio.run(guard.on_call_tool(Ctx(), call_next))


def test_scope_guard_allows_a_permitted_call():
    guard = server.ScopeGuard()

    class Ctx:
        class message:
            name = "inspect_model"

    async def call_next(_ctx):
        return "ran"

    with auth.use(auth.Principal(id="ro", scopes=frozenset({"read"}))):
        assert asyncio.run(guard.on_call_tool(Ctx(), call_next)) == "ran"


# ---------------------------------------------------------------------------
# tenancy
# ---------------------------------------------------------------------------
def test_tenant_root_is_flat_for_the_local_owner(tmp_path, monkeypatch):
    monkeypatch.setenv("FORGE3D_API_KEYS", json.dumps({"a": {"id": "a"}, "b": {"id": "b"}}))
    assert auth.tenant_root(tmp_path, auth.LOCAL_OWNER) == tmp_path


def test_tenant_root_splits_a_multi_key_server(tmp_path, monkeypatch):
    monkeypatch.setenv("FORGE3D_API_KEYS", json.dumps({"a": {"id": "a"}, "b": {"id": "b"}}))
    alice = auth.Principal(id="alice", scopes=frozenset({"read"}))
    assert auth.tenant_root(tmp_path, alice) == tmp_path / "tenants" / "alice"


def test_tenant_root_stays_flat_for_one_key(tmp_path, monkeypatch):
    monkeypatch.setenv("FORGE3D_API_KEYS", json.dumps({"a": {"id": "a"}}))
    alice = auth.Principal(id="alice", scopes=frozenset({"read"}))
    assert auth.tenant_root(tmp_path, alice) == tmp_path


def test_safe_id_neutralises_traversal():
    assert auth.safe_id("../../etc/passwd") != "../../etc/passwd"
    assert "/" not in auth.safe_id("../../etc/passwd")
    assert auth.safe_id("alice") == "alice"


def test_workdir_is_split_per_tenant_under_multi_key(tmp_path, monkeypatch):
    monkeypatch.setenv("FORGE3D_API_KEYS", json.dumps({"a": {"id": "a"}, "b": {"id": "b"}}))
    config._settings = None
    try:
        with auth.use(auth.Principal(id="alice", scopes=frozenset({"read", "write"}))):
            root = server._workdir_root()
        assert root.name == "alice"
        assert root.parent.name == "tenants"
    finally:
        config._settings = None


def test_a_tenant_cannot_read_another_tenants_model(tmp_path, monkeypatch):
    monkeypatch.setenv("FORGE3D_API_KEYS", json.dumps({"a": {"id": "a"}, "b": {"id": "b"}}))
    config._settings = None
    try:
        other = server._workdir_root() / "models" / "x" / "secret.glb"
        other.parent.mkdir(parents=True, exist_ok=True)
        other.write_bytes(b"not really a mesh")
        with auth.use(auth.Principal(id="mallory", scopes=frozenset({"read"}))):
            _path, err = server._need(str(other))
        assert err is not None
        assert "forbidden" in err["error"]
    finally:
        config._settings = None


def test_exec_scope_is_required_for_code_backends(monkeypatch):
    from forge3d import backends
    from forge3d.spec import ModelSpec

    writer = auth.Principal(id="w", scopes=frozenset({"read", "write"}))
    with auth.use(writer):
        name, result = backends.run(
            "procedural",
            ModelSpec(name="t"),
            __import__("pathlib").Path("/tmp"),
            source="import trimesh\ndef build():\n    return trimesh.creation.box()",
        )
    assert result.ok is False
    assert "exec" in result.error
    assert name == "procedural"


def test_exec_scope_is_not_needed_for_a_non_code_backend(tmp_path, monkeypatch):
    from forge3d import backends
    from forge3d.spec import ModelSpec

    writer = auth.Principal(id="w", scopes=frozenset({"read", "write"}))
    with auth.use(writer):
        _name, result = backends.run("image", ModelSpec(name="t"), tmp_path, source=None)
    # It fails for lack of a source image, not for lack of scope.
    assert "exec" not in (result.error or "")


# ---------------------------------------------------------------------------
# the ASGI layer, end to end
# ---------------------------------------------------------------------------
def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _run_asgi(middleware_factory, headers: dict, path: str = "/mcp"):
    """Drive an ASGI middleware directly and report (status, did the app run)."""
    reached = {"called": False, "principal": None}

    async def app(scope, receive, send):
        reached["called"] = True
        reached["principal"] = auth.current()
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"{}"})

    sent = []

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http",
        "path": path,
        "method": "POST",
        "headers": [(k.encode(), v.encode()) for k, v in headers.items()],
    }
    asyncio.run(middleware_factory(app)(scope, receive, send))
    status = next((m["status"] for m in sent if m["type"] == "http.response.start"), None)
    return status, reached


def test_principal_middleware_rejects_an_unknown_key():
    reg = _registry(**{"sk-a": ["read"]})
    status, reached = _run_asgi(
        lambda app: PrincipalAuthMiddleware(app, reg), {"authorization": "Bearer sk-nope"}
    )
    assert status == 401 and reached["called"] is False


def test_principal_middleware_rejects_a_missing_header():
    reg = _registry(**{"sk-a": ["read"]})
    status, reached = _run_asgi(lambda app: PrincipalAuthMiddleware(app, reg), {})
    assert status == 401 and reached["called"] is False


def test_principal_middleware_publishes_the_principal_to_the_app():
    reg = _registry(**{"sk-a": ["read"]})
    status, reached = _run_asgi(
        lambda app: PrincipalAuthMiddleware(app, reg), {"authorization": "Bearer sk-a"}
    )
    assert status == 200
    assert reached["principal"].id == "sk-a"
    assert reached["principal"].can("read") and not reached["principal"].can("write")


def test_principal_middleware_still_accepts_the_legacy_token():
    reg = _registry(**{"sk-a": ["read"], "sk-b": ["read"]})
    status, reached = _run_asgi(
        lambda app: PrincipalAuthMiddleware(app, reg, legacy_token="owner-token"),
        {"authorization": "Bearer owner-token"},
    )
    assert status == 200
    assert reached["principal"].local is True


def test_principal_middleware_leaves_health_open():
    reg = _registry(**{"sk-a": ["read"]})
    status, reached = _run_asgi(
        lambda app: PrincipalAuthMiddleware(app, reg), {}, path="/health"
    )
    assert status == 200 and reached["called"] is True


def _start_http(cfg: HttpConfig):
    import uvicorn

    app = build_app(server.mcp, cfg)
    uv_server = uvicorn.Server(uvicorn.Config(app, host=cfg.host, port=cfg.port, log_level="error"))
    thread = threading.Thread(target=uv_server.run, daemon=True)
    thread.start()
    for _ in range(200):
        try:
            with socket.create_connection((cfg.host, cfg.port), timeout=0.2):
                break
        except OSError:
            time.sleep(0.05)
    return uv_server, thread


def _client(port: int, key: str):
    from fastmcp import Client

    return Client(f"http://127.0.0.1:{port}/mcp", auth=key)


def test_end_to_end_a_read_only_key_cannot_create_a_model(monkeypatch, tmp_path):
    """The whole chain: ASGI identity -> contextvar -> tool middleware -> refusal."""
    from fastmcp.exceptions import ToolError

    monkeypatch.setenv(
        "FORGE3D_API_KEYS",
        json.dumps({"sk-ro": {"id": "reader", "scopes": ["read"]},
                    "sk-rw": {"id": "writer", "scopes": ["read", "write"]}}),
    )
    config._settings = None
    cfg = HttpConfig(host="127.0.0.1", port=_free_port())
    uv_server, thread = _start_http(cfg)
    try:
        async def ro():
            async with _client(cfg.port, "sk-ro") as client:
                tools = await client.list_tools()
                assert "create_model" in {t.name for t in tools}
                return await client.call_tool("create_shape", {"shape": "supershape"})

        with pytest.raises(ToolError, match="forbidden"):
            asyncio.run(ro())

        async def ro_read():
            async with _client(cfg.port, "sk-ro") as client:
                result = await client.call_tool("list_backends", {})
                return result.data

        payload = asyncio.run(ro_read())
        assert payload["ok"] is True
    finally:
        uv_server.should_exit = True
        thread.join(timeout=10)
        config._settings = None


def test_end_to_end_two_keys_get_separate_work_directories(monkeypatch):
    monkeypatch.setenv(
        "FORGE3D_API_KEYS",
        json.dumps({"sk-one": {"id": "one", "scopes": ["read", "write"]},
                    "sk-two": {"id": "two", "scopes": ["read", "write"]}}),
    )
    config._settings = None
    cfg = HttpConfig(host="127.0.0.1", port=_free_port())
    uv_server, thread = _start_http(cfg)
    try:
        async def one():
            async with _client(cfg.port, "sk-one") as client:
                return (await client.call_tool("create_shape", {"shape": "supershape"})).data

        async def two():
            async with _client(cfg.port, "sk-two") as client:
                return (await client.call_tool("create_shape", {"shape": "supershape"})).data

        first = asyncio.run(one())
        second = asyncio.run(two())
        assert first["ok"] and second["ok"]
        assert os.sep + "tenants" + os.sep + "one" + os.sep in first["path"]
        assert os.sep + "tenants" + os.sep + "two" + os.sep in second["path"]

        # and two cannot read one's model, even with a valid key and a real path
        async def steal():
            async with _client(cfg.port, "sk-two") as client:
                return (await client.call_tool("inspect_model", {"path": first["path"]})).data

        stolen = asyncio.run(steal())
        assert stolen["ok"] is False
        assert "forbidden" in stolen["error"]
    finally:
        uv_server.should_exit = True
        thread.join(timeout=10)
        config._settings = None
