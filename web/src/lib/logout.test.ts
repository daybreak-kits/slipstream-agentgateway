import { afterEach, describe, expect, it, vi } from "vitest";

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@/lib/notify", () => ({ toast: toastMock }));

const hookState = vi.hoisted(() => ({
  cursor: 0,
  refCursor: 0,
  cells: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState<T>(initial: T | (() => T)) {
      const index = hookState.cursor++;
      if (!(index in hookState.cells)) {
        hookState.cells[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      return [
        hookState.cells[index] as T,
        (next: T | ((previous: T) => T)) => {
          hookState.cells[index] =
            typeof next === "function"
              ? (next as (previous: T) => T)(hookState.cells[index] as T)
              : next;
        },
      ];
    },
    useRef<T>(initial: T) {
      const index = hookState.refCursor++;
      if (!(index in hookState.refs)) hookState.refs[index] = { current: initial };
      return hookState.refs[index] as { current: T };
    },
  };
});

const actions = vi.hoisted(() => ({
  logoutAdmin: vi.fn(),
  clear: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("./auth", () => ({
  logoutAdmin: (...args: unknown[]) => actions.logoutAdmin(...args),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ clear: actions.clear }),
}));
vi.mock("react-router-dom", () => ({
  useNavigate: () => actions.navigate,
}));

import { createHttpAuth } from "./control-plane/http-adapter";
import { runLogout, useLogout } from "./logout";

const BASE = "http://platform.test";

function context() {
  return {
    logout: () => createHttpAuth({ baseUrl: BASE }).logout(),
    clearSession: vi.fn(),
    goLogin: vi.fn(),
  };
}

describe("F05 退出登录必须等服务端明确成功后才清本地会话并宣称撤销", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("deferred：服务端未确认前不清缓存、不跳登录、不弹成功；确认后才完成退出", async () => {
    let settle: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            settle = resolve;
          }),
      ),
    );
    const ctx = context();
    const pending = runLogout(ctx);
    await Promise.resolve();
    await Promise.resolve();
    expect(ctx.clearSession).not.toHaveBeenCalled();
    expect(ctx.goLogin).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
    settle?.(new Response(null, { status: 204 }));
    await expect(pending).resolves.toBe(true);
    expect(ctx.clearSession).toHaveBeenCalledTimes(1);
    expect(ctx.goLogin).toHaveBeenCalledTimes(1);
    expect(toastMock.success).toHaveBeenCalledTimes(1);
    const [title, options] = toastMock.success.mock.calls[0] as [string, { description?: string }];
    expect(title).toBe("已退出登录");
    expect(options.description).toContain("服务端会话已撤销");
    expect(options.description).not.toContain("本机会话已撤销");
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("HTTP 500：保持登录与缓存、不跳转、不宣称撤销；错误可操作，重试成功后才退出", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ code: "INTERNAL", message: "服务器内部错误" }), {
        status: 500,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const ctx = context();
    await expect(runLogout(ctx)).resolves.toBe(false);
    expect(ctx.clearSession).not.toHaveBeenCalled();
    expect(ctx.goLogin).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    const [title, options] = toastMock.error.mock.calls[0] as [
      string,
      { description?: string; action?: { label?: string; onClick?: () => void } },
    ];
    expect(title).toContain("退出失败");
    expect(title).toContain("仍保持登录");
    expect(options.description).toContain("服务器内部错误");
    expect(options.description).toContain("仍保持登录");
    expect(options.description).not.toContain("已撤销");
    expect(options.action?.label).toBe("重试");
    expect(typeof options.action?.onClick).toBe("function");

    // 重试同一条退出动作：只有这次服务端 200 确认后才清缓存/跳登录并报成功。
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    options.action?.onClick?.();
    await vi.waitFor(() => expect(ctx.clearSession).toHaveBeenCalledTimes(1));
    expect(ctx.goLogin).toHaveBeenCalledTimes(1);
    expect(toastMock.success).toHaveBeenCalledTimes(1);
    expect(toastMock.error).toHaveBeenCalledTimes(1);
  });

  it("断网/网络拒绝：同样保持当前登录状态与缓存，错误写明会话尚未确认撤销并可重试", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const ctx = context();
    await expect(runLogout(ctx)).resolves.toBe(false);
    expect(ctx.clearSession).not.toHaveBeenCalled();
    expect(ctx.goLogin).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    const [title, options] = toastMock.error.mock.calls[0] as [
      string,
      { description?: string; action?: { label?: string } },
    ];
    expect(title).toContain("退出失败");
    expect(options.description).toContain("网络");
    expect(options.description).toContain("仍保持登录");
    expect(options.description).toContain("重试");
    expect(options.description).not.toContain("已撤销");
    expect(options.action?.label).toBe("重试");
  });

  it("useLogout：pending 期间阻止重复退出请求；成功才清缓存/跳转并复位；失败也复位可再试", async () => {
    hookState.cursor = 0;
    hookState.refCursor = 0;
    hookState.cells = [];
    hookState.refs = [];
    let confirm: (() => void) | undefined;
    actions.logoutAdmin.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          confirm = resolve;
        }),
    );
    const renderHook = () => {
      hookState.cursor = 0;
      hookState.refCursor = 0;
      return useLogout();
    };
    let hook = renderHook();
    const first = hook.logout();
    hook = renderHook();
    expect(hook.pending).toBe(true);
    expect(actions.clear).not.toHaveBeenCalled();
    expect(actions.navigate).not.toHaveBeenCalled();
    // 顶栏菜单项 disabled={logout.pending}：即使绕过 DOM 直接重入也只允许一个请求。
    await expect(hook.logout()).resolves.toBe(false);
    expect(actions.logoutAdmin).toHaveBeenCalledTimes(1);
    confirm?.();
    await expect(first).resolves.toBe(true);
    hook = renderHook();
    expect(hook.pending).toBe(false);
    expect(actions.clear).toHaveBeenCalledTimes(1);
    expect(actions.navigate).toHaveBeenCalledWith("/login", { replace: true });
    expect(toastMock.success).toHaveBeenCalledTimes(1);

    actions.logoutAdmin.mockRejectedValueOnce(new Error("网络暂时不可用"));
    await expect(hook.logout()).resolves.toBe(false);
    hook = renderHook();
    expect(hook.pending).toBe(false);
    expect(actions.clear).toHaveBeenCalledTimes(1);
    expect(actions.navigate).toHaveBeenCalledTimes(1);
    expect(toastMock.error).toHaveBeenCalledTimes(1);
  });
});
