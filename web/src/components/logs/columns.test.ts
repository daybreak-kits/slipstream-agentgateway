import { createElement, Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DataTable } from "@/components/data-table";
import { DEFAULT_LOG_SORT } from "@/components/logs/query";
import type { LogRow } from "@/components/logs/types";
import { LOG_COLUMN_LABELS, buildLogColumns } from "@/pages/logs";

/** 一行金额非整分的日志：charge 13450 micro（$0.01345）、cost 10000 micro（$0.01）。 */
const ROW: LogRow = {
  event_id: "evt_1",
  correlation_key: "req_1",
  started_at_ms: 1_700_000_000_000,
  completed_at_ms: 1_700_000_001_000,
  duration_ms: 1_000,
  time_to_first_token_ms: 200,
  http_status: 200,
  // 票 101 的契约新增字段：空串表示「不归类」（api/src/l05_service/log_result.py 的 RESULT_KINDS）。
  result_kind: "",
  public_model: "glm-5.3",
  requested_model: "glm-5.3",
  request_upstream_model: "glm-5.3",
  upstream_model: "glm-5.3",
  upstream_model_id: "up_1",
  target_priority: 1,
  provider: "up_1",
  user_id: "user_1",
  user_name: "张三",
  api_key_id: "key_1",
  api_key_label: "默认密钥",
  input_tokens: 10,
  output_tokens: 20,
  total_tokens: 30,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  cache_ratio: null,
  throughput_tps: 42.3,
  is_stream: true,
  has_error: false,
  has_payload: true,
  error: "",
  attempts_count: 1,
  has_attempts: false,
  last_failure_status: null,
  last_failure_error_type: "",
  last_failure_error_message: "",
  cost_micro: 10_000,
  margin_micro: 3_450,
  charge_micro: 13_450,
  currency: "USD",
  estimate: false,
};

const SPEC = {
  mode: "local" as const,
  sort: DEFAULT_LOG_SORT,
  onSort: () => undefined,
  onOpen: () => undefined,
  canCost: true,
  canSpend: true,
};

function columns() {
  return buildLogColumns(SPEC);
}

/** 只渲染某一列的单元格（表格其余列与页面无关）。 */
function renderCell(id: string, overrides: Partial<LogRow> = {}): string {
  const column = columns().find((item) => item.id === id);
  if (!column) throw new Error("列 " + id + " 不存在");
  const template = column.cell;
  if (typeof template !== "function") throw new Error("列 " + id + " 没有自定义单元格");
  const render = template as unknown as (ctx: { row: { original: LogRow } }) => ReactNode;
  return renderToStaticMarkup(
    createElement(Fragment, null, render({ row: { original: { ...ROW, ...overrides } } })),
  );
}

/** node 环境没有 localStorage：用内存桩验证「隐藏列偏好」是否被尊重。 */
function stubLocalStorage(init: Record<string, string>): void {
  const store = new Map(Object.entries(init));
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    },
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "localStorage");
});

describe("日志表格列（W11 票 79）", () => {
  it("数值列顺序是费用、词元、输出速度、耗时，并登记列设置标签", () => {
    expect(LOG_COLUMN_LABELS.throughput).toBe("输出速度");
    expect(columns().map((column) => column.id)).toEqual([
      "datetime",
      "model",
      "user",
      "key",
      "money",
      "tokens",
      "throughput",
      "duration",
      "actions",
    ]);
  });

  it("输出速度按 42.3 t/s 显示，无值回占位符", () => {
    expect(renderCell("throughput")).toContain("42.3 t/s");
    const empty = renderCell("throughput", { throughput_tps: null });
    expect(empty).not.toContain("t/s");
    expect(empty).toContain(">-<");
  });

  it("单笔金额按精确口径显示，整分金额不带末尾零", () => {
    const html = renderCell("money");
    // 花费 13450 micro 不能被舍成 $0.01；成本 10000 micro 也不显示成 $0.010000。
    expect(html).toContain("$0.01345");
    expect(html).toContain("本 $0.01");
  });
});

describe("输出速度列可隐藏并记住偏好（W11 票 79）", () => {
  beforeEach(() => {
    stubLocalStorage({});
  });

  function renderTable(): string {
    const Table = DataTable<LogRow>;
    return renderToStaticMarkup(
      createElement(Table, {
        columns: columns(),
        data: [ROW],
        storageKey: "slipstream.cols.logs",
        columnLabels: LOG_COLUMN_LABELS,
        paging: {
          mode: "server" as const,
          offset: 0,
          pageSize: 25,
          total: 1,
          onOffsetChange: () => undefined,
          onPageSizeChange: () => undefined,
        },
      }),
    );
  }

  it("默认可见", () => {
    expect(renderTable()).toContain("输出速度");
  });

  it("被列设置隐藏后不再渲染", () => {
    // W13 票 92：列设置存储键升到 v2（默认列变化后旧键不再沿用），这里跟着用当前键。
    stubLocalStorage({ "slipstream.cols.logs.v2": JSON.stringify(["throughput"]) });
    expect(renderTable()).not.toContain("输出速度");
  });
});
