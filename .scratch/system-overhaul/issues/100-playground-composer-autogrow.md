# 100: 模型试验输入框随内容增高

**What to build:** 模型试验的输入框随内容增高，长到约 8 行后内部滚动；Enter 发送、Shift+Enter 换行不变。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §8（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 91（另加样板经维护者过目）

**Status:** ready-for-agent

- [ ] 输入框最少 3 行，随内容增高，约 8 行以后内部滚动
- [ ] Enter 发送、Shift+Enter 换行不变；输入法组合中回车不发送
- [ ] 结果区的「回到底部」没动
- [ ] 截图：输入 1 行、5 行、12 行三种高度
- [ ] 改到的页面顺手做完交底 0.4 的四件事
- [ ] 类型检查、lint、单元测试、前端静态检查、全量门禁通过
