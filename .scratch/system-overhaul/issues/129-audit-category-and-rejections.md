# 129: 审计记录分类、可筛选、被拒保存单开一条

**What to build:** 审计页过去只有操作者与动作两个筛选，动作词表是一堆没有统一前缀的动词，用户在噪音里定位「谁动了某渠道的密钥」只能翻页；校验拒绝（ADR-059 之后是 422）完全不进审计。本票给审计行加派生分类、加分类筛选与命中数，并把每次被拒的保存单开一条审计。

## 分类口径

不新增表列，按现有 `entity_type` 聚合（`api/src/l05_service/audit.py`）：

| 分类 | 值 | entity_type |
|---|---|---|
| 上游渠道 | `channel` | upstream |
| 模型 | `model` | upstream_model、public_model |
| 密钥 | `key` | api_key |
| 用户 | `user` | user |
| 可用性 | `availability` | availability_rule |
| 配置下发 | `config` | config |
| 其他 | `other` | 未登记的实体类型 |

分类是读时派生，旧数据显示即带分类；新增实体类型必须同时登记，`api/tests/unit/test_audit_categories.py` 扫 `api/src` 的 `entity_type="..."` 字面量与分类表对账，漏登记即失败。

## 落地

- 契约：`AuditLogOut.category`（`api/src/l06_api/list_models.py`），生成物已同步。
- 列表：`GET /api/v1/audit-logs` 新增 `category` 参数，未知值 422（消息列出可选值）；`GET /api/v1/audit-logs/filter-counts` 按分类返回命中数（零也返回，`__all__` 是无分类条件的总数），口径同 ADR-053 / 规范 6.7。
- 被拒保存：`api/src/l05_service/rollout.py` 的 `_record_rejection`，`action="config_rejected"`、`entity_type="config"`、`entity_id` 是候选版本号，detail 存网关原文 `errors`、触发入口与原因。独立会话写入，写失败只记日志、不影响 422。
- 前端：`web/src/pages/audits.tsx` 分类下拉带命中数、新增「分类」列与筛选标签；请求层 `web/src/lib/control-plane/operations/audits.ts` 增 `filterCounts`。

## 验收

- [x] 后端：`test_list_contract.py`（category 过滤、未知 422、filter-counts 计数）、`test_apply_failure_details.py::test_rejected_save_leaves_an_audit_row`（422 不变、审计行齐全、不产生版本）、`test_audit_categories.py`（对账、不重叠、other 兜底）
- [x] 前端：`list-pages-layout.test.ts` 分类用例；tsc 0 错；vitest 通过；check-ui-foundation 166/166；terminology PASS
- [ ] 3700 实测：被拒保存后审计页能看到 `config_rejected` 行、按「配置下发」能筛出它

Status: in progress（第 3 项待部署后补）
