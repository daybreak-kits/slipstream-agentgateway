/**
 * 票 195（G-05）：`outline: none` 没有替代样式就必须红。
 *
 * 此前两个脚本的头部都声称「G-05 部分 覆盖 outline:none」，全库却没有一条规则：
 * 页面写裸 outline:none，两套门禁都绿（假绿）。这里给扫描器写用例，先把判定钉死，
 * 再由 check-ui-foundation 全站跑一遍。
 */
import { describe, expect, it } from "vitest";

import { findOutlineSuppressions, OUTLINE_ALLOWLIST } from "./outline-suppression.mjs";

const scan = (text, path = "src/pages/x.tsx") => findOutlineSuppressions([{ path, text }]);

describe("outline-suppression", () => {
  it("拦住 Tailwind 的 outline-none 类", () => {
    expect(scan('<div className="outline-none" />')).toEqual([
      { path: "src/pages/x.tsx", line: 1, match: "outline-none" },
    ]);
  });

  it("拦住 CSS 里的 outline: none 与 outline: 0", () => {
    const hits = scan("a {\n  outline: none;\n}\nb { outline: 0; }", "src/index.css");
    expect(hits.map((hit) => hit.line)).toEqual([2, 4]);
  });

  it("放行 Tailwind 的 outline-hidden（透明外描边，焦点环仍在）", () => {
    expect(scan('<div className="outline-hidden" />')).toEqual([]);
    expect(scan("a { outline: 2px solid var(--focus-ring); }", "src/index.css")).toEqual([]);
  });

  it("注释里的写法不算（注释不是样式）", () => {
    expect(scan("// 不要写 outline: none\nconst a = 1;", "src/lib/x.ts")).toEqual([]);
    expect(scan("/* 旧写法 outline-none */\nconst a = 1;", "src/lib/x.ts")).toEqual([]);
    expect(scan("/*\n * 说明：禁用 outline: none 是无替代样式\n */\nconst a = 1;", "src/lib/x.ts")).toEqual([]);
  });

  it("白名单只放行登记过的文件:写法组合，登记失效会被报出来", () => {
    expect(OUTLINE_ALLOWLIST).toEqual([]);
  });
});
