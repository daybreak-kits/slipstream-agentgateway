import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/control-plane/errors";

import { ConflictNotice } from "./conflict-notice";

function versionConflict(): ApiError {
  return new ApiError(409, "CONFLICT", "别人已经改过，这次没有生效", "req", {
    latest_version: 7,
    updated_at_ms: 1710000000000,
  });
}

function duplicateConflict(): ApiError {
  return new ApiError(409, "CONFLICT", "模型名称已存在: gpt-4o", "req", {
    field: "name",
    value: "gpt-4o",
    entity: "公开模型",
    table: "public_models",
  });
}

describe("ConflictNotice（票 51/53）", () => {
  it("版本冲突显示统一文案、最新版本号与加载按钮", () => {
    const html = renderToStaticMarkup(
      createElement(ConflictNotice, { error: versionConflict(), onReload: () => undefined }),
    );
    expect(html).toContain("别人已经改过，这次没有生效");
    expect(html).toContain("版本 7");
    expect(html).toContain("加载最新内容");
    expect(html).toContain("你填写的内容还在");
  });

  it("重名冲突也落到同一套提示，并显示 field/value", () => {
    const html = renderToStaticMarkup(
      createElement(ConflictNotice, { error: duplicateConflict(), onReload: () => undefined }),
    );
    expect(html).toContain("名称已被占用，这次没有生效");
    expect(html).toContain("name");
    expect(html).toContain("gpt-4o");
    expect(html).toContain("加载最新内容");
  });

  it("非 409 不渲染", () => {
    const html = renderToStaticMarkup(
      createElement(ConflictNotice, {
        error: new ApiError(422, "validation_error", "字段：原因"),
      }),
    );
    expect(html).toBe("");
  });
  it("重载在途保留加载按钮原宽度槽位并用 aria-busy 标记（INT-02）", () => {
    const html = renderToStaticMarkup(
      createElement(ConflictNotice, {
        error: versionConflict(),
        onReload: () => undefined,
        reloading: true,
      }),
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("加载中…");
    expect(html).toMatch(/class="[^"]*invisible[^"]*"[^>]*>加载最新内容</);
  });
});
