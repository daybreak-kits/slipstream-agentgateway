/**
 * ADR-082 / ADR-084 前端契约（R05 / A10）：写进价的 models.dev 动作需要 billing:cost，
 * 仅解除绑定与发现候选不加价；没有成本查看权限时禁用并写明原因。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

describe("上游渠道 · 拉取模型（R05 / R06）", () => {
  it("发现只用 upstreams:write；导入另算 billing:cost 并传给弹窗", () => {
    const page = read("../../pages/upstream_detail.tsx");
    expect(page).toContain('const canFetchModels = can("upstreams:write")');
    expect(page).toMatch(/const canImportModels = canFetchModels && can\("billing:cost"\)/);
    expect(page).toContain("canImport={canImportModels}");
  });

  it("弹窗:缺成本权限禁用导入并显示可见原因与 title/aria-describedby", () => {
    const dialog = read("../upstreams/discover-dialog.tsx");
    expect(dialog).toMatch(/canImport: boolean/);
    expect(dialog).toMatch(/!canImport/);
    expect(dialog).toContain("成本查看权限");
    expect(dialog).not.toMatch(/sr-only[\s\S]{0,160}成本查看权限/);
    expect(dialog).toContain("aria-describedby={importDisabled");
    expect(dialog).toContain("title={importDisabled ? importDisabledReason : undefined}");
  });
});

describe("上游模型列表与详情（R05 / A10）", () => {
  it("同步 models.dev 只填进价：受 canCost 门禁，禁用时写原因；其余写操作仍只看写权限", () => {
    const tab = read("./upstream-models-tab.tsx");
    expect(tab).toMatch(/disabled=\{!canCost \|\| syncModelsDev\.isPending\}/);
    expect(tab).toContain("成本查看权限");
    expect(tab).toMatch(/aria-describedby=\{!canCost \? [^}]+\}/);
    // 批量改价仍只给有成本权限的人；批量启停/删除等非成本动作保持原门禁。
    expect(tab).toMatch(
      /\{canCost \? \(\s*<Button variant="secondary" onClick=\{\(\) => setBatchPrice\(true\)\}/,
    );
  });

  it("上游模型抽屉：从 models.dev 兑入与手动绑定都受 canCost 门禁，解除绑定只等自身提交态", () => {
    const drawer = read("./upstream-model-drawer.tsx");
    expect(drawer).toMatch(/disabled=\{!canCost \|\| adopt\.isPending\}/);
    expect(drawer).toMatch(/disabled=\{!canCost\}[\s\S]{0,700}手动指定条目/);
    expect(drawer).toContain("成本查看权限");
    const unbindBlock = drawer.slice(
      drawer.indexOf("const unbind = useMutation"),
      drawer.indexOf("const reloadLatest"),
    );
    expect(unbindBlock).toContain("clearModelsDevBinding");
    const unbindDisabledAt = drawer.indexOf("disabled={unbind.isPending}");
    const unbindButton = drawer.slice(unbindDisabledAt - 220, unbindDisabledAt + 220);
    expect(unbindButton).toContain("解除绑定");
    expect(unbindButton).not.toContain("!canCost");
  });

  it("手动指定条目弹窗也读取 billing:cost；缺权限时禁用绑定并写原因，候选缺成本键不显示 $0", () => {
    const dialog = read("./modelsdev-bind-dialog.tsx");
    expect(dialog).toContain('can("billing:cost")');
    expect(dialog).toMatch(/!canCost/);
    expect(dialog).toContain("成本查看权限");
    expect(dialog).not.toContain('cost_input_usd || "0"');
    expect(dialog).not.toContain('cost_output_usd || "0"');
  });

  it("上游详情的路由与模型表按 canCost 隐藏进价列并说明原因", () => {
    const panel = read("../upstreams/models-panel.tsx");
    expect(panel).toMatch(/\.\.\.\(canCost\s*\?\s*\[\s*\{[\s\S]{0,120}key: "price"/);
    expect(panel).toContain("成本查看权限");
  });
});
