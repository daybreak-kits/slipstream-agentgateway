"""W10 ticket 42: the balance line hides keys and only threshold crossings roll out.

Rendering is the one data-plane gate: a user whose balance is at or below 0.01 USD
(10_000 micro) contributes no client key, while the stored key status stays
untouched. Billing compares each touched user's balance across one pass and asks
for exactly one rollout when anyone crosses the line in either direction.
"""

from __future__ import annotations

from sqlalchemy import select
from tests.conftest import seed_channel

from l01_core.crypto import AesGcmBox
from l01_core.timeutil import now_ms
from l02_domain.models import UsageEvent
from l03_adapters.mock import MockAdapter
from l04_repo.orm import ApiKeyORM, ConfigRevisionORM, UpstreamModelORM, UserORM
from l05_service.client_keys import issue_client_key
from l05_service.rendering import build_render_plan
from l05_service.usage_pull import pull_once
from l06_api.deps import get_adapter


def _add_user_key(factory, user_id: str, balance_micro: int) -> str:
    with factory() as session:
        session.add(
            UserORM(
                id=user_id,
                name=user_id,
                balance_micro=balance_micro,
                created_at_ms=now_ms(),
            )
        )
        session.flush()
        issued = issue_client_key(
            session, user_id=user_id, box=AesGcmBox("test-secret"), name=user_id
        )
        session.commit()
        return issued.key_id


def _set_input_price(factory, micro_per_1m: int) -> None:
    with factory() as session:
        model = session.get(UpstreamModelORM, "umdl_test")
        assert model is not None
        model.cost_input_per_1m_micro = micro_per_1m
        model.cost_output_per_1m_micro = 0
        session.commit()


def _usage(event_id: str, *, key_id: str, upstream_id: str, tokens: int = 1000) -> UsageEvent:
    return UsageEvent(
        event_id=event_id,
        started_at_ms=now_ms(),
        http_status=200,
        requested_model="flagship",
        public_model="flagship",
        upstream_model="glm-5.3",
        provider=upstream_id,
        api_key_id=key_id,
        input_tokens=tokens,
        total_tokens=tokens,
    )


def _rendered_key_ids(session) -> set[str]:
    ir, _credentials = build_render_plan(session, revision="rev_test", adapter=MockAdapter())
    return {spec.id for spec in ir.api_keys}


def test_balance_at_or_below_the_line_hides_keys_without_touching_status(
    engine_and_sessionmaker,
):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    at_line = _add_user_key(factory, "usr_at_line", 10_000)
    below = _add_user_key(factory, "usr_below", 9_999)
    above = _add_user_key(factory, "usr_above", 10_001)

    with factory() as session:
        rendered = _rendered_key_ids(session)
        assert seed["key_id"] in rendered
        assert above in rendered
        assert at_line not in rendered
        assert below not in rendered
        assert session.get(ApiKeyORM, at_line).status == "active"
        assert session.get(ApiKeyORM, below).status == "active"
        assert session.get(ApiKeyORM, above).status == "active"


def test_topup_back_over_the_line_restores_the_key(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    below = _add_user_key(factory, "usr_below", 9_999)
    adapter = MockAdapter()
    client.app.dependency_overrides[get_adapter] = lambda: adapter

    with factory() as session:
        assert below not in _rendered_key_ids(session)

    topped = client.post(
        "/api/v1/users/usr_below/balance",
        json={"amount_micro": 2, "note": "back over the line"},
        headers={"Idempotency-Key": "test-topup-back-over"},
    )
    assert topped.status_code == 200, topped.text
    assert topped.json()["balance_after_micro"] == 10_001

    with factory() as session:
        assert below in _rendered_key_ids(session)
        assert session.get(ApiKeyORM, below).status == "active"
        revisions = session.scalars(select(ConfigRevisionORM)).all()
        assert len(revisions) == 1
        assert revisions[0].reason == "balance-topup"
        assert revisions[0].trigger == "manual"


def test_one_pull_with_two_crossings_rolls_out_once(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_input_price(factory, 10_000_000)  # 1000 tokens -> 10_000 cost -> 12_000 charge
    key_a = _add_user_key(factory, "usr_a", 12_000)
    key_b = _add_user_key(factory, "usr_b", 13_000)
    key_c = _add_user_key(factory, "usr_c", 50_000)
    adapter = MockAdapter(
        usage_events=(
            _usage("evt_a", key_id=key_a, upstream_id=seed["upstream_id"]),
            _usage("evt_b", key_id=key_b, upstream_id=seed["upstream_id"]),
        )
    )

    with factory() as session:
        assert pull_once(session, adapter) == 2
        session.commit()
        revisions = session.scalars(select(ConfigRevisionORM)).all()
        assert len(revisions) == 1
        assert revisions[0].reason == "balance-suspend"
        # 票57：系统自动触发的下发记录为 auto（界面显示「自动调整」）。
        assert revisions[0].trigger == "auto"
        artifact = revisions[0].artifact
        assert key_a not in artifact
        assert key_b not in artifact
        assert key_c in artifact
        assert session.get(UserORM, "usr_a").balance_micro == 0
        assert session.get(UserORM, "usr_b").balance_micro == 1_000
        assert session.get(UserORM, "usr_c").balance_micro == 50_000
    refused = client.post(f"/api/v1/config/rollback/{revisions[0].id}")
    assert refused.status_code == 422, refused.text
    assert refused.json()["code"] == "VALIDATION_ERROR"
    assert "自动调整的版本不作为回滚目标" in refused.json()["message"]


def test_a_pull_that_crosses_nobody_does_not_roll_out(engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_input_price(factory, 10_000_000)
    key_a = _add_user_key(factory, "usr_a", 50_000)
    key_b = _add_user_key(factory, "usr_b", 60_000)
    adapter = MockAdapter(
        usage_events=(
            _usage("evt_a", key_id=key_a, upstream_id=seed["upstream_id"]),
            _usage("evt_b", key_id=key_b, upstream_id=seed["upstream_id"]),
        )
    )

    with factory() as session:
        assert pull_once(session, adapter) == 2
        session.commit()
        assert session.scalars(select(ConfigRevisionORM)).all() == []
        assert adapter.status().config_hash is None
        # Replaying the same page bills nothing new and still must not roll out.
        assert pull_once(session, adapter) == 0
        session.commit()
        assert session.scalars(select(ConfigRevisionORM)).all() == []
