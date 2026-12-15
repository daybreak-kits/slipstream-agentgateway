import { ScrollText } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { MemberPanel } from "./member-panel";
import type { TimeseriesMember } from "./report-types";

/**
 * 成员行下钻（W16 票 152）：行本身仍是「隐藏/显示」开关，行尾才是一个纯图标链接，
 * 目标是能筛到该成员的页面；折叠出来的「其他」与无权限成员不给入口。
 */

const MEMBERS = [
  { id: "model:gpt-4", label: "gpt-4", total: 120, share: 0.6 },
  { id: "model:gpt-4o", label: "gpt-4o", total: 80, share: 0.4 },
] as unknown as TimeseriesMember[];

type PanelProps = Parameters<typeof MemberPanel>[0];

function render(props: PanelProps): string {
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(MemberPanel, props)));
}

const baseProps: PanelProps = {
  members: MEMBERS,
  metric: "tokens",
  currency: "CNY",
  hidden: [],
  onToggle: () => {},
  onShowAll: () => {},
};

describe("成员行下钻", () => {
  it("每行给一个带无障碍名的链接，指向该成员的日志筛选", () => {
    const html = render({
      ...baseProps,
      drilldown: {
        label: "在使用日志中查看",
        icon: ScrollText,
        hrefFor: (member) => `/logs?window=7d&model=${member.label}`,
      },
    });
    expect((html.match(/href="\/logs\?window=7d&amp;model=/g) ?? []).length).toBe(2);
    expect(html.includes('aria-label="在使用日志中查看gpt-4"')).toBe(true);
    // 行仍是开关按钮：链接不嵌在按钮里（否则键盘与读屏会打架）。
    expect(html.includes("aria-pressed")).toBe(true);
  });

  it("没给下钻入口时只有开关，不出现链接", () => {
    const html = render(baseProps);
    expect(html.includes("href=")).toBe(false);
    expect(html.includes("aria-pressed")).toBe(true);
  });

  it("hrefFor 返回 null 的成员（如折叠的「其他」）不给链接", () => {
    const html = render({
      ...baseProps,
      drilldown: {
        label: "在使用日志中查看",
        icon: ScrollText,
        hrefFor: (member) => (member.id === "model:gpt-4o" ? null : `/logs?model=${member.label}`),
      },
    });
    expect(html.includes("/logs?model=gpt-4")).toBe(true);
    expect(html.includes("model=gpt-4o")).toBe(false);
  });
});
