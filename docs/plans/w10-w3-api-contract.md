# W10 · W3 接口契约 交底

- 前置读物：[`w10-00-basics.md`](w10-00-basics.md)。W0 至 W2 已完成。
- 依据：ADR-039；ADR-033 的后果一节（并发保护）；ADR-016（没有权限的字段在序列化前删掉）；`docs/GLOSSARY.md` 第 0 节的「管理接口」一行。
- 并行：两个工位。甲做后端，乙做前端。两边的文件不重叠，可以同时开工。乙的第二阶段（把各个列表页改成服务端搜索）要等甲的接口提交之后。
- 与实施票的对应（2026-11-25 核对时补）：甲-1 连同乙-1 的第一件事（请求层的路径）是同一张票 49——后端与前端请求层必须在同一个提交里换完路径，否则中间状态下界面调不通；甲-2 是票 50；甲-3 与甲-4 是票 51；乙-1 的其余部分是票 52，在票 49 之后可以与票 50、51 并行；乙-2 是票 53；甲-5 与甲-6 的接口清单闸是票 54，要等界面全部改完才能定白名单。
- 开工前记下基线：`/admin/` 这个前缀现在出现在大约 1900 处（界面 276、后端 164、测试 829、验收脚本 231、文档 406、开发代理 3）。这是研究在 2026-11-24 的计数，以你自己数出来的为准。

## 要达成的结果

1. 管理接口全部在 `/api/v1/` 下；`/api/` 下的每个操作没有登录一律 401。
2. 列表接口统一：服务端翻页、搜索、筛选、排序，返回带总数的信封。
3. 补四个按 id 取单条的接口；每一行带版本号；写接口对不上版本号回 409。
4. 错误返回只有一种形状。
5. 没有界面入口的操作按处置表接上或删除。
6. 接口清单闸与鉴权闸进 `verify` 与 CI。
7. 前端的列表、筛选、下拉选择全部改成服务端搜索，不再有「取一批当全部」的写法。

---

## 约定的形状（甲乙都照这个做）

**列表的请求参数**，每个列表接口都一样：

| 参数 | 说明 |
|---|---|
| `page_size` | 每页条数，只接受 25、50、100、200，默认 50 |
| `offset` | 从第几条开始，默认 0 |
| `q` | 关键词，各资源自己定义搜哪些列 |
| 其它筛选 | 各资源自己定义，例如状态、所属上游、时间窗 |
| `sort` | 排序，格式「列名.方向」，方向是 `asc` 或 `desc`。每个资源给出允许排序的列，不在清单里的回 422 |

**列表的响应**：

```
{
  "items": [...],
  "total": 1234,
  "total_capped": false,
  "next_offset": 50
}
```

- `total` 是总数。使用日志、账本这类大表数到 10000 就停，这时 `total_capped` 为真，`total` 是 10000，含义是「不少于 10000」。哪些表封顶由后端决定，在接口说明里写出来。
- `next_offset` 是下一页的起点，没有下一页时是 `null`。
- `items` 里每一行都带 `version`。

**错误的响应**，只有这一种形状：

```
{ "code": "CONFLICT", "message": "中文说明", "details": {...}, "request_id": "…" }
```

- 请求写错（422）：`details.errors` 是字符串数组，每一项是「字段：原因」，例如 `"name: 缺少必填项"`、`"page_size: 只接受 25、50、100、200"`。
- 版本号对不上（409）：`code` 是 `CONFLICT`，`message` 是「别人已经改过，这次没有生效」，`details` 里有 `latest_version` 与 `updated_at_ms`。
- 重名（409）：`code` 是 `CONFLICT`，`message` 写明哪个字段和什么重名。
- 没有匹配上的 `/api/` 路径：404，带 `request_id`。

---

## 工位甲 · 后端

碰这些文件：`api/src/l06_api/` 下的全部（`app.py`、`auth_middleware.py`、`spa.py`、`deps.py`、`schemas.py`、各 `routers_*.py`）、`api/src/l05_service/` 里为列表查询加条件与排序的函数、`api/tests`、`ops/checks/` 里的两个闸门与被改路径的脚本、`ops/contract/gen_ts.py`、`web/vite.config.ts` 与 `web/vite.config.smoke.ts`（只改代理那一行）。

### 甲-1 路径迁到 `/api/v1/`（单独一个提交，先做）

1. 后端：`api/src/l06_api/routers_*.py` 里路由装饰器与代码里的路径字符串，`"/admin/` 改成 `"/api/v1/`。只改路径字符串，不要动角色名 `admin`、用户名之类的词。
2. 登录检查：`api/src/l06_api/auth_middleware.py` 第 35 行现在按「路径以 `/admin` 开头」判断。改成「路径以 `/api/` 开头」。免登录的白名单（第 20 至 22 行）改成 `/api/v1/auth/login`、`/api/v1/auth/logout`、`/api/v1/health`，其它的都要登录。
3. 页面回退：`api/src/l06_api/spa.py` 的 `_API_PREFIXES`（第 29 行）已经把 `api` 列为接口前缀，不用改。把 `admin` 从里面去掉之前，先确认没有别的路径还在用它。
4. 测试与验收脚本：`api/tests`、`ops/checks`、`ops/contract`、`web/scripts` 里的 `/admin/` 一并改。
5. 开发代理：`web/vite.config.ts` 第 58 至 60 行已经把 `/api` 转发到 3700。`/admin` 那一条可以删。
6. 文档：`docs/api-contract.md` 重新生成。其它文档里的路径留给 W7。
7. 重新生成 `web/src/generated/contract.ts` 与 `ops/checks/routes.json`。

提交之前必须通过鉴权闸（甲-6）。

### 甲-2 列表统一

W2 之后还在的列表接口（按 `api/src/l06_api` 里带分页参数的读取接口找）：

| 资源 | 现在的路径 | 搜索的列 | 筛选 | 允许排序的列 |
|---|---|---|---|---|
| 上游 | `/upstreams` | 上游标志、展示名、接口地址 | 是否启用 | `name`、`created_at_ms`、`updated_at_ms` |
| 上游模型 | `/upstream-models` | 模型名、所属上游的名字 | 所属上游、是否启用、是否配价、模型类型 | `name`、`created_at_ms`、`updated_at_ms` |
| 公开模型 | `/public-models` | 对外模型名、备注 | 是否启用、是否自动生成 | `name`、`created_at_ms`、`updated_at_ms` |
| 成员 | `/model-targets` | 公开模型名、上游模型名 | 公开模型 | `priority` |
| 可用性规则 | `/availability-rules` | 备注所挂对象的名字 | 挂在哪类对象上、封禁还是冷却、是否生效 | `created_at_ms` |
| 连接密钥 | `/api-keys` | 密钥名、前缀 | 所属用户、状态 | `created_at_ms`、`last_used_at_ms` |
| 用户 | `/users` | 显示名、登录名 | 角色、状态、上级用户 | `name`、`created_at_ms`、`balance_micro` |
| 账本 | 见下面「合并」 | 备注、操作人 | 用户、种类、时间窗 | `created_at_ms` |
| 使用日志 | `/logs` | 全文检索（W2 已做） | 现有的筛选、时间窗 | `started_at_ms`、`duration_ms`、词元数、花费 |
| 审计日志 | `/audit-logs` | 操作、对象 | 操作人、动作、时间窗 | `created_at_ms` |
| 我的模型 | `/my/models` | 对外模型名 | 无 | `name` |
| 配置版本 | `/config/revisions` | 操作人、原因 | 触发原因（人工、自动、回滚）、状态、操作人、时间窗 | `created_at_ms` |

每个接口按上面的约定改。做法上抽一个公共的查询参数对象与一个公共的「取一页」函数，各资源只写筛选条件。

- 使用日志现在已经是信封（`routers_ops.py` 约第 383 行），审计日志也是（`routers_meta.py` 约第 172 行，参数叫 `limit`）。把审计的 `limit` 改成 `page_size`，走同一套档位。
- 数到 10000 就停的计数用 W2 留下的那个函数。
- 配置版本这一行原先漏了（2026-11-25 核对时补）：后端早已接受 `page_size` 与 `offset`（`api/src/l06_api/routers_config.py` 第 73 至 74 行），前端却一直拼 `?limit=N`，是个空操作（研究票 04 的 R04-15）。壳层取「最新一条」的那个调用先改成 `page_size=25&offset=0`，W5 的启动接口再替掉它。
- 关键词匹配：不分大小写、按连续片段匹配。PostgreSQL 上注意大小写与 SQLite 一致。
- 三个账本接口合并成一个：`/billing/ledger`、`/usage/ledger`、`/users/{id}/ledger` 现在各管一段。合并之后带「用户」筛选，可见范围由登录的人决定（客户只能看自己的，W2 已做）。

### 甲-3 详情接口与版本号

- 补四个按 id 取单条的：公开模型、上游模型、连接密钥、可用性规则。已有的用户、上游、使用日志、用量事件的详情接口照旧。
- 列表的每一行与详情都带 `version`。
- 写接口（修改已有的行）必须带 `version`。带上的是打开页面时的版本号，与库里的不一致就回 409，形状见上文。修改成功后版本号加一。
- 成员不单独校验版本号，跟着公开模型走。
- 设置行（W2 的 `settings` 表）按段校验：设置页、策略、护栏、MCP 四段各用各的版本号。
- 撞上唯一约束回 409，写明哪个字段和什么重名。做法是接住数据库的唯一约束错误，翻译成上面的形状。
- 机器写入不动版本号：余额扣减、密钥测试结果、汇率同步、任务状态。

### 甲-4 错误返回

- 请求写错：`api/src/l06_api/app.py` 第 136 至 149 行的处理函数现在把校验错误原样放进 `details.errors`，是对象数组。改成字符串数组「字段：原因」。常见的原因翻成中文（缺少必填项、类型不对、超出取值范围、不在可选项里），不认识的保留原文。错误条数最多 50 条，超过时另加一条「另有 N 条」。
- 价目导入的校验错误同样设上限。
- 页面回退的 404（`api/src/l06_api/spa.py` 里 `_spa_fallback` 返回的那个）补上 `details` 与 `request_id`。
- 报表的时间窗：`from_ms` 与 `to_ms` 只给一个就回 422，所有报表接口一致。「我的花费」现在完全忽略时间窗，改成支持。趋势报表接口删除（见甲-5）。
- 接口地址在上游保存时就校验（W1 已做），确认它走的是同一种错误形状。

### 甲-5 没有界面入口的操作，逐个处置

| 操作 | 处置 |
|---|---|
| `GET /users/{id}` | 保留，界面用它取用户详情 |
| `POST /users/{id}/balance/refund` | 保留，界面上接进账本抽屉（W5） |
| `POST /usage/pull` | 保留，接日志页的刷新按钮（W4） |
| `GET /config/status`、`GET /config/revisions/latest` | 保留，系统状态与配置版本页签要用（W4、W5） |
| `POST /upstreams/{id}/test-connection` | 删除。界面用的是逐把密钥的测试接口 |
| `GET /unpriced`、`POST /unpriced/recompute` | W2 已处理，确认都不在了 |
| `GET /billing/ledger`、`GET /usage/ledger` | 并进合并后的账本接口，删除 |
| `GET /usage/events`、`GET /usage/events/{id}` | 删除。日志页统一用日志接口，可见范围由后端过滤 |
| `POST`、`PATCH`、`DELETE /model-targets`，`PATCH /model-targets/batch` | 删除。成员随公开模型整页保存 |
| `POST /mcp-servers`，`PUT`、`DELETE /mcp-servers/{id}` | 删除。MCP 配置整份保存 |
| `GET /overview` | 删除。它是报表总览接口的别名 |
| `GET /users/{id}/balance/precheck` | 删除。余额检查在发请求前由后端做 |
| `GET /reports/trend` | 删除。与数据看板已有的趋势重复 |
| `GET /reports/margin` | 保留。W5 把它并进数据看板 |

### 甲-6 两道闸门

- **鉴权闸**：写一个测试。取应用的接口清单（`app.openapi()["paths"]`），对 `/api/` 下的每个操作发一个不带登录的请求，除了白名单（登录、登出、健康检查）都必须回 401。新增接口忘了挂权限时这道闸会拦住。
- **接口清单闸**：新增 `ops/checks/endpoint_inventory.py`。从接口清单得到全部操作；再从前端的请求层 `web/src/lib/control-plane/http-adapter.ts` 解析出界面实际调用的操作（路径里的参数占位统一成 `{name}`）。清单里有、界面没调用的操作，必须出现在白名单文件 `ops/checks/endpoint_whitelist.json` 里并写明原因（给测试、验收脚本或运维用的）。不在白名单里就失败。反过来，界面调用了但后端没有的操作也失败。

两道闸都接进 `verify` 与 CI。

### 工位甲的验收

1. 全仓搜 `/admin/`：后端源码、测试、验收脚本、前端源码里一处不剩（文档里的留给 W7）。
2. 鉴权闸通过。故意给一个接口去掉登录检查，闸会失败。
3. 接口清单闸通过，白名单里的每一条都有原因。
4. 每个列表接口在 300 条数据的临时库上：第一页 25 条、`next_offset` 是 25；翻到最后一页 `next_offset` 是 `null`；`q` 能搜到；`sort` 不在清单里回 422；`page_size=51` 回 422，错误信息是「page_size: 只接受 25、50、100、200」。
5. 用量事件表里放 10001 条以上数据，日志列表的 `total` 是 10000、`total_capped` 是真。
6. 两个请求先后改同一行：第一个带对了版本号成功，第二个带旧版本号回 409，`details` 里有最新的版本号。
7. 重名回 409，说明里写了和什么重名。
8. 上面的处置表逐行核对，在回执里打勾。

---

## 工位乙 · 前端

碰这些文件：`web/src/lib/control-plane/`（请求层、各操作的封装、类型）、`web/src/components/data-table.tsx`、各列表页与用到列表的组件、`web/src/lib/control-plane/errors.ts`、`web/src/generated/`（只重新生成）。

### 乙-1 基础设施（可以和甲同时开工）

- **请求层的路径**：`web/src/lib/control-plane/http-adapter.ts` 与内存实现（`memory-adapter.ts`、`memory/fixtures.ts`）里的 `/admin/` 改成 `/api/v1/`。重新生成 `contract.ts`。
- **列表的返回类型**：`web/src/lib/control-plane/types.ts` 里的 `ListEnvelope` 加上 `total_capped`。各操作的封装统一返回信封，不再返回数组。
- **错误显示**：`web/src/lib/control-plane/errors.ts` 的 `errorLines()` 按「字段：原因」的字符串数组显示；409 时把 `details.latest_version` 与 `details.updated_at_ms` 提供给调用方。
- **表格的服务端模式**：`web/src/components/data-table.tsx` 现在是一次拿到数据、在界面里翻页和筛选。加一种服务端模式：翻页、排序、搜索、筛选的变化都通过回调交给页面去请求，表格只负责显示当前页、总数与分页控件。`total_capped` 为真时总数显示「1 万条以上」。原有的本地模式保留给确实只有几行的地方。
- **输入即搜索的下拉**：做一个通用的组件。输入时防抖后请求列表接口的 `q`，显示前 25 条；支持单选，也支持翻到下一页。用它替换所有「先取一批当全部」的下拉。

### 乙-2 把各处改成服务端搜索（等甲的接口提交之后）

逐处改，每处的搜索与排序按甲-2 的表：

| 位置 | 现在的做法 | 改成 |
|---|---|---|
| 上渠道列表 `web/src/pages/upstreams.tsx` | 一次取回 | 表格的服务端模式 |
| 模型管理 `web/src/pages/models.tsx` 的两个页签 | 一次取回，成员数由前端把两个列表拼起来算 | 服务端模式；成员数用后端返回的数 |
| 价目 `web/src/components/pricing/` 与 `web/src/pages/pricing.tsx` | 写死取 200 条当全部 | 服务端模式 |
| 连接密钥 `web/src/pages/client_keys.tsx` | 写死取 200 条当全部；签发时选用户的下拉 | 服务端模式；选用户改成输入即搜索 |
| 用户管理 `web/src/pages/users.tsx` | 一次取回 | 服务端模式 |
| 账本抽屉 `web/src/components/users/ledger-drawer.tsx` | 写死取最近 200 条 | 服务端模式，接合并后的账本接口 |
| 使用日志 `web/src/pages/logs.tsx` 与日志里的模型筛选下拉 | 列表已是服务端，但模型下拉写死取 200 条 | 模型筛选改成输入即搜索 |
| 审计日志 | 参数名是 `limit` | 改成 `page_size`，服务端模式 |
| 配置版本页 `web/src/pages/config_revisions.tsx` | 取回一个数组，前端自己筛 | 服务端模式，走统一后的列表接口（触发原因的筛选在 W4 加） |
| 成员编辑器里选上游模型 `web/src/components/models/member-chip-flow.tsx` | 写死取 200 条当全部 | 输入即搜索 |
| 模型试验里选模型 | 一次取回 | 输入即搜索 |

另外两件事：

- 日志页的筛选：新请求发出时取消上一次还没回来的请求，避免旧结果覆盖新结果。
- 全仓搜 `page_size=200`、`page_size=200&offset=0` 这类写死的地方（研究记录是 `http-adapter.ts` 的第 338、507、575 行），全部清掉。`http-adapter.ts` 第 542 至 547 行的 `revisions` 还在拼 `?limit=`，一并改掉。

### 工位乙的验收

1. `npm run typecheck`、`npm run lint`、`npm test` 通过。
2. 全仓搜 `/admin/`，前端源码里一处不剩。
3. 全仓搜写死的 `page_size=200`，一处不剩。
4. 在 300 条数据的临时库上打开模型管理：第一页 25 条，翻到第 12 页是最后 3 条；搜一个名字只剩匹配的；按名称排序生效。
5. 保存时版本号对不上：界面提示「别人已经改过，这次没有生效」，表单里填的内容还在，有「加载最新内容」的按钮。
6. 提交一个缺字段表单：错误提示是「字段：原因」的中文行，不出现 `[object Object]`。
7. 构建输出到仓库外的临时目录，不覆盖 `web/dist`。
8. 配置版本页是服务端分页；前端的请求里不再出现 `?limit=`。

---

## 本波不做

- 侧栏重排、价目与角色改成页签、用户设置挪到头像菜单：W5。本波只把列表改成服务端搜索，页面的位置不动。
- 退款按钮、日志刷新按钮在界面上的接法：W4、W5。
- 毛利并进数据看板：W5。
- 冲突、重名、补算这几种反馈的具体文案与样式规范：W5 统一定，本波先做到能用。

## 回执里要写的

- `/admin/` 实际改了多少处，按目录分。
- 白名单文件的内容与每一条的原因。
- 哪些列表的总数封顶。
- 处置表逐行的核对结果。
- 前端还有哪些下拉仍是「一次取回」，为什么。
