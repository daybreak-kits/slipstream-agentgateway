"""A04/A09: rollback keeps archived intent but binds current client entitlements."""

from __future__ import annotations

import copy
import re
import threading
import uuid
from pathlib import Path

import pytest
from sqlalchemy import select
from tests.conftest import (
    give_funded_key,
    make_admin,
    seed_channel,
)

from l01_core.errors import AppError
from l01_core.settings import get_settings
from l01_core.timeutil import now_ms
from l02_domain.ir import ApiKeyPolicySpec
from l03_adapters.agentgateway import render as ag_render
from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l03_adapters.agentgateway.render import render_artifact
from l03_adapters.fake import FakeAdapter
from l03_adapters.mock import MockAdapter
from l03_adapters.spi import (
    AdapterInfo,
    ApplyResult,
    MaterializationResult,
    make_artifact,
)
from l04_repo.orm import ApiKeyORM, ConfigRevisionORM
from l05_service import notification_cache, report_cache
from l05_service.rollout import Rollout, apply_queue_turn
from l06_api.deps import get_adapter

_KEY_HASH_RE = re.compile(r'keyHash:\s*"?([^"\s]+)"?')


def _config_path() -> Path:
    return Path(get_settings().data_plane_config_dir) / "config.yaml"


def _config_text() -> str:
    return _config_path().read_text(encoding="utf-8")


def _hashes(text: str) -> set[str]:
    return set(_KEY_HASH_RE.findall(text))


def _auth_block_present(text: str) -> bool:
    # AG renders llm.policies.apiKey at exactly four spaces; providers carry a
    # deeper `apiKey: {file: ...}` credential reference, which is not client auth.
    return re.search(r"^    apiKey:\s*$", text, re.M) is not None


def _revisions(client) -> list[dict]:
    response = client.get("/api/v1/config/revisions", params={"page_size": 50})
    assert response.status_code == 200, response.text
    return response.json()["items"]


def _active(client) -> dict:
    active = [row for row in _revisions(client) if row["status"] == "active"]
    assert len(active) == 1
    return active[0]


def _row(factory, revision_id: str) -> ConfigRevisionORM:
    with factory() as session:
        row = session.get(ConfigRevisionORM, revision_id)
        assert row is not None
        return row


def _create_manual_a(client, *, name: str = "flagship-a") -> dict:
    response = client.patch("/api/v1/public-models/pmdl_test", json={"name": name})
    assert response.status_code == 200, response.text
    active = _active(client)
    assert active["trigger"] == "manual"
    return active


def _rename(client, name: str) -> None:
    response = client.patch("/api/v1/public-models/pmdl_test", json={"name": name})
    assert response.status_code == 200, response.text


def _set_policy(client, **updates) -> None:
    response = client.get("/api/v1/policies")
    assert response.status_code == 200, response.text
    config = copy.deepcopy(response.json()["config"])
    config.update(updates)
    written = client.put("/api/v1/policies", json={"config": config})
    assert written.status_code == 200, written.text


def _set_timeout(client, value: str) -> None:
    response = client.get("/api/v1/policies")
    assert response.status_code == 200, response.text
    timeout = copy.deepcopy(response.json()["config"]["timeout"])
    timeout["request_timeout"] = value
    _set_policy(client, timeout=timeout)


def _assert_strict_empty(text: str) -> None:
    assert _hashes(text) == set()
    assert _auth_block_present(text)
    assert "keys: []" in text


def _lease_is_free(factory) -> bool:
    acquired = threading.Event()
    errors: list[BaseException] = []

    def take() -> None:
        try:
            with factory() as session:
                with apply_queue_turn(session):
                    acquired.set()
        except BaseException as exc:  # pragma: no cover - diagnostic channel
            errors.append(exc)

    worker = threading.Thread(target=take, daemon=True)
    worker.start()
    worker.join(2.0)
    assert not worker.is_alive(), "apply queue turn leaked after rollback"
    assert not errors, errors
    return acquired.is_set()


@pytest.mark.parametrize(
    "action",
    ["key_deleted", "key_disabled", "user_disabled", "user_deleted", "user_below_line"],
)
def test_rollback_after_entitlement_loss_fails_closed_with_current_empty_auth(
    client, engine_and_sessionmaker, action
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    old_hash = ids["key_hash"]
    old_key_id = ids["key_id"]
    user_id = ids["user_id"]
    a = _create_manual_a(client)
    assert old_hash in _config_text()
    _rename(client, "flagship-b")
    assert old_hash in _config_text() and "flagship-b" in _config_text()

    if action == "key_deleted":
        done = client.delete(f"/api/v1/api-keys/{old_key_id}")
        assert done.status_code in (200, 204), done.text
    elif action == "key_disabled":
        done = client.patch(
            f"/api/v1/api-keys/{old_key_id}/status",
            json={"status": "disabled"},
        )
        assert done.status_code == 200, done.text
    elif action == "user_disabled":
        done = client.patch(f"/api/v1/users/{user_id}", json={"status": "disabled"})
        assert done.status_code == 200, done.text
    elif action == "user_deleted":
        done = client.delete(f"/api/v1/users/{user_id}")
        assert done.status_code == 200, done.text
    else:
        done = client.post(
            f"/api/v1/users/{user_id}/balance/adjust",
            json={"delta_micro": -49_995_000, "note": "drop below line"},
            headers={"Idempotency-Key": f"a04-{action}-{uuid.uuid4().hex[:8]}"},
        )
        assert done.status_code == 200, done.text
        assert done.json()["balance_after_micro"] == 5_000

    # The fresh save after revocation is already fail-closed and carries no
    # old hash; the archived A still contains it historically.
    before_rollback = _config_text()
    assert "flagship-b" in before_rollback
    _assert_strict_empty(before_rollback)
    assert old_hash not in before_rollback
    assert old_hash in _row(factory, a["id"]).artifact

    notification_cache.NOTIFICATION_CACHE.put(now_ms(), [])
    report_cache.put(("a09-rollback-probe",), {"value": 1})
    rolled = client.post(f"/api/v1/config/rollback/{a['id']}")
    assert rolled.status_code == 200, rolled.text
    body = rolled.json()
    assert body["status"] == "active" and body["trigger"] == "rollback"
    assert notification_cache.size() == 0
    assert report_cache.size() == 0

    text = _config_text()
    assert "flagship-a" in text and "flagship-b" not in text
    assert old_hash not in text
    _assert_strict_empty(text)
    active = _active(client)
    assert active["id"] == body["id"]
    archived = _row(factory, body["id"])
    assert archived.status == "active" and archived.trigger == "rollback"
    assert archived.artifact == text
    assert "flagship-a" in archived.artifact
    assert old_hash not in archived.artifact
    _assert_strict_empty(archived.artifact)
    assert archived.artifact_hash != a["artifact_hash"]
    status = client.get("/api/v1/config/status").json()
    assert status["active_revision"]["id"] == body["id"]
    assert status["detail"] == "config file matches last applied hash"


def test_rollback_after_key_rotation_keeps_new_hash_and_never_old_hash(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    old_hash = ids["key_hash"]
    a = _create_manual_a(client)
    _rename(client, "flagship-b")
    rotated = client.post(
        f"/api/v1/api-keys/{ids['key_id']}/rotate",
        headers={"Idempotency-Key": f"a04-rotate-{uuid.uuid4().hex[:8]}"},
    )
    assert rotated.status_code == 200, rotated.text
    with factory() as session:
        key_row = session.get(ApiKeyORM, ids["key_id"])
        assert key_row is not None
        new_hash = key_row.key_hash
    assert new_hash and new_hash != old_hash
    assert _hashes(_config_text()) == {new_hash}
    assert old_hash not in _config_text()

    rolled = client.post(f"/api/v1/config/rollback/{a['id']}")
    assert rolled.status_code == 200, rolled.text
    body = rolled.json()
    text = _config_text()
    archived = _row(factory, body["id"])
    for content in (text, archived.artifact):
        assert "flagship-a" in content and "flagship-b" not in content
        assert old_hash not in content
        assert _hashes(content) == {new_hash}
        assert "keys: []" not in content
    assert archived.artifact == text
    assert archived.trigger == "rollback" and archived.status == "active"


def test_rollback_preserves_current_valid_key_and_restores_archived_routes_policies(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    old_hash = ids["key_hash"]
    bob_id = make_admin(factory, username=f"a04-bob-{uuid.uuid4().hex[:6]}", role="customer")
    bob = give_funded_key(factory, bob_id, balance_micro=50_000_000)
    bob_hash = bob["key_hash"]
    _set_timeout(client, "45s")
    a = _create_manual_a(client)
    assert _hashes(_config_text()) == {old_hash, bob_hash}
    assert "45s" in _config_text()
    _rename(client, "flagship-b")
    _set_timeout(client, "10s")
    deleted = client.delete(f"/api/v1/api-keys/{ids['key_id']}")
    assert deleted.status_code in (200, 204), deleted.text
    before = _config_text()
    assert "flagship-b" in before and "10s" in before and "45s" not in before
    assert _hashes(before) == {bob_hash}
    assert old_hash not in before

    rolled = client.post(f"/api/v1/config/rollback/{a['id']}")
    assert rolled.status_code == 200, rolled.text
    body = rolled.json()
    repaired_id = body["id"]
    text = _config_text()
    archived = _row(factory, repaired_id)
    for content in (text, archived.artifact):
        assert "flagship-a" in content and "flagship-b" not in content
        assert "45s" in content and "10s" not in content
        assert _hashes(content) == {bob_hash}
        assert old_hash not in content
        assert "keys: []" not in content
    assert archived.artifact == text
    assert archived.artifact_hash != a["artifact_hash"]

    # The repaired rollback revision itself is a safe subsequent rollback target.
    _rename(client, "flagship-c")
    assert "flagship-c" in _config_text() and "45s" not in _config_text()
    again = client.post(f"/api/v1/config/rollback/{repaired_id}")
    assert again.status_code == 200, again.text
    assert again.json()["trigger"] == "rollback"
    text_again = _config_text()
    row_again = _row(factory, again.json()["id"])
    for content in (text_again, row_again.artifact):
        assert "flagship-a" in content and "flagship-c" not in content
        assert "45s" in content
        assert _hashes(content) == {bob_hash}
        assert old_hash not in content
    assert row_again.artifact == text_again


def test_rollback_to_enabled_archive_keeps_current_anonymous_auth_policy(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    old_hash = ids["key_hash"]
    a = _create_manual_a(client)
    assert _auth_block_present(_config_text()) and old_hash in _config_text()
    _set_policy(client, api_key={"enabled": False, "mode": "strict"})
    after_disable = _config_text()
    assert not _auth_block_present(after_disable), [
        line for line in after_disable.splitlines() if "apiKey" in line or "keys:" in line
    ]
    assert old_hash not in _config_text()
    _rename(client, "flagship-b")
    assert "flagship-b" in _config_text() and not _auth_block_present(_config_text())

    rolled = client.post(f"/api/v1/config/rollback/{a['id']}")
    assert rolled.status_code == 200, rolled.text
    body = rolled.json()
    archived = _row(factory, body["id"])
    for content in (_config_text(), archived.artifact):
        assert "flagship-a" in content and "flagship-b" not in content
        assert not _auth_block_present(content), "old archive tried to re-enable apiKey"
        assert old_hash not in content and _hashes(content) == set()
    assert archived.artifact == _config_text()
    assert archived.trigger == "rollback" and archived.status == "active"


def test_rollback_to_anonymous_archive_cannot_disable_current_auth_policy(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    old_hash = ids["key_hash"]
    _set_policy(client, api_key={"enabled": False, "mode": "strict"})
    a = _create_manual_a(client)
    assert not _auth_block_present(_row(factory, a["id"]).artifact)
    _set_policy(client, api_key={"enabled": True, "mode": "strict"})
    assert _auth_block_present(_config_text()) and old_hash in _config_text()
    _rename(client, "flagship-b")
    assert "flagship-b" in _config_text()

    rolled = client.post(f"/api/v1/config/rollback/{a['id']}")
    assert rolled.status_code == 200, rolled.text
    body = rolled.json()
    archived = _row(factory, body["id"])
    for content in (_config_text(), archived.artifact):
        assert "flagship-a" in content and "flagship-b" not in content
        assert _auth_block_present(content), "old anonymous archive disabled current auth"
        assert _hashes(content) == {old_hash}
    assert archived.artifact == _config_text()
    assert archived.trigger == "rollback" and archived.status == "active"


class _RecordingFakeAdapter(FakeAdapter):
    """Fake transport rendering real AG YAML (the recording adapter pattern)."""

    def render(self, ir):
        return render_artifact(ir, llm_port=4000)


@pytest.mark.parametrize("kind", ["fake", "mock", "recording"])
def test_bundled_and_recording_adapters_rebind_auth_without_replaying_old_keys(
    client, engine_and_sessionmaker, kind
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    old_hash = ids["key_hash"]
    old_key_id = ids["key_id"]
    adapter = {"fake": FakeAdapter, "mock": MockAdapter, "recording": _RecordingFakeAdapter}[kind]()
    client.app.dependency_overrides[get_adapter] = lambda: adapter
    a = _create_manual_a(client)
    _rename(client, "flagship-b")
    deleted = client.delete(f"/api/v1/api-keys/{old_key_id}")
    assert deleted.status_code in (200, 204), deleted.text
    rolled = client.post(f"/api/v1/config/rollback/{a['id']}")
    assert rolled.status_code == 200, rolled.text
    row = _row(factory, rolled.json()["id"])
    assert row.status == "active" and row.trigger == "rollback"
    served = adapter._current.content
    assert served == row.artifact
    assert old_hash not in row.artifact and old_hash not in served
    assert "flagship-a" in row.artifact and "flagship-b" not in row.artifact
    if kind in ("fake", "mock"):
        assert old_key_id not in served
        assert "apiKeys: []" in served
        assert row.artifact_hash == adapter._current.hash
    else:
        _assert_strict_empty(served)
        assert row.artifact_hash == adapter._current.hash


class _OpaqueAdapter:
    """No rebind port: rollback must refuse instead of replaying a legacy driver artifact."""

    def __init__(self) -> None:
        self.apply_calls: list[object] = []
        self.rollback_calls: list[str] = []
        self.materialized: list[tuple[str, ...]] = []

    def describe(self) -> AdapterInfo:
        return AdapterInfo(adapter_id="opaque", version="test")

    def apply(self, artifact):
        self.apply_calls.append(artifact)
        return ApplyResult(ok=True, applied_hash=artifact.hash, revision_id=artifact.revision)

    def rollback(self, revision_id: str):
        self.rollback_calls.append(revision_id)
        return ApplyResult(ok=True, applied_hash="old-replayed", revision_id=revision_id)

    def materialize_credentials(self, files, *, dry_run=False, prune=True, prune_only=False):
        if dry_run:
            return MaterializationResult(dry_run=True)
        if prune_only:
            return MaterializationResult()
        self.materialized.append(tuple(file.ref for file in files))
        return MaterializationResult(written=tuple(file.ref for file in files))


def test_adapter_without_rebind_port_fails_explicitly_without_replaying(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    old_hash = ids["key_hash"]
    a = _create_manual_a(client)
    _rename(client, "flagship-b")
    deleted = client.delete(f"/api/v1/api-keys/{ids['key_id']}")
    assert deleted.status_code in (200, 204), deleted.text
    before = _config_text()
    adapter = _OpaqueAdapter()
    notification_cache.NOTIFICATION_CACHE.put(now_ms(), [])
    report_cache.put(("a04-unsupported",), {"value": 1})
    with factory() as session:
        with pytest.raises(AppError) as excinfo:
            Rollout(session, adapter).rollback(a["id"], "tester")
        session.commit()
    assert "客户端认证" in excinfo.value.message or "重绑定" in excinfo.value.message
    assert adapter.apply_calls == [] and adapter.rollback_calls == []
    assert adapter.materialized, (
        "credential files must still be materialized before rollback validation"
    )
    assert _config_text() == before and old_hash not in _config_text()
    assert notification_cache.size() == 0 and report_cache.size() == 0
    assert _lease_is_free(factory)
    with factory() as session:
        failed = session.scalars(
            select(ConfigRevisionORM).where(ConfigRevisionORM.status == "failed")
        ).all()
        assert len(failed) == 1 and failed[0].trigger == "rollback"
        assert "客户端认证" in failed[0].error_detail or "重绑定" in failed[0].error_detail
        assert _active(client)["id"] != a["id"]


def test_malformed_ag_archive_fails_closed_and_releases_queue(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)

    class _OpaqueRender(FakeAdapter):
        def render(self, ir):
            return make_artifact("opaque: yes\n", revision=ir.revision)

    opaque = _OpaqueRender()
    client.app.dependency_overrides[get_adapter] = lambda: opaque
    a = _create_manual_a(client)
    _rename(client, "flagship-b")
    client.app.dependency_overrides.pop(get_adapter, None)
    config_path = _config_path()
    before = config_path.read_bytes() if config_path.exists() else None
    notification_cache.NOTIFICATION_CACHE.put(now_ms(), [])
    report_cache.put(("a04-malformed",), {"value": 1})
    with factory() as session:
        with pytest.raises(AppError) as excinfo:
            Rollout(
                session, AgentgatewayAdapter(str(_config_path().parent), ag_binary="")
            ).rollback(a["id"], "tester")
        session.commit()
    assert "回滚下发失败" in excinfo.value.message
    assert (config_path.read_bytes() if config_path.exists() else None) == before
    assert notification_cache.size() == 0 and report_cache.size() == 0
    assert _lease_is_free(factory)
    with factory() as session:
        failed = session.scalars(
            select(ConfigRevisionORM).where(ConfigRevisionORM.status == "failed")
        ).all()
        assert len(failed) == 1 and failed[0].trigger == "rollback"
    with pytest.raises(ValueError):
        ag_render.rebase_client_auth("opaque: yes\n", policy=ApiKeyPolicySpec(), api_keys=())


class _FailingRollbackAdapter(FakeAdapter):
    def __init__(self, mode: str) -> None:
        super().__init__()
        self.mode = mode
        self.rollback_calls: list[str] = []

    def apply(self, artifact):
        if self.mode == "fail":
            return ApplyResult(ok=False, message="injected rollback rejection")
        raise RuntimeError("injected rollback crash")

    def rollback(self, revision_id: str):
        self.rollback_calls.append(revision_id)
        return ApplyResult(ok=True, applied_hash="old-replayed", revision_id=revision_id)


@pytest.mark.parametrize("mode", ["fail", "raise"])
def test_rollback_failure_or_exception_clears_caches_releases_queue_and_keeps_books(
    client, engine_and_sessionmaker, mode
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    old_hash = ids["key_hash"]
    a = _create_manual_a(client)
    _rename(client, "flagship-b")
    deleted = client.delete(f"/api/v1/api-keys/{ids['key_id']}")
    assert deleted.status_code in (200, 204), deleted.text
    before = _config_text()
    before_active = _active(client)["id"]
    adapter = _FailingRollbackAdapter(mode)
    notification_cache.NOTIFICATION_CACHE.put(now_ms(), [])
    report_cache.put((f"a09-rollback-{mode}",), {"value": 1})
    with factory() as session:
        with pytest.raises(AppError) as excinfo:
            Rollout(session, adapter).rollback(a["id"], "tester")
        session.commit()
    assert "回滚下发失败" in excinfo.value.message
    assert adapter.rollback_calls == []
    assert _config_text() == before
    assert notification_cache.size() == 0
    assert report_cache.size() == 0
    assert _lease_is_free(factory)
    with factory() as session:
        failed = session.scalars(
            select(ConfigRevisionORM).where(ConfigRevisionORM.status == "failed")
        ).all()
        assert len(failed) == 1 and failed[0].trigger == "rollback"
        assert old_hash not in failed[0].artifact
        assert "flagship-a" in failed[0].artifact
        assert "keys: []" in failed[0].artifact
    assert _active(client)["id"] == before_active


class _BlockingAGAdapter(AgentgatewayAdapter):
    """Real AG transport with a gate on the first apply to observe serialization."""

    def __init__(self, config_dir: str) -> None:
        super().__init__(config_dir, ag_binary="")
        self._lock = threading.Lock()
        self.first_entered = threading.Event()
        self.second_entered = threading.Event()
        self.release_first = threading.Event()
        self.active = 0
        self.max_active = 0
        self.events: list[tuple[str, str]] = []
        self._starts = 0

    def apply(self, artifact):
        with self._lock:
            index = self._starts
            self._starts += 1
            self.active += 1
            self.max_active = max(self.max_active, self.active)
            self.events.append(("enter", artifact.revision or ""))
            if index == 0:
                self.first_entered.set()
            else:
                self.second_entered.set()
        try:
            if index == 0:
                assert self.release_first.wait(5.0), "test never released first apply"
            return super().apply(artifact)
        finally:
            with self._lock:
                self.active -= 1
                self.events.append(("exit", artifact.revision or ""))


def test_concurrent_save_and_rollback_share_queue_and_never_interleave(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    a = _create_manual_a(client)
    _rename(client, "flagship-b")
    adapter = _BlockingAGAdapter(get_settings().data_plane_config_dir)

    save_state: dict = {}
    rollback_state: dict = {}
    rollback_called = threading.Event()

    def do_save() -> None:
        try:
            with factory() as session:
                save_state["outcome"] = Rollout(session, adapter).save_and_apply(
                    "tester", reason="concurrent-save"
                )
        except BaseException as exc:  # pragma: no cover - diagnostic channel
            save_state["error"] = exc

    def do_rollback() -> None:
        rollback_called.set()
        try:
            with factory() as session:
                rollback_state["row"] = Rollout(session, adapter).rollback(a["id"], "tester")
                session.commit()
        except BaseException as exc:  # pragma: no cover - diagnostic channel
            rollback_state["error"] = exc

    save_thread = threading.Thread(target=do_save, daemon=True)
    rollback_thread = threading.Thread(target=do_rollback, daemon=True)
    save_thread.start()
    assert adapter.first_entered.wait(2.0), "save never reached adapter.apply"
    rollback_thread.start()
    assert rollback_called.wait(2.0)
    # Old rollback raced straight into adapter.apply while save was blocked.
    overlapped = adapter.second_entered.wait(0.35)
    adapter.release_first.set()
    save_thread.join(5.0)
    rollback_thread.join(5.0)
    assert not save_thread.is_alive() and not rollback_thread.is_alive()
    assert "error" not in save_state, save_state.get("error")
    assert "error" not in rollback_state, rollback_state.get("error")
    assert not overlapped, "rollback entered adapter.apply while save held the queue"
    assert adapter.max_active == 1
    assert [kind for kind, _ in adapter.events] == ["enter", "exit", "enter", "exit"]
    row = rollback_state["row"]
    assert row.trigger == "rollback" and row.status == "active"
    text = _config_text()
    assert "flagship-a" in text and "flagship-b" not in text
    active = _active(client)
    assert active["id"] == row.id and active["trigger"] == "rollback"
    assert _row(factory, row.id).artifact == text
