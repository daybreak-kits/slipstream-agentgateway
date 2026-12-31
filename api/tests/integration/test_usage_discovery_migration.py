"""0028 removes only historical model-discovery rows wrongly stored as usage."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import func, select
from tests import dialect

from l04_repo.base import ALEMBIC_INI, current_revision, head_revision, make_sessionmaker
from l04_repo.orm import (
    GatewayUsageEventORM,
    LedgerEntryORM,
    UsageEventPayloadORM,
    UserORM,
)


def _config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def test_0028_deletes_unreferenced_discovery_rows_and_preserves_real_history() -> None:
    with dialect.empty_control_plane_engine() as engine:
        config = _config(engine)
        # 0028 changes data only: seed through the current ORM at head, then
        # rewind only the revision marker to replay its upgrade over these rows.
        command.upgrade(config, "head")
        factory = make_sessionmaker(engine)
        with factory() as session:
            session.add(UserORM(id="u-history", name="history", username="history-fixture"))
            session.flush()
            rows = [
                dict(event_id="bad_explicit", http_status=200, http_method="GET",
                     http_path="/prefix/v1/models/", requested_model="", public_model=""),
                dict(event_id="bad_root", http_status=200, http_method="GET",
                     http_path="/models", requested_model="", public_model=""),
                dict(event_id="auth_keep", http_status=401, http_method="GET",
                     http_path="/v1/models", is_auth_failure=True,
                     error="api key authentication failure: invalid credentials"),
                dict(event_id="fail_keep", http_status=503, http_method="POST",
                     http_path="/v1/chat/completions", requested_model="pub",
                     public_model="pub", error="upstream unavailable"),
                dict(event_id="model_keep", http_status=200, http_method="POST",
                     http_path="/v1/chat/completions", requested_model="pub",
                     public_model="pub", input_tokens=5, output_tokens=2, total_tokens=7),
                # Even a false record with a financial reference is not silently deleted.
                dict(event_id="protected_discovery", http_status=200, http_method="GET",
                     http_path="/v1/models", requested_model="", public_model=""),
            ]
            for values in rows:
                session.add(GatewayUsageEventORM(**values))
            session.flush()
            session.add(UsageEventPayloadORM(
                event_id="bad_explicit", payload={"fixture": "wire"}, bytes=19, created_at_ms=1
            ))
            session.add(LedgerEntryORM(
                id="ledger-guard", user_id="u-history", kind="deduct", delta_micro=-1,
                balance_after_micro=99, ref_type="usage_event",
                ref_id="protected_discovery", created_at_ms=1,
            ))
            session.commit()

        command.stamp(config, "0027")
        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        with factory() as session:
            ids = set(session.scalars(select(GatewayUsageEventORM.event_id)).all())
            assert ids == {"auth_keep", "fail_keep", "model_keep", "protected_discovery"}
            assert session.scalar(select(func.count()).select_from(UsageEventPayloadORM)) == 0
            assert session.scalar(select(func.count()).select_from(LedgerEntryORM)) == 1
            assert session.get(GatewayUsageEventORM, "model_keep").total_tokens == 7

        # Downgrade restores only the version marker: corrected false rows stay gone.
        command.downgrade(config, "0027")
        assert current_revision(engine) == "0027"
        with factory() as session:
            assert "bad_explicit" not in set(
                session.scalars(select(GatewayUsageEventORM.event_id)).all()
            )
        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
