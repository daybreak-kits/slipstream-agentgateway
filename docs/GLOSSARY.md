# 术语表（现行，七期）

本表定义**词义**，不是机制说明。新仓从零，**不留旧名别名**；出现旧名即为 bug。
产品对外名统一「**模型接口网关**」（W6 ticket 20，品牌「驭流 Slipstream」保留）：旧英文产品名与数据面版本语句不得出现在 UI、页面 title 与现行 docs，违者由术语门禁拦截（禁用模式见 DESIGN-AUDIT §7 与门禁脚本）。
二期已完成（ticket 01 至 22 全部合入），本表覆盖最终 UI 命名：公开模型、连接密钥、模型试验、价目管理、用户设置/运营设置。五期（W5，2026-11-21）在二期词表上新增「模型探测 / 模型拉取 / 尝试链（路由链）/ 冷却互斥 / 分流投影 / 成员 chip / 种子计数口径」等词条（见 §1.1），并把路由、导航与页面计数同步到五期口径（§8）。七期（W7，2026-11-22）收口 UI 与领域：**厂商域整体退役（ADR-030）**，上游以唯一「上游标志（name）」区分、另有仅展示的「上游别名（alias）」；**用户统一为一张全登录的 users 表**（ADR-019，无「类型/无登录帐户」表达）；成员编排改表格、日志尝试链收进模型旁图标；新增 HoverInfo / StatusIcon / 弹框键盘原语（见 §1.2）；权限键收敛为 39 个（§7），种子计数同步 W7 口径（§1.1、§8）。

## 1. 三层寻址

| 术语 | 字段/表 | 定义 | 不要混用 |
|---|---|---|---|
| 上游渠道 Upstream | `upstreams` | 一个可调用的接入点 = 地址 + 协议风格 + 密钥组 + 改写规则；以唯一**上游标志**（`name`，ADR-023 #6 由连接地址生成、可手改、重名 422）区分，另有仅展示的**上游别名**（`alias`，可空，不参与路由，见 §1.2）。厂商维度已整体退役（ADR-030）：没有 `vendors` 表、没有厂商字段/筛选/展示 | UI 全站写「上游渠道」，简称「上游」；单独用「渠道」仍禁（2026-11-19 用户裁定）；不要再用「厂商」指上游或把别名当路由身份 |
| 上游密钥 UpstreamKey | `upstream_keys` | 上游的一条凭据；每上游最多 20 把，有 label、掩码；**每把密钥在适配层展开为一个独立 AG 上游**（ADR-026，`{model}#k{seq}` 别名 + virtualModel 同层 targets，E18 裁决形态；分流为 P2C 概率性非均匀），失效密钥在编辑面板标红 | 旧名“渠道密钥”已废；**“主密钥”概念已废**（2026-11-19 用户裁定）；**按上游密钥的用量归因不可得**（request_logs 只记最终上游，E18），账本按最终上游计 |
| 上游模型 UpstreamModel | `upstream_models` | 上游 `/models` 返回的原始名，也是真正发给上游的 `model` 字段 | 旧名“上游模型”沿用，但不再叫“渠道模型” |
| 公开模型 PublicModel | `public_models` | 客户端唯一可写的名字，对应 AG 的 virtualModel；二期 UI/文档统一写“公开模型” | 旧名“调用模型 CallModel”“调用名”“调用串”“对外模型”全部已废（后端表名仍 `public_models`） |
| 目标 ModelTarget | `model_targets` | 一条“公开模型 → 上游模型”的绑定，带 priority（weighted/conditional 另有 weight/when） | 在公开模型语境下也叫**成员**；旧名“渠道模型行”已废 |
| 连接密钥 ClientKey | `api_keys` | 控制台签发、客户端调用 `/v1` 的凭据（`sk-…`），可掩码展示与审计化 reveal | 旧 UI 名“客户端密钥”已废；后端路径仍是 `/admin/api-keys`；不要与上游密钥混用 |

## 1.1 五期新增词条（W5）

| 术语 | 定义 | 易混 |
|---|---|---|
| 模型探测 Model probe | `POST /admin/upstreams/{id}/models/probe`：对上游**已保存**模型逐个经数据面发一次最小非流式 chat（16 token、单模型 60s 超时），使用自动公开名 `<上游>/<模型>` 与内置“测试专用”凭据；请求经 AG 鉴权、路由并写入用量日志，返回每模型 `ok/status/latency_ms/error_type/message/usage`。测试结果不再落私有 probe 表，可从 `GET /admin/upstreams/{id}/models/test-results` 按日志回读 | 与「拉取模型」不同：探测验证已知模型能否调用；与接口风格 `auto` 的「自动探测」不同：那是配置风格推断，不发起上游调用；与「连接密钥测试」不同：后者只验证密钥鉴权，不发模型请求 |
| 模型拉取 Discover models | `POST /admin/upstreams/{id}/discover-models`：从上游拉取候选模型清单，不自动建记录，管理员再选择导入 | 旧名「发现模型」已废；不是探测（不做逐模型调用验证） |
| 尝试链 / 路由链 RequestAttempt | ADR-028：一次客户端请求的逐次上游尝试（attempt_no、上游、模型、状态码、错误类型/文本、耗时、结果），存 `request_attempts`；数据仍经 `GET /admin/logs/{event_id}/attempts` 读取。W7 t06 起日志页**没有独立「尝试」列**：`attempts_count > 0` 时模型旁显示分叉图标，点开 popover 看每行模型/状态/耗时、可展开错误详情 | 不是请求日志本身（`request_logs` 仍 1 请求 1 行）；历史日志无链路记录时显示「无链路记录」；与 OTel/trace/span 概念无关（系统层不出现） |
| 冷却互斥 Cooldown exclusivity | 同一 scope 的**单次冷却**与**周期冷却**互斥：一种生效时另一种的创建/改期返回 409 `CONFLICT`，`details` 固定 `{blocking_rule_ids, cooldown_until_ms, window_end_ms}`；仅改 note 的 PATCH 放行（ADR-027，取代 ADR-004 叠加口径） | 批量冷却的冲突项进 `failed[]`，不整体失败；关闭（closed）不参与互斥 |
| 分流投影 Flow collapse | 分流桑基图隐藏阶段由**后端**按完整五段路径投影重算（`collapse` 参数），隐藏段从路径删除、其余可见段按序连边，节点/边与金额守恒；至少保留 2 段 | 不是前端 splice；mock 不重算投影；未知阶段或不足 2 段 422 |
| 成员编排 Member table | 公开模型单页「成员编排」段（左 6 右 6 两栏，窄屏堆叠）：W7 t05 起**已选成员是表格**（`data-slot="member-table"`），列顺序输入前置：优先级 → 权重或表达式 → 成员/上游 → 更多配置 → 移除；字段按当前路由策略出现（failover 只优先级、weighted 加权重、conditional 加表达式，中文标签）；每行 chevron 展开更多配置；conditional 末位兜底。右栏**候选**按上游渠道分组为 chip、可搜索、始终保留原位：点击加入原地灰显、+ 变 ×，再点灰态候选取消；已选成员只能点行内 × 移除。两栏标题/表头/搜索框同一水平线对齐，各自内部滚动 | 不是旧「成员双栏编辑」，也不是 W5/W6 的「成员也是 chip」分层 chip 流（chip 现在只用于右栏候选）；成员增删/行内编辑会产生整页脏标记（页头计数，不推挤布局），随唯一保存一次提交 |
| 种子计数口径 | demo seed 的真实行数（上游/上游模型/公开模型/目标/用户/用量事件/计费流水/审计/app_settings/可用性规则/上游密钥/缓存价）以 `api-contract §6` 为准，DELIVERY 只引用不复写。W7 起：无 `vendors` 表（ADR-030），上游名由连接地址生成、带可选 alias，全部用户有登录凭证 | 不要在文档里各写一套数字；「一个上游三把等权密钥」并计共 6 条上游密钥 |

## 1.2 七期新增词条（W7）

| 术语 | 定义 | 易混 |
|---|---|---|
| 上游标志 Upstream name | `upstreams.name`：上游的唯一身份，默认由连接地址（base_url）生成、可手改，重名创建/改名 422；列表、详情、搜索与路由都以它为准（ADR-023 #6 + W7 t04） | 不是新增的 slug/code 字段（ADR-023 决议维持：无 slug）；旧「厂商+模型」的组合标识已废 |
| 上游别名 Upstream alias | `upstreams.alias`：可选、可空的展示名（W7 t04），只让列表/详情读起来更友好；不参与路由、不是 ADR-002 意义上的「旧名别名」， uniqueness 也不约束它 | 与「上游标志」区分：标志唯一且参与身份，别名仅展示；搜索两者都匹配（列表/详情/搜索口径一致） |
| 悬浮详情 HoverInfo | 统一悬浮详情原语（`web/src/components/ui/hover-info.tsx`，W7 t08）：鼠标悬停 250ms、键盘 Tab 聚焦、触屏轻点三路触发；Portal 到 body、视口碰撞处理、可访问名称。模型参数列完整参数与状态详情都走它 | 不是原生 `title` 属性（不可键盘/触屏）；也不是 Popover 业务组件，它是展示原语，不新增后端接口 |
| 状态图标 StatusIcon | 模型名旁的三态图标（`web/src/components/ui/status-icon.tsx`，W7 t10）：仅非正常状态显示（关闭/冷却/未知），normal 零占位；悬浮（HoverInfo）给出原因与冷却解除时间（yyyy-mm-dd hh:mm:ss）；有启用/关闭行操作的表格不再保留重复状态列 | 不是新增后端状态字段：状态仍是可用性状态（normal/cooling/closed）投影；与「关闭/启用」行操作互为表达，不互相替代 |
| 弹框键盘 Dialog keyboard | 创建/保存/确认弹框统一键盘行为（W7 t11）：Enter 主操作（输入法组合中不触发）、Escape 取消、Tab 焦点陷阱、危险确认默认焦点在「取消」、提交中防重复、关闭后焦点还原到触发按钮 | 不是每弹框各自实现：统一原语在 `ui/dialog` / `ui/alert-dialog`；「Esc 直接丢弃脏改动」有脏保护确认 |

## 1.3 九期新增词条（W9）

| 术语 | 定义 | 易混 |
|---|---|---|
| 自动公开模型 AutoPublicModel | `public_models.auto_generated=true` 的直调公开模型，名字固定为 `<上游名>/<模型名>`；创建/导入上游模型时自动生成，已有同名手建公开模型时复用或报冲突；上游模型删除时只清理自动行。客户可直接按这个名字调用，不必先手工编排公开模型 | 不是手建公开模型：手建行可自由命名、编排多成员；自动行只有一个成员；`auto_generated` 只表示来源，不改变路由能力 |
| 测试专用凭据 Test credential | 系统内置的隐藏用户与 `sk-` 密钥（名为“测试专用”），在首次启动/首次下发前创建；只用于经数据面的模型探测。明文仅服务端解密后使用，不出现在用户列表、密钥列表或前端 | 不是客户的连接密钥，也不是「模型试验」使用的 playground 凭据；不要把它暴露给上游或前端 |
| 模型测试 Model test | 模型探测的实际动作：控制面用自动公开名 + 测试专用凭据请求数据面，非流式、`hi`、最多 16 输出 token；成功/失败都会写 AG 用量日志，因此 token 消耗可在使用日志看到。结果以日志为唯一事实源 | 不是管理面直连上游；不是连接密钥测试；不是拉取模型；不是模型试验对话 |
| 模型测试结果 Test result | `GET /admin/upstreams/{id}/models/test-results`：按测试专用凭据和公开模型名取最近一条用量事件，返回 `ok/status/latency_ms/started_at_ms/input_tokens/output_tokens/error`；没有日志时省略该模型 | 从 `gateway_usage_events` 回读，不是单独的结果表；日志尚未拉取时可能暂时为空 |

## 1.4 十期新增词条（W10，已裁决、待实施）

2026-11-23 随「归因修复与历史回填」裁决确定词义。实施归十期总纲；实施完成前，界面与接口里还没有这三个概念。

| 术语 | 定义 | 易混 |
|---|---|---|
| 请求上游模型 | 一次上游调用里，我们发给上游的模型名；就是模型管理里登记的那个上游模型。成本与花费按它计价，报表按它汇总 | 不是「请求模型」：请求模型指客户端请求的公开模型名；不是应答上游模型 |
| 应答上游模型 | 上游在响应里报告的模型名；请求失败、没有应答时不存在。只作为事实记录，不参与计价，也不作为报表维度 | 不是请求上游模型：两者可以不同 |
| 模型不一致 | 同一条请求的请求上游模型与应答上游模型名字不同。使用日志在第一行公开模型名旁标感叹号，点开显示两个名字 | 不是尝试链：中间失败的上游调用看分叉图标；不是归属缺失 |

## 2. 路由

| 术语 | 定义 | 易混 |
|---|---|---|
| 优先级 priority | 整数，**越小越先**，与 AG 一致。只表达“不同层之间的先后” | 不是排名、不是序号；同 priority 即为同一层 |
| 层 Layer | priority 相同的全部目标 | 层内不是“备胎”，是负载均衡 |
| 同层选路 | 由**数据面** P2C 选一个目标：随机取两个候选，按健康/延迟/负载择优；控制面不参与。E7 实测为带偏置随机，非轮询 | 不是轮询、不是控制面排序 |
| 故障转移 Failover | 当前层全部降级 → 下一层。请求内重试**默认关闭**（E1 实测 0 次：失败 5xx 直接返回客户端，故障转移只影响后续请求；E13 证 `llm.policies` 的 retry 被 AG 拒收）；**可配置重试见 ADR-024**（网关策略页开关：retry codes + 健康驱逐成对，流式首字节后不切换，request_logs 仍 1 请求 1 行） | 不是轮次；开启后也受 attempts 上限约束，不是无界重试 |
| 条件路由 Conditional | 成员按 `when` CEL 谓词**按序求值、first-match**：命中首条即独占该请求；无 when 兜底**至多 1 条且必须末位**（AG 硬校验 `conditional fallback target must be last`，E20）。**密钥平权不生效（E20）**：同一 when 配多把密钥时首条独占、其余密钥 0 流量且无请求内切换，渲染层每目标只使用第一把密钥；要密钥级平权/容错只有 failover/weighted | 不是分流：同谓词条目不走 P2C；谓词不命中（含变量缺失）干净落兜底 |
| 组合 Combo | **已删除**。用 PublicModel + ModelTarget 表达 | 不要再出现 combo、嵌套、轮次 |

## 3. 可用性（只有两种措施）

| 术语 | 定义 | 易混 |
|---|---|---|
| 关闭 Closed | **永久**不可用，直到人工「启用」。不参与路由，不出现在 `/v1/models`；动词统一「启用/关闭」 | 旧名「封禁 Ban」**已废**（2026-11-19 用户裁定）；与健康无关，是人的决定 |
| 冷却 Cooldown | **临时**不可用，到期自动恢复；入口合并为一个行内「冷却」按钮，弹窗内切**一次性**与**周期**两种模式（ADR-025）；**只作用于上游模型**：公开模型没有冷却概念，只有 启用/关闭；单次与周期**互斥**（409，ADR-027），冷却中行内显示「解除」 | 所有自动/定时的不可用都叫冷却；一次性冷却预设时长 1/3/6/12/24/72 小时；批量冷却冲突项进 `failed[]`（不整体失败） |
| 周期冷却 Schedule | 冷却的模式之二：按日/周/月复发的时间窗。当前窗口内不可用，窗口结束自动恢复。窗口期内人工「启用」= 仅跳过当前窗口，规则保留、后续窗口照常；删除规则须手动进界面。**冷却窗口按运营设置时区解释**（app_settings `timezone`，默认 Asia/Shanghai；与报表同源，2026-11-19 P1-6 落地） | 旧名“计划窗口”“定时封禁”已废；UI 提供紧凑编辑（重复方式+时间窗），不做完整排期日历 |
| 可用性状态 AvailabilityState | 统一词表：`normal`（无措施）/ `cooling`（冷却中）/ `closed`（行关闭生效，旧称「封禁」已废）；`closed` 优先 | 不要再用 `active`/`disabled` 另造一套；API 与渲染共用 |
| 冷却投影 cooldown_until_ms | 规则表的**投影/缓存**，不是事实源；由写路径同步 | 任何判定先走 `availability.evaluate`，不得直接读列 |
| 熔断 / 故障 | 数据面因失败自动降级的表现，属于**冷却**（自动触发） | 控制面**不落库**，只在看板只读展示 |

判据：有到期时刻 = 冷却；没有 = 关闭。周期冷却的到期是当前窗口结束时刻（`rule_deadline_ms`），不是规则删除。

五期现状：**可用性并入模型管理**，没有独立“可用性”页。**可用性措施（冷却两种模式）归属上游模型**（ADR-025）；**公开模型行内只有 关闭/启用（+编辑、删除）**，公开模型冷却写操作显式 422（ADR-027）。上游模型行内：关闭（永久，直到人工「启用」）、启用（解除关闭；周期冷却窗口期内启用=仅跳过当前窗口，规则保留）、冷却（弹窗内 单次冷却/周期冷却 两模式切换）、解除冷却（只删一次性托管规则；命中周期窗口只跳过当前窗口，周期规则保留，ADR-027）；批量 PATCH 支持同样动作，冲突项进 `failed[]`。**单次与周期互斥**：单次生效中不能创建/改期周期（409），周期窗口生效中不能设置单次（409，窗口外或已跳过可设）；仅改备注的 PATCH 放行。**周期冷却提供紧凑 UI（重复方式+时间窗），完整排期日历不做；daily/weekly/monthly 周期冷却与 `/admin/availability-rules` 的 POST/GET/PATCH/DELETE 完整保留**；seed 口径以 `api-contract §6` 为准（2 条可用性规则：关闭 + 一次性冷却，无排期窗口，不代表周期能力取消）。所有读取走 `availability` 评估器，`cooldown_until_ms` 只作投影/观测。

## 4. 协议与类型

| 术语 | 定义 | 易混 |
|---|---|---|
| 接口风格 ApiStyle | `openai_chat` / `openai_responses` / `anthropic_messages` / `gemini` + `auto`（自动探测：依次试前四种；其他类型用户自行标记） | 不叫 protocol，避免与 HTTP/2、TLS 混；`auto` 的「自动探测」≠「模型探测」（后者是逐模型主动调用验证，见 §1.1） |
| 模型类型 ModelType | `chat` / `embedding` / `rerank` / `image` / `video` / `audio` / `systemone`（**AG 内置 SystemOne 协议**，非透传：请求缺字段会被 AG 400 `failed to parse SystemOne request`；平台内部未来也用）+ `custom`（用户自填端点路径，body 原样转发） | 与接口风格正交：风格管「怎么连上游」，类型管「是什么接口」；UI 展示 chat→「OpenAI兼容」；**AG 1.7 对 image 类调用不记词元**（E14b 实测）：该类流量无用量、账本覆盖不到，属已知盲区，模型行需提示 |

## 5. 用量、计费与金额（现行口径）

| 术语 | 字段/表 | 定义 | 易混 |
|---|---|---|---|
| 词元 Token | `input_tokens` / `output_tokens` / `total_tokens` | 模型计量的最小单位；界面统一写“词元”，不再写“Tokens” | 不是“字符”；中文/英文/代码的换算比例不同 |
| 用量事件 UsageEvent | `gateway_usage_events` | 数据面记录的一次上游调用，只追加、可重放 | 不是“日志”：进程日志另有其物 |
| 账本条目 LedgerEntry | `ledger_entries` | 用量事件按价格快照算出的金额，带 `price_version` | 与事件 1:N 或 1:1，取决于定价规则 |
| 成本 Cost | `cost_micro` | **上游进价**，运营视角；没有 `billing:cost` 时响应里不出现该键 | 不是“花费”：成本是我们付给上游的钱 |
| 花费 Charge | `charge_micro` | **向用户计费/扣费**，营收视角；没有 `billing:spend` 时响应里不出现该键 | 不是“成本”：花费是用户付给我们的钱 |
| 毛利 Margin | `margin_micro` | 花费 - 成本；同样受 `billing:cost` 控制 | 不是加价率；加价率是价格表里的 markup |
| 倍率 Markup | `upstream_models.markup` | 花费 = 成本 × 倍率（ADR-017 口径，2026-11-19 重申）；公开模型售价 = 成员加权只读派生，**对外价不独立维护**；`charge_prices` 的 markup 行冗余退役 | 不是毛利率；毛利率=(花费−成本)÷花费 |
| 价格版本 price_version | `ledger_entries.price_version` | 计价时使用的价格快照标识 | 价格调整不重算历史账 |
| 日聚合 DailyAggregate | `daily_aggregates` | 按天预聚合，看板只读它 | 不扫明细 |
| 速率 RPM / TPM | 报表 totals | RPM = 请求数 ÷ 活跃分钟；TPM = 词元总数 ÷ 活跃分钟；活跃分钟 = 有请求的独立分钟数（报表时区）。RPM 保留 2 位小数、TPM 为千分位整数（`fmtRpm` / `fmtInt`）；「最高峰」= 窗口内单分钟最大值 | 不是瞬时速率；分母是活跃分钟不是时间窗长度 |
| 缓存命中率 Cache Hit | 派生（GLOSSARY §5 词元口径） | 缓 ÷（入 + 缓），入为扣除缓存后的净输入；展示 1 位小数百分比（`fmtPct` / `fmtPctPoint`）；无缓存显示「无缓存」 | 分母不含出词元 |
| 尝试次数 Attempts | `request_attempts` 行数 | 一次请求的逐次上游尝试次数；展示为千分位整数（`fmtInt`，与计数同口径），无记录为 0 且 UI 显示「无链路记录」 | 不是请求数；1 请求可对应 N 次尝试（ADR-028） |

金额一律整数 micro（1 个货币单位 = 1_000_000 micro），字段后缀 `_micro`；货币 `currency` 取 CNY/USD，系统默认 USD（运营设置 `base_currency` 可改 CNY）。


## 6. 下发

| 术语 | 定义 |
|---|---|
| 中间表示 IR | 与网关无关的期望状态（`l02_domain/ir.py`），唯一跨层契约 |
| 渲染 Render | IR → 具体网关配置，纯函数 |
| 下发 Apply | 原子写 + AG 1.7 `--validate-only` + 热加载 + 确认 + 失败回滚 |
| 配置版本 ConfigRevision | 每次下发的留档：artifact、真实 sha256、操作人、状态、失败详情 |
| Dry-run | 策略/护栏/MCP 保存前的完整校验：IR → validate → render；失败 422 且不落库，保存成功也不等于已下发 |
| 密钥文件清理 KeyFilePrune | apply 成功后按**本次渲染的 `key_files` 白名单**清理数据面配置目录（`data_plane_config_dir`）`keys/` 下直接存放的陈旧 `*.key`；目录外、非 `.key`、子目录与符号链接永不触碰；删除失败只告警不阻断（best-effort），`dry_run` 可先看计划（ADR-026 补记，ticket 16） |

## 7. 角色、权限与账号

| 术语 | 字段/表 | 定义 | 易混 |
|---|---|---|---|
| 角色 Role | `admin_roles` + `users.role` | 权限集合的命名行；内置三角色 + 管理员自建角色 | 不是“用户类型”：角色只表达控制台权限；W7 起没有「无登录」用户，不要再用角色倒推账号形态 |
| 管理用户 Admin | 内置角色 `admin` | 拥有全部 39 个权限，可维护角色、管理员与所有配置 | 不是“管理员账号”这个具体人；具体人见 `users` |
| 分销商 Reseller | 内置角色 `reseller` | 客户权限 + `users:read/create/update` + `billing:subtree`；可在可见子树内**代客户签发**连接密钥（W7 B 方案） | 旧显示名“代理用户”、旧 key `agent` 均已废弃；是控制台角色，不是法律代理人 |
| 客户 Customer | 内置角色 `customer` | 只读主数据/治理/价目/用量报表 + `billing:spend` + `playground:use`；**只能给自己签发/维护连接密钥**（`apikeys:read/write`，W7 B 方案，界面上不出现用户选择） | 旧显示名“普通用户”、旧 key `user` 均已废弃；客户是 `users` 表里 role=customer 的一行，同表同登录规则（ADR-019） |
| 用户 User | `users` | 唯一用户表（ADR-019）：每个用户都有 `username`（唯一、不可改）与非空 `password_hash`，即全员可登录；持有 `api_keys` 与额度，支持 `parent_id` 树与分销层级；创建时可按 ADR-019 自动生成用户名/12 位一次性密码，也可显式提供，落库后凭证必须存在 | 控制台角色是这一行上的 `role` 字段；不要再造“控制台账号/API 用户”两套实体或“无登录帐户”的行 |
| 权限 Permission | 代码注册表 | 资源 × 动作（如 `upstreams:write`），现行共 39 个键 | 不是角色名；后端只校验权限键 |
| 权限矩阵 PermissionMatrix | `GET /admin/permissions` | 按 7 组返回的权限键清单，前端据此渲染勾选矩阵 | 不是静态文档；注册表是唯一来源 |
| 自定义角色 CustomRole | `admin_roles`（builtin=false） | 管理员自建的角色，权限必须是已注册键；有成员时不可删 | 不是“临时授权”；它就是一等角色 |

内置角色不可改权限、不可删；角色 key 只有 `admin` / `customer` / `reseller`。
**破坏性变更（W6 ticket 21）**：旧 key `user`/`agent` 不保留 alias，显示名改为客户 / 分销商；历史库里的 `owner`/`operator`/`viewer` 也在同一次迁移里折叠为 `admin`/`reseller`/`customer`。升级必须先把数据库迁移到新 key：在 `api/` 下运行
`./.venv/Scripts/python.exe scripts/migrate_roles_w6.py`（默认 dry-run），确认后加 `--apply`；已迁移库再跑为 no-op。
迁移只改 key 与显示名，逐用户权限与访问范围不变；旧 key 在新代码里既不是 alias 也不会回退到内置定义，升级时由迁移脚本重命名/合并旧行，所以不要在未迁移库上直接启动新版本。
权限键 39 个：主数据 8 / 流量治理 4 / 治理 7 / 计费 6 / 用量 3 / 账号 10 / 模型试验 1。五期未新增权限键：模型探测复用 `upstream_models:write`，公开模型 PATCH 携带 `targets` 时复用 `model_targets:write`。七期（W7）：`vendors:read/write` 随厂商域退役（41 → 39，ADR-030）；customer/reseller 获配既有 `apikeys:read/write` 键实现自助/代签连接密钥（B 方案），未新增键。

## 8. 页面类型与导航分组（三期最终）

管理台 **27 条路由 = 17 个功能页 + 登录 + 404 + 8 个旧入口重定向页**（`/settings`、`/ops-settings`、`/upstream-prices`、`/downstream-prices`、`/admins`、`/policies`、`/guardrails`、`/mcp`），共 **19 个页面模块**（`web/src/pages/*.tsx`）；侧栏 4 组（常规/配置/工具/系统）、**15 个一级导航项**；运营设置 3 个二级分区是页内子导航（`/ops-settings/:section`），不重复挂侧栏。唯一清单来源 `web/src/routes.ts` → `ops/checks/routes.json`（27 条）；参数化路由 `/settings/:section`（5 变体）与 `/ops-settings/:section`（3 变体）、以及运行时详情页 `/upstreams/:id`、`/models/public/:id`、登录页展开后浏览器验收 URL 共 33 条（route-audit 实测路由 27 / 页面 19 / 导航 15）。

| 导航分组 | 页面 | 页面类型 |
|---|---|---|
| 常规 | 快速上手 `/`、数据看板 `/dashboard` | 上手指引 / 报表 |
| 常规 | 使用日志 `/logs` | 列表 / 明细 |
| 配置 | 上游渠道 `/upstreams`、模型管理 `/models`、价目管理 `/pricing` | 列表 + 表单/详情 |
| 工具 | 模型试验 `/playground` | 全屏交互工具（本地会话） |
| 系统 | 连接密钥、用户管理（单表全登录，无类型/无两 Tab，ADR-019 + W7）、角色管理（原管理员）、网关策略（流量策略/护栏/MCP 三 Tab）、审计、配置版本、用户设置、运营设置（连接地址/系统参数+正文日志开关/运行信息） | 列表 + 编辑表单 / 权限矩阵 |

页面类型口径：
- **列表页**：DataTable + 筛选/分页，行内操作打开表单或详情；
- **详情/编辑页**：上游渠道整页编辑器（连接与模型/**路由与模型**/请求与响应/其他设置四 Tab，ADR-023；「模型」并入「路由与模型」，「健康」并入「连接与模型」；W7 t04 起连接与模型 Tab 里标志/别名、地址/协议两两同排）、模型管理（上游模型/公开模型两 Tab，可用性行内，模型名旁非正常状态图标，参数列只列输入/输出上限）、网关策略三 Tab、用户设置/运营设置；**公开模型「编辑」进入整页 `/models/public/:id`**（页头 + 基本信息 + 成员编排三段 + 底部唯一保存，ticket 13；成员编排左 6 右 6，已选成员表格化、候选原位灰态切换，W7 t05，不再回列表弹窗）；
- **仪表盘/报表页**：快速上手、数据看板（区间 + 趋势 + 延迟 + 热力）；账单页移除：花费 → 用户设置·花费，充值/余额/流水 → 用户管理，待补价 → 价目管理「未配价」筛选；
- **工具页**：模型试验，状态只存浏览器 localStorage；
- **认证/兜底页**：登录、404；旧入口重定向页（8 个）：`/settings`（→ 用户设置默认段）、`/ops-settings`（→ 运营设置默认段）、`/upstream-prices`、`/downstream-prices` → `/pricing`、`/admins` → `/roles`、`/policies` → `/gateway-policies?tab=policies`、`/guardrails` → `?tab=guardrails`、`/mcp` → `?tab=mcp`；`/cost`、`/revenue`、`/unpriced` 随账单移除一并**删除**（不是重定向；成本入口在 `/settings/spend` 与价目页），导航中不存在这些入口。
