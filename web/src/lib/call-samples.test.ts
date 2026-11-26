import { describe, expect, it } from "vitest";

import { callSamples } from "./call-samples";

describe("调用示例（票 64 乙-2：签发弹窗里的 curl 与 Python）", () => {
  it("地址、密钥、公开模型名都填成这一把密钥与第一个可用模型", () => {
    const { curl, python } = callSamples({
      baseUrl: "http://127.0.0.1:3600/v1",
      key: "sk-ss-abc123",
      model: "glm-5.3",
    });

    expect(curl).toContain("http://127.0.0.1:3600/v1/chat/completions");
    expect(curl).toContain("Authorization: Bearer sk-ss-abc123");
    expect(curl).toContain('"model":"glm-5.3"');

    expect(python).toContain('base_url="http://127.0.0.1:3600/v1"');
    expect(python).toContain('api_key="sk-ss-abc123"');
    expect(python).toContain('model="glm-5.3"');
  });

  it("示例里没有占位符：照抄就能跑", () => {
    const { curl, python } = callSamples({
      baseUrl: "https://api.example.com/v1",
      key: "sk-ss-real",
      model: "qwen-max",
    });

    for (const text of [curl, python]) {
      expect(text).not.toContain("你的连接密钥");
      expect(text).not.toContain("your-public-model");
      expect(text).not.toContain("…");
    }
  });

  it("地址末尾多一个斜杠也不会拼出 //chat", () => {
    const { curl } = callSamples({
      baseUrl: "https://api.example.com/v1/",
      key: "sk-ss-real",
      model: "qwen-max",
    });

    expect(curl).toContain("https://api.example.com/v1/chat/completions");
    expect(curl).not.toContain("/v1//chat");
  });
});
