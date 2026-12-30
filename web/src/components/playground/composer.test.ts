import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  Composer,
  composerTextareaHeight,
  composerTextareaMetrics,
  isComposerSendShortcut,
  type ComposerProps,
} from "./composer";

/**
 * 模型试验输入框（票 100，规范 20.10 / 15.2）。
 *
 * node 环境没有 jsdom（vitest 配置的 environment: "node"），量的部分用纯函数缝验证：
 * 浏览器把 textarea 的计算样式（行高、内边距、边框）与内容高度（scrollHeight）交给
 * composerTextareaMetrics / composerTextareaHeight，高度与滚动边界只在这两处决定。
 * 真实浏览器里的实际高度由截图与量测脚本复核（证据见回执）。
 *
 * 期望值来自 token 而不是重算公式：正文 text-sm 是 14/22（行高 22px，DESIGN.md 第 2 节），
 * 输入框 py-2（上下各 8px）、1px 边框（上下共 2px）。3 行 = 22×3 + 16 + 2 = 84px，
 * 8 行 = 22×8 + 16 + 2 = 194px。
 */

/** text-sm + py-2 + 1px 边框的输入框度量（与真实计算样式同值）。 */
const METRICS = { lineHeight: 22, paddingBlock: 16, borderBlock: 2 };

function renderComposer(overrides: Partial<ComposerProps> = {}): string {
  const props: ComposerProps = {
    value: "",
    onChange: () => undefined,
    onSend: () => undefined,
    onStop: () => undefined,
    onFiles: () => undefined,
    onRemoveAttachment: () => undefined,
    attachments: [],
    streaming: false,
    disabled: false,
    modelReady: true,
    model: "glm-4.5",
    thinkingLabel: "默认",
    onOpenModels: () => undefined,
    ...overrides,
  };
  return renderToStaticMarkup(createElement(Composer, props));
}

describe("模型试验输入框：随内容增高（规范 20.10）", () => {
  it("1 行内容时保持最少 3 行的高度 84px", () => {
    // 1 行 scrollHeight = 22（行高）+ 16（内边距）= 38；低于 3 行下限，取 84。
    expect(composerTextareaHeight(38, METRICS)).toBe(84);
  });

  it("5 行内容时按内容增高到 5 行的高度 128px", () => {
    // 5 行 scrollHeight = 22×5 + 16 = 126；加边框后 128。
    expect(composerTextareaHeight(126, METRICS)).toBe(128);
  });

  it("12 行内容时停在最多 8 行的 194px，再长在框内滚动", () => {
    // 12 行 scrollHeight = 22×12 + 16 = 280；超过 8 行上限，取 194。
    expect(composerTextareaHeight(280, METRICS)).toBe(194);
  });

  it("3 至 8 行之间逐行增高，6 行比 4 行高一行", () => {
    const four = composerTextareaHeight(22 * 4 + 16, METRICS);
    const six = composerTextareaHeight(22 * 6 + 16, METRICS);
    expect(six - four).toBe(22 * 2);
  });

  it("8 行以上不再继续增高（9 行与 12 行同高）", () => {
    const nine = composerTextareaHeight(22 * 9 + 16, METRICS);
    const twelve = composerTextareaHeight(22 * 12 + 16, METRICS);
    expect(nine).toBe(twelve);
  });

  it("从计算样式取行高、内边距与边框，不写 px 裸值", () => {
    const metrics = composerTextareaMetrics({
      lineHeight: "22px",
      paddingTop: "8px",
      paddingBottom: "8px",
      borderTopWidth: "1px",
      borderBottomWidth: "1px",
    });
    expect(metrics).toEqual({ lineHeight: 22, paddingBlock: 16, borderBlock: 2 });
  });

  it("行高不是像素值（如 normal）时不量，交给浏览器默认高度", () => {
    expect(
      composerTextareaMetrics({
        lineHeight: "normal",
        paddingTop: "8px",
        paddingBottom: "8px",
        borderTopWidth: "1px",
        borderBottomWidth: "1px",
      }),
    ).toBeNull();
  });
});

describe("模型试验输入框：发送键（规范 15.2、20.10）", () => {
  const key = (overrides: Partial<Parameters<typeof isComposerSendShortcut>[0]>) => ({
    key: "Enter",
    shiftKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 13,
    ...overrides,
  });

  it("Enter 发送", () => {
    expect(isComposerSendShortcut(key({}))).toBe(true);
  });

  it("Shift+Enter 换行、不发送", () => {
    expect(isComposerSendShortcut(key({ shiftKey: true }))).toBe(false);
  });

  it("Alt+Enter 不发送（换行），不抢快捷键", () => {
    expect(isComposerSendShortcut(key({ altKey: true }))).toBe(false);
  });

  it("输入法组合中回车不发送", () => {
    expect(isComposerSendShortcut(key({ isComposing: true }))).toBe(false);
    // Safari 组合态下的 Enter 会给 keyCode 229。
    expect(isComposerSendShortcut(key({ keyCode: 229 }))).toBe(false);
  });

  it("其它按键不发送", () => {
    expect(isComposerSendShortcut(key({ key: "a", keyCode: 65 }))).toBe(false);
    expect(isComposerSendShortcut(key({ key: "Escape", keyCode: 27 }))).toBe(false);
  });
});

describe("模型试验输入框：标记与无障碍（规范 20.10、15.4）", () => {
  it("无 JS 时也是 3 行（rows=3），带可达名称", () => {
    const html = renderComposer();
    expect(html).toContain('rows="3"');
    expect(html).toContain('aria-label="消息输入框"');
  });

  it("不提供手动拖拽高度（高度由内容决定），超过 8 行时框内滚动", () => {
    const html = renderComposer();
    expect(html).toContain("resize-none");
    expect(html).toContain("overflow-y-auto");
  });

  it("占位文案写明 Enter 发送、Shift+Enter 换行", () => {
    const html = renderComposer();
    expect(html).toContain("Enter 发送，Shift + Enter 换行");
  });

  it("附件名截断时用 title 提供完整文件名（规范 6.4 第 3 条）", () => {
    const html = renderComposer({
      attachments: [{ name: "a-very-long-attachment-name.txt", size: 2048, text: "hello" }],
    });
    expect(html).toContain('title="a-very-long-attachment-name.txt"');
    expect(html).toContain("max-w-40 truncate");
  });

  it("不再输出参数摘要、发送提示与字数统计，保留附件按钮", () => {
    const html = renderComposer({ value: "abc" });
    const withoutPlaceholder = html.replace(/placeholder="[^"]*"/g, "");
    expect(html).not.toContain("全部默认");
    expect(withoutPlaceholder).not.toContain("Enter 发送");
    expect(html).not.toContain("生成中");
    expect(html).not.toContain("0 字");
    expect(html).not.toContain("3 字");
    expect((html.match(/aria-label="添加文本附件"/g) ?? []).length).toBe(2);
  });

  it("流式期间只切换为停止按钮，不再显示「生成中」文案", () => {
    const html = renderComposer({ streaming: true, value: "abc" });
    const withoutPlaceholder = html.replace(/placeholder="[^"]*"/g, "");
    expect(html).toContain("停止生成");
    expect(html).not.toContain("生成中");
    expect(withoutPlaceholder).not.toContain("Enter 发送");
    expect(html).not.toContain("0 字");
  });

  it("模型选择按钮占满可用宽度、去掉 max-w-64，保留截断与标题", () => {
    const html = renderComposer({ model: "a-very-long-model-name" });
    expect(html).not.toContain("max-w-64");
    expect(html).toContain('title="选择公开模型与思考等级"');
    expect(html).toContain("flex-1");
    expect(html).toContain("min-w-0");
    expect(html).toContain("truncate");
    expect(html).toContain("hidden text-2xs text-faint sm:inline");
  });

  it("RED-02：附件选择改用项目 Input，业务源码不再直写原生 input", () => {
    const composer = readFileSync(
      fileURLToPath(new URL("./composer.tsx", import.meta.url)),
      "utf8",
    );
    const sessions = readFileSync(
      fileURLToPath(new URL("./session-list.tsx", import.meta.url)),
      "utf8",
    );
    for (const source of [composer, sessions]) {
      expect(source).not.toMatch(/<input\b/);
      expect(source).toContain("<Input");
      expect(source).toContain('type="file"');
    }
    expect(renderComposer()).toContain('type="file"');
  });

  it("发送与停止共用固定宽度动作槽，切换时两颗按钮占位都不变", () => {
    const idle = renderComposer();
    const streaming = renderComposer({ streaming: true, disabled: true });
    for (const html of [idle, streaming]) {
      expect(html).toContain("grid shrink-0 grid-cols-1");
      expect((html.match(/col-start-1 row-start-1 w-full/g) ?? []).length).toBe(2);
      expect(html).toContain("发送");
      expect(html).toContain("停止生成");
    }
    const idleHidden = idle.match(/<button[^>]*aria-hidden="true"[^>]*>/g) ?? [];
    const streamingHidden = streaming.match(/<button[^>]*aria-hidden="true"[^>]*>/g) ?? [];
    expect(idleHidden).toHaveLength(1);
    expect(idleHidden[0]).toContain('disabled=""');
    expect(idleHidden[0]).toContain("invisible pointer-events-none");
    expect(streamingHidden).toHaveLength(1);
    expect(streamingHidden[0]).toContain('disabled=""');
    expect(streamingHidden[0]).toContain("invisible pointer-events-none");
    expect(renderComposer({ modelReady: false, model: "" })).toContain(
      "请先在“选择模型”中选择公开模型",
    );
  });
});
