"""票 190：缓存命中率只有一处实现（含 cache_write、四舍五入半进）。

平局用例钉住 half-up：input=16、read=1 → 6.25% → 6.3（Python round() 会给 6.2）；
cache 列包含 read + write；分母按 GLOSSARY 的 containment 规则（input 已含缓存时
分母就是 input，否则 input + cache）。
"""

from __future__ import annotations

from l04_repo.orm import GatewayUsageEventORM
from l05_service.log_facts import cache_ratio


def _row(input_tokens: int, cache_read: int, cache_write: int = 0) -> GatewayUsageEventORM:
    return GatewayUsageEventORM(
        event_id="evt_ratio",
        input_tokens=input_tokens,
        cache_read_tokens=cache_read,
        cache_write_tokens=cache_write,
    )


def test_half_up_at_a_tie_where_bankers_rounding_would_lose() -> None:
    # 1/16 = 6.25%；half-up = 6.3，Python round() 会得到 6.2。
    assert cache_ratio(_row(16, 1)) == 6.3
    # 1/400 = 0.25%；half-up = 0.3，round() 得到 0.2。
    assert cache_ratio(_row(400, 1)) == 0.3


def test_cache_write_counts_toward_the_numerator() -> None:
    # 250 read + 50 write / 1000 input = 30.0%（旧实现只看 read，给 25.0）。
    assert cache_ratio(_row(1000, 250, 50)) == 30.0
    # 只有 write 也是缓存命中。
    assert cache_ratio(_row(10, 0, 5)) == 50.0


def test_the_denominator_follows_the_containment_rule() -> None:
    # 厂商把缓存与输入并列上报（cache > input）：input 视为净输入，分母 = input + cache。
    assert cache_ratio(_row(6, 10, 2)) == 66.7
    # input 已含缓存：分母就是 input，不重复计缓存。
    assert cache_ratio(_row(1000, 250, 50)) == 30.0


def test_no_cache_is_none() -> None:
    assert cache_ratio(_row(10, 0, 0)) is None
    assert cache_ratio(_row(0, 0, 0)) is None
    # 只有缓存、没有 input：分母 = cache，命中率 100%。
    assert cache_ratio(_row(0, 5, 0)) == 100.0
