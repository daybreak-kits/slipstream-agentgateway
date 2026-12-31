"""Render GatewayIR into an agentgateway 1.7 config (no files written here).

ADR-024 M2: the client-facing surface migrates to the full-form gateway shape,
but model-name routing STAYS on llm.virtualModels. Reason (proved by the M2
probes + pinned 1.7 source): full-form routes only match path/method/query/
header/host - there is no request-body/model match, and one route maps to one
AI backend. Slipstream serves ONE base URL (/v1/chat/completions) and selects
the public model from the JSON body, so a pure routes/backends[].ai layout
would collapse every public model into one backend and break the contract.

Shapes verified against the pinned 1.7 binary with --validate-only:
- llm.providers[] is a SEQUENCE of {name, provider, params, defaults}; a map
  keyed by provider id is rejected ("invalid type: map, expected a sequence").
- llm.models[] is a SEQUENCE of {name, provider: {reference}, visibility,
  params: {model}, ...}; internal visibility keeps direct upstream names 404.
- ADR-026 多密钥平权: build_render_plan expands every upstream key into its own
  provider ({upstream_id}#{seq}) and its own {model}#k{seq} llm.models entry;
  virtualModels reference every key entry in one same-priority layer (E18).
  The renderer self-checks the no-duplicate-name invariant below because AG's
  validate silently collapses same-name entries.
- gateways.<name>.port + llm.gateways: <name> supersede the deprecated
  llm.port; the implicit LLM route is namespace internal, name "llm:request".
- Per-model tls.hostname is emitted for https upstreams; per-model health
  {unhealthyExpression, eviction} carries the 4xx marks (E16/E17).
- llm.virtualModels[] routes public names to llm.models[] names.
- llm.policies carries apiKey/localRateLimit/transformations/cors/timeout/
  guardrails (retry is NOT accepted there); localRateLimit is a SEQUENCE.
- retry is a TOP-LEVEL policies[] entry: {name, target: {route: {name:
  llm:request, namespace: internal}}, phase: route, policy: {retry}}; the admin's
  token list ("429", "500-504") expands to AG's u16 codes here (E21).
- MCP is retired from the base gateway config (ticket 02): no mcp section is
  rendered; managed MCP belongs to the separate runtime, never this artifact.

Capability matrix: anything agentgateway 1.7 cannot express raises ValueError
instead of being silently dropped (remoteRateLimit, modelAliases,
maxBufferSize, model-level conditional/response-body transforms). Per-user
prepaid balances are NOT rendered as buckets: 1.7 allows only
one maxTokens per rule (E12), so the control-plane ledger stays authoritative.

ADR-010 constraints kept: default response-header deletes are appended after
user rows; no implicit response.code condition is injected into user body rules.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from urllib.parse import urlsplit

from l01_core.settings import get_settings
from l02_domain.ir import (
    ApiKeyPolicySpec,
    ClientKeySpec,
    CorsPolicySpec,
    GatewayIR,
    PromptCachingSpec,
    PromptGuardSpec,
    sort_targets,
)
from l02_domain.redaction import MAX_ERROR_BODY_BYTES
from l02_domain.retry_codes import expand_retry_codes
from l03_adapters.agentgateway import telemetry
from l03_adapters.agentgateway.ca_bundle import CA_BUNDLE_RELATIVE_PATH
from l03_adapters.agentgateway.deployment import get_deployment
from l03_adapters.agentgateway.injection import (
    enabled_prompt_injection_items,
    injection_body_expression,
)
from l03_adapters.agentgateway.providers import PROVIDER_BY_API_STYLE
from l03_adapters.agentgateway.transforms import (
    GLOBAL_ENTRY_PATH,
    GLOBAL_MIX_MESSAGE,
    compile_transforms,
)
from l03_adapters.spi import Artifact, make_artifact
from l03_adapters.yaml_dumps import to_yaml

#: Ticket 175 (review A5/A6): the access-log expression that captures the
#: upstream error body into the gateway's OWN request log.
#:
#: Measured against the pinned AG 1.8 binary (probe 2026-12-16, see the ticket
#: receipt for the raw output): `response.bodyPrefix` is a CEL **bytes**
#: value and AG stores bytes attributes base64-encoded in
#: request_logs.attributes_json. The doc table in cel-variables.md calls the
#: field a string; the binary says bytes (the functions doc agrees). The
#: function-call form `substring(s, a, b)` does not evaluate in this
#: build; the method form `s.substring(a, b)` does.
#:
#: So the expression converts to string, cuts to the same 8 KB cap the control
#: plane uses, masks the three credential shapes, and re-encodes to base64: the
#: wire format stays base64 (the adapter decodes it unchanged, and rows
#: captured before this change stay readable) while the gateway's own log
#: database now holds at most 8 KB of masked text instead of up to 32 MiB of
#: raw body (base64 made that 1.33x larger).
UPSTREAM_ERROR_BODY_EXPRESSION = (
    "response.code >= 400 ? base64.encode("
    f"string(response.bodyPrefix).substring(0, {MAX_ERROR_BODY_BYTES})"
    ".regexReplaceAll('(?i)bearer[ ]+[A-Za-z0-9._~+/=-]{6,}', 'bearer ***')"
    ".regexReplaceAll('(?i)sk-[A-Za-z0-9._-]{6,}', '***')"
    ".regexReplaceAll('(?i)(authorization|api[_-]?key|access[_-]?token|"
    "refresh[_-]?token|password|secret|client[_-]?secret)"
    "[^A-Za-z0-9]{0,4}[A-Za-z0-9._~+/=-]{1,}', '***'))"
    ' : ""'
)

BALANCE_NOTE = (
    "rate limits are global request/token rules; limiter state resets on restart. "
    "Per-user prepaid balances are NOT rendered as buckets - AG 1.7 has one "
    "maxTokens per rule (E12), so the control-plane ledger is authoritative"
)
AUTH_NOTE = (
    "client auth failures return plain-text 401 'authentication failed' (E4); "
    "every provider MUST carry its own apiKey file - without it AG forwards the "
    "client Authorization header to the upstream verbatim (E17 security red line)"
)
FAILOVER_NOTE = (
    "failover priority is numeric SMALL first; equal priorities form one group, "
    "groups are tried in ascending order. Layer switching is P2C/probabilistic "
    "inside one group and never happens after the first response byte (a failed "
    "stream is truncated, E14/E17). In-request group switch needs retry + health "
    "marks (ADR-024)"
)
RETRY_NOTE = (
    "request retry renders as a route-level policies[] entry targeting the "
    "implicit LLM route (internal/llm:request); llm.policies rejects retry. "
    "4xx codes only switch layers together with health.eviction, and the switch "
    "happens on the attempt AFTER the mark (attempts >= 2, E16/E17)"
)
TRANSFORMS_NOTE = (
    "request transforms mount on llm.models[].requestTransformation; response "
    "header rules on llm.models[].responseHeaders; only the global "
    "llm.policies.transformations surface carries conditional rows. Raw "
    "request-body passthrough (票 211, ADR-067) rides requestTransformation.body "
    "verbatim; raw response-body passthrough (票 217) is global-only on "
    "llm.policies.transformations.response.body - one body mount key per phase, "
    "structured rows and raw text are either/or per segment"
)


def _render_cors(cors: CorsPolicySpec) -> dict:
    out: dict = {}
    if cors.allow_origins:
        out["allowOrigins"] = list(cors.allow_origins)
    if cors.allow_credentials:
        out["allowCredentials"] = True
    if cors.allow_methods:
        out["allowMethods"] = list(cors.allow_methods)
    if cors.allow_headers:
        out["allowHeaders"] = list(cors.allow_headers)
    if cors.expose_headers:
        out["exposeHeaders"] = list(cors.expose_headers)
    if cors.max_age is not None:
        # CorsSerde.maxAge is a duration string in AG 1.7 (600s, not 600).
        out["maxAge"] = f"{cors.max_age}s"
    return out


def _render_rejection(item) -> dict:
    rejection: dict = {}
    if item.rejection_body:
        rejection["body"] = item.rejection_body
    if item.rejection_status:
        rejection["status"] = item.rejection_status
    return rejection


def _render_guard(item) -> dict:
    if getattr(item, "kind", "regex") == "webhook":
        # AG 1.7 webhook guard: host-only target, reject/audit, failureMode.
        # scope is rejected by the binary (always systemPrompt + messages).
        entry: dict = {
            "webhook": {
                "target": {"host": item.webhook_target},
                "action": item.action,
                "failureMode": item.failure_mode,
            }
        }
        rejection = _render_rejection(item)
        if rejection:
            entry["rejection"] = rejection
        return entry
    rules = []
    for rule in item.rules:
        rules.append({"pattern": rule.pattern} if rule.pattern else {"builtin": rule.builtin})
    entry = {"regex": {"action": item.action, "rules": rules}}
    if item.scope:
        entry["scope"] = list(item.scope)
    rejection = _render_rejection(item)
    if rejection:
        entry["rejection"] = rejection
    return entry


def _render_guardrails(guard: PromptGuardSpec) -> dict:
    out: dict = {}
    if guard.streaming != "Disabled":
        out["streaming"] = guard.streaming
    for phase in ("request", "response"):
        items = getattr(guard, phase)
        if items:
            out[phase] = [_render_guard(item) for item in items]
    return out


def _render_prompt_caching(cache: PromptCachingSpec) -> dict:
    out: dict = {}
    if cache.cache_system:
        out["cacheSystem"] = True
    if cache.cache_messages:
        out["cacheMessages"] = True
    if cache.cache_tools:
        out["cacheTools"] = True
    if cache.min_tokens:
        out["minTokens"] = cache.min_tokens
    if cache.cache_message_offset:
        out["cacheMessageOffset"] = cache.cache_message_offset
    return out


def _model_transforms(upstream) -> tuple[dict, dict, dict]:
    """Compile one upstream's rules into model-level AG surfaces.

    agentgateway 1.7 llm.models[] has requestTransformation (LocalTransform) and
    responseHeaders (HeaderModifier) but no conditional list and no response
    body surface. Those cases are capability errors, not silent drops.
    """
    if upstream.transforms is None:
        return {}, {}, {}
    compiled = compile_transforms(upstream.transforms)
    if compiled.get("conditional"):
        raise ValueError(
            "AG 1.7 的 llm.models[].requestTransformation/responseHeaders 不支持 "
            f"conditional 规则（上游 {upstream.id}）；请改配 {GLOBAL_ENTRY_PATH}"
            "（llm.policies.transformations）"
        )
    request = compiled.get("request") or {}
    response = compiled.get("response") or {}
    if "body" in response:
        # Covers both carriers of a response-body entry: structured rows and the
        # raw passthrough text (票 211). The codec rejects the raw key at the
        # upstream save gate, so this is the render-layer backstop.
        raise ValueError(
            "AG 1.7 的 llm.models[].responseHeaders 不能表达 response_body 规则或响应体直通"
            f"（上游 {upstream.id}）；请移到 {GLOBAL_ENTRY_PATH}"
            "（llm.policies.transformations）"
        )
    params = compiled.get("params") or {}
    return request, response, params


def _global_transformations(ir: GatewayIR) -> dict:
    """Operator global rules, conditional allowed.

    AG 1.7 parses llm.policies.transformations as an untagged enum: either
    request/response OR conditional, never both (--validate-only rejects the
    mix). Default header deletes live on each model instead, so a conditional
    policy block stays valid. Mixing the two is an explicit capability error.
    """
    spec = ir.policies.global_transformations
    if spec is None:
        return {}
    compiled = compile_transforms(spec)
    if compiled.get("conditional") and (compiled.get("request") or compiled.get("response")):
        raise ValueError(GLOBAL_MIX_MESSAGE)
    return compiled


def _render_health(health) -> dict:
    """llm.models[].health {unhealthyExpression, eviction} (E16/E17 4xx triple)."""
    if not health.unhealthy_expression:
        raise ValueError(
            "policies.health 缺少 unhealthyExpression：AG 只配 eviction 不会驱逐"
            "（E16/E17 4xx 三件套）"
        )
    eviction: dict = {"consecutiveFailures": health.consecutive_failures}
    if health.duration:
        eviction["duration"] = health.duration
    if health.restore_health:
        eviction["restoreHealth"] = health.restore_health
    return {"unhealthyExpression": health.unhealthy_expression, "eviction": eviction}


def _render_model_tls(upstream) -> dict | None:
    """https upstreams render llm.models[].tls (E17 TLS finding).

    The pinned 1.7 TLS dial needs the SNI/verification hostname explicitly;
    full-form used backendTLS.hostname, the hybrid model surface uses tls.
    root is a config-relative CA bundle materialized by the adapter: the
    pinned binary does not use the Windows system store, so a real HTTPS
    upstream otherwise fails with UnknownIssuer.
    """
    parts = urlsplit(upstream.base_url)
    if parts.scheme != "https":
        return None
    if not parts.hostname:
        raise ValueError(
            f"上游 {upstream.id} base_url 缺少 host，无法渲染 tls.hostname: {upstream.base_url!r}"
        )
    return {"hostname": parts.hostname, "root": CA_BUNDLE_RELATIVE_PATH}


def _render_route_retry(ir: GatewayIR) -> list[dict]:
    """Route-level retry policy for the implicit LLM route.

    AG 1.7 rejects llm.policies.retry; the pinned binary accepts retry on the
    route that serves /v1/chat/completions. Route identity from the request log:
    gateway default/default, listener default, route internal/llm:request.
    """
    retry = ir.policies.retry
    if retry is None:
        return []
    # Admin tokens ("429", "500-504") expand here: AG retry.codes is a u16 list
    # and rejects range strings (E21). Validation has already checked them.
    codes = expand_retry_codes(retry.codes)
    if not codes:
        raise ValueError("policies.retry.codes 展开后为空：请检查区间写法（如 429 或 500-504）")
    body: dict = {"attempts": retry.attempts, "codes": codes}
    if retry.backoff:
        body["backoff"] = retry.backoff
    if retry.precondition:
        body["precondition"] = retry.precondition
    if retry.condition:
        body["condition"] = retry.condition
    return [
        {
            "name": {"name": "gateway-retry", "namespace": "default"},
            "target": {"route": {"name": "llm:request", "namespace": "internal"}},
            "phase": "route",
            "policy": {"retry": body},
        }
    ]


def _key_file_reference(key_file: str) -> str:
    """IR credential reference -> the provider ``apiKey.file`` entry.

    The system hands over the neutral credential ref (``{upstream_id}#{seq}``,
    the same string as ``CredentialFile.ref``); this adapter owns the on-disk
    layout, so a bare ref resolves to the managed ``keys/<ref>.key`` reference.
    AG reads provider key files relative to the config file, which is exactly
    where ``credentials.materialize`` wrote the plaintext. An explicit
    path-shaped reference (adapter-side IR construction, golden fixtures)
    passes through verbatim.
    """
    if "/" in key_file or "\\" in key_file or key_file.endswith(".key"):
        return key_file
    return f"keys/{key_file}.key"


def _render_provider(upstream) -> dict:
    provider_name = PROVIDER_BY_API_STYLE.get(upstream.api_style)
    if provider_name is None:
        raise ValueError(f"unmapped api_style: {upstream.api_style}")
    entry: dict = {
        "name": upstream.id,
        "provider": provider_name,
        "params": {
            "baseUrl": upstream.base_url,
            "apiKey": {"file": _key_file_reference(upstream.key_file)},
        },
    }
    if upstream.extra_headers:
        entry["defaults"] = {
            "requestHeaders": {"set": {name: value for name, value in upstream.extra_headers}}
        }
    return entry


#: Reserved request header carrying the model name actually sent upstream for
#: one attempt. AG 1.8 exposes per-attempt upstreamCalls to the access-log
#: expression language, so this header is the only way to recover which model
#: each failover attempt used (the client span/official log row only name the
#: final model). Operators cannot override it: the renderer wins.
ATTEMPT_MODEL_HEADER = "X-Slipstream-Model"


def _render_model(
    model,
    upstream,
    default_deletes: tuple[str, ...],
    health,
    *,
    attempt_observability: bool,
    injection_items: tuple = (),
) -> dict:
    entry: dict = {
        "name": model.id,
        "provider": {"reference": model.upstream_id},
        "visibility": model.visibility,
        "params": {"model": model.upstream_model_name},
    }
    tls = _render_model_tls(upstream)
    if tls is not None:
        entry["tls"] = tls
    if health is not None:
        entry["health"] = _render_health(health)
    if model.display_name:
        raise ValueError(
            f"AG 1.7 的 llm.models[] 没有 displayName 字段（--validate-only: unknown field）；"
            f"上游模型 {model.id} 的展示名无法渲染"
        )
    if model.aliases:
        raise ValueError(
            f"AG 1.7 没有 modelAliases 配置面，上游模型 {model.id} 的 aliases 无法渲染"
        )
    request, response, params = _model_transforms(upstream)
    if injection_items:
        # ADR-106: global llm.policies.transformations run before the model-level
        # requestTransformation.body on AG 1.8. Append injection after the model's
        # existing body expression (structured chain or raw CEL) so it sees the
        # fully rewritten body; non-chat paths keep the rewrite result unchanged.
        request["body"] = injection_body_expression(
            injection_items, rewritten_body=request.get("body")
        )
    if attempt_observability:
        # json.dumps supplies the CEL string literal quotes; AG then stores the
        # bare model name in the attempt fact (verified against AG 1.8).
        request.setdefault("set", {})[ATTEMPT_MODEL_HEADER] = json.dumps(
            model.upstream_model_name, ensure_ascii=False
        )
        remove_header = request.get("remove")
        if isinstance(remove_header, list):
            request["remove"] = [
                name for name in remove_header if name.lower() != ATTEMPT_MODEL_HEADER.lower()
            ]
    if request:
        entry["requestTransformation"] = request
    if params:
        # llm.models[].transformation: per-model CEL overrides of top-level
        # request payload fields (agentgateway evaluates them per request).
        entry["transformation"] = params
    # ADR-010 #1 defaults are appended after user response-header rows so user
    # fallbacks stay ahead. This also keeps the global policy block free of a
    # response key when the operator needs conditional-only transformations.
    remove = list(response.get("remove", ()))
    for name in default_deletes:
        if name not in remove:
            remove.append(name)
    response["remove"] = remove
    entry["responseHeaders"] = response
    if model.guardrails is not None:
        entry["guardrails"] = _render_guardrails(model.guardrails)
    if model.prompt_caching is not None:
        caching = _render_prompt_caching(model.prompt_caching)
        if caching:
            entry["promptCaching"] = caching
    return entry


def _routing_entry(public, target) -> dict:
    model_name = target.upstream_model_id
    if public.routing_mode == "weighted":
        return {"model": model_name, "weight": target.weight}
    if public.routing_mode == "conditional":
        entry = {"model": model_name}
        if target.when:
            entry["when"] = target.when
        return entry
    return {"model": model_name, "priority": target.priority}


def _render_virtual_models(ir: GatewayIR, model_ids: set[str]) -> list[dict]:
    virtual_models: list[dict] = []
    for public in ir.public_models:
        if not public.targets:
            continue  # invariant: a public model with no targets is never rendered
        if public.routing_mode == "failover":
            # ADR-014/AG 1.7: numeric small first; sorted() is stable, so equal
            # priorities keep their builder order inside one group.
            ordered = sort_targets(public.targets)
        else:
            ordered = public.targets  # weighted ratio / conditional predicate order
        chain: list[dict] = []
        for target in ordered:
            if target.upstream_model_id not in model_ids:
                raise ValueError(
                    f"对外模型 {public.name} 目标 {target.id} 指向未渲染的上游模型 "
                    f"{target.upstream_model_id}"
                )
            chain.append(_routing_entry(public, target))
        routing = {public.routing_mode: {"targets": chain}}
        virtual_models.append({"name": public.name, "routing": routing})
    return virtual_models


def _api_key_policy_block(
    policy: ApiKeyPolicySpec, api_keys: Sequence[ClientKeySpec]
) -> dict | None:
    if not policy.enabled:
        return None
    enabled = [key for key in api_keys if key.enabled]
    # R15 + A04: with strict auth on, an empty entitled-key table is always
    # fail-closed. No key can authenticate, whether routes exist or
    # not, so an old configuration can never re-enable anonymous access by
    # omitting apiKey or by replaying an old key list.
    return {
        "mode": policy.mode,
        "keys": [
            {
                "keyHash": key.key_hash,
                "metadata": {
                    "name": key.id,
                    "key_id": key.id,
                    "user_id": key.user_id,
                },
            }
            for key in enabled
        ],
    }


def _render_api_key_policy(ir: GatewayIR) -> dict | None:
    return _api_key_policy_block(ir.policies.api_key, ir.api_keys)


def _line_indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _yaml_block_end(lines: list[str], start: int, indent: int) -> int:
    index = start + 1
    while index < len(lines):
        raw = lines[index]
        stripped = raw.strip()
        if stripped and not stripped.startswith("#") and _line_indent(raw) <= indent:
            break
        index += 1
    return index


def rebase_client_auth(
    content: str, *, policy: ApiKeyPolicySpec, api_keys: Sequence[ClientKeySpec]
) -> str:
    """Replace only ``llm.policies.apiKey`` in an archived AG artifact.

    Routing, models and every non-auth policy stay exactly as archived;
    the client-auth subtree comes from the current database. If the archived
    text has no top-level ``llm`` section there is no safe place to perform the
    replacement, so callers get ValueError and rollback fails closed instead of
    ever writing the old apiKey/keyHashes back to disk.
    """
    lines = content.splitlines()
    try:
        llm_start = lines.index("llm:")
    except ValueError as exc:
        raise ValueError("归档配置缺少顶层 llm 段，无法安全定位并替换客户端认证策略") from exc
    llm_end = _yaml_block_end(lines, llm_start, 0)
    policies_start: int | None = None
    for index in range(llm_start + 1, llm_end):
        raw = lines[index]
        if _line_indent(raw) == 2 and raw.strip() in ("policies:", "policies: {}"):
            policies_start = index
            break
    desired = _api_key_policy_block(policy, api_keys)
    generated = (
        ["    " + line for line in to_yaml({"apiKey": desired}).rstrip("\n").splitlines()]
        if desired is not None
        else []
    )
    if policies_start is None:
        if desired is not None:
            lines[llm_start + 1 : llm_start + 1] = ["  policies:", *generated]
    elif lines[policies_start].strip() == "policies: {}":
        if desired is not None:
            lines[policies_start] = "  policies:"
            lines[policies_start + 1 : policies_start + 1] = generated
    else:
        policies_end = _yaml_block_end(lines, policies_start, 2)
        api_start: int | None = None
        for index in range(policies_start + 1, policies_end):
            raw = lines[index]
            if _line_indent(raw) == 4 and raw.strip().split(":", 1)[0] == "apiKey":
                api_start = index
                break
        if api_start is not None:
            del lines[api_start : _yaml_block_end(lines, api_start, 4)]
        if desired is None:
            policies_end = _yaml_block_end(lines, policies_start, 2)
            has_child = any(
                lines[index].strip()
                and not lines[index].lstrip().startswith("#")
                and _line_indent(lines[index]) > 2
                for index in range(policies_start + 1, policies_end)
            )
            if not has_child:
                del lines[policies_start]
        else:
            lines[policies_start + 1 : policies_start + 1] = generated
    return "\n".join(lines) + ("\n" if content.endswith("\n") else "")


def _render_rate_limits(ir: GatewayIR) -> list[dict]:
    limits = ir.limits
    if limits is None:
        return []
    entries: list[dict] = []
    key_expr = "apiKey.metadata.user_id"
    if limits.requests_per_minute:
        entries.append(
            {
                "key": key_expr,
                "type": "requests",
                "maxTokens": limits.requests_per_minute,
                "fillInterval": "1m",
            }
        )
    if limits.tokens_per_minute:
        entries.append(
            {
                "key": key_expr,
                "type": "tokens",
                "maxTokens": limits.tokens_per_minute,
                "fillInterval": "1m",
            }
        )
    return entries


def _render_access_log(ir: GatewayIR) -> tuple[dict, dict]:
    """ADR-021: (config.logging block, frontendPolicies block) for the log switch.

    AG shapes (schema-config.json + --validate-only evidence): the SQLite log
    store is enabled by the top-level `config:` block (RawConfig) at
    config.logging.database.url; frontendPolicies.accessLog.database.llm
    selects `metadata` (no prompt/completion bodies in the payload table) or
    `full`. llm is emitted explicitly in both modes because AG's omitted-field
    legacy behavior would keep storing captured content. Nothing is rendered
    when unset. The database URL is adapter-owned (ADR-029 ticket 04): the
    system leaves it empty and this renderer falls back to the deployment
    namespace's log DB location, keeping the bootstrap guarantee (an unset
    switch still renders a log DB source).
    """
    access_log = ir.policies.access_log
    if access_log is None:
        return {}, {}
    url = access_log.database_url or get_deployment().render_log_db_url
    if not url:
        return {}, {}
    config_block: dict = {"logging": {"database": {"url": url}}}
    frontend: dict = {
        "accessLog": {
            "database": {"llm": access_log.llm},
            # AG 1.8 is the first release where the access-log expression
            # language exposes upstreamCalls (one entry per outbound call).
            # These four arrays are the per-attempt facts: which model each
            # try sent, what came back, where it went and why it failed. They
            # land in request_logs.attributes_json and are joined to the
            # request's attempts by correlation_key during usage ingestion.
            "add": {
                "attempt_models": ('upstreamCalls.map(c, c.request.headers["x-slipstream-model"])'),
                "attempt_status": "upstreamCalls.map(c, string(c.response.code))",
                "attempt_targets": "upstreamCalls.map(c, c.target)",
                "attempt_errors": "upstreamCalls.map(c, string(c.error))",
                # Ticket 175: the upstream error body. AG passes an upstream
                # 4xx/5xx response through unchanged, so the downstream body
                # prefix is the upstream error body (ruling 2026-12-15). The
                # ternary keeps successful responses out. It rides the
                # access-log attribute channel only: no new table, no payload
                # switch needed.
                "upstream_error_body": UPSTREAM_ERROR_BODY_EXPRESSION,
            },
        }
    }
    return config_block, frontend


def _tracing_endpoint(raw: str) -> str:
    """Normalize SLIPSTREAM_AG_TRACE_HOST into AG's host:port form.

    The setting is a URL (Docker: http://app:4318) because that is what an
    operator can reason about; AG wants one host:port endpoint and uses its own
    fixed path. A value without a scheme is passed through unchanged.
    """
    value = (raw or "").strip()
    if not value:
        return f"{telemetry.TRACE_HOST}:{telemetry.trace_port()}"
    if "://" in value:
        parts = urlsplit(value)
        value = parts.netloc or parts.path
    return value.rstrip("/")


def _render_tracing() -> dict:
    """Adapter-private OTLP export, emitted only while the adapter receiver runs.

    ADR-028: tracing is not a control-plane policy. The agentgateway adapter owns
    both ends of its own telemetry pipe, so the system only stores normalized
    RequestAttempt facts. E19 pinned the shape: frontendPolicies.tracing, one
    host:port endpoint, OTLP/HTTP, fixed path, and randomSampling as the STRING
    "true" (AG 1.7 defaults to false and silently emits no spans otherwise).
    W10 ticket 37 adds the deployment target and the shared bearer token; the
    header shape (requestHeaderModifier.set map) is the one the pinned binary
    accepts (see the ticket receipt for the --validate-only output).
    """
    if not telemetry.export_enabled():
        return {}
    tracing: dict = {
        "host": _tracing_endpoint(telemetry.trace_host()),
        "protocol": "http",
        "path": telemetry.TRACE_PATH,
        "randomSampling": "true",
    }
    token = telemetry.trace_token()
    if token:
        tracing["policies"] = {
            "requestHeaderModifier": {"set": {"Authorization": f"Bearer {token}"}}
        }
    return {"tracing": tracing}


def _assert_no_duplicate_model_names(models: list[dict]) -> None:
    """E18 不变量：llm.models[] 禁止同名条目（渲染层自检）。

    AG 1.7 validate 对同名多条静默通过且运行时首条独占、其余静默丢弃（60:0，
    无告警）——这是不能依赖的语义，validate 也抓不住，所以用户平台渲染层必须
    把关：发现同名即 ValueError（rollout 记为失败 revision，绝不带病下发）。
    """
    seen: set[str] = set()
    for entry in models:
        name = entry["name"]
        if name in seen:
            raise ValueError(
                f"llm.models[] 出现同名条目 {name!r}：AG 会静默塌缩为首条独占"
                "（E18 实测 60:0 无告警），渲染层拒绝下发；请检查密钥展开命名"
            )
        seen.add(name)


def _render_mcp_endpoint(endpoint, *, stdio_base_url: str = "") -> dict:
    targets: list[dict] = []
    rules: list[str] = []
    for target in endpoint.targets:
        entry: dict = {"name": target.name}
        if target.transport == "http":
            entry["mcp"] = {"host": target.url}
            if target.headers:
                entry["policies"] = {
                    "requestHeaderModifier": {"set": {k: v for k, v in target.headers}}
                }
        elif target.transport == "sse":
            entry["sse"] = {"host": target.url}
            if target.headers:
                entry["policies"] = {
                    "requestHeaderModifier": {"set": {k: v for k, v in target.headers}}
                }
        elif target.transport == "stdio":
            # The model gateway never spawns stdio. It reaches a separate AG
            # process over the private network; secrets stay in that process's
            # own config volume.
            if not stdio_base_url:
                raise ValueError("stdio 上游必须使用独立的 agentgateway 运行环境")
            entry["mcp"] = {"host": stdio_base_url.rstrip("/") + "/mcp/" + target.name}
        else:
            raise ValueError("不支持的 MCP 上游连接方式")
        targets.append(entry)
        # AG authorization rules inspect the upstream's original tool identity;
        # prefixMode only changes the name exposed to MCP clients.
        for tool_name in target.allowed_tools:
            escaped_target = target.name.replace("\\", "\\\\").replace('"', '\\"')
            escaped_tool = tool_name.replace("\\", "\\\\").replace('"', '\\"')
            rules.append(
                f'mcp.tool.target == "{escaped_target}" && mcp.tool.name == "{escaped_tool}"'
            )
    if not rules:
        raise ValueError("公开 MCP 没有选择任何工具")
    return {
        "path": endpoint.path,
        "targets": targets,
        "prefixMode": "conditional",
        "failureMode": "failOpen",
        "policies": {"mcpAuthorization": {"rules": rules}},
    }


def _render_mcp(ir: GatewayIR, *, stdio_base_url: str = "") -> dict | None:
    """Render AG1.8-native public MCPs attached to the shared model gateway."""
    if ir.mcp is None or not ir.mcp.endpoints:
        return None
    mcp: dict = {
        "gateways": ["default"],
        "endpoints": [
            _render_mcp_endpoint(endpoint, stdio_base_url=stdio_base_url)
            for endpoint in ir.mcp.endpoints
        ],
    }
    if ir.mcp.auth_url:
        from urllib.parse import urlsplit

        parsed = urlsplit(ir.mcp.auth_url)
        if parsed.scheme != "http" or not parsed.netloc or not parsed.path:
            raise ValueError("MCP 外部鉴权地址无效")
        # No cache: a shared key disable or role revocation must be observed on
        # the next request. Network failure falls closed by AG default.
        # AG1.8 HTTP extAuthz expects a bare host:port; scheme is not accepted at runtime.
        policy: dict = {"host": parsed.netloc, "failureMode": "deny"}
        http_protocol: dict = {"path": json.dumps(parsed.path)}
        if parsed.query:
            http_protocol["path"] = json.dumps(parsed.path + "?" + parsed.query)
        policy["protocol"] = {"http": http_protocol}
        mcp["policies"] = {"extAuthz": policy}
    return mcp


def render_config(ir: GatewayIR, llm_port: int, *, stdio_base_url: str = "") -> dict:
    """Full config.yaml body for the ADR-024 hybrid shape.

    Client-facing surface: gateways.default.port + llm.gateways (full-form
    gateway shape). Model routing/public names stay on llm.models/virtualModels
    (full-form routes cannot match the request-body model field). Retry is a
    route-level policies[] entry; health/TLS ride on each llm.models[] entry.
    The MCP fragment is absent unless administrators configured enabled public
    MCPs. When present, it attaches to the same default gateway/port.
    Access log keeps config.logging + frontendPolicies.
    """
    config: dict = {
        "gateways": {"default": {"port": llm_port}},
        "llm": {"gateways": "default"},
    }
    mcp_block = _render_mcp(ir, stdio_base_url=stdio_base_url)
    if mcp_block is not None:
        config["mcp"] = mcp_block
    providers: list[dict] = []
    upstream_by_id = {}
    for upstream in ir.upstreams:
        providers.append(_render_provider(upstream))
        upstream_by_id[upstream.id] = upstream
    telemetry.register_upstream_paths((u.id, u.base_url) for u in ir.upstreams)
    # The access log is the only carrier of AG 1.8 upstreamCalls; without it the
    # attempt header would be an outbound leak with no consumer.
    logging_block, frontend_policies = _render_access_log(ir)
    attempt_observability = bool(logging_block)
    # ADR-106: only enabled reminders render (policy_store hands over enabled
    # items or None). Every model entry carries the same chat-only expression;
    # it is composed after that model's own body rewrite expression.
    injection_items = enabled_prompt_injection_items(ir.policies.prompt_injection)
    models: list[dict] = []
    for model in ir.models:
        matched_upstream = upstream_by_id.get(model.upstream_id)
        if matched_upstream is None:
            raise ValueError(f"上游模型 {model.id} 指向未渲染的上游 {model.upstream_id}")
        default_deletes = ir.policies.transforms_defaults.default_response_header_deletes
        models.append(
            _render_model(
                model,
                matched_upstream,
                default_deletes,
                ir.policies.health,
                attempt_observability=attempt_observability,
                injection_items=injection_items,
            )
        )
    if ir.model_aliases:
        raise ValueError("AG 1.7 没有 modelAliases 配置面；请删除模型别名或改用 llm.virtualModels")
    _assert_no_duplicate_model_names(models)
    model_ids = {model.id for model in ir.models}
    virtual_models = _render_virtual_models(ir, model_ids)

    policies: dict = {}
    api_key = _render_api_key_policy(ir)
    if api_key is not None:
        policies["apiKey"] = api_key
    rate_limits = _render_rate_limits(ir)
    if rate_limits:
        policies["localRateLimit"] = rate_limits
    if ir.policies.data_plane_cors is not None:
        cors = _render_cors(ir.policies.data_plane_cors)
        if cors:
            policies["cors"] = cors
    if ir.policies.timeout is not None:
        timeout = {
            key: value
            for key, value in (
                ("requestTimeout", ir.policies.timeout.request_timeout),
                ("backendRequestTimeout", ir.policies.timeout.backend_request_timeout),
                ("responseIdleTimeout", ir.policies.timeout.response_idle_timeout),
            )
            if value
        }
        if timeout:
            policies["timeout"] = timeout
    if ir.policies.guardrails is not None:
        guardrails = _render_guardrails(ir.policies.guardrails)
        if guardrails:
            policies["guardrails"] = guardrails
    transformations = _global_transformations(ir)
    if transformations:
        policies["transformations"] = transformations
    if ir.policies.remote_rate_limit is not None:
        raise ValueError(
            "AG 1.7 的 llm.policies 没有 remoteRateLimit 的安全配置面：拒绝渲染而不是静默丢弃"
        )
    config["llm"]["providers"] = providers
    config["llm"]["models"] = models
    config["llm"]["virtualModels"] = virtual_models
    if policies:
        config["llm"]["policies"] = policies

    route_policies = _render_route_retry(ir)
    if route_policies:
        config["policies"] = route_policies

    frontend_policies.update(_render_tracing())
    # W10 ticket 37: the three agentgateway-owned listeners are deployment
    # facts, always rendered next to the logging block. "off" is a legal value.
    settings = get_settings()
    config_block: dict = {
        "adminAddr": settings.admin_addr,
        "statsAddr": settings.stats_addr,
        "readinessAddr": settings.readiness_addr,
        # AG 1.7 rewrites a config without session.key (YAML) on startup; its
        # file watcher then reloads that rewrite and model resolution breaks
        # with spurious 404s (ag-lab E15). A deterministic key from the
        # deployment secret keeps the file stable across hot reloads.
        "session": {
            "key": hashlib.sha256(
                ("agentgateway-session:" + settings.secret_key).encode("utf-8")
            ).hexdigest()
        },
    }
    config_block.update(logging_block)
    config["config"] = config_block
    if frontend_policies:
        config["frontendPolicies"] = frontend_policies
    return config


def _render_stdio_runtime(ir: GatewayIR) -> dict | None:
    """Separate AG process hosting only native stdio targets.

    This artifact contains stdio env credentials but no LLM providers, model
    keys, client API keys or extAuthz hook. It is written to a different volume
    and reached only from the main AG over an internal Docker network.
    """
    if ir.mcp is None or not ir.mcp.stdio_runtime_targets:
        return None
    endpoints: list[dict] = []
    for target in ir.mcp.stdio_runtime_targets:
        stdio: dict = {"cmd": target.command}
        if target.args:
            stdio["args"] = list(target.args)
        if target.env:
            stdio["env"] = {k: v for k, v in target.env}
        endpoints.append(
            {"path": "/mcp/" + target.name, "targets": [{"name": target.name, "stdio": stdio}]}
        )
    session = hashlib.sha256(
        ("agentgateway-stdio-session:" + get_settings().secret_key).encode("utf-8")
    ).hexdigest()
    return {
        "gateways": {"stdio": {"port": 3750, "bindAddress": "0.0.0.0"}},
        "mcp": {"gateways": ["stdio"], "endpoints": endpoints},
        "config": {"session": {"key": session}},
    }


def render_artifact(
    ir: GatewayIR,
    llm_port: int,
    *,
    stdio_runtime_dir: str = "",
    stdio_runtime_url: str = "",
) -> Artifact:
    """Render main AG artifact and, when needed, the isolated stdio companion.

    The listen port is a deployment fact of the driver (ADR-029 ticket 04).
    A stdio target without a configured separate runtime directory fails closed
    instead of silently spawning inside the model gateway.
    """
    has_stdio = bool(ir.mcp and ir.mcp.stdio_runtime_targets)
    if has_stdio and (not stdio_runtime_dir or not stdio_runtime_url):
        raise ValueError("stdio 上游未配置独立 agentgateway 运行环境")
    content = to_yaml(
        render_config(ir, llm_port, stdio_base_url=stdio_runtime_url if has_stdio else ""),
        header_comments=render_comments(ir),
    )
    companion: Artifact | None = None
    if has_stdio:
        runtime = _render_stdio_runtime(ir)
        assert runtime is not None
        companion = make_artifact(to_yaml(runtime), revision=ir.revision + ":stdio")
    return make_artifact(content, revision=ir.revision, companion=companion)


def render_comments(ir: GatewayIR) -> list[str]:
    """Artifact header comments: constraint notes (no timestamps, byte-stable)."""
    comments = [
        BALANCE_NOTE,
        AUTH_NOTE,
        FAILOVER_NOTE,
        f"transforms: {TRANSFORMS_NOTE}",
    ]
    if ir.policies.retry is not None:
        comments.append(f"retry: {RETRY_NOTE}")
    if enabled_prompt_injection_items(ir.policies.prompt_injection):
        # ADR-106: injection runs after request-body rewrites, chat endpoint only.
        comments.append(
            "prompt injection: each llm.models[] appends enabled reminders to the first "
            "message of each targeted role AFTER request-body rewrites (ADR-106); only "
            "/v1/chat/completions injects"
        )
    if ir.policies.health is not None:
        comments.append(
            "health: every model renders unhealthyExpression + eviction; "
            "expression-only health breaks eviction (E16/E17)"
        )
    for upstream in ir.upstreams:
        if upstream.transforms is not None:
            comments.append(f"transforms present on upstream {upstream.id}")
    return comments
