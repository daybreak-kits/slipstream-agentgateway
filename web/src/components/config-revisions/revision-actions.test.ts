import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ConfigRevision } from "@/types";

import { RevisionActions } from "./revision-actions";

const failed: ConfigRevision = {
  id: "rev_08",
  artifact_hash: "h8",
  adapter_id: "openai-chat",
  operator: "admin",
  reason: "校验失败",
  trigger: "manual",
  status: "failed",
  has_full_content: true,
  previous_revision_id: "rev_07",
  error_detail: "基座网关校验失败：未知字段 model_aliases",
  validation_note: "",
  created_at_ms: 1_700_000_000_000,
};

const active: ConfigRevision = { ...failed, id: "rev_09", status: "active", error_detail: "" };

describe("配置版本行的操作（票 61）", () => {
  it("失败行给「重试」和「详情」两个操作", () => {
    const html = renderToStaticMarkup(
      createElement(RevisionActions, {
        row: failed,
        retryPending: false,
        canRetry: true,
        onOpen: vi.fn(),
        onRetry: vi.fn(),
      }),
    );
    expect(html).toContain("重试");
    expect(html).toContain("详情");
  });

  it("等生效时重试按钮写「重试中」", () => {
    const html = renderToStaticMarkup(
      createElement(RevisionActions, {
        row: failed,
        retryPending: true,
        canRetry: true,
        onOpen: vi.fn(),
        onRetry: vi.fn(),
      }),
    );
    expect(html).toContain("重试中");
  });

  it("没有 config:write 时不显示重试（下发是写操作）", () => {
    const html = renderToStaticMarkup(
      createElement(RevisionActions, {
        row: failed,
        retryPending: false,
        canRetry: false,
        onOpen: vi.fn(),
        onRetry: vi.fn(),
      }),
    );
    expect(html).not.toContain("重试");
    expect(html).toContain("详情");
  });

  it("其它行重试在途时本行也禁用并说明原因（G-06 防止并发 apply）", () => {
    const html = renderToStaticMarkup(
      createElement(RevisionActions, {
        row: failed,
        retryPending: false,
        retryBusy: true,
        canRetry: true,
        onOpen: vi.fn(),
        onRetry: vi.fn(),
      }),
    );
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*重试/);
    expect(html).toContain("已有一次重试下发正在进行");
    expect(html).not.toContain("重试中");
  });

  it("没有失败的版本行不给重试", () => {
    const html = renderToStaticMarkup(
      createElement(RevisionActions, {
        row: active,
        retryPending: false,
        canRetry: true,
        onOpen: vi.fn(),
        onRetry: vi.fn(),
      }),
    );
    expect(html).not.toContain("重试");
    expect(html).toContain("详情");
  });
});
