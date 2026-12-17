#!/usr/bin/env node
/**
 * G-05 的 `outline: none` 扫描（票 195；规范 15.2、15.4；AGENTS.md 界面红线第 5 条）。
 *
 * 票 195 之前两个门禁脚本的头部都写着「G-05 部分 覆盖 outline:none」，全库却没有一条规则：
 * 页面写裸 `outline: none`，两套门禁都绿（假绿）。这里把判定抽成可测的纯函数，
 * 由 check-ui-foundation 对 web/src 全站跑一遍。
 *
 * 判定口径：
 *   - 拦住 Tailwind 的 `outline-none`（= outline-style: none）与原生 CSS 的 `outline: none` / `outline: 0`；
 *   - 放行 `outline-hidden`（Tailwind v4 的透明外描边：焦点环仍在，只是不可见底色），
 *     以及任何带 2px 描边的写法；
 *   - 注释不算（注释不是样式）；字符串里的类名算（className 就在字符串里）。
 *   - 有替代焦点样式的情况只能逐条登记进 OUTLINE_ALLOWLIST（file + 匹配形态 + 理由），
 *     登记失效（目标行没了）会被 staleAllowlistEntries 报出来，不会悄悄腐烂。
 */

/** 允许登记：`{ path: "src/components/ui/x.tsx", match: "outline-none", reason: "..." }`。 */
import { stripComments } from "./text-literals.mjs";

export const OUTLINE_ALLOWLIST = [];

/** 两种写法分别给名字，登记与报错都用这个名字。 */
export const OUTLINE_PATTERNS = [
  { match: "outline-none", pattern: /(?<![\w-])outline-none(?![\w-])/u },
  { match: "outline: none", pattern: /outline\s*:\s*(?:none|0)(?![\w-])/u },
];

// 注释剥离与「代码/字符串」的区分只有一份实现（text-literals.mjs，reference_integrity 也用它）。
// 字符串原样保留：`className="outline-none"` 里的类名要能命中。
export { stripComments };

/** 扫一批源码，返回命中的 `{ path, line, match }`（按文件顺序，行内按写法去重）。 */
export function findOutlineSuppressions(files, allowlist = OUTLINE_ALLOWLIST) {
  const hits = [];
  for (const file of files) {
    const cleaned = stripComments(file.text);
    cleaned.split("\n").forEach((line, offset) => {
      for (const { match, pattern } of OUTLINE_PATTERNS) {
        if (!pattern.test(line)) continue;
        if (allowlist.some((entry) => entry.path === file.path && entry.match === match)) continue;
        hits.push({ path: file.path, line: offset + 1, match });
      }
    });
  }
  return hits;
}

/** 登记失效的条目：白名单里的目标已经不在了（删规则时忘删登记会把这里弄红）。 */
export function staleAllowlistEntries(files, allowlist = OUTLINE_ALLOWLIST) {
  const raw = findOutlineSuppressions(files, []);
  return allowlist.filter(
    (entry) => !raw.some((hit) => hit.path === entry.path && hit.match === entry.match),
  );
}
