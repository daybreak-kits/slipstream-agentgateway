
## 复核（2026-12-15，规格轴复查后）

环境：隔离后端 3799 + 隔离站点 3798（`R/.scratch/w16/vis/serve.mjs` 反代 `dist`），SQLite `.scratch/tmp/visD/vis.db`，msedge + playwright-core，375×900 与 768×1024 均 `hasTouch/isMobile`。证据 `.scratch/tmp/visD/evidence.json`，截图 `.scratch/shots/w16/verify/176-cols-{375,768}-*.png`（14 张）。

计数口径：容器 = `[data-slot=table-wrap]`；可见数据列 = 表头 rect 与容器相交且可见宽 ≥24px，排除 sticky-right 操作列与行选择控制列。

| 页面 | 375 可见数据列（复核前） | 375（修复后） | 768 | ≥3 |
| --- | --- | --- | --- | --- |
| 日志 | 3（日期时间 96 / 模型 219 / 用户 26） | 3 | 5 | 是（第三列仅 26px 可见） |
| 用户 | 4 | 4 | 6 | 是 |
| 角色 | 2 | 2 | 5 | **否** |
| 价目 | 2 | 2 | 5 | **否** |
| 上游渠道 | 3 | 3 | 5 | 是 |
| 公开模型 | 2 | **3**（公开模型 / 策略 / 售价） | 4 | 是（修复后） |
| 上游模型 | 3 | 3 | 5 | 是 |

首列不冻结：375 七页滚到最右后 0 列贴左缘；768 两处几何重合（角色页 `scrollWidth == clientWidth` 无法横滚、价目页 768 滚到底时「类型」恰在左缘）经 `position: static` 与半程位置复核均非冻结。

375 触摸横滚：CDP `Input.dispatchTouchEvent` 真手势，七页 scrollLeft 均 0 → 239–486，拖动过程 URL 未变。

**复核发现并修掉的两处**（提交 `9ca9d91`）：

1. 勾选列在触摸档 68px（鼠标档 40px）：`index.css` 的 `pointer: coarse` 规则给所有 `button` 44px 下限，Radix 勾选框是 `<button role=checkbox>`，边框盒被撑成 44×44。公开模型 375 因此只有 2 列（第三列差 1.7px）。改为视觉 16×16、热区用 `::after` 四周各扩 14px 到 44×44（规范 15.3 要的是热区），选择列回到 40px；矩阵新增「勾选列 ≤48px」断言，粗指针按钮断言排除 role=checkbox。
2. 日志「用户」列在 auto 布局下塌到 42px，16 字用户 ID 按 `break-all` 逐字换行，375 与 768 每行 **377px**、50 行表高 19030px（非触摸同样复现）。给列声明下限 `meta.width=7rem` 后行高 77px，可见数据列仍 3。`logs/columns.test.ts` 新增断言，负向自证去掉 `meta.width` 后恰好 1 failed。

**仍未达 ≥3 的两页**：角色 375 被「名称」列 288px 吃掉（标识 77 + 名称 288 > 容器 341）；价目 375 被「模型」183px + 勾选 40px 吃掉（类型列差约 50px 进屏）。两列都是内容宽列，收窄要动列宽登记值（票 161 明写宽屏标识符不靠截断），**未自行改**，等维护者决定是否在窄屏给这两列加上限。矩阵里这两页仍按 `narrowVisibleColumns: 1` 登记（未收紧，也未放宽）。

> 2026-12-16 口径更正（维护者裁定）：本节里的「可见数据列 ≥3」这一读数**不再作门禁**，矩阵的窄屏断言改成结构性不变量（数据区非零、操作可达、信息有出路），可见列数只作报告读数。上面的数字保留为当时的实测证据。

**真机复核**：`adb devices` 不存在，`%LOCALAPPDATA%\Android\Sdk`、`C:\Android`、BlueStacks/emulator 目录均无，本轮仍只有 Chromium(msedge) 触摸模拟；真机轴锁定、边缘返回手势、合成器行为**没验证**。

375 指标卡轻点下钻（本轮回归点）：第一下出 `role=tooltip`「请求量：56」且 URL 仍 `/dashboard`，第二下才跳 `/logs?window=24h`，4/4 通过；截图 `176-tap-tooltip-375.png`、`176-tap-navigate-375.png`。
