import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ConfigRevisionDiffOut } from "@/generated/contract";
import type { ConfigRevision } from "@/types";

import { RevisionDiffPanel } from "./diff-panel";

const full: ConfigRevision = {
  id: "rev_03",
  artifact_hash: "h3",
  adapter_id: "openai-chat",
  operator: "admin",
  reason: "新增 embed-v4 目标",
  trigger: "manual",
  status: "active",
  has_full_content: true,
  previous_revision_id: "rev_02",
  error_detail: "",
  validation_note: "",
  created_at_ms: 1_700_000_000_000,
};

const summaryOnly: ConfigRevision = { ...full, id: "rev_01", has_full_content: false };

const diff: ConfigRevisionDiffOut = {
  left: { revision_id: "rev_02", current: false, artifact_hash: "h2", operator: "admin", created_at_ms: 1 },
  right: { revision_id: "rev_03", current: false, artifact_hash: "h3", operator: "admin", created_at_ms: 2 },
  summary: { same: 1, added: 1, removed: 0 },
  lines: [
    { op: "same", text: "gateway:", left_line: 1, right_line: 1 },
    { op: "added", text: "  port: 9090", left_line: null, right_line: 2 },
  ],
};

function render(props: Partial<Parameters<typeof RevisionDiffPanel>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(RevisionDiffPanel, {
      row: full,
      baseline: "",
      onBaselineChange: vi.fn(),
      loadCandidates: async () => ({ items: [], total: 0, total_capped: false, next_offset: null }),
      diff: undefined,
      loading: false,
      error: null,
      ...props,
    }),
  );
}

describe("详情里的文字对比（票 61）", () => {
  it("摘要行不给对比控件，标注只留了摘要", () => {
    const html = render({ row: summaryOnly });
    expect(html).toContain("只留了摘要");
    expect(html).not.toContain("选择对比基准");
  });

  it("选好基准后逐行显示对比与摘要计数", () => {
    const html = render({ baseline: "rev_02", diff });
    expect(html).toContain("相同 1 行，新增 1 行，删除 0 行");
    expect(html).toContain("版本 rev_02");
    expect(html).toContain("port: 9090");
  });

  it("对比失败就地显示后端原因", () => {
    const html = render({ baseline: "rev_02", error: "这两条版本都只留了摘要，暂时不能对比" });
    expect(html).toContain("这两条版本都只留了摘要，暂时不能对比");
  });

  it("还没选基准时提示怎么开始", () => {
    const html = render();
    expect(html).toContain("选择对比基准");
    expect(html).toContain("选一条版本或当前运行版本");
  });
});
