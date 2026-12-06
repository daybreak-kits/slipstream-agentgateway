import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MoneyCard } from "./log-detail-drawer";

function renderMoneyCard(micro: number | null | undefined): string {
  return renderToStaticMarkup(
    createElement(MoneyCard, {
      label: "花费（向用户）",
      hint: "按向用户计费口径",
      micro,
      currency: "USD",
      estimate: false,
    }),
  );
}

/** 与日志表格用同一个金额出口：同一事件在表格和抽屉里的金额字符串必须完全一致。 */
describe("详情抽屉单笔金额（W11 票 79）", () => {
  it("13450 micro 显示 $0.01345，不被舍成 $0.01", () => {
    expect(renderMoneyCard(13_450)).toContain("$0.01345");
  });

  it("整分金额显示 $0.01，不拖末尾零", () => {
    const html = renderMoneyCard(10_000);
    expect(html).toContain("$0.01");
    expect(html).not.toContain("$0.010000");
  });

  it("待补价仍显示徽章而不是 0", () => {
    const html = renderMoneyCard(null);
    expect(html).toContain("待补价");
    expect(html).not.toContain("$0");
  });
});

/**
 * W13 票 102 / ADR-053：抽屉的状态位也要显示结果分类。
 *
 * 抽屉本体走 Radix Sheet 的 Portal，node 环境的 renderToStaticMarkup 里 Portal 初始
 * 渲染为 null（document 不存在），所以这里不能靠渲染断言，改为守住抽屉源码的两个事实：
 * 状态位复用 LogStatusBadge（分类展示只有这一份实现），旧文案不再回潮。
 * 渲染结果由 log-status-badge.test.ts 与 check-ui-foundation.mjs 的 SSR 检查覆盖。
 */
describe("详情抽屉的状态位复用结果分类徽章（W13 票 102）", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, "log-detail-drawer.tsx"), "utf8");

  it("状态码与结果分类都交给 LogStatusBadge 渲染", () => {
    expect(source).toContain("LogStatusBadge");
    expect(source).toContain("resultKind={view.result_kind}");
    expect(source).toContain("resultKindText(view.result_kind)");
  });

  it("抽屉里不再出现旧文案「无状态」与旧叫法「上游失败」", () => {
    expect(source).not.toContain("无状态");
    expect(source).not.toContain("上游失败");
  });
});
