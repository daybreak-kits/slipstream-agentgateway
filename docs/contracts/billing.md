# 计费：上游成本与下游收费是两本账

- 状态：定稿（2026-11-17 用户裁定：运营成本与用户开销必须分开）
- 关联：ADR-005（不做影子对账）、ADR-007（预付余额）、ADR-010（P0 实测）

## 1. 一句话

**一个请求产生两条互不影响的金额记录**：我们付给厂商的**成本**，和从用户余额扣的**收费**。两本账各有自己的价格来源与报表口径：成本按上游模型行的价目，收费按公开模型派生价；金额分别落在用量事件的 `cost_*` 与 `charge_*` 列，绝不合并计算。

## 2. 为什么必须分开

| | 成本（Cost） | 收费（Charge） |
|---|---|---|
| 谁付给谁 | 我们 → 厂商 | 用户 → 我们 |
| 依据 | 上游模型行价目 | 公开模型派生价 |
| 变动原因 | 厂商调价、模型变价 | 促销、倍率调整、客户协议价 |
| 用途 | 运营成本、毛利分析 | 扣余额、欠费停机 |
| 能否为零 | 可以（赠送、内部额度） | 可以（免费模型） |

合并成一列会导致三个问题：改价时历史毛利算错、无法回答「这个用户赚不赚钱」、无法解释「为什么扣了他 3 毛而我只花了 2 毛」。

## 3. 数据链路

```
AG request_logs（请求级事实：tokens、实际模型、状态）
      │  增量拉取（游标 started_at + id，幂等）
      ▼
gateway_usage_events（不可变事实，event_id 唯一）
      ├──> 成本列：按上游模型行的价目算钱
      └──> 收费列：按公开模型成员的售价算钱
               └──> ledger_entries（扣用户余额）
毛利 = 收费金额 - 成本金额（报表查询时即时聚合）
```

> W10 数据层重设计（ADR-033，票 42）：`cost_entries`、`charge_entries`、`cost_daily`、
> `user_daily`、`fx_snapshots` 都已不存在。成本与收费是用量事件上的列；按天汇总改为
> 查询时即时计算（与 ADR-022 一致）。`gateway_usage_events` 对公开模型/上游模型只做
> 逻辑引用（不是外键），删除配置行不级联删历史事件；历史事件由后台任务分批清理。

## 4. 表结构

### 4.1 价目在上游模型行上

`upstream_models` 一行同时带五个整数价目列和倍率（`api/src/l04_repo/orm.py` 第 81 行起）：

- `cost_input_per_1m_micro`、`cost_output_per_1m_micro`、`cache_read_per_1m_micro`、`cache_write_per_1m_micro`
- `markup_bp`：整数万分比，`12000` = 1.2 倍
- 单价单位：**每 1M tokens 的百万分之一币**（整数）；`NULL` 表示未定价，不是 0

公开模型行（`public_models`，`orm.py` 第 116 至 137 行）**没有价格列**。公开模型的售价不是一张独立价目表，而是由 `pricing` 按成员的上游价目与倍率实时派生；改价改的是上游模型行，不新增价格版本行。

### 4.2 结果与账本

`gateway_usage_events`（`orm.py` 第 394 行起）同时承载成本与收费：

- 成本：`cost_status(ok|unpriced)`、`cost_amount_micro`、`cost_currency`
- 收费：`charge_status(ok|unpriced|free)`、`charge_amount_micro`、`charge_currency`、`charge_user_id`
- 归属：`upstream_model_id`、`public_model_id` 是逻辑引用；`request_upstream_model`、`upstream_model`、`public_model` 留展示名快照
- 计费时间：`billed_at_ms`（只处理并写一次）

`ledger_entries`（`orm.py` 第 542 行）不变：`id, user_id, kind(charge|topup|refund|adjust), delta_micro, balance_after_micro, currency, ref_type, ref_id, note, created_by, created_at`。

### 4.3 报表币种与汇率

在 `settings` 行里（`orm.py` 第 362 行起）：`report_currency`（默认 `USD`）、`fx_mode`、`fx_api_url`、`fx_extract_mode`、`fx_rules_json`、`fx_rates_json`。没有 `fx_snapshots` 表。

## 5. 金额规则

1. **一律整数微单位**（micro = 1e-6 币），数据库 `INTEGER`；**禁止 float / 禁止 FLOAT 列**。
2. 每条金额记录必须带 `currency`；不同币种不直接相加。
3. 报表币种默认 USD；`fx_rates_json` 里每种货币一条，`rate_micro` 是「1 单位该货币折合多少 micro-USD」。折算到报表币种 X 的系数是 `rate_micro(X) * 1e6 / rate_micro(R)`（R 是报表币种，`rate_micro` 均以 micro-USD 计）；缺汇率时回 `fx_missing`，不猜 0。汇率可手工维护，也可由后台任务从接口同步。
4. 用量事件在计费时把成本/收费金额快照到列里；**改价不重算历史**，补价/重算只补差额，不重复写用量事件。
5. 单请求四舍五入到微单位；**聚合在取整之后**，避免单请求多次取整累积误差。
6. **未定价不写 0**：缺价目时记 `cost_status=unpriced` 或 `charge_status=unpriced`、金额 `NULL`，进入「待补价」；不允许静默记 0（那等于白送）。价格明确为 0 的免费模型记 `charge_status=free`，不扣余额。

## 6. 计费口径

- 只对 `http_status = 200` 且 `total_tokens ≥ 0` 的请求计费；失败请求成本记 0 但要保留 token 数（厂商是否收费以账单为准，月末对账修正）。
- 缓存命中：AG 日志能否区分 `cache_read` / `cache_write` 尚未证实（E6 只确认 input/output/total），阶段 B 核对完整 26 列；取不到时按「全部计为 input」保守计算，并在报表标注估算。
- 流式请求与普通请求同价；`ttft/tpot` 只做性能分析，不参与计费。

## 7. 前端呈现

- 侧栏不再按成本/营收拆两个入口。成本、收费、毛利按权限出现在数据看板、使用日志、账本与模型管理里；没有 `billing:cost` 的账号看不到成本与毛利。
- 数据看板有「毛利」卡：今日成本 / 今日收费 / 毛利 / 毛利率；毛利相关请求与图表只在有 `billing:cost` 时加载。
- 请求明细（使用日志）按列展示成本与收费，悬停可看 tokens 拆分；金额按报表币种格式化。
- 价目并入「模型管理」：上游模型、公开模型、价目三个页签；上游价目在模型行上原地改或走批量改价，公开模型售价按成员派生，不单独维护一张价目表。
- 账本记录展示充值、退款、调账与扣费；「待补价」按 `cost_status/charge_status=unpriced` 在模型管理/看板里提示，可补价并重算（重算只补差额，不重复写用量事件）。

## 8. 价格与默认参数复用旧系统实现（用户裁定）

- **价格**：沿用旧仓 `api/src/l05_service/billing.py` + `catalog.py` + `aggregates.py` 的模型与算法（按模型存输入/输出单价，逐请求计算，聚合按天）。不要另起一套价格体系。
- **模型默认参数**：沿用旧仓 `l05_service/model_defaults/`（`model_defaults_match.py` / `model_defaults_merge.py` / `model_defaults_rules.py`）与 `l03_domain/model_defaults_*.py` 的匹配、合并、规则逻辑。
- 移植时保持字段语义与计算顺序一致，只在最外层换表名与命名（snake_case 统一）。
