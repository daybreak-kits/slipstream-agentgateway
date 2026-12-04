import { describe, expect, it } from "vitest";

import { memberChipLabel, memberLabeler } from "./member-chip";
import type { UpstreamModel } from "@/types";

/** 只提供展示名需要的字段；其余字段由类型断言补齐（单元测试不跑真实载荷）。 */
const upstreamModel = (row: { id: string; upstream_name: string; name: string }): UpstreamModel =>
  row as unknown as UpstreamModel;

describe("成员标签（票82：上游名/模型名）", () => {
  it("统一拼成「上游名/模型名」并 trim", () => {
    expect(memberChipLabel("zai-01", "glm-5.3")).toBe("zai-01/glm-5.3");
    expect(memberChipLabel(" zai-01 ", " glm-5.3 ")).toBe("zai-01/glm-5.3");
  });

  it("上游名缺失时只显示模型名，不拼出空的上游前缀", () => {
    expect(memberChipLabel(undefined, "glm-5.3")).toBe("glm-5.3");
    expect(memberChipLabel("   ", "glm-5.3")).toBe("glm-5.3");
  });

  it("同名模型靠上游名区分（不按模型名猜上游）", () => {
    const labelOf = memberLabeler(
      [
        upstreamModel({ id: "um_zai", upstream_name: "zai-01", name: "glm-5.3" }),
        upstreamModel({ id: "um_nebula", upstream_name: "nebula-01", name: "glm-5.3" }),
      ],
      new Map(),
    );
    expect(labelOf("um_zai")).toBe("zai-01/glm-5.3");
    expect(labelOf("um_nebula")).toBe("nebula-01/glm-5.3");
    expect(labelOf("um_zai")).not.toBe(labelOf("um_nebula"));
  });

  it("上游模型列表没有这一行时，回退服务端 ModelTargetOut 已拼好的全名（票82 已选成员）", () => {
    // 编辑页用 upstream_name + upstream_model_name 组成展示名再进 fallbackNames，
    // 所以持久化成员（不在已选候选缓存里）也能显示「上游/模型」，不再只剩模型名。
    const fallbackNames = new Map([["um_1", memberChipLabel("zai-01", "glm-5.3")]]);
    const labelOf = memberLabeler([], fallbackNames);
    expect(labelOf("um_1")).toBe("zai-01/glm-5.3");
  });

  it("兜底也没有时显示成员 id，不显示空串", () => {
    expect(memberLabeler([], new Map())("um_missing")).toBe("um_missing");
  });
});
