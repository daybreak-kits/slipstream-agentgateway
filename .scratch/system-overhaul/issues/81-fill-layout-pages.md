# 81: 其余列表页套用一屏布局

**What to build:** 用 80 落地的填满页签与填满表格，把余下列表页改成恰好一屏、表格内部滚动、分页贴底：用户、策略、审计、客户端密钥、上游列表、模型试验。

模型页三个页签不在本票（见票 86），看板不在本票（见票 84）。表单与详情（新建/编辑公开模型、上游详情、改写规则编辑）保持整页滚动。

做法与文件归属见实施交底 §3。

**Blocked by:** 80

**Status:** resolved (2026-12-05)

- [x] 用户、策略、审计、客户端密钥、上游列表五页在 1280×720 与 1600×900 下恰好一屏，表格内部滚动，分页可见
- [x] 这五页的页签条 / 标题条无横向滚动条
- [x] 模型试验页恰好一屏：对话区与参数面板稳定占位、切换时不互相挤动
- [x] 表单与详情页行为不变（整页滚动）
- [x] 门禁绿：前端 typecheck / lint / test / build / bundle 预算

## 回执（2026-12-05）

实现（11 个改动文件 + 2 个新测试）：

- web/src/pages/users.tsx：根 flex h-full min-h-0 flex-col gap-4；页头/页签条 shrink-0；两个页签内容区 flex min-h-0 flex-1 flex-col。
- web/src/pages/roles.tsx：根一屏；工具条与权限注册表报错行 shrink-0；DataTable 传 fill。
- web/src/pages/gateway-policies.tsx：根一屏；页头/保存条/页签条 shrink-0；新增内容区 flex min-h-0 flex-1 flex-col overflow-hidden；策略/护栏/MCP 三个表单页签各自 min-h-0 flex-1 overflow-y-auto，配置版本页签 flex min-h-0 flex-1 flex-col。
- web/src/pages/config_revisions.tsx：根一屏；说明/工具条/保存反馈 shrink-0；DataTable 传 fill。
- web/src/pages/audits.tsx：两处 return 合并为单根一屏；视图页签与筛选行 shrink-0；DataTable 传 fill。
- web/src/components/audits/auth-failures-panel.tsx：面板 flex min-h-0 flex-1 flex-col gap-3；DataTable 传 fill。
- web/src/pages/client_keys.tsx：根一屏；页头 shrink-0；冲突提示仅在有错时占位；DataTable 传 fill。
- web/src/pages/upstreams.tsx：根一屏；只读提示/筛选条 shrink-0；DataTable 传 fill。
- web/src/pages/playground.tsx：根 lg:h-full；行容器 flex min-h-0 flex-1 lg:flex-row（去掉 lg:h-[calc(100vh-11rem)]）。
- web/src/components/users/users-panel.tsx：根 flex h-full min-h-0 flex-col gap-3；工具条 shrink-0；DataTable 传 fill。
- web/src/components/governance/panel.tsx：PageToolbar 新增 className?（用于 shrink-0）。
- 新增测试：web/src/pages/list-pages-layout.test.ts（26 例，源码契约扫描）、web/src/components/audits/auth-failures-panel.layout.test.ts（1 例，SSR DOM 断言 fill 类落地）。

关键决策：/users 与 /gateway-policies 不用 Tabs fill，而是手工复刻其几何（根 flex + TabBar shrink-0 + 内容区 flex-1 min-h-0 overflow-hidden），面板保持挂载只切显示类——Radix Tabs 会卸载未选中 Content，会丢用户列表筛选/翻页与策略页原始 JSON 编辑态。

证据：

- web：vitest 全量 74 文件 / 570 用例全绿；tsc --noEmit 0；eslint 0；check-ui-foundation 145/145；check-semantic-dirty 50/50；vite build 成功。
- Playwright（5173 + API 3700，admin/admin）：/users、角色页签、/gateway-policies 四页签、/audits、认证失败视图、/client-keys、/upstreams、/playground 在 1280x720 与 1600x900 两档 main 的 clientHeight === scrollHeight（656/656、836/836，均不整页滚）。
- 表格自滚且分页可见：审计表体 317/3486、上游 362/452、认证失败 321/452、角色 314/314；策略表单页签内容区 374/1035、374/1808 自滚。
- 仍整页滚的页面（属表单/详情页，按口径豁免）：/models/public/new 656/1264、/upstreams/<id> 656/904、/upstreams/<id>?tab=transforms 656/1609。
- document 横向两档 scrollWidth == clientWidth；main 内横向滚动只剩表格自身。截图 28 张 .scratch/shots/t81-*.png。

已知偏差与事实更正：

1. 客户端密钥真实路由是 /client-keys（票面写的 /client_keys 会 404），按真实路由验证。
2. 护栏页签内层 36 行规则表属于表单里的表，不自身滚动，由页签内容区统一滚动。
3. 未动（不属本票）：1280 宽下审计表 Δ141、上游表 Δ86 的表格自身横向滚动；/playground 对话区一处 19px 横向溢出（长文本，原有行为，document 未溢出）。
