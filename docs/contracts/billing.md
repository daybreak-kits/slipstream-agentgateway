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
- 单价单位：**每 1M tokens 的百万分之一币**（整数）；`NULL` 表示未定价，不是 0。显式 `0` 是已定价免费；缓存词元的单价只在对应词元为 0 时可空而不影响计费
- **写入范围（审计 R10）**：四个单价经 `pricing.validate_cost` 校验为非负有限 Decimal，折算并按 HALF_UP 取整到 micro 后必须在 `[0, 92_233_720_368_547_758]` 内（USD/1M tokens 最大 `92233720368.547758`，含端点）；上限同时覆盖 signed 64-bit BigInt 的成本列与按最高 100x 倍率相乘后的收费列（`charge_amount_micro`）。`markup` 经 `pricing.validate_markup` 校验为有限 Decimal，最终存库 `markup_bp` 必须在 `[1, 1_000_000]`（0.0001 倍至 100 倍，含端点），即输入比率必须在 `[0.00005, 100]`（HALF_UP 量化为 bp）；**极小正数如 `0.00004` 量化后为 0 必须返回 422，不接受静默免费**；显式 `0` 与负数继续拒绝（不引入免费 markup 语义；显式 0 成本仍是合法已定价免费）。`NaN`/`±Infinity`/`sNaN`/极端指数（如 `1e1000000`）/越界/量化 Decimal 异常统一由校验器转 `AppError(VALIDATION_ERROR, 422)` 可操作中文消息，不得 500。单行 PATCH、创建模型、价目导出/导入批量（含无 version 的批量改价）、models.dev 兑入与服务直调共用同一校验器；任一非法行使整批 422 零落库；seed 的固定价目全部为合法 USD micro/倍率。旧库已存在 `markup_bp=0` 行只读兼容：`markup_text` 显示 `0.0000`，`unit_prices` 与公开模型售价为 0，与 `spend_micro(cost, 0)=0` 实收一致；仅 `NULL` 展示按默认 12000 bp（1.2x），不得用 falsy `or 12000` 把显式 0 合并成默认倍率。

公开模型行（`public_models`，`orm.py` 第 116 至 137 行）**没有价格列**。公开模型的售价不是一张独立价目表，而是由 `pricing` 按成员的上游价目与倍率实时派生；改价改的是上游模型行，不新增价格版本行。

### 4.2 结果与账本

`gateway_usage_events`（`orm.py` 第 394 行起）同时承载成本与收费：

- 成本：`cost_status(ok|unpriced)`、`cost_amount_micro`、`cost_currency`
- 收费：`charge_status(ok|unpriced|free)`、`charge_amount_micro`、`charge_currency`、`charge_user_id`
- 归属：`upstream_model_id`、`public_model_id` 是逻辑引用；`request_upstream_model`、`upstream_model`、`public_model` 留展示名快照
- 计费时间：`billed_at_ms`（只处理并写一次）

`ledger_entries`（`orm.py` 第 542 行）结构不变：`id, user_id, kind(charge|topup|adjust；历史行可为 refund，只读保留), delta_micro, balance_after_micro, currency, ref_type, ref_id, note, created_by, created_at`。

### 4.3 报表币种与汇率

在 `settings` 行里（`orm.py` 第 362 行起）：`report_currency`（默认 `USD`）、`fx_mode`、`fx_api_url`、`fx_extract_mode`、`fx_rules_json`、`fx_rates_json`。没有 `fx_snapshots` 表。

## 5. 金额规则

1. **一律整数微单位**（micro = 1e-6 币），数据库 `INTEGER`；**禁止 float / 禁止 FLOAT 列**。
2. 每条金额记录必须带 `currency`；不同币种不直接相加。历史流水与用量事件保留原币种供只读展示；**新增余额流水只允许 USD（见本节第 7 条）**。
3. 报表币种默认 USD；`fx_rates_json` 里每种货币一条，`rate_micro` 是「1 单位该货币折合多少 micro-USD」。折算到报表币种 X 的系数是 `rate_micro(X) * 1e6 / rate_micro(R)`（R 是报表币种，`rate_micro` 均以 micro-USD 计）；缺汇率时回 `fx_missing`，不猜 0。汇率可手工维护，也可由后台任务从接口同步。
4. 用量事件在计费时把成本/收费金额快照到列里；**改价不重算已定价历史**，补价只处理成本组或收费组仍为 `unpriced` 的事件，首次定价时记账并写 `usage_event` 流水；已存在原扣费的事件只追加 `usage_event_adjust` 差额，不重复写用量事件或重复扣款。
5. 单请求四舍五入到微单位；**聚合在取整之后**，避免单请求多次取整累积误差。
6. **未定价不写 0**：缺价目时记 `cost_status=unpriced` 或 `charge_status=unpriced`、金额 `NULL`，进入「待补价」；不允许静默记 0（那等于白送）。非零缓存词元对应的缓存进价为 `NULL` 时，成本组与收费组都记 `unpriced`、金额 `NULL`，不扣余额、不写收费流水；补全缓存价后由正常改价保存触发补价。缓存词元为 0 时缺缓存价不影响；价格明确为 0 的免费模型记 `charge_status=free`，不扣余额。
7. **预付余额只支持 USD（审计 A07）**：`users.balance_micro` 是单一 USD 记账余额，扣费、停用线与所有人工入账都按 USD micro 原值处理；前端固定 USD，不引入多币种钱包。所有人工写入口只接受精确字面量 `USD`（省略时默认 `USD`）：单条充值/调账、带初始余额建号（`currency` 即使余额为 0 也只接受 USD）、批量充值（`UserBulk.currency`）。`usd`/`Usd`/` USD `/`USD ` 等大小写或空白变体不做规范化，与 `CNY`/`JPY`/任意其他币种一样返回既有校验错误 422 / 领域 `ValidationError`，不静默改写、不按面值或汇率入账。校验在请求 schema 与 `balances.require_usd_currency` 两处边界执行；直接服务入口 `balances.record_topup`/`record_adjust`/`deduct_for_charge`/`_apply_delta` 与 `crud.create_user(currency=...)` 同样受检。拒绝发生在任何写入之前：余额、流水、审计、幂等存根、配置版本/下发均不落。
8. **历史非 USD 只读不改写（A07）**：已有 `ledger_entries.currency` 为 CNY 等历史行不删除、不改写、不迁移；`GET /api/v1/ledger` 仍按原币种标签与报表币种/汇率只读展示（缺汇率保持原币并标 `fx_missing`）。不自动对历史混币余额重算或追加更正；如需纠正按既有追加调账流程另行批准。
9. **既有金额约束与专用退款移除（A07 及 A01 后续裁定）**：充值仍严格 `amount_micro > 0`，调账仍 `delta_micro != 0`（可正可负；是唯一人工余额修正路径，账本 `kind=adjust`），初始余额仍 `>= 0`。专用退款接口、`RefundCreate` 与 `balances.record_refund` 已移除，`LEDGER_KINDS` 只允许创建 `charge`/`topup`/`adjust`，不再产生新的 `refund` 流水或 `balance-refund` 下发 reason；历史 `refund` 行与历史 `balance.refund` 幂等记录只读保留、不迁移、不改写，`GET /api/v1/ledger` 仍可按 `kind=refund` 读取展示。所有余额写入继续要求 `billing:credit`，沿用通用账本/审计/幂等/保存即生效与失败回滚，不新增专用退款日志。
10. **报表缓存随报表币种与有效汇率失效（审计 R07）**：`overview`（含 `previous` 独立条目）、`timeseries`、`heatmap`、`flow`、`latency` 的进程内缓存键除路由/登录者/可见范围/请求参数外，还包含 `report_currency` 与全部有效 USD 汇率的规范化摘要（`prices.usd_rates` 排序后的 `rate_micro`，不含 `as_of_ms`/`source` 元数据；摘要变更即换键）。双保险清理：`PUT /api/v1/settings` 实际改变 `report_currency`、`PUT /api/v1/settings/fx` 实际改变任一有效汇率，以及 `fx_sync` 自动/立即同步通过 `prices.put_fx_snapshot`/`prices.set_fx_rates` 实际写入新值/新币种后，清空报表缓存。无关设置保存（如日志保留天数）、同值保存报表币种或汇率、无汇率变化的自动同步不误清，相同请求继续命中；成功 usage pull、待补价重算、清理删除与配置回滚仍按各自契约清理。多进程部署每进程各自按键隔离，最坏只多一次重算，不会命中旧币种/旧汇率金额。

## 6. 计费口径

- 只对 `http_status = 200` 且 `total_tokens ≥ 0` 的请求计费；失败请求成本记 0 但要保留 token 数（厂商是否收费以账单为准，月末对账修正）。
- 缓存桶与净输入：`cache_read_tokens`、`cache_write_tokens` 是两个独立缓存桶，`cached = read + write`，`cached` 命中率分母按 `GLOSSARY` 的 containment 口径。若 `input_tokens >= cached`（folded，输入已包含缓存），计费净输入 `net = max(input_tokens - cached, 0)`，按输入价计；若 `input_tokens < cached`（供应商并行列缓存，输入不含缓存），输入按原 `input_tokens` 计，不再扣减、不产生负输入。`input_tokens = 0` 且缓存词元 > 0 走并行分支；无缓存时口径不变。
- 单次舍入：成本分子 = 净输入 × 输入价 + `output_tokens` × 输出价 + 读缓存词元 × 缓存读价 + 写缓存词元 × 缓存写价（各单价为 micro/1M 整数）；各桶先在整数分子上相加，只在 micro 边界做一次 HALF_UP 除法。收费 = 成本金额 × 倍率，也只舍入一次。输入/输出缺价保持既有行为：对应词元 > 0 且单价为 `NULL` 时该事件未定价。
- 价格输入边界（审计 R10）：所有价格/倍率写入口（单行 PATCH、创建模型、批量导入、models.dev 兑入、服务直调）先经 `validate_cost`/`validate_markup` 范围与 Decimal 异常校验，非法输入返回 422 可操作消息且不留下部分行、版本推进或补价扣款；`markup` 四舍五入后不足 1 bp 的正数（如 `0.00004`）拒绝，避免展示 1.2x 而实际免费；旧库 `markup_bp=0` 的展示/派生售价与实收均按 0 一致。
- 补价与历史：管理员正常 PATCH 或价目导入修改上游模型的价格或倍率字段（含仅改缓存价、只改 markup）后，会重算该模型成本组或收费组仍为 `unpriced` 的事件，并清报表/通知缓存；已定价历史不自动改写。上线前已被旧公式多计且 `cost_status=ok` 的历史事件不自动退回或补收，需产品决定后按 append-only 通用调账处理。
- 删除连接密钥不丢归属：API 删除只写 `api_keys.status=deleted` 墓碑并保留 `user_id`、密钥名，迟到用量与后续补价仍按原 key id 归属并扣原用户；先回流后删已收费的历史事件金额/流水不变。真正无法解析 owner 且金额 > 0 的异常/历史事件，首次计费与 `reprice_unpriced_events` 都不写收费 `ok`：成本组仍记录 `ok` 与成本金额（不丢成本事实），收费组记 `unpriced`、金额 `NULL`、`charge_user_id=NULL`，不扣款/不写流水，继续出现在待补价过滤与通知中；报表营收只统计 `ok/free` 的收费金额，因此不确认该笔营收。不得用密钥名文本猜测归属。
- 流式请求与普通请求同价；`ttft/tpot` 只做性能分析，不参与计费。
- 余额越线自动停用/恢复（ADR-040 / 审计 A15）：`usage_pull` 在账务提交后以 `trigger=auto`、`on_failure=keep-booked` 下发；apply 失败、校验拒绝或未确认（含管理端点 unavailable）时，本轮与历史待补的越线/恢复集合合并持久化在 `usage_pull` 的 `jobs.state_json.pending_balance_crossings`（`{suspended:[user_id], resumed:[user_id]}`），后续每轮回流（即使无新事件/new crossing）继续重试并在 `confirmed 且非 unavailable` 后清除；重试只重下发配置，不重复扣费或记账。

## 7. 前端呈现

- 侧栏不再按成本/营收拆两个入口。成本、收费、毛利按权限出现在数据看板、使用日志、账本与模型管理里；没有 `billing:cost` 的账号看不到成本与毛利。
- 上游成本字段包括模型行的输入/输出进价与缓存读/写进价（`cost_input_per_1m`、`cost_output_per_1m`、`cache_read_per_1m`、`cache_write_per_1m`）及 `markup`；读接口（模型列表/详情、价目导出、写接口返回体等）对无 `billing:cost` 的调用方整键省略（不是 null），写价仍要求 `billing:cost` + `upstream_models:write`。公开模型售价 `price_input_per_1m`/`price_output_per_1m` 是另一回事，不随成本权限隐藏。
- 数据看板有「毛利」卡：今日成本 / 今日收费 / 毛利 / 毛利率；毛利相关请求与图表只在有 `billing:cost` 时加载。
- 毛利报表与总览同范围：`GET /api/v1/reports/margin` 只聚合当前登录者 `visible_ids` 子树内的事件（客户本人；持 `billing:subtree` 的分销/自定义角色本人+全部下级；管理员全局）。`billing:cost` 只控制金额字段是否可见与是否 403，不把受限角色放大成全平台；空范围不回显别分支的币种或金额。
- 请求明细（使用日志）按列展示成本与收费，悬停可看 tokens 拆分；金额按报表币种格式化。
- 价目并入「模型管理」：上游模型、公开模型、价目三个页签；上游价目在模型行上原地改或走批量改价，公开模型售价按成员派生，不单独维护一张价目表。
- 账本记录展示充值、调账与扣费（历史 `refund` 流水只读保留并可筛选展示）；「待补价」按 `cost_status/charge_status=unpriced` 在模型管理/看板里提示，可补价并重算（重算只补差额，不重复写用量事件）。

## 8. 价格与默认参数复用旧系统实现（用户裁定）

- **价格**：沿用旧仓 `api/src/l05_service/billing.py` + `catalog.py` + `aggregates.py` 的模型与算法（按模型存输入/输出单价，逐请求计算，聚合按天）。不要另起一套价格体系。
- **模型默认参数**：沿用旧仓 `l05_service/model_defaults/`（`model_defaults_match.py` / `model_defaults_merge.py` / `model_defaults_rules.py`）与 `l03_domain/model_defaults_*.py` 的匹配、合并、规则逻辑。
- 移植时保持字段语义与计算顺序一致，只在最外层换表名与命名（snake_case 统一）。
