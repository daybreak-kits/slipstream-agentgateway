import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * notify 的 toast 统一策略（规范 10.2、DESIGN.md 第 7 节、ADR-052）：
 * 成功与信息类 3 秒、错误类与警示类 8 秒，关闭按钮常驻，调用方不能覆盖。
 * 这里 mock 掉 sonner，断言的是 notify 交给 Toaster 的最终选项——行为断言，
 * 不读 notify.ts 的源码字符串（规范 19.4、ADR-052 决策 5）。
 */
const sonner = vi.hoisted(() => ({
  toast: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  message: vi.fn(),
  custom: vi.fn(),
  loading: vi.fn(),
  promise: vi.fn(),
  dismiss: vi.fn(),
  getHistory: vi.fn(),
  getToasts: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(sonner.toast, {
    success: sonner.success,
    error: sonner.error,
    info: sonner.info,
    warning: sonner.warning,
    message: sonner.message,
    custom: sonner.custom,
    loading: sonner.loading,
    promise: sonner.promise,
    dismiss: sonner.dismiss,
    getHistory: sonner.getHistory,
    getToasts: sonner.getToasts,
  }),
}));

import { toast, type NotifyAction } from "@/lib/notify";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("notify：toast 时长与关闭按钮统一策略", () => {
  it("成功、信息与直接调用 toast 都是常规 3 秒 + 关闭按钮", () => {
    toast.success("已保存");
    toast.info("已复制");
    toast("已刷新");

    for (const call of [sonner.success, sonner.info, sonner.toast]) {
      expect(call).toHaveBeenCalledWith(expect.any(String), {
        duration: 3000,
        closeButton: true,
      });
    }
  });

  it("错误类与警示类共用 8 秒分支 + 关闭按钮", () => {
    toast.error("保存失败");
    toast.warning("连接不稳定");

    expect(sonner.error).toHaveBeenCalledWith("保存失败", {
      duration: 8000,
      closeButton: true,
    });
    expect(sonner.warning).toHaveBeenCalledWith("连接不稳定", {
      duration: 8000,
      closeButton: true,
    });
  });

  it("调用方传 duration/closeButton 仍然被统一策略覆盖", () => {
    toast.success("已保存", { duration: 60000, closeButton: false });
    toast.error("保存失败", { duration: 60000, closeButton: false });

    expect(sonner.success).toHaveBeenCalledWith("已保存", {
      duration: 3000,
      closeButton: true,
    });
    expect(sonner.error).toHaveBeenCalledWith("保存失败", {
      duration: 8000,
      closeButton: true,
    });
  });
});

describe("notify：错误与警示类支持一个动作（规范 10.2）", () => {
  it("错误提示带「重试」动作：动作原样交给 Toaster，时长仍是 8 秒", () => {
    const onRetry = vi.fn();
    toast.error("保存失败", { action: { label: "重试", onClick: onRetry } });

    expect(sonner.error).toHaveBeenCalledWith("保存失败", {
      duration: 8000,
      closeButton: true,
      action: { label: "重试", onClick: onRetry },
    });
  });

  it("警示提示带「查看详情」动作", () => {
    const onDetail = vi.fn();
    toast.warning("逐把测试完成", {
      description: "成功 2 把 · 失效 1 把（已标红）。",
      action: { label: "查看详情", onClick: onDetail },
    });

    expect(sonner.warning).toHaveBeenCalledWith("逐把测试完成", {
      duration: 8000,
      closeButton: true,
      description: "成功 2 把 · 失效 1 把（已标红）。",
      action: { label: "查看详情", onClick: onDetail },
    });
  });

  it("动作标签是封闭集合：只允许「重试」或「查看详情」", () => {
    // @ts-expect-error 规范 10.2：错误与警示类的动作只有这两种
    const illegal: NotifyAction = { label: "关闭", onClick: () => undefined };
    expect(illegal.label).toBe("关闭");
  });

  it("成功与信息类不开放动作入口（规范 10.2 只要求错误与警示类带动作）", () => {
    toast.success("已保存");
    expect(sonner.success).toHaveBeenCalledWith("已保存", {
      duration: 3000,
      closeButton: true,
    });
  });
});
