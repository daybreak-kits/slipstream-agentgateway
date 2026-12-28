import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { BOOTSTRAP_QUERY_KEY } from "@/lib/bootstrap";
import { DEFAULT_PAGE_SIZE } from "@/lib/page-size";
import { PermissionsProvider } from "@/lib/permissions";
import {
  formatPriceDocument,
  parsePriceDocumentJson,
  type PriceDocumentModel,
} from "@/lib/pricing/document";
import { queryOptions } from "@/lib/query-options";
import type { UpstreamModel } from "@/types";

import { PriceJsonView } from "./price-json-view";
import { UpstreamPricesSection } from "./upstream-prices";

const BOOTSTRAP = {
  user: {
    id: "u-1",
    username: "operator",
    name: "运营",
    role: "custom",
    status: "active",
    permissions: [] as string[],
  },
  preferences: { theme: "light" },
  gateway: {},
  config: { latest_revision: null },
  backend: { version: "test" },
};

const ROW = {
  id: "um_01",
  upstream_id: "up_01",
  upstream_name: "上游一",
  name: "gpt-a",
  model_type: "chat",
  enabled: true,
  cost_input_per_1m: "1.500000",
  cost_output_per_1m: null,
  cache_read_per_1m: "0.100000",
  cache_write_per_1m: null,
  markup: "1.2000",
  version: 1,
} as unknown as UpstreamModel;

const MODELS: PriceDocumentModel[] = [
  {
    id: "um_01",
    name: "gpt-a",
    model_type: "chat",
    cost_input_per_1m: "1.500000",
    cost_output_per_1m: null,
    cache_read_per_1m: "0.100000",
    cache_write_per_1m: null,
    markup: "1.2000",
  },
];

function buttonContaining(html: string, label: string): string {
  const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
  return buttons.find((button) => button.includes(label)) ?? "";
}

function renderJsonView(text: string, saveBlocker: string | null): string {
  const parsed = parsePriceDocumentJson(text, MODELS);
  expect(parsed.issues).toEqual([]);
  return renderToStaticMarkup(
    createElement(PriceJsonView, {
      text,
      issues: parsed.issues,
      serverMessage: null,
      serverRows: null,
      rowCount: parsed.document?.upstream_models.length ?? 0,
      saving: false,
      saveBlocker,
      onChange: () => {},
      onSave: () => {},
      onReload: () => {},
    }),
  );
}

function renderPrices(permissions: string[], items: UpstreamModel[]): string {
  const client = new QueryClient({
    defaultOptions: { queries: { ...queryOptions.dictionary(), retry: false } },
  });
  client.setQueryData(BOOTSTRAP_QUERY_KEY, {
    ...BOOTSTRAP,
    user: { ...BOOTSTRAP.user, permissions },
  });
  client.setQueryData(["upstream-models", "pricing", "", false, 0, DEFAULT_PAGE_SIZE, "name.asc"], {
    items,
    total: items.length,
    total_capped: false,
    next_offset: null,
  });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        PermissionsProvider,
        null,
        createElement(MemoryRouter, null, createElement(UpstreamPricesSection)),
      ),
    ),
  );
}

describe("D4：上游价目 JSON 保存按钮（SSR）", () => {
  it("零改动：保存 JSON 禁用，title 与可见提示都写「没有未保存的修改」", () => {
    const html = renderJsonView(formatPriceDocument(MODELS, {}), "没有未保存的修改");
    const save = buttonContaining(html, "保存 JSON");
    expect(save).toContain("disabled=\"\"");
    expect(save).toContain('title="没有未保存的修改"');
    expect(html).toContain("暂不可保存：没有未保存的修改");
  });

  it("真实改动：保存 JSON 可用且无禁用原因", () => {
    const changed = JSON.stringify(
      {
        schema_version: 1,
        upstream_models: [{ id: "um_01", cost_input_per_1m: "1.500001" }],
      },
      null,
      2,
    );
    const html = renderJsonView(changed, null);
    const save = buttonContaining(html, "保存 JSON");
    expect(save).not.toBe("");
    expect(save).not.toContain("disabled=\"\"");
    expect(save).toContain('title="校验整批价目并保存"');
    expect(html).not.toContain("暂不可保存");
  });
});

describe("D4：上游价目区域接线与就绪态（SSR）", () => {
  it("就绪态渲染行内成本/倍率输入，无草稿时不出现撤销/保存/错误提示", () => {
    const html = renderPrices(
      ["upstream_models:read", "upstream_models:write", "billing:cost"],
      [ROW],
    );
    expect(html).toContain('aria-label="gpt-a 入价成本单价"');
    expect(html).toContain('aria-label="gpt-a 倍率"');
    expect(html).toContain('value="1.500000"');
    expect(html).toContain('value="1.2000"');
    expect(html).not.toContain('aria-invalid="true"');
    expect(html).not.toContain("撤销");
    expect(html).not.toContain("暂不可保存");
    expect(html).toContain(
      "保存后新请求立即按新价计费；该模型尚未定价的待补价事件会按新价补算，已入账历史不重算。",
    );
    expect(html).not.toContain("历史账目不重算");
  });

  it("源码接线：D4 的脏判定/文档应用/保存禁用只走按真实差异比较的纯函数", () => {
    const source = readFileSync(new URL("./upstream-prices.tsx", import.meta.url), "utf8");
    expect(source).toContain("draftsAfterPriceDocumentEdit(prev, document, source)");
    expect(source).toContain("const rowsDirty = hasDirtyPriceDrafts(knownPriceModels, drafts);");
    expect(source).toContain("priceDocumentHasChanges(jsonDocument, jsonSourceModels)");
    expect(source).toContain("const pageDirty = rowsDirty || hasPendingJson || jsonDocumentDirty;");
    expect(source).toContain("const jsonSaveBlocker = priceJsonSaveBlocker({");
    expect(source).toContain("priceDocumentForImport(body, jsonSourceModels)");
    expect(source).not.toContain("Object.keys(drafts).length > 0");
    expect(source).not.toContain("draftsFromPriceDocument(");
  });

  it("源码接线：F09 行价成功后按提交快照收敛草稿；F16 首进用全量 source；F18 无效价目不提交", () => {
    const source = readFileSync(new URL("./upstream-prices.tsx", import.meta.url), "utf8");
    expect(source).toContain(
      "draftsAfterRowPriceSaved(prev, variables.model.id, variables.draft, row)",
    );
    expect(source).not.toContain("delete next[variables.model.id]");
    expect(source).toContain("const reasons = draftInvalidReasons(draft);");
    expect(source).toContain('return Promise.reject(new Error("价目校验未通过：" + reasons.join("；")));');
    expect(source).not.toContain("function numeric(");
    expect(source).not.toContain("costValid");
    // F16：拉取全量后必须把刚拿到的 source 显式传给 applyJsonText，不能读取旧闭包只含当前页的模型。
    expect(source).toMatch(
      /const source = await listAllPricedModels\(\);[\s\S]{0,1400}applyJsonText\([\s\S]{0,400}source,\s*\);/,
    );
    expect(source).toContain("const source = sourceOverride ?? jsonSourceModels;");
    expect(source).toContain("if (page.next_offset === null || page.items.length === 0) return items;");
  });
});
