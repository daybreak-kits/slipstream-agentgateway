# 123: 响应式矩阵逐项定位与修复

**What to build:** 响应式矩阵在审计时有 17 项失败没人说得清原因，其中 3 项是当时用的构建比代码旧，不算数。这一票把矩阵修到不依赖基座网关在线也能跑，并且每一项失败都有定位过的原因。

- 矩阵用的隔离站点单独起一套（不复用 3700），其中**一个上游指向仓库里的 `ops/experiments/ag-lab/mock_upstream.py`**，造数据不再依赖外部真实上游。维护者 2026-12-10（m31307）裁定：不走假适配器（`SLIPSTREAM_DATA_PLANE_ADAPTER=fake` 无运行时保护，加开关要改产品代码），隔离栈照常跑真实数据面。开工第一步先验证这条造数链走得通；走不通就停下来回报。
- 不为了迁就矩阵去改产品代码。发现的产品问题单列出来，交维护者定。
- 逐项定位剩下的 14 项失败，分清是造数据、断言过期还是脚本自己的毛病，能修的修掉。W14 票 111 至 113 的回执里已有部分成因（夹具没播种、两个超时、一个 404），从那里接着查。
- 超宽屏那 3 项用当前代码重新构建后复测，把结论写进回执。

审计时的矩阵日志与逐项结果在 `evidence/w13-audit/`（`w13-audit-matrix.log` 与同名目录）。需求口径见 `.scratch/system-overhaul/spec-w13-rectify-2026-12-09.md` 第 7 块与用户故事 35 至 38。回执按规格 Further Notes 的七项写。

**Blocked by:** 115、117、120、121

**Status:** resolved

- [x] 隔离站点跑真实数据面（不用假适配器），其中一个上游指向 `ops/experiments/ag-lab/mock_upstream.py`，造数链验证通过（写明怎么验证的）
- [x] 审计时的 14 项失败逐项有原因和处置（造数据、断言过期、脚本自己的毛病；修了还是不修及理由）
- [x] 超宽屏 3 项用当前构建复测，结论写进回执
- [x] 117、120、121 合入以后跑最后一轮，结果贴在回执里（通过数、失败数，每项失败的原因）
- [x] 没有为了矩阵改产品代码；发现的产品问题单列，交维护者定

## 进度

### 隔离栈与造数链（真实数据面）

- 栈：WSL Ubuntu 里复制部署目录为 `/home/ubuntu/workspace/docker/slipstream-matrix`（`.env` 改 `SLIPSTREAM_PORT=3710`、`AG_PORT=3610`），只起 gateway（`docker compose -p slipstream-matrix up -d --no-deps gateway`），用仓库已有的 `slipstream-agentgateway:local` 镜像里的 agentgateway v1.8.0；`docker-compose.override.yml` 发布 `15100:15000`（admin）与 `3610:3600`（proxy），把矩阵输出目录的 `server/ag-config` bind mount 到 `/data/ag-config`，加 `extra_hosts: host.docker.internal:host-gateway`。3700 的 `slipstream-git` 栈全程没碰。
- 矩阵站点仍是脚本自带的 Windows uvicorn（隔离端口 3777，SQLite 在 Windows），因为分流图播种要直接写这个 SQLite；AG 跑在容器里只读同一份渲染配置。
- mock 上游跑在 WSL 宿主：`python3 ops/experiments/ag-lab/mock_upstream.py --host 0.0.0.0 --port 8099`（`--host` 为本票新增，默认值仍是回环）。
- 造数链验证：`W13_MOCK_UPSTREAM_BASE_URL=http://host.docker.internal:8099/v1` 时，播种上游的 `base_url` 指向 mock，渲染出的 `config.yaml` 里 `providers[].params.baseUrl` 即该地址；矩阵跑完后重启 AG 容器（`docker compose -p slipstream-matrix restart gateway`），用公开模型名请求 `http://127.0.0.1:3610/v1/chat/completions`，响应 `content` 为 `ok`（mock 的固定回复），mock 日志同一时刻记录到该请求与 `x-slipstream-model` 头、以及 AG 换上的上游凭据。逐条命令与原始输出见 `.scratch/system-overhaul/evidence/w13r/mock-chain.txt`。
- AG 不热加载配置：`apply` 重写 `config.yaml` 后进程仍是旧配置，必须重启才生效。矩阵运行期间的 `/api/runtime` 可达即可通过下发确认；测真实转发前要重启一次。

### 审计 14 项逐项定位

| # | 用例 | 原因 | 处置 |
|---|------|------|------|
| 1 | drawer.375 | 断言过期：W11 票 82 起 `/models` 默认落在公开页签，页头主操作是「登记上游模型」；脚本仍去 `/models` 找「登记模型」 | 修脚本：`/models?tab=upstream` + 「登记上游模型」 |
| 2 | models-table.upstream.375 | 造数：隔离站点没有真实 AG 在线时，`POST /api/v1/upstream-models` 的 `save_and_apply` 要等 `wait_for_sync` 30 秒（`runtime_status.CONFIRM_DEADLINE_S`）；超时后 fixtures 缺上游模型 | 环境侧接真实 AG（admin 可达，确认不再干等 30 秒）；脚本侧把播种闩锁改成成功后置位 |
| 3 | models-table.public.375 | 级联：上游模型超时导致 `publicModelId` 未播种、公开页签无行 | 随 2 一起修（闩锁） |
| 4 | rollout-table.client-keys.375 | 脚本毛病：`assertShortViewportDialog` 把视口压到 375×400 后不恢复，后续 375 用例都在 400px 高视口里跑，表格区被挤成 0 高，分页条正好盖住表头点击点（审计截图就是 375×400） | 修脚本：try/finally 恢复视口 |
| 5 | public-edit.375 | 级联 + 断言毛病：`publicModelId` 未播种先超时；修掉后暴露「变脏后布局位移」是把编辑页内层滚动区的滚动当成了布局位移（`fill` 聚焦会滚动内层容器） | 修脚本：量测改用内容坐标（累计各滚动祖先的 scrollTop/scrollLeft） |
| 6 | member-board.375 | 级联：`publicModelId` 未播种，`goto` 到无效 id，`[data-slot="public-model-page"]` 8 秒超时 | 随 3 一起修 |
| 7 | drawer.768 | 同 1 | 同 1 |
| 8 | models-table.upstream.768 | 造数：表里没行所以没有横向滚动（scroll=client=718） | 同 2 |
| 9 | models-table.public.768 | 同 3 | 同 3 |
| 10 | public-edit.768 | 同 5 | 同 5 |
| 11 | public-edit.1536 | 同 5 | 同 5 |
| 12 | public-edit.regression | 级联：`public-model-page` 8 秒超时（`publicModelId` 未播种）；修掉后又暴露断言过期：必填字段标签渲染成「名称*」，`getByLabel("名称", { exact: true })` 匹配不到 | 修脚本：`getByLabel(/^名称/)` |
| 13 | member-board.1536 | 同 6 | 同 6 |
| 14 | runtime.console | 未复现：审计日志只记了「Failed to load resource: 404」没记 URL；审计所用构建比当前旧 | 补记资源 URL（`message.location().url`）后，当前构建 console error 0 条；不当作产品缺陷 |

### 超宽屏 3 项（当前代码重建后复测）

审计时 3 项失败是构建旧（指标卡 299/395/555px 对不上 6 列），不是代码问题。用当前工作树重建 `web/dist` 后复测：

- `ultrawide.1536`：满宽 1232px（左右各 32）、8 张指标卡各 195px、6 列（6+2）、搜索框 768px；
- `ultrawide.1920`：满宽 1616px、卡片 259px、6 列（6+2）；
- `ultrawide.2560`：满宽 2256px、卡片 366px、6 列（6+2）。

三项全部通过，无需改设计登记。

### 最后一轮（117、120、121 已合入）

`cd web && npx vite build` 重建 `web/dist` 后跑 `node ops/checks/responsive_matrix.mjs --out .scratch/w13r/matrix-run`：

**PASS 88 · FAIL 0**（报告 `.scratch/system-overhaul/evidence/w13r/report.md`，日志 `matrix-run.log`）。上一轮（同一份脚本、修复前）是 PASS 84 · FAIL 4，失败的 4 项正是 `public-edit.375`、`public-edit.768`、`public-edit.1536`（表格第 5、10、11 行）与 `public-edit.regression`（第 12 行），修完即清零。

## 回执

**一、这一票让维护者做完哪件事**
确认两件本票不该拍板的事：① 配置下发后 AG 进程不会自动加载新 `config.yaml`（本票靠重启容器验证），部署侧是否要加重启或等 AG 的文件监听，请维护者定；② 这套矩阵目前不在任何门禁里，是否要纳入定期跑或交付前必跑。

**二、做了什么，按提交列**
- `91570cf` w13(matrix): 定位 14 项失败并修矩阵造数与量测毛病
  - `ops/checks/responsive_matrix.mjs`：播种闩锁改成成功后置位；上游页签路径改 `/models?tab=upstream`；抽屉入口改「登记上游模型」；`SLIPSTREAM_AG_LLM_PORT` 允许环境变量覆盖；console 监听补资源 URL；`assertShortViewportDialog` 用 try/finally 恢复视口；变脏零位移改内容坐标；名称定位改前缀正则；播种上游支持 `W13_MOCK_UPSTREAM_BASE_URL`。
  - `ops/experiments/ag-lab/mock_upstream.py`：新增 `--host`（默认仍是 `127.0.0.1`）。
- 本提交：票面勾选与回执。

**三、验证了什么（命令与结果）**

| 命令 | 结果 |
|------|------|
| `node --check ops/checks/responsive_matrix.mjs` | 通过 |
| `python -m py_compile ops/experiments/ag-lab/mock_upstream.py` | 通过 |
| `node ops/checks/terminology_audit.mjs` | RESULT PASS（error 0 · warn 0 · 边界 0 · baseline 残留 0） |
| `node ops/checks/responsive_matrix.mjs --out .scratch/w13r/matrix-run`（接真实 AG + mock 上游） | PASS 88 · FAIL 0 |
| 造数链：`curl http://127.0.0.1:3610/v1/chat/completions`（公开模型名，经重启后的 AG） | 200，`content=ok`；mock 日志记录到转发请求 |

门禁说明：本票只跑了上表这些与本票相关的检查；`ops/verify.sh` 的默认模式与全量模式都没跑（15 分钟以上，由主会话统一跑）。矩阵全量一轮约 5 分钟。

**四、截图路径**
`.scratch/w13r/matrix-run/*.png`（88 项各一张，约 38MB，未入库）；报告副本在 `.scratch/system-overhaul/evidence/w13r/report.md`。

**五、负向自证**
- 视口泄漏：修复前那一轮 `375-rollout-client-keys.png` 是 375×400，表格区 0 高、点击被 `nav[data-slot="pagination"]` 拦截；恢复视口后同一用例通过（本票最后一轮 `rollout-table.client-keys.375` PASS）。
- 变脏零位移：修复前 375/768/1536 三档都报「备注字段 y=-711→218、-74→206、44→214」；改成内容坐标后三档 PASS（数值逐像素一致）。
- 名称标签：修复前 `public-edit.regression` 在 `getByLabel('名称', { exact: true })` 上超时 15 秒；改前缀正则后 PASS。
- 播种闩锁：修复前超时后 `fixtures.publicModelId` 永远 undefined，`public-edit.*`、`member-board.*`、`models-table.public` 成串失败；置位时机改到成功后，这些用例全部通过。

**六、与规格不同的地方、待维护者定的事、设计登记要改什么**
- 第一项按维护者 2026-12-10 裁定改写：不用假适配器，隔离栈跑真实数据面，一个上游指向 mock（票面文字已改）。
- 隔离栈只起 gateway 容器，矩阵站点仍是 Windows 上的 uvicorn（写 SQLite 给分流播种用），不是整套 compose。AG 配置目录用 bind mount 共享。
- AG 不热加载配置（见「一」）。
- 混合栈的 `SLIPSTREAM_AG_DB_PATH` 是 Windows 路径，AG 在 Linux 里把它当成文件名（配置目录下出现一个名字就是 `C:\Users\...\ag-data.db` 的文件）。不影响功能，只在「站点在 Windows、AG 在 WSL」这种组合出现；没有改产品代码。
- 设计登记没有需要改的：超宽屏三项在当前代码下已符合预期。

**七、没验证的**
- 全量门禁 `ops/verify.sh`（默认与全量）没跑。
- 3700 主栈没碰也没验证（归票 124 的会话）。
- AG 自动加载配置 / 部署侧下发即时性没验证。
- 审计那条 console 404 的具体 URL 已无法还原（审计日志没记 URL）。
- 矩阵刚跑完就把隔离栈 `docker compose -p slipstream-matrix down -v` 收掉了；留了 `.scratch/w13r/matrix-run/server/ag-config/config.yaml` 与报告作为证据，mock 进程已停。
