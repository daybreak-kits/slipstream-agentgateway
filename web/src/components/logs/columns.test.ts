import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DataTable } from "@/components/data-table";
import type { LogRow } from "@/components/logs/types";
import { buildLogColumns } from "@/components/logs/columns";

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
  // 票 175 的契约新增字段：失败请求的上游响应内容（成功行为空串）。
  upstream_error_body: "",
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
  onOpen: () => undefined,
  canCost: true,
  canSpend: true,
};

/** 页面默认收进列设置的次要列（与 pages/logs.tsx 保持一致）。 */
const DEFAULT_HIDDEN = ["key", "tokens", "throughput"];

function columns() {
  return buildLogColumns(SPEC);
}

/** 只渲染某一列的单元格（表格其余列与页面无关）。 */
function renderCell(id: string, overrides: Partial<LogRow> = {}): string {
  const column = columns().find((item) => item.key === id);
  if (!column) throw new Error("列 " + id + " 不存在");
  return renderToStaticMarkup(
    createElement(Fragment, null, column.cell({ ...ROW, ...overrides })),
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

function renderTable(hidden: string[] = DEFAULT_HIDDEN): string {
  const Table = DataTable<LogRow>;
  return renderToStaticMarkup(
    createElement(Table, {
      columns: columns(),
      data: [ROW],
      storageKey: "slipstream.cols.logs",
      defaultHidden: hidden,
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

describe("日志表格列（W11 票 79 / W13 票 102）", () => {
  it("列顺序按交底 9.2：日期时间、模型、用户、耗时、费用、操作，且登记列设置标签", () => {
    expect(columns().find((column) => column.key === "throughput")?.label).toBe("输出速度");
    expect(columns().map((column) => column.key)).toEqual([
      "datetime",
      "model",
      "user",
      "key",
      "tokens",
      "throughput",
      "duration",
      "money",
      "actions",
    ]);
  });

  it("标识列（日期时间）在最左并用 identifier 标记（不冻结），宽度走 token 档", () => {
    const datetime = columns().find((column) => column.key === "datetime");
    expect(datetime).toMatchObject({ identifier: true, width: "11rem" });
  });

  it("输出速度按 42.3 t/s 显示，无值回占位符", () => {
    expect(renderCell("throughput")).toContain("42.3 t/s");
    const empty = renderCell("throughput", { throughput_tps: null });
    expect(empty).not.toContain("t/s");
    expect(empty).toContain(">-<");
  });

  it("词元列读后端下发的 cache_ratio（与详情抽屉同源），无缓存才写「无缓存」", () => {
    // 行字段给 12.5；若前端还按 input/cache 自算会得到 6.3（1/16）。列必须读后端值。
    const html = renderCell("tokens", {
      input_tokens: 16,
      cache_read_tokens: 1,
      cache_write_tokens: 0,
      cache_ratio: 12.5,
    });
    expect(html).toContain("比例 12.5%");
    expect(html).not.toContain("比例 6.3%");

    const noCache = renderCell("tokens", { cache_ratio: null });
    expect(noCache).toContain("无缓存");
  });

  it("单笔金额按精确口径显示，整分金额不带末尾零", () => {
    const html = renderCell("money");
    // 花费 13450 micro 不能被舍成 $0.01；成本 10000 micro 也不显示成 $0.010000。
    expect(html).toContain("$0.01345");
    expect(html).toContain("本 $0.01");
  });
});

describe("状态列的结果分类（ADR-053 / W13 票 102）", () => {
  it("状态码 0 且归为超时：显示分类名", () => {
    const html = renderCell("datetime", { http_status: 0, result_kind: "timeout" });
    expect(html).toContain("超时");
    expect(html).toContain('data-slot="log-status"');
  });

  it("状态码 0 且未归类：显示「未归类」", () => {
    const html = renderCell("datetime", { http_status: 0, result_kind: "" });
    expect(html).toContain("未归类");
  });

  it("状态码非 0 且分类非空：状态码后跟分类徽章（最终成功但过程失败也看得见）", () => {
    const html = renderCell("datetime", { http_status: 200, result_kind: "upstream_error" });
    expect(html).toContain("200");
    expect(html).toContain("上游错误");
    const failed = renderCell("datetime", { http_status: 503, result_kind: "timeout" });
    expect(failed).toContain("503");
    expect(failed).toContain("超时");
  });

  it("客户端断开显示分类名，不叫「客户断联」", () => {
    const html = renderCell("datetime", { http_status: 0, result_kind: "client_abort" });
    expect(html).toContain("客户端断开");
    expect(html).not.toContain("客户断联");
  });
});

describe("长标识符列宽自适应（W16 票 161）", () => {
  // 标识符按内容自适应：不再用单元格级 max-width + truncate 把值截掉；
  // 上限只留一个足够宽的边界（max-w-60），超长按规范 3.4 断行并保留 title。
  const LONG_ID = "userc6bd8be6865a4e2f9a1c3b7d0e";
  const LONG_NAME = "qianxin-platform-operator";
  const LONG_KEY = "qianxin-platform-production-key";

  it("用户列：用户名与用户 ID 不再截断，完整值、hover-info 看全与宽度上限同时在线", () => {
    const html = renderCell("user", { user_name: LONG_NAME, user_id: LONG_ID });
    // 完整值留在 DOM 里（复制取到的是原值）。
    expect(html).toContain(LONG_NAME);
    expect(html).toContain(LONG_ID);
    // 窄屏这一列会被上限截断（裁定 §3.3），看全走 hover-info 原语（悬停 / 触屏轻点），
    // 不再用原生 title——触屏与键盘读不到原生 title。
    expect(html).toContain('data-hover-info="trigger"');
    expect(html).toContain('aria-label="用户 ' + LONG_NAME + "（" + LONG_ID + '）"');
    // 截断硬上限已去掉：不允许 truncate / max-w-30 这类视觉裁切。
    expect(html).not.toContain("truncate");
    expect(html).not.toContain("max-w-30");
    // 去截断后仍有上限，且长 ID 按 3.4 断行（break-all），不撑破表格。
    expect(html).toContain("max-w-60");
    expect(html).toContain("break-all");
  });

  it("密钥列：同样去截断、保留上限与 title", () => {
    const html = renderCell("key", { api_key_label: LONG_KEY });
    expect(html).toContain(LONG_KEY);
    expect(html).toContain('title="' + LONG_KEY + '"');
    expect(html).not.toContain("truncate");
    expect(html).not.toContain("max-w-35");
    expect(html).toContain("max-w-60");
  });
});

/**
 * 票 209：入口门槛是「有尝试记录 且 尝试次数大于 1」。尝试等于 1 时完全不显示
 * （图标与次数统计都不渲染）。票 175 的「单次失败也要从列表行看上游响应」随 2026-12-18
 * 裁定撤销；抽屉那一路（路由链与上游响应块）保留，单次失败仍能从详情抽屉看到上游响应正文。
 */
describe("尝试入口只在有尝试记录且次数大于 1 时出现（票 209）", () => {
  /** 模型格里的路由链 popover 走 useQuery，SSR 渲染要补 QueryClientProvider。 */
  function renderModelCell(overrides: Partial<LogRow>): string {
    const column = columns().find((item) => item.key === "model");
    if (!column) throw new Error("模型列不存在");
    return renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        column.cell({ ...ROW, ...overrides }),
      ),
    );
  }

  it("尝试 1 次的行不渲染入口", () => {
    const html = renderModelCell({
      attempts_count: 1,
      has_attempts: true,
      http_status: 502,
      upstream_error_body: "upstream said no",
    });
    expect(html).not.toContain("log-attempts-trigger");
    expect(html).not.toContain("尝试 1 次");
  });

  it("没有尝试记录的行不渲染入口", () => {
    const html = renderModelCell({ attempts_count: 0, has_attempts: false });
    expect(html).not.toContain("log-attempts-trigger");
  });

  it("尝试超过 1 次的行行为不变：入口与次数统计照常", () => {
    const html = renderModelCell({ attempts_count: 2, has_attempts: true });
    expect(html).toContain("log-attempts-trigger");
    expect(html).toContain("尝试 2 次");
    expect(html).toContain("查看 2 次尝试的路由链");
  });
});

describe("默认露出 6 列，次要列收进列设置（规范 6.7 / W13 票 102）", () => {
  beforeEach(() => {
    stubLocalStorage({});
  });

  it("默认可见列：日期时间、模型、用户、费用、耗时、操作", () => {
    const html = renderTable();
    expect(html).toContain("日期时间");
    expect(html).toContain("模型");
    expect(html).toContain("用户");
    expect(html).toContain("费用");
    expect(html).toContain("耗时");
    expect(html).toContain("查看详情");
    // 次要列默认收进列设置菜单，不在表格里。
    expect(html).not.toContain("输出速度");
    expect(html).not.toContain("密钥");
    expect(html).not.toContain("词元");
  });

  it("列设置里勾回后重新渲染（偏好优先于默认隐藏）", () => {
    // 空数组 = 用户把默认隐藏的列全部勾回来了。
    stubLocalStorage({ "slipstream.cols.logs.v2": JSON.stringify([]) });
    expect(renderTable()).toContain("输出速度");
  });

  it("被列设置隐藏的列不再渲染", () => {
    stubLocalStorage({ "slipstream.cols.logs.v2": JSON.stringify(["throughput"]) });
    expect(renderTable()).not.toContain("输出速度");
  });
});

describe("行操作在窄屏收成图标（规范 7.11 / 14.2，票 163）", () => {
  it("操作列走 ui/action-button：文字在 lg 以下收起，可访问名点名到具体那一行", () => {
    const html = renderCell("actions");
    // 可访问名：收成图标后读屏与自动化仍能点到具体行（规范 7.2 / 15.4）。
    expect(html).toContain('aria-label="查看 evt_1 详情"');
    const label = html.match(/<span class="([^"]*)">详情<\/span>/);
    expect(label, "文字仍留在 DOM 里，只由断点决定是否可见").not.toBeNull();
    expect(label?.[1]).toContain("hidden");
    expect(label?.[1]).toContain("lg:inline");
    // 640 至 1023 那一档也要收（票 163 的缺口），所以不能是 sm 档的字面量。
    expect(label?.[1]).not.toContain("sm:inline");
  });
});

describe("窄屏不塌列（W16 票 176 复核）", () => {
  // auto 布局下用户列会塌到 42px，16 字的 ID 逐字换行，375 与 768 每行 377px（50 行 19030px）。
  // 给列一个声明下限（列定义上的 width），让 ID 两行内读完；宽屏仍按内容自适应。
  it("用户列有声明宽度下限，窄屏不会被压成逐字换行", () => {
    const column = columns().find((item) => item.key === "user");
    expect(column?.width, "用户列缺少声明宽度，窄屏会被压成 min-content").toBe("7rem");
  });
});
