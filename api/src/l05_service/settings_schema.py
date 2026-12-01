"""Single-source declaration for the editable application settings.

The backend owns every machine-readable fact about a setting: key, group,
label, description, widget kind, default, bounded range, options and the
validation rule that PUT applies. Since W2 the values live in the single
``settings`` row (typed columns) instead of the retired key/value table; this
module maps the public setting keys onto those columns.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal
from urllib.parse import urlsplit

from l01_core.errors import AppError, ErrorCode
from l04_repo.orm import SettingsORM
from l05_service import fx_sync

WidgetKind = Literal["text", "number", "select"]
ValueType = Literal[
    "text", "int", "currency", "url", "internal_url", "admin_url", "api_url", "fx_rules"
]


@dataclass(frozen=True, slots=True)
class SettingOption:
    value: str
    label: str


@dataclass(frozen=True, slots=True)
class SettingField:
    key: str
    label: str
    description: str
    kind: WidgetKind
    value_type: ValueType
    default: str
    unit: str = ""
    min: int | None = None
    max: int | None = None
    options: tuple[SettingOption, ...] = ()


@dataclass(frozen=True, slots=True)
class SettingGroup:
    key: str
    title: str
    description: str
    fields: tuple[SettingField, ...]


_CURRENCY_OPTIONS = (
    SettingOption("USD", "USD 美元"),
    SettingOption("CNY", "CNY 人民币"),
)
_TIMEZONE_OPTIONS = (
    SettingOption("Asia/Shanghai", "Asia/Shanghai（UTC+8）"),
    SettingOption("Asia/Singapore", "Asia/Singapore（UTC+8）"),
    SettingOption("Asia/Tokyo", "Asia/Tokyo（UTC+9）"),
    SettingOption("UTC", "UTC"),
)

SETTING_GROUPS: tuple[SettingGroup, ...] = (
    SettingGroup(
        key="money",
        title="计量与货币",
        description="账本与用量一律按整数 micro 记账；报表币种只影响报表与账单展示。",
        fields=(
            SettingField(
                key="report_currency",
                label="报表币种",
                description="报表与账单的展示币种。账本微单位仍以 USD 为基准记账。",
                kind="select",
                value_type="currency",
                default="USD",
                options=_CURRENCY_OPTIONS,
            ),
        ),
    ),
    SettingGroup(
        key="fx",
        title="汇率来源",
        description=(
            "汇率按「1 单位该币种折合多少美元」记，报表币种切换时经美元中转。"
            "可以手动填写，也可以配置一个接口由后台任务自动获取。"
        ),
        fields=(
            SettingField(
                key="fx_mode",
                label="汇率来源",
                description=(
                    "manual 用手动填写的汇率表；api 由后台任务按接口自动获取"
                    "（取不到时沿用上一次的汇率）。"
                ),
                kind="select",
                value_type="text",
                default="manual",
                options=(
                    SettingOption("manual", "手动填写"),
                    SettingOption("api", "接口自动获取"),
                ),
            ),
            SettingField(
                key="fx_api_url",
                label="汇率接口地址",
                description=(
                    "返回 JSON 的 http(s) 地址，可带查询参数；不能含账号密码或锚点。"
                    "单次请求，超时按取不到处理。"
                ),
                kind="text",
                value_type="api_url",
                default="",
            ),
            SettingField(
                key="fx_extract_mode",
                label="取值方式",
                description="field 按字段路径（如 rates.CNY）；regex 按正则（取第一个捕获组）。",
                kind="select",
                value_type="text",
                default="field",
                options=(
                    SettingOption("field", "按字段路径"),
                    SettingOption("regex", "按正则"),
                ),
            ),
            SettingField(
                key="fx_rules_json",
                label="取值规则",
                description=(
                    '每个币种一条规则的 JSON，例如 {"CNY": "rates.CNY"}。'
                    "规则最长 200 个字符；正则不接受嵌套量词，匹配超时按取不到处理。"
                ),
                kind="text",
                value_type="fx_rules",
                default="{}",
            ),
        ),
    ),
    SettingGroup(
        key="time",
        title="时区与时间",
        description="入库时间统一毫秒 epoch；这里只决定界面与报表的渲染时区。",
        fields=(
            SettingField(
                key="timezone",
                label="展示时区",
                description="影响报表日期切分与时间展示，不改变入库时间戳。",
                kind="select",
                value_type="text",
                default="Asia/Shanghai",
                options=_TIMEZONE_OPTIONS,
            ),
        ),
    ),
    SettingGroup(
        key="logs",
        title="日志与留存",
        description="请求日志、审计与原始附件的保留周期；超期数据按天滚动清理。",
        fields=(
            SettingField(
                key="log_retention_days",
                label="请求日志保留",
                description="用量事件附件与尝试链的保留天数。",
                kind="number",
                value_type="int",
                default="30",
                unit="天",
                min=1,
                max=365,
            ),
            SettingField(
                key="audit_retention_days",
                label="审计日志保留",
                description="审计日志的保留天数，由每日清理任务执行。",
                kind="number",
                value_type="int",
                default="180",
                unit="天",
                min=1,
                max=3650,
            ),
            SettingField(
                key="payload_logging",
                label="请求正文记录",
                description=(
                    "ADR-021：请求日志是否保存 prompt/补全正文。metadata 只存元数据"
                    "（默认，隐私与磁盘的保守选择）；full 额外存正文，随保留周期一并清理，"
                    "开启时注意存储与敏感信息风险。"
                ),
                kind="select",
                value_type="text",
                default="metadata",
                options=(
                    SettingOption("metadata", "metadata（仅元数据，不存正文）"),
                    SettingOption("full", "full（连同正文一起存）"),
                ),
            ),
        ),
    ),
    SettingGroup(
        key="jobs",
        title="后台任务",
        description="日志回流、冷却重渲染与用量清理的周期；设备性能不足时调高，保存后下一轮生效。",
        fields=(
            SettingField(
                key="job_interval_seconds",
                label="周期任务间隔",
                description=(
                    "使用日志回流、冷却到期重新下发和已删除模型用量清理共用的间隔。"
                    "默认 10 秒；设备扛不住时调高，最大 300 秒。"
                ),
                kind="number",
                value_type="int",
                default="10",
                unit="秒",
                min=5,
                max=300,
            ),
        ),
    ),
    SettingGroup(
        key="config",
        title="配置版本",
        description="配置版本表的保留策略；超限后清空完整内容，只留摘要。",
        fields=(
            SettingField(
                key="revision_keep_full",
                label="保留完整内容的版本数",
                description="配置版本超过这个条数后，旧版本只保留摘要，不再保留完整渲染内容。",
                kind="number",
                value_type="int",
                default="200",
                unit="条",
                min=1,
                max=10000,
            ),
        ),
    ),
    SettingGroup(
        key="connection",
        title="连接地址",
        description=(
            "公开接入、内网接入与网关管理接口的基址；公开地址留空时前端跟随"
            "浏览器当前 host + 3600 端口。"
        ),
        fields=(
            SettingField(
                key="gateway_base_url",
                label="网关公开接入地址",
                description=(
                    "留空 = 自动取浏览器当前 host + 3600；必须 http(s) 且带主机名，"
                    "不能含账号密码/查询参数/锚点。这里只填基址（可带路径前缀），"
                    "系统自动拼 /v1；不能以 /v1、/api 或完整端点结尾。"
                ),
                kind="text",
                value_type="url",
                default="",
            ),
            SettingField(
                key="gateway_internal_url",
                label="网关内网接入地址",
                description=(
                    "用户平台后端发起模型测试、模型试验、上游模型测试时拨的接入基址；"
                    "留空 = 回退公开接入地址，再回退部署内部网关地址"
                    "（data_plane_base_url），最后回退本机适配器端口。"
                    "这里只填基址（可带路径前缀），系统自动拼 /v1；不能以 /v1、/api "
                    "或完整端点结尾。"
                ),
                kind="text",
                value_type="internal_url",
                default="",
            ),
            SettingField(
                key="gateway_admin_url",
                label="网关管理接口地址",
                description=(
                    "用户平台探活、下发确认时拨的管理接口基址；留空 = 使用部署管理地址，"
                    "再回退到具体可拨号的绑定地址，最后用本机 127.0.0.1:15000。"
                    "这里只填基址（可带路径前缀），系统自动拼 /api；不能以 /v1、/api "
                    "或完整端点结尾。它是拨号地址，不是网关的监听绑定地址，永不回退公开接入地址。"
                ),
                kind="text",
                value_type="admin_url",
                default="",
            ),
        ),
    ),
)

SETTING_FIELDS: dict[str, SettingField] = {
    field.key: field for group in SETTING_GROUPS for field in group.fields
}

#: Public setting key -> typed column on the single settings row.
SETTING_COLUMNS: dict[str, str] = {
    "report_currency": "report_currency",
    "timezone": "timezone",
    "job_interval_seconds": "job_interval_seconds",
    "log_retention_days": "log_retention_days",
    "audit_retention_days": "audit_retention_days",
    "payload_logging": "payload_logging",
    "revision_keep_full": "revision_keep_full",
    "gateway_base_url": "gateway_base_url",
    "gateway_internal_url": "gateway_internal_url",
    "gateway_admin_url": "gateway_admin_url",
    "fx_mode": "fx_mode",
    "fx_api_url": "fx_api_url",
    "fx_extract_mode": "fx_extract_mode",
    "fx_rules_json": "fx_rules_json",
}

#: Settings that belong to the ops section (bump ops_version on write).
OPS_SETTING_KEYS = frozenset(SETTING_COLUMNS)

#: Connection addresses never enter the rendered gateway config: saving one must
#: not create a config revision nor trigger a rollout (W10 tickets 01/03).
ADDRESS_SETTING_KEYS = frozenset({"gateway_base_url", "gateway_internal_url", "gateway_admin_url"})


def default_text(key: str) -> str:
    """Display fallback for a setting that still holds its default."""
    return SETTING_FIELDS[key].default


def read_setting(row: SettingsORM, key: str) -> str:
    """Typed column rendered as the display/storage string of the schema."""
    value = getattr(row, SETTING_COLUMNS[key])
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def write_setting(row: SettingsORM, key: str, text: str) -> None:
    """Apply one already-validated value to its typed column."""
    field = SETTING_FIELDS[key]
    setattr(row, SETTING_COLUMNS[key], int(text) if field.value_type == "int" else text)


def wire_groups() -> list[dict[str, Any]]:
    """The machine-readable schema shape served by GET /api/v1/settings/schema."""
    return [
        {
            "key": group.key,
            "title": group.title,
            "description": group.description,
            "fields": [
                {
                    "key": field.key,
                    "label": field.label,
                    "description": field.description,
                    "kind": field.kind,
                    "default": field.default,
                    "unit": field.unit,
                    "min": field.min,
                    "max": field.max,
                    "options": [
                        {"value": option.value, "label": option.label} for option in field.options
                    ],
                }
                for field in group.fields
            ],
        }
        for group in SETTING_GROUPS
    ]


def _validate_base_url(key: str, text: str) -> str:
    """Public Base URL: http(s) + hostname, no credentials/query/fragment; empty = auto."""
    stripped = text.strip()
    if not stripped:
        return ""
    if any(ch.isspace() for ch in stripped):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 必须是带主机名的 http(s) 绝对地址",
            details={"key": key, "value": text},
        )
    try:
        parsed = urlsplit(stripped)
        port = parsed.port
    except ValueError:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 必须是带主机名的 http(s) 绝对地址",
            details={"key": key, "value": text},
        ) from None
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 必须是带主机名的 http(s) 绝对地址",
            details={"key": key, "value": text},
        )
    if port is not None and not 1 <= port <= 65535:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 的端口不在 1-65535 范围内",
            details={"key": key, "value": text},
        )
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 不能包含账号密码、查询参数或锚点",
            details={"key": key, "value": text},
        )
    return stripped.rstrip("/")


#: Full management/data-plane endpoints that must never be stored as a base.
#: A reverse proxy may mount the gateway under a prefix, so a path that merely
#: *ends* with one of these is refused too (e.g. /gateway/api/runtime).
_FORBIDDEN_ENDPOINT_SUFFIXES = (
    "/v1/chat/completions",
    "/v1/models",
    "/v1/embeddings",
    "/api/runtime",
    "/api/config/effective",
)


def _validate_dial_base_url(key: str, text: str, *, system_path: str) -> str:
    """A dial base the system appends system_path to, never an endpoint.

    A path ending in /v1 or /api (or a full endpoint) would produce
    /v1/v1 or /api/api. Saves only check shape; no connectivity/DNS check
    happens here.
    """
    stripped = _validate_base_url(key, text)
    if not stripped:
        return ""
    path = urlsplit(stripped).path.rstrip("/").lower()
    segments = [segment for segment in path.split("/") if segment]
    if segments and segments[-1] in ("v1", "api"):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 只填基址，不能以 /v1 或 /api 结尾；系统会自动拼接 {system_path}",
            details={"key": key, "value": text},
        )
    if any(path == suffix or path.endswith(suffix) for suffix in _FORBIDDEN_ENDPOINT_SUFFIXES):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 只填基址，不能包含完整端点；去掉 /v1/... 或 /api/... 后重试",
            details={"key": key, "value": text},
        )
    return stripped


def _validate_admin_base_url(key: str, text: str) -> str:
    return _validate_dial_base_url(key, text, system_path="/api")


def _validate_internal_base_url(key: str, text: str) -> str:
    return _validate_dial_base_url(key, text, system_path="/v1")


def _validate_api_url(key: str, text: str) -> str:
    """A fetched JSON endpoint: absolute http(s), credentials and fragment refused.

    Unlike the public base URL this one MAY carry a query string — rate feeds
    commonly put the key there — but never an inline username/password, which
    would end up in the settings payload.
    """
    stripped = text.strip()
    if not stripped:
        return ""
    if any(ch.isspace() for ch in stripped):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 必须是带主机名的 http(s) 绝对地址",
            details={"key": key, "value": text},
        )
    try:
        parsed = urlsplit(stripped)
        port = parsed.port
    except ValueError:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 必须是带主机名的 http(s) 绝对地址",
            details={"key": key, "value": text},
        ) from None
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 必须是带主机名的 http(s) 绝对地址",
            details={"key": key, "value": text},
        )
    if port is not None and not 1 <= port <= 65535:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 的端口不在 1-65535 范围内",
            details={"key": key, "value": text},
        )
    if parsed.username or parsed.password or parsed.fragment:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 不能包含账号密码或锚点",
            details={"key": key, "value": text},
        )
    return stripped


def _validate_fx_rules(key: str, text: str) -> str:
    """Structural rule check; the regex-vs-field half runs with the mode next to it."""
    return fx_sync.validate_rules_text(text, "field")


def coerce_setting(key: str, value: Any) -> str:
    """Validate one incoming value; returns the string written to its column."""
    field = SETTING_FIELDS.get(key)
    if field is None:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"未知的设置项：{key}",
            details={"key": key},
        )
    if field.value_type != "int" and not isinstance(value, str):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 必须是字符串",
            details={"key": key, "value": value},
        )
    text = value if isinstance(value, str) else str(value)
    if field.value_type == "int":
        try:
            number = int(text.strip())
        except (TypeError, ValueError):
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"{key} 必须是整数",
                details={"key": key, "value": value},
            ) from None
        if field.min is not None and number < field.min:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"{key} 不能小于 {field.min}",
                details={"key": key, "value": value},
            )
        if field.max is not None and number > field.max:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"{key} 不能大于 {field.max}",
                details={"key": key, "value": value},
            )
        return str(number)
    if field.value_type == "currency":
        upper = text.strip().upper()
        allowed = tuple(option.value for option in field.options)
        if upper not in allowed:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"{key} 只能选 {allowed}",
                details={"key": key, "value": value},
            )
        return upper
    if field.value_type == "url":
        # W10 票 03：公开接入地址与内网/管理地址共用基址规则；系统拼 /v1。
        return _validate_dial_base_url(key, text, system_path="/v1")
    if field.value_type == "internal_url":
        return _validate_internal_base_url(key, text)
    if field.value_type == "admin_url":
        return _validate_admin_base_url(key, text)
    if field.value_type == "api_url":
        return _validate_api_url(key, text)
    if field.value_type == "fx_rules":
        return _validate_fx_rules(key, text)
    stripped = text.strip()
    if field.kind == "select":
        allowed = tuple(option.value for option in field.options)
        if stripped not in allowed:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"{key} 只能选 {allowed}",
                details={"key": key, "value": value},
            )
        return stripped
    if not stripped:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 不能为空",
            details={"key": key, "value": value},
        )
    return stripped
