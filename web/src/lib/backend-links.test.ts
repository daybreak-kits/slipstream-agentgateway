import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  LOG_FILTER_DEFAULTS,
  LOG_FILTER_STATUS_VALUES,
  LOG_FILTER_WINDOW_VALUES,
} from "../components/logs/query";
import { ROUTES } from "../routes";

/**
 * 后端下发的站内跳转目标必须命中真实路由（W11 后遗留：通知中心的
 * /pricing 与 /config-revisions 在 W10 票62 并页后成了 404）。
 *
 * 这里直接读 api/src/l05_service/notifications.py 的 *_LINK 常量，逐条对
 * web/src/routes.ts 的 ROUTES / 页签 key 解析；不复制一份路径清单，所以
 * 后端改常量或前端删页签任一侧漂移都会红。
 */
function backendLinks(): Array<{ name: string; target: string }> {
  const file = new URL("../../../api/src/l05_service/notifications.py", import.meta.url);
  const source = readFileSync(file, "utf8");
  const links: Array<{ name: string; target: string }> = [];
  for (const match of source.matchAll(/^([A-Z_]+_LINK) = "([^"]+)"$/gm)) {
    links.push({ name: match[1] ?? "", target: match[2] ?? "" });
  }
  return links;
}

/**
 * 日志页筛选参数的唯一来源（票 157）：键就是 URL 参数名（lib/list-url-state），
 * 枚举筛选的合法取值也用页面自己的常量，这里不复制一份。
 */
const LOG_FILTER_KEYS = Object.keys(LOG_FILTER_DEFAULTS) as string[];
const LOG_FILTER_ALLOWED: Record<string, readonly string[]> = {
  window: LOG_FILTER_WINDOW_VALUES,
  status: LOG_FILTER_STATUS_VALUES,
};

describe("后端下发的站内链接都能落到真实页面", () => {
  const links = backendLinks();

  it("至少解析到通知中心的 8 个链接常量", () => {
    expect(links.map((link) => link.name)).toEqual([
      "BALANCE_LINK",
      "CONFIG_LINK",
      "LOG_LINK",
      "LOG_ERROR_LINK",
      "PRICING_LINK",
      "RUNTIME_LINK",
      "FX_LINK",
      "SELF_BALANCE_LINK",
    ]);
  });

  it("日志类通知落到日志页时带页面能识别的筛选（票 157）", () => {
    const logLinks = links.filter((link) => link.target.split("?")[0] === "/logs");
    expect(logLinks.length, "没有日志类通知链接").toBeGreaterThan(0);
    for (const { name, target } of logLinks) {
      const query = target.split("?")[1] ?? "";
      const params = new URLSearchParams(query);
      // 只落列表等于把用户丢回去重找：时间窗必须有，且取日志页现有预设。
      expect(params.get("window"), name + " 缺时间窗筛选：" + target).not.toBeNull();
      for (const [key, value] of params) {
        expect(LOG_FILTER_KEYS, name + " 带了日志页没有的筛选参数：" + key).toContain(key);
        const allowed = LOG_FILTER_ALLOWED[key];
        if (allowed) {
          expect(allowed, name + " 的 " + key + " 不是日志页合法取值：" + value).toContain(value);
        }
      }
    }
  });

  it.each(links)("$name → $target 命中路由与页签", ({ target }) => {
    const [path, query] = target.split("?");
    // 静态路径精确匹配；/ops-settings/:section 这类参数化路由按段通配。
    const samePattern = (pattern: string): boolean => {
      const want = (pattern ?? "").split("/");
      const got = (path ?? "").split("/");
      return (
        want.length === got.length &&
        want.every((part, index) => part.startsWith(":") || part === got[index])
      );
    };
    const route = ROUTES.find((item) => item.path === path) ?? ROUTES.find((item) => samePattern(item.path));
    expect(route, "路由不存在：" + target).toBeDefined();
    const tab = new URLSearchParams(query ?? "").get("tab");
    if (tab !== null) {
      expect(
        route?.tabs?.some((item) => item.key === tab),
        "页签不存在：" + target,
      ).toBe(true);
    }
  });
});
