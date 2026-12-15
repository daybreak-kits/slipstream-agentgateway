import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MoneyCard, UpstreamResponseSection } from "./log-detail-drawer";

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

const BODY =
  '{"error": {"message": "invalid model: 上游拒绝了这次请求，请检查公开模型的映射是否指向一个存在的上游模型"}}';

function renderUpstream(httpStatus: number | null, body: string | null): string {
  return renderToStaticMarkup(
    createElement(UpstreamResponseSection, { httpStatus, body }),
  );
}

/** 票 175：详情抽屉给上游响应全文；取不到时是句真话，不是空白。 */
describe("详情抽屉的上游响应内容（票 175）", () => {
  it("失败请求展示上游响应全文", () => {
    const html = renderUpstream(400, BODY);
    expect(html).toContain("上游响应");
    expect(html).toContain("请检查公开模型的映射是否指向一个存在的上游模型");
  });

  it("没采到内容时写「上游未返回响应内容」", () => {
    expect(renderUpstream(502, "")).toContain("上游未返回响应内容");
    expect(renderUpstream(400, null)).toContain("上游未返回响应内容");
  });

  it("成功请求不展示这一块", () => {
    expect(renderUpstream(200, "")).toBe("");
    expect(renderUpstream(200, BODY)).toBe("");
  });
});
