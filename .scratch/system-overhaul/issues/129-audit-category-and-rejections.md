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
- [x] 3700 实测：被拒保存后审计页能看到 `config_rejected` 行、按「配置下发」能筛出它

Status: resolved（2026-12-11）

## 回执（2026-12-11）

- 提交：`5d03513 w14(audits): 审计记录分类与筛选，被拒保存单开一条（票 129）`、`9bfc582 fix(ui): 审计分类下拉补「全部分类」选项，选中态不再空白`。
- 3700（部署 `4afdb0a`）实测：`GET /api/v1/audit-logs/filter-counts` 返回 `{"__all__":237,"channel":85,"model":139,"key":12,"user":0,"availability":0,"config":1,"other":0}`；对 qianxin 写坏 CEL（`has(request.headers["x-extra"])`）→ 422 + `details.errors` 带 AG 原文，transforms 未落库（9 头/0 参数），`config_state` 仍 `ok`、`last_apply_confirmed=true`、最新 active 版本未增（ADR-059）。审计页出现 1 行 `config_rejected`（分类「配置下发」），按「配置下发」筛选只剩该行；下拉选项带计数、0 项灰显。
- 一处口径：上游没有任何模型条目时（如 zai），参数表达式不会渲染进 `llm.models[]`，AG `--validate-only` 自然查不出坏 CEL，保存会被接受 —— 内容在渲染期才有地方出错，属 v1 已知边界（未立票）。
- 截图：`.scratch/shots/audits-category.png`、`.scratch/shots/audits-config-rejected.png`。
