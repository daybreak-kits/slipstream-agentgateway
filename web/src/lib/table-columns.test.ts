import { describe, expect, it } from "vitest";

import {
  ACTION_CELL_WRAPPER_CLASS,
  ACTION_COLUMN_SIZING_CLASS,
  FROZEN_COLUMN_CELL_CLASS,
  FROZEN_COLUMN_HEADER_CLASS,
  NARROW_COLUMN_CAP_CLASS,
  NARROW_IDENTIFIER_MAX_WIDTH,
  NARROW_IDENTIFIER_MIN_WIDTH,
  RESULT_CELL_LINE_COUNT,
  RESULT_CELL_SLOT_CLASS,
  STABLE_ACTION_CELL_WRAPPER_CLASS,
  TABLE_FIXED_LAYOUT_CLASS,
  actionColumnWidth,
  tableColumnCellClass,
  tableColumnHeaderClass,
  tableColumnWidthStyle,
} from "./table-columns";

/**
 * W8 t03 表格稳定布局契约：固定布局（table-fixed）+ 列宽元数据 + 结果列固定两行槽位 +
 * 操作列按钮固定最小宽度。具体 DOM 断言在 `web/scripts/check-ui-foundation.mjs` 的
 * 「W8 t03」段落里用 SSR 渲染两个状态对比；这里是原语的纯函数/常量契约。
 */
describe("固定表格布局原语（W8 t03）", () => {
  it("固定布局类名只影响显式启用 layout=fixed 的表格", () => {
    expect(TABLE_FIXED_LAYOUT_CLASS).toBe("table-fixed");
  });

  it("列宽元数据：fixed 布局写固定 width；auto 布局不再声明下限，声明宽度改作窄屏上限", () => {
    expect(tableColumnWidthStyle({ width: "10rem" }, "fixed")).toEqual({ width: "10rem" });
    // 维护者 2026-12-15 裁定 §3.3 取消列宽声明下限：auto 布局不再写 minWidth。
    expect(tableColumnWidthStyle({ width: "10rem" }, "auto")).toEqual({
      "--col-narrow-min": "10rem",
      "--col-narrow-max": "10rem",
    });
    // 默认 auto（W9 起全站默认自适应布局）
    expect(tableColumnWidthStyle({ width: "10rem" })).toEqual({
      "--col-narrow-min": "10rem",
      "--col-narrow-max": "10rem",
    });
    expect(tableColumnWidthStyle({ align: "right" })).toBeUndefined();
    expect(tableColumnWidthStyle(undefined)).toBeUndefined();
  });

  it("W9 操作列：sticky 尾列在 auto 布局下按内容 max-content 收缩且不换行", () => {
    expect(ACTION_COLUMN_SIZING_CLASS).toContain("w-[1%]");
    expect(ACTION_COLUMN_SIZING_CLASS).toContain("whitespace-nowrap");
    expect(tableColumnHeaderClass({ sticky: "right" })).toContain(ACTION_COLUMN_SIZING_CLASS);
    expect(tableColumnCellClass({ sticky: "right" })).toContain(ACTION_COLUMN_SIZING_CLASS);
    // 非操作列不受影响（内容列继续自动换行/截断）。
    expect(tableColumnHeaderClass({ align: "right" })).not.toContain(ACTION_COLUMN_SIZING_CLASS);
  });

  it("固定布局操作列追加按钮最小宽度，非固定布局的表格不受影响", () => {
    expect(ACTION_CELL_WRAPPER_CLASS).toBe("flex flex-nowrap justify-end");
    expect(STABLE_ACTION_CELL_WRAPPER_CLASS.startsWith(ACTION_CELL_WRAPPER_CLASS)).toBe(true);
    // dense 按钮 3.5rem：足够「测试」「测试中」两种文案，图标+短词按钮自然宽 4rem 不受限
    expect(STABLE_ACTION_CELL_WRAPPER_CLASS).toContain("[&_button]:min-w-14");
  });

  it("操作列宽度按按钮数与按钮最小宽换算（间距 0.25rem + 单元格 padding 1.5rem）", () => {
    // 带图标 dense ActionButton：4rem
    expect(actionColumnWidth(3)).toBe("14rem");
    expect(actionColumnWidth(4)).toBe("18.25rem");
    expect(actionColumnWidth(5)).toBe("22.5rem");
    // 纯文字 dense 按钮（密钥表）：3.5rem
    expect(actionColumnWidth(3, 3.5)).toBe("12.5rem");
    // 按钮越多列越宽，非法数量按 1 个按钮兜底
    expect(Number.parseFloat(actionColumnWidth(5))).toBeGreaterThan(
      Number.parseFloat(actionColumnWidth(4)),
    );
    expect(actionColumnWidth(0)).toBe(actionColumnWidth(1));
    expect(actionColumnWidth(-3)).toBe(actionColumnWidth(1));
  });

  it("结果列固定两行槽位：两行高度写死，空槽也占位，行高不随结果出现变化", () => {
    expect(RESULT_CELL_LINE_COUNT).toBe(2);
    // 第一行 22px（徽章行，text-2xs 12/16 即 16px + py 4px）、第二行 18px（时间/补充）
    expect(RESULT_CELL_SLOT_CLASS).toContain("grid-rows-[1.375rem_1.125rem]");
  });
});

describe("数值列元数据（W10 票67 视觉五问）", () => {
  it("numeric 列的表头与表体同时右对齐并使用等宽数字", () => {
    const header = tableColumnHeaderClass({ numeric: true });
    const cell = tableColumnCellClass({ numeric: true });
    expect(header).toContain("text-right");
    expect(header).toContain("tnum");
    expect(cell).toContain("text-right");
    expect(cell).toContain("tnum");
  });

  it("非数值列不自动右对齐，也不加 tnum", () => {
    const header = tableColumnHeaderClass({ align: "left" });
    const cell = tableColumnCellClass({});
    expect(header).not.toContain("text-right");
    expect(header).not.toContain("tnum");
    expect(cell).not.toContain("tnum");
  });
});
describe("标识列不冻结（维护者 2026-12-15 裁定，取代票 92 的左冻结）", () => {
  it("标识列不产生任何 sticky 定位：表头与表体都随横向滚动走", () => {
    const header = tableColumnHeaderClass({ identifier: true });
    const cell = tableColumnCellClass({ identifier: true });
    for (const classes of [header, cell]) {
      expect(classes).not.toContain("sticky");
      expect(classes).not.toContain("left-0");
      // 也不许串进操作列的右冻结。
      expect(classes).not.toContain("right-0");
    }
  });

  it("标识列仍默认左对齐，且不套操作列的 max-content 收缩", () => {
    const cell = tableColumnCellClass({ identifier: true });
    expect(cell).not.toContain("text-right");
    expect(cell).not.toContain(ACTION_COLUMN_SIZING_CLASS);
    expect(tableColumnCellClass({ identifier: true, align: "center" })).toContain("text-center");
    expect(tableColumnHeaderClass({ identifier: true })).not.toContain("text-right");
  });

  it("右侧冻结（操作列）的既有规则不受影响", () => {
    const header = tableColumnHeaderClass({ sticky: "right" });
    const cell = tableColumnCellClass({ sticky: "right" });
    expect(header).toContain("lg:sticky lg:right-0");
    expect(header).toContain("lg:z-[var(--z-sticky-head)]");
    expect(cell).toContain("lg:sticky lg:right-0");
    expect(cell).toContain(ACTION_COLUMN_SIZING_CLASS);
    expect(cell).toContain("text-right");
  });
});

/**
 * 票 176：窄屏（<lg）取消两端冻结、标识列按声明宽度设硬上限。
 * 依据规范 6.2 第 4 条（一个容器只滚一个轴）与 6.7（标识列在最左）——窄屏冻结列会吃满容器宽，
 * 数据列一列都看不见；冻结只在宽屏生效，宽屏仍按票 161 随内容自适应（不截断）。
 */
describe("窄屏不冻结与标识列硬上限（票 176）", () => {
  it("冻结只在 ≥lg 生效：两个冻结常量的每个工具类都带 lg: 前缀", () => {
    const frozen = [FROZEN_COLUMN_CELL_CLASS, FROZEN_COLUMN_HEADER_CLASS];
    for (const classes of frozen) {
      for (const utility of classes.split(" ")) {
        expect(utility.startsWith("lg:")).toBe(true);
      }
    }
  });

  it("标识列在窄屏有硬上限（手机档更紧），头身同用截断类", () => {
    // sm–lg 用列自己的声明宽度，<sm 用统一收紧的手机档（375 容器 326 放不下 13rem）。
    expect(NARROW_COLUMN_CAP_CLASS).toContain("sm:max-lg:[max-width:var(--col-narrow-max)]");
    expect(NARROW_COLUMN_CAP_CLASS).toContain("max-sm:[max-width:var(--col-narrow-min)]");
    expect(tableColumnWidthStyle({ identifier: true, width: "13rem" }, "auto")).toEqual({
      "--col-narrow-max": "13rem",
      "--col-narrow-min": NARROW_IDENTIFIER_MIN_WIDTH,
    });
    // 取消下限（§3.3）：不再有 lg:min-width，宽屏按内容自适应。
    expect(NARROW_COLUMN_CAP_CLASS).not.toContain("lg:[min-width:var(--col-ident-min)]");
    // 标识列没声明宽度时上限变量也必须有取值，否则上限、截断与看全都不生效。
    expect(tableColumnWidthStyle({ identifier: true }, "auto")).toEqual({
      "--col-narrow-max": NARROW_IDENTIFIER_MAX_WIDTH,
      "--col-narrow-min": NARROW_IDENTIFIER_MIN_WIDTH,
    });
    expect(tableColumnHeaderClass({ identifier: true })).toContain(NARROW_COLUMN_CAP_CLASS);
    expect(tableColumnCellClass({ identifier: true })).toContain(NARROW_COLUMN_CAP_CLASS);
    // 操作列不套标识列上限。
    expect(tableColumnCellClass({ sticky: "right" })).not.toContain(NARROW_COLUMN_CAP_CLASS);
  });

  it("声明宽度的普通列同样只作窄屏上限：宽屏按内容自适应，窄屏截断并有上限值", () => {
    expect(tableColumnWidthStyle({ width: "8rem" })).toEqual({
      "--col-narrow-min": "8rem",
      "--col-narrow-max": "8rem",
    });
    expect(tableColumnHeaderClass({ width: "8rem" })).toContain(NARROW_COLUMN_CAP_CLASS);
    expect(tableColumnCellClass({ width: "8rem" })).toContain(NARROW_COLUMN_CAP_CLASS);
    // 没有声明宽度的列不套上限类（没有上限就没有截断）。
    expect(tableColumnCellClass({ align: "left" })).not.toContain(NARROW_COLUMN_CAP_CLASS);
  });
});

describe("行状态底色（W6 ticket 10 / 票 61 失败行）", () => {
  it("危险行用 danger 底色，冻结列经 --row-bg 同步", async () => {
    const { rowToneClass, rowToneTrStyle } = await import("./table-columns");
    expect(rowToneClass("danger")).toBe("bg-[var(--danger-soft)]");
    expect(rowToneTrStyle("danger")).toEqual({ "--row-bg": "var(--danger-soft)" });
  });
});
