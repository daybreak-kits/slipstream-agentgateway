import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { ROUTES } from "@/routes";

import { CONFIG_REVISIONS_PATH, ConfigRevisionLink } from "./config-revision-link";

/**
 * 票 155：顶栏「配置版本」徽章可点，落到网关策略的配置版本页签；
 * 运营设置的「最近一次下发」用同一个入口（同一个组件、同一个路径）。
 */
const SRC = fileURLToPath(new URL("../..", import.meta.url));

function source(relative: string): string {
  return readFileSync(join(SRC, relative), "utf8");
}

function render(props: { latest: { id: string } | null; pending?: boolean }): string {
  return renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(ConfigRevisionLink, props)),
  );
}

describe("配置版本入口（票 155，规范 8.2 / 13）", () => {
  it("徽章与文字整体是一个指向配置版本页签的链接", () => {
    const html = render({ latest: { id: "cr_1234567890" } });
    expect(html).toContain('href="' + CONFIG_REVISIONS_PATH + '"');
    expect(html).toContain("配置版本");
    // 版本号只显示前 8 位，完整值在悬停里。
    expect(html).toContain("cr_12345");
    expect(html).toContain('title="cr_1234567890"');
  });

  it("没有版本或还在读时链接照样可点，不落成死徽章", () => {
    expect(render({ latest: null })).toContain("未知");
    expect(render({ latest: null, pending: true })).toContain(
      'href="' + CONFIG_REVISIONS_PATH + '"',
    );
  });

  it("顶栏徽章与运营设置「最近一次下发」都复用这个入口，不各写一份", () => {
    // 源码断言，覆盖边界：只防接线被删回死徽章，不证明视觉与位置。
    expect(source("components/layout/topbar.tsx")).toContain("ConfigRevisionLink");
    expect(source("components/ops-settings/system-status-sections.tsx")).toContain(
      "ConfigRevisionLink",
    );
  });

  it("入口路径对应真实存在的页签（页签或路由改名时这条会失败）", () => {
    const [path, query] = CONFIG_REVISIONS_PATH.split("?");
    const tab = new URLSearchParams(query).get("tab");
    const route = ROUTES.find((item) => item.path === path);
    expect(route).toBeTruthy();
    expect(route?.tabs?.some((item) => item.key === tab)).toBe(true);
  });
});
