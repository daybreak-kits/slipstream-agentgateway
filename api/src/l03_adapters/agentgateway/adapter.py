"""AgentgatewayAdapter: the DataPlaneAdapter implementation over render/apply/usage."""

from __future__ import annotations

import copy
import logging
import time
from collections.abc import Sequence
from typing import Any

import httpx

from l01_core.errors import AppError, ErrorCode
from l01_core.settings import get_settings
from l01_core.urls import normalize_base_url
from l02_domain.ir import ApiKeyPolicySpec, ClientKeySpec, GatewayIR, TransformsSpec
from l02_domain.validation import ValidationResult, validate_gateway_ir
from l03_adapters.agentgateway import credentials
from l03_adapters.agentgateway.apply import ConfigApplier, normalized_text
from l03_adapters.agentgateway.binary_validate import build_validator
from l03_adapters.agentgateway.ca_bundle import ensure_ca_bundle
from l03_adapters.agentgateway.render import rebase_client_auth, render_artifact, render_config
from l03_adapters.agentgateway.transforms import (
    GLOBAL_ENTRY_PATH,
    GLOBAL_MIX_MESSAGE,
    compile_transforms,
    compile_warnings,
)
from l03_adapters.agentgateway.usage import (
    cleanup_expired_logs,
    fetch_events,
    fetch_request_payload,
    open_readonly,
)
from l03_adapters.sample_replay import replay_transform_sample
from l03_adapters.spi import (
    AdapterInfo,
    AddressProbeResult,
    ApplyResult,
    Artifact,
    AttemptSink,
    Capability,
    ClientContract,
    ClientEndpoint,
    CredentialFile,
    DataPlaneStatus,
    HealthSnapshot,
    LogPayload,
    MaterializationResult,
    RuntimeInfo,
    TelemetryHandle,
    TransformPreview,
    TransformSampleResult,
    UsageCursor,
    UsagePage,
    make_artifact,
)
from l03_adapters.yaml_dumps import strip_top_level_section

DEFAULT_MAX_BUFFER_BYTES = 2097152

#: W10 票 55: one read-only confirmation call must never stall the control plane.
RUNTIME_PROBE_TIMEOUT_S = 3.0

#: W10 票 01: the adapter owns the management endpoints it appends to a dial base.
ADMIN_RUNTIME_PATH = "/api/runtime"
ADMIN_EFFECTIVE_CONFIG_PATH = "/api/config/effective"

logger = logging.getLogger(__name__)


def _transport_reason(exc: Exception) -> str:
    text = str(exc).strip()
    return text or type(exc).__name__


def validate_agentgateway_ir(ir: GatewayIR) -> ValidationResult:
    """Generic IR rules + explicit AG capability matrix (pinned release 1.8).

    Each entry names the release that introduced the capability; the pinned
    binary accepts several fields only at other layers (retry on routes, not
    llm.policies) and has no modelAliases/maxBufferSize surface. Those are
    reported here and raised again by the renderer - never silently dropped.
    """
    base = validate_gateway_ir(ir)
    errors = list(base.errors)
    warnings = list(base.warnings)
    if ir.policies.retry is not None and ir.policies.retry.attempts < 2:
        warnings.append(
            "policies.retry.attempts=1 只会在同一后端重试一次；E16/E17 证实跨层 failover "
            "发生在驱逐标记后的下一次尝试，建议 attempts >= 2"
        )
    if ir.policies.remote_rate_limit is not None:
        errors.append(
            "AG 1.7 没有 remoteRateLimit 的安全配置面（能力矩阵 policies.remoteRateLimit=false）"
        )
    if ir.model_aliases:
        errors.append("AG 1.7 没有 modelAliases 配置面；请删除模型别名或改用 virtualModels")
    for model in ir.models:
        if model.aliases:
            errors.append(f"上游模型 {model.id} 的 aliases 无法在 AG 1.7 渲染")
        if model.display_name:
            errors.append(f"上游模型 {model.id} 的 displayName 无法在 AG 1.7 渲染（无该字段）")
    for upstream in ir.upstreams:
        if upstream.max_buffer_bytes != DEFAULT_MAX_BUFFER_BYTES:
            warnings.append(
                f"上游 {upstream.id} 的 maxBufferSize={upstream.max_buffer_bytes} 在 AG 1.7 "
                "没有对应字段，已忽略（能力矩阵 provider.maxBufferSize=false）"
            )
        if upstream.transforms is None:
            continue
        compiled = compile_transforms(upstream.transforms)
        if compiled.get("conditional"):
            errors.append(
                f"上游 {upstream.id} 的 conditional 规则无法放在模型级 transformations；"
                f"请改配 {GLOBAL_ENTRY_PATH}（llm.policies.transformations）"
            )
        if "body" in (compiled.get("response") or {}):
            errors.append(
                f"上游 {upstream.id} 的 response_body 规则或响应体直通无法放在 "
                f"llm.models[].responseHeaders；请改配 {GLOBAL_ENTRY_PATH}"
                "（llm.policies.transformations）"
            )
    if ir.policies.global_transformations is not None:
        compiled = compile_transforms(ir.policies.global_transformations)
        if compiled.get("conditional") and (compiled.get("request") or compiled.get("response")):
            errors.append(GLOBAL_MIX_MESSAGE)
    for guard in _all_guardrails(ir):
        for phase in ("request", "response"):
            for index, item in enumerate(getattr(guard, phase, ())):
                if item.kind != "webhook":
                    continue
                label = f"guardrails.{phase}[{index}]"
                if "://" in item.webhook_target:
                    path = item.webhook_target.split("://", 1)[1].split("/", 1)
                    if len(path) == 2 and path[1]:
                        errors.append(f"{label}.webhook_target 不能带路径：AG 1.7 只接受 host")
    return ValidationResult(ok=not errors, errors=tuple(errors), warnings=tuple(warnings))


def _all_guardrails(ir: GatewayIR):
    if ir.policies.guardrails is not None:
        yield ir.policies.guardrails
    for model in ir.models:
        if model.guardrails is not None:
            yield model.guardrails


#: "build" is deliberately absent: it is the nested object itself in the real
#: body, and keeping it would shadow build.version with a dict.
_RUNTIME_VERSION_KEYS = ("version", "gatewayVersion", "buildVersion", "agVersion")
_RUNTIME_SYNC_KEYS = ("synchronized", "synced", "configSynced", "configSynchronized")
_RUNTIME_ERROR_KEYS = ("lastError", "last_error", "lastApplyError", "error")
#: The pinned 1.7 binary nests the fields under "build" and "configReload"
#: (verified against the real /api/runtime body by the ticket 56 gate).
_RUNTIME_NESTED_KEYS = ("runtime", "config", "status", "data", "build", "configReload")


def _runtime_value(sources: list[dict[str, Any]], keys: tuple[str, ...]) -> Any:
    for source in sources:
        for key in keys:
            if key in source:
                return source[key]
    return None


def _runtime_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on", "ok", "synced"}
    return False


def _runtime_fields(payload: Any) -> dict[str, Any]:
    """容错读取基座网关 /api/runtime 的响应体（W10 票 55）。

    AG 1.7 没有随仓库冻结这份响应体的样例（真实二进制核对留给后续票），
    所以这里接受常见字段名与一层嵌套对象；缺什么就留空，绝不因为格式差异
    把一次成功的探测变成异常。
    """
    if not isinstance(payload, dict):
        return {}
    sources = [payload]
    for key in _RUNTIME_NESTED_KEYS:
        nested = payload.get(key)
        if isinstance(nested, dict):
            sources.append(nested)
    fields: dict[str, Any] = {}
    version = _runtime_value(sources, _RUNTIME_VERSION_KEYS)
    if isinstance(version, (str, int, float)) and str(version).strip():
        fields["version"] = str(version).strip()
    synchronized = _runtime_value(sources, _RUNTIME_SYNC_KEYS)
    if synchronized is not None:
        fields["synchronized"] = _runtime_bool(synchronized)
    last_error = _runtime_value(sources, _RUNTIME_ERROR_KEYS)
    if isinstance(last_error, str) and last_error.strip():
        fields["last_error"] = last_error.strip()
    return fields


class AgentgatewayAdapter:
    """Official-binary driver. Never starts, stops or rewrites the AG process itself."""

    def __init__(
        self,
        config_dir: str,
        filename: str = "config.yaml",
        ag_db_path: str | None = None,
        ag_binary: str | None = None,
        llm_port: int = 3600,
    ) -> None:
        # None auto-detects the pinned binary; "" disables the gate explicitly
        # (tests and hosts without the gateway install); a path pins one binary.
        self._applier = ConfigApplier(config_dir, filename, validator=build_validator(ag_binary))
        self._ag_db_path = ag_db_path
        self._config_dir = config_dir
        self._llm_port = int(llm_port)
        settings = get_settings()
        self._stdio_dir = settings.mcp_stdio_runtime_dir.strip()
        self._stdio_url = settings.mcp_stdio_runtime_url.strip()
        self._stdio_applier = (
            ConfigApplier(self._stdio_dir, "runtime.yaml", validator=self._applier._validator)
            if self._stdio_dir
            else None
        )

    def describe(self) -> AdapterInfo:
        return AdapterInfo(
            adapter_id="agentgateway",
            version="pinned-binary",
            capabilities=(
                Capability(
                    "routing.priority_failover", True, "1.7.0", "分层故障转移", verified=False
                ),
                Capability("routing.weighted", True, "1.7.0", "加权路由 (ADR-014)", verified=False),
                Capability(
                    "routing.conditional", True, "1.7.0", "条件路由 CEL (ADR-014)", verified=False
                ),
                Capability(
                    "llm.providers.array",
                    True,
                    "1.7.0",
                    "providers[] 必须是数组；映射形态被 --validate-only 拒绝",
                    verified=True,
                ),
                Capability(
                    "llm.models.internal_visibility",
                    True,
                    "1.7.0",
                    "上游模型渲染为 llm.models[]，默认 internal（E4/E5）",
                    verified=True,
                ),
                Capability(
                    "llm.models.guardrails",
                    True,
                    "1.7.0",
                    "模型级 guardrails（regex 规则）",
                    verified=False,
                ),
                Capability(
                    "llm.models.promptCaching",
                    True,
                    "1.7.0",
                    "promptCaching 字段：cacheSystem/cacheMessages/cacheTools/"
                    "minTokens/cacheMessageOffset",
                    verified=False,
                ),
                Capability(
                    "llm.models.displayName",
                    False,
                    "",
                    "AG 1.7 llm.models[] 没有 displayName 字段；出现时显式报错",
                    verified=True,
                ),
                Capability(
                    "llm.modelAliases",
                    False,
                    "",
                    "AG 1.7 没有 modelAliases 配置面；出现 alias 时显式报错",
                    verified=True,
                ),
                Capability(
                    "provider.maxBufferSize",
                    False,
                    "",
                    "AG 1.7 没有 provider/model maxBufferSize 字段；非默认值告警并忽略",
                    verified=True,
                ),
                Capability(
                    "policies.apiKey.strict",
                    True,
                    "1.7.0",
                    "keyHash + metadata，mode: strict；enabled=false 时整段不渲染（匿名）",
                    verified=True,
                ),
                Capability(
                    "policies.localRateLimit.global",
                    True,
                    "1.7.0",
                    "localRateLimit 是数组；只有全局规则，无逐用户 maxTokens（E12）",
                    verified=True,
                ),
                Capability(
                    "policies.transformations.conditional",
                    True,
                    "1.7.0",
                    "仅全局 llm.policies.transformations 支持 conditional",
                    verified=True,
                ),
                Capability(
                    "policies.guardrails.regex",
                    True,
                    "1.7.0",
                    "llm.policies.guardrails（regex mask/reject/audit + 内置敏感信息规则）",
                    verified=True,
                ),
                Capability(
                    "policies.guardrails.webhook",
                    True,
                    "1.7.0",
                    "webhook 护栏仅 reject/audit，target 只能 host（无路径），不支持 scope",
                    verified=True,
                ),
                Capability(
                    "policies.timeout",
                    True,
                    "1.7.0",
                    "request/backend/responseIdle 时长",
                    verified=False,
                ),
                Capability(
                    "policies.cors",
                    True,
                    "1.7.0",
                    "基座网关 CORS（显式配置才渲染）",
                    verified=False,
                ),
                Capability(
                    "policies.retry",
                    True,
                    "1.7.0",
                    "渲染为顶层 policies[]（target route internal/llm:request）；"
                    "llm.policies 仍拒绝 retry（E16/E17）",
                    verified=True,
                ),
                Capability(
                    "policies.health",
                    True,
                    "1.7.0",
                    "逐模型 llm.models[].health（unhealthyExpression + eviction）；"
                    "retry codes 含 4xx 时必须成对（E16/E17）",
                    verified=True,
                ),
                Capability(
                    "observe.request_attempts",
                    True,
                    "1.7.0",
                    "适配器内部 OTLP 采集每次上游尝试（1 server 根 span + N client "
                    "span，E19），归一化为 RequestAttempt；系统只存尝试事实，不接触 OTLP",
                    verified=True,
                ),
                Capability(
                    "policies.remoteRateLimit",
                    False,
                    "",
                    "没有安全配置面；显式报错而不是丢弃",
                    verified=True,
                ),
                Capability("auth.api_key_static", True, "1.7.0", "静态密钥表", verified=False),
                Capability(
                    "observe.request_log", True, "1.7.0", "请求日志落自身 SQLite", verified=False
                ),
                Capability(
                    "observe.upstream_calls",
                    True,
                    "1.8.0",
                    "accessLog.add 可读 upstreamCalls；逐轮模型/状态/目标/错误写入 "
                    "attributes_json，用量回流据此补齐尝试链",
                    verified=True,
                ),
                Capability(
                    "observe.upstream_error_detail",
                    True,
                    "1.8.0",
                    "上游连接失败时 request_logs.error 写入具体原因（1.7 为 NULL）",
                    verified=True,
                ),
                Capability(
                    "observe.upstream_error_body",
                    True,
                    "1.8.0",
                    "accessLog.add 可读 response.bodyPrefix（CEL bytes，落库为 base64）；"
                    "4xx/5xx 时随请求属性回流上游错误响应内容，1.7 上同类表达式曾静默失效（E19）；"
                    "表达式在网关侧先截断到 8 KB 并遮掉凭据形状，网关自己的日志库不再存整条正文",
                    verified=True,
                ),
                Capability(
                    "llm.rerank",
                    True,
                    "1.8.0",
                    "转发 /v1/rerank 并在请求日志记录 rerank 操作",
                    verified=True,
                ),
                Capability(
                    "config.validate_only",
                    True,
                    "1.7.0",
                    "下发前用官方二进制 --validate-only 预校验候选配置；拒绝则不落盘",
                    verified=True,
                ),
                Capability(
                    "config.hot_reload", True, "1.7.0", "热加载；在飞影响待 P0-R2", verified=False
                ),
                Capability("usage.read_events", True, "1.7.0", "SQLite 只读增量", verified=False),
                Capability(
                    "health.eviction_params",
                    True,
                    "1.7.0",
                    "llm.models[].health: unhealthyExpression + eviction"
                    "（consecutiveFailures/duration/restoreHealth），M2 渲染已接通",
                    verified=True,
                ),
                Capability(
                    "backends.session_affinity",
                    False,
                    "",
                    "会话亲和仅 backends 层级，简化模式不可配",
                    verified=False,
                ),
                Capability(
                    "health.fine_policies",
                    True,
                    "1.7.0",
                    "按模型渲染 health；expression 必须与 eviction 成对，"
                    "4xx 还需与 retry codes 成对（ADR-024/E16/E17）",
                    verified=True,
                ),
            ),
        )

    def validate(self, ir: GatewayIR) -> ValidationResult:
        return validate_agentgateway_ir(ir)

    def render(self, ir: GatewayIR) -> Artifact:
        # The listen port is this driver's deployment fact (ADR-029 ticket 04).
        return render_artifact(
            ir,
            llm_port=self._llm_port,
            stdio_runtime_dir=self._stdio_dir,
            stdio_runtime_url=self._stdio_url,
        )

    def apply(self, artifact: Artifact) -> ApplyResult:
        try:
            ensure_ca_bundle(self._config_dir)
        except OSError:
            logger.warning("certifi CA bundle 写入失败；真实 HTTPS 上游可能无法校验", exc_info=True)
        if artifact.companion is None:
            result = self._applier.apply(artifact)
            if result.ok and self._stdio_applier is not None:
                # No stdio upstreams remain: clear the isolated runtime to an
                # empty valid config so removed credentials do not linger there.
                empty_yaml = (
                    "gateways:\n  stdio:\n    port: 3750\n    bindAddress: 0.0.0.0\n"
                    "mcp:\n  gateways: [stdio]\n"
                )
                cleared = self._stdio_applier.apply(
                    make_artifact(empty_yaml, revision="stdio-empty")
                )
                if not cleared.ok:
                    logger.warning("清空隔离 stdio 运行配置失败；主网关已不再引用它")
            return result
        if self._stdio_applier is None or not self._stdio_url:
            return ApplyResult(
                ok=False,
                message="stdio 上游需要独立的 agentgateway 运行环境，当前部署未配置",
                rejected=True,
            )
        # Both candidates pass the pinned binary gate before either file changes.
        main_gate = self._applier._validate_candidate(artifact.content)
        if not main_gate.ok:
            return ApplyResult(
                ok=False,
                message=(
                    "配置未通过 agentgateway --validate-only 校验，未写入任何文件（旧配置继续服务）"
                ),
                errors=main_gate.errors,
                validation_note=main_gate.note,
                rejected=True,
            )
        companion_gate = self._stdio_applier._validate_candidate(artifact.companion.content)
        if not companion_gate.ok:
            return ApplyResult(
                ok=False,
                message=(
                    "隔离 stdio 运行配置未通过 agentgateway 校验，主网关未变（旧配置继续服务）"
                ),
                errors=companion_gate.errors,
                validation_note=companion_gate.note,
                rejected=True,
            )
        previous_runtime = self._stdio_applier.read_config_text()
        companion_result = self._stdio_applier.apply(artifact.companion)
        if not companion_result.ok:
            return ApplyResult(
                ok=False,
                message="写入隔离 stdio 运行配置失败，主网关未变",
                errors=companion_result.errors,
                rolled_back=True,
            )
        result = self._applier.apply(artifact)
        if not result.ok and previous_runtime is not None:
            restored = self._stdio_applier.apply(
                make_artifact(previous_runtime, revision="stdio-restore")
            )
            if not restored.ok:
                logger.warning("主网关下发失败后恢复隔离 stdio 配置失败")
        return result

    def status(self) -> DataPlaneStatus:
        return self._applier.status()

    # --- W10 票 57: 可选配置文本端口（内容比较与文字对比） -------------------

    def normalize_config(self, content: str) -> str:
        """把 AG 自己写回的 session 状态剔除后的配置文本（票57）。

        版本留档的「内容是否变化」按这个文本判断：AG 启动时会把
        config.session.key 重写回文件，那一行不是操作人的配置内容。
        """
        return normalized_text(content)

    def current_config_text(self) -> str | None:
        """当前运行版本的归一化文本：磁盘上的配置文件，不读库（票57）。"""
        raw = self._applier.read_config_text()
        if raw is None:
            return None
        return normalized_text(raw)

    def usage(self, cursor: UsageCursor | None) -> UsagePage:
        if not self._ag_db_path:
            return UsagePage(events=(), next_cursor=cursor)
        conn = open_readonly(self._ag_db_path)
        try:
            return fetch_events(conn, cursor)
        finally:
            conn.close()

    def health(self) -> HealthSnapshot:
        from l01_core.timeutil import now_ms

        status = self.status()
        return HealthSnapshot(
            healthy=status.config_hash is not None,
            detail="applied" if status.config_hash else "no config applied",
            checked_at_ms=now_ms(),
        )

    def rollback(self, revision_id: str) -> ApplyResult:
        try:
            ensure_ca_bundle(self._config_dir)
        except OSError:
            logger.warning("certifi CA bundle 写入失败；真实 HTTPS 上游可能无法校验", exc_info=True)
        return self._applier.rollback(revision_id)

    def rebind_client_auth(
        self,
        artifact: Artifact,
        *,
        policy: ApiKeyPolicySpec,
        api_keys: Sequence[ClientKeySpec],
    ) -> Artifact:
        """Keep an archived AG config's routes/policies but replace its auth block.

        Rollout never calls the history-replay ``rollback`` for archived manual
        revisions: it applies this rebound artifact through the normal atomic
        validate/write path, so deleted/disabled/rotated old keys cannot return.
        """
        content = rebase_client_auth(artifact.content, policy=policy, api_keys=api_keys)
        return make_artifact(content, revision=artifact.revision)

    # --- W6 ticket 01 ports ------------------------------------------------

    def read_log_payload(self, event_id: str) -> LogPayload | None:
        if not self._ag_db_path:
            # No data plane configured at all: a dependency state, not "no such
            # payload" -- reads answer 503 DATA_PLANE_UNAVAILABLE (W6 ticket 07).
            # The usage port deliberately keeps its silent empty-page semantics:
            # a background pull must not crash on an absent data plane.
            raise AppError(ErrorCode.DATA_PLANE_UNAVAILABLE, "基座网关未配置，日志正文不可读")
        conn = open_readonly(self._ag_db_path)
        try:
            payload = fetch_request_payload(conn, event_id)
        finally:
            conn.close()
        if payload is None:
            return None
        return LogPayload(
            event_id=str(payload.get("event_id", event_id)),
            request_prompt_json=str(payload.get("request_prompt_json", "")),
            response_completion_json=str(payload.get("response_completion_json", "")),
        )

    def prune_logs(self, retention_days: int) -> dict[str, int]:
        return cleanup_expired_logs(self._ag_db_path or "", retention_days)

    def preview_transforms(self, spec: TransformsSpec) -> TransformPreview:
        return TransformPreview(
            after=compile_transforms(spec),
            notes=tuple(compile_warnings(spec)),
        )

    def replay_transform_sample(
        self,
        spec: TransformsSpec,
        *,
        request: dict[str, Any] | None = None,
        response: dict[str, Any] | None = None,
    ) -> TransformSampleResult:
        return replay_transform_sample(spec, request=request, response=response)

    def materialize_credentials(
        self,
        files: Sequence[CredentialFile],
        *,
        dry_run: bool = False,
        prune: bool = True,
        prune_only: bool = False,
    ) -> MaterializationResult:
        return credentials.materialize(
            self._config_dir, files, dry_run=dry_run, prune=prune, prune_only=prune_only
        )

    def ensure_private_state(self) -> tuple[str, ...]:
        """W7 票 74：托管 keys/ 在 POSIX 上收紧为 0700（Windows 由目录 ACL 决定）。"""
        return credentials.ensure_private_access(self._config_dir)

    def client_contract(self) -> ClientContract:
        return ClientContract(
            default_port=self._llm_port,
            base_url_hint=get_settings().data_plane_base_url,
            endpoints=(
                ClientEndpoint("/v1/chat/completions", ("POST",), "chat.completions"),
                ClientEndpoint("/v1/models", ("GET",), "models.list"),
                ClientEndpoint("/v1/embeddings", ("POST",), "embeddings.create"),
                ClientEndpoint("/v1/rerank", ("POST",), "rerank.create"),
            ),
        )

    def capability_note(self, key: str) -> str:
        for capability in self.describe().capabilities:
            if capability.key == key:
                return capability.note
        return ""

    def sanitize_archived_artifact(self, content: str) -> str:
        """Drop the retired top-level MCP section before replay or exposure."""
        return strip_top_level_section(content, "mcp")

    # --- W10 票 55: read-only runtime probe --------------------------------

    def probe_runtime(self, admin_base_url: str) -> RuntimeInfo:
        """向基座网关自带的管理接口发一个只读请求（GET /api/runtime，超时 3 秒）。

        取版本、配置是否已同步、最后一次报错。管理基址由系统层解析后传入
        （设置值 / 部署地址 / 具体绑定 / 本机回环），适配器只负责拼接自己
        声明的端点；基址为空表示管理接口未启用，返回「无法确认」并且不发任何
        请求。连不上按离线回答，不是异常。
        """
        from l01_core.timeutil import now_ms

        base = normalize_base_url(admin_base_url)
        if not base:
            return RuntimeInfo.unavailable()
        checked_at = now_ms()
        try:
            with httpx.Client(timeout=RUNTIME_PROBE_TIMEOUT_S, trust_env=False) as client:
                response = client.get(base + ADMIN_RUNTIME_PATH)
        except httpx.HTTPError:
            return RuntimeInfo(available=True, online=False, checked_at_ms=checked_at)
        if response.status_code != 200:
            return RuntimeInfo(
                available=True,
                online=False,
                checked_at_ms=checked_at,
                last_error=f"管理接口返回 HTTP {response.status_code}",
            )
        try:
            payload = response.json()
        except ValueError:
            return RuntimeInfo(
                available=True,
                online=True,
                checked_at_ms=checked_at,
                last_error="管理接口返回的不是 JSON",
            )
        return RuntimeInfo(
            available=True,
            online=True,
            checked_at_ms=checked_at,
            **_runtime_fields(payload),
        )

    # --- W10 票 65: read-only address connectivity probe --------------------

    def probe_address(
        self,
        purpose: str,
        base_url: str,
        *,
        transport: httpx.BaseTransport | None = None,
    ) -> AddressProbeResult:
        """GET the adapter endpoint for one operator address; JSON means reachable.

        The system layer validates the base and passes a neutral purpose; the
        adapter owns the concrete path. No retries, no redirect following, three
        seconds at most. A non-2xx JSON answer is still a live endpoint; only
        transport failures and non-JSON bodies count as disconnected.
        """
        path = self._address_probe_path(purpose)
        base = normalize_base_url(base_url)
        if not base:
            return AddressProbeResult.unavailable("地址为空，无法测试连接")
        if not path:
            return AddressProbeResult.unavailable(f"未知的探测目标：{purpose}")
        probe_url = base + path
        started = time.perf_counter()
        try:
            with httpx.Client(
                timeout=RUNTIME_PROBE_TIMEOUT_S,
                follow_redirects=False,
                trust_env=False,
                transport=transport,
            ) as client:
                response = client.get(probe_url)
        except httpx.TimeoutException:
            return self._probe_result(
                probe_url,
                started,
                message=f"连接超时：{RUNTIME_PROBE_TIMEOUT_S:g} 秒内没有收到响应",
            )
        except (httpx.HTTPError, OSError) as exc:
            return self._probe_result(
                probe_url,
                started,
                message="连接失败：" + _transport_reason(exc),
            )
        content_type = response.headers.get("content-type", "")
        try:
            response.json()
        except (ValueError, UnicodeError):
            return self._probe_result(
                probe_url,
                started,
                http_status=response.status_code,
                content_type=content_type,
                message=f"连接失败：返回的不是 JSON（HTTP {response.status_code}）",
            )
        return self._probe_result(
            probe_url,
            started,
            http_status=response.status_code,
            content_type=content_type,
            is_json=True,
            ok=True,
            message=f"连接正常：返回了 JSON（HTTP {response.status_code}）",
        )

    def _address_probe_path(self, purpose: str) -> str:
        if purpose == "admin.runtime":
            return ADMIN_RUNTIME_PATH
        if purpose == "models.list":
            endpoint = self.client_contract().endpoint_for("models.list")
            return endpoint.path if endpoint is not None else ""
        return ""

    @staticmethod
    def _probe_result(
        probe_url: str,
        started: float,
        *,
        http_status: int | None = None,
        content_type: str = "",
        is_json: bool = False,
        ok: bool = False,
        message: str,
    ) -> AddressProbeResult:
        return AddressProbeResult(
            probe_url=probe_url,
            http_status=http_status,
            content_type=content_type,
            is_json=is_json,
            ok=ok,
            message=message,
            elapsed_ms=max(0, int(round((time.perf_counter() - started) * 1000))),
        )

    def config_matches(self, ir: GatewayIR, admin_base_url: str) -> bool | None:
        """Does the gateway's *loaded* config equal what this IR renders?

        The pinned binary keeps ``configReload.synchronized`` true in file store
        mode, so ``GET /api/runtime`` cannot tell an old config from a freshly
        reloaded one (verified against the real binary by the ticket 56 gate).
        ``GET /api/config/effective`` is the running config; it equals our
        rendered dict except for the gateway-owned ``config.session.key``.
        Returns None when the management API is off or cannot answer.
        """

        base = normalize_base_url(admin_base_url)
        if not base:
            return None
        try:
            with httpx.Client(timeout=RUNTIME_PROBE_TIMEOUT_S, trust_env=False) as client:
                response = client.get(base + ADMIN_EFFECTIVE_CONFIG_PATH)
        except httpx.HTTPError:
            return None
        if response.status_code != 200:
            return None
        try:
            payload = response.json()
        except ValueError:
            return None
        if not isinstance(payload, dict):
            return None
        actual = copy.deepcopy(payload)
        expected = copy.deepcopy(
            render_config(
                ir,
                self._llm_port,
                stdio_base_url=self._stdio_url if ir.mcp and ir.mcp.stdio_runtime_targets else "",
            )
        )
        # session.key is startup-only and gateway-owned: the running gateway
        # keeps the key it booted with, the file carries the deployment key.
        for document in (actual, expected):
            section = document.get("config")
            if isinstance(section, dict):
                section.pop("session", None)
        return actual == expected

    def start_telemetry(self, app: Any, sink: AttemptSink) -> TelemetryHandle | None:
        from l03_adapters.agentgateway.telemetry import wire_telemetry

        return wire_telemetry(app, sink)

    def stop_telemetry(self, handle: TelemetryHandle | None) -> None:
        if handle is not None:
            handle.stop()
