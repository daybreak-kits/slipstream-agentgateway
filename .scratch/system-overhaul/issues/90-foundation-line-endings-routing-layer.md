# 90: 地基：行尾、BOM、路由层移出 lib、三条扫类名的检查

**What to build:** 后面的票能在干净的行尾与正确的依赖方向上开工：仓库用 `.gitattributes` 管行尾；Windows 版门禁脚本补回 BOM 能直接跑；懒加载路由表与路由预取移出 `lib`；规范的 G-01 至 G-03 在本项目有了检查；看板日期上限检查补进 CI 与 Windows 版门禁；词表里运营设置的分区数改成四个；另加一条尺寸混排的棘轮检查（小尺寸按钮挨着输入类控件，只减不增）。没有看得见的界面变化。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §1（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 无

**Status:** ready-for-agent

- [ ] `.gitattributes` 两行；全仓规范化后入库内容变了的只有四个入库时本身就带 CRLF 的文本文件；`ops/experiments/ag-lab/evidence/mock.jsonl` 没变（变了要停下来报告）
- [ ] `ops/verify.ps1` 开头有 UTF-8 BOM，Windows PowerShell 5.1 直接跑不再出解析错误
- [ ] 模拟一次全新检出（行尾是 LF）跑前端单测全过
- [ ] `page-modules.ts`、`route-preload.ts` 与它的测试在 `web/src/` 根目录；依赖方向检查的允许清单回到 13 行，`lib` 下新增一条反向引用时检查会失败
- [ ] G-01 视觉裸值检查带按文件的基线（只减不增），G-02、G-03 类名检查；三条各做了负向自证
- [ ] 尺寸混排的棘轮检查加了（小尺寸按钮挨着输入类控件），基线是加检查当天跑出来的数，只减不增，做了负向自证
- [ ] 看板日期上限检查在 `ops/verify.ps1`、CI、`ops/README.md` 里都有；门禁清单一致性检查通过，已知差异里不再有它
- [ ] 词表「运营设置」改成四个分区；术语门禁严格模式通过
- [ ] 设计登记第 16 节加了路由层；第 20 节 G-01 至 G-03、G-10 四行按实际落点改
- [ ] Windows 版全量门禁全过
- [ ] 不改任何页面与原语的实现（那是后面票的事）
