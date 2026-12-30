import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = readFileSync(fileURLToPath(new URL("./playground.tsx", import.meta.url)), "utf8");

describe("R43 Playground 共同提交入口与清空后果接线", () => {
  it("B3：send、两条 retryMessage 与 retrySession 全部经 runTurn -> preflightTurn；不保留旁路校验或旧默认上界", () => {
    expect(source).toContain("const preflightTurn = useCallback(");
    expect(source).toContain("const runTurn = useCallback(");
    expect(source).toContain("hasRegisteredLimit ? declaredLimit : undefined");
    expect(source).toContain("outputLimitKnown: hasRegisteredLimit");
    expect(source).toContain("registeredOutputLimit ?? undefined");
    // 只有共同预检这一处参数校验；错误提示不得再冒出 32768/MAX_SAFE_INTEGER 哨兵。
    expect(source.match(/chatParams\.validate\(/g) ?? []).toHaveLength(1);
    expect(source).not.toMatch(/Number\.MAX_SAFE_INTEGER/);
    expect(source).not.toMatch(/max_output_tokens\s*\?\?\s*(?:32768|DEFAULT_MAX_OUTPUT_TOKENS)/);
    expect(source).toMatch(
      /if \(!runTurn\(activeSession\.id, history, userMessage\)\) return;\s*\n\s*setDraft\(""\)/,
    );
    // retryMessage 的 user / assistant 两个分支各一处。
    expect(source.match(/void runTurn\(activeSession\.id/g) ?? []).toHaveLength(2);
    expect(source.match(/if \(!runTurn\(session\.id/g) ?? []).toHaveLength(1);
  });

  it("B4：清空确认捕获实际未发送正文字符数与待发附件数，并由共同说明函数列出后果", () => {
    expect(source).toContain("unsentDraftChars: Array.from(draft).length");
    expect(source).toContain("unsentAttachmentCount: attachments.length");
    expect(source).toMatch(
      /description: clearSessionDescription\(\s*target\.messageCount,\s*target\.unsentDraftChars,\s*target\.unsentAttachmentCount,/,
    );
  });
});
