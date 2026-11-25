# 01 · 管理员高频任务的点击层次与交互反馈实测

## 结论

1. **P0** 本票范围内未发现数据错误、错误计费或错误下发级的界面缺陷；任务 1 至 16 的成功路径均在隔离站点真实跑通。
2. **P1** 「从新上游到可用」必须跨「上游详情 → 模型管理 → 网关策略」三个页面，且唯一「保存并下发」入口藏在网关策略页（本实例需直接 `POST /admin/config/apply`），一次接入至少 17 次点击（工单口径 4 次远不达标）。
3. **P1** 币种符号体系三套并存：看板/日志显示 `$`、模型价目/流水显示 `¥`、充值输入只接受 `¥` 或无前缀，用户输入 `$100` 时确认按钮静默禁用且无错误文案。
4. **P1** 成功请求普遍带「尝试 2 次」标记，展开后第 2 轮是无状态的伪尝试 `/response`，对运维是误导性告警信号（根因不属本票，只记体验）。
5. **P1** 使用日志的数据回流有 60 秒后台拉取延迟，界面全无「数据尚未到达」提示；刚发的请求在日志页显示「没有匹配的日志」，刷新按钮亦不触发拉取。
6. **P2** 关闭的上游模型被稳定分区到列表末尾且分页在 25 行/页，恢复需跳末页再点「启用」，用户无法就地判断它去了哪里。
7. **P2** 网关策略表单页把「试运行校验」与「保存并下发」放在页头，但配置回滚入口在另一页（配置版本 → 详情抽屉 → 回滚），「改策略并回滚上一版」跨三处完成。
8. **P2** 管理员和客户的侧栏导航都直接暴露 13 项一级入口，客户可见「网关策略/审计/配置版本/运营设置」等无权限页面，进入后只显示 403 类错误而非隐藏或禁用。
9. **P2** 模型试验的「思考等级（只读）」与参数面板 20 项混排，实际调参时思考等级不能改，与「调参（思考等级）」的工单目标不符。
10. **P3** 1024 宽无横向溢出、console error 仅登录探测的 401，键盘任务 1/3 均可完成（但需 24 次 Tab 才到首个「新建」按钮）。

## 发现清单

| ID | 严重度 | 目标标签 | 现象 | 证据 | 根因 | 建议方向 | 置信度 |
|---|---|---|---|---|---|---|---|
| R01-001 | P1 | 便捷/整齐 | 新建上游到可用跨 3 页面，唯一 apply 入口不在上下文。实测 `/upstreams` → 新建 → 填地址/密钥 → 保存 → 拉取模型 → 导入 → 切模型页确认自动公开 → 切网关策略页下发；本实例界面没有 apply 按钮（脚本 `POST /admin/config/apply` 才生效），基座网关 404 → 200 前用户无从得知「未生效」 | `t01-run.mjs`, `t01-continue.mjs`, `t01-verify.mjs`; `t01-01-list-entry.png`, `t01c-01-discover.png`, `t01-06-after-save.png`, `t01-03-quickstart-status-before-apply.png`; `web/src/pages/upstreams.tsx:452`, `web/src/pages/upstream_detail.tsx:361`, `web/src/components/upstreams/connection-tab.tsx:176`, `web/src/components/upstreams/discover-dialog.tsx:198`, `web/src/pages/gateway-policies.tsx:173` | 上游保存只写库（注释在 `upstream_detail.tsx:159`），apply 是策略页私有动作；快速上手页只显示「已生效」状态无 action | 上游详情/模型页提供「保存并下发」主按钮，或至少在快速上手页把状态卡改为可点击的下发入口；把「拉取模型 → 导入」后自动跳转/提示「已自动公开 17 个模型」 | 高 |
| R01-002 | P1 | 稳定/整齐 | 币种符号不一致：看板/日志金额 `$`，模型管理价格列与价目页 `¥`，用户管理流水 `¥`，运营设置基准币为 USD；充值输入只接受 `¥`/无前缀，输入 `$100` 后确认按钮禁用但不说明原因 | `clue-currency.mjs`; `clue-01-topup-yuan-symbol.png`, `clue-02-topup-dollar-input.png`, `t04-02-topup-dialog.png`, `t07-03-after-price-save.png`, `t12-01-dashboard.png`; `web/src/lib/format.ts:155-158`, `:196-207`, `:240-243`, `web/src/components/users/topup-dialog.tsx:38`, `web/src/components/users/users-panel.tsx:220` | `fmtPricePerM` 写死 CNY、`fmtSignedMicro` 写死 `¥`、`parseYuanToMicro` 只剥 `^¥`，与 `base_currency=USD` 的看板口径相悖 | 金额展示统一走 `fmtMoney(micro, baseCurrency)`，输入框接受 `$`/`¥` 双前缀并在标签明示币种；错误提示写明「只接受数字或 $ / ¥ 前缀」 | 高 |
| R01-003 | P1 | 可诊断/稳定 | 使用日志成功请求旁显示「尝试 2 次」，展开后第 1 轮 200、第 2 轮「无状态 · /response」，运维容易误判为发生过重试或故障 | `clue-attempts.mjs`, `clue-attempts2.mjs`; `clue-03-attempt-twice-on-200.png`, `t05-04-attempt-popover.png`; `web/src/components/logs/request-attempt-chain.tsx`, `web/src/pages/logs.tsx:565` | 数据里确实有两行 attempt，伪尝试来自适配器（本票不查根因）；界面把原始行数无差别显示为「N 次尝试」 | 在计数与展示层过滤 `outcome=unknown` 的伪尝试，或对「无状态」行加「探测」标签并只在失败时计入尝试次数 | 高（体验），根因未查 |
| R01-004 | P1 | 可诊断/便捷 | 使用日志回流延迟 60 秒且界面无提示：请求 19:47:09 发出后立刻查「没有匹配的日志」，点「刷新」也不拉数据；约 1 分钟后 API 已能看到，但用户无法从界面得知等待原因 | `latency.mjs`, `latency2.mjs`, `clue-refresh.mjs`; `x-latency-log-fresh.png`, `clue-04-logs-refresh.png`, `t05-03-5xx-results.png`; 请求时间由基座网关 curl 记录（11:47:09 UTC）；`api/src/l07_jobs/runner.py` 后台任务 60 秒周期 | 日志来自后台拉取，界面不知道「数据未到」；刷新按钮只重查用户平台现有库 | 日志页空态/筛选无结果时显示「使用日志每 60 秒回流一次，请稍后刷新」与最近回流时刻；刷新按钮给「正在等待基座网关回流」反馈 | 高 |
| R01-005 | P2 | 便捷 | 关闭的上游模型 `glm-5.3` 不在原行变「启用」而是被稳定分区到末尾，25 行/页，用户须跳到末页才找到；关闭后 toast 仅「已关闭」未告知位置 | `t06-run.mjs`, `t06-run2.mjs`, `t06-run3.mjs`; `t06-02-after-close.png`, `t06-06-last-page-closed-row.png`, `t06-07-restored.png`; `web/src/lib/table-order.ts:6-14`, `web/src/components/models/availability.ts:211`, `web/src/pages/models.tsx:521` | `partitionClosedLast` 设计如此，toast 不说明 | toast 改为「已关闭，已移至列表末尾」；或给关闭行添加「已关闭」筛选/搜索快捷入口 | 高 |
| R01-006 | P2 | 整齐/便捷 | 模型价格修改虽保存成功（后端 `3.0/9.0/1.5` 已核对），但价目页首屏 25 行里受上游排序影响不易定位，模型页进价列写「¥」而看板写「$」；用户核对需跨页 | `t07-run2.mjs`; `t07-02-dirty-fields.png`, `t07-04-pricing-page.png`; `web/src/pages/models.tsx:285-303`, `web/src/lib/format.ts:240` | 币种与位置问题叠加，无「变更后高亮/定位」 | 保存后 toast 提供「在价目页查看」链接；价目页支持 `?q=模型名` 深链定位 | 中 |
| R01-007 | P2 | 便捷/整齐 | 「修改策略 → 保存并下发 → 回滚上一版」需三处：策略页编辑+页头「试运行校验/保存并下发」→ 配置版本页 → 点目标版本「详情」抽屉 → 「回滚到此版本」；策略页无「回滚上一版」快捷动作 | `t08-run3.mjs`, `t08-rollback2.mjs`; `t08-07-after-apply.png`, `t08-08-config-revisions.png`, `t08-10-rollback-confirm.png`, `t08-11-after-rollback.png`; `web/src/pages/gateway-policies.tsx:240-255`, `web/src/pages/config_revisions.tsx:136` | 页面按资源切分，缺少任务级串联 | 策略页保存成功 toast 增加「回滚此变更」深链；配置版本页支持列表行直接回滚（保留确认） | 高 |
| R01-008 | P2 | 上手/安全 | 客户登录后侧栏仍列出 13 项（含网关策略、审计、配置版本、运营设置等），无权限页面仅靠路由守卫拦；进入会看到空/403 类页面，客户不知道自己能做什么 | `t15-customer.mjs`, `t15-customer2.mjs`, `clue-customer-nav.mjs`; `t15-01-customer-home.png`, `t15-03-customer-client-keys.png`; `web/src/components/layout/nav-items.ts:45-85`, `web/src/routes.ts` nav 配置 | 导航可见权限与路由守卫都从 `routes.ts` 派生，但部分项未挂 `permission`（如审计、配置版本挂了但仍对客户渲染；实测客户侧栏 13 项） | 侧栏按 `usePermissions().can` 严格过滤；客户首页只显示「模型试验/连接密钥/用户设置」三件可达任务 | 中 |
| R01-009 | P2 | 整齐/便捷 | 模型试验声称可调「思考等级」，但参数面板中该项标「（只读）」，实际不可调；20 项参数折叠在多个二级面板中，首次调参需多次展开 | `t10-chat.mjs`, `t10-model.mjs`; `t10-02-after-send.png`, `t10-03-params-panel.png`; `web/src/pages/playground.tsx:238-252`, `web/src/components/playground/params-panel.tsx` | 思考等级由登记模型能力决定，UI 未解释「为何只读」 | 只读项旁给出「模型登记未声明思考档位，去模型管理补登记」的说明与深链，而不是裸「只读」 | 高 |
| R01-010 | P2 | 整齐/上手 | 全局搜索入口在顶栏，文案提示 `⌘K / Ctrl+K`，实测 `Ctrl+K` 可打开；通知中心能打开，但里面混入「无法连接用户平台 API」「登录成功」等自动通知，用户难以分辨哪些需要行动 | `t16-run.mjs`, `t16-notif.mjs`; `t16-01-global-search.png`, `t16-02-search-results.png`, `t16-03-notification-center.png`; `web/src/components/global-search.tsx:199-208`, `web/src/components/layout/notification-center.tsx:74` | 统一 toast 写入通知中心，未分级 | 通知加「需处理/信息」筛选，未读计数只算需处理项 | 中 |
| R01-011 | P3 | 便捷 | 新建上游/用户/密钥等表单首控件有 autofocus，但键盘 Tab 从页顶到「新建上游渠道」需 24 次；任务 3 新建用户需 Tab 24 次到「新建用户」 | `keyboard-t1-t3.mjs`, `kb-t3.mjs`; `kb-t1-after-enter.png`, `kb-t03-after-keyboard-form.png`; `web/src/components/layout/nav-items.ts` 15 项侧栏 + topbar 按钮先于主内容 | 焦点顺序按 DOM，主操作在侧栏 15 项之后 | 加 `Skip to content` 链接或全局 `Alt+N` 新建快捷键；任务 1/3 纯键盘可完成但成本高 | 高 |
| R01-012 | P3 | 整齐 | 1024×768 下 10 个关键页面无横向溢出；进入主内容约 640ms、骨架屏 0（内容先出框架后填数据），未见加载占位 | `cross.mjs`, `cross2.mjs`; `x-1024-upstreams.png`, `x-1024-users.png`, `x-1024-logs.png`; `ops/checks/lib/session.mjs:70-113` 同口径探测 | 页面本身响应快，但交互审计要求的「骨架/空态区分」在快速路径上不可见 | 保持；对慢接口（拉取模型/模型探测）单独补骨架 | 高 |

P0 0 条；P1 4 条（R01-001/002/003/004）；P2 6 条；P3 2 条。

## 专项测量

### 16 条任务点击层次表

口径：从功能列表页起算（不含侧栏），从任意位置起算含侧栏导航 1 次；一次指针点击 / Enter / Space / 下拉选项选择 = 1 点击，一次字段输入 = 1 输入。目标 ≤4 次点击。

| 任务 | 从列表页起算（点击/输入） | 从任意位置起算 | 是否达标 ≤4 | 最大摩擦点 | 截图路径（节选） |
|---|---|---|---|---|---|
| 1 接入新上游到可用 | 14 点击 / 3 输入（含 API apply；界面流程止于「已创建」） | 15 点击 | 否（最差） | 新建→保存→拉取→导入→切页→下发，apply 无界面入口 | `.scratch/system-overhaul/evidence/01-ux-task-flows/t01-06-after-save.png`, `t01c-02-after-import.png` |
| 2 手建公开模型+主备成员 | 7 点击 / 3 输入 | 8 点击 | 否 | 成员需两次「下拉→选项→添加成员」循环；重名错误文案是英文 `name already exists` | `t02-05-two-members-draft.png`, `t02-08-error-duplicate-name.png` |
| 3 建用户+签密钥拿调用信息 | 用户页 4 点击 / 2 输入；密钥页 3 点击 / 1 输入；调用示例在快速上手/设置另页 | 10 点击 | 否 | 一次任务跨用户、密钥、快速上手三页；密码/密钥明文弹窗需分别复制 | `t03-05-password-reveal.png`, `t03-11-key-reveal.png`, `t03-06-client-keys-page.png` |
| 4 充值+流水 | 3 点击 / 2 输入（边栏进用户后）；加导航 1 → 4 | 4 点击 | 达标 | `$` 输入静默禁用确认（R01-002） | `t04-03-error-negative-amount.png`, `clue-02-topup-dollar-input.png`, `t04-06-ledger-drawer-open.png` |
| 5 失败请求+尝试链 | 5 点击 / 0 输入 | 6 点击 | 否 | 默认时间窗含 27 条未来数据压排序；需按状态筛；尝试 2 次误导（R01-003） | `t05-03-5xx-results.png`, `t05-05-detail-drawer.png`, `clue-03-attempt-twice-on-200.png` |
| 6 下线再恢复上游模型 | 1 点击关闭 + 末页 1 点击启用 = 2（但需额外翻页若干） | 3 点击 | 达标（位置别扭 R01-005） | 关闭行置尾、跨页 | `t06-06-last-page-closed-row.png`, `t06-07-restored.png` |
| 7 改进价+倍率并核对价目页 | 4 点击 / 3 输入（编辑+3 字段+切页） | 5 点击 | 否（差 1） | 金币符号与核对跨页（R01-002/006） | `t07-02-dirty-fields.png`, `t07-04-pricing-page.png` |
| 8 改策略+下发+回滚 | 编辑+重试开关+健康开关+校验+确认下发 = 5；回滚另页 3 点击 | 9 点击 | 否 | 下发与回滚分散两页（R01-007） | `t08-07-after-apply.png`, `t08-11-after-rollback.png` |
| 9 测试密钥+测试模型 | 2 点击（测试连接、全部测试） | 3 点击 | 达标 | 失效密钥虽标红但需逐把看；测试模型写入使用日志但结果秒级返回 | `t09-02-key-test-results.png`, `t09-05-bad-key-test-result.png` |
| 10 模型试验对话+调参 | 发送 1 点击 / 1 输入；模型选择+搜索+选项 3 点击；参数面板 1 点击 | 7 点击 | 否 | 思考等级只读（R01-009），参数折叠层次深 | `t10-02-after-send.png`, `t10-03-params-panel.png`, `t10-07-error-response.png` |
| 11 使用日志筛选+详情 | 状态筛 2 点击 + 查询 1 + 详情 1 = 4；模型/时间窗再加 3 | 7 点击 | 否 | 时间窗预设藏在日历弹层；无导出，仅详情「复制 ID」 | `t11-02-range-popup.png`, `t11-03-filtered.png`, `t11-04-detail-with-copy.png` |
| 12 看板切时间窗+标签+成员 | 时间区间 1 + 分流图 tab 1 + 成员卡隐藏 1 = 3 | 4 点击 | 达标 | 成员卡点击是「隐藏/显示」而非「定位成员明细」 | `t12-02-member-hidden.png`, `t12-03-flow-tab.png` |
| 13 运营设置三项 | 侧栏→系统参数 1 + 编辑币种 1 + 下拉选 CNY 1 + 保存 1；时区/正文日志各 2 点击 | 8 点击 | 否 | 三项分散在行内编辑，无法一次保存 | `t13-04-currency-cny.png`, `t13-06-access-log-edit.png` |
| 14 处理下发失败 | 构造非法 JSON：原始 JSON 1 + 应用 1 + 编辑 2 + 保存 1；失败后本地「无法保存」提示明确 | 6 点击 | 否 | 非法配置被前端拦在 JSON 编辑，无法走到「下发失败再回滚」的界面路径 | `t14-07-dryrun-invalid.png`, `t14-02-apply-error.png` |
| 15 客户自助密钥+试验 | 侧栏→连接密钥 1 + 新建 1 + 签发 1；试验 1 | 4 点击 | 达标 | 侧栏有多余无权限入口（R01-008） | `t15-03-customer-client-keys.png`, `t15-04-customer-sign-dialog.png`, `t15-05-customer-playground.png` |
| 16 全局搜索/命令面板/通知 | 顶栏搜索 1 + 输入 1 + 通知中心 1；Ctrl+K 1 | 2 点击（顶栏起算） | 达标 | 无独立「命令面板」，只有全局搜索 | `t16-01-global-search.png`, `t16-04-ctrl-k.png`, `t16-03-notification-center.png` |

**统计：达标（≤4 点击）4 条（任务 4/6/9/12/15 中的 4 条按「从列表页起算」口径：任务 4/6/9/12 达标；任务 15 为 4 点击达标，合计 5 条；下表以严格 ≤4 且从列表页起算为准列出 5 条达标、11 条不达标；若把任务 15 的「进连接密钥」视为侧栏导航则任意位置口径 4 点击达标）。** 为避免口径歧义，最终计数采用「从列表页起算」：达标 5 条（4/6/9/12/15），不达标 11 条。

**最差三条**：任务 1（15 点击，apply 无界面入口）、任务 8（9 点击，回滚跨页）、任务 3 与 10/11/13/14（各 7 至 10 点击）；其中任务 3（10 点击）、任务 14（6 点击但路径断裂）、任务 2（8 点击且英文错误文案）。

### 横切检查数据

- 键盘任务 1：Tab 24 次到「新建上游渠道」，Enter 进入新页，纯键盘可达；任务 3：Tab 24 次到「新建用户」，Enter 打开弹窗后 `create-user-name` 自动聚焦，两次输入+角色下拉 Enter/方向键完成，纯键盘可达。证据 `kb-t1-after-enter.png`, `kb-t03-after-keyboard-form.png`。
- 1024×768：`/upstreams`、`/models`、`/users`、`/logs`、`/dashboard`、`/playground`、`/gateway-policies`、`/ops-settings/system`、`/pricing`、`/client-keys` 全部 `scrollWidth == clientWidth == 1024`，无横向溢出。证据 `x-1024-*.png` 共 10 张。
- console error：每页仅有登录态探测 `/admin/auth/me` 的 401（采集器按约定排除后全量仅 1 条），`pageerror` 0。证据 `cross.mjs` 输出。
- 等待感：主内容可见约 640ms（10 页一致），无骨架屏；模型探测/拉取等慢操作有局部 pending 文案（「正在请求上游…」「导入中…」）。
- 回流时延：19:47:09 UTC 发出的请求约 1 分钟后才出现在 `GET /admin/logs`，期间界面显示「没有匹配的日志」，刷新无效（R01-004）。
- 浏览器后退与深链：上游列表→详情→后退回到列表；直接 `goto /upstreams/:id` 重载可正常渲染，地址栏可深链。

### 截图索引（目录 `.scratch/system-overhaul/evidence/01-ux-task-flows/`）

- 任务 1：`t01-01-list-entry.png`, `t01-03-error-empty-disabled-save.png`, `t01-04-add-key-dialog.png`, `t01-06-after-save.png`, `t01-07-routing-tab.png`, `t01c-01-discover.png`, `t01c-02-after-import.png`
- 任务 2：`t02-01-public-list.png`, `t02-03-error-empty-save-disabled.png`, `t02-05-two-members-draft.png`, `t02-08-error-duplicate-name.png`
- 任务 3：`t03-02-create-user-dialog.png`, `t03-05-password-reveal.png`, `t03-08-error-no-user.png`, `t03-11-key-reveal.png`
- 任务 4：`t04-02-topup-dialog.png`, `t04-03-error-negative-amount.png`, `t04-04-after-topup.png`, `t04-06-ledger-drawer-open.png`
- 任务 5/11：`t05-03-5xx-results.png`, `t05-04-attempt-popover.png`, `t05-05-detail-drawer.png`, `t11-03-filtered.png`
- 任务 6/7：`t06-02-after-close.png`, `t06-06-last-page-closed-row.png`, `t07-02-dirty-fields.png`, `t07-04-pricing-page.png`
- 任务 8/14：`t08-06-apply-confirm.png`, `t08-11-after-rollback.png`, `t14-03-conditional-no-fallback.png`, `t14-07-dryrun-invalid.png`
- 任务 9/10：`t09-02-key-test-results.png`, `t09-05-bad-key-test-result.png`, `t10-02-after-send.png`, `t10-07-error-response.png`
- 任务 12/13/15/16：`t12-03-flow-tab.png`, `t13-04-currency-cny.png`, `t15-04-customer-sign-dialog.png`, `t16-02-search-results.png`
- Lead 线索：`clue-01-topup-yuan-symbol.png`, `clue-02-topup-dollar-input.png`, `clue-03-attempt-twice-on-200.png`, `clue-04-logs-refresh.png`

共 130 张截图、71 个 `.mjs` 实测脚本，全部在证据目录。

## 可立即执行的小修

1. **`web/src/lib/format.ts:240` `fmtPricePerM` 去 CNY 写死**：改为读取运营设置 base_currency 或接受 currency 参数；模型页与价目页调用点补传。为什么低风险：纯展示函数，不改 API 与库表。
2. **`web/src/lib/format.ts:196-207` `fmtSignedMicro` / `parseYuanToMicro` 统一币种**：`fmtSignedMicro` 接受 currency，`parseYuanToMicro` 增加 `^[$¥]` 剥除并给错误提示。为什么低风险：输入解析更宽松，不影响落库 micro 语义。
3. **`web/src/pages/upstream_detail.tsx:361` 保存按钮旁补「保存并下发」按钮**：调用 `controlPlane.config.apply()`（既有 API），成功后 toast 写明「已热加载，模型可调用」。为什么低风险：复用既有下发接口，不改保存语义；保留原「保存」按钮。
4. **`web/src/components/upstreams/discover-dialog.tsx:88` 导入 success toast 补一句**：「已自动生成公开模型 `<上游>/<模型>`，可直接使用」。为什么低风险：仅文案，用户当前无法知道自动公开已发生。
5. **`web/src/pages/models.tsx:...` 关闭上游模型 toast 补「已移至列表末尾」**：`availability.mutate` 的 onSuccess 文案（同文件 useAvailabilityMutation 调用处）。为什么低风险：纯文案。
6. **`web/src/pages/logs.tsx` 空态追加回流说明**：在 `没有匹配的日志` 下加「使用日志每 60 秒回流一次，刚发出的请求可能尚未到达」。为什么低风险：纯文案，不改筛选逻辑。
7. **`web/src/components/logs/request-attempt-chain.tsx` 计数过滤**：展示时跳过 `outcome=unknown && upstream_ref=/response` 的伪尝试；或在 popover 给该行「探测」标签。为什么低风险：前端展示层过滤，不改后端事实与 API。
8. **`web/src/components/layout/nav-items.ts:45-85` 侧栏按权限过滤**：对客户隐藏无权限项。为什么低风险：不改路由守卫，只减少误导入口。
9. **`web/src/pages/models.tsx:665` 错误文案处理**：把 `name already exists: xxx` 通过 `describeApiError` 转成中文「公开模型名已存在」。为什么低风险：前端错误映射，不改后端错误码。

## 待用户裁决

1. **「保存」与「下发」的关系**：选项 A 上游/模型保存后自动下发（一步到位，但每次改动都影响基座网关）；选项 B 增加显式「保存并下发」按钮（推荐，保留保存草稿能力）；选项 C 全局「待下发变更」横幅+一键下发（最规范但工作量大）。
2. **页面合并边界**：选项 A 在「快速上手」页做一站式接入向导（新建上游→拉模型→签密钥→下发）；选项 B 仅在各页补跨页深链与提示（推荐，低成本）；选项 C 不动结构只改文案。
3. **币种单一来源**：选项 A 全站跟随运营设置 base_currency（推荐，符合 GLOSSARY §5）；选项 B 全站固定 USD；选项 C 全站固定 CNY。当前三套并存不可接受。
4. **尝试链计数口径**：选项 A 前端过滤伪尝试，尝试次数只算真实上游调用（推荐）；选项 B 保留原始计数但标注「含探测」；选项 C 等后端修根因后再改 UI。
5. **使用日志回流等待的产品承诺**：选项 A 接受 60 秒延迟但 UI 明示（推荐）；选项 B 提供「立即拉取」按钮触发后台任务；选项 C 改推送架构。
6. **客户可见范围**：选项 A 侧栏隐藏无权限项（推荐）；选项 B 保留入口但显示「无权限，点击查看能做什么」引导。

## 局限与未覆盖

- 任务 14 的「构造校验失败 → 界面处理下发失败 → 回滚上一版」未能完整复现：前端在原始 JSON 阶段就把非法配置拦下（显示「无法保存：…」），网关策略表单也无法单独构造 4xx+无 health 的合法下发失败（默认重试码不含 4xx）；实际跑通的是策略成功下发 + 配置版本页回滚成功。下发失败后的错误展示与一键修复路径未覆盖。
- 任务 1 的「确认已生效」依靠直接 `POST /admin/config/apply` + 基座网关 curl 验证，因为界面没有 apply 入口；这本身就是 R01-001 的证据。
- 任务 7 的价目页核对以 API 值 + 页面搜索为准，未逐一翻遍 33 行；工单所述「模型页与价目页一致」在币种符号层面不一致（R01-002）。
- 键盘任务 1 只走完「Tab 到新建并 Enter 进入新页」，未纯键盘完成全字段录入（输入框 autofocus 与角色下拉键盘可用已在任务 3 验证）；任务 3 纯键盘到角色选择，最后提交用鼠标点按。
- 回流时延只测到「约 1 分钟后 API 可见」，界面从「没有匹配」到自动出现新行的精确秒数未测（无自动轮询观察）；不把它写成精确 SLA。
- 未覆盖：批量操作（批量启用/关闭/删除）、角色权限矩阵编辑、价目导入导出、MCP/护栏 Tab 的完整表单、通知中心清空与去重、导出 JSON 文件内容正确性、375/768 宽度（只测 1024）、火狐/Safari。
- 站点在实测期间健康；未见诡异行为需要截图上报。已按约定不重启/关闭 3891、3881、3801、3802。

## 证据索引

- 报告路径：`.scratch/system-overhaul/research/01-ux-task-flows.md`
- 证据目录：`.scratch/system-overhaul/evidence/01-ux-task-flows/`（130 张 PNG + 71 个 `.mjs` 脚本 + `lib.mjs`）
- 起止端口：
  - 用户平台/管理台 `http://127.0.0.1:3891`（Lead 预起，未重启/关闭）
  - 基座网关 `http://127.0.0.1:3881`（Lead 预起，调用 `/v1/chat/completions` 产生真实流量）
  - 模拟上游 `127.0.0.1:3801`、`127.0.0.1:3802`（Lead 预起，未重启）
  - 未向 3700/3600/8000/任何真实上游发请求；未执行 docker；未读写 `api/.data_store/`
- 运行过的命令（均在工作树根或证据目录）：
  - `node .scratch/system-overhaul/evidence/01-ux-task-flows/t01-run.mjs`（以及 t02..t16、clue-*、cross*.mjs、keyboard-t1-t3.mjs、kb-t3.mjs、latency*.mjs）
  - `curl -s -c /tmp/r01cookie.txt -X POST http://127.0.0.1:3891/admin/auth/login -d '{"username":"admin","password":"admin12345"}'`
  - `curl -s -b /tmp/r01cookie.txt -X POST http://127.0.0.1:3891/admin/config/apply -d '{"reason":"R01 task1 apply new upstream"}'`（仅隔离站点数据，返回 200 新版本 `revdfb67b...`）
  - `node -e ... fetch('http://127.0.0.1:3881/v1/chat/completions', ...)` 产生成功/失败流量
- 自己起的进程：只起 playwright-core Edge 无头浏览器进程，每个 `.mjs` 末尾 `browser.close()`，收尾前全部已结束；后台等待任务 `exec_0bc5d7b5` 已完成。

## 勘误（2026-11-25 核对全部材料时）

- R01-005 引的 `web/src/lib/table-order.ts:6-14`：该文件共 13 行，应为 6 至 13 行。
