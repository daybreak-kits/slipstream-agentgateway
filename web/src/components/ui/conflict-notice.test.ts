import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/control-plane/errors";

import { ConflictNotice } from "./conflict-notice";

describe("版本冲突提示（票 53）", () => {
  it("版本号冲突时给出「别人已经改过，这次没有生效」与加载按钮", () => {
    const error = new ApiError(409, "CONFLICT", "别人已经改过，这次没有生效", "req_1", {
      latest_version: 7,
      updated_at_ms: 1_700_000_000_000,
    });
    const html = renderToStaticMarkup(
      createElement(ConflictNotice, { error, onReload: () => undefined }),
    );
    expect(html).toContain("别人已经改过，这次没有生效");
    expect(html).toContain("版本 7");
    expect(html).toContain("加载最新内容");
  });

  it("重名等其他 409（details 里没有版本号）不当作版本冲突", () => {
    const error = new ApiError(409, "CONFLICT", "name 已存在", "req_2", {});
    const html = renderToStaticMarkup(createElement(ConflictNotice, { error }));
    expect(html).toBe("");
  });
});
