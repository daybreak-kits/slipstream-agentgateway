# 105: 摘掉 W12 留下的集成工作树

**What to build:** 仓库旁边的 `w12-integration` 工作树摘掉，分支 `w12/ui-spec-landing` 保留。工作树里的两个依赖目录是指向主工作区的联接，必须先摘联接再摘工作树，否则会把主工作区的依赖一起删掉。核对完直接摘，不用再给维护者看核对结果（维护者裁定）。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §14.1（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 无

**Status:** ready-for-agent

- [ ] 动手前的四项核对都成立，结果写进回执；任何一项不成立就停下，不摘
- [ ] 两个联接用只删链接的办法摘掉了；摘完主工作区的 `web/node_modules` 与 `api/.venv` 完好
- [ ] 没有用删目录的办法去删工作树；`git worktree remove` 被拒绝时没有加 `--force`
- [ ] `git worktree list` 只剩主工作区；分支 `w12/ui-spec-landing` 还在
- [ ] 主工作区里 Node 与 `api/.venv` 里的 Python 都还能跑
