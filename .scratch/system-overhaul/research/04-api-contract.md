# 04 · 管理面 HTTP 契约与前端消费的对接审计

> 研究票：[`../issues/04-api-contract.md`](../issues/04-api-contract.md)｜约定：[`../research/00-conventions.md`](../research/00-conventions.md)
> 审计日期：2026-11-23｜实例：隔离用户平台 `http://127.0.0.1:3894`（临时库 `.scratch/system-overhaul/evidence/04-api-contract/site/audit.db`，seed 演示数据）
> 一手来源：源码 `路径:行号`、`/openapi.json` 实测（101 路径 / 133 操作 / 95 schema）、隔离实例真实请求、生成器 `--check` 输出、vitest 断言。

## 结论

1. **【P1】公开模型 / 上游模型 / 成员行列表在第 50 行处静默截断**，响应是裸数组且没有 `total`，前端把裸数组当全量：实测库内 84 个公开模型，`GET /admin/public-models` 只回 50 条、`?page_size=200` 回 84 条；模型数一多，列表页看不到也搜不到后面的模型，`/models/public/:id` 详情页直接打不开第 51 条之后的模型，playground 的模型清单也会缺模型、成员数 join 统计错。
2. **【P1】请求体/查询参数的 422 报错在前端变成「[object Object]」**：后端 `RequestValidationError` 把 `details.errors` 写成对象数组，而前端 `ApiError.errorLines()` 按字符串数组处理，页面要么只显示笼统的「request validation failed」，要么拼出一串 `[object Object]`，用户看不到是哪个字段错。
3. **【P1】模型试验的「调用密钥」输入框是死控件**：前端把用户粘贴的密钥放进 `Authorization` 头，后端 `routers_ops.py:550` 用内部 playground 身份密钥覆盖，从不读客户端 `Authorization`；用户以为在用自己的密钥试模型，实际归属与计费都不是他以为的账户。
4. **【P1】写端点没有版本号或条件更新，两个管理员同时编辑同一公开模型/上游/策略时后写静默覆盖先写**；公开模型 PATCH 的 `targets` 是全量替换语义，一次旧快照回灌会把另一人刚做的成员调整整体抹掉。
5. **【P1】报表时间窗参数不成对时各端点行为不一致**：`/admin/reports/overview` 与 `/admin/overview` 把单边 `from_ms`/`to_ms` 静默忽略、返回全时段数据，而 `latency`/`heatmap`/`timeseries`/`flow` 一律 422，`trend` 与 `bills/my-spend` 则完全忽略这两个参数。
6. **【P2】`docs/api-contract.md` 的契约基线已过期**：文档写「98 条路径 / 130 个操作」，实测 **101 路径 / 133 操作**；文档端点表漏 9 个活操作（`GET /admin/logs/query-syntax`、`POST /admin/model-targets`、`PATCH/DELETE /admin/upstream-models/{id}`、`DELETE /admin/public-models/{id}`、`POST /admin/auth/change-password`、`PUT/DELETE /admin/guardrails`），同时还留着 ADR-020 已退役的 `GET/POST /admin/prices/charge`（实测 404）。
7. **【P2】生成契约只覆盖 18/133 个操作的响应形状**：92 个操作后端返回 dict 未声明 `response_model`，OpenAPI 里是 `Record<string, unknown>`，手写 wire 类型因此仍留在 `web/src/types.ts`；其中 5 处与生成类型重复（`ConfigRevision`↔`ConfigRevisionOut`、`ModelParameters`↔`MyModelParameters`、`UserPreferences`↔`PreferencesIn`、`TransformSamplePhase/Input`↔`...In`），`OverviewStats` 是缺 7 个字段的死类型。
8. **【P2】上游创建不校验 `base_url`**：`POST /admin/upstreams {"base_url":"not-a-url"}` 返回 201，错误直到下发才暴露，而 IR 自校验是全局的——一个坏上游会让**所有**下发 502。
9. **【P2】后端没有任何幂等键机制**：同名用户连 POST 两次建出两个用户（username 自动加 `-2`）、同名上游模型连 POST 两次建两行、每次 apply 都新增一条 revision（内容 hash 相同）、同一 revision 连发两次 rollback 各留一档；重复提交目前只靠前端按钮禁用兜。
10. **【P2】错误信封有两套形状**：绝大多数端点返回 `{code,message,details,request_id}`，但 `/admin/public-models/{id}`（无此路由）与任何未匹配的 `/admin/*` 路径走 SPA 兜底，返回 `{"code":"NOT_FOUND","message":"not found"}`——**没有 `details`、没有 `request_id`**；且公开模型详情页因此只能「拉全量列表在内存里按 id 找」。

（P0：0 条；P1：5 条；P2：8 条；P3：3 条。共 16 条发现，详见下表。）

## 发现清单

| ID | 严重度 | 目标标签 | 现象 | 证据 | 根因 | 建议方向 | 置信度 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R04-01 | P1 | 稳定 | 公开模型/上游模型/成员行列表在第 50 行静默截断；响应裸数组无 `total`；前端无翻页。模型数 >50 后列表页搜不到、详情页打不开、playground 清单缺模型且 `targetCount` join 统计错 | `probe_part3_pagination.json`：库内 84 个公开模型，`GET /admin/public-models`→50、`?page_size=200`→84；上游模型 76→50；成员行 152→50。`api/src/l06_api/deps.py:17-18`（档位 25/50/100/200、默认 50）、`api/src/l06_api/routers_models.py:237,526,701`（`list_*` 只回 `limit` 条裸数组）；前端 `web/src/lib/control-plane/http-adapter.ts:282`（`pageQuery` 只在 `options.pageSize` 存在时拼 `page_size`）、`web/src/pages/models.tsx:752`（`listPublicModels()` 无参）、`web/src/lib/chat/models.ts:32`（`listModelTargets()`） | 后端裸数组端点既不返回 `total` 也不在契约文档里写「默认只给前 50 行」（`docs/api-contract.md:96-107`）；前端把裸数组当全量，模型页只有本地搜索没有分页控件 | 决策 A（见「待用户裁决」）：要么裸数组端点统一改成 `{items,total,next_offset}` 信封，要么契约文档明确「裸数组默认 50 行」并让前端按 `page_size=200` + 翻页消费 | 高（实测复现 + 源码双证） |
| R04-02 | P1 | 稳定、便捷 | Pydantic 形状校验的 422 在界面变成「request validation failed」或「[object Object]」，看不到字段名 | `probe_part1.json:validation_samples`：`POST /admin/public-models {}` → `{"code":"VALIDATION_ERROR","message":"request validation failed","details":{"errors":[{"type":"missing","loc":["body","name"],"msg":"Field required"}]}}`；`POST /admin/users {}` 同形；`PUT /admin/guardrails` 越界同形。前端 `web/src/lib/control-plane/errors.ts:43-49`（`errorLines()` 假设 `details.errors` 是字符串数组，`String(item)` 对对象得 `[object Object]`，node 实测确认）、`web/src/components/users/api-error.ts:13`（拼在 message 后）、`web/src/pages/models.tsx:669`（只用 `e.message`，连 details 都不看） | 后端 `RequestValidationError` 处理器原样透出 Pydantic 错误对象（`docs/api-contract.md:78` 承认「`details.errors` 为原始错误列表」），而前端 `errorLines()` 的契约假设是字符串数组，两边对同一字段的理解不同 | 后端把 `details.errors` 归一成 `{loc, msg}` 的字符串数组（或前端 `errorLines()` 同时支持对象数组，取 `loc.join('.') + ': ' + msg`）；页面错误文案统一走 `describeApiError` 而不是裸 `e.message` | 高（实测复现 + 源码双证） |
| R04-03 | P1 | 稳定 | 模型试验的「调用密钥」输入框无效：前端发送 `Authorization: Bearer <用户密钥>`，后端用内部 playground 身份密钥覆盖，从不读客户端 `Authorization` | 前端 `web/src/components/playground/params-panel.tsx:233-243`（输入框）、`web/src/lib/chat/params.ts:492`（提示「留空用登录凭证」「只留在浏览器内存，随请求发 Authorization」）、`web/src/lib/control-plane/http-adapter.ts:677-679`（发 `Authorization` 头）；后端 `api/src/l06_api/routers_ops.py:546-551`（`headers = {"Authorization": "Bearer " + plaintext, ...}`，plaintext 是内部身份密钥，请求头从不透传） | 后端按 ADR-019/ADR-005 用固定内部身份跑模型试验；前端文案与实际转发行为不一致，等于给用户一个无效开关 | 二选一：后端支持「用请求头里的密钥代跑」（并按该密钥计费归属），或前端删掉该输入框并在面板上写明「模型试验始终使用系统内置试用身份，用量记在系统账户」 | 高（源码链完整核对；未起基座网关跑通一次带用户密钥的真实流） |
| R04-04 | P1 | 稳定 | 写端点无版本号/条件更新，两人同时编辑后写静默覆盖先写；公开模型整页保存最严重 | 全仓 grep 无 `If-Match`/`ETag`/`expected_version`/`乐观锁` 命中（`api/src/**`、`web/src/**` 零命中）。`probe_part2.json:A2`：会话 X 把成员 `priority` 改成 5、会话 Y 基于旧快照整表回灌，Y 的 200 响应把 X 的改动整体抹掉，最终 `priority` 是旧值。`api/src/l06_api/routers_models.py:580-660`（PATCH 直接赋值，无版本比较）；`docs/api-contract.md:425`（`targets` 缺省=成员不变、给定=全量替换） | 用户平台是「读-改-写」全量提交模型，没有乐观锁版本列；公开模型页是整页编辑器（GLOSSARY §8），编辑期可能很长，重叠概率高 | 给可编辑资源加 `version`（或 `updated_at_ms`）字段，PATCH 支持 `If-Match`/期望版本，不匹配返 409 `CONFLICT`（前端提示「已被他人修改，请刷新」）；公开模型整页保存尤其需要 | 高（实测复现 + 全仓 grep 无乐观锁） |
| R04-05 | P1 | 稳定 | 报表时间窗参数不成对时行为不一致：overview 单边被静默忽略并返回全时段，latency/heatmap/timeseries/flow 一律 422，trend/my-spend 完全忽略 | `probe_part2.json:J`：`/admin/reports/overview?from_ms=100`→200（`requests=252`＝全时段）、`?to_ms=100`→200；`/admin/reports/latency?from_ms=100`→422「from_ms and to_ms must be provided together」；`heatmap`/`timeseries`/`flow` 同；`/admin/reports/trend?from_ms=100&to_ms=50`→200（仍按 `range=30d`）；`/admin/bills/my-spend?from_ms=100&to_ms=50`→200。`docs/api-contract.md:560` 只对 latency 写明「给任一则必须成对否则 422」 | 报表窗口校验散落在各路由里，没有单一入口；overview/trend 的 `from_ms`/`to_ms` 是「尽力而为」参数（给了就用、不成对就当没给） | 把窗口解析收口成一个共用依赖：要么两参数都缺省=全时段、要么必须成对，否则统一 422；trend/my-spend 若不支持自定义窗口就显式拒绝这两个参数 | 高（实测复现） |
| R04-06 | P2 | 整齐 | `docs/api-contract.md` 的基线数字与端点表都过期 | 文档 `docs/api-contract.md:11`：「OpenAPI 实测 **98 条路径 / 130 个操作**」「W6 基线 100/134 各减 4」。实测（与 `ops/contract/gen_ts.py` 同源构造 app 后取 `app.openapi()`）：**paths=101 operations=133 schemas=95**。文档漏掉的活操作（9 个）：`GET /admin/logs/query-syntax`、`POST /admin/model-targets`、`PATCH/DELETE /admin/upstream-models/{id}`、`DELETE /admin/public-models/{id}`、`POST /admin/auth/change-password`、`PUT/DELETE /admin/guardrails`、`POST /admin/guardrails/validate`；文档仍写着 `GET/POST /admin/prices/charge`（`docs/api-contract.md:579`），实测 404（ADR-020 已整书退役） | 契约文档的基线数字与端点表靠人工同步，路由演进后没有回归检查 | 把「路径数/操作数」与「文档端点表 vs OpenAPI 的差集」做成一条 CI 检查（与 `gen_ts.py --check` 同级）；重排 `docs/api-contract.md` §4.3 的价目表，删掉已退役的 `/admin/prices/charge` | 高（实测 + 文档比对表） |
| R04-07 | P2 | 整齐 | 生成契约只覆盖 18/133 个操作的响应形状，92 个操作是 `Record<string, unknown>`；`web/src/types.ts` 仍手写 wire 类型，其中 5 处与生成类型重复、1 处是死类型 | 按 2xx 响应 schema 分类：typed 16 + array\<typed\> 2 = 18；map 90 + array\<map\> 17 = 92；无 json schema 6 + untyped 2。重复项：`types.ts:300 ConfigRevision` ≡ `contract:ConfigRevisionOut`（10 字段完全一致）；`types.ts:110 ModelParameters` ≡ `contract:MyModelParameters`（11 字段一致，仅可选性不同）；`types.ts:445 UserPreferences` ≡ `contract:PreferencesIn`；`types.ts:385 TransformSamplePhase` ≡ `contract:TransformSamplePhaseIn`；`types.ts:391 TransformSampleInput` ≡ `contract:TransformSampleIn`。死类型：`types.ts:7 OverviewStats` 只被 `memory/fixtures.ts:917` 引用，比 `ReportsOverviewOut` 少 `error_count/cache_read_tokens/cache_write_tokens/active_minutes/fx_missing/latency/money_scope` 7 个字段 | 后端大部分路由返回 dict 未声明 `response_model`（`api/src/l06_api/routers_*.py`），`gen_ts.py` 只能从 `components.schemas` 生成；`types.ts:163-171` 已为 W4-H 的 models.dev 类型做过一次「删手写、留 re-export」清理，其余同类未清 | 逐资源给列表/详情路由补 `response_model`（先补公开模型、上游模型、成员行、用户树、配置版本），前端相应删手写类型只留 re-export | 高（实测分类 + 字段集逐项比对） |
| R04-08 | P2 | 整齐 | 配置版本状态词表存在三份：后端枚举、生成的 `contract.ts:493 RevisionStatus`、`web/src/lib/revision-status.ts:9` 手写的 `["active","superseded","failed"]` | `web/src/generated/contract.ts:493-498` 已导出 `RevisionStatus`；`web/src/lib/revision-status.ts:1-10` 的文件头自己写着「前端不得再手写第三套词表」，正文却手写了同一份字面量；`docs/api-contract.md:682-683` 写明「前端不再手写第三套词表」 | 清理顺序倒了：先有 `lib/revision-status.ts`，后有生成契约，生成契约没被回头消费 | `lib/revision-status.ts` 改为 `import { RevisionStatus } from "@/generated/contract"`，`REVISION_STATUSES` 由生成枚举派生（保留 `revisionStatusMeta` 的文案映射） | 高（源码核对） |
| R04-09 | P2 | 稳定 | 上游创建不校验 `base_url`：非法地址 201 建库成功，错误直到 apply 才暴露，且 IR 自校验是全局的——单个坏上游让**所有**下发 502 | `probe_part2.json:F`：`POST /admin/upstreams {"base_url":"not-a-url",...}` → **201**，返回 `name:"not-a-url"`；`probe_part2.json:B`：随后两次 `POST /admin/config/apply` 都 502 `APPLY_FAILED`，`details.errors` = 「上游 ups…#1 base_url 不是合法的绝对 http(s) URL: 'not-a-url'」。`api/src/l06_api/routers_upstreams.py:93-106`（`create_upstream` 直接透传 `payload.base_url`，无校验）；对比 `api_style` 有校验（`unknown api_style: bogus_style` → 422） | 只有 `api_style` 做了枚举校验，URL 没做；IR 自校验在 `apply` 阶段且是全局的，任何一条不合法就整批拒绝 | 创建/修改上游时校验 `base_url` 为绝对 http(s) URL（422 + 中文文案），与 `api_style` 同级；已存在的坏上游在 `GET /admin/upstreams` 列表里给出「配置无效」标记 | 高（实测复现 + 源码核对） |
| R04-10 | P2 | 稳定 | 后端无幂等键机制，重复提交产生重复数据/重复版本记录 | `probe_part5_idempotency.json`：`POST /admin/users {"name":"R04 重名探测"}` 连发两次 → 两个 201，两个用户（`username` 分别为 `R04 重名探测` 与 `R04 重名探测-2`）；`POST /admin/upstream-models` 同名两次 → 两条 201 同行（公开模型成员选择器里会出现两个同名项）；`POST /admin/config/apply` 两次 → 两条不同 id 的 revision，`artifact_hash` 相同；`POST /admin/config/rollback/{rev}` 两次 → 两条 revision 各留一档。全仓无 `Idempotency-Key` 处理 | 后端只有「唯一性」约束（名字撞车 422），没有请求级去重；重复提交只靠前端按钮 `isPending` 禁用（`web/src/pages/client_keys.tsx:98` 等），同一 tick 内的双击仍会穿透 | 写端点支持可选 `Idempotency-Key` 头（服务端短期去重）；或对「创建类」端点加服务端短窗去重；前端在 `mutate` 层做串行化 | 中（实测复现；「双击穿透」是推断，可用浏览器自动化验证） |
| R04-11 | P2 | 整齐 | 分页参数命名两套：`page_size`+`offset`（档位 25/50/100/200）与 `limit`+`offset`（任意 1..200），两者互不认 | `probe_part4_timefields.json`：`/admin/audit-logs?page_size=25` → **50 行**（参数被忽略），`?limit=25` → 25 行；反之 `/admin/usage/events?limit=25` → 50 行（limit 被忽略），`?page_size=25` → 25 行。后端 `api/src/l06_api/routers_meta.py:170-176`（`limit: int = Query(50, ge=1, le=200)`）vs 其余 19 处 `page_params(page_size, offset)`（`api/src/l06_api/deps.py:88-100`）。前端 `web/src/lib/control-plane/operations/audits.ts:15` 用 `limit`，其余用 `pageSize` | 审计路由比其他路由早写，没跟上 `deps.page_params` 的档位约定 | 审计路由改用 `page_size`+`offset`（或让 `deps.page_params` 兼容 `limit` 别名），前端 `AuditQuery` 随生成契约统一 | 高（实测复现） |
| R04-12 | P2 | 整齐、可诊断 | 错误信封有两种形状：SPA 兜底 404 只有 `{code,message}`，缺 `details` 与 `request_id`；公开模型详情页因此只能「拉全量列表在内存里按 id 找」 | `probe_part2.json:D`：`GET /admin/public-models/does-not-exist` → `{"code":"NOT_FOUND","message":"not found"}`（**无 request_id**）；`GET /admin/does-not-exist-route` → 同形；`api/src/l06_api/spa.py:56-59`（`_spa_fallback` 直接返回固定 JSON）。对比同实例其它 404：`{"code":"NOT_FOUND","message":"upstream not found: …","details":{},"request_id":"…"}`。后端没有 `GET /admin/public-models/{id}`（OpenAPI 实测只有 GET 列表 / POST / PATCH / DELETE / PATCH batch），前端 `web/src/lib/control-plane/http-adapter.ts:318-334` 也没有 `getPublicModel`，`web/src/pages/models.tsx:804` 靠 `navigate("/models/public/"+row.id)` 后在列表数据里找 | SPA 兜底早于统一错误信封改造，没有补 `request_id`；后端缺「按 id 取单条」的详情端点（公开模型/上游模型/成员行都没有） | SPA 兜底 404 补 `request_id` 与 `details`；补 `GET /admin/public-models/{id}`（及上游模型、成员行）让详情页一次取数，不必拉全量 | 高（实测 + 源码核对） |
| R04-13 | P2 | 稳定 | 价目导入的校验错误不限条：5000 行错 → `details.errors` 5000 条；20000 行错 → 20000 条，422 响应体膨胀到数 MB（与 `docs/api-contract.md:78`「最多 10 条」的口径不一致） | `probe_part2.json:I`：5000 行 → 422 `message`「价目导入校验失败，全部未生效（5000 行有误）」、`details.errors` 长度 **5000**；20000 行（约 8MB）→ 422「价目导入请求格式不正确」、`details.errors` 长度 **20000** | 价目导入自己拼 `details.errors`，没复用后端统一的「错误列表最多 10 条」裁剪 | 裁剪到前 N 条（如 50）+ 追加「另有 X 条错误」；同时给导入体量设上限（行数/字节）并给 413 或 422 中文提示 | 高（实测复现） |
| R04-14 | P2 | 便捷 | 28 个后端操作没有前端消费者，其中 `POST /admin/upstreams/{id}/test-connection`（整体连通性探测）后端已实现但前端 adapter 完全没有；`POST/PATCH/DELETE /admin/model-targets` 与 `PATCH /admin/model-targets/batch` 也没有 | `endpoint_coverage.json`：后端 133 个操作，前端 `http-adapter.ts` 消费 105 个，未消费 28 个（清单见「专项测量」）；前端拼出的路径 100% 存在于后端（无幻觉端点） | 要么是端点建好没接（功能缺口），要么是前端用别的路径绕过了（例如成员改写走公开模型整页保存） | 逐条判定「接线 / 标记为内部端点 / 删除」，把「后端有、前端无」的差集做成一条 CI 检查 | 中（差集是实测事实；每条是缺口还是有意为之需逐条裁决） |
| R04-15 | P3 | 整齐 | `GET /admin/config/revisions` 的 `limit` 参数是空操作：前端 `config.revisions({limit})` 拼 `?limit=N`，后端只认 `page_size`（`?limit=5` 实测回 7 行＝全部，`?page_size=25&offset=3` 回 4 行＝offset 生效）；且同一个资源在两个 adapter 域里拼了两条不同的路径（`http-adapter.ts:409-416` 用 `page_size=25&offset=0`，`:542-547` 用 `limit=`） | 实测 `revisions?limit=5`→7 行、`?page_size=25`→7 行、`?page_size=25&offset=3`→4 行、`?page_size=5`→**422**（档位校验）；后端 `api/src/l06_api/routers_config.py:70-76` 只声明 `page_size/offset` | 两处 adapter 各写各的；`reports.revisions` 还把 `limit` 退化成 `slice(0, limit)`（最多 25 条） | 两处统一走 `page_size`+`offset`；配置版本页补翻页（当前超过 50 个版本同样会静默截断） | 高（实测） |
| R04-16 | P3 | 整齐 | 签发连接密钥的 body 里 `user_id` 必填但后端只认路径参数：`POST /admin/users/{user_id}/api-keys` 的 `ApiKeyIssue.user_id` 是必填字段（生成契约 `contract.ts:53-58`），而处理器用的是路径上的 `user_id`（`api/src/l06_api/routers_apikeys.py:497-517` 从不读 `payload.user_id`）；body 传错值也不会报错。前端因此必须把用户 id 重复塞两遍（`web/src/pages/client_keys.tsx:79-84` 注释已说明）。另外前端 `IssuedApiKey` 声明了 `mask`（`operations/client-keys.ts:11-15`），后端返回的是 `{id,name,key,key_hash,note}`，**没有 `mask`** | 生成契约里 `ApiKeyIssue.required = ["user_id"]`；实测 `POST /admin/users/{id}/api-keys {"name":"x"}` → 422 `missing user_id`（`probe_part2.json:C`） | 后端把 `user_id` 从 body 模型里去掉（路径已唯一确定），或改成可选并在 body 与路径不一致时 422；前端 `IssuedApiKey` 去掉不存在的 `mask` | 高（源码 + 实测） |
| R04-17 | P3 | 便捷 | 缺「按 id 取单条」的详情端点：公开模型、上游模型、成员行都没有 `GET …/{id}`，前端详情页只能拉全量列表在内存里按 id 找 | OpenAPI 实测：`GET /admin/public-models`（列表）存在，`GET /admin/public-models/{id}` 不存在；上游模型、成员行同理；对照 `GET /admin/upstreams/{id}`、`GET /admin/users/{id}`、`GET /admin/logs/{id}` 都存在。前端 `web/src/lib/control-plane/http-adapter.ts:278-353` 无对应 `get` 方法 | 资源建模时只建了集合路由 + 写路由 | 给三类资源补详情端点（顺带解决 R04-01 的取数放大） | 高（OpenAPI 实测 + 前端源码） |

### 附：确认为「不是问题」的点（避免下游工单重复排查）

- **ADR-016 字段级金额缺键实现一致**：中间件 `MoneyVisibilityMiddleware`（`api/src/l06_api/money_filter.py`）+ 词表 `field_filter.py:15-30` 对所有 `/admin` JSON 响应统一过滤。实测客户账号 `wangwu`：`/admin/charge/entries` 的 `cost_micro`、`/admin/billing/ledger` 的 `cost_micro`/`margin_micro`、`/admin/reports/overview` 的 `cost_micro`/`margin_micro`、`/admin/upstream-models` 的 `cost_input_per_1m`/`cost_output_per_1m`/`markup`、`/admin/prices/export` 的成本/倍率键**全部整键缺失**（不是 null），与 ADR-016「后端在序列化前删键」一致；`billing:spend` 可见的 `charge_micro`/`price_input_per_1m` 保留正常。
- **`request_id` 贯通正常**：422/200/401 响应都带 `X-Request-Id` 头，且与 body 的 `request_id` 一致；客户端自带 `X-Request-Id` 会被沿用（`probe_part2.json:K`）。前端 `reportFailure`（`http-adapter.ts:131-146`）把 `code：message（request_id …）` 拼进 toast/通知中心，可见。
- **状态码使用合理**：403 `FORBIDDEN`（缺权限键，含 `details.permission`）、404 `NOT_FOUND`、409 `CONFLICT`（删被引用上游返回 `details.models` + `target_count`）、422 `VALIDATION_ERROR`、503 `DATA_PLANE_UNAVAILABLE`（playground 无基座网关时带 `details.endpoint`）、502 `APPLY_FAILED`（`details.errors` 为字符串数组）均有实测样例。
- **两套适配器方法名同形**：`web/src/lib/control-plane/parity.test.ts`、`models-parity.test.ts`、`logs-parity.test.ts` 实跑通过（vitest 5.1.1，3 文件 7 用例全绿），没有「只有内存适配器实现」的前端分支；缺口只在**返回形状**（见 R04-07）。
- **旧入口 `web/src/lib/api.ts` 已彻底移除**：`web/src/lib/` 下无该文件，全仓 `import … from "@/lib/api"` 零命中。
- **契约生成检查通过**：`api/.venv/Scripts/python.exe ops/contract/gen_ts.py --check` → 「web contract 已是最新」，退出码 0。

## 专项测量

### 3.1 端点一致性表

| 资源 | 分页参数 | 排序 | 筛选 | 时间参数 | 错误信封 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| `/admin/upstreams` | `page_size`(25/50/100/200, 默认 50) + `offset` | 无 | 无 | `created_at_ms` | 标准 `{code,message,details,request_id}` | 裸数组，**无 total**；含 `alias`/`has_api_key`/`key_count`/`model_count`/`last_probe` |
| `/admin/upstream-models` | 同上 | 无 | 无 | `created_at_ms` | 标准 | 裸数组无 total；行内嵌 `upstream_name`；含 `availability{state,cooldown_until_ms,window_skip_until_ms}` |
| `/admin/public-models` | 同上 | 无 | 无 | `created_at_ms` | 标准 | 裸数组无 total；默认嵌 `targets[]`（含成员名）；**无 `GET /{id}`** |
| `/admin/model-targets` | 同上 | 无 | 无 | 无时间列 | 标准 | 裸数组无 total；行含 `public_model_id`（**无公开模型名**）+ `upstream_model_name` + `upstream_name` |
| `/admin/users` / `/admin/users/tree` | 同上 | 无 | 无 | `created_at_ms`/`updated_at_ms` | 标准 | 列表裸数组、树为 `{root_id,root_ids,total,nodes}` |
| `/admin/api-keys` | 同上 | 无 | 无 | `created_at_ms` | 标准 | 行含 `user_id`（**无用户名**，前端按 id 计数） |
| `/admin/availability-rules` | 同上 | 无 | 无 | `created_at_ms` | 标准 | 行含 `kind/scope/scope_id/recurrence/expires_at_ms/schedule_json` |
| `/admin/config/revisions` | `page_size`+`offset`（**`limit` 被忽略**） | 无 | 无 | `created_at_ms` | 标准 | 裸数组无 total；前端两条 adapter 路径不一致（R04-15） |
| `/admin/roles` | 同上 | 无 | 无 | 无 | 标准 | `{items,total}` 信封 |
| `/admin/permissions` | 无 | — | — | — | 标准 | `{groups,keys}` |
| `/admin/cost/entries` / `/admin/charge/entries` | 同上 | 无 | 无 | `created_at_ms` | 标准 | 裸数组无 total；`amount_micro` 靠 `x-money-amount-class` 归账 |
| `/admin/usage/events` / `ledger` / `daily` | 同上 | 无 | 无 | `created_at_ms`/`started_at_ms` | 标准 | 裸数组无 total；`usage/daily` 时间列名是 `day` |
| `/admin/billing/ledger` | 同上 | 无 | 无 | `created_at_ms` | 标准 | 裸数组无 total；前端写死 `page_size=100&offset=0` |
| `/admin/prices/upstream` | 同上 | 无 | 无 | `effective_from_ms` | 标准 | 前端写死 `page_size=200` |
| `/admin/prices/public-models` | **无分页**（全量返回） | 无 | 无 | 无 | 标准 | 裸数组；只读派生价 |
| `/admin/logs` | `page_size`+`offset` | `sort`(started_at/duration_ms/total_tokens/cost_micro/charge_micro) + `order` | `query`（`model:`/`upstream:`/`user:`/`key:`/`status:`/`latency>`/`ttft>`/`cache>`/`stream:`）+ `has_error` | `started_at_ms`/`completed_at_ms` | 标准 | **分页信封** `{items,total,next_offset}`；前端是唯一做全量翻页的列表页 |
| `/admin/audit-logs` | **`limit`(1..200)** + `offset` | `created_at_ms DESC, id DESC` | `action`/`actor` 子串 | `created_at`(ISO8601) | 标准 | 分页信封；**参数名与全站不一致**（R04-11） |
| `/admin/settings` / `schema` | 无 | — | — | `updated_at`(ISO8601) | 标准 | `{items}` / `{groups}` |
| `/admin/reports/overview` | 无 | — | `from_ms`/`to_ms`（**单边被忽略**） | 同左 | 标准 | 有 `response_model`（`ReportsOverviewOut`） |
| `/admin/reports/latency` | 无 | — | `range`/`from_ms`+`to_ms`（**必须成对**） | 同左 | 标准 | 有 `response_model` |
| `/admin/reports/heatmap` / `timeseries` / `flow` | 无 | — | 同上（**必须成对**） | 同左 | 标准 | 有 `response_model` |
| `/admin/reports/trend` | 无 | — | `metric`/`range`（**忽略 from/to**） | 同左 | 标准 | 无 `response_model`（文档已注明） |
| `/admin/reports/margin` | 无 | — | `from_ms`/`to_ms` | 同左 | 标准 | 有 `response_model` |
| `/admin/bills/my-spend` | 无 | — | `range`/`scope`/`user_id`/`tz`（**忽略 from/to**） | 同左 | 标准 | 无 `response_model` |
| `/admin/playground/stream` | 无 | — | — | — | 标准 | SSE 透传；非 2xx → 503 `DATA_PLANE_UNAVAILABLE`（`details.endpoint`） |
| `/admin/config/apply` / `rollback` | 无 | — | — | — | 标准 | 失败 502 `APPLY_FAILED`（`details.errors` 字符串数组 / `details.revision`） |

### 3.2 漂移清单（契约文档 ↔ OpenAPI ↔ 生成类型 ↔ 前端消费）

| 漂移点 | 契约文档 `docs/api-contract.md` | OpenAPI 实测 | 生成类型 `web/src/generated/contract.ts` | 前端消费 `web/src/lib/control-plane/` |
| --- | --- | --- | --- | --- |
| 面大小 | 98 路径 / 130 操作（:11） | **101 路径 / 133 操作 / 95 schema** | 95 个 schema 全部导出（0 漏） | 消费 105 个操作；28 个后端操作无消费者 |
| 响应形状覆盖 | §4.1 说报表五个端点已定型 | 18 个操作有具体 schema，92 个是 `Record<string,unknown>` | 只有 18 个操作能拿到具体类型 | 92 个操作的 wire 类型手写在 `web/src/types.ts`（5 处与生成类型重复、1 处死类型） |
| 价目对外价 | §4.3 仍有 `GET/POST /admin/prices/charge` | **不存在**（404） | 无 | 无 |
| 日志查询语法 | 文档全文未提 | `GET /admin/logs/query-syntax` 存在 | `LogQuerySyntaxOut` 已生成 | `logs.querySyntax()` 已接 |
| 成员写接口 | 文档只写 `GET /admin/model-targets` | 还有 `POST`/`PATCH /{id}`/`DELETE /{id}`/`PATCH /batch` | `ModelTargetCreate/Update` 已生成 | **全无消费者** |
| 上游连通性探测 | §3.2 有 `POST /admin/upstreams/{id}/test-connection` | 存在 | 无 response_model（dict） | **前端 adapter 没有该方法** |
| 公开模型详情 | 文档只有列表 | 无 `GET /admin/public-models/{id}` | — | 前端拉全量列表在内存找 id |
| 审计分页参数 | §2.4 用 `limit` | 只认 `limit`（`page_size` 被忽略） | — | `AuditQuery.limit`，与全站 `pageSize` 不同名 |
| 配置版本分页 | §4.5 未写参数名 | 只认 `page_size`/`offset` | — | 两处 adapter 分别拼 `page_size=25&offset=0` 与 `limit=` |
| 签发密钥 body | §3.4 只写「签发密钥，明文只返回一次」 | `ApiKeyIssue.user_id` **必填**但处理器只用路径参数 | `contract.ts:53-58` | 前端必须重复塞 `user_id`；`IssuedApiKey.mask` 后端不返回 |
| 错误文案口径 | §0.2 说 `details.errors` 是原始 Pydantic 列表 | 形状校验=对象数组；领域校验=字符串数组 | — | `errorLines()` 只认字符串数组 → 对象数组渲染成 `[object Object]` |
| 金额缺键 | §0.5 表格 | 中间件统一过滤（实测一致，无 null 化） | 报表 schema 里金额字段可选 | `types.ts:501 BillMoney` 手写 `cost_micro?: number \| null`，与「缺键不是 null」口径不一致（无害但冗余） |
| 状态词表 | §4.5 说「前端不再手写第三套词表」 | `RevisionStatus` 枚举在 schema 里 | `contract.ts:493` 已导出 | `lib/revision-status.ts:9` 又手写第三份 |
| 模型试验密钥 | §4.6 未提浏览器端密钥 | 端点忽略客户端 `Authorization` | — | 前端发送用户密钥并向用户承诺「随请求发 Authorization」 |

### 3.3 422 文案样例表（实测，隔离实例 3894）

| 场景 | 状态 | `message` | `details` | 文案类型 |
| --- | --- | --- | --- | --- |
| `page_size=30` | 422 | `page_size must be one of (25, 50, 100, 200)` | `{"page_size":30}` | 领域校验，英文 |
| `offset=-1` | 422 | `offset must be >= 0` | `{"offset":-1}` | 领域校验，英文 |
| `GET /admin/users?page_size=abc` | 422 | `request validation failed` | `{"errors":[{"type":"int_parsing","loc":["query","page_size"],"msg":"Input should be a valid integer…"}]}` | **Pydantic 原始对象数组** |
| `POST /admin/public-models {}` | 422 | `request validation failed` | `{"errors":[{"type":"missing","loc":["body","name"],"msg":"Field required","input":{}}]}` | **Pydantic 原始对象数组** |
| `POST /admin/users {}` | 422 | `request validation failed` | `{"errors":[{"type":"missing","loc":["body","name"],…}]}` | **Pydantic 原始对象数组** |
| `PUT /admin/auth/me {"role":"admin"}` | **200** | — | — | 多余字段被静默忽略（非 forbid） |
| `PUT /admin/settings {"values":{"not_a_key":"1"}}` | 422 | `unknown setting keys: not_a_key` | `{"unknown":["not_a_key"],"known":[…]}` | 领域校验，中文 |
| 上游重名创建 | 422 | `name already exists: open-bigmodel-cn` | `{"name":"open-bigmodel-cn"}` | 领域校验，英文 |
| 非法 `api_style` | 422 | `unknown api_style: bogus_style` | `{}` | 领域校验，英文 |
| `base_url` 非 URL | **201（不校验）** | — | — | 缺校验 |
| `PATCH /admin/public-models/{id} {"targets":[]}` | 422 | `公开模型至少需要一个成员（members）` | `{}` | 领域校验，中文 |
| `PATCH … {"cooldown_until_ms":1234}` | 422 | `公开模型不支持冷却：冷却只属于上游模型（ADR-025）` | `{}` | 领域校验，中文 |
| `PATCH … {"name":"   "}` | 422 | `公开模型名称不能为空` | `{}` | 领域校验，中文 |
| `PATCH … {"routing_mode":null}` | 422 | `routing_mode 不能为空` | `{}` | 领域校验，中文 |
| 价目导入未知模型 | 422 | `价目导入校验失败，全部未生效（1 行有误）` | `{"errors":[{"index":0,"id":null,"name":"…","message":"未知上游模型: …"}]}` | 领域校验，中文，**条数不限** |
| 价目导入 `schema_version=2` | 422 | `价目导入请求格式不正确` | `{"errors":[{"type":"value_error",…},{"type":"too_short",…}]}` | Pydantic 对象数组 |
| 价目导入带未知键 | 422 | `价目导入请求格式不正确` | `{"errors":[{"type":"extra_forbidden","loc":["upstream_models",0,"not_a_field"],…}]}` | Pydantic 对象数组 |
| `GET /admin/reports/flow?collapse=bogus` | 422 | `collapse 含未知阶段` | `{"collapse":["bogus"],"allowed":[…]}` | 领域校验，中文 |
| `GET …/flow?collapse=user,key,model,upstream,channel` | 422 | `collapse 后至少保留 2 个阶段` | `{"collapse":[…]}` | 领域校验，中文 |
| `GET /admin/reports/overview?from_ms=100&to_ms=50` | 422 | `from_ms must be less than to_ms` | `{"from_ms":100,"to_ms":50}` | 领域校验，英文 |
| `GET /admin/reports/latency?from_ms=100` | 422 | `from_ms and to_ms must be provided together` | `{"from_ms":100,"to_ms":null}` | 领域校验，英文 |
| `POST /admin/playground/stream`（无基座网关） | **503** | `基座网关不可达：All connection attempts failed` | `{"endpoint":"/v1/chat/completions"}` | 稳定错误码 |
| `POST /admin/playground/stream {"reasoning_effort":"bogus"}` | 422 | `request validation failed` | `{"errors":[{"type":"string_pattern_mismatch",…}]}` | Pydantic 对象数组 |
| `POST /admin/config/apply`（IR 不合法） | **502** | `IR 自校验失败，拒绝下发` | `{"errors":["上游 … base_url 不是合法的绝对 http(s) URL: 'not-a-url'…"]}` | 领域校验，中文，字符串数组 |

**结论**：422 文案分两族 —— 领域校验是**中文人话**（部分英文键名错误如 `page_size must be one of…`、`name already exists:…`），请求形状校验是 **Pydantic 默认英文对象数组**。前端只对前者有效（且只在两处页面用了 `describeApiError`）。

### 3.4 后端有、前端无消费者的 28 个操作（`endpoint_coverage.json`）

```
GET    /admin/billing/ledger           GET    /admin/charge/entries
GET    /admin/config/revisions/latest  GET    /admin/config/status
GET    /admin/cost/entries             GET    /admin/fx
PUT    /admin/fx                       POST   /admin/mcp-servers
PUT    /admin/mcp-servers/{X}          DELETE /admin/mcp-servers/{X}
POST   /admin/model-targets            PATCH  /admin/model-targets/batch
PATCH  /admin/model-targets/{X}        DELETE /admin/model-targets/{X}
GET    /admin/overview                 GET    /admin/reports/margin
GET    /admin/reports/trend            GET    /admin/unpriced
POST   /admin/unpriced/recompute       POST   /admin/upstreams/{X}/test-connection
GET    /admin/usage/daily              GET    /admin/usage/events
GET    /admin/usage/events/{X}         GET    /admin/usage/ledger
POST   /admin/usage/pull               GET    /admin/users/{X}
GET    /admin/users/{X}/balance/precheck
POST   /admin/users/{X}/balance/refund
```

（`{X}` 为路径参数占位。差集固化在 `endpoint_coverage.json` 的 `no_consumer` 字段；`frontend_only` 字段为空——前端拼出的路径 100% 存在于后端，没有幻觉端点。）

### 3.5 并发与幂等实测

| 场景 | 结果 | 证据 |
| --- | --- | --- |
| 两个会话同时 `PATCH /admin/public-models/{id}` 改 `note` | 两次都 200，**后写覆盖先写**，响应无 ETag/版本头 | `probe_part2.json:A` |
| 两个会话先后 `PATCH` 同一公开模型的 `targets`（全量替换） | 先写的成员调整被旧快照回灌整体抹掉 | `probe_part2.json:A2` |
| 两个会话并发 `POST /admin/config/apply` | 两次都 200，生成两条 revision（A→superseded、B→active），`artifact_hash` 相同 | `probe_part5_idempotency.json:1` |
| 串行两次 `apply` | 两次都 200，产生两条不同 id 的 revision（内容 hash 相同） | `probe_part5_idempotency.json:2` |
| 同一 revision 连发两次 `rollback` | 两次都 200，各留一档 | `probe_part5_idempotency.json:5` |
| `POST /admin/users` 同名连发两次 | 201 + 201，建出两个用户（`username` 自动 `-2`） | `probe_part5_idempotency.json:3` |
| `POST /admin/upstream-models` 同名连发两次 | 201 + 201，建出两行同名模型 | `probe_part5_idempotency.json:4` |
| `POST /admin/users/{id}/api-keys` 缺 `user_id` | 422（body 的 `user_id` 必填但被忽略） | `probe_part2.json:C` |

### 3.6 金额字段级权限抽查（ADR-016）

| 端点 | admin（有 `billing:cost`） | lisi / wangwu / finance（无 `billing:cost`） | 结论 |
| --- | --- | --- | --- |
| `/admin/reports/overview` | `cost_micro` `margin_micro` 在 | **两键缺失**（其余键在） | ✅ 符合 ADR-016 |
| `/admin/billing/ledger` | `cost_micro` `margin_micro` 在 | **两键缺失** | ✅ |
| `/admin/charge/entries` | `cost_micro` 在 | **缺键** | ✅ |
| `/admin/cost/entries` | 200 | **403** `FORBIDDEN`（缺 `billing:cost` 权限键，端点级拒绝） | ✅ |
| `/admin/upstream-models` | `cost_input_per_1m` `cost_output_per_1m` `markup` 在 | **三键缺失** | ✅ |
| `/admin/prices/export` | 成本/倍率键在 | **整键剔除**（只剩 `id/name/model_type`） | ✅ 与 §4.3 一致 |
| `/admin/prices/public-models` | `price_input_per_1m` 在 | 在（属 `billing:spend` 口径的对外售价） | ✅ |

## 可立即执行的小修

低风险、不改契约语义、可单独派工：

1. **前端 `errorLines()` 支持对象数组**（`web/src/lib/control-plane/errors.ts:43-49`）：`details.errors` 元素是对象时取 `loc.join(".") + ": " + msg`。改动只在前端，不动契约形状，直接消掉「[object Object]」。同时把 `web/src/pages/models.tsx:669` 等裸 `e.message` 的 onError 换成 `describeApiError`。
2. **SPA 兜底 404 补 `request_id`**（`api/src/l06_api/spa.py:59`）：与 `AppError` 信封对齐，两行改动。
3. **上游创建/改名校验 `base_url` 为绝对 http(s) URL**（`api/src/l06_api/routers_upstreams.py:93`）：与 `api_style` 同级校验，越界 422 + 中文文案；顺带避免坏上游堵死全部下发。
4. **`GET /admin/config/revisions` 前端改用 `page_size`+`offset`**（`web/src/lib/control-plane/http-adapter.ts:542-547`），并把 `http-adapter.ts:409-416` 的第二条路径合并到 `config.revisions`。
5. **审计分页参数统一**：把 `api/src/l06_api/routers_meta.py:172` 的 `limit` 改为走 `deps.page_params`（`page_size`+`offset`），前端 `operations/audits.ts:15` 随生成契约改名（这是**破坏性**变更，需与 R04-11 一起排期，勿单独合）。
6. **价目导入错误列表裁剪**（`api/src/l06_api/routers_pricing_io.py` 的导入校验处）：`details.errors` 截到前 50 条并追加「另有 X 条」。
7. **`lib/revision-status.ts` 改为消费生成契约**（`web/src/lib/revision-status.ts:1-10`）：`import { RevisionStatus } from "@/generated/contract"`，删掉手写字面量。
8. **`web/src/types.ts` 清理**：删掉死类型 `OverviewStats`（`types.ts:7`）与其 fixture 引用；把 `ConfigRevision`/`ModelParameters`/`UserPreferences`/`TransformSamplePhase`/`TransformSampleInput` 改成从 `@/generated/contract` re-export（照抄 `types.ts:163-171` 已有的做法）。
9. **`IssuedApiKey` 去掉不存在的 `mask` 字段**（`web/src/lib/control-plane/operations/client-keys.ts:11-15`）。
10. **修 `docs/api-contract.md` 的基线数字**（`:11` → 101 路径 / 133 操作）与 §4.3 的 `GET/POST /admin/prices/charge`（已退役，删掉），并补 9 个漏写操作。

## 待用户裁决

给决策票的输入：

**问题 1：裸数组列表端点要不要统一改成分页信封？**（对应 R04-01，是本票最贵的一条）
- 选项 A（推荐）：把公开模型 / 上游模型 / 成员行 / 用户 / 连接密钥 / 价目 等裸数组端点统一改成 `{items, total, next_offset}`，前端统一走 `ListEnvelope`（`web/src/lib/control-plane/types.ts:16` 的 `unwrapList` 已经能兼容两种形状）。代价：后端约 19 个路由改返回形状 + 前端 adapter 与 `types.ts` 同步；收益：截断彻底消失、契约与 `docs/api-contract.md:103-104`「分页信封只有两处」的说法一起改掉。
- 选项 B（较小）：契约不变，但约定「所有列表端点必须显式传 `page_size`（≤200）」，前端所有 `list*` 统一传 `page_size=200`，并在 >200 时提示。代价：仍会在 200 处截断，且需要一条「前端不漏传 page_size」的检查。
- 选项 C（最小）：只在契约文档写清「裸数组默认 50 行」，前端模型页加分页控件。代价：分页控件要自己造，且其它列表页仍无翻页。

**问题 2：写端点要不要引入乐观锁版本号？**（对应 R04-04）
- 选项 A（推荐）：给公开模型 / 上游 / 上游模型 / 策略配置加 `version` 字段，PATCH 支持期望版本，不匹配返 409 `CONFLICT`；前端在 409 时提示「已被他人修改」。
- 选项 B：只在公开模型（整页保存、冲突代价最高）先做，其余资源后置。
- 选项 C：不做，接受「后写覆盖先写」，但要在编辑页显式提示「本页数据是打开时的快照，保存会覆盖他人改动」。

**问题 3：模型试验的「调用密钥」输入框去留？**（对应 R04-03）
- 选项 A（推荐）：前端删掉该输入框，面板改写「模型试验始终使用系统内置试用身份，用量记在系统账户」。
- 选项 B：后端支持用请求头里的密钥代跑（并按该密钥归属计费），前端文案保持不变 —— 需要额外的鉴权与计费归属决策，成本较高。
- 选项 C：保留输入框但改成「只用于填写备注/标签」之类无歧义的东西（不推荐，等于换个名字骗人）。

**问题 4：422 错误文案统一到哪一族？**
- 选项 A（推荐）：后端把请求形状校验的 `details.errors` 归一成 `{loc, msg}` 字符串数组（与领域校验同族），前端 `errorLines()` 保持不变。
- 选项 B：保持后端原样，前端 `errorLines()` 兼容对象数组（见「小修 1」）。改动更小但把复杂度留在前端。

**问题 5：契约文档的权威性怎么保证？**（对应 R04-06 / R04-14）
- 选项 A（推荐）：在 CI 里加两条检查——① 文档基线数字与 OpenAPI 实测一致；② 文档端点表与 OpenAPI 的差集为空（允许显式白名单）。这样以后路由演进不会再让文档漂移。
- 选项 B：把 `docs/api-contract.md` 降级为「人读说明」，机器可读部分完全交给 `web/src/generated/contract.ts`，文档只写语义与口径（不再枚举端点）。适合端点多到枚举成本高于收益的阶段。

## 局限与未覆盖

- **未起基座网关**：本票只起了用户平台（`l06_api.app:create_app`，无 AG 二进制、无 OTLP 接收端），因此 SSE 契约、模型探测、模型测试结果、日志正文、连接密钥测试、下发热加载均**只做了静态核对**（读 `api/src/l06_api/routers_ops.py`、`api/src/l03_adapters/**`、前端 `web/src/lib/chat/sse.ts`），没有跑通一次真实流。R04-03 的结论基于代码路径（后端从不读客户端 `Authorization`），未用真实基座网关二次确认。
- **未做浏览器端验证**：并发双击穿透（R04-10 的前端部分）、模型试验密钥的实际表现、422 文案在界面上的最终呈现，都只做了源码级推断，没有用 Playwright 打开管理台截图取证。
- **并发只测了「两个管理员会话」**：没有测「同一管理员两个浏览器标签」「同一用户双击」「apply 与编辑交叠」等组合。
- **没有做压测**：R04-01 的截断阈值取自后端默认 `page_size=50`，未测更大数据量下各列表端点的实际响应时间。
- **未评估 N+1 / 请求瀑布的全量**：只逐条核对了公开模型、上游模型、成员行的内嵌字段；其它资源（用量事件、账本、审计）的行内是否需要回填名称没有逐条核对。
- **未读 `ops/experiments/ag-lab/.env.e15`、未发任何真实上游请求、未碰 3700/3600/8000 端口、未执行 docker 命令、未读写 `api/.data_store/`**（遵守研究约定 §4 红线）。
- **`seed_demo.py` 只在隔离临时库上运行过一次**（`SLIPSTREAM_DATABASE_URL` 指向 `.scratch/system-overhaul/evidence/04-api-contract/site/audit.db`）；该临时库在收尾时连同 `audit.db` 一并保留在证据目录，未删用户数据。
- **报告口径**：所有「路径数/操作数」都按 `ops/contract/gen_ts.py` 同源方式（内存库建 app 后取 `app.openapi()`）统计，与运行实例的 `/openapi.json` 结果一致（均为 101/133）。

## 证据索引

### 证据文件（均在本目录，`evidence/04-api-contract/`）

| 文件 | 内容 |
| --- | --- |
| `site/audit.db` | 隔离用户平台临时库（seed 演示数据 + 探测阶段造的 60 个公开模型 / 60 个上游模型 / 2 个用户） |
| `site/uvicorn.log` | 隔离实例启动日志（`Uvicorn running on http://127.0.0.1:3894`） |
| `openapi.json` | 隔离实例 `/openapi.json` 实测（101 路径 / 133 操作 / 95 schema） |
| `probe.py` / `probe_part1.json` | 第一部分：认证、错误信封、分页参数、列表形状、422 样例、金额可见性、标识口径 |
| `probe2.py` / `probe2.stdout.txt` / `probe_part2.json` | 第二部分：并发、幂等、状态码矩阵、公开模型 PATCH 语义、上游校验、Playground 流式、价目导入导出、报表窗口、request_id（`probe_part2.json` 里 5000/20000 条的 `details.errors` 已按 `{"__count__": N, "__first_5__": [...]}` 裁剪，原样保留在 `probe2.stdout.txt` 的对应小节） |
| `probe3.py` / `probe_part3_pagination.json` | 第三部分：分页截断实测（造到 >50 行后各列表端点返回长度） |
| `probe4.py` / `probe_part4_timefields.json` | 第四部分：时间字段口径与 `page_size`/`limit` 参数接受情况 |
| `probe5.py` / `probe_part5_idempotency.json` | 第五部分：清理坏上游后重测并发 apply、串行 apply、重复提交、rollback 幂等 |
| `map_endpoints.py` / `endpoint_coverage.json` | 前后端端点差集计算（133 vs 105） |
| `probe2.stdout.txt` | 上述脚本的完整控制台输出（未脱敏部分仅含演示账号与掩码，无明文密钥） |

### 用过的命令

```bash
# 契约生成检查
api/.venv/Scripts/python.exe ops/contract/gen_ts.py --check
# → 「web contract 已是最新：…/web/src/generated/contract.ts」，退出码 0

# 隔离用户平台（API 3894 / OTLP 4394）
ROOT="C:/Users/microsoft/worksapce/webdev/slipstream-agentgateway"
S="$ROOT/.scratch/system-overhaul/evidence/04-api-contract/site"; mkdir -p "$S/ag-config"
export PYTHONPATH="$ROOT/api/src" PYTHONUTF8=1 PYTHONIOENCODING=utf-8
export SLIPSTREAM_DATABASE_URL="sqlite:///$S/audit.db"
export SLIPSTREAM_DATA_PLANE_CONFIG_DIR="$S/ag-config"
export SLIPSTREAM_AG_DB_PATH="$S/ag-config/ag-data.db"
export SLIPSTREAM_WEB_DIST_DIR="$ROOT/web/dist"
export SLIPSTREAM_JOBS_ENABLED=0
export SLIPSTREAM_ADMIN_USERNAME=admin SLIPSTREAM_ADMIN_PASSWORD=audit-admin-pass
export SLIPSTREAM_SECRET_KEY=audit-only-secret-key SLIPSTREAM_COOKIE_SECURE=0
export SLIPSTREAM_AG_BINARY="" SLIPSTREAM_AG_LLM_PORT=0 SLIPSTREAM_AG_TRACE_PORT=4394
cd "$ROOT/api" && "$PY" scripts/seed_demo.py
cd "$ROOT/api" && "$PY" -m uvicorn l06_api.app:create_app --factory --host 127.0.0.1 --port 3894

# 抽查脚本（演示账号密码 admin12345）
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/04-api-contract/probe.py  http://127.0.0.1:3894 .scratch/system-overhaul/evidence/04-api-contract
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/04-api-contract/probe2.py http://127.0.0.1:3894 .scratch/system-overhaul/evidence/04-api-contract
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/04-api-contract/probe3.py http://127.0.0.1:3894 .scratch/system-overhaul/evidence/04-api-contract
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/04-api-contract/probe4.py http://127.0.0.1:3894 .scratch/system-overhaul/evidence/04-api-contract
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/04-api-contract/probe5.py http://127.0.0.1:3894 .scratch/system-overhaul/evidence/04-api-contract
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/04-api-contract/map_endpoints.py

# 前端适配器同形检查（只跑 3 个 parity 文件，未跑全量前端测试）
cd web && node_modules/.bin/vitest run \
  src/lib/control-plane/parity.test.ts \
  src/lib/control-plane/models-parity.test.ts \
  src/lib/control-plane/logs-parity.test.ts
# → 3 files / 7 tests 全绿（vitest 5.1.1）
```

### 端口与进程

| 端口 | 用途 | 状态 |
| --- | --- | --- |
| 3894 | 隔离用户平台 API（`l06_api.app:create_app`，临时库） | **已结束**（收尾时 `taskkill //PID <pid> //T //F`） |
| 4394 | 约定的 OTLP 遥测端口 | **未启动监听**——本票用的是 `l06_api.app:create_app`（不含组合根 `server:create_app`），没有遥测 intake，也未向任何上游发请求 |
| 3700 / 3600 / 8000 | 用户实例 / 基座网关 / WSL 转发 | **全程未触碰**（研究约定 §4 红线） |

### 本票未执行的命令（红线）

未执行 `git add/commit/switch/branch/stash/reset/checkout`；未运行 `npm install` / 格式化；未执行任何 `docker` 命令；未读写 `api/.data_store/`；未读取 `ops/experiments/ag-lab/.env.e15`；未运行全量 `pytest`（只跑了 3 个前端 parity 测试）。

## 勘误（2026-11-25 核对全部材料时）

- R04-15 引的 `api/src/l06_api/routers_config.py:542-547` 引错了文件（该文件共 83 行）。前端拼 `?limit=` 的地方是 `web/src/lib/control-plane/http-adapter.ts:542-547`；后端只认 `page_size` 的地方是 `api/src/l06_api/routers_config.py` 第 73 至 74 行。
- R04-07 与可立即执行的小修第 8 条里的 `types.ts:163-171`、`types.ts:7`，指的是 `web/src/types.ts`。
