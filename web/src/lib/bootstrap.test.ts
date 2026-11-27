import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import type { BootstrapPayload } from "@/lib/control-plane/operations/bootstrap";

import { BOOTSTRAP_QUERY_KEY } from "./bootstrap";
import { PermissionsProvider, usePermissions } from "./permissions";

const SRC = fileURLToPath(new URL("..", import.meta.url));

function source(relative: string): string {
  return readFileSync(join(SRC, relative), "utf8");
}

/** src 下所有 .ts/.tsx 源码（不含测试）。 */
function sources(): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(name) || /\.test\.tsx?$/.test(name)) continue;
      out.push({ path: full, text: readFileSync(full, "utf8") });
    }
  };
  walk(SRC);
  return out;
}

const BOOTSTRAP: BootstrapPayload = {
  user: {
    id: "u-1",
    username: "admin",
    name: "管理员",
    role: "admin",
    status: "active",
    permissions: ["config:read", "billing:cost"],
    expires_at: "2026-12-01T00:00:00+08:00",
    auth_disabled: false,
  },
  preferences: { theme: "dark" },
  gateway: {
    admin_enabled: true,
    online: true,
    version: "1.0.0",
    synchronized: true,
    last_error: "",
    checked_at_ms: 1_760_000_000_000,
    checked_at: "2026-10-09T12:00:00+08:00",
    config_state: "ok",
    config_state_label: "正常",
    last_apply_confirmed: true,
    last_attempt_push_at_ms: 1_760_000_000_000,
    last_attempt_push_at: "2026-10-09T12:00:00+08:00",
  },
  config: { latest_revision: null },
  backend: { version: "0.1.0" },
  report_currency: "USD",
};

function renderWithBootstrap(element: React.ReactElement, data: BootstrapPayload | null): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (data) client.setQueryData(BOOTSTRAP_QUERY_KEY, data);
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(PermissionsProvider, null, element)),
  );
}

function Probe(): React.ReactElement {
  const { me, can, isPending } = usePermissions();
  return createElement(
    "span",
    null,
    [
      isPending ? "pending" : "ready",
      me?.name ?? "-",
      can("billing:cost") ? "cost" : "nocost",
    ].join("|"),
  );
}

describe("启动接口喂给壳层（票 66 丙-3）", () => {
  it("身份与权限直接读启动缓存：页面不再发 auth/me", () => {
    const html = renderWithBootstrap(createElement(Probe), BOOTSTRAP);
    expect(html).toContain("ready|管理员|cost");
  });

  it("未登录（启动接口返回 null）时权限为空、守卫可以跳登录", () => {
    const html = renderWithBootstrap(createElement(Probe), null);
    expect(html).toContain("pending|-|nocost");
  });
});

describe("壳层请求收口（网络面板口径的源码契约）", () => {
  it("全站源码里不再有 auth/me 的读取（身份只从启动接口来；PATCH 改资料仍在用同一路径）", () => {
    const offenders = sources()
      .filter((file) => /method: "GET", path: "\/api\/v1\/auth\/me"/.test(file.text))
      .map((file) => file.path.slice(SRC.length));
    expect(offenders).toEqual([]);
    expect(source("lib/control-plane/http-adapter.ts")).not.toContain('fetch(base + "/api/v1/auth/me"');
  });

  it("偏好不再单独 GET auth/preferences（随启动接口回来，PUT 仍在）", () => {
    const offenders = sources()
      .filter((file) => /method: "GET", path: "\/api\/v1\/auth\/preferences"/.test(file.text))
      .map((file) => file.path.slice(SRC.length));
    expect(offenders).toEqual([]);
  });

  it("顶栏不再自己拉配置版本列表（读启动接口的 config.latest_revision）", () => {
    expect(source("components/layout/topbar.tsx")).not.toContain("config-revisions");
    expect(source("components/layout/topbar.tsx")).toContain("config.latest_revision");
  });

  it("启动接口只有一个调用点：lib/bootstrap.ts", () => {
    const callers = sources()
      .filter((file) => file.text.includes("bootstrap.load("))
      .map((file) => file.path.slice(SRC.length).replace(/\\/g, "/"));
    expect(callers).toEqual(["lib/bootstrap.ts"]);
  });
});
