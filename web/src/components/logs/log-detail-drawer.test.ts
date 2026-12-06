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
