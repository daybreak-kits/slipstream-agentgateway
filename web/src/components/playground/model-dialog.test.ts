import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import type { PublicModel } from "@/types";
import { filterChatModels } from "@/lib/chat/models";

const source = readFileSync(fileURLToPath(new URL("./model-dialog.tsx", import.meta.url)), "utf8");
const description = source.match(/<DialogDescription[^>]*>([\s\S]*?)<\/DialogDescription>/)?.[1] ?? "";

const model = (id: string, name: string): PublicModel =>
  ({ id, name, target_count: 0 }) as unknown as PublicModel;

describe("模型选择弹窗：一次加载全部、本地即时筛选、无分页", () => {
  it("不再渲染分页原语，也不保留页码、每页行数与跳页状态", () => {
    expect(source).not.toContain("Pagination");
    expect(source).not.toContain('data-slot="pagination"');
    expect(source).not.toContain("onPageSizeChange");
    expect(source).not.toContain("changePage");
    expect(source).not.toContain("changePageSize");
    expect(source).not.toContain("SEARCH_DEBOUNCE");
  });

  it("说明文案写明本地即时筛选、全部加载、无分页，不再提服务端分页与翻页", () => {
    expect(description).not.toContain("每页 25 条");
    expect(description).not.toContain("每页行数可调");
    expect(description).not.toContain("服务端分页");
    expect(description).not.toContain("翻页");
    expect(description).toContain("即时筛选");
    expect(description).toContain("无分页");
  });

  it("候选列表仍固定高度并在同一列表内滚动", () => {
    expect(source).toMatch(
      /data-slot="model-dialog-list"[\s\S]{0,120}className="h-64 overflow-y-auto/,
    );
  });

  it("打开弹窗时一次加载全部候选，搜索在本地过滤", () => {
    expect(source).toContain("await load({ signal: controller.signal })");
    expect(source).toContain("filterChatModels(listState.items, searchText)");
  });

  it("本地过滤按模型名包含匹配，忽略大小写与首尾空白", () => {
    const items = [model("m-1", "glm-5.3"), model("m-2", "GLM-5.3-flash"), model("m-3", "qwen")];
    expect(filterChatModels(items, " glm-5.3 ").map((item) => item.id)).toEqual(["m-1", "m-2"]);
    expect(filterChatModels(items, "zz-no-such")).toEqual([]);
    expect(filterChatModels(items, "").map((item) => item.id)).toEqual(["m-1", "m-2", "m-3"]);
  });
});
