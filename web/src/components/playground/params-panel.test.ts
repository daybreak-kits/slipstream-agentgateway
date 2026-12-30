import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { EMPTY_PLAYGROUND_PARAMS } from "@/lib/playground-params";
import type { MyModelOut } from "@/types";
import { ParamsPanel, type ParamsPanelProps } from "./params-panel";

const MODEL: MyModelOut = {
  name: "glm-test",
  model_type: "chat",
  parameters: {
    max_input_tokens: 128000,
    max_output_tokens: 4096,
    reasoning_level: "supported",
    reasoning_levels: ["default", "low", "high"],
    default_reasoning_level: "default",
    input_types: ["text"],
    output_types: ["text"],
    tool_call: true,
    reasoning: true,
    attachment: false,
    structured_output: false,
  },
  sources: ["models.dev"],
};

function renderPanel(overrides: Partial<ParamsPanelProps> = {}): string {
  return renderToStaticMarkup(
    createElement(ParamsPanel, {
      value: { ...EMPTY_PLAYGROUND_PARAMS, model: "glm-test" },
      onChange: () => undefined,
      disabled: false,
      onOpenModels: () => undefined,
      modelInfo: null,
      modelInfoStatus: "loading",
      ...overrides,
    }),
  );
}

describe("Playground 参数登记状态与字段错误（v4.3 P-04 / S-01 / P-06）", () => {
  it("加载中不宣称未登记或校验通过，也不按安全默认把 50000 判为非法", () => {
    const html = renderPanel({
      modelInfoStatus: "loading",
      value: { ...EMPTY_PLAYGROUND_PARAMS, model: "glm-test", maxTokens: "50000" },
    });
    expect(html).toContain('data-model-meta-status="loading"');
    expect(html).toContain("正在读取模型登记与输出上限");
    expect(html).toContain('data-param-validation="provisional"');
    expect(html).toContain("尚未确认输出上限");
    expect(html).not.toContain("当前模型未登记最大输出词元");
    expect(html).not.toContain("参数校验通过");
    expect(html).not.toContain('aria-invalid="true"');
  });

  it("读取失败保留失败原因与重试按钮，不把错误当成未登记或校验通过", () => {
    const html = renderPanel({
      modelInfoStatus: "error",
      modelInfoError: "连接超时",
      onRetryModelInfo: () => undefined,
      value: { ...EMPTY_PLAYGROUND_PARAMS, model: "glm-test", maxTokens: "50000" },
    });
    expect(html).toContain('data-model-meta-status="error"');
    expect(html).toContain("模型参数登记读取失败：连接超时");
    expect(html).toContain("重试读取模型登记");
    expect(html).toContain('data-param-validation="provisional"');
    expect(html).not.toContain("当前模型未登记最大输出词元");
    expect(html).not.toContain("参数校验通过");
    expect(html).not.toContain('aria-invalid="true"');
  });

  it("读取成功但服务器未返回当前模型登记时单独说明 missing", () => {
    const html = renderPanel({ modelInfoStatus: "missing" });
    expect(html).toContain('data-model-meta-status="missing"');
    expect(html).toContain("服务器未返回当前模型的参数登记");
    expect(html).not.toContain("参数校验通过");
    expect(html).not.toContain("当前模型未登记最大输出词元");
  });

  it("只有登记就绪才显示通过并按登记上限校验；超过上限关联到具体字段", () => {
    const ok = renderPanel({
      modelInfo: MODEL,
      modelInfoStatus: "ready",
      value: { ...EMPTY_PLAYGROUND_PARAMS, model: "glm-test", maxTokens: "4096" },
    });
    expect(ok).toContain('data-param-validation="passed"');
    expect(ok).toContain("参数校验通过");
    expect(ok).not.toContain('data-param-validation="provisional"');

    const over = renderPanel({
      modelInfo: MODEL,
      modelInfoStatus: "ready",
      value: { ...EMPTY_PLAYGROUND_PARAMS, model: "glm-test", maxTokens: "50000" },
    });
    expect(over).toContain('data-param-validation="invalid"');
    expect(over).toContain('aria-invalid="true"');
    const field = over.match(/<input[^>]*id="playground-max-tokens"[^>]*>/)?.[0] ?? "";
    expect(field).toContain('aria-describedby="playground-max-tokens-error"');
    expect(over).toContain('id="playground-max-tokens-error"');
    expect(over).not.toContain("参数校验通过");
  });

  it("提交前逐字段标出全部错误并聚焦首个（顺序与参数表一致）", () => {
    const html = renderPanel({
      modelInfo: MODEL,
      modelInfoStatus: "ready",
      value: {
        ...EMPTY_PLAYGROUND_PARAMS,
        model: "glm-test",
        temperature: "3",
        topP: "2",
        maxTokens: "50000",
      },
    });
    expect(html).toContain("共 3 项参数不合法");
    for (const id of ["playground-temperature", "playground-topp", "playground-max-tokens"]) {
      const field = html.match(new RegExp('<input[^>]*id="' + id + '"[^>]*>'))?.[0] ?? "";
      expect(field).toContain('aria-invalid="true"');
      expect(field).toContain('aria-describedby="' + id + '-error"');
      expect(html).toContain('id="' + id + '-error"');
    }
  });

  it("参数说明是带名称的按钮，不再把 Label 当悬停触发器", () => {
    const html = renderPanel({ modelInfo: MODEL, modelInfoStatus: "ready" });
    expect(html).toContain('aria-label="temperature 参数说明"');
    expect(html).toContain('aria-label="max_completion_tokens 参数说明"');
    expect(html).toMatch(/<button[^>]*aria-label="temperature 参数说明"[^>]*>/);
    expect(html).not.toMatch(/<label[^>]*tabindex="0"/);
  });

  it("上限未知时坏格式不泄露 MAX_SAFE_INTEGER；5000/40000 仍是预检而非通过或越界", () => {
    for (const maxTokens of ["5000", "40000"]) {
      const html = renderPanel({
        modelInfoStatus: "error",
        modelInfoError: "网络失败",
        value: { ...EMPTY_PLAYGROUND_PARAMS, model: "glm-test", maxTokens },
      });
      expect(html).toContain('data-param-validation="provisional"');
      expect(html).not.toContain('data-param-validation="passed"');
      expect(html).not.toContain('aria-invalid="true"');
      expect(html).not.toContain("9007199254740991");
      expect(html).not.toContain("32768");
    }
    const bad = renderPanel({
      modelInfoStatus: "loading",
      value: { ...EMPTY_PLAYGROUND_PARAMS, model: "glm-test", maxTokens: "abc" },
    });
    expect(bad).toContain('aria-invalid="true"');
    expect(bad).toContain("尚未确认");
    expect(bad).not.toContain("9007199254740991");
    expect(bad).not.toContain("32768");
  });

  it("登记就绪但模型未声明输出上限时仍不冒充已确认：不给出 32768 区间、不显示通过", () => {
    const noLimit = { ...MODEL, parameters: { ...MODEL.parameters, max_output_tokens: 0 } };
    const large = renderPanel({
      modelInfo: noLimit,
      modelInfoStatus: "ready",
      value: { ...EMPTY_PLAYGROUND_PARAMS, model: "glm-test", maxTokens: "50000" },
    });
    expect(large).toContain('data-param-validation="provisional"');
    expect(large).toContain("未声明最大输出");
    expect(large).not.toContain("参数校验通过");
    expect(large).not.toContain('aria-invalid="true"');
    expect(large).not.toContain("32768");
    const bad = renderPanel({
      modelInfo: noLimit,
      modelInfoStatus: "ready",
      value: { ...EMPTY_PLAYGROUND_PARAMS, model: "glm-test", maxTokens: "abc" },
    });
    expect(bad).toContain('aria-invalid="true"');
    expect(bad).not.toContain("9007199254740991");
    expect(bad).not.toContain("32768");
  });
});
