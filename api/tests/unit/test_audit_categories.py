"""票 129：审计分类词表必须覆盖代码里实际写出的 entity_type。

分类由 entity_type 聚合（`l05_service/audit.py` 的 CATEGORIES）；新增一个
entity_type 却忘了登记，它只会出现在「其他」分类里，筛选时就静默丢了。这条
用例扫源码里的 entity_type 字面量逐一对账，漏登记直接失败。
"""

from __future__ import annotations

import re
from pathlib import Path

from l05_service.audit import CATEGORIES, CATEGORY_OF_ENTITY_TYPE, category_of

SRC = Path(__file__).resolve().parents[2] / "src"
LITERAL = re.compile(r'entity_type="([a-z_]+)"')


def _entity_types_in_source() -> set[str]:
    found: set[str] = set()
    for path in SRC.rglob("*.py"):
        for match in LITERAL.finditer(path.read_text(encoding="utf-8")):
            found.add(match.group(1))
    return found


def test_every_entity_type_written_in_source_has_a_category() -> None:
    written = _entity_types_in_source()
    assert written, "扫描不到任何 entity_type 字面量——检查本用例的扫描路径"
    missing = sorted(written - set(CATEGORY_OF_ENTITY_TYPE))
    assert missing == [], f"这些 entity_type 没有登记分类：{missing}"


def test_categories_do_not_overlap_and_other_is_the_fallback() -> None:
    seen: set[str] = set()
    for category, entity_types in CATEGORIES.items():
        assert entity_types, category
        for entity_type in entity_types:
            assert entity_type not in seen, f"{entity_type} 同时属于两个分类"
            seen.add(entity_type)
    assert category_of("something_new") == "other"
    assert category_of("") == "other"
