import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { SUBMIT_PENDING_TITLE, pendingLabel, pendingTitle } from "./pending-action";

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

/**
 * 把源码切成一个个提交按钮块（不含开头标签的自闭合写法）。
 * 批量条的按钮是 BulkBarAction（票 193 把计数/档位收进 BulkBar）：它和 ActionButton
 * 提交的是同一批 batch 变更，提交中口径必须一起守。
 */
function actionButtonBlocks(source: string): string[] {
  return source
    .split(/<(?:ActionButton|BulkBarAction)/)
    .slice(1)
    .map((chunk) => chunk.split(/<\/(?:ActionButton|BulkBarAction)>/)[0] ?? "");
}

/** 每个 <ActionButton action="delete"> 元素（到 </ActionButton> 为止）的源码块。 */
function deleteButtons(source: string): string[] {
  return actionButtonBlocks(source).filter((chunk) => /action="delete"/.test(chunk));
}

/** 批量条里的启用/关闭/删除按钮：它们提交的是同一批 batch 变更。 */
function batchButtons(source: string): string[] {
  return actionButtonBlocks(source).filter((chunk) => /runBatch\(|setBatchDeleteOpen/.test(chunk));
}

/**
 * 票 138 的六处单条删除按钮所在的文件。
 * 数值是「该文件里 action="delete" 的按钮个数」，多出来就说明有新的删除按钮没走提交中口径。
 */
const DESTRUCTIVE_FILES: [string, number][] = [
  ["../pages/client_keys.tsx", 1],
  ["../pages/roles.tsx", 1],
  ["../components/upstreams/keys-panel.tsx", 1],
  ["../components/upstreams/models-panel.tsx", 2],
  ["../components/models/public-models-tab.tsx", 2],
  ["../components/models/upstream-models-tab.tsx", 2],
];

const BATCH_FILES = [
  "../components/models/public-models-tab.tsx",
  "../components/models/upstream-models-tab.tsx",
  // 票 134：上游详情模型面板补了同样的批量条。
  "../components/upstreams/models-panel.tsx",
];

describe("提交中口径的文案（规范 7.3 / 7.5 / 10.1 第 1 条）", () => {
  it("等待态用进行时文案，非等待态回到原动词", () => {
    expect(pendingLabel(true, "删除")).toBe("删除中…");
    expect(pendingLabel(false, "删除")).toBe("删除");
    expect(pendingLabel(true, "批量启用")).toBe("批量启用中…");
  });

  it("等待态的禁用原因写明正在提交，非等待态保留调用方自己的原因", () => {
    expect(pendingTitle(true)).toBe(SUBMIT_PENDING_TITLE);
    expect(pendingTitle(true, "至少保留一把密钥")).toBe(SUBMIT_PENDING_TITLE);
    expect(pendingTitle(false)).toBeUndefined();
    expect(pendingTitle(false, "至少保留一把密钥")).toBe("至少保留一把密钥");
  });
});

describe("破坏性按钮提交中禁用（票 138）", () => {
  it.each(DESTRUCTIVE_FILES)("%s 的每个删除按钮都带禁用、进行时文案与原因", (file, count) => {
    const source = read(file);
    const buttons = deleteButtons(source);
    expect(buttons.length).toBe(count);
    for (const button of buttons) {
      expect(button, "删除按钮没有接提交中禁用\n" + button).toContain("disabled={");
      expect(button, "删除按钮没有进行时文案\n" + button).toContain("pendingLabel(");
      expect(button, "删除按钮没有禁用原因\n" + button).toContain("pendingTitle(");
    }
  });

  it.each(BATCH_FILES)("%s 的批量条在提交中禁用并写明原因", (file) => {
    const buttons = batchButtons(read(file));
    expect(buttons.length).toBe(3);
    for (const button of buttons) {
      expect(button, "批量按钮没有接提交中禁用\n" + button).toContain("disabled={batch.isPending}");
      expect(button, "批量按钮没有写禁用原因\n" + button).toContain(
        "pendingTitle(batch.isPending)",
      );
    }
  });
});
