import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import * as remindersTab from "./reminders-tab";

function tagWith(html: string, attribute: string): string {
  return html.match(new RegExp("<[^>]*" + attribute + "[^>]*>"))?.[0] ?? "";
}

/** A11Y-04：目标角色的错误需要同时反映在 radiogroup 的 invalid/describedby 与带 id 的错误节点上。 */
describe("提示词注入：目标角色错误的字段关联", () => {
  it("角色校验失败时，radiogroup 保留提示并追加错误 id、标记 aria-invalid", () => {
    const html = renderToStaticMarkup(
      createElement(remindersTab.ReminderRoleField, {
        role: "system",
        onRoleChange: () => undefined,
        error: "当前角色没有提示词注入目标，请改选或取消。",
      }),
    );
    const group = tagWith(html, 'role="radiogroup"');
    expect(group).toContain('aria-invalid="true"');
    expect(group).toContain('aria-describedby="reminder-role-hint reminder-role-error"');
    expect(tagWith(html, 'id="reminder-role-error"')).toContain('role="alert"');
    expect(html).toContain("当前角色没有提示词注入目标，请改选或取消。");
  });

  it("无错误时只关联角色提示，不留下 aria-invalid 或错误 id", () => {
    const html = renderToStaticMarkup(
      createElement(remindersTab.ReminderRoleField, {
        role: "system",
        onRoleChange: () => undefined,
      }),
    );
    const group = tagWith(html, 'role="radiogroup"');
    expect(group).not.toContain("aria-invalid");
    expect(group).toContain('aria-describedby="reminder-role-hint"');
    expect(html).not.toContain('id="reminder-role-error"');
  });
});
