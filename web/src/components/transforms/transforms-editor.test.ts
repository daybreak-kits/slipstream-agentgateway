import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { UpstreamTransforms } from "@/types";

import { TransformsDocumentEditor } from "./transforms-editor";

const savedParams = [{ field: "temperature", expression: "llmRequest.tier == 'pro' ? 0.2 : 0.7" }];

function documentWithParams(): UpstreamTransforms {
  return {
    request_headers: [],
    request_body: [],
    response_headers: [],
    response_body: [],
    request_params: savedParams,
  };
}

function renderEditor(level: "upstream" | "global", value: UpstreamTransforms): string {
  return renderToStaticMarkup(
    createElement(TransformsDocumentEditor, {
      value,
      onChange: () => undefined,
      level,
    }),
  );
}

describe("F14：参数表达式只在上游渠道编辑，全局改写不提供会丢弃原值的编辑入口", () => {
  it("上游层级保留参数表达式编辑器，可以正常新增/编辑", () => {
    const html = renderEditor("upstream", documentWithParams());
    expect(html).toContain('data-slot="transforms-param-expressions"');
    expect(html).toContain("添加表达式");
    expect(html).toContain("temperature");
  });

  it("全局层级明确说明参数表达式仅属于上游渠道、不可在此编辑，并保留已有原值", () => {
    const html = renderEditor("global", documentWithParams());
    expect(html).not.toContain("添加表达式");
    expect(html).not.toContain('data-slot="transforms-param-expressions"');
    expect(html).toContain('data-slot="transforms-global-params-notice"');
    expect(html).toContain("参数表达式仅属于上游渠道");
    expect(html).toContain("不能在这里编辑");
    expect(html).toContain("原值会原样保留");
    expect(html).toContain("1 条");
  });

  it("全局层级没有原值时也说明去哪里维护，不误称已经配置", () => {
    const html = renderEditor("global", {
      request_headers: [],
      request_body: [],
      response_headers: [],
      response_body: [],
      request_params: [],
    });
    expect(html).not.toContain("添加表达式");
    expect(html).toContain("不能在这里编辑");
    expect(html).toContain("上游渠道");
    expect(html).not.toContain("原值会原样保留");
  });
});

