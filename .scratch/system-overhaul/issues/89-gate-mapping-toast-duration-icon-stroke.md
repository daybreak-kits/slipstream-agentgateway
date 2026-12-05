# 89: 检查对应到规范编号，补四条检查，改提示时长与图标线宽

**What to build:** 规范的十九条门禁在本项目各由哪个检查实现，一张表写进设计登记；缺的四条补上（依赖方向、图标、分页定位祖先、门禁清单一致性），每一条都证明过「违规出现就失败」；只为检查而留的代码删掉；本地门禁脚本、CI 工作流与门禁说明文档里引用的检查脚本有没有不一致，也有检查管。另外两处看得见的变化：操作失败与警示类提示停留 8 秒（成功与信息类仍是 3 秒），全站图标线宽统一为 2。

做法与文件归属见实施交底 `docs/plans/w12-ui-spec-landing.md` §3（先读 §0；`web/src/pages/logs.tsx` 里三行注释的改法见 §2 第 6 步），需求口径见 `.scratch/system-overhaul/spec-w12-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-052。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 87（「检查映射」写进票 87 建立的设计登记；读巡检记录的那条检查改成读它的数字格式一节）

**Status:** resolved (2026-12-06)

- [x] 设计登记的「检查映射」有十九行，每个门禁编号一行；G-07 登记为等价做法，G-14、G-15 登记为已有的浏览器脚本，G-16、G-17 登记为暂不适用并写明原因
- [x] 新增依赖方向检查：现存 13 行反向引用只提示，清单外新增即失败，类型导入也算
- [x] 新增图标检查与分页定位祖先检查：引入第二个图标库或自写 svg、去掉分页组件的定位类名时失败
- [x] 新增门禁清单一致性检查：三处命令引用到的检查脚本不一致时失败；已知差异两条列成清单并注明原因；只看命令行，不看注释
- [x] 两个新门禁在两份本地门禁脚本、CI 工作流、门禁说明文档四处都登记；门禁说明里前端基础检查的条数改成实际条数
- [x] 读巡检记录的那条检查改读设计登记的数字格式一节，断言的内容不变
- [x] 两道前端检查脚本的文件头写明各自覆盖的门禁编号与条款；它们里面指向巡检记录的标签与注释改指
- [x] 只为检查而留的四个导出与对应断言删掉，全仓库搜不到这四个名字
- [x] 错误类与警示类提示 8000 毫秒、其余 3000 毫秒、调用方不能延长也不能缩短、关闭按钮常驻，策略断言覆盖
- [x] 全仓库搜不到显式的图标线宽；五个图标尺寸下计算样式的线宽都是 2（在浏览器里看过；没验证就写「没验证」）
- [x] 类型检查、lint、单元测试、前端静态检查与全量门禁通过
- [x] 回执列出：映射的核实结果与交底初判不同的地方、每条新检查的负向自证（引入违规后失败、撤销后通过）、待裁定事项（含看板日期上限检查要不要补进 CI 与另一份本地门禁脚本）
- [x] 不改规范正文，不改词表，不动设计登记「检查映射」以外的节

## 回执（2026-12-06）

实现（分支 w12/t89 六笔 + 评审修复两笔，快进合并到集成分支）：

- 7fe690f：提示 8 秒 / 图标线宽 2 / 删检查专用代码 / 四道检查 + 四处登记。
- 3b614fb：DESIGN.md §20 检查映射 19 行（G-01…G-19，逐行写脚本、用例组与存量基线）。
- fa7b43f：merge 集成分支（带入票 88）。
- 2855b35：README 新门禁行挪到表尾（保术语门禁行号豁免）、DESIGN.md 去 em dash。
- 23103ce：ops/verify.ps1 的 $Plan 补两个新门禁，418 行统一 CRLF。
- 9807cc1：ops/README.md 前端单测条数 529→595/78。
- 评审修复（分支 w12/fix-review）：6448705（G-19 收紧为黑名单+启发式；notify 接线改行为测试 web/src/lib/notify.test.ts；DESIGN.md §7 登记 10.2 动作差异、§20 G-10/G-19 补未覆盖项；gate_list_consistency 去自造 G-00；ACCEPTANCE 改指；清残留标题与 toast-policy 头注释）、18a752b（ops/README.md 单测条数改 598/79）。

代码改动：

- toast-policy.ts：NOTIFY_ERROR_DURATION_MS = 8000；withToastDefaults(options, kind) 错误类/警示类 8000、其余 3000，调用方时长被覆盖、关闭按钮常驻。notify.ts 的 error/warning 传 "error"，其余保持 3000。
- 图标：删 18 处显式 strokeWidth（1.75×12、2×4、2.25×2）与 icon-badge 的默认值/类型/属性；git grep strokeWidth -- web/src 零命中，全站走 lucide 库默认 2。
- 删只有检查在用的导出：member-chip.ts 的 CandidateGroup / candidateGroups / filterCandidateGroups、notification-store.ts 的 clearNotifications，两脚本对应断言一并删；全仓 grep 零命中。
- 新增 web/scripts/check-dependency-direction.mjs、ops/checks/gate_list_consistency.mjs；check-ui-foundation.mjs 增 G-19（图标唯一库 + 无自写 <svg>）与 G-13（pagination 的 <nav> 带 relative，断言前剥 JSX 注释）；check-semantic-dirty.mjs 文件头写明覆盖的 G 编号与条款。
- 四处登记：ops/verify.ps1（Add-Gate + $Plan）、ops/verify.sh（gate_* + PLAN）、.github/workflows/ci.yml、ops/README.md（门禁表两行 + CI 表「四项前端契约」）。

证据：

- 静态检查：ui-foundation 147/147；semantic-dirty 50/50；dependency-direction 1/1（293 文件 / 28 行登记）；gate_list_consistency 1/1（17 脚本，15/16/16，登记差异 2 条：dashboard-date 仅 verify.sh、nightly_browser_audit 仅 CI）；terminology PASS；route-audit PASS；typecheck / lint PASS。
- 单测：vitest 79 文件 / 598 用例全绿（含新增 web/src/lib/notify.test.ts 3 例）。
- 负向自证（引入违规失败、撤销后通过）：G-10 反向 import → 0/1 失败、1/1；G-19 自写 <svg>、@heroicons/react、react-feather、@iconoir/react 各自失败并点名，撤销 147/147；G-13 去掉 relative → 146/147，撤销 147/147；门禁清单删一条 Add-Gate → 0/1，撤销 1/1；notify error 分支去第二参数 → notify.test 2 例失败，恢复 3/3。
- 全量门禁 ops/verify.sh：22 项全 PASS，见集成分支最后一次运行（2026-12-06）。
- 浏览器实测（dev server http://127.0.0.1:5199，admin 登录，import('/src/lib/notify.ts') 触发、轮询 [data-sonner-toast] 消失计时，含约 220–240ms 退场动画）：error 8238.1ms、warning 8238.1ms、success 3241.0ms、info 3221.3ms；toast.error(..., {duration:1000}) 8240.5ms、toast.success(..., {duration:60000}) 3240.7ms（调用方被覆盖）；六例都有关闭按钮。
- 浏览器图标线宽（12 个页面、579 个已渲染 svg.lucide）：12px 18 个、14px 301 个、16px 259 个、20px 1 个，计算线宽全部 2px；源码零显式线宽。18px 与 24px 两档在现有数据下未渲染，没验证（未造数据）。

偏离交底 / 评审修订：

- G-12 实际落点是 web/src/components/ui/tabs.test.ts（vitest），不是 check-ui-foundation。
- G-10 存量实测 28 行 / 10 文件（交底写 13 行 / 9 文件），多出 web/src/lib/page-modules.ts 的 15 行 lib → @/pages/*（懒加载路由组合根），逐条登记在 ALLOWED 中。
- G-01/G-02/G-03/G-04/G-05/G-06 没有全站检查，按规范 23.2 只登记「未拦 / 部分」并在 DESIGN.md §20 注明未覆盖范围。
- 交底 §3.7 原要求「对 notify.ts 加一条源码断言」，评审按规范 19.4（行为 > 结构 > 源码字符串）与 ADR-052 决策 5 改为 web/src/lib/notify.test.ts 行为测试。
- 评审修复补了 DESIGN.md §7 一行（10.2「重试/查看详情」现状差异登记）与 §20 两处未覆盖说明。

待裁定：

1. 看板 366 天上限静态门禁（web/scripts/check-dashboard-date-guard.mjs）只在 ops/verify.sh，是否补进 ci.yml 与 ops/verify.ps1（spec 明确本波不补，待维护者定）。
2. web/src/lib/page-modules.ts 的 15 行 lib → pages 是否移出 lib（视为 app 层组合根）。
3. G-01–G-06 是否另立一波补门禁（方向：G-04 用 ESLint no-restricted-syntax、G-05/G-06 用 jsx-a11y、G-02/G-03 类名扫描、G-01 棘轮）。
4. G-16（不新增 axe-core 依赖）、G-17（W10 起无演示数据）登记为不适用，是否符合维护者口径。
5. web/src/pages/ops_settings.tsx:665 自定义子导航 <nav> 与 DESIGN.md §6「页签条一律换行」不符，归哪个工作包修。
6. 图标五档线宽中 18px/24px 未在现有数据下采到（源码零显式线宽），如实记为没验证。
