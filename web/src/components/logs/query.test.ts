import { describe, expect, it } from "vitest";

import { applyLogQuickFilter, createDefaultLogFilters } from "./query";

describe("日志常用筛选（票 53）", () => {
  it("「失败请求」把状态切到 has_error=true，其他字段不动", () => {
    const draft = { ...createDefaultLogFilters(), keyword: "model:glm", model: "glm-5.3" };
    const next = applyLogQuickFilter(draft, "failed");
    expect(next.status).toBe("error");
    expect(next.keyword).toBe("model:glm");
    expect(next.model).toBe("glm-5.3");
    expect(draft.status).not.toBe("error");
  });
});
