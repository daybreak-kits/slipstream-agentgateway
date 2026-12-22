/**
 * 票 195：删除 web/src 的导出时，扫 ops/checks、web/scripts 与 *.test.* 的引用。
 *
 * 2026-12-17 连续踩了两次：检查脚本钉着被删的 `getNotificationsSnapshot`（一个导出）
 * 与 `slipstream.notifications.v1`（一个 localStorage 键），旧实现早就没了，检查却仍然
 * 全绿——它守的是空气。这里给「引用必须解析得到」的判定写用例。
 */
import { describe, expect, it } from "vitest";

import {
  checkReferences,
  extractModuleReferences,
  extractStorageKeys,
  loadRepository,
} from "../../ops/checks/reference_integrity.mjs";

// 路径统一是仓库相对（与 loadRepository 一致）：脚本在 web/scripts、源码在 web/src。
const SRC = [
  { path: "web/src/lib/notification-store.ts", text: "export function pushErrorNotificationOnce() {}" },
  { path: "web/src/lib/theme.ts", text: 'export const THEME_STORAGE_KEY = "slipstream.theme";' },
  { path: "web/src/pages/logs.tsx", text: '<DataTable storageKey="slipstream.cols.logs" />' },
];

describe("reference-integrity：导出引用", () => {
  it("模块成员引用会被解析到具体模块", () => {
    const refs = extractModuleReferences(
      'const store = await load("/src/lib/notification-store.ts");\nstore.getNotificationsSnapshot();',
    );
    expect(refs).toEqual([
      { module: "/src/lib/notification-store.ts", member: "getNotificationsSnapshot", line: 2, negative: false },
    ]);
  });

  it("引用已删导出会被报出来", () => {
    const scripts = [
      {
        path: "web/scripts/check-ui-foundation.mjs",
        text: 'const store = await load("/src/lib/notification-store.ts");\nstore.getNotificationsSnapshot();',
      },
    ];
    const { problems } = checkReferences({ scripts, srcFiles: SRC });
    expect(problems.join("\n")).toContain("getNotificationsSnapshot");
    expect(problems.join("\n")).toContain("web/scripts/check-ui-foundation.mjs");
  });

  it("「不得再出现」的负向断言不算引用（它守的是名字不再回来）", () => {
    const scripts = [
      {
        path: "web/scripts/check-ui-foundation.mjs",
        text: 'const store = await load("/src/lib/notification-store.ts");\ntypeof store.getNotificationsSnapshot === "undefined";',
      },
    ];
    expect(checkReferences({ scripts, srcFiles: SRC }).problems).toEqual([]);
  });

  it("解构出来的导出也要存在", () => {
    const scripts = [
      {
        path: "web/scripts/check-semantic-dirty.mjs",
        text: 'const { pushErrorNotificationOnce, readNotificationSnapshot } = await load("/src/lib/notification-store.ts");',
      },
    ];
    const problems = checkReferences({ scripts, srcFiles: SRC }).problems.join("\n");
    expect(problems).toContain("readNotificationSnapshot");
    expect(problems).not.toContain("pushErrorNotificationOnce");
  });
});

describe("reference-integrity：localStorage 键", () => {
  it("键的命名空间还在就不报（测试用的 slipstream.cols.* 是合法的）", () => {
    const scripts = [{ path: "web/src/lib/column-settings.test.ts", text: 'localStorage.getItem("slipstream.cols.test")' }];
    expect(checkReferences({ scripts, srcFiles: SRC }).problems).toEqual([]);
  });

  it("整键存在也不报", () => {
    const scripts = [{ path: "ops/checks/dashboard_date_guard.mjs", text: 'localStorage.getItem("slipstream.theme")' }];
    expect(checkReferences({ scripts, srcFiles: SRC }).problems).toEqual([]);
  });

  it("命名空间已随实现删除时报出来", () => {
    const scripts = [
      { path: "ops/checks/responsive_matrix.mjs", text: 'JSON.parse(localStorage.getItem("slipstream.notifications.v1") || "[]")' },
    ];
    const problems = checkReferences({ scripts, srcFiles: SRC }).problems.join("\n");
    expect(problems).toContain("slipstream.notifications.v1");
    expect(problems).toContain("ops/checks/responsive_matrix.mjs");
  });

  it("extractStorageKeys 只认 slipstream. 前缀的键", () => {
    const keys = extractStorageKeys('localStorage.getItem("other.key"); localStorage.removeItem("slipstream.a.b");');
    expect(keys.map((item) => item.key)).toEqual(["slipstream.a.b"]);
  });
});

describe("reference-integrity：整仓", () => {
  // loadRepository() 要全仓扫描；全局 testTimeout 是 10s（vitest.config.ts），
  // 多工作树并行跑门禁时机器负载一高就 TestTimeoutError（2026-12-21 三次：t-197 两轮、
  // integration 一轮，见票 197 回执），给这一个用例单独放宽，不动全局口径。
  it("当前仓库里没有指向已删实现的引用", () => {
    const { problems } = checkReferences(loadRepository());
    expect(problems).toEqual([]);
  }, 120_000);
});
