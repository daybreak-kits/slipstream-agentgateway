"""自由文本的脱敏与截断（票 175）。

上游错误响应体常回显请求片段（鉴权头、密钥、口令），落库前必须先脱敏；
8 KB 是票面裁定的截断上限，按 UTF-8 字节算，落点保持在字符边界上。

只做两件机械事：按已知形状遮住凭据的值，按字节上限砍尾。判断「哪些文字算敏感」
不在这一层，词表之外的业务数据原样保留。
"""

from __future__ import annotations

import re

#: 替换后的占位符；保留字段名，让读到的人知道这里本来有一个值。
REDACTED = "***"

#: 票 175 裁定的错误体截断上限（UTF-8 字节）。
MAX_ERROR_BODY_BYTES = 8 * 1024

_BEARER = re.compile(r"(?i)\b(bearer\s+)[A-Za-z0-9._~+/=-]{6,}")

#: 供应商密钥的常见形状（sk-、sk-proj- 等前缀），整串遮掉而不是留尾巴。
_KEY_TOKEN = re.compile(r"\bsk-[A-Za-z0-9._-]{6,}")

#: 名值对形状：authorization / api_key / password / secret / token 的值。
_NAMED_SECRET = re.compile(
    r"(?i)(\b(?:authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|password|"
    r"secret|client[_-]?secret)\b\"?\s*[:=]\s*\"?)"
    r"([^\s\",}]+)"
)


def redact_secrets(text: str) -> str:
    """按已知形状遮住凭据的值；其余文字一个字不动。"""
    if not text:
        return text
    masked = _BEARER.sub(lambda m: m.group(1) + REDACTED, text)
    masked = _KEY_TOKEN.sub(REDACTED, masked)
    return _NAMED_SECRET.sub(lambda m: m.group(1) + REDACTED, masked)


def truncate_utf8(text: str, limit: int = MAX_ERROR_BODY_BYTES) -> str:
    """按 UTF-8 字节数砍尾，落点回到字符边界上（不会切出半个汉字）。"""
    encoded = text.encode("utf-8")
    if len(encoded) <= limit:
        return text
    return encoded[:limit].decode("utf-8", "ignore")


def redacted_body_prefix(text: str, limit: int = MAX_ERROR_BODY_BYTES) -> str:
    """落库前的固定两步：先脱敏再截断。

    顺序不能反：先截断会把跨在落点上的凭据切成半截，脱敏规则就认不出它了。
    """
    return truncate_utf8(redact_secrets(text), limit)
