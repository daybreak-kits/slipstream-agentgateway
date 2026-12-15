import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LoginNotice } from "./login-notice";

/**
 * 登录页的默认口令提示（票 150）：免登录页面上只陈述事实，不写口令值。
 */
function render(defaultPassword: boolean | null): string {
  return renderToStaticMarkup(createElement(LoginNotice, { defaultPassword }));
}

describe("登录页的默认口令提示（票 150）", () => {
  it("还在用默认口令时是警示块，说清事实与下一步", () => {
    const html = render(true);
    expect(html).toContain('role="alert"');
    expect(html).toContain("仍在使用默认口令");
    expect(html).toContain("改掉");
  });

  it("不写口令值：提示里没有那个默认值的明文", () => {
    // 出厂默认值就是 "admin"；它只应该以哈希形式待在库里。
    expect(render(true)).not.toMatch(/admin/i);
  });

  it("口令改过或判定未回时什么都不画", () => {
    expect(render(false)).toBe("");
    expect(render(null)).toBe("");
  });
});
