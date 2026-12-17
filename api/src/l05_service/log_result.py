"""日志结果分类（ADR-053）：一次请求为什么失败，只有三种互斥的根因。

规则只有这一处：一个纯函数，输入请求自己的状态码与报错原文，加上各次尝试的
状态码、错误类型与报错原文，输出空串或 timeout / client_abort / upstream_error。

顺序照 ADR-053 与交底 §9.1：

1. 有一次尝试超时，就是超时。连接超时与响应超时归同一类，尝试链保留原文。
2. 否则有一次尝试被上游拒绝或报错，就是上游错误。对不上已知样例的失败也归
   这里，原文一并带出（LogResult.unmatched_error），回填脚本按它打印分布，
   基座网关改了措辞时能看出是哪些原文。
3. 否则请求没有最终响应（状态码是 0）且报错原文说调用方提前走了，就是客户端
   断开。
4. 其余不归类：成功的请求，以及 4xx 这类调用方自己造成的错，仍按响应状态筛。

请求自己那一行的状态码与报错原文按同样的口径参与判定，交底 §9.1 第 2 步末尾
说过：没有尝试记录的旧数据只看请求自己的状态码与报错原文。两处口径不同：

- 请求自己的 4xx 是调用方造成的错，不归类（但尝试链里的 4xx 是上游拒绝，归
  上游错误）。
- 请求自己 5xx 没有尝试记录时算上游错误；状态码是 504 时算超时。

客户端断开必须命中已知原文。TCP 请求本来就没有状态码，而系统层认不出协议
（UsageEvent 与网关用量事件都不携带基座网关的 protocol 属性），把「没有状态码」
直接当成客户端断开会把 TCP 请求整体分错；票 101 的回执把这一条交给维护者裁定。

入库时算好（l05_service.usage_ingest），历史行由 scripts/backfill_log_result_kind.py
回填。分类的输入永远是「请求自己的状态码与报错原文」加上「request_attempts 里
该关联键的尝试事实」，入库与回填用同一份输入，所以重跑回填不会改掉刚入库的行。
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

#: 结果分类的三个取值（存进 gateway_usage_events.result_kind）。
RESULT_TIMEOUT = "timeout"
RESULT_CLIENT_ABORT = "client_abort"
RESULT_UPSTREAM_ERROR = "upstream_error"

#: 存下来的全部分类值；空串表示「不归类」。
RESULT_KINDS = (RESULT_TIMEOUT, RESULT_CLIENT_ABORT, RESULT_UPSTREAM_ERROR)

#: 超时样例（错误类型）：基座网关与遥测 span 的取值。
TIMEOUT_ERROR_TYPES = frozenset({"upstream_timeout", "timeout"})

#: 超时样例（报错原文里的关键字，大小写不敏感的子串）。
TIMEOUT_TEXT_MARKERS = (
    "deadline has elapsed",
    "deadline exceeded",
    "timed out",
    "timeout",
)

#: 客户端断开的报错原文：基座网关 1.8 写前一句，1.7 写后一句。
CLIENT_ABORT_TEXT_MARKERS = (
    "client disconnected before response",
    "request did not complete",
)


@dataclass(frozen=True, slots=True)
class AttemptFacts:
    """一次尝试的失败事实；与来源无关，入库与回填用同一个形状。"""

    status_code: int | None = None
    error_type: str = ""
    error_message: str = ""
    outcome: str = ""


@dataclass(frozen=True, slots=True)
class LogResult:
    """分类结果，外加命中不了任何样例的报错原文。

    unmatched_error 只在上游错误这一类里有值：它就是「对不上已知样例、只能靠
    第 2 步兜底」的那段原文，回填脚本按它统计分布。
    """

    kind: str = ""
    unmatched_error: str = ""


def _text_hits(text: str, markers: Sequence[str]) -> bool:
    """原文里有没有命中样例（大小写不敏感的子串）。"""
    lowered = (text or "").lower()
    return bool(lowered) and any(marker in lowered for marker in markers)


def _is_timeout(fact: AttemptFacts) -> bool:
    """这次尝试是不是超时。"""
    if fact.status_code == 504:
        return True
    if (fact.error_type or "").lower() in TIMEOUT_ERROR_TYPES:
        return True
    return _text_hits(fact.error_message, TIMEOUT_TEXT_MARKERS)


def _is_client_abort_text(text: str) -> bool:
    """这段原文说的是不是调用方提前断开。"""
    return _text_hits(text, CLIENT_ABORT_TEXT_MARKERS)


def _is_known_sample(text: str) -> bool:
    """这段原文命中了已知样例（超时或客户端断开）。"""
    return _text_hits(text, TIMEOUT_TEXT_MARKERS) or _is_client_abort_text(text)


def attempt_failed(*, outcome: str, status_code: int | None, error_message: str) -> bool:
    """这次尝试被上游拒绝或报错了吗（票 192 的唯一判定）。

    只有客户端断开原文的尝试不算上游失败：适配层看到有报错原文就把 outcome
    记成 error，但那说的是调用方走了，不是上游拒绝。结果分类（本模块）与
    「上次失败」（l05_service.attempts）都调用这一处，不再各判一次。
    """
    if status_code is not None and status_code >= 400:
        return True
    message = (error_message or "").strip()
    if not message:
        return (outcome or "").lower() == "error"
    return not _is_client_abort_text(message)


def _request_failed(http_status: int) -> bool:
    """请求自己失败了吗（服务侧失败，而不是调用方自己造成的错）。

    没有最终响应（状态码 0）与 5xx 是服务侧失败；4xx 是调用方自己的错，2xx 是
    成功。请求自己的状态码与报错原文只在前两种情况下参与分类。
    """
    return http_status == 0 or http_status >= 500


def classify_log_result(
    *,
    http_status: int,
    error: str = "",
    attempts: Sequence[AttemptFacts] = (),
) -> LogResult:
    """按根因给一次请求归类；纯函数，同样的输入永远得到同样的分类。"""
    facts = tuple(attempts)
    request_text = (error or "").strip()
    attempt_texts = [(fact.error_message or "").strip() for fact in facts]
    failed_request = _request_failed(http_status)

    # 1) 超时优先：一次尝试超时就是超时；请求自己是 504 也算。
    if http_status == 504 or any(_is_timeout(fact) for fact in facts):
        return LogResult(RESULT_TIMEOUT)
    if failed_request and _text_hits(request_text, TIMEOUT_TEXT_MARKERS):
        return LogResult(RESULT_TIMEOUT)

    # 2) 上游错误：有一次尝试被上游拒绝或报错；对不上的原文也归这里。
    #    请求自己的失败（没有最终响应或 5xx）同样按这个口径兜底。
    unmatched = [
        text
        for text in ([request_text] if failed_request and request_text else []) + attempt_texts
        if text and not _is_known_sample(text)
    ]
    if (
        any(
            attempt_failed(
                status_code=fact.status_code,
                error_message=fact.error_message,
                outcome=fact.outcome,
            )
            for fact in facts
        )
        or unmatched
        or http_status >= 500
    ):
        return LogResult(RESULT_UPSTREAM_ERROR, unmatched[0] if unmatched else "")

    # 3) 客户端断开：请求没有最终响应，原文说调用方提前走了。
    if http_status == 0 and any(
        _is_client_abort_text(text) for text in attempt_texts + [request_text]
    ):
        return LogResult(RESULT_CLIENT_ABORT)

    # 4) 其余不归类（成功的请求、4xx 这类调用方自己的错）。
    return LogResult()
