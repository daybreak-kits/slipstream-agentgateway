import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  ApiError,
  networkError,
  responseLostError,
  timeoutError,
} from "@/lib/control-plane/errors";

import { SaveFeedback } from "./save-feedback";
import type { SaveFeedbackController } from "./state";
import {
  SAVE_APPLIED_LABEL,
  SAVE_PENDING_LABEL,
  SAVE_SLOW_HINT,
  SAVE_UNCERTAIN_TEXT,
  SAVE_UNCERTAIN_TITLE,
  isSlowPending,
  saveButtonLabel,
  saveFailureReason,
  saveFeedbackSnapshot,
} from "./state";

function controller(overrides: Partial<SaveFeedbackController>): SaveFeedbackController {
  return {
    phase: "idle",
    pending: false,
    slow: false,
    buttonLabel: "保存",
    appliedDescription: null,
    failureReason: null,
    conflict: false,
    locked: false,
    error: undefined,
    verifying: false,
    reloadError: null,
    verify: async () => false,
    reset: () => undefined,
    ...overrides,
  };
}

function versionConflict(): ApiError {
  return new ApiError(409, "CONFLICT", "版本号已过期", "req", {
    latest_version: 7,
    updated_at_ms: 1710000000000,
  });
}

describe("保存反馈状态机（票 59 乙-1）", () => {
  it("等待超过 1 秒才进入「等基座网关确认」", () => {
    expect(isSlowPending(1000, 1999, 1000)).toBe(false);
    expect(isSlowPending(1000, 2000, 1000)).toBe(true);
    expect(isSlowPending(0, 999999, 1000)).toBe(false);
  });

  it("按钮在等待时显示「正在生效」", () => {
    expect(saveButtonLabel(true)).toBe(SAVE_PENDING_LABEL);
    expect(saveButtonLabel(false)).toBe("保存");
    expect(saveButtonLabel(false, "创建")).toBe("创建");
  });

  it("pending 未超时不显示说明，超时进入 slow", () => {
    expect(saveFeedbackSnapshot({ status: "pending", slow: false }).phase).toBe("pending");
    expect(saveFeedbackSnapshot({ status: "pending", slow: true }).phase).toBe("slow");
  });

  it("成功只给「已生效」，不出现「成功」", () => {
    const snapshot = saveFeedbackSnapshot({
      status: "success",
      slow: false,
      appliedDescription: "已关闭，移到了列表末尾",
    });
    expect(snapshot.phase).toBe("applied");
    expect(snapshot.appliedDescription).toBe("已关闭，移到了列表末尾");
    expect(SAVE_APPLIED_LABEL).toBe("已生效");
    expect(SAVE_APPLIED_LABEL.includes("成功")).toBe(false);
  });

  it("失败文案清洗掉「成功」并保留原因", () => {
    expect(
      saveFailureReason(new ApiError(422, "validation_error", "保存成功但校验失败")),
    ).not.toContain("成功");
    expect(saveFailureReason(new ApiError(500, "internal_error", "数据库被锁"))).toContain(
      "数据库被锁",
    );
    expect(saveFailureReason(new ApiError(422, "validation_error", "")).length).toBeGreaterThan(0);
  });

  it("409 版本冲突标记出来，交给 ConflictNotice", () => {
    const snapshot = saveFeedbackSnapshot({
      status: "error",
      slow: false,
      error: versionConflict(),
    });
    expect(snapshot.phase).toBe("failed");
    expect(snapshot.conflict).toBe(true);
  });
});

describe("SaveFeedback 展示（票 59 乙-1）", () => {
  it("等待未超时不渲染多余内容", () => {
    const html = renderToStaticMarkup(createElement(SaveFeedback, { feedback: controller({}) }));
    expect(html).toBe("");
    const pending = renderToStaticMarkup(
      createElement(SaveFeedback, {
        feedback: controller({ phase: "pending", pending: true, buttonLabel: "正在生效" }),
      }),
    );
    expect(pending).toBe("");
  });

  it("超过 1 秒显示基座网关确认说明", () => {
    const html = renderToStaticMarkup(
      createElement(SaveFeedback, {
        feedback: controller({ phase: "slow", pending: true, slow: true }),
      }),
    );
    expect(html).toContain(SAVE_SLOW_HINT);
    expect(html).not.toContain("成功");
  });

  it("成功显示绿色「已生效」并说清结果", () => {
    const html = renderToStaticMarkup(
      createElement(SaveFeedback, {
        feedback: controller({
          phase: "applied",
          appliedDescription: "已关闭，移到了列表末尾",
        }),
      }),
    );
    expect(html).toContain("已生效");
    expect(html).toContain("已关闭，移到了列表末尾");
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("成功");
  });

  it("失败显示红色原因，绝不出现「成功」", () => {
    const html = renderToStaticMarkup(
      createElement(SaveFeedback, {
        feedback: controller({
          phase: "failed",
          failureReason: "基座网关 30 秒内没有确认，已恢复到上一个生效版本",
          error: new ApiError(503, "apply_failed", "基座网关 30 秒内没有确认"),
        }),
      }),
    );
    expect(html).toContain("这次没有生效");
    expect(html).toContain("基座网关 30 秒内没有确认");
    expect(html).not.toContain("成功");
  });

  it("409 复用 ConflictNotice 的文案与「加载最新内容」", () => {
    const html = renderToStaticMarkup(
      createElement(SaveFeedback, {
        feedback: controller({
          phase: "failed",
          conflict: true,
          failureReason: "版本号已过期",
          error: versionConflict(),
        }),
        onReload: () => undefined,
      }),
    );
    expect(html).toContain("别人已经改过，这次没有生效");
    expect(html).toContain("加载最新内容");
    expect(html).not.toContain("成功");
  });
});

describe("写超时单独成态（票 141）", () => {
  const writeTimeout = () => timeoutError("/api/v1/users/u1/balance/topup", 180_000);

  it("超时不是失败：进入 uncertain，并锁定提交", () => {
    const snapshot = saveFeedbackSnapshot({ status: "error", slow: false, error: writeTimeout() });
    expect(snapshot.phase).toBe("uncertain");
    expect(snapshot.locked).toBe(true);
    expect(snapshot.conflict).toBe(false);
  });

  it("超时文案写明结果不确定，不把超时说成「没有生效」", () => {
    const reason = saveFailureReason(writeTimeout());
    expect(reason).toBe("请求超时，服务端可能已生效；请先刷新核对再决定是否重试。");
    expect(reason).not.toContain("没有生效");
  });

  it("其余失败仍是 failed 且不锁，可重试的写保持原样", () => {
    const snapshot = saveFeedbackSnapshot({
      status: "error",
      slow: false,
      error: new ApiError(500, "internal_error", "数据库被锁"),
    });
    expect(snapshot.phase).toBe("failed");
    expect(snapshot.locked).toBe(false);
  });

  it("超时态渲染「请求超时」与「刷新核对」，不渲染失败标题", () => {
    const html = renderToStaticMarkup(
      createElement(SaveFeedback, {
        feedback: controller({
          phase: "uncertain",
          locked: true,
          failureReason: SAVE_UNCERTAIN_TEXT,
        }),
        onReload: () => undefined,
      }),
    );
    expect(html).toContain(SAVE_UNCERTAIN_TITLE);
    expect(html).toContain(SAVE_UNCERTAIN_TEXT);
    expect(html).toContain("刷新核对");
    expect(html).not.toContain("这次没有生效");
  });

  it("network_error 与响应丢失同样进入 uncertain 并锁定提交，不说「没有生效」", () => {
    for (const error of [
      networkError("无法连接"),
      responseLostError("/api/v1/users/u1/balance/refund"),
    ]) {
      const snapshot = saveFeedbackSnapshot({ status: "error", slow: false, error });
      expect(snapshot.phase).toBe("uncertain");
      expect(snapshot.locked).toBe(true);
      expect(snapshot.failureReason).toContain("结果不确定");
      expect(snapshot.failureReason).not.toContain("没有生效");
      expect(snapshot.failureReason).toContain("请先刷新核对");
    }
    const networkHtml = renderToStaticMarkup(
      createElement(SaveFeedback, {
        feedback: controller({
          phase: "uncertain",
          locked: true,
          error: networkError("无法连接"),
          failureReason: saveFailureReason(networkError("无法连接")),
        }),
        onReload: () => undefined,
      }),
    );
    expect(networkHtml).toContain("连接中断，结果不确定");
    expect(networkHtml).toContain("刷新核对");
    expect(networkHtml).not.toContain("这次没有生效");
  });

  it("明确 4xx 校验失败仍是 failed、不锁提交，可修改后重试", () => {
    const snapshot = saveFeedbackSnapshot({
      status: "error",
      slow: false,
      error: new ApiError(422, "VALIDATION_ERROR", "金额不合法"),
    });
    expect(snapshot.phase).toBe("failed");
    expect(snapshot.locked).toBe(false);
    expect(snapshot.failureReason).toContain("金额不合法");
  });
});
