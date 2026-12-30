import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RawJsonEditor } from "./raw-json-editor";

describe("原始 JSON 错误与字段程序关联（G-12/A11Y-04）", () => {
  it("有错误时 textarea 标记 aria-invalid 并指向带 id 的 alert 文案", () => {
    const html = renderToStaticMarkup(createElement(RawJsonEditor, { value: "{", onChange: vi.fn(), error: "JSON 语法错误：Unexpected end" }));
    const textarea = html.match(/<textarea[^>]*>/)?.[0] ?? "";
    const id = textarea.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(textarea).toContain('aria-invalid="true"');
    expect(id).toBeTruthy();
    expect(html).toContain('id="' + id + '"');
    expect(html).toContain('role="alert"');
  });
  it("无错误时不给 aria-invalid，说明仍显示", () => {
    const html = renderToStaticMarkup(createElement(RawJsonEditor, { value: "{}", onChange: vi.fn() }));
    expect(html).not.toContain('aria-invalid="true"');
    expect(html).toContain("直接编辑后端文档");
  });
});
