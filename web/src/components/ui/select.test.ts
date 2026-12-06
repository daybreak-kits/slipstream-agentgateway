import { describe, expect, it } from "vitest";

import {
  SELECT_OPTION_EMPTY_REASON,
  SelectOptions,
  selectOptionAccessibleName,
  type SelectOptionItem,
} from "./select";

/**
 * W13 票 103 / 红线 6：筛选下拉的命中数在 ItemText 之外，读屏默认读不到；
 * 这里守住两条公共契约：无障碍名带「名称（N）」，0 条命中的禁用项带可读原因。
 * 真正的无障碍树行为由 ops/checks/acceptance/w13_t103_filter_counts.mjs 在浏览器里验收
 * （node 环境没有 DOM，Radix 的弹出层在 SSR 里不渲染选项）。
 */
function propsOf(option: SelectOptionItem): Record<string, unknown> {
  const [element] = SelectOptions({ options: [option] });
  if (!element) throw new Error("SelectOptions 没有返回选项元素");
  return element.props as Record<string, unknown>;
}

describe("选项无障碍名（W13 票 103 / 红线 6）", () => {
  it("命中数并进名称：读屏听到「名称（N）」与视觉一致", () => {
    expect(selectOptionAccessibleName("全部状态", 3)).toBe("全部状态（3）");
    expect(selectOptionAccessibleName("超时", 0)).toBe("超时（0）");
  });

  it("拿不到计数时不编数字", () => {
    expect(selectOptionAccessibleName("全部状态")).toBe("全部状态");
  });
});

describe("SelectOptions：计数、禁用与禁用原因接线（W13 票 103 / 红线 6）", () => {
  it("带计数的选项把名称与计数交给原语", () => {
    const all = propsOf({ value: "all", label: "全部状态", count: 3 });
    expect(all.label).toBe("全部状态");
    expect(all.count).toBe(3);
    expect(all.disabled).toBe(false);
    expect(all.disabledReason).toBeUndefined();
  });

  it("0 条命中时禁用，并给出可读原因", () => {
    const timeout = propsOf({ value: "timeout", label: "超时", count: 0 });
    expect(timeout.count).toBe(0);
    expect(timeout.disabled).toBe(true);
    expect(timeout.disabledReason).toBe(SELECT_OPTION_EMPTY_REASON);
  });

  it("「全部」项 0 条时仍可选，不挂禁用原因", () => {
    const all = propsOf({ value: "all", label: "全部", count: 0, alwaysEnabled: true });
    expect(all.disabled).toBe(false);
    expect(all.disabledReason).toBeUndefined();
  });

  it("显式禁用（不是 0 条）不冒充 0 条原因", () => {
    const limited = propsOf({ value: "x", label: "受限", count: 2, disabled: true });
    expect(limited.disabled).toBe(true);
    expect(limited.disabledReason).toBeUndefined();
  });

  it("拿不到计数时不显示数字、也不禁用", () => {
    const row = propsOf({ value: "x", label: "远程结果" });
    expect(row.count).toBeUndefined();
    expect(row.disabled).toBe(false);
    expect(row.disabledReason).toBeUndefined();
  });
});
