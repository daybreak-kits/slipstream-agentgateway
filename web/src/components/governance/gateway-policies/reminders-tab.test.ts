import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { PoliciesResponse, PromptInjectionItemConfig } from "@/lib/policies";

import { RemindersTab } from "./reminders-tab";

const ITEMS: PromptInjectionItemConfig[] = [
  { id: "0a1f", name: "核对意图", role: "system", text: "先复述目标，再给步骤。", enabled: true },
  { id: "beef", name: "检查输出", role: "developer", text: "不要编造未验证的结论。", enabled: false },
];

function policyData(items: PromptInjectionItemConfig[] = ITEMS): PoliciesResponse {
  return {
    config: { prompt_injection: { items } },
    effective: { prompt_injection: { items } },
    notes: { prompt_injection: "" },
    defaults: {},
    counts: { upstreams: 0, public_models: 0, api_keys_active: 0, users: 1 },
  } as unknown as PoliciesResponse;
}

function renderTab(options: { canWrite?: boolean; items?: PromptInjectionItemConfig[] } = {}): string {
  const { canWrite = true, items = ITEMS } = options;
  return renderToStaticMarkup(
    createElement(RemindersTab, {
      data: policyData(items),
      draft: null,
      onDraftChange: () => {},
      canWrite,
      dirtyCount: 0,
    }),
  );
}

/** 按 data-slot 标记取所在 div 的完整 SSR 切片（平衡嵌套 div），用于断言同一容器内的结构关系。 */
function divByMarker(html: string, marker: string): string {
  const markerAt = html.indexOf(marker);
  if (markerAt < 0) return "";
  const start = html.lastIndexOf("<div", markerAt);
  if (start < 0) return "";
  const tagRe = /<\/?div\b[^>]*>/g;
  tagRe.lastIndex = start;
  let depth = 0;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    if (match[0].startsWith("</")) depth -= 1;
    else if (!match[0].endsWith("/>")) depth += 1;
    if (depth === 0) return html.slice(start, match.index + match[0].length);
  }
  return "";
}

describe("提示词注入页签布局（规范 7.7：列设置与批量栏同一行，不另起一行）", () => {
  it("列设置入口在 reminders-bulk-bar 内，且位于批量动作与提示文案右侧", () => {
    const html = renderTab();
    const bulkBar = divByMarker(html, 'data-slot="reminders-bulk-bar"');
    expect(bulkBar).not.toBe("");
    expect(bulkBar).toContain('aria-label="列设置"');
    const enabledTrigger = /<button[^>]*aria-label="列设置"[^>]*>/.exec(bulkBar)?.[0] ?? "";
    expect(enabledTrigger).not.toBe("");
    expect(enabledTrigger).not.toContain('disabled=""');
    expect(bulkBar).toContain('data-slot="reminder-bulk-enable"');
    expect(bulkBar).toContain('data-slot="reminder-bulk-disable"');
    expect(bulkBar).toContain('data-slot="reminder-bulk-delete"');
    expect(bulkBar).toContain('title="先勾选下方至少一条提示词注入，再使用批量操作"');
    const settingsAt = bulkBar.indexOf('aria-label="列设置"');
    for (const marker of [
      'data-slot="reminder-bulk-enable"',
      'data-slot="reminder-bulk-disable"',
      'data-slot="reminder-bulk-delete"',
      "先勾选下方条目，再使用批量操作",
    ]) {
      const at = bulkBar.indexOf(marker);
      expect(at).toBeGreaterThan(-1);
      expect(settingsAt).toBeGreaterThan(at);
    }
    // 旧的独立列设置行由 DataTable 自建工具条渲染；并入后整页只剩顶部新增处这一条工具条行。
    expect((html.match(/aria-label="列设置"/g) ?? [])).toHaveLength(1);
    const toolbarRows = html.match(/data-slot="toolbar-filters"/g) ?? [];
    expect(toolbarRows).toHaveLength(1);
    expect(html.indexOf('data-slot="toolbar-filters"')).toBeLessThan(
      html.indexOf('data-slot="reminders-bulk-bar"'),
    );
  });

  it("只读且无选择时批量栏常显、禁用原因保留，列设置入口仍可用", () => {
    const html = renderTab({ canWrite: false });
    expect(html).toContain('data-slot="reminders-readonly"');
    const bulkBar = divByMarker(html, 'data-slot="reminders-bulk-bar"');
    expect(bulkBar).not.toBe("");
    expect(bulkBar).toContain('title="只读账号缺少 policies:write 权限，不能修改提示词注入"');
    const trigger = /<button[^>]*aria-label="列设置"[^>]*>/.exec(bulkBar)?.[0] ?? "";
    expect(trigger).not.toBe("");
    expect(trigger).not.toContain('disabled=""');
  });

  it("空列表状态批量栏与列设置入口仍常显", () => {
    const html = renderTab({ items: [] });
    expect(html).toContain("尚未配置提示词注入");
    const bulkBar = divByMarker(html, 'data-slot="reminders-bulk-bar"');
    expect(bulkBar).not.toBe("");
    expect(bulkBar).toContain("批量启用");
    expect(bulkBar).toContain('aria-label="列设置"');
  });
});
