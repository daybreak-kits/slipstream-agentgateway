# 175: 错误日志带上游响应内容

**What to build:** 失败请求在日志里只显示「错误：upstream 400」——这段短文本是前端用状态码拼出来的；尝试链里的报错原文来自基座网关回流的属性，两条正文通道里都没有上游返回的响应体。只读核查确认：基座网关只在连接失败时写错误详情，上游调用记录里的错误字段是失败描述不是响应体，网关自己的请求正文表装的是成功应答。唯一拿得到的是下游响应体，而网关对上游 4xx/5xx 原样透传，两者等价。本票新增采集，把上游错误响应内容落到日志里。

- 采集：渲染层在访问日志的附加表达式里加一条，取下游响应体的前缀（网关对上游 4xx/5xx 原样透传，前缀即上游错误响应内容）；随请求属性进既有的附件通道，不新增表
- 落库：附件表的写入门槛从「有正文」放开为「有正文或有错误体」，否则失败请求采到了也不落库；回执写明该表行数与保留量的变化
- 截断与脱敏：落库前截断到 8 KB 并脱敏（上游错误体常回显请求片段）；不得写进结果分类、错误类型或尝试链报错原文。脱敏器由本票新建（票面原文写「用既有脱敏器」，仓库里没有可用于自由文本的既有实现，已按实际改写票面；不改代码）
- 开关：错误体采集不跟随「是否存正文」那个开关（默认配置下也要看得到），只跟随访问日志总开关；渲染层与能力登记同步
- 展示：列表行错误摘要带一段上游响应内容（沿用现有摘要长度上限），详情抽屉给全文；取不到时写「上游未返回响应内容」
- 降级：若实测基座网关 1.8 上这条表达式读不到响应体（1.7 上同类表达式曾静默失效），维持现状并按上一条写明未取得，回执写明实测结论与证据
- 不改超时／客户端断开／上游错误三类结果分类口径

需求口径见 `.scratch/system-overhaul/spec-w16-field-issues-2026-12-14.md` 第 1 块与用户故事 1、2。
规范条款见 10.5、11.4、9.4、23.4（只写编号，不复述原文）。
证据（文件与行号快照）见实施交底 `docs/plans/w15-audit-remediation.md` 第 8 节附录的票 175 条。

**裁定（2026-12-15）**：按「新增采集」做，不是纯关联展示；接受「下游响应体等于上游错误体」的等价（网关对上游 4xx/5xx 原样透传）；允许网关缓冲响应体前缀；错误体采集不跟随正文开关；附件表写入门槛放开；截断上限 8 KB。

**Blocked by:** 无（可立即开工）

**Status:** resolved

- [x] 失败请求在列表行与详情抽屉能看到上游响应内容（组件级：路由链折叠行摘要 + 展开区全文、抽屉独立块，见回执三）
- [x] 默认配置（不存正文）下也能看到（采集只跟随访问日志总开关；集成测试断言 has_payload=false 时也有内容）
- [x] 截断与脱敏有检查覆盖
- [x] 结果分类口径未变（超时／客户端断开／上游错误三类未动，集成测试断言有体无体归类一致）
- [x] 实测结论写进回执（读得到，未启用降级方案）
- [x] 留一条检查
- [ ] 门禁：`ops/verify.ps1` 通过（写明默认档还是全量）；本票留下的那条会失败的检查在修复前失败、修复后通过（规范 23.4 第 3 步）。现状：定向门禁全绿，「修复前红／修复后绿」已做（回执五）；`ops/verify.ps1` 未跑，全量门禁按批次约定由 lead 收尾统一跑
- [ ] 截图：一条 4xx 失败日志的列表行与详情抽屉（修复前后各一张）。未做，见回执七

## 回执

### 一、维护者做完的事

失败请求（上游 4xx/5xx）的日志里，直接能看到上游返回了什么：列表行的路由链折叠行带一段摘要，详情抽屉给全文；默认配置（不存正文）下也有，取不到时是「上游未返回响应内容」而不是空白。

### 二、做了什么（按提交）

分支 w16/t175，worktree .scratch/w16-worktrees/t175。

- `e0a36fc` w16(api)：采集与落库。
  - `api/src/l03_adapters/agentgateway/render.py`：访问日志附加表达式增 `upstream_error_body`，取值在网关侧先按 8 KB 截断、遮掉三类凭据形状，再编码成 base64（成功响应给空串；只跟随访问日志总开关，不看「是否存正文」）。
  - `api/src/l03_adapters/agentgateway/usage.py`：把属性里的 base64 解成明文（非法 base64 回落原文），走既有请求属性通道，不新增表。
  - 新增 `api/src/l02_domain/redaction.py`：先脱敏（Bearer、`sk-` 前缀密钥、authorization/api_key/access_token/refresh_token/password/secret/client_secret 名值对）再按 8 KB 截断（UTF-8 字节、落点保字符边界）。顺序不能反：先砍会把跨界凭据切成半截导致漏脱敏。
  - `api/src/l05_service/usage_ingest.py`：附件表写入门槛由「有正文」改为「有正文或有错误体」。
  - `api/src/l05_service/log_search.py` 与 `api/src/l06_api/list_models.py`：`LogItemOut` 增 `upstream_error_body`，列表按页一次查询附件取回，详情同字段（详情与列表同构）。
  - `api/src/l03_adapters/agentgateway/adapter.py`：能力登记 `observe.upstream_error_body`（1.8.0）。
  - 测试：新增 `api/tests/unit/test_log_error_body_capture.py`（10 条）、`api/tests/integration/test_logs_upstream_error_body.py`（4 条）；`test_render_v2.py` 的 add 断言补该键；金样 `api/tests/contract/fixtures/ag_1_7_full_config.yaml` 与 TS 契约 `web/src/generated/contract.ts` 重生成。
- `402260e` w16(ui)：展示。
  - `web/src/components/logs/error-summary.ts`：摘要与缺失文案（`upstreamBodySummary` 压成一行并按既有 60 字上限截断；`upstreamBodyText` 空值给「上游未返回响应内容」）。
  - `web/src/components/logs/request-attempt-chain.tsx`：失败轮折叠行追加「上游响应：+摘要」，展开区给全文；新增测试 `request-attempt-chain.test.ts`（4 条）。
  - `web/src/components/logs/log-detail-drawer.tsx`：新增独立「上游响应」块（失败行不看路由链：单次失败不渲染链），`UpstreamResponseSection` 配 3 条测试。
  - `web/src/components/logs/columns.tsx`：把该字段传进列表行的路由链 popover。
- `f3fd3a4` 合并 w16/integration（38f147e）后复跑门禁。

附件表（`usage_event_payloads`）的变化：**行数增加**，增量等于「有错误体但没有正文」的请求数（即以前不存正文时代完全没有附件行的失败请求，现在每行一条；同一事件最多一条，event_id 是主键）；**保留量不变**：清理仍是 `api/src/l07_jobs/log_cleanup.py` 按 `created_at_ms` 早于保留期删除，与日志同一保留期，没有新增保留策略。

**容量口径（2026-12-16 更正）**：附件行存的是**整条原始线路行**（用量事件的 raw_json：事件行各列 + 访问日志的全部属性），不是只存错误体那一段。所以单条增量 = 这一行的 raw_json 字节数 = 脱敏后的错误体（上限 8 KB）+ 其余访问日志属性 + 事件行各列；原先回执写的「最坏增量 = 失败请求数 × 8 KB」只算了错误体那一段，低估了其余部分。附件表的 `bytes` 列记的就是这条 raw_json 的字节数，容量可以直接按它求和，不必再估。

### 三、验证了什么（命令与结果）

真跑，均在工作树 t175 内，命令带 TEMP/TMP。

- `api/.venv/Scripts/python.exe -m pytest tests/unit/test_log_error_body_capture.py tests/integration/test_logs_upstream_error_body.py tests/unit/test_render_v2.py tests/contract/test_ag_render_golden.py tests/unit/test_contract_gen.py tests/unit/test_layering_guards.py -p no:cacheprovider` → **73 passed**（合并集成后复跑）。
- `AG_BINARY=<bin-e14>/agentgateway.exe pytest tests/integration/test_ag_validate.py` → **5 passed**：真 1.8.0 二进制接受含新表达式的金样配置（不是 skip）。
- `ruff check src tests` → All checks passed；`ruff format --check src tests` → 356 files already formatted。
- `cd web && npx tsc --noEmit` → rc=0；`npx eslint <本票 8 个前端文件>` → rc=0。
- `npx vitest run`（全量）→ **123 文件 994 通过**；`npx vite build` → rc=0。
- `node ops/checks/terminology_audit.mjs --strict` → RESULT PASS（error 0 · warn 0 · 边界 0 · baseline 残留 0 · 负向自证 6/6）；`node ops/checks/route-audit.mjs` → rc=0。
- 门禁档位：**定向门禁**。`ops/verify.ps1` 与 `node web/scripts/check-ui-foundation.mjs` 未在本工作树跑：后者经 junction 的 node_modules 会加载双份 React 产生假红，按批次约定由 lead 在集成分支补跑（见七）。

### 四、截图路径

无（未做，原因见七）。

### 五、负向自证（一次只破坏一处，红→还原→绿）

1. `redaction.redact_secrets` 直接 return 原文 → `test_log_error_body_capture.py` 2 条红（`test_body_is_redacted_before_it_is_stored`、`test_redact_secrets_masks_the_known_shapes`）；还原后 10 条绿。
2. 附件门槛退回 `if event.has_payload and event.raw_json` → `test_logs_upstream_error_body.py` 2 条红（门槛、详情全文）；还原后与单元测试合计 13 条绿。
3. 渲染层删掉 `upstream_error_body` 表达式 → `test_render_v2.py::test_access_log_observes_each_attempts_model_and_outcome` 与 `test_ag_render_golden.py` 红；还原后 45 条绿。
4. 前端链摘要强制为空 → `request-attempt-chain.test.ts` 1 条红（折叠行摘要）；还原后 4 条绿。
5. 抽屉块改用 `{body ?? ""}`（不写缺失文案）→ `log-detail-drawer.test.ts` 1 条红（「上游未返回响应内容」）；还原后 logs 目录 51 条绿。

还原后 `git status` 无残留（探针备份放在仓库外的 `.scratch/tmp/t175`）。

### 六、与规格不同的地方、待定、设计登记

- **脱敏器是新增的，不是「既有」**：票面原写「用既有脱敏器脱敏」，但仓库里没有可用于自由文本的实现（`field_filter.sanitize` 是按权限过滤响应结构体，`client_keys.mask_of` 是列表掩码）。故新增 `api/src/l02_domain/redaction.py`，只做两件机械事（按已知形状遮值、按字节砍尾），词表之外的业务数据原样保留。**票面已按实际改写**（2026-12-16，对应评审 A9）：改成「截断到 8 KB 并脱敏」，并写明脱敏器由本票新建；若要求复用某个既有函数，另行指定目标。
- **截断与脱敏现在两侧都成立（2026-12-16 整改，对应评审 A5）**：原先截断与脱敏只在用户平台侧成立，基座网关把整条正文（缓冲上限 32 MiB，base64 再放大 1.33 倍）写进它自己的日志库。现在访问日志表达式在网关侧先按 8 KB 截断、遮掉三类凭据形状（Bearer 头、sk- 前缀密钥、授权与口令类名值对），再编码成 base64 落库；网关日志库存的是有界的已遮内容，控制面照旧再脱敏一次再截断（不信任上游链路）。
- **该字段的真实类型已实测（2026-12-16，对应评审 A6）**：原先文档把 `response.bodyPrefix` 记成 string、实现按 base64 处理，两者冲突。实测（钉住的 1.8 二进制）：它是 CEL **bytes** 值，`size()` 给的是字节数，基座网关把 bytes 属性按 base64 存进日志库；该构建里 `substring` 的函数写法不成立、方法写法成立，表达式因此走方法写法。线上格式仍是 base64，适配器的解码路径不变。
- **「列表行错误摘要」落在路由链折叠行**：日志列表没有独立错误列（数据列已 8 个，DESIGN.md 第 346 行口径「数据列最多 6 列」），逐行错误文本原本只在路由链 popover 与抽屉里。故摘要挂在失败轮的折叠行，不新增列。**待确认**是否符合票面预期。
- **附件表行数会随失败请求增长**：磁盘与清理成本已在上文给出口径（≤ 失败请求数 × 8 KB，保留期不变）。**待确认**这是否可接受。
- 设计登记：未新增 UI 原语或共用件（`UpstreamResponseSection` 是抽屉内的页面块），DESIGN.md 无需改；能力矩阵由 `adapter.capabilities()` 自描述，仓库内无文档表需要同步（已 grep 确认 `observe.upstream_error_detail` 也只出现在代码里）。
- 实测补充：`response.bodyPrefix` 在 AG 1.8 上可用且不影响流式（探针：mock SSE 12 段，基线首段 0.026s/总 0.751s，加表达式后 0.016s/0.742s）。缓冲上限沿用网关默认（FrontendHTTP.maxBufferSize 2 MiB，进 LLM 处理时 32 MiB），本票未改。

### 七、没验证的

- **截图（列表行与详情抽屉，修复前后各一张）**：本工作树起不了前端服务（junction 的 node_modules 加双份 React，`check-ui-foundation` 会假红；且派发口径禁止在实施代理侧起服务）。已有证据只到组件级静态渲染（vitest 断言折叠行摘要、展开区全文、抽屉块三种状态）。**真机视觉验收待 lead 或部署环境补**。
- **`ops/verify.ps1`（默认档与全量）**：按批次约定由 lead 在多票合并后统一跑；本票只跑了定向门禁。
- **`node web/scripts/check-ui-foundation.mjs`**：同上，工作树内不可信，交 lead 在集成分支补跑。
- **真实库上的附件行数增量**：本工作树不接运行库，未做实测统计，只给口径。
