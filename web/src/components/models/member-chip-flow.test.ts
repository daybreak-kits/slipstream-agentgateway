import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CandidatePublicStateMark } from "./member-chip-flow";

/**
 * W11 票83：成员候选面板的「是否对外」标识。
 *
 * public_state 由后端按「有没有启用的直连别名」派生，前端只做文案与配色，不按名字拼；
 * 字段缺省（undefined）一律按未知处理，绝不能当成公开。标识本身渲染成
 * data-slot="member-candidate-public-state" 的小圆点：绿点 = 外部可直调，灰点 = 不可。
 */
const MARK = {
  slot: 'data-slot="member-candidate-public-state"',
  green: "bg-success",
  gray: "bg-faint",
};

function renderMark(state: "public" | "internal" | "custom" | undefined): string {
  return renderToStaticMarkup(createElement(CandidatePublicStateMark, { state }));
}

describe("CandidatePublicStateMark", () => {
  it("公开：绿点，说明写「外部可直接调用它的直连别名」", () => {
    const html = renderMark("public");
    expect(html).toContain(MARK.slot);
    expect(html).toContain('data-public-state="public"');
    expect(html).toContain(MARK.green);
    expect(html).not.toContain(MARK.gray);
    expect(html).toContain('aria-label="公开：外部可直接调用它的直连别名"');
  });

  it("仅内部：灰点，说明外部调不到但自家路由组合照常可用", () => {
    const html = renderMark("internal");
    expect(html).toContain('data-public-state="internal"');
    expect(html).toContain(MARK.gray);
    expect(html).not.toContain(MARK.green);
    expect(html).toContain("外部调不到它的直连别名");
    expect(html).toContain("路由组合照常可用");
  });

  it("自定义：灰点，说明直连别名被删或改成了多成员组合", () => {
    const html = renderMark("custom");
    expect(html).toContain('data-public-state="custom"');
    expect(html).toContain(MARK.gray);
    expect(html).not.toContain(MARK.green);
    expect(html).toContain("改成了多成员组合");
  });

  it("字段缺省按未知处理：灰点，不当成公开", () => {
    const html = renderMark(undefined);
    expect(html).toContain('data-public-state="unknown"');
    expect(html).toContain(MARK.gray);
    expect(html).not.toContain(MARK.green);
    expect(html).toContain("不能判断外部能否直接调用它");
  });
});
