import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AsyncCombobox } from "./async-combobox";

interface Option {
  id: string;
  name: string;
}

const Combobox = AsyncCombobox<Option>;

function render(props: Parameters<typeof Combobox>[0]): string {
  return renderToStaticMarkup(createElement(Combobox, props));
}

const baseProps = {
  onChange: () => undefined,
  load: async () => ({ items: [], total: 0, total_capped: false, next_offset: null }),
  getValue: (item: Option) => item.id,
  getLabel: (item: Option) => item.name,
  placeholder: "选择模型",
};

describe("输入即搜索下拉（票 52）", () => {
  it("未选中时显示占位文案，且是 combobox 触发器", () => {
    const html = render({ ...baseProps, value: "" });
    expect(html).toContain("选择模型");
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-expanded="false"');
  });

  it("已选中但选项还没加载时用 selectedLabel 回填展示", () => {
    const html = render({ ...baseProps, value: "um_01", selectedLabel: "glm-5.3" });
    expect(html).toContain("glm-5.3");
  });
});
