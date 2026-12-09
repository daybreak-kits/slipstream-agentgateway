import { describe, expect, it } from "vitest";
import { channelModelLabel } from "@/components/logs/format";

describe("channelModelLabel", () => {
  it("渠道名加在模型名前面", () => {
    expect(channelModelLabel("qianxin", "deepseek-flash-internal")).toBe(
      "qianxin/deepseek-flash-internal",
    );
    // 上游应答自带厂商标识时也保留，读作「渠道/厂商/模型」
    expect(channelModelLabel("nvidia", "z-ai/glm-5.3-flash")).toBe("nvidia/z-ai/glm-5.3-flash");
  });

  it("渠道为空或模型已带同名前缀时不重复", () => {
    expect(channelModelLabel("", "deepseek-flash-internal")).toBe("deepseek-flash-internal");
    expect(channelModelLabel(null, "9router/cbcn/hy4-flash")).toBe("9router/cbcn/hy4-flash");
    expect(channelModelLabel("9router", "9Router/cbcn/hy4-flash")).toBe("9Router/cbcn/hy4-flash");
  });

  it("模型缺失回 -", () => {
    expect(channelModelLabel("qianxin", "")).toBe("-");
    expect(channelModelLabel("qianxin", null)).toBe("-");
  });
});
