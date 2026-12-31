"""Build the IR from repository state and drive one full configuration rollout.

Single-render source of truth (ADR-002): every rollout renders the complete
desired state from the DB. ADR-026 多密钥平权: every key in an upstream
upstream expands into its own IR upstream (provider id ``{upstream_id}#{seq}``,
credential ref ``{upstream_id}#{seq}``) and its own copy of every upstream
model (``{model_id}#k{seq}``); public-model targets expand the same way, so one
logical target becomes one same-priority routing layer entry per key (E18:
P2C 下的平权分流). E20 修正：该展开只对 failover/weighted 成立——AG 对
conditional targets 按 first-match 求值（首条独占、无请求内切换），同 when 多条
``#kN`` 只会让 N-1 把密钥静默 0 流量，故 conditional 模式每个 target 只渲染
第一把密钥的一条（并打 warning）；无 when 兜底也随之只渲染单条，与 AG
硬校验「至多 1 条无 when 且必须末条」对齐。The IR references credential refs,
never inline keys; where those files live on disk and how they are written is
adapter-owned (the rollout hands the plaintext over only at the
``materialize_credentials`` boundary, W6 ticket 03).
Per-upstream transforms load from upstreams.transforms_json (task-164). ADR-010
hardening: active ban/cooldown rules exclude targets at render time (E3: health
is AG-process-local), the IR self-validates before any write (E8: AG accepts
priority=0), and failed rollouts are archived as status="failed" revisions.
"""

from __future__ import annotations

import logging
from dataclasses import replace

from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.crypto import SecretBox
from l01_core.errors import AppError, ErrorCode
from l01_core.settings import get_settings
from l01_core.timeutil import now_ms
from l02_domain.ir import (
    AccessLogSpec,
    ApiKeyPolicySpec,
    ClientKeySpec,
    GatewayIR,
    McpEndpointSpec,
    McpGatewaySpec,
    McpTargetSpec,
    PublicModelSpec,
    TargetSpec,
    UpstreamModelSpec,
    UpstreamSpec,
    sort_targets,
)
from l02_domain.transforms_codec import transforms_from_json
from l02_domain.validation import validate_gateway_ir
from l03_adapters.spi import CredentialFile, DataPlaneAdapter
from l04_repo.orm import (
    ApiKeyORM,
    McpPublicORM,
    McpPublicToolORM,
    McpUpstreamORM,
    ModelTargetORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
    UserORM,
)
from l04_repo.repository import get_settings_row
from l05_service.availability import evaluate
from l05_service.policy_store import (
    load_policy_config,
    policies_spec_from_config,
    stored_policy_blocks,
)
from l05_service.suspension import is_key_entitled
from l05_service.upstream_ops import UpstreamKey, key_rows

#: ADR-021 settings column: metadata | full; anything else means "unset".
ACCESS_LOG_LLM_KEY = "payload_logging"
ACCESS_LOG_LLM_MODES = ("metadata", "full")

logger = logging.getLogger(__name__)


def _entitled_client_key_specs(session: Session) -> tuple[ClientKeySpec, ...]:
    """Current active client keys whose owner passes the data-plane predicate.

    ADR-040/ADR-076: active key + active owner + balance above the suspension
    line. This is the only source for forward renders and rollback rebinds.
    """
    return tuple(
        ClientKeySpec(
            id=key.id,
            key_hash=key.key_hash,
            user_id=key.user_id,
            enabled=True,
            key_suffix=key.key_suffix,
        )
        for key, user_status, balance_micro in session.execute(
            select(ApiKeyORM, UserORM.status, UserORM.balance_micro)
            .join(UserORM, UserORM.id == ApiKeyORM.user_id)
            .order_by(ApiKeyORM.created_at_ms, ApiKeyORM.id)
        ).all()
        if is_key_entitled(
            key_status=key.status, user_status=user_status, balance_micro=balance_micro
        )
    )


def current_client_auth(session: Session) -> tuple[ApiKeyPolicySpec, tuple[ClientKeySpec, ...]]:
    """Derive the current client authentication section from the database.

    Rollback uses archived routing and non-auth policy intent, but client auth
    is always current: the live api_key policy (including the anonymous toggle
    and mode) plus the keys currently entitled by ``is_key_entitled``. This is
    deliberately independent of whether current routes render, so restoring old
    routes can never restore an old keyHash or the old policy toggle.
    """
    policy_config, _updated = load_policy_config(session)
    policies = policies_spec_from_config(policy_config)
    return policies.api_key, _entitled_client_key_specs(session)


def _mcp_gateway_spec(session: Session) -> McpGatewaySpec | None:
    """Build the AG-native MCP fragment from admin configuration only.

    No calls are made here. Disabled resources are absent; enabled public MCPs
    with no mapped tools are absent as well. Secrets travel only in the IR
    handed to the adapter and are rendered into its private candidate file.
    """
    from l05_service import mcp_upstreams

    publics = list(
        session.scalars(
            select(McpPublicORM).where(McpPublicORM.enabled).order_by(McpPublicORM.name)
        ).all()
    )
    all_upstreams = list(session.scalars(select(McpUpstreamORM)).all())
    upstreams = {row.id: row for row in all_upstreams if row.enabled}

    def stdio_target(row: McpUpstreamORM, tools: tuple[str, ...] = ()) -> McpTargetSpec:
        config = mcp_upstreams._config(row)
        creds = mcp_upstreams._load_credentials(row)
        env = creds.get("env") if isinstance(creds.get("env"), dict) else {}
        return McpTargetSpec(
            name=row.service_name,
            transport="stdio",
            command=str(config.get("command") or "python"),
            args=tuple(str(v) for v in config.get("args", [])),
            env=tuple(sorted((str(k), str(v)) for k, v in env.items())),
            allowed_tools=tools,
        )

    # Disabled rows still go to the isolated runtime so an admin can configure,
    # probe and then save a public mapping without the control plane spawning it.
    runtime_targets = tuple(stdio_target(row) for row in all_upstreams if row.transport == "stdio")
    if not publics:
        return (
            McpGatewaySpec(endpoints=(), stdio_runtime_targets=runtime_targets)
            if runtime_targets
            else None
        )
    rows = list(
        session.scalars(
            select(McpPublicToolORM).order_by(
                McpPublicToolORM.public_id,
                McpPublicToolORM.position,
                McpPublicToolORM.id,
            )
        ).all()
    )
    grouped: dict[str, dict[str, list[str]]] = {}
    for member in rows:
        if member.public_id not in {p.id for p in publics}:
            continue
        if member.upstream_id not in upstreams:
            continue
        grouped.setdefault(member.public_id, {}).setdefault(member.upstream_id, []).append(
            member.tool_name
        )
    endpoints: list[McpEndpointSpec] = []
    for public in publics:
        targets: list[McpTargetSpec] = []
        for upstream_id, tools in grouped.get(public.id, {}).items():
            row = upstreams[upstream_id]
            config = mcp_upstreams._config(row)
            creds = mcp_upstreams._load_credentials(row)
            if row.transport == "http":
                targets.append(
                    McpTargetSpec(
                        name=row.service_name,
                        transport="http",
                        url=str(config.get("url") or ""),
                        headers=tuple(sorted(mcp_upstreams._http_headers(creds).items())),
                        allowed_tools=tuple(tools),
                    )
                )
            elif row.transport == "stdio":
                targets.append(stdio_target(row, tuple(tools)))
        if targets:
            endpoints.append(
                McpEndpointSpec(
                    name=public.name,
                    path="/mcp/" + public.name,
                    targets=tuple(targets),
                )
            )
    if not endpoints:
        return (
            McpGatewaySpec(endpoints=(), stdio_runtime_targets=runtime_targets)
            if runtime_targets
            else None
        )
    auth_url = str(getattr(get_settings(), "mcp_ext_authz_url", "") or "")
    return McpGatewaySpec(
        endpoints=tuple(endpoints), auth_url=auth_url, stdio_runtime_targets=runtime_targets
    )


def build_render_plan(
    session: Session, *, revision: str, adapter: DataPlaneAdapter | None = None
) -> tuple[GatewayIR, tuple[CredentialFile, ...]]:
    """Compose the full IR plus the adapter-bound credential intents.

    The driver is injected (S2: l05 never imports a concrete adapter); when given,
    its capability declaration fills the IR guardrails block. The credentials are
    neutral ``CredentialFile`` intents (ref + plaintext, no destination): the
    adapter chooses where its key files live and writes them through its own
    ``materialize_credentials`` port.
    """
    settings = get_settings()
    secret_box = SecretBox(settings.secret_key)
    stamp = now_ms()
    # One evaluator owns ban/cooldown truth (rule table + its legacy column
    # projection); rendering never interprets cooldown_until_ms itself.
    availability = evaluate(session, stamp)
    upstreams = list(session.scalars(select(UpstreamORM).where(UpstreamORM.enabled)))
    # A model in cooldown stays visible in the console but must not route (old
    # system: still listed by /v1/models, skipped by the router).
    models = [
        row
        for row in session.scalars(select(UpstreamModelORM).where(UpstreamModelORM.enabled))
        if row.id not in availability.excluded_upstream_model_ids
    ]
    public_models = [
        row
        for row in session.scalars(select(PublicModelORM).where(PublicModelORM.enabled))
        if row.id not in availability.excluded_public_model_ids
    ]
    targets = [
        target
        for target in session.scalars(
            select(ModelTargetORM)
            .where(ModelTargetORM.enabled)
            .order_by(ModelTargetORM.priority, ModelTargetORM.position, ModelTargetORM.id)
        )
        if target.id not in availability.blocked_target_ids
    ]

    targets_by_public: dict[str, list[ModelTargetORM]] = {}
    for target in targets:
        targets_by_public.setdefault(target.public_model_id, []).append(target)

    # ADR-026 密钥展开: one provider per key row. The seq is the 1-based ordinal
    # in (created_at_ms, id) order - the same stable order the console lists.
    upstream_specs: list[UpstreamSpec] = []
    credentials: list[CredentialFile] = []
    key_seqs_by_upstream: dict[str, list[int]] = {}
    for upstream in upstreams:
        key_rows = _upstream_key_rows(session, upstream.id)
        if not key_rows:
            raise AppError(
                ErrorCode.APPLY_FAILED,
                f"上游 {upstream.name}（{upstream.id}）没有可用密钥行，拒绝下发："
                "每把密钥展开为独立 provider，必须携带自己的密钥文件（E17 安全红线）。",
            )
        seqs: list[int] = []
        for seq, row in enumerate(key_rows, start=1):
            ref = provider_id(upstream.id, seq)
            credentials.append(CredentialFile(ref=ref, plaintext=secret_box.decrypt(row.key_enc)))
            seqs.append(seq)
            upstream_specs.append(
                UpstreamSpec(
                    id=ref,
                    base_url=upstream.base_url,
                    api_style=upstream.api_style,
                    key_file=ref,
                    transforms=transforms_from_json(upstream.transforms_json),
                    max_buffer_bytes=upstream.max_buffer_bytes,
                )
            )
        key_seqs_by_upstream[upstream.id] = seqs

    upstream_ids = {u.id for u in upstreams}
    routable_models = [m for m in models if m.upstream_id in upstream_ids]
    model_db_ids = {m.id for m in routable_models}
    upstream_id_by_model = {m.id: m.upstream_id for m in routable_models}
    model_specs = [
        UpstreamModelSpec(
            id=model_alias(model.id, seq),
            upstream_id=provider_id(model.upstream_id, seq),
            upstream_model_name=model.name,
            model_type=model.model_type,
        )
        for model in routable_models
        for seq in key_seqs_by_upstream[model.upstream_id]
    ]

    public_specs: list[PublicModelSpec] = []
    for public in public_models:
        rows = targets_by_public.get(public.id, [])
        # W4: weighted targets keep builder order (weight is a relative ratio,
        # not a sort key); failover/conditional keep priority order.
        if public.routing_mode != "weighted":
            rows = sorted(rows, key=lambda t: t.priority)
        spec_targets: list[TargetSpec] = []
        for t in rows:
            if t.upstream_model_id not in model_db_ids:
                continue
            seqs = key_seqs_by_upstream[upstream_id_by_model[t.upstream_model_id]]
            # E20（P0-RESULTS §E20）：AG 对 conditional targets 按 first-match
            # 求值——同 when 的多条 #kN 条目 validate 合法但运行时首条独占
            # （40:0，无告警），N-1 把密钥静默 0 流量，且 when 条目间无请求内
            # 切换。密钥维度的展开只在 failover/weighted 成立（E18 P2C 平权），
            # conditional 每个 target 只渲染第一把密钥的一条；无 when 兜底也
            # 因此天然单条，满足 AG 硬校验「至多 1 条无 when 且必须末条」。
            if public.routing_mode == "conditional":
                key_count = len(seqs)
                seqs = seqs[:1]
                if key_count > 1:
                    logger.warning(
                        "对外模型 %s: conditional 模式密钥平权不生效（E20）：上游 %s 配了"
                        "%d 把密钥，AG conditional targets 按 first-match 首条独占"
                        "（同谓词其余密钥 0 流量、无请求内切换），每目标仅使用第一把密钥；"
                        "密钥级平权/容错只有 failover/weighted 模式支持",
                        public.name,
                        upstream_id_by_model[t.upstream_model_id],
                        key_count,
                    )
            spec_targets.extend(
                TargetSpec(
                    id=f"{t.id}#k{seq}",
                    upstream_model_id=model_alias(t.upstream_model_id, seq),
                    priority=t.priority,
                    weight=t.weight,
                    when=t.when_expr,
                )
                for seq in seqs
            )
        targets_tuple = tuple(spec_targets)
        if not targets_tuple:
            continue  # no-target public models never render (contract invariant 1)
        ordered = (
            sort_targets(targets_tuple) if public.routing_mode == "failover" else targets_tuple
        )
        public_specs.append(
            PublicModelSpec(name=public.name, targets=ordered, routing_mode=public.routing_mode)
        )

    # ADR-040 item 3 / ADR-076: one predicate decides data-plane entitlement —
    # the key is active, its owner is active (not disabled / soft-deleted), and
    # the owner's balance is above the suspension line. Stored key status is
    # deliberately left untouched, so recharging or re-enabling restores it.
    key_specs = _entitled_client_key_specs(session)
    mcp_spec = _mcp_gateway_spec(session)

    policies_block, guardrails_block, limits_block = stored_policy_blocks(session, adapter)
    access_log = _access_log_spec(session)
    if access_log is not None:
        policies_block = replace(policies_block, access_log=access_log)
    if not public_specs:
        # Zero renderable public models is an explicit desired data-plane state,
        # not a no-op (audit R15): clear every LLM provider, model, public route
        # and client key so the gateway cannot keep serving the previous config.
        # Policies/limits stay; legacy MCP is never part of the IR (ticket 02).
        # The adapter renders a strict empty API-key policy for this route-less
        # state, so no request is let through.
        cleared = GatewayIR(
            revision=revision,
            upstreams=(),
            models=(),
            public_models=(),
            api_keys=(),
            limits=limits_block,
            policies=policies_block,
            guardrails=guardrails_block,
            mcp=mcp_spec,
        )
        result = validate_gateway_ir(cleared)
        if not result.ok:
            raise AppError(
                ErrorCode.APPLY_FAILED,
                "IR 自校验失败，拒绝下发",
                details={"errors": list(result.errors)},
            )
        return cleared, ()
    ir = GatewayIR(
        revision=revision,
        upstreams=tuple(upstream_specs),
        models=tuple(model_specs),
        public_models=tuple(public_specs),
        api_keys=key_specs,
        limits=limits_block,
        policies=policies_block,
        guardrails=guardrails_block,
        mcp=mcp_spec,
    )
    # E8: --validate-only misses business invariants (accepts priority=0), so the
    # control plane re-checks every IR invariant before any file is touched.
    result = validate_gateway_ir(ir)
    if not result.ok:
        raise AppError(
            ErrorCode.APPLY_FAILED,
            "IR 自校验失败，拒绝下发",
            details={"errors": list(result.errors)},
        )
    return ir, tuple(credentials)


def _upstream_key_rows(session: Session, upstream_id: str) -> list[UpstreamKey]:
    """The upstream's credentials; keys_json order is the stable render order."""
    upstream = session.get(UpstreamORM, upstream_id)
    return key_rows(upstream) if upstream is not None else []


def provider_id(upstream_id: str, seq: int) -> str:
    """ADR-026/E18 provider name: one independent AG upstream per key."""
    return f"{upstream_id}#{seq}"


def model_alias(model_id: str, seq: int) -> str:
    """E18 裁决的唯一别名形态 ``{model}#k{seq}``，禁用同名多条（validate 抓不住，
    首条独占其余静默丢弃）。"""
    return f"{model_id}#k{seq}"


def stored_credential_files(session: Session) -> tuple[CredentialFile, ...]:
    """Every stored upstream credential, enabled or not (票57 回滚补齐).

    Rolling back re-applies an archived config text, and that text references
    the key files it needed when it was rendered. The prune pass after a later
    successful apply may have deleted them (a disabled upstream contributes no
    files, so its files are stale). The control plane can only re-materialize
    what still exists in the database -- deleting a key really does orphan old
    revisions -- so this walks ALL upstreams, not only the enabled ones, and
    keeps the render order (1-based ordinal in (created_at_ms, id)).
    """
    secret_box = SecretBox(get_settings().secret_key)
    files: list[CredentialFile] = []
    upstreams = session.scalars(select(UpstreamORM).order_by(UpstreamORM.id)).all()
    for upstream in upstreams:
        for seq, row in enumerate(key_rows(upstream), start=1):
            try:
                plaintext = secret_box.decrypt(row.key_enc)
            except Exception as exc:  # noqa: BLE001 - one Chinese failure, no path leak
                raise AppError(
                    ErrorCode.CRYPTO_FAILED,
                    "回滚前补齐密钥文件失败：连接密钥无法解密",
                    details={"upstream": upstream.id, "seq": seq},
                ) from exc
            files.append(CredentialFile(ref=provider_id(upstream.id, seq), plaintext=plaintext))
    return tuple(files)


def _access_log_spec(session: Session) -> AccessLogSpec:
    """ADR-021: resolve the payload-logging switch; always render a log DB source.

    The data-plane log DB is a bootstrap dependency: usage ingestion, the
    request-log pages and retention all read it, so an unset switch must not
    leave a fresh install without a data source. The switch is a neutral system
    fact (metadata = no bodies, full = bodies stored); WHERE the log DB lives
    is adapter-owned (ADR-029 ticket 04), so database_url stays empty and the
    adapter renders its own deployment default.
    """
    mode = get_settings_row(session).payload_logging
    if mode.strip() not in ACCESS_LOG_LLM_MODES:
        mode = "metadata"
    return AccessLogSpec(database_url="", llm=mode.strip())
