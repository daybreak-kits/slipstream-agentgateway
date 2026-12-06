# 103: 筛选项显示命中数量

**What to build:** 选项是有限集合的筛选项后面显示命中数量：上游渠道、公开模型、上游模型、连接密钥的状态，用户的状态与角色，日志的响应状态与结果分类。数量在其它筛选都生效的前提下算；拿不到、封顶、出错时不显示。远程搜索的下拉与关键词输入框不显示。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §10（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 93、94（列表页的结构定了才接）；97（和它改同一批列表页文件）；98（后端线，契约生成物是共用的）；102（日志页）

**Status:** resolved (2026-12-06)

- [x] 后端：每个列表的计数在其它筛选生效的前提下按目标筛选项分组，一次分组查询；权限跟列表接口一致
- [x] 新增的接口都过了端点清单那道门禁
- [x] 日志总数封顶时不返回计数，前端不显示
- [x] 前端：选项后面显示数量；计数与列表分开请求、随筛选变化、不阻塞列表；出错时不显示，不拿 0 冒充
- [x] 契约重新生成，CI 的 `--check` 通过
- [x] 测试：计数口径、项之间是且、封顶不返回、权限
- [x] 截图：日志页与上游渠道页展开下拉（1440×900，浅色与深色）
- [x] 远程搜索的下拉与关键词输入框没有显示数量
- [x] 后端只跑 `ruff check`；类型检查、lint、单元测试、前端静态检查、全量门禁通过

## 回执（w13-t103，2026-12-06）

**分支：** `w13/103`（工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t103`，从集成分支 `w13/ui-spec-alignment` HEAD `6e071bb` 开）
**提交：** `7b48053` 实现 + 测试 + 验收脚本；收工前 `git merge w13/ui-spec-alignment` 结果为 Already up to date（合入时集成分支 HEAD 仍是 `6e071bb`，无冲突）。本回执提交在本分支，由 lead 合入集成分支。
**证据目录：** `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/103/`（`run.log`、`report.md`、4 张截图）；负向自证在 `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/103-negative/`。

### 口径与做法

- **只给有限集合下拉显示数量**：上游渠道状态、公开模型状态、上游模型状态、连接密钥状态、用户状态、用户角色、日志的响应状态 + 结果分类。远程搜索下拉（模型 / 上游 / 用户）与关键词输入框不显示。
- **每条计数 = 丢掉本维度条件、保留其它所有筛选时，列表会返回的行数**（关键词、时间范围、地址预筛、其它维度的筛选都生效）。所以「全部」= 其它条件不变时的总数，与列表 total 一致。
- **一次分组查询**：upstreams / upstream-models / public-models 一条 `GROUP BY enabled`；api-keys 一条 `GROUP BY status`；users 一条 `GROUP BY role, status` 同时产出 status 与 role 两个维度；logs 一条条件聚合（CASE/SUM）同时产出响应状态与结果分类各选项。
- **独立接口而非并入列表响应**：计数是另一个问题（同一份列表数据要按 7 个维度各算一遍），独立请求不改变列表契约、不拖慢列表首屏；前端计数查询与列表查询互不等待。见「偏离与待裁定」1。
- **拿不到不冒充**：日志总数封顶（`total_capped`）时接口返回 `groups: []`，前端整组视为未知、不显示数字；请求出错/还在加载同样不显示。0 是量出来的，显示为「0」并禁用该选项。
- **「全部」桶键**统一 `__all__`（与前端 `SELECT_ALL_VALUE` 同值），避免与用户自定义角色 key `all` 撞车。

### 改动文件

| 文件 | 改动 |
| --- | --- |
| `api/src/l06_api/list_support.py` | 新增 `FILTER_COUNT_ALL_KEY`、`FilterCountGroupOut`、`FilterCountsOut`（groups 为空 = 未知） |
| `api/src/l06_api/routers_upstreams.py` | 抽出与列表共用的 `_list_filters`；新增 `GET /api/v1/upstreams/filter-counts`（一次 `GROUP BY enabled`） |
| `api/src/l06_api/routers_models.py` | 抽出 `_upstream_model_filters` / `_public_model_filters` / `_enabled_counts`（列表与计数同口径）；新增 `/api/v1/upstream-models/filter-counts`、`/api/v1/public-models/filter-counts`（公开模型计数是手工组 + 自动组的合集，故不按 auto_generated 过滤） |
| `api/src/l06_api/routers_apikeys.py` | 抽出 `_list_user_filters` / `_list_key_filters`（分支权限 + 关键词 + 归属预筛，列表与计数共用）；新增 `/api/v1/users/filter-counts`（role × status 一次分组，角色字典补齐 0）、`/api/v1/api-keys/filter-counts`（status） |
| `api/src/l06_api/routers_ops.py` | 新增 `GET /api/v1/logs/filter-counts`（query/q + from_ms/to_ms，权限 `logs:read`） |
| `api/src/l05_service/log_search.py` | 新增 `LogStatusCounts` + `status_filter_counts`：解析查询后丢掉 status/result 条件（同一维度），保留关键词与时间等其它条件，先 `capped_count` 判封顶，再一次条件聚合出各选项条数 |
| `api/tests/integration/test_filter_counts.py`（新增） | 13 个集成用例：六个列表各自「计数 == 带该选项的列表 total」、维度之间是且、封顶不返回、anon 401 与 customer 权限跟列表一致、6 条计数路由不被动态路由遮蔽 |
| `docs/api-contract.md`、`web/src/generated/contract.ts` | 用 `ops/contract/gen_ts.py` 重新生成：126 → 132 个操作，新增 `FilterCountsOut` / `FilterCountGroupOut` 与 6 行端点（生成物与后端同一提交） |
| `web/src/lib/control-plane/types.ts` | `FilterCountsQueryArgs` + `filterCountsQueryString`（与 `listQueryString` 同口径，空值不写） |
| `web/src/lib/control-plane/operations/filter-counts.ts`（新增）、`operations/{upstreams,client-keys,models,users,logs}.ts` | 六个 wire 方法的查询类型与 `filterCounts` 接口声明（计数按独立接口分组） |
| `web/src/lib/control-plane/http-adapter.ts` | 六个 creator 各加 `filterCounts`：`base + "/filter-counts" + filterCountsQueryString(...)`，日志用 `URLSearchParams` 传 query/from_ms/to_ms |
| `web/src/lib/filter-counts.ts`（新增）+ `filter-counts.test.ts`（新增）、`web/src/lib/use-filter-counts.ts`（新增）、`web/src/lib/control-plane/http-filter-counts.test.ts`（新增） | 计数查表（未知维度/未知选项 → `undefined`，绝不回落 0）+ React Query hook（`queryOptions.list()` 档位，无 placeholder，数据未到即未知）+ 6 条适配器路径断言 |
| `web/src/components/ui/select.tsx` | `SelectOptionItem` 增加 `count?/alwaysEnabled?`，`SelectItem` 增加 `count` 并在 `ItemText` 之外渲染「数字」span（`data-slot="select-option-count"`，tabular-nums、text-2xs、text-faint）；`count === 0 && !alwaysEnabled` 时禁用；`OptionItems` 全量透传 |
| `web/src/components/ui/filter-select.tsx`（新增） | `FilterSelect`：值 + 选项 + 计数查表 + aria-label + 可选 className 的有限集合筛选下拉；全部项始终可选，0 条禁用 |
| `web/src/components/models/table.tsx` | `ModelsTable` 新增 `filters?: ReactNode` 槽（类型筛选之后、`toolbarEnd` 之前），供状态等有限集合筛选接入 |
| `web/src/components/models/public-models-tab.tsx` | 新增「模型状态」筛选（URL `status` + FilterTags + 计数）；手工组与自动注册组都按同一 `enabled` 条件查后端（缺省「全部状态」仍不按 enabled 过滤，保持票 82 行为）；`hasActiveFilters` 纳入状态 |
| `web/src/components/models/upstream-models-tab.tsx` | 新增「模型状态」筛选（URL `status` + FilterTags + 计数），与 `model_type` 同时生效；`hasActiveFilters` 纳入状态 |
| `web/src/components/models/public-models-group.ts` + `public-models-group.test.ts` | `publicModelsListQuery` 支持可选 `enabled`（两组同口径）；测试补「显式选状态时把 enabled 交给后端」「缺省不按 enabled 过滤」 |
| `web/src/components/users/users-panel.tsx` | 列表视图工具条新增「用户角色」下拉（选项来自 roles 字典，选中写 URL `role`，旧 `?role=` 预筛入口仍可用并作为初值）；状态与角色两组计数；树视图不请求计数（仍是客户端过滤） |
| `web/src/pages/upstreams.tsx`、`web/src/pages/client_keys.tsx` | 状态下拉换 `FilterSelect`，选项后显示计数（0 条禁用/写明） |
| `web/src/pages/logs.tsx` | 状态分组下拉的 9 个选项带计数（按已应用的 query / from_ms / to_ms）；「全部状态」始终可选；封顶/出错不显示数字 |
| `web/scripts/check-ui-foundation.mjs` | W7 状态列检查从「页签整段源码不含 `key: "status"`」收紧到只看列定义区，避免与票 103 合法新增的筛选条件键 `key: "status"` 误撞（原断言会误报，见负向自证 3） |
| `ops/checks/acceptance/w13_t103_filter_counts.mjs`（新增） | 浏览器验收：隔离站点（临时 SQLite，API 3937 / web 3938），1440×900 Edge，13 项断言 + 4 张截图 |

### 验收项实测

1. **后端口径（13/13 集成用例 PASS，`tests/integration/test_filter_counts.py`）**
   - upstreams：`{__all__:3, enabled:2, disabled:1}`；`q=alpha` → `{1,1,0}` 且等于带该筛选的列表 total。
   - upstream-models：`{4,3,1}`；`model_type=embedding` → `{1,1,0}`；`q=glm-5` → `{3,2,1}`。public-models：`{3,2,1}`；`q=flagship` → `{2,2,0}`。
   - users 两个维度互相保留：每个选项的 count == 带该选项的列表 total（role/status 组合与 `q=carol` 都断言）；api-keys：`user_id=user_b` → `{__all__:1, active:0, disabled:1}`。
   - logs：`{__all__:6, ok:2, error:4, 2xx:2, 4xx:2, 5xx:2, timeout:1, client_abort:1, upstream_error:1}`；`query="status:2xx"` 结果不变（本维度被丢掉）；`query="model:pub-a"` → `{all:2, ok:2, 2xx:2, error:0}`。
   - 封顶：monkeypatch `capped_count` 返回 `capped=True` → 响应 `{"groups": []}`。
   - 权限：6 对（计数路径, 列表路径）anon 均 401 且相等、customer 与列表状态码相等；6 条计数路径均 200（证明排在 `/{id}` 动态路由之前）。
2. **端点清单门禁**（`ops/checks/endpoint_inventory.py` PASS）：后端 132 个操作、界面调用 129 个、白名单 3 条（未新增白名单）；自证通过。
3. **日志封顶不返回、前端不显示**：后端用例见上；前端 `filter-counts.test.ts` 断言「没有计数时整组未知，不拿 0 冒充」；浏览器实测见「没验证」第 2 条。
4. **前端交互（验收脚本 13/13 PASS，PASS id 与数字见下）**
   - `upstreams.counts.parity`：全部 4 / 启用 4 / 关闭 0，与 `GET /api/v1/upstreams/filter-counts` 一致；下拉展开时列表仍有 4 行（计数请求不阻塞列表）。
   - `upstreams.zero-count.disabled`：关闭 = 0 且禁用；「全部」= 4 可选。
   - `upstreams.counts.follow-search`：搜索 nebula → 全部 1 / 启用 1，与 api `q=nebula` 一致。
   - `client-keys.counts.parity`：全部 5 / 启用 5 / 已关闭 0。
   - `public-models.status-filter`：全部 24 / 启用 24 / 关闭 0；选「启用」后 URL `tab=public&status=enabled`，列表非空。
   - `upstream-models.status-filter`：全部 16 / 启用 16 / 关闭 0。
   - `users.role-filter-and-counts`：全部角色 6 / 客户 3（接口 role 组 `{"admin":2,"customer":3,"reseller":1,"__all__":6}`）；点客户后 URL `role=customer`、表格出现客户行。
   - `users.status-counts-follow-role`：`role=customer` 下 全部 3 / 启用 3 / 关闭 0（状态计数随角色变化）。
   - `logs.counts.groups`：全部状态 52 / 全部成功 50 / 全部错误 2 / 2XX 50 / 4XX 1 / 5XX 1；超时、客户端断开、上游错误均为 0 且禁用；「全部状态」即使为 0 也可选。
   - `logs.zero-count-keyword`：关键词无命中 → 9 项全 0，除「全部状态」外均禁用，列表空态「没有匹配的日志」可见。
   - 截图：`upstreams-status-counts-light-1440x900.png` / `upstreams-status-counts-dark-1440x900.png`（「全部 4 ✓ / 启用 4 / 关闭 0」）、`logs-status-counts-light-1440x900.png` / `logs-status-counts-dark-1440x900.png`（响应状态 2/50/50/1/1、结果分类 0/0/0）。数字右对齐、小号 faint，勾选在右，无溢出与遮挡。
5. **契约**：`api/.venv/Scripts/python.exe ops/contract/gen_ts.py` 重新生成；`--check` exit 0。
6. **测试与静态检查**（收工前在合并后的工作树复跑）
   - 后端：`pytest tests/integration/test_filter_counts.py -q` → 13 个用例全过（EXIT 0）；`ruff check src` → All checks passed（只跑 ruff check，未跑 ruff format）；`mypy_ratchet.py` → 0 条错误、零新增；`authz_gate.py` → 129 个受保护操作 / 3 条白名单、自证通过；`schema_gates.py`、`import_lint.py` → clean。
   - 前端：`npx tsc --noEmit` exit 0；`npx eslint src` exit 0；`npx vitest run` → `Test Files 99 passed (99)` / `Tests 801 passed (801)`（含新增 `filter-counts.test.ts` 4 条、`http-filter-counts.test.ts` 5 条、`public-models-group.test.ts` 新增 1 条）；`node web/scripts/check-ui-foundation.mjs` → 156/156。
   - 仓库门禁：`endpoint_inventory.py` 132/129/3 PASS；`gate_list_consistency.mjs` 1/1 PASS；`terminology_audit.mjs --strict` RESULT PASS（error 0 / warn 0 / 自证 5/5）；`ops/contract/gen_ts.py --check` exit 0。
7. **远程搜索与关键词框没有数字**（`logs.free-text-no-count` PASS）：关键词输入框为空；点开「按公开模型筛选」远程下拉后 `[data-slot="select-option-count"]` 数量 = 0。

### 负向自证（引入违规 → 失败 → 撤销 → 通过）

| # | 检查 | 引入的违规 | 失败输出（摘要） | 撤销后 |
| --- | --- | --- | --- | --- |
| 1 | `filter-counts.test.ts`（未知不冒充 0） | 把 `countOf` 的未知分支从 `undefined` 改成 `0` | `Tests 2 failed \| 2 passed`，失败断言「没有计数时整组未知，不拿 0 冒充」「未知维度/未知选项返回 undefined」 | 4 passed |
| 2 | 浏览器验收 `w13_t103_filter_counts.mjs` | `ui/select.tsx` 的计数 span 恒不渲染（`count === undefined` → `true`），构建到 `build103-broken` | EXIT 1，12 条 FAIL，全部是「<下拉名>：下拉选项没有全部显示命中条数」 | 还原后重建 `build103`，13/13 PASS |
| 3 | `check-ui-foundation.mjs` 状态列检查 | 在 upstream-models-tab 的 `columns` 列定义区临时插回 `{ key: "status", label: "状态", cell: () => null }` | `155/156 checks passed`，未通过契约正是「上游模型表不得保留状态列…」 | 156/156（并确认修订后的检查不再被 `FilterTags` 的 `key: "status"` 误报） |

### 交底 §0.4 四件事（本票改动文件核对）

1. **Badge → StatusBadge**：6 个页面/组件里的 `<Badge>` 都是分类标签（API 风格、路由类型、模型类型、角色名等），状态语义本来就走状态图标 + 行底色，不换。
2. **手写「保存中…」+ disabled → `Button loading`**：本票改动文件没有手写加载文案，也没有新增按钮加载态。
3. **[var(--…)] 与视觉裸值 → token**：本票未新增裸值；`FilterSelect` 与计数 span 全部用既有 token 类名（`text-2xs`、`text-faint`、`tabular-nums`）。`ops/checks/ui_bare_values_baseline.json` 里这 6 个页面/组件均无条目。
4. **错误/警示提示带动作**：列表错误态沿用既有的错误说明 +「重试」；计数是辅助信息，请求出错时按规范 6.7「拿不到不显示」，不给计数单独弹错（列表本身照常可用，点列表刷新会连带重取计数）。

### 偏离与待裁定

1. **补了三个现界面不存在的下拉（公开模型状态、上游模型状态、用户角色）**：票面逐字点名这些有限集合筛选项，但改前只有上游渠道/密钥/用户状态与日志状态；经 lead 裁定选「补齐下拉 + 计数」，理由是这样才覆盖票面点名的全部筛选项、属补全票面而非扩大范围。请维护者复核这个判断。
2. **计数用 6 个独立接口，不并入列表响应**：计数是另一个问题（同一份列表要按多个维度各算一遍），独立请求不改变列表契约与首屏耗时；代价是每页多 6 个（按页签实际为 2 个）小请求，落在 `queryOptions.list()` 缓存档位内、随筛选条件变化。
3. **计数维度键命名**：upstreams / upstream-models / public-models 用 `"enabled"`；api-keys、users 用 `"status"`（users 另有 `"role"`）；logs 用 `"status"`（同一组里含响应状态与结果分类）。「全部」桶统一 `"__all__"`（与前端 `SELECT_ALL_VALUE` 同值）。
4. **用户角色「全部」用 `SELECT_ALL_VALUE`**，选中「全部角色」时 URL 里 `role` 写空串（与票 92/93 的空值语义一致）；旧 `/users?role=<key>` 入口保留并作为下拉初值；树视图仍是客户端过滤、不请求计数。
5. **`ModelsTable` 新增 `filters` 槽**、**`public-models-group.ts` 扩展 `enabled`**：两个模型页签的状态筛选需要接入工具条与同屏两组查询；不新增组件族，只在既有 props/query helper 上开口。
6. **日志计数跟「已应用条件」**（点「查询」后写入 URL 的 query / 时间范围），草稿改动不会让数字跳动——与日志页「输入草稿 → 点查询才生效」的交互模型一致；回执在此写明避免被当成缺陷。
7. **`web/scripts/check-ui-foundation.mjs` 的状态列检查口径收紧**：原断言拿页签整段源码代理「没有状态列」，票 103 合法新增筛选条件键 `key: "status"` 会误报；已改成只查列定义区并做正负自证。属「检查跟着实现走」，不新增规范条款。
8. **公开模型计数 24 而非 seed 注释里的 8**：自动注册的公开模型也参与计数，符合「手工组 + 自动组同屏，计数是两组合集」的口径，不是缺陷。

### 设计登记要改什么（归票 104）

- `DESIGN.md` 列表页/筛选一节登记新的有限集合筛选原语 `FilterSelect`（`web/src/components/ui/filter-select.tsx`）与「名称（N）」显示约定：计数与列表分开请求、随其它筛选变化；0 条显示「0」并禁用（「全部」始终可选）；拿不到 / 封顶 / 出错时不显示数字（不拿 0 冒充）。规范 6.7 已有「筛选项后面显示命中数量」条款，不需要新增规范条款。

### 没验证

- **全量门禁 `ops/verify.sh`（约 16 分钟）没跑**：按分工由 lead 在集成分支统一跑；本票跑了 ruff、mypy ratchet、authz、schema、import-lint、端点清单、契约 check、前端四项与浏览器验收。
- **日志封顶（`total_capped`）不显示计数的浏览器实测没做**：造 10000+ 事件成本高，由后端 `monkeypatch capped_count` 用例 + 前端 `filter-counts.test.ts`「未知不显示」覆盖；浏览器只验证了正常与 0 命中两种情况。
- 只测 Edge（Playwright `msedge` channel）1440×900；Firefox、Safari 没验证；深色只截图目检，未逐项量对比度。
- 下拉的键盘操作与屏幕阅读器朗读计数没验证。
- 计数接口没在 PostgreSQL 方言下跑集成测试（本仓集成测试用 SQLite；日志关键字分支沿用既有实现，本票没改）。
