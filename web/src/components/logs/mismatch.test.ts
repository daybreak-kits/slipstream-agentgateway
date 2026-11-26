import { describe, expect, it } from "vitest";

import { logModelMismatch } from "./mismatch";

describe("模型不一致判定（票 53）", () => {
  it("请求与应答名字不同时给出两个名字", () => {
    expect(
      logModelMismatch({
        request_upstream_model: "glm-5.3",
        upstream_model: "glm-5.3-20260101",
      }),
    ).toEqual({ requested: "glm-5.3", responded: "glm-5.3-20260101" });
  });

  it("名字相同或任一缺失时不标记", () => {
    expect(
      logModelMismatch({ request_upstream_model: "glm-5.3", upstream_model: " glm-5.3 " }),
    ).toBeNull();
    expect(logModelMismatch({ upstream_model: "glm-5.3" })).toBeNull();
    expect(logModelMismatch({ request_upstream_model: "glm-5.3" })).toBeNull();
    expect(logModelMismatch({ request_upstream_model: "", upstream_model: "glm-5.3" })).toBeNull();
  });
});
