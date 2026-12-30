import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), "utf8");

/**
 * F01 wiring: these guards are client effects, so node SSR cannot mount them.
 * Behaviour of the shared dirty channel is covered by dirty-navigation.test;
 * these assertions keep each MCP editor connected to that same channel.
 */
describe("final review F01：MCP 编辑器接入共享脏状态与切换确认", () => {
  it("draft form, staged secrets and audience draft each register through useDirtyGuard", () => {
    const draftForm = read("./mcp-draft-form.tsx");
    const secret = read("./mcp-secret-panel.tsx");
    const audience = read("./mcp-audience-panel.tsx");
    expect(draftForm).toContain(
      'useDirtyGuard(dirty, "有尚未保存的 MCP 服务草稿修改；离开会丢失这些修改。")',
    );
    expect(secret).toContain("useDirtyGuard(");
    expect(secret).toContain("hasStagedSecrets");
    expect(secret).toContain("!isBlankSecretInput(value)");
    expect(audience).toContain('useDirtyGuard(dirty, "有尚未保存的 MCP 受众修改；离开会丢失。")');
  });

  it("page confirms before replacing a dirty editor and guards both create and edit switches", () => {
    const page = read("../../pages/mcp-services.tsx");
    expect(page).toContain("if (isDirty()) {");
    expect(page).toContain("setPendingSwitch(next);");
    expect(page).toContain("function confirmEditorSwitch()");
    expect(page).toContain('title="切换上方草稿编辑对象？"');
    expect(page).toContain("下方各草稿卡片的秘密输入、受众草稿及待核对状态会继续保留");
    expect(page).toContain("function openCreate(source?: McpApprovedSource) {");
    expect(page).toContain('requestEditorSwitch({ kind: "create", source });');
    expect(page).toContain('requestEditorSwitch({ kind: "edit", draft });');
    expect(page).toContain("editorLocked={switchingLocked}");
  });

  it("audience reload confirms before discarding dirty draft and still verifies through shared feedback", () => {
    const audience = read("./mcp-audience-panel.tsx");
    expect(audience).toContain("function guardedReload(): Promise<void> {");
    expect(audience).toContain("if (!localDirty) return loadLatestFromServer();");
    expect(audience).toContain("setConfirmReload(true);");
    expect(audience).toContain('title="放弃未保存的受众修改并加载最新？"');
    expect(audience).toContain("void feedback.verify(guardedReload);");
    expect(audience).toContain("pending?.reject(");
  });

  it("all MCP write classes use the shared save-feedback lock and polling is centrally declared", () => {
    const page = read("../../pages/mcp-services.tsx");
    expect(page).toContain("useSaveFeedback(createMutation");
    expect(page).toContain("useSaveFeedback(updateMutation");
    expect(page).toContain("editorFeedback.verify(reloadAfterConflict)");
    expect(read("./mcp-secret-panel.tsx")).toContain(
      "void feedback.verify(onReload ? reloadLatestForSecret : undefined);",
    );
    expect(read("./mcp-lifecycle-panel.tsx")).toContain("void feedback.verify(onReload);");
    expect(read("./mcp-secret-panel.tsx")).toContain("useSaveFeedback(mutation");
    expect(read("./mcp-lifecycle-panel.tsx")).toContain("useSaveFeedback(mutation");
    expect(read("./mcp-audience-panel.tsx")).toContain("useSaveFeedback(mutation");
    expect(page.match(/\.\.\.queryOptions\.pollOnFocus\("fast"\)/g)?.length).toBe(2);
    expect(read("../../lib/query-options.ts")).toContain("refetchOnWindowFocus: true");
  });

  it("queued create confirmation revalidates current runtime evidence and write lock at execution", () => {
    const page = read("../../pages/mcp-services.tsx");
    const evidence = read("./registration-evidence.ts");
    expect(page).toContain("function newRegistrationBlockReasonNow(atMs: number)");
    expect(page).toContain("editorLocked: editorChangeLocked()");
    expect(page).toContain("if (newRegistrationBlockReasonNow(Date.now())) return false;");
    expect(page).toContain(
      'if (next.kind === "create" && newRegistrationBlockReasonNow(Date.now())) return;',
    );
    expect(page).toContain("applyOpenCreate(pending.source);");
    expect(evidence).toContain("!runtimeObservationIsFreshAt(runtime, nowMs)");
    expect(evidence).toContain("if (editorLocked) return SWITCHING_EDITOR_REASON;");
  });
});
