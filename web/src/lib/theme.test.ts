import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyTheme,
  clearPendingTheme,
  markPendingTheme,
  publishTheme,
  readPendingTheme,
  THEME_STORAGE_KEY,
  type Theme,
} from "./theme";

const PENDING_KEY = "slipstream.theme.pending";

function installBrowserStub(options: { prefersDark?: boolean; stored?: Record<string, string> } = {}) {
  const data = new Map(Object.entries(options.stored ?? {}));
  let dark = false;
  let colorScheme = "";
  const events: Array<{ type: string; detail: Theme }> = [];

  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: Boolean(options.prefersDark) }),
    dispatchEvent: (event: { type: string; detail: Theme }) => {
      events.push({ type: event.type, detail: event.detail });
      return true;
    },
  });
  vi.stubGlobal("document", {
    documentElement: {
      classList: {
        toggle(name: string, force?: boolean) {
          if (name !== "dark") return false;
          dark = force ?? !dark;
          return dark;
        },
      },
      style: {
        get colorScheme() {
          return colorScheme;
        },
        set colorScheme(value: string) {
          colorScheme = value;
        },
      },
    },
  });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  });
  vi.stubGlobal(
    "CustomEvent",
    class {
      type: string;
      detail: Theme;
      constructor(type: string, init?: { detail?: Theme }) {
        this.type = type;
        this.detail = init?.detail ?? "system";
      }
    },
  );

  return {
    data,
    events,
    isDark: () => dark,
    colorScheme: () => colorScheme,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("applyTheme / publishTheme（规范 2.7 主题一致性）", () => {
  it("applyTheme 同时同步 html.dark 与 colorScheme", () => {
    const browser = installBrowserStub();
    applyTheme("dark");
    expect(browser.isDark()).toBe(true);
    expect(browser.colorScheme()).toBe("dark");
    applyTheme("light");
    expect(browser.isDark()).toBe(false);
    expect(browser.colorScheme()).toBe("light");
  });

  it("system 跟随系统深色并同步 colorScheme", () => {
    const browser = installBrowserStub({ prefersDark: true });
    applyTheme("system");
    expect(browser.isDark()).toBe(true);
    expect(browser.colorScheme()).toBe("dark");
  });

  it("publishTheme 写 localStorage、落到 DOM 并广播主题事件", () => {
    const browser = installBrowserStub();
    publishTheme("light");
    expect(browser.data.get(THEME_STORAGE_KEY)).toBe("light");
    expect(browser.isDark()).toBe(false);
    expect(browser.colorScheme()).toBe("light");
    expect(browser.events).toEqual([{ type: "slipstream:theme", detail: "light" }]);
  });
});

describe("登录页待同步主题标记", () => {
  it("markPendingTheme 写入、readPendingTheme 读取、clearPendingTheme 清除", () => {
    const browser = installBrowserStub();
    expect(readPendingTheme()).toBeNull();
    markPendingTheme("light");
    expect(browser.data.get(PENDING_KEY)).toBe("light");
    expect(readPendingTheme()).toBe("light");
    clearPendingTheme();
    expect(readPendingTheme()).toBeNull();
  });

  it("只接受 light / dark / system，非法值视为没有标记", () => {
    const browser = installBrowserStub();
    browser.data.set(PENDING_KEY, "sepia");
    expect(readPendingTheme()).toBeNull();
  });

  it("localStorage 抛错时读写容错", () => {
    installBrowserStub();
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => markPendingTheme("dark")).not.toThrow();
    expect(readPendingTheme()).toBeNull();
    expect(() => clearPendingTheme()).not.toThrow();
  });
});
