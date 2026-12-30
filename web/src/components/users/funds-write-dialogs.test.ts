/**
 * w5-d2-f01 / A01：通用调账（正负均可）/充值/批量充值的资金写组件行为（node 环境无 jsdom/RTL，不能装依赖）。
 *
 * 这里用 SSR 渲染真实弹窗组件，只替换没有 DOM 的 Radix 对话框壳与 React Query：
 * React 的 useState/useRef/useEffect 由确定性单元格驱动，便于在多次渲染之间模拟
 * 输入、提交、失败与重开；controlPlane.users 是 vi.fn spy，断言真正传出的第三参键。
 */
import { readFileSync } from "node:fs";

import { createElement, Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state: {
    cursor: number;
    refCursor: number;
    effectCursor: number;
    cells: unknown[];
    refs: Array<{ current: unknown }>;
    effects: Array<{ deps?: unknown[]; cleanup?: (() => void) | void }>;
    pending: Array<{ index: number; effect: () => void | (() => void); deps?: unknown[] }>;
    buttons: Array<Record<string, unknown>>;
    inputs: Record<string, Record<string, unknown>>;
    textareas: Record<string, Record<string, unknown>>;
    dialogContent: Record<string, unknown> | null;
    confirmDialog: Record<string, unknown> | null;
    reset(): void;
    flushEffects(): void;
  } = {
    cursor: 0,
    refCursor: 0,
    effectCursor: 0,
    cells: [],
    refs: [],
    effects: [],
    pending: [],
    buttons: [],
    inputs: {},
    textareas: {},
    dialogContent: null,
    confirmDialog: null,
    reset() {
      for (const item of this.effects) item.cleanup?.();
      this.cursor = 0;
      this.refCursor = 0;
      this.effectCursor = 0;
      this.cells = [];
      this.refs = [];
      this.effects = [];
      this.pending = [];
      this.buttons = [];
      this.inputs = {};
      this.textareas = {};
      this.dialogContent = null;
      this.confirmDialog = null;
    },
    flushEffects() {
      const pending = this.pending;
      this.pending = [];
      for (const item of pending) {
        const previous = this.effects[item.index];
        if (previous?.cleanup) previous.cleanup();
        const cleanup = item.effect();
        this.effects[item.index] = { deps: item.deps, cleanup: cleanup ?? undefined };
      }
    },
  };
  return state;
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState<T>(initial: T | (() => T)) {
      const index = h.cursor++;
      if (!(index in h.cells)) {
        h.cells[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      return [
        h.cells[index] as T,
        (next: T | ((previous: T) => T)) => {
          h.cells[index] =
            typeof next === "function" ? (next as (previous: T) => T)(h.cells[index] as T) : next;
        },
      ];
    },
    useRef<T>(initial: T) {
      const index = h.refCursor++;
      if (!(index in h.refs)) h.refs[index] = { current: initial };
      return h.refs[index] as { current: T };
    },
    useEffect(effect: () => void | (() => void), deps?: unknown[]) {
      const index = h.effectCursor++;
      const previous = h.effects[index];
      const changed =
        previous === undefined ||
        deps === undefined ||
        previous.deps === undefined ||
        deps.length !== previous.deps.length ||
        deps.some((value, at) => !Object.is(value, previous.deps?.[at]));
      if (changed) h.pending.push({ index, effect, deps });
    },
  };
});

vi.mock("@/components/ui/dialog", () => {
  const wrap =
    (slot: string) =>
    ({ children }: { children?: ReactNode }) =>
      createElement("div", { "data-slot": slot }, children);
  return {
    Dialog: ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children),
    DialogContent: (props: { children?: ReactNode } & Record<string, unknown>) => {
      h.dialogContent = props;
      return createElement("div", { "data-slot": "dialog-content" }, props.children as ReactNode);
    },
    DialogHeader: wrap("dialog-header"),
    DialogBody: wrap("dialog-body"),
    DialogFooter: wrap("dialog-footer"),
    DialogTitle: wrap("dialog-title"),
    DialogDescription: wrap("dialog-description"),
  };
});

vi.mock("@/components/ui/input", () => ({
  Input: (props: Record<string, unknown>) => {
    h.inputs[String(props.id)] = props;
    return createElement("input", {
      id: props.id,
      value: props.value as string,
      disabled: props.disabled as boolean | undefined,
      readOnly: true,
    });
  },
}));

vi.mock("@/components/ui/textarea", () => ({
  Textarea: (props: Record<string, unknown>) => {
    h.textareas[String(props.id)] = props;
    return createElement("textarea", {
      id: props.id,
      value: props.value as string,
      disabled: props.disabled as boolean | undefined,
      readOnly: true,
    });
  },
}));

vi.mock("@/components/ui/button", () => ({
  buttonVariants: () => "",
  Button: (props: Record<string, unknown> & { children?: ReactNode }) => {
    h.buttons.push(props);
    const {
      children,
      disabled,
      loading,
      loadingLabel,
      title,
      onClick,
      type,
      variant,
      size,
      ...rest
    } = props;
    void onClick;
    void variant;
    void size;
    const label = loading ? (loadingLabel ?? children) : children;
    return createElement(
      "button",
      {
        type: (type as string | undefined) ?? "button",
        disabled: Boolean(disabled || loading),
        title: title as string | undefined,
        ...rest,
      },
      label as ReactNode,
    );
  },
}));

vi.mock("@/components/ui/confirm-dialog", () => ({
  ConfirmDialog: (props: Record<string, unknown>) => {
    h.confirmDialog = props;
    return null;
  },
}));

const query = vi.hoisted(() => ({
  options: null as { mutationFn: (vars: never) => unknown } | null,
  pending: false,
  error: null as unknown,
  reset: vi.fn(),
  calls: [] as Array<Promise<unknown>>,
  invalidate: vi.fn(async () => undefined),
  mutationFn: null as ((vars: unknown) => unknown) | null,
}));

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    keepPreviousData: {},
    useQuery: () => ({
      data: undefined,
      isError: false,
      isPending: false,
      isFetching: false,
      refetch: vi.fn(),
      error: null,
    }),
    useQueryClient: () => ({ invalidateQueries: query.invalidate }),
    useMutation: (options: { mutationFn: (vars: unknown) => unknown }) => {
      query.options = options;
      query.mutationFn = options.mutationFn;
      return {
        isPending: query.pending,
        error: query.error,
        reset: query.reset,
        mutate: (vars: unknown) => {
          const result = options.mutationFn(vars);
          query.calls.push(Promise.resolve(result));
          return result;
        },
      };
    },
  };
});

import {
  ApiError,
  networkError,
  responseLostError,
  timeoutError,
} from "@/lib/control-plane/errors";
import { saveFailureReason } from "@/lib/save-feedback";

import { BalanceAdjustDialog } from "./balance-adjust-dialog";
import { TopupDialog } from "./topup-dialog";

function render(element: ReturnType<typeof createElement>): string {
  h.cursor = 0;
  h.refCursor = 0;
  h.effectCursor = 0;
  h.buttons = [];
  h.inputs = {};
  h.textareas = {};
  h.dialogContent = null;
  h.confirmDialog = null;
  return renderToStaticMarkup(element);
}

function settle(element: ReturnType<typeof createElement>): string {
  render(element);
  h.flushEffects();
  return render(element);
}

function button(text: string): Record<string, unknown> {
  const found = h.buttons.find((item) => item.children === text);
  if (!found)
    throw new Error(
      "找不到按钮：" + text + "；实际：" + h.buttons.map((b) => String(b.children)).join(" / "),
    );
  return found;
}

function typeInto(id: string, value: string): void {
  const field = h.inputs[id];
  if (!field) throw new Error("找不到输入框：" + id);
  (field.onChange as (event: { target: { value: string } }) => void)({ target: { value } });
}

function typeNote(id: string, value: string): void {
  const field = h.textareas[id];
  if (!field) throw new Error("找不到备注框：" + id);
  (field.onChange as (event: { target: { value: string } }) => void)({ target: { value } });
}

beforeEach(() => {
  h.reset();
  query.pending = false;
  query.error = null;
  query.reset.mockClear();
  query.invalidate.mockClear();
  query.calls = [];
});

afterEach(() => {
  h.reset();
});

function topupProps(overrides: Record<string, unknown> = {}) {
  return {
    userName: "已选 2 位用户 · 每位各加同一金额",
    targetKey: "usr_a,usr_b",
    open: true,
    pending: false,
    submitLocked: false,
    errorText: null as string | null,
    onClose: vi.fn(),
    onSubmit: vi.fn(),
    ...overrides,
  };
}

describe("充值弹窗（单笔/批量共用）：同一轮同键、pending/结果不确定锁定与重开新键", () => {
  it("批量 onSuccess 回调里带出的幂等键稳定，回调值可直接交给 batch；pending/uncertain 禁用并说明原因", () => {
    const props = topupProps();
    settle(createElement(TopupDialog, props));
    typeInto("topup-amount", "100");
    typeNote("topup-note", "批量充值");
    render(createElement(TopupDialog, props));
    (h.dialogContent?.onSubmit as () => void)();
    const firstKey = (props.onSubmit as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]
      ?.idempotencyKey as string;
    expect(props.onSubmit).toHaveBeenCalledWith({
      amountMicro: 100_000_000,
      note: "批量充值",
      idempotencyKey: firstKey,
    });
    expect(firstKey).toBeTruthy();

    // 同轮同内容再次提交：键不变（父组件在未锁时重试或重复回调也只会是同一笔）。
    render(createElement(TopupDialog, props));
    (h.dialogContent?.onSubmit as () => void)();
    expect((props.onSubmit as ReturnType<typeof vi.fn>).mock.calls[1]?.[0]?.idempotencyKey).toBe(
      firstKey,
    );

    // pending：走 Button.loading，原标签占位保宽，禁用并显示进行时文案「正在生效」。
    const pendingProps = topupProps({ pending: true });
    const pendingHtml = render(createElement(TopupDialog, pendingProps));
    const pendingButton = button("确认充值");
    expect(pendingButton.loading).toBe(true);
    expect(pendingButton.loadingLabel).toBe("正在生效");
    expect(pendingButton.disabled).toBe(true);
    expect(pendingHtml).toContain("正在生效");

    // 结果不确定：禁用并写明原因/核对路径；保留已选人数文案与已填金额、备注；不出现「没有生效」。
    const networkProps = topupProps({
      submitLocked: true,
      errorText: saveFailureReason(networkError("无法连接用户平台 API")),
    });
    const lockedHtml = render(createElement(TopupDialog, networkProps));
    expect(lockedHtml).toContain("已选 2 位用户 · 每位各加同一金额");
    expect(lockedHtml).toContain("结果不确定");
    expect(lockedHtml).toContain("请先刷新核对");
    expect(lockedHtml).not.toContain("没有生效");
    const lockedConfirm = button("确认充值");
    expect(lockedConfirm.disabled).toBe(true);
    expect(String(lockedConfirm.title)).toContain("核对");
    expect(String(lockedConfirm["aria-describedby"])).toContain("topup-submit-lock");
    expect(lockedHtml).toContain("topup-submit-lock");
    expect(h.inputs["topup-amount"]?.value).toBe("100");
    expect(h.textareas["topup-note"]?.value).toBe("批量充值");
    expect(h.inputs["topup-amount"]?.disabled).toBe(true);
    expect(h.textareas["topup-note"]?.disabled).toBe(true);
    (h.dialogContent?.onSubmit as () => void)();
    expect(networkProps.onSubmit).not.toHaveBeenCalled();

    // 明确 4xx：不锁，按钮可点，输入可改。
    const invalidProps = topupProps({
      errorText: saveFailureReason(new ApiError(422, "VALIDATION_ERROR", "金额超出上限")),
    });
    const invalidHtml = render(createElement(TopupDialog, invalidProps));
    expect(invalidHtml).toContain("金额超出上限");
    expect(invalidHtml).not.toContain("结果不确定");
    expect(button("确认充值").disabled).toBe(false);
  });

  it("核对后关闭再重开：重置为新一轮并生成新键；下次提交仍带键；单笔充值同构不退化", () => {
    const onClose = vi.fn();
    let props = topupProps({ open: false, onClose });
    render(createElement(TopupDialog, props));
    h.flushEffects();
    props = topupProps({ open: true, onClose });
    settle(createElement(TopupDialog, props));
    typeInto("topup-amount", "100");
    typeNote("topup-note", "批量充值");
    render(createElement(TopupDialog, props));
    (h.dialogContent?.onSubmit as () => void)();
    const firstKey = (props.onSubmit as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]
      ?.idempotencyKey as string;

    // 模拟结果不确定后用户关闭（父组件刷新核对并 reset），随后重新打开：effect 重置金额/备注并换轮次。
    props = topupProps({ open: false, onClose });
    render(createElement(TopupDialog, props));
    h.flushEffects();
    props = topupProps({ open: true, onClose });
    settle(createElement(TopupDialog, props));
    typeInto("topup-amount", "100");
    typeNote("topup-note", "批量充值");
    render(createElement(TopupDialog, props));
    (h.dialogContent?.onSubmit as () => void)();
    const reopened = (props.onSubmit as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(reopened?.amountMicro).toBe(100_000_000);
    expect(reopened?.idempotencyKey).toBeTruthy();
    expect(reopened?.idempotencyKey).not.toBe(firstKey);

    // 单笔充值同样带键、同样的金额/备注同轮键稳定。
    h.reset();
    const single = topupProps({ userName: "李四", targetKey: "usr_2" });
    settle(createElement(TopupDialog, single));
    typeInto("topup-amount", "25");
    typeNote("topup-note", "单笔预充");
    render(createElement(TopupDialog, single));
    (h.dialogContent?.onSubmit as () => void)();
    const singleValue = (single.onSubmit as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(singleValue).toEqual({
      amountMicro: 25_000_000,
      note: "单笔预充",
      idempotencyKey: expect.any(String),
    });
    expect(singleValue.idempotencyKey).not.toBe(firstKey);
  });
});
function adjustProps(overrides: Record<string, unknown> = {}) {
  return {
    userName: "张三",
    targetKey: "usr_3",
    open: true,
    pending: false,
    submitLocked: false,
    errorText: null as string | null,
    onClose: vi.fn(),
    onSubmit: vi.fn(),
    ...overrides,
  };
}

describe("调账弹窗（通用余额调整，正负同一路径）：幂等键、符号校验与不确定锁", () => {
  it("正数调增与负数扣减都经 onSubmit 带符号金额；同轮同内容键稳定、改金额或改符号换新键", () => {
    const props = adjustProps();
    settle(createElement(BalanceAdjustDialog, props));
    typeInto("adjust-delta", "50");
    typeNote("adjust-note", "线下对账纠错");
    const increasedHtml = render(createElement(BalanceAdjustDialog, props));
    expect(increasedHtml).toMatch(
      /class="[^"]*text-success-text[^"]*"[^>]*data-balance-direction="increase"/,
    );
    expect(increasedHtml).toContain('data-balance-direction-icon="increase"');
    expect(increasedHtml).toContain("增加余额");
    expect(increasedHtml).toContain("+$50.00");
    (h.dialogContent?.onSubmit as () => void)();
    const first = (props.onSubmit as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(first).toEqual({
      deltaMicro: 50_000_000,
      note: "线下对账纠错",
      idempotencyKey: expect.any(String),
    });
    expect(first.idempotencyKey).toBeTruthy();

    // 同一轮同内容（明确失败后原地重试）：键不变。
    render(createElement(BalanceAdjustDialog, props));
    (h.dialogContent?.onSubmit as () => void)();
    expect((props.onSubmit as ReturnType<typeof vi.fn>).mock.calls[1]?.[0]).toEqual(first);

    // 正数改为同额度负数：必须先经过扣减确认，确认后仍经同一通用 onSubmit，但符号变了要换新键。
    typeInto("adjust-delta", "-50");
    const decreasedHtml = render(createElement(BalanceAdjustDialog, props));
    expect(decreasedHtml).toMatch(
      /class="[^"]*text-danger-text[^"]*"[^>]*data-balance-direction="decrease"/,
    );
    expect(decreasedHtml).toContain('data-balance-direction-icon="decrease"');
    expect(decreasedHtml).toContain("扣减余额");
    expect(decreasedHtml).toContain("−$50.00");
    (h.dialogContent?.onSubmit as () => void)();
    expect(props.onSubmit).toHaveBeenCalledTimes(2);
    render(createElement(BalanceAdjustDialog, props));
    expect(h.confirmDialog?.open).toBe(true);
    expect(h.confirmDialog?.title).toBe("扣减余额？");
    expect(String(h.confirmDialog?.description)).toContain("反向调整冲正");
    (h.confirmDialog?.onConfirm as () => void)();
    (h.confirmDialog?.onOpenChange as (open: boolean) => void)(false);
    expect(props.onSubmit).toHaveBeenCalledTimes(3);
    const decreased = (props.onSubmit as ReturnType<typeof vi.fn>).mock.calls[2]?.[0];
    expect(decreased).toEqual({
      deltaMicro: -50_000_000,
      note: "线下对账纠错",
      idempotencyKey: expect.any(String),
    });
    expect(decreased.idempotencyKey).not.toBe(first.idempotencyKey);

    // 正数入账不需要二次确认；改变金额即换新键。
    typeInto("adjust-delta", "60");
    render(createElement(BalanceAdjustDialog, props));
    (h.dialogContent?.onSubmit as () => void)();
    expect(props.onSubmit).toHaveBeenCalledTimes(4);
    expect(h.confirmDialog?.open).toBe(false);
    const changed = (props.onSubmit as ReturnType<typeof vi.fn>).mock.calls[3]?.[0];
    expect(changed?.deltaMicro).toBe(60_000_000);
    expect(changed?.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(changed?.idempotencyKey).not.toBe(decreased.idempotencyKey);
  });

  it("0 或非法金额不提交：确认按钮禁用并就地写明有效带符号金额要求", () => {
    const props = adjustProps();
    settle(createElement(BalanceAdjustDialog, props));
    typeInto("adjust-delta", "0");
    render(createElement(BalanceAdjustDialog, props));
    expect(button("确认调整").disabled).toBe(true);
    (h.dialogContent?.onSubmit as () => void)();
    const zeroHtml = render(createElement(BalanceAdjustDialog, props));
    expect(zeroHtml).toContain("不为 0");
    expect(zeroHtml).not.toContain("data-balance-direction=");
    expect(zeroHtml).toContain("adjust-delta-error");
    expect(String(button("确认调整").title)).toContain("不为 0");
    expect(String(button("确认调整").title)).toContain("带符号");
    expect(props.onSubmit).not.toHaveBeenCalled();

    typeInto("adjust-delta", "-");
    render(createElement(BalanceAdjustDialog, props));
    expect(button("确认调整").disabled).toBe(true);
    expect(render(createElement(BalanceAdjustDialog, props))).toContain("请输入有效的带符号金额");
    expect(h.confirmDialog?.open).toBe(false);
    (h.dialogContent?.onSubmit as () => void)();
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it.each([
    ["timeout", () => timeoutError("/api/v1/users/usr_3/balance/adjust", 180_000)],
    ["network_error", () => networkError("无法连接用户平台 API")],
    ["response_lost", () => responseLostError("/api/v1/users/usr_3/balance/adjust")],
  ])(
    "%s：结果不确定时 submitLocked 禁用确认、保留带符号金额/备注并显示刷新核对原因，硬点也不重提",
    (_name, makeError) => {
      const props = adjustProps();
      settle(createElement(BalanceAdjustDialog, props));
      typeInto("adjust-delta", "-50");
      typeNote("adjust-note", "线下对账扣减");
      render(createElement(BalanceAdjustDialog, props));
      const locked = {
        ...props,
        submitLocked: true,
        errorText: saveFailureReason(makeError()),
      };
      const html = render(createElement(BalanceAdjustDialog, locked));
      expect(html).toContain("结果不确定");
      expect(html).toContain("请先刷新核对");
      expect(html).not.toContain("没有生效");
      const confirm = button("确认调整");
      expect(confirm.disabled).toBe(true);
      expect(String(confirm.title)).toContain("核对");
      expect(String(confirm["aria-describedby"])).toContain("adjust-submit-lock");
      expect(html).toContain("adjust-submit-lock");
      expect(h.inputs["adjust-delta"]?.value).toBe("-50");
      expect(h.textareas["adjust-note"]?.value).toBe("线下对账扣减");
      expect(h.inputs["adjust-delta"]?.disabled).toBe(true);
      (h.dialogContent?.onSubmit as () => void)();
      expect(props.onSubmit).not.toHaveBeenCalled();
      expect(h.confirmDialog?.open).toBe(false);
    },
  );
});

describe("A01 移除专用退款：账本只读历史展示，资金写只保留通用调账/充值/批量充值", () => {
  const ledgerSource = readFileSync(new URL("./ledger-drawer.tsx", import.meta.url), "utf8");
  const panelSource = readFileSync(new URL("./users-panel.tsx", import.meta.url), "utf8");
  it("账本抽屉不再导出/渲染退款弹窗、退款轮次、退款入口或退款请求", () => {
    expect(ledgerSource).not.toMatch(
      /RefundDialog|submitRefund|canRefund|refundOpen|refundRound|确认退款|退款中|退款弹窗|退款入口/,
    );
    expect(ledgerSource).not.toMatch(/<Button[^>]*>\s*退款\s*<\/Button>/);
    expect(ledgerSource).toContain("历史退款仅只读展示");
  });
  it("批量充值弹窗把选中集合键传入、批量动作经 submitUserBatch 带键，通用调账也用统一不确定判定", () => {
    expect(panelSource).toContain("targetKey={batchFundsTarget(selected)}");
    expect(panelSource).toContain("submitUserBatch(controlPlane.users, selected, vars)");
    expect(panelSource).toContain("submitLocked={isUncertainWriteError(batchAction.error)}");
    expect(panelSource).toContain("submitLocked={isUncertainWriteError(topup.error)}");
    expect(panelSource).toContain("submitLocked={isUncertainWriteError(adjust.error)}");
    expect(panelSource).not.toContain("isTimeoutError");
    expect(panelSource).toContain("if (!canCredit || adjustUser === null) return;");
  });
});

describe("F32：资金写成功才失效缓存，失败不清上一次成功数据", () => {
  it("单笔充值、通用调账（正负）、批量充资与快捷充值都在成功边界失效缓存；批量快照提交时的选中用户", () => {
    const panelSource = readFileSync(new URL("./users-panel.tsx", import.meta.url), "utf8");
    const quickStartSource = readFileSync(
      new URL("../../pages/quick-start.tsx", import.meta.url),
      "utf8",
    );
    const topupBlock = panelSource.slice(
      panelSource.indexOf("const topup = useMutation"),
      panelSource.indexOf("const adjust = useMutation"),
    );
    const adjustBlock = panelSource.slice(
      panelSource.indexOf("const adjust = useMutation"),
      panelSource.indexOf("const deleteUser = useMutation"),
    );
    const batchBlock = panelSource.slice(
      panelSource.indexOf("const batchAction = useMutation"),
      panelSource.indexOf("const batchDelete = useMutation"),
    );
    for (const block of [topupBlock, adjustBlock]) {
      const success = block.slice(block.indexOf("onSuccess:"), block.indexOf("onError:"));
      const error = block.slice(block.indexOf("onError:"));
      expect(success).toContain("invalidateFundsCaches(queryClient, [vars.userId])");
      expect(error).not.toContain("invalidate");
    }
    const batchSuccess = batchBlock.slice(
      batchBlock.indexOf("onSuccess:"),
      batchBlock.indexOf("onError:"),
    );
    expect(batchSuccess).toContain('if (vars.action === "topup")');
    expect(batchSuccess).toContain(
      "invalidateFundsCaches(queryClient, vars.userIds ?? Array.from(selected))",
    );
    expect(batchBlock.slice(batchBlock.indexOf("onError:"))).not.toContain("invalidate");
    expect(panelSource).toContain("const userIds = Array.from(selected);");
    expect(panelSource).toMatch(/batchAction\.mutate\(\{\s*action: "topup"[\s\S]{0,220}userIds,/);
    // 调账的 mutationFn 与 onSubmit 都有 billing:credit 提交守卫（不只隐藏入口）。
    expect(adjustBlock).toContain("if (!canCredit)");
    expect(adjustBlock).toContain("当前账号没有授信权限（billing:credit），不能执行调账");

    // 快速上手页的自助充值也是独立资金写入口：成功后失效本人账本与同一组缓存。
    const quickStartTopup = quickStartSource.slice(
      quickStartSource.indexOf("const topup = useMutation"),
      quickStartSource.indexOf("return (", quickStartSource.indexOf("const topup = useMutation")),
    );
    expect(quickStartTopup).toMatch(
      /onSuccess:[\s\S]*?invalidateFundsCaches\(queryClient, \[me\?\.id \?\? ""\]\)/,
    );
    expect(quickStartTopup).not.toMatch(/onError:[\s\S]*invalidateFundsCaches/);
  });
});
