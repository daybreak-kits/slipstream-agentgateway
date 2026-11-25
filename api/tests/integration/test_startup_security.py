"""Startup security checks (W10 ticket 33): default-credential warnings and the
master-key/ciphertext consistency gate.

Seam: the application factory (l06_api.app.create_app). The tests drive the same
entry point uvicorn uses, so a refusal to start and a warning both surface where
an operator would see them.
"""

from __future__ import annotations

import json
import logging

import pytest
from tests.conftest import make_admin

from l01_core.crypto import AesGcmBox, SecretBox
from l01_core.settings import DEV_ADMIN_PASSWORD, DEV_SECRET_KEY, reset_settings_cache
from l01_core.timeutil import now_ms
from l04_repo.orm import UpstreamORM
from l05_service.client_keys import issue_client_key
from l05_service.upstream_ops import UpstreamKey
from l06_api.app import create_app

_GOOD_KEY = "test-secret"


def _seed_upstream_key(factory) -> None:
    """One upstream + one encrypted upstream key, encrypted under the good key."""
    with factory() as session:
        key = UpstreamKey(
            id="upk_startup",
            label="密钥 1",
            key_enc=SecretBox(_GOOD_KEY).encrypt("sk-upstream-secret"),
            created_at_ms=now_ms(),
        )
        session.add(
            UpstreamORM(
                id="ups_startup",
                name="startup-check",
                base_url="https://upstream.example/v1",
                api_style="openai_chat",
                keys_json=json.dumps([key.as_json()], ensure_ascii=False),
                created_at_ms=now_ms(),
            )
        )
        session.commit()


def _seed_client_key(factory) -> None:
    """One user + one encrypted client key, encrypted under the good key."""
    admin_id = make_admin(factory, username="startup-owner", password="Adm1n-pw-2026")
    with factory() as session:
        issue_client_key(session, user_id=admin_id, box=AesGcmBox(_GOOD_KEY))
        session.commit()


@pytest.mark.parametrize(
    ("seed", "expected_label"),
    [(_seed_upstream_key, "上游密钥"), (_seed_client_key, "连接密钥")],
)
def test_wrong_master_key_with_ciphertext_refuses_startup(
    seed, expected_label, engine_and_sessionmaker, monkeypatch
):
    """Existing ciphertext + a different SLIPSTREAM_SECRET_KEY must stop startup."""
    _, factory = engine_and_sessionmaker
    seed(factory)
    monkeypatch.setenv("SLIPSTREAM_SECRET_KEY", "wrong-secret")
    reset_settings_cache()
    with pytest.raises(RuntimeError) as failed:
        create_app(session_factory=factory, init_tables=False)
    message = str(failed.value)
    assert "主密钥与库里的数据对不上" in message
    assert "SLIPSTREAM_SECRET_KEY" in message
    assert expected_label in message


def test_master_key_check_skipped_without_ciphertext(engine_and_sessionmaker, monkeypatch):
    """A fresh database has nothing to decrypt, so any configured key starts."""
    _, factory = engine_and_sessionmaker
    monkeypatch.setenv("SLIPSTREAM_SECRET_KEY", "a-brand-new-key")
    reset_settings_cache()
    app = create_app(session_factory=factory, init_tables=False)
    assert app.title == "slipstream-control-plane"


def test_default_master_key_and_admin_password_warn_but_start(
    engine_and_sessionmaker, monkeypatch, caplog
):
    """Developers get a loud Chinese warning yet the app still boots."""
    _, factory = engine_and_sessionmaker
    monkeypatch.setenv("SLIPSTREAM_SECRET_KEY", DEV_SECRET_KEY)
    monkeypatch.setenv("SLIPSTREAM_ADMIN_PASSWORD", DEV_ADMIN_PASSWORD)
    reset_settings_cache()
    with caplog.at_level(logging.WARNING, logger="slipstream.startup"):
        app = create_app(session_factory=factory, init_tables=False)
    assert app.title == "slipstream-control-plane"
    assert "主密钥仍是开发默认值" in caplog.text
    assert "初始管理员口令仍是默认值" in caplog.text
    assert "SLIPSTREAM_SECRET_KEY" in caplog.text
    assert "SLIPSTREAM_ADMIN_PASSWORD" in caplog.text
