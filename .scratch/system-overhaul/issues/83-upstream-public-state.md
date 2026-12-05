# 83: 上游模型「公开状态」（两处入口 + 批量，复用公开模型批量接口）

**What to build:** 在「模型 → 上游模型」页签与「上游渠道」详情里的模型表都加「公开状态」列：用颜色、图标与文字表达「公开」或「仅内部」，行内一键切换；两处都支持批量「设为公开 / 设为隐藏」。

语义（用户已定）：

- 隐藏后外部调用者调不到该上游模型的直连别名（`<上游>/<模型>`），但自家手工编排的公开模型的路由组合仍能正常调用它；设回公开即恢复对外直调。
- 启用与公开是两个独立功能，互不禁用：模型可以启用但仅内部，也可以启用且公开。
- 公开状态不新增持久字段：它等于「该上游模型是否有一条启用的直连自动公开模型」。由后端在行上给出状态与直连别名标识，前端不按名字自行判断。
- 切换复用现有的公开模型批量接口（`PATCH /api/v1/public-models/batch`，`ids` + `action`）；单条切换也走它（`ids` 只传一条）。不新增单条接口、字段或动作。保存即下发沿用该接口已有路径。
- 需要公开模型写权限。置灰四种情形并给出原因：上游模型未启用、上游渠道未启用、直连别名已被改造成多成员组合（没有可切换对象）、没有权限。
- 公开模型页的「关闭 / 启用」语义与文案不变；被隐藏上游的自动行仍显示为已关闭。

做法与文件归属见实施交底 §5。

**Blocked by:** None (can start immediately)

**Status:** resolved (2026-12-05)

- [x] 两处模型表都有「公开状态」列与行内切换；两处都有批量「设为公开 / 设为隐藏」
- [x] 设为隐藏后下发成功，基座网关配置里不再包含该直连别名；引用同一上游模型的手工公开模型仍在配置里且可调通
- [x] 设回公开后直连别名恢复出现
- [x] 单条与批量发同一个请求（`ids` + `action`），无新增接口 / 字段 / 动作
- [x] 四种不可用情形置灰并显示原因
- [x] 无权限用户看不到可用控件（或置灰）且点击不发出请求
- [x] 公开模型页对被隐藏上游的自动行仍显示「已关闭」
- [x] 门禁绿：相关 pytest / vitest / typecheck / lint

## 回执（2026-12-05）

后端（判定唯一留在 l05_service）：

- api/src/l05_service/auto_public.py 新增 PublicState = Literal[public|internal|custom]、public_state(direct)、direct_public_models(session, upstreams, models)（一次查询批量判定：auto_generated + 名字 <上游>/<模型> + 恰好一个成员指向它）、direct_public_model()；sync_upstream_model_enabled 改为调用同一函数，删掉重复的名字拼接/单成员判定。
- api/src/l06_api/list_models.py：UpstreamModelOut 增 direct_public_model_id 与 public_state；routers_models.py 的 _um_body 接收 direct_public，list 路由一页一次批量查、create/get/patch 单条查。不新增接口/动作/列/迁移。
- web/src/generated/contract.ts 重新生成（UpstreamModelOut/UpstreamModelPatchOut 各 +2 字段）。

前端：

- 新增 web/src/components/models/public-state.ts（纯逻辑 + usePublicStateMutation）：状态文案、publicStateControl()（四种置灰，优先级 无权限 > custom > 上游模型未启用 > 上游渠道未启用）、publicStateRowRequest()（ids=[该直连别名]）、publicStateBatch()（设为公开/隐藏，跳过不可切换或已达标行并计 skipped）；切换复用 PATCH /api/v1/public-models/batch，保存即下发。
- 新增 public-state-cell.tsx（PublicStateCell 彩点+文案+HoverInfo 原因；PublicStateBatchButtons 一次请求带全部可切换 id）。
- upstream-models-tab.tsx：类型列后插「公开状态」列（9rem）+ 已选区批量按钮；upstreams/models-panel.tsx：新增勾选列 +「公开状态」列 + 已选批量条。两处的勾选列与批量条都按 `public_models:write` 显形（原先误按 `upstream_models:write`，本批已修复）。

证据：

- pytest tests/integration/test_upstream_public_state_api.py（新增 2 例，HTTP+渲染闭环：隐藏并下发后配置无直连名、引用同上游模型的手工公开模型仍在、revision 恰好多一条；设回公开恢复；改造为多成员组合后 public_state=custom 且不再被连带改）→ RC=0（2 passed）。
- ops/contract/gen_ts.py --check RC=0；node ops/checks/terminology_audit.mjs --strict PASS。
- cd web：npx vitest public-state.test.ts → 12 passed；npx tsc --noEmit 通过；改动文件 eslint/prettier 通过。
- 3700 端到端验收通过：`/models?tab=upstream` 表头含「公开状态」列，行内切换与批量「设为公开 / 设为隐藏」可用；上游渠道详情的模型表同样含「公开状态」列与批量条。


## 补充（2026-12-05，用户验收反馈）

用户认为「公开状态」只靠彩点文案切换不够显眼，要求行上给出显式的「隐藏 / 公开」按钮：

- `web/src/components/models/public-state-cell.tsx` 拆成「只读徽标（彩点 + 文案 + 悬浮说明）+ 显式 ActionButton」：公开 → 隐藏（`unpublish`，琥珀）、仅内部 → 公开（`publish`，绿）；`state=custom` 或没有可切换直连别名时只留徽标；无权限 / 上游模型未启用 / 上游渠道未启用时按钮置灰并把原因放进 title。
- `web/src/lib/icons.ts` 的 `ACTION_ICONS` / `ACTION_TONES` 新增 `publish: Globe/success`、`unpublish: EyeOff/warning`（Eye 已被「查看」占用）。
- 两处公开状态列宽 9rem → 11rem。
- 接口、动作、批量请求体形状全部不变；`PublicStateBatchButtons` 未动。
- 3700 实测：qwen-flash 点「隐藏」→ 行变「仅内部」、公开模型页 `qianxin/qwen-flash` 自动行变「启用」（已关闭）；点「公开」→ 行恢复、自动行恢复启用。

偏差与已知：

1. 新增 3 个文件（public-state.ts / public-state-cell.tsx / public-state.test.ts）超出「允许改」字面清单：两处表格共用同一判定与请求体形状，且 spec 要求控件形状单测缝；否则双份复制。
2. 批量只作用于当前页已选行（行状态需要行数据，模型页是服务端分页）；跨页批量需后端按条件批量，未做。
3. 上游详情页的勾选列/批量条原先按 `upstream_models:write` 显形，与动作实际所需的 `public_models:write` 不一致——已修复：两处入口的公开状态控件与批量条统一按 `public_models:write` 显形。
4. 前端无渲染级测试（vitest 是 node 环境只收 *.test.ts）；Playwright 冒烟留给整批验收。
5. 与审计 #1/#3 交叉的两条既有缺陷已在票 85 本波修掉（`set_model_enabled` 单一路径；`patchPayloadOf` 只在 enabled 真脏时携带）。
