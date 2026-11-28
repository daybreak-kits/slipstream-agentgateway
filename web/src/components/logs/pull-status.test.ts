import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { fmtMs } from "@/lib/format";

import { LogsPullNote } from "./pull-status";

describe("日志页回流说明（票 60 乙-6）", () => {
  it("写明约 10 秒回流一次与上次回流时间", () => {
    const html = renderToStaticMarkup(
      createElement(LogsPullNote, {
        lastSuccessAtMs: 1_760_000_000_000,
        canPull: true,
        pending: false,
        feedback: null,
      }),
    );
    expect(html).toContain("使用日志约 10 秒回流一次");
    expect(html).toContain("上次回流：");
    expect(html).toContain(fmtMs(1_760_000_000_000));
  });

  it("从没回流时明确说明，不显示空时间", () => {
    const html = renderToStaticMarkup(
      createElement(LogsPullNote, {
        lastSuccessAtMs: null,
        canPull: true,
        pending: false,
        feedback: null,
      }),
    );
    expect(html).toContain("还没回流过");
  });

  it("按下显示等待，回来后显示这次拉到的条数", () => {
    const pending = renderToStaticMarkup(
      createElement(LogsPullNote, {
        lastSuccessAtMs: 1_760_000_000_000,
        canPull: true,
        pending: true,
        feedback: null,
      }),
    );
    expect(pending).toContain("正在拉取…");
    const done = renderToStaticMarkup(
      createElement(LogsPullNote, {
        lastSuccessAtMs: 1_760_000_000_000,
        canPull: true,
        pending: false,
        feedback: { tone: "success", text: "这次拉到 12 条" },
      }),
    );
    expect(done).toContain("这次拉到 12 条");
    expect(done).toContain("aria-live");
  });

  it("没有 logs:pull 权限时说明只能重读已有数据", () => {
    const html = renderToStaticMarkup(
      createElement(LogsPullNote, {
        lastSuccessAtMs: null,
        canPull: false,
        pending: false,
        feedback: null,
      }),
    );
    expect(html).toContain("没有 logs:pull 权限");
  });
});
