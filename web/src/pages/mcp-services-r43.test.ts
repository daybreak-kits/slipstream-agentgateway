import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = readFileSync(fileURLToPath(new URL("./mcp-services.tsx", import.meta.url)), "utf8");

describe("R43 P-02 核对并发安全接线", () => {
  it("不确定写不再按版本相等直接替换或重挂；版本前进只暂存服务器快照并保留旧基线", () => {
    expect(source).toContain("uncertainDraftVerifyOutcome(");
    expect(source).not.toContain("shouldPreserveLocalDraftOnVerify");
    expect(source).toContain('if (outcome === "preserve-server-advanced")');
    expect(source).toContain("const serverValues = initialDraftFormValues(matching, latest);");
    expect(source).toContain("setStagedLatestDraft(latest);");
    expect(source).toContain("server: { version: latest.version, values: serverValues }");
    expect(source).toContain("function adoptStagedLatest()");
    expect(source).toContain("onAdoptLatest={stagedLatestDraft ? adoptStagedLatest : undefined}");
  });

  it("核对读取绑定 AbortSignal 与编辑器 generation；关闭/新开/切换都使旧请求失效", () => {
    expect(source).toContain("const reloadGenerationRef = useRef(0);");
    expect(source).toContain("reloadAbortRef.current?.abort();");
    expect(source).toContain(
      "const latestCatalog = await controlPlane.mcp.sourceCatalog({ signal: controller.signal });",
    );
    expect(source).toContain(
      "const latestDrafts = await controlPlane.mcp.listDrafts({ signal: controller.signal });",
    );
    expect(source.match(/if \(!requestIsCurrent\(\)\) return;/g) ?? []).toHaveLength(2);
    expect(source).toMatch(
      /function closeEditor\(\) \{\s*\/\/[^\n]*\n\s*invalidatePendingReload\(\);/,
    );
    // applyOpenCreate、applyOpenEdit、closeEditor 三个会话边界都调用失效函数。
    expect(source.match(/^\s*invalidatePendingReload\(\);/gm) ?? []).toHaveLength(3);
    expect(source).toContain("if (!requestIsCurrent() || aborted) return;");
  });
});
