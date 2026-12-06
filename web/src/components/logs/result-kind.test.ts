import { describe, expect, it } from "vitest";

import type { LogAttemptOut } from "@/generated/contract";

import {
  attemptFailed,
  attemptIsTimeout,
  attemptResultKind,
  CLIENT_ABORT_TEXT_MARKERS,
  RESULT_KIND_LABELS,
  RESULT_KINDS,
  resultKindLabel,
  resultKindText,
  resultKindTone,
  TIMEOUT_ERROR_TYPES,
  TIMEOUT_TEXT_MARKERS,
  UNCLASSIFIED_RESULT_LABEL,
} from "./result-kind";

function attempt(overrides: Partial<LogAttemptOut>): LogAttemptOut {
  return {
    attempt: 1,
    upstream_id: "ups_1",
    upstream_name: "zai-01",
    upstream_key_seq: 1,
    model: "glm-5.3",
    status_code: 200,
    error_type: "",
    error_message: "",
    duration_ms: 10,
    outcome: "ok",
    started_at_ms: 1,
    ...overrides,
  };
}

describe("结果分类文案（ADR-053）", () => {
  it("三类分类各有展示名，空串/未知值显示「未归类」", () => {
    expect(RESULT_KINDS).toEqual(["timeout", "client_abort", "upstream_error"]);
    expect(RESULT_KIND_LABELS).toEqual({
      timeout: "超时",
      client_abort: "客户端断开",
      upstream_error: "上游错误",
    });
    expect(resultKindLabel("timeout")).toBe("超时");
    expect(resultKindLabel("")).toBe("");
    expect(resultKindText("")).toBe(UNCLASSIFIED_RESULT_LABEL);
    expect(resultKindText("nope")).toBe(UNCLASSIFIED_RESULT_LABEL);
  });

  it("色调按根因分档：超时/上游错误危险，客户端断开警示，未归类中性", () => {
    expect(resultKindTone("timeout")).toBe("danger");
    expect(resultKindTone("upstream_error")).toBe("danger");
    expect(resultKindTone("client_abort")).toBe("warning");
    expect(resultKindTone("")).toBe("neutral");
  });

  it("样例表与后端 log_result.py 一致（门禁另有一处读后端源码比对）", () => {
    expect(TIMEOUT_ERROR_TYPES).toEqual(["upstream_timeout", "timeout"]);
    expect(TIMEOUT_TEXT_MARKERS).toEqual([
      "deadline has elapsed",
      "deadline exceeded",
      "timed out",
      "timeout",
    ]);
    expect(CLIENT_ABORT_TEXT_MARKERS).toEqual([
      "client disconnected before response",
      "request did not complete",
    ]);
  });
});

describe("尝试链每一跳的展示用分类（镜像后端规则）", () => {
  it("状态码 504 或超时错误类型 / 原文命中样例 → 超时", () => {
    expect(attemptIsTimeout(attempt({ status_code: 504 }))).toBe(true);
    expect(attemptIsTimeout(attempt({ error_type: "upstream_timeout" }))).toBe(true);
    expect(attemptIsTimeout(attempt({ error_message: "context deadline exceeded" }))).toBe(true);
    expect(attemptResultKind(attempt({ status_code: 504, outcome: "error" }))).toBe("timeout");
    expect(
      attemptResultKind(attempt({ status_code: 500, error_message: "upstream TIMEOUT" })),
    ).toBe("timeout");
  });

  it("客户端断开原文在没有状态码时归客户端断开，不算上游失败", () => {
    const failed = attempt({
      status_code: null,
      error_message: "client disconnected before response",
      outcome: "error",
    });
    expect(attemptFailed(failed)).toBe(false);
    expect(attemptResultKind(failed)).toBe("client_abort");
  });

  it("上游 4xx/5xx、未知原文、outcome=error 归上游错误", () => {
    expect(attemptResultKind(attempt({ status_code: 503, error_message: "bad gateway" }))).toBe(
      "upstream_error",
    );
    expect(attemptResultKind(attempt({ status_code: 500 }))).toBe("upstream_error");
    expect(
      attemptResultKind(attempt({ status_code: null, outcome: "error", error_message: "" })),
    ).toBe("upstream_error");
    expect(
      attemptResultKind(attempt({ status_code: null, error_message: "connection reset by peer" })),
    ).toBe("upstream_error");
  });

  it("成功轮与调用方 4xx 请求不在这三类的尝试不归类", () => {
    expect(attemptResultKind(attempt({ status_code: 200 }))).toBe("");
    expect(attemptResultKind(attempt({ status_code: 200, outcome: "ok" }))).toBe("");
  });
});
