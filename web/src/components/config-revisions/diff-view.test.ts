import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ConfigRevisionDiffOut } from "@/generated/contract";

import { DiffView } from "./diff-view";

const diff: ConfigRevisionDiffOut = {
  left: {
    revision_id: null,
    current: true,
    artifact_hash: "h-left",
    operator: "",
    created_at_ms: 0,
  },
  right: {
    revision_id: "rev_03",
    current: false,
    artifact_hash: "h-right",
    operator: "admin",
    created_at_ms: 1_700_000_000_000,
  },
  summary: { same: 1, added: 1, removed: 1 },
  lines: [
    { op: "same", text: "server:", left_line: 3, right_line: 5 },
    { op: "removed", text: "  port: 8080", left_line: 7, right_line: null },
    { op: "added", text: "  port: 9090", left_line: null, right_line: 8 },
  ],
};

function render(): string {
  return renderToStaticMarkup(createElement(DiffView, { diff }));
}

describe("文字对比组件（票 61）", () => {
  it("两侧的称呼与摘要计数都在", () => {
    const html = render();
    expect(html).toContain("当前运行版本");
    expect(html).toContain("版本 rev_03");
    expect(html).toContain("相同 1 行，新增 1 行，删除 1 行");
  });

  it("逐行显示两侧行号与增删标记", () => {
    const html = render();
    expect(html).toContain(">3<");
    expect(html).toContain(">5<");
    expect(html).toContain(">7<");
    expect(html).toContain(">8<");
    expect(html).toContain("port: 8080");
    expect(html).toContain("port: 9090");
  });

  it("新增行绿色、删除行红色、相同行不着色", () => {
    const html = render();
    expect(html).toMatch(/data-op="added"[^>]*bg-success-soft|bg-success-soft[^>]*data-op="added"/);
    expect(html).toMatch(
      /data-op="removed"[^>]*bg-danger-soft|bg-danger-soft[^>]*data-op="removed"/,
    );
    expect(html).not.toMatch(/data-op="same"[^>]*bg-(success|danger)-soft/);
  });
});
