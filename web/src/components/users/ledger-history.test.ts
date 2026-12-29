import { createElement, Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LedgerEntryOut } from "@/generated/contract";
import { KIND_LABEL, LEDGER_KINDS, ledgerKindLabel } from "@/components/governance/ledger-meta";

const ledgerState = vi.hoisted(() => ({
  entries: [] as LedgerEntryOut[],
}));

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    keepPreviousData: {},
    useQuery: () => ({
      data: {
        items: ledgerState.entries,
        total: ledgerState.entries.length,
        total_capped: false,
      },
      isError: false,
      isPending: false,
      isFetching: false,
      refetch: vi.fn(),
      error: null,
    }),
  };
});

vi.mock("@/lib/control-plane", () => ({
  controlPlane: {
    users: {
      ledger: () => Promise.resolve({ items: ledgerState.entries }),
    },
  },
}));

vi.mock("@/components/ui/sheet", () => {
  const wrap =
    (slot: string) =>
    ({ children }: { children?: ReactNode }) =>
      createElement("div", { "data-slot": slot }, children);
  return {
    Sheet: ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children),
    SheetContent: wrap("sheet-content"),
    SheetHeader: wrap("sheet-header"),
    SheetTitle: wrap("sheet-title"),
    SheetDescription: wrap("sheet-description"),
  };
});

vi.mock("@/components/ui/select", () => ({
  Select: ({ children, value }: { children?: ReactNode; value?: string }) =>
    createElement("div", { "data-value": value }, children),
  SelectTrigger: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  SelectValue: ({ placeholder }: { placeholder?: string }) =>
    createElement("span", null, placeholder),
  SelectContent: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  SelectItem: ({ children, value }: { children?: ReactNode; value?: string }) =>
    createElement("div", { "data-value": value }, children),
}));

import { LedgerDrawer } from "./ledger-drawer";

function entry(overrides: Partial<LedgerEntryOut>): LedgerEntryOut {
  return {
    id: "led_1",
    user_id: "usr_1",
    kind: "adjust",
    delta_micro: 5_000_000,
    balance_after_micro: 12_000_000,
    currency: "USD",
    source_currency: "USD",
    fx_missing: false,
    ref_type: "",
    ref_id: null,
    note: "",
    created_by: "admin",
    created_at_ms: 1_700_000_000_000,
    ...overrides,
  };
}

afterEach(() => {
  ledgerState.entries = [];
  vi.clearAllMocks();
});

describe("A01 账本历史兼容：旧 refund 行只读展示、可筛选，不再有退款操作入口", () => {
  it("既有 kind=refund 行照常渲染为「历史退款（只读）」，与新 adjust 行共用同一本只读流水", () => {
    ledgerState.entries = [
      entry({
        id: "led_refund_history",
        kind: "refund",
        delta_micro: 5_000_000,
        balance_after_micro: 12_000_000,
        note: "调用失败退还",
        created_by: "ops_old",
      }),
      entry({
        id: "led_adjust_new",
        kind: "adjust",
        delta_micro: -2_000_000,
        balance_after_micro: 10_000_000,
        note: "线下对账扣减",
        created_by: "admin",
      }),
    ];
    const html = renderToStaticMarkup(
      createElement(LedgerDrawer, { userId: "usr_1", userName: "张三", onClose: vi.fn() }),
    );
    expect(html).toContain("余额流水 · 张三");
    expect(html).toContain("历史退款（只读）");
    expect(html).toContain("调用失败退还");
    expect(html).toContain("ops_old");
    expect(html).toContain("调整");
    expect(html).toContain("线下对账扣减");
    expect(html).toContain("历史退款仅只读展示");
    // 金额方向：正增成功绿+上行图标，扣减危险红+下行图标；符号、图标、文字标签同时编码。
    expect(html).toMatch(
      /class="[^"]*text-success-text[^"]*"[^>]*data-balance-direction="increase"/,
    );
    expect(html).toContain('data-balance-direction-icon="increase"');
    expect(html).toContain('title="增加余额"');
    expect(html).toMatch(
      /class="[^"]*text-danger-text[^"]*"[^>]*data-balance-direction="decrease"/,
    );
    expect(html).toContain('data-balance-direction-icon="decrease"');
    expect(html).toContain('title="扣减余额"');
    // 不渲染任何专用退款操作：没有单独的「退款」按钮/弹窗标题/确认退款文案。
    expect(html).not.toMatch(/>\s*退款\s*</);
    expect(html).not.toContain("确认退款");
    expect(html).not.toContain("退款 ·");
    expect(html).not.toContain("refund-amount");
    expect(html).not.toContain("refund-note");
  });

  it("类型词表保留 refund 仅用于历史筛选/标识，新写入语义只有通用 adjust", () => {
    expect(KIND_LABEL.refund).toBe("历史退款（只读）");
    expect(ledgerKindLabel("refund")).toBe("历史退款（只读）");
    expect(ledgerKindLabel("adjust")).toBe("调整");
    expect(LEDGER_KINDS).toContain("refund");
    expect(LEDGER_KINDS).toContain("adjust");
    expect(KIND_LABEL.adjust).not.toContain("退款");
  });
});
