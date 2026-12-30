"""Application settings (pydantic-settings).

Every knob is an SLIPSTREAM_* environment variable, including the bootstrap
admin pair (SLIPSTREAM_ADMIN_USERNAME / SLIPSTREAM_ADMIN_PASSWORD).
Configuration may also come from a .env file: the repository-root .env is
loaded first, then the current working directory .env (the closer file wins).
Real process environment variables always win over .env values.

ADR-029 namespace policy (W6 ticket 04): this model carries neutral run config
only. Data-plane-specific deployment knobs moved to the adapter namespace
(``l03_adapters.agentgateway.deployment``), which keeps the historical
environment names:

* ``SLIPSTREAM_DATA_PLANE_CONFIG_DIR`` - the one neutral deployment location
  (the only directory the control plane writes). ``SLIPSTREAM_AG_CONFIG_DIR``
  stays honoured as a deprecated alias so existing deployments keep working;
  the neutral name wins when both are set (migration, not rejection).
* ``SLIPSTREAM_AG_CONFIG_FILENAME`` / ``SLIPSTREAM_AG_LLM_PORT`` /
  ``SLIPSTREAM_AG_DB_PATH`` / ``SLIPSTREAM_AG_BINARY`` - unchanged names, now
  consumed by the adapter namespace instead of this model.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Any

from pydantic import AliasChoices, Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url

#: Fallback retention window when the operator setting is absent/invalid.
DEFAULT_LOG_RETENTION_DAYS = 30

#: Development-only credential defaults. The application factory prints a
#: prominent warning (and still starts) while either is in effect (W10 ticket 33).
DEV_SECRET_KEY = "dev-only-change-me"
DEV_ADMIN_PASSWORD = "admin"

#: Repository root, derived from this file (api/src/l01_core/settings.py).
_REPO_ROOT = Path(__file__).resolve().parents[3]


def dotenv_candidates() -> tuple[Path, ...]:
    """Return existing .env files in precedence order (lowest priority first).

    BaseSettings gives later files priority, so the CWD file is last. The real
    process environment is still consulted before any dotenv value, which is
    pydantic-settings default and is what the "system env > .env" rule requires.
    """
    candidates = [_REPO_ROOT / ".env", Path.cwd() / ".env"]
    seen: set[Path] = set()
    resolved: list[Path] = []
    for candidate in candidates:
        try:
            normalized = candidate.resolve()
        except OSError:
            continue
        if normalized in seen or not normalized.is_file():
            continue
        seen.add(normalized)
        resolved.append(normalized)
    return tuple(resolved)


class Settings(BaseSettings):
    """Control-plane settings; defaults match docs/archive/PLAN.md section 3.

    Section 3 runs the control plane on 3700.
    """

    model_config = SettingsConfigDict(
        env_prefix="SLIPSTREAM_", extra="ignore", populate_by_name=True
    )

    def __init__(self, **data: Any) -> None:
        # Load .env from the repo root and the process CWD. Passing an explicit
        # _env_file also makes direct Settings(...) calls in tests honour dotenv;
        # environment variables keep their higher priority.
        data.setdefault("_env_file", dotenv_candidates())
        super().__init__(**data)

    host: str = "127.0.0.1"
    port: int = 3700
    log_level: str = "INFO"

    # Local data root (gitignored): SQLite DB and agentgateway config live under .data_store.
    database_url: str = "sqlite:///./.data_store/slipstream.db"

    # Neutral data-plane deployment knobs (ADR-029): the adapter selection plus
    # the one directory the control plane may write. Data-plane-specific shapes
    # (config filename, client port, log DB path, binary) live in the adapter
    # namespace; see the module docstring for the env migration policy.
    data_plane_adapter: str = "agentgateway"
    # Managed MCP controlled-runtime selection (ticket 03). Default "unconfigured"
    # reports the MCP capability as not enabled and never falls back to a local
    # process runner. "fake" is an explicit test/local-simulation catalog only.
    mcp_runtime_adapter: str = "unconfigured"
    # Managed MCP live use-authorization (ticket 06): shared controlled-runtime
    # service credential for the internal authorization query endpoint. Empty or
    # shorter than 32 ASCII non-whitespace chars means the capability stays
    # disabled and every call is rejected. Never returned, logged or audited.
    mcp_runtime_service_token: str = Field(default="", repr=False)
    # Restricted Docker MCP broker endpoint + wire timeouts. Empty URL keeps the
    # broker adapter explicitly disabled; the shared service token above is reused.
    mcp_runtime_broker_url: str = ""
    # Must exceed the largest server-side tool/startup budget (300s/120s) so
    # the HTTP client never abandons work that is still executing in the broker.
    mcp_runtime_broker_timeout_seconds: float = 345.0
    mcp_runtime_broker_connect_timeout_seconds: float = 3.0
    # Isolated, unprivileged stdio runner for admin-configured local MCPs.
    # Empty URL keeps local command upstreams unavailable; never runs argv in
    # the app or in the Docker-socket broker. Token is write-only service auth.
    mcp_runner_url: str = ""
    mcp_runner_service_token: str = Field(default="", repr=False)
    mcp_runner_timeout_seconds: float = 55.0
    data_plane_config_dir: str = Field(
        default="./.data_store/ag-config",
        validation_alias=AliasChoices(
            "SLIPSTREAM_DATA_PLANE_CONFIG_DIR", "SLIPSTREAM_AG_CONFIG_DIR"
        ),
    )

    # Client-callable data-plane root (Docker: http://gateway:3600). Empty =
    # co-located 127.0.0.1:<adapter port>, the local single-process default.
    data_plane_base_url: str = ""

    # Single-port deployment: admin UI static assets; empty = auto-detect <repo>/web/dist.
    web_dist_dir: str = ""

    # 部署（deployment）段（W10 ticket 37）：用户平台与基座网关绑在同一台机器上的
    # 三个连接事实，全部沿用 SLIPSTREAM_AG_* 历史命名。原生默认一律只绑回环；
    # Docker 由 compose 提供 0.0.0.0 与 http://app:4318（见 docker-compose.yml）。
    # 监听地址的取值是「地址:端口」，写 off 表示关闭该监听。
    trace_host: str = Field(
        default="http://127.0.0.1:4318",
        validation_alias="SLIPSTREAM_AG_TRACE_HOST",
    )
    trace_bind: str = Field(
        default="127.0.0.1",
        validation_alias="SLIPSTREAM_AG_TRACE_BIND",
    )
    trace_token: str = Field(
        default="",
        validation_alias="SLIPSTREAM_AG_TRACE_TOKEN",
    )
    admin_addr: str = Field(
        default="127.0.0.1:15000",
        validation_alias="SLIPSTREAM_AG_ADMIN_ADDR",
    )
    # Management API *dial* address (W10 ticket 01). The bind address above is
    # a deployment fact and must never be used as a dial target when it is a
    # wildcard; Docker sets this to http://gateway:15000 on the app container.
    admin_url: str = Field(
        default="",
        validation_alias="SLIPSTREAM_AG_ADMIN_URL",
    )
    stats_addr: str = Field(
        default="127.0.0.1:15020",
        validation_alias="SLIPSTREAM_AG_STATS_ADDR",
    )
    readiness_addr: str = Field(
        default="127.0.0.1:15021",
        validation_alias="SLIPSTREAM_AG_READINESS_ADDR",
    )

    # W10 ticket 34: /docs, /redoc and /openapi.json are an operator opt-in. The
    # schema endpoint enumerates every internal route, so the production default
    # is off; set SLIPSTREAM_DOCS_ENABLED=1 to expose the interactive docs again.
    docs_enabled: bool = False

    # At-rest encryption master secret; MUST be overridden in real deployments.
    secret_key: str = DEV_SECRET_KEY

    # Console auth: DB-backed session + httpOnly cookie. Session lifetime is
    # absolute and fixed at 7 days (no sliding renewal, no renewal prompt);
    # secure must be on behind TLS.
    session_ttl_seconds: int = 604_800  # 7d
    cookie_secure: bool = False
    login_rate_limit_attempts: int = 5
    login_rate_limit_window_seconds: int = 60
    #: v4.2 D11/ADR-072 resource bounds for the in-process login limiter.
    #: Failed logins per source address (request.client.host) and per deployment
    #: within the same window; checked before any password hash work.
    login_rate_limit_ip_attempts: int = 20
    login_rate_limit_global_attempts: int = 100
    #: Hard cap on the number of in-process failure buckets (bounded memory).
    login_throttle_max_buckets: int = 2048

    # ADR-019 bootstrap: the initial full-permission admin is created from env
    # ONLY while no admin-role user with a password exists; afterwards the
    # account lives in the database and these values are never consulted again.
    # The defaults keep the local demo working (previously hardcoded in seed);
    # real deployments MUST override SLIPSTREAM_ADMIN_PASSWORD.
    admin_username: str = "admin"
    admin_password: str = DEV_ADMIN_PASSWORD

    # Client keys: sk- + N chars; canonical lengths use uppercase A-Z0-9._-.
    client_key_prefix: str = "sk-"
    client_key_length: int = 64

    # Billing (ADR-011): amounts are integer micro units; reports convert into
    # report_currency via the settings fx rates. The data-plane bucket is token
    # denominated, so rendering derives bucket tokens = balance_micro // micro_per_token.
    report_currency: str = "USD"
    bucket_micro_per_token: int = 1000

    # Background job cadence (seconds). The app starts one JobRunner in-process
    # with these intervals; SLIPSTREAM_JOBS_ENABLED=0 disables it entirely (tests
    # and any deployment that runs the jobs as a separate worker).
    jobs_enabled: bool = True
    job_interval_seconds: float = 10.0

    # W4-H models.dev snapshot source. The URL is a knob so a mirror can be
    # pointed at without a code change; the adopt pass degrades to the last
    # stored snapshot whenever the fetch fails.
    models_dev_url: str = "https://models.dev/api.json"
    # W2: files that belong to the control plane but not to a table (the
    # models.dev snapshot today). Empty = the directory of the SQLite database
    # (./.data_store by default); Docker mounts it at /data.
    state_dir: str = Field(default="", validation_alias="SLIPSTREAM_STATE_DIR")
    models_dev_timeout_seconds: float = 60.0

    @model_validator(mode="after")
    def _resolve_state_dir(self) -> Settings:
        """Resolve the state directory, defaulting next to the SQLite database."""
        if self.state_dir.strip():
            self.state_dir = str(Path(self.state_dir).expanduser().resolve())
            return self
        url = make_url(self.database_url) if self.database_url else None
        database = url.database if url is not None and url.get_backend_name() == "sqlite" else None
        if database and database not in (":memory:",) and not database.startswith("file:"):
            self.state_dir = str(Path(database).expanduser().resolve().parent)
        else:
            self.state_dir = str(Path("./.data_store").resolve())
        return self

    @model_validator(mode="after")
    def _resolve_config_dir(self) -> Settings:
        """把基座网关配置目录归一化为绝对路径。

        data_plane_config_dir 同时出现在两处：用户平台写 key 文件与配置 artifact
        的落盘路径，以及适配器渲染进配置里的资源路径。具体基座网关按「配置文件
        所在目录」解析相对路径时会出现双层目录，导致 --validate-only 直接拒绝、
        apply 返回 502。统一按进程 CWD 解析成绝对路径即可避免。
        """
        self.data_plane_config_dir = str(Path(self.data_plane_config_dir).expanduser().resolve())
        return self


@lru_cache
def get_settings() -> Settings:
    """Process-wide settings singleton (env-backed)."""
    return Settings()


def reset_settings_cache() -> None:
    """Drop the cached settings singleton (tests and hot reloads)."""
    get_settings.cache_clear()
