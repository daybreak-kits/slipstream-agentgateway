import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { LogAttemptOut } from "@/generated/contract";

import { RequestAttemptChain } from "./request-attempt-chain";

const BODY =
  '{"error": {"message": "invalid model: 上游拒绝了这次请求，请检查公开模型的映射是否指向一个存在的上游模型"}}';

function attempt(overrides: Partial<LogAttemptOut> = {}): LogAttemptOut {
  return {
    attempt: 1,
    started_at_ms: 1_700_000_000_000,
    duration_ms: 240,
    status_code: 400,
    outcome: "error",
    error_type: "invalid_request_error",
    error_message: "",
    upstream_id: "ups_one#1",
    upstream_name: "",
    upstream_key_seq: 1,
    model: "glm-5.3",
    ...overrides,
  } as LogAttemptOut;
}

function render(attempts: LogAttemptOut[], upstreamErrorBody?: string | null): string {
  return renderToStaticMarkup(
    createElement(RequestAttemptChain, { attempts, upstreamErrorBody }),
  );
}

/**
 * 折叠行与展开区在同一份静态标记里（details 的内容 SSR 时也渲染），
 * 所以按展开区的 data-slot 切分，分别断言「摘要」与「全文」。
 */
function collapsedPart(html: string): string {
  return html.split('data-slot="attempt-detail-body"')[0] ?? "";
}

/** 展开区里「上游响应」那一段的正文（超出即取到标记之后的全部标记，断言用包含即可）。 */
function fullBodyPart(html: string): string {
  return html.split('data-slot="attempt-upstream-body-full"')[1] ?? "";
}

/** 票 175：失败请求的日志里要能看到上游返回了什么（列表行摘要 + 详情全文）。 */
describe("路由链里的上游响应内容（票 175）", () => {
  it("失败轮折叠行带上游响应片段，长度沿用 60 字上限", () => {
    const collapsed = collapsedPart(render([attempt()], BODY));
    expect(collapsed).toContain("上游响应：");
    // 60 字上限截断后以省略号收尾（摘要末尾的那个 …，不是原文里的）。
    expect(collapsed).toContain("…</span>");
  });

  it("全文进展开区，取不到时写「上游未返回响应内容」", () => {
    expect(fullBodyPart(render([attempt()], BODY))).toContain(
      "请检查公开模型的映射是否指向一个存在的上游模型",
    );
    expect(render([attempt()], "")).toContain("上游未返回响应内容");
  });

  it("调用方另有全文出口时（不传该 prop）链里不重复渲染", () => {
    const html = render([attempt()], undefined);
    expect(html).not.toContain("上游响应：");
  });

  it("成功请求不显示上游响应内容", () => {
    const html = render([attempt({ status_code: 200, outcome: "ok" })], "");
    expect(html).not.toContain("上游响应：");
  });
});
