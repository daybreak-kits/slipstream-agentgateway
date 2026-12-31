"""SQLAlchemy 2.0 ORM models for the current schema (26 tables; see docs/DATA-MODEL.md).

Groups:

- 配置 (16, editable/versioned): upstreams, upstream_models, public_models,
  model_targets, availability_rules, users, api_keys, admin_roles, settings,
  oidc_config, oidc_identities, plus ticket 03 managed MCP drafts:
  mcp_services, mcp_service_versions, and ticket 04 write-only encrypted
  secret bindings: mcp_secret_bindings, and ticket 07 restricted audience
  role/user allowlist associations: mcp_audience_roles, mcp_audience_users
- 运行 (8): gateway_usage_events, usage_event_payloads, request_attempts,
  ledger_entries, admin_sessions, jobs, idempotency_keys, oidc_flow_states
- 记录 (2): config_revisions, audit_logs

Conventions:
- text ids, millisecond timestamps (suffix _ms);
- money and prices are integer micro units (1 USD = 1,000,000), markups are
  integer basis points (12000 = 1.2x); no float/decimal columns anywhere;
- every FK is enforced on both databases and declares the delete behaviour in
  the database (ondelete) and, for parent->child collections, an ORM cascade so
  SQLAlchemy orders inserts by dependency;
- editable rows carry version + updated_at_ms; settings keeps one row but four
  independent section versions.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    event,
    text,
)
from sqlalchemy import (
    delete as sa_delete,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

from l04_repo.mcp_constraints import MCP_SERVICE_CHECKS, MCP_SERVICE_VERSION_CHECKS


class Base(DeclarativeBase):
    """Declarative base for every Slipstream control-plane table."""


# ---------------------------------------------------------------- 配置


class UpstreamORM(Base):
    """上游接入点；上游密钥与最近一次探测并入本行的 JSON 列。"""

    __tablename__ = "upstreams"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(255), unique=True)
    alias: Mapped[str] = mapped_column(String(255), default="")
    base_url: Mapped[str] = mapped_column(String(512))
    api_style: Mapped[str] = mapped_column(String(64), default="openai_chat")
    transforms_json: Mapped[str] = mapped_column(Text, default="")
    max_buffer_bytes: Mapped[int] = mapped_column(Integer, default=2097152)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    #: 每把密钥：id/标签/密文/末几位/创建时间/最近一次测试结果与时间，最多 20 把。
    keys_json: Mapped[str] = mapped_column(Text, default="[]")
    #: 最近一次探测（连通或发现、结果、状态码、耗时、逐步明细、发现的模型、时间）。
    last_probe_json: Mapped[str] = mapped_column(Text, default="")
    version: Mapped[int] = mapped_column(Integer, default=1)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    models: Mapped[list[UpstreamModelORM]] = relationship(
        back_populates="upstream", cascade="all, delete-orphan", passive_deletes=True
    )
    availability_rules: Mapped[list[AvailabilityRuleORM]] = relationship(
        back_populates="upstream", cascade="all, delete-orphan", passive_deletes=True
    )


class UpstreamModelORM(Base):
    """上游模型；五个整数价目列（进价 + 缓存价）与倍率都在这一行。"""

    __tablename__ = "upstream_models"
    __table_args__ = (
        UniqueConstraint("upstream_id", "name", name="uq_upstream_models_upstream_name"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    upstream_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("upstreams.id", ondelete="CASCADE")
    )
    name: Mapped[str] = mapped_column(String(255))
    model_type: Mapped[str] = mapped_column(String(64), default="chat")
    model_type_source: Mapped[str] = mapped_column(String(16), default="default")
    parameters_json: Mapped[str] = mapped_column(Text, default="")
    params_source: Mapped[str] = mapped_column(String(16), default="manual")
    #: W11 手动绑定：操作员显式指定这一行对应 models.dev 的哪个条目。
    #: 非空时兑入用它而不是按模型名猜；空串 = 未绑定（按名称匹配）。
    modelsdev_provider: Mapped[str] = mapped_column(String(64), default="")
    modelsdev_model: Mapped[str] = mapped_column(String(255), default="")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    #: 进价，每百万词元的整数微单位；NULL = 未定价（绝非静默 0）。
    cost_input_per_1m_micro: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    cost_output_per_1m_micro: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    cache_read_per_1m_micro: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    cache_write_per_1m_micro: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    #: 倍率，整数万分比；12000 = 1.2 倍。
    markup_bp: Mapped[int] = mapped_column(Integer, default=12000)
    version: Mapped[int] = mapped_column(Integer, default=1)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    upstream: Mapped[UpstreamORM] = relationship(back_populates="models")
    targets: Mapped[list[ModelTargetORM]] = relationship(
        back_populates="upstream_model", cascade="all, delete-orphan", passive_deletes=True
    )
    availability_rules: Mapped[list[AvailabilityRuleORM]] = relationship(
        back_populates="upstream_model", cascade="all, delete-orphan", passive_deletes=True
    )


class PublicModelORM(Base):
    """公开模型（对外模型名）；成员与规则分开成表，因为都要被引用。"""

    __tablename__ = "public_models"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(255), unique=True)
    routing_mode: Mapped[str] = mapped_column(String(16), default="failover")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    note: Mapped[str] = mapped_column(Text, default="")
    auto_generated: Mapped[bool] = mapped_column(Boolean, default=False)
    # A14: stable ownership for the server-managed direct-call alias. Non-null
    # only while this row is still the pure single-member auto alias of that
    # upstream model; manual name/member edits detach it (NULL = custom).
    auto_source_upstream_model_id: Mapped[str | None] = mapped_column(
        String(64),
        ForeignKey("upstream_models.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    # 关闭由「上游模型被关闭」连带写下时置真（不是操作员自己关的）；上游模型
    # 重新启用时只恢复这一类，操作员手动关闭的保持关闭。
    disabled_by_upstream: Mapped[bool] = mapped_column(Boolean, default=False)
    version: Mapped[int] = mapped_column(Integer, default=1)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    targets: Mapped[list[ModelTargetORM]] = relationship(
        back_populates="public_model", cascade="all, delete-orphan", passive_deletes=True
    )
    availability_rules: Mapped[list[AvailabilityRuleORM]] = relationship(
        back_populates="public_model", cascade="all, delete-orphan", passive_deletes=True
    )


class ModelTargetORM(Base):
    """公开模型的成员（不单独加版本号，跟公开模型走）。"""

    __tablename__ = "model_targets"
    __table_args__ = (
        UniqueConstraint(
            "public_model_id",
            "upstream_model_id",
            "when_expr",
            name="uq_model_targets_public_upstream",
        ),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    public_model_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("public_models.id", ondelete="CASCADE")
    )
    upstream_model_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("upstream_models.id", ondelete="CASCADE")
    )
    priority: Mapped[int] = mapped_column(Integer, default=1)
    weight: Mapped[int] = mapped_column(Integer, default=0)
    # 保存草稿的稳定槽位序；priority 相同的成员也不能因随机 id 次序刷新后跳回原位。
    # 旧行迁移默认 0，按 (priority, position, id) 读取仍保持升级前的确定性。
    position: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    when_expr: Mapped[str] = mapped_column(Text, default="")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    public_model: Mapped[PublicModelORM] = relationship(back_populates="targets")
    upstream_model: Mapped[UpstreamModelORM] = relationship(back_populates="targets")
    availability_rules: Mapped[list[AvailabilityRuleORM]] = relationship(
        back_populates="model_target", cascade="all, delete-orphan", passive_deletes=True
    )


class AvailabilityRuleORM(Base):
    """可用性规则；四个可空外键里恰好一列有值（数据库检查约束保证）。"""

    __tablename__ = "availability_rules"
    __table_args__ = (
        CheckConstraint(
            "((CASE WHEN upstream_id IS NULL THEN 0 ELSE 1 END) + "
            "(CASE WHEN upstream_model_id IS NULL THEN 0 ELSE 1 END) + "
            "(CASE WHEN public_model_id IS NULL THEN 0 ELSE 1 END) + "
            "(CASE WHEN model_target_id IS NULL THEN 0 ELSE 1 END)) = 1",
            name="ck_availability_rules_exactly_one_owner",
        ),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    kind: Mapped[str] = mapped_column(String(16))
    upstream_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("upstreams.id", ondelete="CASCADE"), nullable=True
    )
    upstream_model_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("upstream_models.id", ondelete="CASCADE"), nullable=True
    )
    public_model_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("public_models.id", ondelete="CASCADE"), nullable=True
    )
    model_target_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("model_targets.id", ondelete="CASCADE"), nullable=True
    )
    recurrence: Mapped[str | None] = mapped_column(String(16), nullable=True)
    expires_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    schedule_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    skip_until_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    skip_set_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    note: Mapped[str] = mapped_column(Text, default="")
    version: Mapped[int] = mapped_column(Integer, default=1)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    upstream: Mapped[UpstreamORM | None] = relationship(
        back_populates="availability_rules", foreign_keys=[upstream_id]
    )
    upstream_model: Mapped[UpstreamModelORM | None] = relationship(
        back_populates="availability_rules", foreign_keys=[upstream_model_id]
    )
    public_model: Mapped[PublicModelORM | None] = relationship(
        back_populates="availability_rules", foreign_keys=[public_model_id]
    )
    model_target: Mapped[ModelTargetORM | None] = relationship(
        back_populates="availability_rules", foreign_keys=[model_target_id]
    )

    #: Legacy scope vocabulary mapped onto the four typed owner columns; the
    #: service layer keeps speaking (scope, scope_id) while the table stores one
    #: real foreign key, so ownership deletes cascade in the database.
    _SCOPE_COLUMNS = {
        "upstream": "upstream_id",
        "upstream_model": "upstream_model_id",
        "public_model": "public_model_id",
        "model_target": "model_target_id",
    }

    @property
    def scope(self) -> str:
        for scope, column in self._SCOPE_COLUMNS.items():
            if getattr(self, column):
                return scope
        pending = getattr(self, "_pending_scope", "")
        return pending if isinstance(pending, str) else ""

    @scope.setter
    def scope(self, value: str) -> None:
        for column in self._SCOPE_COLUMNS.values():
            setattr(self, column, None)
        self._pending_scope = value

    @property
    def scope_id(self) -> str:
        for column in self._SCOPE_COLUMNS.values():
            value = getattr(self, column)
            if value:
                return str(value)
        return ""

    @scope_id.setter
    def scope_id(self, value: str) -> None:
        scope = getattr(self, "_pending_scope", "") or self.scope
        column = self._SCOPE_COLUMNS.get(scope)
        if column is None:
            return
        for other in self._SCOPE_COLUMNS.values():
            setattr(self, other, None)
        setattr(self, column, value)


class UserORM(Base):
    """成员：消费账户与后台登录同一行；余额是整数微单位。"""

    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(255))
    username: Mapped[str | None] = mapped_column(
        String(255), nullable=True, unique=True, index=True
    )
    password_hash: Mapped[str] = mapped_column(String(256), default="")
    balance_micro: Mapped[int] = mapped_column(BigInteger, default=0)
    #: 角色标识；NULL = 没有后台角色。余额扣减不动 version（ADR 并发规则）。
    role: Mapped[str | None] = mapped_column(
        String(32), ForeignKey("admin_roles.key", ondelete="RESTRICT"), nullable=True
    )
    parent_user_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="RESTRICT"), nullable=True
    )
    status: Mapped[str] = mapped_column(String(16), default="active")
    preferences_json: Mapped[str] = mapped_column(Text, default="{}")
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    role_ref: Mapped[AdminRoleORM | None] = relationship(
        back_populates="users", foreign_keys=[role]
    )
    parent: Mapped[UserORM | None] = relationship(
        back_populates="children", remote_side=[id], foreign_keys=[parent_user_id]
    )
    children: Mapped[list[UserORM]] = relationship(
        back_populates="parent", foreign_keys=[parent_user_id], passive_deletes=True
    )
    api_keys: Mapped[list[ApiKeyORM]] = relationship(
        back_populates="user", cascade="all, delete-orphan", passive_deletes=True
    )
    admin_sessions: Mapped[list[AdminSessionORM]] = relationship(
        back_populates="admin", cascade="all, delete-orphan", passive_deletes=True
    )
    ledger_entries: Mapped[list[LedgerEntryORM]] = relationship(
        back_populates="user", passive_deletes=True
    )
    charge_events: Mapped[list[GatewayUsageEventORM]] = relationship(
        back_populates="charge_user",
        foreign_keys="GatewayUsageEventORM.charge_user_id",
        passive_deletes=True,
    )


class ApiKeyORM(Base):
    """连接密钥：AES-GCM 密文 + sha256 哈希；列表只显示掩码。

    ``status='deleted'`` is a tombstone kept for late usage attribution; the
    name unique index only applies to non-deleted rows (migration 0015).
    """

    __tablename__ = "api_keys"
    __table_args__ = (
        Index(
            "uq_api_keys_user_name",
            "user_id",
            "name",
            unique=True,
            sqlite_where=text("status != 'deleted'"),
            postgresql_where=text("status != 'deleted'"),
        ),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(64), ForeignKey("users.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(255), default="")
    prefix: Mapped[str] = mapped_column(String(32))
    key_hash: Mapped[str] = mapped_column(String(128), unique=True)
    key_enc: Mapped[str] = mapped_column(Text, default="")
    key_suffix: Mapped[str] = mapped_column(String(8), default="")
    status: Mapped[str] = mapped_column(String(16), default="active")
    last_used_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    user: Mapped[UserORM] = relationship(back_populates="api_keys")
    usage_events: Mapped[list[GatewayUsageEventORM]] = relationship(
        back_populates="api_key_ref", passive_deletes=True
    )


class AdminRoleORM(Base):
    """角色定义；内置角色启动时补齐，不能删。"""

    __tablename__ = "admin_roles"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    key: Mapped[str] = mapped_column(String(32), unique=True)
    name: Mapped[str] = mapped_column(String(64), unique=True)
    description: Mapped[str] = mapped_column(String(255), default="")
    builtin: Mapped[bool] = mapped_column(Boolean, default=False)
    all_permissions: Mapped[bool] = mapped_column(Boolean, default=False)
    permissions_json: Mapped[str] = mapped_column(Text, default="[]")
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    users: Mapped[list[UserORM]] = relationship(
        back_populates="role_ref", foreign_keys="UserORM.role", passive_deletes=True
    )


class SettingsORM(Base):
    """应用设置：全库只有一行（id=1）；现行三段各记各的版本号。

    Ticket 02：mcp_json / mcp_version 仅作为旧库升级后的不可展示墓碑列保留，
    migration 0019 会把旧裸定义清成不含任何命令/环境/地址的 retired 占位；
    运行时不再读写这两列，也不再通过 API 暴露 mcp 版本。
    """

    __tablename__ = "settings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    report_currency: Mapped[str] = mapped_column(String(8), default="USD")
    timezone: Mapped[str] = mapped_column(String(64), default="Asia/Shanghai")
    # W10 review: periodic jobs (usage pull, cooldown rerender, usage cleanup)
    # share this interval; operators tune it from 运营设置 when the device is slow.
    job_interval_seconds: Mapped[int] = mapped_column(Integer, default=10)
    log_retention_days: Mapped[int] = mapped_column(Integer, default=30)
    audit_retention_days: Mapped[int] = mapped_column(Integer, default=180)
    payload_logging: Mapped[str] = mapped_column(String(16), default="metadata")
    gateway_base_url: Mapped[str] = mapped_column(String(512), default="")
    # W10 ticket 02: internal /v1 dial base for platform model tests, model
    # trials and upstream model tests; empty keeps the fallback chain.
    gateway_internal_url: Mapped[str] = mapped_column(String(512), default="")
    # W10 ticket 01: management API *dial* base URL; the bind address stays a
    # deployment setting (SLIPSTREAM_AG_ADMIN_ADDR) and is never shown here.
    gateway_admin_url: Mapped[str] = mapped_column(String(512), default="")
    revision_keep_full: Mapped[int] = mapped_column(Integer, default=200)
    fx_mode: Mapped[str] = mapped_column(String(16), default="manual")
    fx_api_url: Mapped[str] = mapped_column(String(512), default="")
    fx_extract_mode: Mapped[str] = mapped_column(String(16), default="field")
    fx_rules_json: Mapped[str] = mapped_column(Text, default="{}")
    #: 每种货币一条：汇率、时间与来源；1 单位该货币折合多少美元（微单位）。
    fx_rates_json: Mapped[str] = mapped_column(Text, default="{}")
    policy_json: Mapped[str] = mapped_column(Text, default="{}")
    guardrail_json: Mapped[str] = mapped_column(Text, default="{}")
    #: Legacy tombstone only (ticket 02): never read for rendering/API, never written.
    mcp_json: Mapped[str] = mapped_column(Text, default="{}")
    ops_version: Mapped[int] = mapped_column(Integer, default=1)
    policy_version: Mapped[int] = mapped_column(Integer, default=1)
    guardrail_version: Mapped[int] = mapped_column(Integer, default=1)
    #: Legacy counter only (ticket 02): never exposed or advanced.
    mcp_version: Mapped[int] = mapped_column(Integer, default=1)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)


# ---------------------------------------------------------------- 运行


class GatewayUsageEventORM(Base):
    """用量事件（只追加）：同时是成本流水与收费明细。"""

    __tablename__ = "gateway_usage_events"

    event_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    started_at_ms: Mapped[int] = mapped_column(BigInteger, default=0, index=True)
    completed_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    time_to_first_token_ms: Mapped[int] = mapped_column(Integer, default=0)
    http_status: Mapped[int] = mapped_column(Integer, default=0)
    requested_model: Mapped[str] = mapped_column(String(255), default="")
    # W6 ticket 70 / ADR-033: 逻辑引用（不是外键）。删公开模型只删配置行，
    # 历史事件由后台任务分批清理；级联 10 万行要 10 秒，不能挡在请求里。
    public_model_id: Mapped[str | None] = mapped_column(
        String(64),
        nullable=True,
        index=True,
    )
    public_model: Mapped[str] = mapped_column(String(255), default="")
    # W6 ticket 70 / ADR-033: 同上，逻辑引用；清理走后台任务。
    upstream_model_id: Mapped[str | None] = mapped_column(
        String(64),
        nullable=True,
        index=True,
    )
    request_upstream_model: Mapped[str] = mapped_column(String(255), default="")
    upstream_model: Mapped[str] = mapped_column(String(255), default="")
    upstream_name: Mapped[str] = mapped_column(String(255), default="")
    api_key_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("api_keys.id", ondelete="SET NULL"), nullable=True, index=True
    )
    api_key_name: Mapped[str] = mapped_column(String(255), default="")
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    total_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cache_read_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cache_write_tokens: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[str] = mapped_column(Text, default="")
    # W13 ticket 101 / ADR-053: 这一次请求为什么失败，按根因只有一个答案：
    # timeout / client_abort / upstream_error，空串是「不归类」。入库时按
    # l05_service.log_result 的规则算好；查询侧只按存好的值筛（尝试记录有保留期，
    # 且筛选要排在分页前面，不能现算）。历史行由迁移 0012 加列后跑一次回填。
    result_kind: Mapped[str] = mapped_column(String(16), default="")
    # W10 review-12: an AG client-auth failure is a gateway fact, not usage.
    # It stays in this append-only table (idempotent by event_id) but the usage
    # log list excludes it; the dedicated auth-failure view reads it directly.
    is_auth_failure: Mapped[bool] = mapped_column(Boolean, default=False)
    source_addr: Mapped[str] = mapped_column(String(64), default="")
    http_path: Mapped[str] = mapped_column(String(255), default="")
    http_method: Mapped[str] = mapped_column(String(16), default="")
    user_agent_name: Mapped[str] = mapped_column(String(255), default="")
    has_payload: Mapped[bool] = mapped_column(Boolean, default=False)
    is_stream: Mapped[bool | None] = mapped_column(Boolean, nullable=True, default=None)
    correlation_key: Mapped[str] = mapped_column(String(64), default="", index=True)
    ingested_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    billed_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    cost_status: Mapped[str] = mapped_column(String(16), default="")
    cost_amount_micro: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    cost_currency: Mapped[str] = mapped_column(String(8), default="")
    charge_status: Mapped[str] = mapped_column(String(16), default="")
    charge_amount_micro: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    charge_currency: Mapped[str] = mapped_column(String(8), default="")
    charge_user_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="RESTRICT"), nullable=True
    )

    __table_args__ = (
        # Auth failures are a separate, newest-first audit stream; the flag is
        # highly selective, so the composite index keeps that list cheap.
        Index("ix_gateway_usage_events_auth_started", "is_auth_failure", "started_at_ms"),
        # W13 ticket 101: the log list's result: filter is equality on the class
        # followed by the started_at ordering, so the class leads the index.
        # Created by migration 0012, declared here so autogenerate does not drop it.
        Index("ix_gateway_usage_events_result_started", "result_kind", "started_at_ms"),
        # W10 ticket 47 丙-2: 我的花费 filters a window and, for any scoped
        # viewer, equality on the charged user; the composite index turns each
        # visible user into one range seek instead of a window scan. Created by
        # migration 0002, declared here so autogenerate does not drop it.
        Index("ix_gateway_usage_events_charge_user_started", "charge_user_id", "started_at_ms"),
        # W10 ticket 71: the dashboard window scans read only these two column
        # sets, so a covering index serves them without touching the table row
        # (ADR-022 window reports). Created by migration 0004, declared here so
        # autogenerate does not drop them and test databases match production.
        Index(
            "ix_gateway_usage_events_report_window",
            "started_at_ms",
            "input_tokens",
            "output_tokens",
            "cache_read_tokens",
            "cache_write_tokens",
            "http_status",
            "duration_ms",
            "time_to_first_token_ms",
        ),
        Index(
            "ix_gateway_usage_events_window_money",
            "started_at_ms",
            "charge_currency",
            "charge_amount_micro",
            "charge_status",
            "cost_currency",
            "cost_amount_micro",
            "cost_status",
        ),
    )

    api_key_ref: Mapped[ApiKeyORM | None] = relationship(
        back_populates="usage_events", foreign_keys=[api_key_id]
    )
    charge_user: Mapped[UserORM | None] = relationship(
        back_populates="charge_events", foreign_keys=[charge_user_id]
    )
    payload: Mapped[UsageEventPayloadORM | None] = relationship(
        back_populates="event",
        cascade="all, delete-orphan",
        passive_deletes=True,
        uselist=False,
    )


class UsageEventPayloadORM(Base):
    """用量事件的原始附件（只追加，按日志保留期清理）。

    PostgreSQL 上是 JSONB，SQLite 上 JSON 以文本存储；payload 是解析后的
    JSON 对象（无附件时整行不存在）。
    """

    __tablename__ = "usage_event_payloads"

    event_id: Mapped[str] = mapped_column(
        String(128),
        ForeignKey("gateway_usage_events.event_id", ondelete="CASCADE"),
        primary_key=True,
    )
    payload: Mapped[Any] = mapped_column(JSON().with_variant(JSONB, "postgresql"))
    bytes: Mapped[int] = mapped_column(Integer, default=0)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    event: Mapped[GatewayUsageEventORM] = relationship(back_populates="payload")


class RequestAttemptORM(Base):
    """尝试链：一条请求的每次上游尝试；与用量事件不建外键（先到）。"""

    __tablename__ = "request_attempts"
    __table_args__ = (
        Index("ix_request_attempts_correlation_start", "correlation_key", "started_at_ms"),
        Index("ix_request_attempts_recorded_at", "recorded_at_ms"),
    )

    correlation_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    attempt_no: Mapped[int] = mapped_column(Integer, primary_key=True)
    upstream_ref: Mapped[str] = mapped_column(String(255), default="")
    model: Mapped[str] = mapped_column(String(255), default="")
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_type: Mapped[str] = mapped_column(String(64), default="")
    error_message: Mapped[str] = mapped_column(Text, default="")
    started_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    outcome: Mapped[str] = mapped_column(String(16), default="")
    adapter_id: Mapped[str] = mapped_column(String(32), default="")
    recorded_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)


class LedgerEntryORM(Base):
    """余额流水（只追加）：数据库触发器禁止 UPDATE/DELETE。"""

    __tablename__ = "ledger_entries"
    __table_args__ = (
        UniqueConstraint("ref_type", "ref_id", name="uq_ledger_entries_ref"),
        Index("ix_ledger_entries_user_created", "user_id", "created_at_ms"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(64), ForeignKey("users.id", ondelete="RESTRICT"))
    kind: Mapped[str] = mapped_column(String(16))
    delta_micro: Mapped[int] = mapped_column(BigInteger)
    balance_after_micro: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(String(8), default="USD")
    ref_type: Mapped[str] = mapped_column(String(32), default="")
    ref_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    note: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[str] = mapped_column(String(128), default="")
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    user: Mapped[UserORM] = relationship(back_populates="ledger_entries")


class AdminSessionORM(Base):
    """后台登录会话（服务端可吊销）；只存令牌哈希。"""

    __tablename__ = "admin_sessions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    admin_id: Mapped[str] = mapped_column(String(64), ForeignKey("users.id", ondelete="CASCADE"))
    token_hash: Mapped[str] = mapped_column(String(128), unique=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    expires_at_ms: Mapped[int] = mapped_column(BigInteger, default=0, index=True)
    revoked_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    last_seen_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    user_agent: Mapped[str] = mapped_column(String(255), default="")
    client_ip: Mapped[str] = mapped_column(String(64), default="")

    admin: Mapped[UserORM] = relationship(back_populates="admin_sessions")


class JobORM(Base):
    """后台任务状态：每个任务一行，运行记录放 recent_runs_json（最多 50 条）。"""

    __tablename__ = "jobs"

    job: Mapped[str] = mapped_column(String(64), primary_key=True)
    cursor: Mapped[str] = mapped_column(Text, default="")
    last_run_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    last_status: Mapped[str] = mapped_column(String(16), default="")
    consecutive_failures: Mapped[int] = mapped_column(Integer, default=0)
    next_run_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    state_json: Mapped[str] = mapped_column(Text, default="{}")
    recent_runs_json: Mapped[str] = mapped_column(Text, default="[]")
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)


class IdempotencyKeyORM(Base):
    """重要写的一次性存根（票 172 / ADR-033 修订注记）：幂等键到第一次结果。

    会动账或换密钥的非幂等写（充值、调账、重置密钥，以及带初始余额建号、
    批量充值）要求请求头带幂等键；历史 balance.refund 记录只读保留、不迁移。同一个
    操作者用同一个键重复提交时，服务端返回第一次的响应，不再写账本也不
    再次下发；键配不同请求体判 409。行只在写入提交时留下，所以「写入失败
    后重试」仍然是一次干净的重做。

    保留期 24 小时（写入时顺手删掉过期行），比任何一次人工核对的窗口都
    长，又不至于让表无限增长。
    """

    __tablename__ = "idempotency_keys"
    __table_args__ = (
        UniqueConstraint("actor_id", "key", name="uq_idempotency_keys_actor_key"),
        Index("ix_idempotency_keys_expires", "expires_at_ms"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    #: 发起写的人（users.id，ADR-019 统一用户表）；键按操作者隔离。
    actor_id: Mapped[str] = mapped_column(String(64), ForeignKey("users.id", ondelete="CASCADE"))
    key: Mapped[str] = mapped_column(String(128))
    operation: Mapped[str] = mapped_column(String(64))
    #: 请求体与目标的 sha256：同一个键配不同请求体判 409。
    fingerprint: Mapped[str] = mapped_column(String(64))
    response_json: Mapped[str] = mapped_column(Text, default="")
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    expires_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)


class OidcConfigORM(Base):
    """单点登录（OIDC）运营配置：全库一行，客户端密钥只存密文。"""

    __tablename__ = "oidc_config"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    issuer: Mapped[str] = mapped_column(String(512), default="")
    client_id: Mapped[str] = mapped_column(String(255), default="")
    #: AES-GCM 密文（主密钥派生域隔离）；接口永不回显明文。
    client_secret_enc: Mapped[str] = mapped_column(Text, default="")
    scopes: Mapped[str] = mapped_column(String(255), default="openid profile email")
    #: 最近一次成功测试/保存的发现文档精简结果（端点等，不含密钥）。
    metadata_json: Mapped[str] = mapped_column(Text, default="{}")
    tested_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    test_ok: Mapped[bool] = mapped_column(Boolean, default=False)
    #: 上一次成功测试对应的配置指纹；启用时必须与当前生效配置一致。
    test_fingerprint: Mapped[str] = mapped_column(String(64), default="")
    test_error: Mapped[str] = mapped_column(Text, default="")
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)


class OidcIdentityORM(Base):
    """外部身份绑定：(issuer, subject) 唯一指向既有 users 行；不按用户名/邮箱认领。"""

    __tablename__ = "oidc_identities"
    __table_args__ = (
        UniqueConstraint("issuer", "subject", name="uq_oidc_identities_issuer_subject"),
        Index("ix_oidc_identities_user", "user_id"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    issuer: Mapped[str] = mapped_column(String(512))
    subject: Mapped[str] = mapped_column(String(255))
    user_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    last_login_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)


class OidcFlowStateORM(Base):
    """一次授权码流程的短时服务端状态：state 只存哈希、一次性消费、10 分钟过期。"""

    __tablename__ = "oidc_flow_states"
    __table_args__ = (Index("ix_oidc_flow_states_expires", "expires_at_ms"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    state_hash: Mapped[str] = mapped_column(String(64), unique=True)
    #: login = 未登录者用已绑定的身份提供方账号登录；bind = 已登录用户绑定自己的身份提供方账号。
    mode: Mapped[str] = mapped_column(String(16), default="login")
    #: bind 模式下发起绑定的驭流用户；login 模式为 NULL。
    user_id: Mapped[str | None] = mapped_column(
        String(64), ForeignKey("users.id", ondelete="CASCADE"), nullable=True
    )
    nonce: Mapped[str] = mapped_column(String(255), default="")
    code_verifier: Mapped[str] = mapped_column(String(255), default="")
    redirect_uri: Mapped[str] = mapped_column(String(512), default="")
    issuer: Mapped[str] = mapped_column(String(512), default="")
    metadata_json: Mapped[str] = mapped_column(Text, default="{}")
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    expires_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    consumed_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)


# ------------------------------------------------- 受管 MCP 目录（ticket 03）


class McpServiceORM(Base):
    """受管 MCP 服务主记录：只存来源引用与非敏感参数，新登记默认停用。

    这张表属于独立的 MCP 管理面，不进入 settings.mcp_json、基座网关 IR、
    配置版本或回滚/差异输出；秘密值由后续票的独立加密绑定表承担。
    """

    __tablename__ = "mcp_services"
    __table_args__ = (
        UniqueConstraint("name", name="uq_mcp_services_name"),
        *(CheckConstraint(condition, name=name) for name, condition in MCP_SERVICE_CHECKS),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(255))
    description: Mapped[str] = mapped_column(Text, default="")
    #: 只保存受批来源的稳定标识与版本；kind/publisher/digest 每次从运行时目录观察。
    source_id: Mapped[str] = mapped_column(String(128))
    source_version: Mapped[str] = mapped_column(String(128))
    #: 通过来源模板校验后的非敏感参数 JSON（对象）。
    params_json: Mapped[str] = mapped_column(Text, default="{}")
    #: ticket 07 受众模式：all_active_users（默认开放）或 restricted（受限允许清单）。
    #: 未知持久值在实时授权/目录中失败关闭；受众变更不改这里之外的运行时配置。
    audience_mode: Mapped[str] = mapped_column(String(24), default="all_active_users")
    #: ticket 05/07 运行时配置修订：仅真正交付给受控运行时的配置推进（启用成功时
    #: 等于该次提交的版本）。受众编辑只推进 version 与快照，不推进本列，因此
    #: 已启用就绪实例不会因受众修订被误判为旧配置；0 表示未物化的旧夹具跟随 version。
    runtime_config_revision: Mapped[int] = mapped_column(Integer, default=0)
    #: 期望启停状态；ticket 03 只允许新登记草稿为 disabled。
    desired_state: Mapped[str] = mapped_column(String(16), default="disabled")
    #: ticket 05 生命周期簿记：none / pending_recycle / pending_delete；不是授权事实源。
    cleanup_state: Mapped[str] = mapped_column(String(24), default="none")
    #: 最近一次由运行时确认的实例引用（非敏感、非外键）；清理确认后清空。
    runtime_instance_ref: Mapped[str] = mapped_column(String(128), default="")
    #: 受控运行时实例代际所有权令牌；清理/删除据此原子 fence 旧代际，确认回收后清空。
    runtime_generation: Mapped[str] = mapped_column(String(64), default="")
    #: 绑定写入栅栏：每次秘密绑定 mutation 递增；启用最终 CAS 必须核对未变化。
    binding_revision: Mapped[int] = mapped_column(Integer, default=0)
    #: 生命周期操作所有权令牌（空表示无进行中的独占操作）；不是秘密或授权事实。
    lifecycle_token: Mapped[str] = mapped_column(String(64), default="")
    #: 当前生命周期令牌取得时间（毫秒），用于崩溃后接管过期意图。
    lifecycle_started_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_by: Mapped[str] = mapped_column(String(128), default="")
    updated_by: Mapped[str] = mapped_column(String(128), default="")
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    versions: Mapped[list[McpServiceVersionORM]] = relationship(
        back_populates="service", cascade="all, delete-orphan", passive_deletes=True
    )


class McpServiceVersionORM(Base):
    """受管 MCP 服务草稿的只追加版本快照；人工保存才推进版本。"""

    __tablename__ = "mcp_service_versions"
    __table_args__ = (
        UniqueConstraint("service_id", "version", name="uq_mcp_service_versions_service_version"),
        *(CheckConstraint(condition, name=name) for name, condition in MCP_SERVICE_VERSION_CHECKS),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    service_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("mcp_services.id", ondelete="CASCADE"), index=True
    )
    version: Mapped[int] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(String(255))
    description: Mapped[str] = mapped_column(Text, default="")
    source_id: Mapped[str] = mapped_column(String(128))
    source_version: Mapped[str] = mapped_column(String(128))
    params_json: Mapped[str] = mapped_column(Text, default="{}")
    desired_state: Mapped[str] = mapped_column(String(16), default="disabled")
    #: ticket 07：该快照对应的受众模式（允许清单当前状态存于独立关联表）。
    audience_mode: Mapped[str] = mapped_column(String(24), default="all_active_users")
    changed_by: Mapped[str] = mapped_column(String(128), default="")
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    service: Mapped[McpServiceORM] = relationship(back_populates="versions")


class McpSecretBindingORM(Base):
    """Write-only encrypted credential per service draft snapshot and secret slot.

    The ciphertext is AES-256-GCM under a domain-separated key and an AAD bound to
    immutable row context. A revoked binding keeps only its revision floor with
    empty ciphertext/version_id so a later set never reuses an old binding version.
    """

    __tablename__ = "mcp_secret_bindings"
    __table_args__ = (
        UniqueConstraint(
            "service_id",
            "service_version",
            "slot_key",
            name="uq_mcp_secret_bindings_service_version_slot",
        ),
        ForeignKeyConstraint(
            ["service_id", "service_version"],
            ["mcp_service_versions.service_id", "mcp_service_versions.version"],
            ondelete="CASCADE",
            name="fk_mcp_secret_bindings_snapshot",
        ),
        Index("ix_mcp_secret_bindings_service_id", "service_id"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    service_id: Mapped[str] = mapped_column(String(64))
    #: Draft snapshot version this binding is attached to; same-source draft edits carry it.
    service_version: Mapped[int] = mapped_column(Integer)
    slot_key: Mapped[str] = mapped_column(String(128))
    #: Exact source coordinates the credential was declared for and sealed against.
    source_id: Mapped[str] = mapped_column(String(128))
    source_version: Mapped[str] = mapped_column(String(128))
    #: Authenticated ciphertext token only; empty string marks a revoked tombstone.
    ciphertext: Mapped[str] = mapped_column(Text, default="")
    crypto_version: Mapped[str] = mapped_column(String(32), default="v1")
    #: Monotonic per service/snapshot/slot optimistic binding revision.
    version: Mapped[int] = mapped_column(Integer, default=1)
    #: Full-strength keyed irreversible version tag; empty for revoked tombstones.
    version_id: Mapped[str] = mapped_column(String(128), default="")
    revoked_at_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    created_by: Mapped[str] = mapped_column(String(128), default="")
    updated_by: Mapped[str] = mapped_column(String(128), default="")
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)


# ------------------------------------------------- 受管 MCP 受限受众允许清单（ticket 07）


class McpAudienceRoleORM(Base):
    """按服务允许的角色键；与按用户清单取并集，没有 deny 项。

    外键指向 admin_roles.key 并随角色删除级联清理；实时授权还要求当前角色存在、
    当前账号活跃且当前权限联集含 mcp:use，因此悬空/失效条目不会授予任何权限。
    """

    __tablename__ = "mcp_audience_roles"
    __table_args__ = (
        ForeignKeyConstraint(
            ["service_id"],
            ["mcp_services.id"],
            ondelete="CASCADE",
            name="fk_mcp_audience_roles_service",
        ),
        ForeignKeyConstraint(
            ["role_key"],
            ["admin_roles.key"],
            ondelete="CASCADE",
            name="fk_mcp_audience_roles_role",
        ),
    )

    service_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    role_key: Mapped[str] = mapped_column(String(32), primary_key=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)


class McpAudienceUserORM(Base):
    """按服务允许的用户 ID；与按角色清单取并集，随用户删除级联清理。"""

    __tablename__ = "mcp_audience_users"
    __table_args__ = (
        ForeignKeyConstraint(
            ["service_id"],
            ["mcp_services.id"],
            ondelete="CASCADE",
            name="fk_mcp_audience_users_service",
        ),
        ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            ondelete="CASCADE",
            name="fk_mcp_audience_users_user",
        ),
    )

    service_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)


# ---------------------------------------------------------------- 记录


class ConfigRevisionORM(Base):
    """配置版本：artifact/hash/状态/血缘；只追加。"""

    __tablename__ = "config_revisions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    trigger: Mapped[str] = mapped_column(String(16), default="manual")
    artifact: Mapped[str] = mapped_column(Text)
    artifact_hash: Mapped[str] = mapped_column(String(64))
    adapter_id: Mapped[str] = mapped_column(String(64), default="")
    operator: Mapped[str] = mapped_column(String(128), default="")
    reason: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(32), default="active")
    previous_revision_id: Mapped[str | None] = mapped_column(
        String(64),
        ForeignKey("config_revisions.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    error_detail: Mapped[str] = mapped_column(Text, default="")
    validation_note: Mapped[str] = mapped_column(Text, default="")
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)

    previous: Mapped[ConfigRevisionORM | None] = relationship(
        back_populates="next_versions",
        remote_side=[id],
        foreign_keys=[previous_revision_id],
    )
    next_versions: Mapped[list[ConfigRevisionORM]] = relationship(
        back_populates="previous",
        foreign_keys=[previous_revision_id],
        passive_deletes=True,
    )

    @property
    def has_full_content(self) -> bool:
        """票57：超出保留上限后 artifact 被清空，只留摘要哈希。"""
        return bool(self.artifact)


class AuditLogORM(Base):
    """审计日志：只追加，按审计保留天数清理。"""

    __tablename__ = "audit_logs"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    actor: Mapped[str] = mapped_column(String(128), default="")
    action: Mapped[str] = mapped_column(String(64), default="")
    entity_type: Mapped[str] = mapped_column(String(64), default="")
    entity_id: Mapped[str] = mapped_column(String(128), default="")
    detail_json: Mapped[str] = mapped_column(Text, default="{}")
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0, index=True)


# Ticket 07: physical deletion of a role or user also removes its restricted
# audience allowlist rows even on a connection where SQLite foreign-key
# enforcement is not active (the schema still declares ON DELETE CASCADE for
# production PostgreSQL/SQLite). Soft-deleted users keep their allowlist entry
# but are denied in real time by the active-account requirement.
@event.listens_for(AdminRoleORM, "before_delete")
def _purge_mcp_audience_role(mapper, connection, target) -> None:  # noqa: ANN001
    del mapper
    connection.execute(
        sa_delete(McpAudienceRoleORM).where(McpAudienceRoleORM.role_key == target.key)
    )


@event.listens_for(UserORM, "before_delete")
def _purge_mcp_audience_user(mapper, connection, target) -> None:  # noqa: ANN001
    del mapper
    connection.execute(sa_delete(McpAudienceUserORM).where(McpAudienceUserORM.user_id == target.id))


class McpUpstreamORM(Base):
    """Admin-configured external MCP server (native HTTP or local stdio runner).

    Unlike mcp_services (deployment-approved managed instances), this is the
    familiar upstream registry. The public endpoint name is configured here;
    the internal id is never a client address. Credentials are a write-only
    AES-GCM blob bound to this row and never leave admin/runner boundaries.
    """

    __tablename__ = "mcp_upstreams"
    __table_args__ = (UniqueConstraint("service_name", name="uq_mcp_upstreams_service_name"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    service_name: Mapped[str] = mapped_column(String(64))
    display_name: Mapped[str] = mapped_column(String(128))
    description: Mapped[str] = mapped_column(Text, default="")
    transport: Mapped[str] = mapped_column(String(16))
    config_json: Mapped[str] = mapped_column(Text, default="{}")
    credentials_enc: Mapped[str] = mapped_column(Text, default="")
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    audience_mode: Mapped[str] = mapped_column(String(24), default="all_active_users")
    audience_roles_json: Mapped[str] = mapped_column(Text, default="[]")
    tools_json: Mapped[str] = mapped_column(Text, default="[]")
    last_tested_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    last_error: Mapped[str] = mapped_column(String(500), default="")
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_by: Mapped[str] = mapped_column(String(128), default="")
    updated_by: Mapped[str] = mapped_column(String(128), default="")
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)


class McpPublicORM(Base):
    """A client-facing MCP hosted by AG from admin-selected upstream tools."""

    __tablename__ = "mcp_publics"
    __table_args__ = (UniqueConstraint("name", name="uq_mcp_publics_name"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(64))
    display_name: Mapped[str] = mapped_column(String(128))
    description: Mapped[str] = mapped_column(Text, default="")
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_by: Mapped[str] = mapped_column(String(128), default="")
    updated_by: Mapped[str] = mapped_column(String(128), default="")
    created_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, default=0)


class McpPublicToolORM(Base):
    """One original upstream tool explicitly exposed by a public MCP."""

    __tablename__ = "mcp_public_tools"
    __table_args__ = (
        UniqueConstraint(
            "public_id", "upstream_id", "tool_name", name="uq_mcp_public_tools_member"
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    public_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("mcp_publics.id", ondelete="CASCADE"), index=True
    )
    upstream_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("mcp_upstreams.id", ondelete="CASCADE"), index=True
    )
    tool_name: Mapped[str] = mapped_column(String(256))
    position: Mapped[int] = mapped_column(Integer, default=0)
