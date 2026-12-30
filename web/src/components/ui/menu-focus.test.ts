import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Command, CommandItem, CommandList } from "./command";
import { DROPDOWN_ITEM_FOCUS_CLASS } from "./dropdown-menu";

const RING = "shadow-[inset_0_0_0_2px_var(--focus-ring)]";

describe("浮层选项键盘焦点可见（RED-04 / A11Y-02）", () => {
  it("DropdownMenu 全部选项共用含语义焦点环的获焦样式（Radix Portal 在 node SSR 不输出内容）", () => {
    expect(DROPDOWN_ITEM_FOCUS_CLASS).toContain("focus:bg-accent");
    expect(DROPDOWN_ITEM_FOCUS_CLASS).toContain("focus:" + RING);
  });

  it("Command 键盘选中项同样带语义焦点环", () => {
    const html = renderToStaticMarkup(
      createElement(
        Command,
        null,
        createElement(CommandList, null, createElement(CommandItem, { value: "logs" }, "使用日志")),
      ),
    );
    expect(html).toContain("data-[selected=true]:bg-accent");
    expect(html).toContain("data-[selected=true]:" + RING);
  });
});
