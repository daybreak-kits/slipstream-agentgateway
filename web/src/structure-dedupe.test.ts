import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BulkBar } from "@/components/ui/bulk-bar";
import { DetailList, DetailRow } from "@/components/ui/detail-row";
import { selectionColumn } from "@/components/table-selection";

/**
 * 票 193：零视觉结构去重。
 *
 * 五类曾经各写一份的实现（选择列、批量条、详情字段行、表格分页、页面页签）
 * 现在各只有一个来源；这里用静态扫描钉住「没有第二份」，再用 SSR 渲染钉住
 * 共享实现的外形与原来一致（类名、可达名称、计数文案）。
 *
 * 扫描范围是 web/src 下的源码（跳过测试文件本身），不是整个 checkout。
 */
const srcRoot = fileURLToPath(new URL(".", import.meta.url));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const SOURCES = walk(srcRoot).filter(
  (path) => /\.(ts|tsx)$/.test(path) && !/\.test\.(ts|tsx)$/.test(path),
);
const read = (path: string) => readFileSync(path, "utf8");
const relative = (path: string) => path.slice(srcRoot.length).replace(/\\/g, "/");
/** 命中某个写法的源码文件（相对 web/src 的路径）。 */
const filesMatching = (pattern: RegExp) =>
  SOURCES.filter((path) => pattern.test(read(path))).map(relative).sort();
const source = (path: string) => read(join(srcRoot, path));

describe("选择列只有一个来源（规范 7.7）", () => {
  it("勾选列宽度只在 table-selection 里写一次", () => {
    expect(
      filesMatching(/width: "2\.5rem"|width: SELECTION_COLUMN_WIDTH/),
    ).toEqual(["components/table-selection.tsx"]);
    expect(source("components/table-selection.tsx")).toContain(
      'SELECTION_COLUMN_WIDTH = "2.5rem"',
    );
  });

  it("七张有勾选的表都用 selectionColumn，表头三态不再各写一份", () => {
    const pages = [
      "pages/upstreams.tsx",
      "components/users/users-panel.tsx",
      "components/upstreams/models-panel.tsx",
      "components/models/public-models-tab.tsx",
      "components/models/upstream-models-tab.tsx",
      "components/pricing/upstream-prices.tsx",
      "components/governance/gateway-policies/reminders-tab.tsx",
    ];
    for (const page of pages) {
      expect(source(page), page).toContain("selectionColumn<");
      expect(source(page), page).not.toContain("indeterminate");
    }
    // 「全选当前列表」是共享列的默认可达名称，不在任何页面里写死。
    expect(filesMatching(/aria-label="全选当前列表"/)).toEqual([]);
    expect(source("components/table-selection.tsx")).toContain(
      'headerLabel = "全选当前列表"',
    );
  });
});

describe("批量条只有一个来源（规范 7.7 / 4.2）", () => {
  it("计数文案只在 bulk-bar 里写一次", () => {
    expect(filesMatching(/已选 <span className="tnum font-medium text-title">/)).toEqual([
      "components/ui/bulk-bar.tsx",
    ]);
  });

  it("七处批量条都走 BulkBar", () => {
    const pages = [
      "pages/upstreams.tsx",
      "components/users/users-panel.tsx",
      "components/upstreams/models-panel.tsx",
      "components/models/public-models-tab.tsx",
      "components/models/upstream-models-tab.tsx",
      "components/pricing/upstream-prices.tsx",
      "components/governance/gateway-policies/reminders-tab.tsx",
    ];
    for (const page of pages) expect(source(page), page).toContain("<BulkBar");
  });
});

describe("详情字段行只有一个来源", () => {
  it("标签列宽只在 detail-row 里写一次（间距标尺 w-24，不写裸 rem）", () => {
    expect(
      filesMatching(/w-24 shrink-0 pt-0\.5 text-2xs text-faint/),
    ).toEqual(["components/ui/detail-row.tsx"]);
    expect(source("components/ui/detail-row.tsx")).toContain(
      'const LABEL_CLASS = "w-24 shrink-0 pt-0.5 text-2xs text-faint"',
    );
  });

  it("旧的 InfoRow / StatusRow / SummaryRow 不再存在", () => {
    expect(filesMatching(/function (InfoRow|StatusRow|SummaryRow)\(/)).toEqual([]);
  });
});

describe("表格分页只有一个拼装点（规范 13）", () => {
  it("页面与业务组件不再自己写 mode: \"server\"", () => {
    // 只允许 lib/table-server 里出现（serverPaging 的返回值）。
    expect(filesMatching(/mode: "server"/)).toEqual(["lib/table-server.ts"]);
  });

  it("十四张服务端分页表都接 serverPaging", () => {
    expect(filesMatching(/serverPaging\(\{/).length).toBe(14);
  });
});

describe("页面页签只有一个形态（规范 8.2）", () => {
  it("页面不再用内部状态版 <Tabs>，改用保挂载的 TabBar", () => {
    expect(source("pages/models.tsx")).toContain("<TabBar");
    expect(source("pages/models.tsx")).not.toContain("<Tabs");
  });
});

describe("「有没有筛选」只有页面给判定、空态由 DataTable 分派（规范 11.3）", () => {
  it("列表页把判定交给 hasActiveFilters，并给出 noMatch / onClearFilters", () => {
    for (const page of [
      "pages/upstreams.tsx",
      "pages/audits.tsx",
      "pages/client_keys.tsx",
      "pages/roles.tsx",
    ]) {
      expect(source(page), page).toContain("hasActiveFilters:");
      expect(source(page), page).toContain("noMatch={");
      expect(source(page), page).toContain("onClearFilters=");
      expect(source(page), page).not.toMatch(/const filtered =/);
    }
  });
});

describe("共享实现的外形（SSR）", () => {
  const row = { id: "row-1", name: "示例" };

  it("选择列：表头是可三态的全选，行内勾选带行名", () => {
    const column = selectionColumn({
      rows: [row],
      selected: new Set<string>(),
      rowId: (item) => item.id,
      rowName: (item) => item.name,
      onToggleAll: () => {},
      onToggleRow: () => {},
    });
    const header = renderToStaticMarkup(createElement(Fragment, null, column.header));
    expect(header).toContain('aria-label="全选当前列表"');
    expect(column.label).toBe("选择");
    expect(column.width).toBe("2.5rem");
    const cell = renderToStaticMarkup(createElement(Fragment, null, column.cell(row)));
    expect(cell).toContain('aria-label="选择 示例"');
  });

  it("选择列：部分选中时表头是 indeterminate", () => {
    const column = selectionColumn({
      rows: [row],
      selected: new Set(["other"]),
      rowId: (item) => item.id,
      rowName: (item) => item.name,
      onToggleAll: () => {},
      onToggleRow: () => {},
    });
    const header = renderToStaticMarkup(createElement(Fragment, null, column.header));
    expect(header).toContain('aria-checked="mixed"');
    expect(header).toContain('data-state="indeterminate"');
  });

  it("选择列：只读时表头与行内勾选都禁用，并把原因写进 title", () => {
    const column = selectionColumn({
      rows: [row],
      selected: new Set<string>(),
      rowId: (item) => item.id,
      rowName: (item) => item.name,
      onToggleAll: () => {},
      onToggleRow: () => {},
      disabled: true,
      disabledReason: "只读账号缺少 policies:write 权限，不能修改提示词注入",
    });
    const header = renderToStaticMarkup(createElement(Fragment, null, column.header));
    expect(header).toContain("disabled");
    expect(header).toContain('title="只读账号缺少 policies:write 权限，不能修改提示词注入"');
    const cell = renderToStaticMarkup(createElement(Fragment, null, column.cell(row)));
    expect(cell).toContain("disabled");
    expect(cell).toContain('title="只读账号缺少 policies:write 权限，不能修改提示词注入"');
  });

  it("批量条 toolbar 变体不套容器：只有计数、动作与清除按钮", () => {
    const html = renderToStaticMarkup(
      createElement(BulkBar, {
        count: 2,
        onClear: () => {},
        children: createElement("button", { type: "button" }, "批量删除"),
      }),
    );
    expect(html).not.toMatch(/^<div/);
    expect(html).toContain("已选");
    expect(html).toContain("批量删除");
    expect(html).toContain("清除选择");
  });

  it("批量条：不传 onClear 就不渲染清除按钮（价目表的选择在表格里改）", () => {
    const html = renderToStaticMarkup(
      createElement(BulkBar, {
        count: 1,
        children: createElement("button", { type: "button" }, "批量改价"),
      }),
    );
    expect(html).not.toContain("清除选择");
  });

  it("批量条：standalone 变体套独立容器并带单位", () => {
    const html = renderToStaticMarkup(
      createElement(BulkBar, {
        count: 1,
        variant: "standalone",
        unit: "位用户",
        onClear: () => {},
        children: createElement("button", { type: "button" }, "批量删除"),
      }),
    );
    expect(html).toMatch(/^<div class="[^"]*rounded-md[^"]*border[^"]*"/);
    expect(html).toContain("位用户");
  });

  it("详情行 inline：标签列 6rem、值在右", () => {
    const html = renderToStaticMarkup(
      createElement(
        DetailList,
        null,
        createElement(DetailRow, { label: "ID", children: "row-1" }),
      ),
    );
    expect(html).toContain("<dl");
    expect(html).toContain('class="flex items-start gap-3 py-2 border-b border-border last:border-b-0"');
    expect(html).toContain('class="w-24 shrink-0 pt-0.5 text-2xs text-faint">ID</dt>');
  });

  it("详情行 stack：标签在上、值在下（日志抽屉的字段网格）", () => {
    const html = renderToStaticMarkup(
      createElement(DetailRow, { label: "操作人", layout: "stack", children: "admin" }),
    );
    expect(html).toContain('class="min-w-0">');
    expect(html).toContain('class="text-2xs text-faint">操作人</dt>');
    expect(html).toContain('class="mt-0.5 break-all text-2sm text-body">admin</dd>');
  });
});
