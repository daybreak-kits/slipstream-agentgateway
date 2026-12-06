import { describe, expect, it } from "vitest";

import { SELECT_ALL_VALUE } from "@/lib/select-sentinels";

import {
  applyLogQuickFilter,
  buildLogQuery,
  createDefaultLogFilters,
  draftToFilterValues,
  filterValuesToDraft,
  HTTP_STATUS_OPTIONS,
  LOG_FILTER_DEFAULTS,
  RESULT_STATUS_OPTIONS,
  STATUS_ALL_OPTION,
  STATUS_GROUPS,
  STATUS_OPTIONS,
  validateLogQuery,
} from "./query";

describe("状态筛选选项（W13 票 102：分组下拉）", () => {
  it("首项是「全部状态」，不再把筛选说成只有响应状态", () => {
    expect(STATUS_ALL_OPTION.value).toBe(SELECT_ALL_VALUE);
    expect(STATUS_ALL_OPTION.label).toBe("全部状态");
    expect(STATUS_OPTIONS[0]).toEqual(STATUS_ALL_OPTION);
  });

  it("下拉分「响应状态」「结果分类」两组，顺序稳定", () => {
    expect(STATUS_GROUPS.map((group) => group.label)).toEqual(["响应状态", "结果分类"]);
    expect(HTTP_STATUS_OPTIONS.map((option) => option.label)).toEqual([
      "全部错误",
      "全部成功",
      "2XX 成功",
      "4XX 客户端错误",
      "5XX 服务端错误",
    ]);
    expect(RESULT_STATUS_OPTIONS.map((option) => option.label)).toEqual([
      "超时",
      "客户端断开",
      "上游错误",
    ]);
  });

  it("拍平后的全部选项保持「首项 + 两组」的顺序", () => {
    expect(STATUS_OPTIONS.map((option) => option.label)).toEqual([
      "全部状态",
      "全部错误",
      "全部成功",
      "2XX 成功",
      "4XX 客户端错误",
      "5XX 服务端错误",
      "超时",
      "客户端断开",
      "上游错误",
    ]);
  });
});

describe("结果分类筛进查询语法（W13 票 102）", () => {
  it("三类分类走 result: token，且不算 has_error", () => {
    for (const [status, token] of [
      ["timeout", "result:timeout"],
      ["client_abort", "result:client_abort"],
      ["upstream_error", "result:upstream_error"],
    ] as const) {
      const built = buildLogQuery({ ...createDefaultLogFilters(), status });
      expect(built.query).toBe(token);
      expect(built.hasError).toBeUndefined();
      expect(built.error).toBeNull();
    }
  });

  it("「全部错误」仍走 has_error=true（三类分类都算进全部错误）", () => {
    const built = buildLogQuery({ ...createDefaultLogFilters(), status: "error" });
    expect(built.hasError).toBe(true);
    expect(built.query).toBe("");
  });

  it("非法 result: 值在本地就给出可读错误", () => {
    expect(validateLogQuery("result:boom")).toBe(
      "result: 只接受 timeout、client_abort 或 upstream_error",
    );
    expect(validateLogQuery("result:timeout")).toBeNull();
  });
});

describe("URL 筛选状态往返（W13 票 102）", () => {
  it("默认值：时间窗今天、状态全部、其余为空", () => {
    expect(LOG_FILTER_DEFAULTS).toEqual({
      window: "today",
      from: "",
      to: "",
      model: "",
      upstream: "",
      user: "",
      status: SELECT_ALL_VALUE,
      keyword: "",
    });
    expect(filterValuesToDraft(LOG_FILTER_DEFAULTS)).toEqual(createDefaultLogFilters());
  });

  it("预设时间窗与筛选项原样往返", () => {
    const draft = {
      ...createDefaultLogFilters(),
      window: { kind: "range" as const, value: "7d" as const },
      model: "glm-5.3",
      status: "timeout" as const,
      keyword: "cache>30",
    };
    const values = draftToFilterValues(draft);
    expect(values.window).toBe("7d");
    expect(values.from).toBe("");
    expect(values.status).toBe("timeout");
    expect(filterValuesToDraft(values)).toEqual(draft);
  });

  it("自定义时间窗写毫秒，非法 from/to 回落今天", () => {
    const draft = {
      ...createDefaultLogFilters(),
      window: { kind: "custom" as const, fromMs: 1_700_000_000_000, toMs: 1_700_100_000_000 },
    };
    const values = draftToFilterValues(draft);
    expect(values.window).toBe("custom");
    expect(values.from).toBe("1700000000000");
    expect(values.to).toBe("1700100000000");
    expect(filterValuesToDraft(values)).toEqual(draft);
    expect(filterValuesToDraft({ ...values, to: "" })).toEqual(createDefaultLogFilters());
  });
});

describe("日志常用筛选（票 53）", () => {
  it("「失败请求」把状态切到 has_error=true，其他字段不动", () => {
    const draft = { ...createDefaultLogFilters(), keyword: "model:glm", model: "glm-5.3" };
    const next = applyLogQuickFilter(draft, "failed");
    expect(next.status).toBe("error");
    expect(next.keyword).toBe("model:glm");
    expect(next.model).toBe("glm-5.3");
    expect(draft.status).not.toBe("error");
  });
});
