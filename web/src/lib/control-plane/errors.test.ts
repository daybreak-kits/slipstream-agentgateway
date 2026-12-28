import { describe, expect, it } from "vitest";

import {
  ApiError,
  NO_HTTP_STATUS,
  apiErrorFromResponse,
  conflictInfo,
  conflictNoticeOf,
  errorMessage,
  isAbortError,
  isConflict,
  isUncertainWriteError,
  networkError,
  parseErrorBody,
  responseLostError,
  timeoutError,
} from "./errors";

describe("parseErrorBody", () => {
  it("解析后端统一错误信封 {code,message,request_id,details}", () => {
    const raw = JSON.stringify({
      code: "UPSTREAM_NOT_FOUND",
      message: "上游不存在",
      request_id: "req_01HXYZ",
      details: { id: "up_99" },
    });
    const err = parseErrorBody(404, "Not Found", raw);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(404);
    expect(err.code).toBe("UPSTREAM_NOT_FOUND");
    expect(err.message).toBe("上游不存在");
    expect(err.requestId).toBe("req_01HXYZ");
    expect(err.details).toEqual({ id: "up_99" });
  });

  it("details.errors 字符串数组拼成可展示的多行文案", () => {
    const err = parseErrorBody(
      422,
      "Unprocessable Entity",
      JSON.stringify({
        code: "validation_error",
        message: "参数不合法",
        details: { errors: ["base_url 必填"] },
      }),
    );
    expect(err.errorLines()).toEqual(["base_url 必填"]);
  });

  it("没有 details.errors 时 errorLines 为空数组", () => {
    expect(parseErrorBody(500, "Internal Server Error", "").errorLines()).toEqual([]);
  });

  it("英文纯文本（如 401 Unauthorized）换成中文说明，不把英文原话甩给用户", () => {
    const err = parseErrorBody(401, "Unauthorized", "Unauthorized");
    expect(err.status).toBe(401);
    expect(err.code).toBe("http_401");
    expect(err.message).toBe("请先登录：登录状态已失效，请重新登录。");
    expect(err.message).not.toMatch(/Unauthorized/);
  });

  it("中文纯文本原样展示并截到 200 字", () => {
    const err = parseErrorBody(401, "Unauthorized", "错".repeat(500));
    expect(err.message).toHaveLength(200);
  });

  it("空响应体回退到中文状态码说明与 http_<status>", () => {
    const err = parseErrorBody(503, "Service Unavailable", "");
    expect(err.code).toBe("http_503");
    expect(err.message).toBe("服务暂不可用：系统可能正在重启，请稍后重试。");
    expect(err.requestId).toBe("");
    expect(err.details).toEqual({});
  });

  it("JSON 字段类型不对时逐字段回退，不整体丢弃", () => {
    const raw = JSON.stringify({ code: 42, message: "", request_id: null, details: "nope" });
    const err = parseErrorBody(400, "Bad Request", raw);
    expect(err.code).toBe("http_400");
    expect(err.message).toBe("请求不合法：参数或格式不对，请检查后重试。");
    expect(err.requestId).toBe("");
    expect(err.details).toEqual({});
  });
});

describe("apiErrorFromResponse", () => {
  it("读取 fetch Response 的状态码与 JSON 错误体", async () => {
    const response = new Response(
      JSON.stringify({ code: "KEY_LIMIT", message: "最多 20 把密钥" }),
      {
        status: 409,
        statusText: "Conflict",
      },
    );
    const err = await apiErrorFromResponse(response);
    expect(err.status).toBe(409);
    expect(err.code).toBe("KEY_LIMIT");
  });
});

describe("网络/超时错误", () => {
  it("networkError 用 status=0 标出没有 HTTP 响应", () => {
    const err = networkError("无法连接用户平台 API");
    expect(err.status).toBe(NO_HTTP_STATUS);
    expect(err.code).toBe("network_error");
  });

  it("timeoutError 带路径与秒数文案", () => {
    const err = timeoutError("/api/v1/logs", 25_000);
    expect(err.code).toBe("timeout");
    expect(err.message).toContain("/api/v1/logs");
    expect(err.message).toContain("25s");
  });

  it("responseLostError 用 status=0 且独立的 response_lost 码标出响应丢失", () => {
    const err = responseLostError("/api/v1/users/u1/balance/adjust");
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(NO_HTTP_STATUS);
    expect(err.code).toBe("response_lost");
    expect(err.message).toContain("/balance/adjust");
  });

  it("isUncertainWriteError 只认没有 HTTP 响应的 timeout/network_error/响应丢失", () => {
    expect(isUncertainWriteError(timeoutError("/x", 1000))).toBe(true);
    expect(isUncertainWriteError(networkError("无法连接"))).toBe(true);
    expect(isUncertainWriteError(responseLostError("/x"))).toBe(true);
    // 明确收到 HTTP 响应（4xx 校验失败、409 冲突、5xx 失败）都不算结果不确定。
    expect(isUncertainWriteError(new ApiError(422, "VALIDATION_ERROR", "金额不合法"))).toBe(false);
    expect(isUncertainWriteError(new ApiError(409, "CONFLICT", "幂等键冲突"))).toBe(false);
    expect(isUncertainWriteError(new ApiError(500, "internal_error", "数据库被锁"))).toBe(false);
    expect(isUncertainWriteError(new ApiError(502, "APPLY_FAILED", "下发失败已回滚"))).toBe(false);
    expect(isUncertainWriteError(new Error("普通错误"))).toBe(false);
    expect(isUncertainWriteError(null)).toBe(false);
  });

  it("isAbortError 只认 AbortError/TimeoutError 两种 name", () => {
    expect(isAbortError(new DOMException("aborted", "AbortError"))).toBe(true);
    expect(isAbortError(new DOMException("timeout", "TimeoutError"))).toBe(true);
    expect(isAbortError(new ApiError(500, "internal", "boom"))).toBe(false);
    expect(isAbortError("AbortError")).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });

  it("errorMessage 统一取可展示文案", () => {
    expect(errorMessage(new ApiError(500, "internal", "服务异常"))).toBe("服务异常");
    expect(errorMessage(new Error("普通错误"))).toBe("普通错误");
    expect(errorMessage("字符串错误")).toBe("字符串错误");
  });
});

describe("errorLines 按「字段：原因」显示（票 52）", () => {
  it("后端字符串数组原样展示", () => {
    const err = parseErrorBody(
      422,
      "Unprocessable Entity",
      JSON.stringify({
        code: "validation_error",
        message: "参数不合法",
        details: { errors: ["name: 缺少必填项", "page_size: 只接受 25、50、100、200"] },
      }),
    );
    expect(err.errorLines()).toEqual(["name: 缺少必填项", "page_size: 只接受 25、50、100、200"]);
  });

  it("旧后端的对象数组归一成「字段：原因」，不出现 [object Object]", () => {
    const err = parseErrorBody(
      422,
      "Unprocessable Entity",
      JSON.stringify({
        code: "validation_error",
        details: {
          errors: [
            { loc: ["body", "page_size"], msg: "只接受 25、50、100、200", type: "literal_error" },
            { loc: ["body", "name"], msg: "缺少必填项", type: "missing" },
          ],
        },
      }),
    );
    expect(err.errorLines()).toEqual(["page_size: 只接受 25、50、100、200", "name: 缺少必填项"]);
    expect(err.errorLines().join("\n")).not.toContain("[object Object]");
  });

  it("字符串与对象混用、没有字段名时只显示原因", () => {
    const err = parseErrorBody(
      422,
      "Unprocessable Entity",
      JSON.stringify({
        details: { errors: ["name: 缺少必填项", { msg: "整体不合法" }] },
      }),
    );
    expect(err.errorLines()).toEqual(["name: 缺少必填项", "整体不合法"]);
  });

  it("errors 里不成行的项一律忽略", () => {
    const err = parseErrorBody(
      422,
      "Unprocessable Entity",
      JSON.stringify({ details: { errors: [null, "", "  ", 42, { nope: true }] } }),
    );
    expect(err.errorLines()).toEqual([]);
  });
});

describe("409 冲突：最新版本号与修改时间（票 52）", () => {
  const conflict = parseErrorBody(
    409,
    "Conflict",
    JSON.stringify({
      code: "CONFLICT",
      message: "别人已经改过，这次没有生效",
      request_id: "req_01HXYZ",
      details: { latest_version: 7, updated_at_ms: 1710000000000 },
    }),
  );

  it("conflict() 提供最新版本号与修改时间", () => {
    expect(conflict.conflict()).toEqual({ latestVersion: 7, updatedAtMs: 1710000000000 });
    expect(conflictInfo(conflict)).toEqual({ latestVersion: 7, updatedAtMs: 1710000000000 });
    expect(isConflict(conflict)).toBe(true);
  });

  it("非 409 没有冲突信息", () => {
    const err = parseErrorBody(
      422,
      "Unprocessable Entity",
      JSON.stringify({ code: "validation_error" }),
    );
    expect(err.conflict()).toBeNull();
    expect(conflictInfo(err)).toBeNull();
    expect(isConflict(err)).toBe(false);
  });

  it("409 但 details 缺字段时不硬编造版本号", () => {
    const err = parseErrorBody(
      409,
      "Conflict",
      JSON.stringify({ code: "CONFLICT", message: "重名" }),
    );
    expect(err.conflict()).toBeNull();
  });

  it("非 ApiError 输入安全返回 null", () => {
    expect(conflictInfo(new Error("boom"))).toBeNull();
    expect(conflictInfo(undefined)).toBeNull();
  });

  it("conflictNoticeOf 区分版本冲突", () => {
    expect(conflictNoticeOf(conflict)).toEqual({
      kind: "version",
      message: "别人已经改过，这次没有生效",
      latestVersion: 7,
      updatedAtMs: 1710000000000,
    });
  });

  it("conflictNoticeOf 识别重名 409 的 field/value", () => {
    const duplicate = parseErrorBody(
      409,
      "Conflict",
      JSON.stringify({
        code: "CONFLICT",
        message: "模型名称已存在: gpt-4o",
        details: { field: "name", value: "gpt-4o", entity: "公开模型", table: "public_models" },
      }),
    );
    expect(conflictNoticeOf(duplicate)).toEqual({
      kind: "duplicate",
      message: "模型名称已存在: gpt-4o",
      field: "name",
      value: "gpt-4o",
      entity: "公开模型",
    });
  });

  it("conflictNoticeOf 对无 details 的 409 返回 null", () => {
    expect(conflictNoticeOf(new ApiError(409, "CONFLICT", "重名"))).toBeNull();
    expect(conflictNoticeOf(new Error("boom"))).toBeNull();
  });
});
