import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import type { UpstreamRow } from "@/lib/control-plane/operations/upstreams";

import { NewUpstreamUncertainAlert } from "./new-upstream-uncertain-alert";
import {
  NEW_UPSTREAM_UNVERIFIABLE_MESSAGE,
  UPSTREAM_RELOAD_NOT_ROW_MESSAGE,
  isMatchingUpstreamRow,
  loadVerifiedUpstreamRow,
} from "./upstream-reload";

const validRow: UpstreamRow = {
  id: "up_01",
  name: "主渠道",
  alias: "主力",
  base_url: "https://api.example.test/v1",
  api_style: "auto",
  api_style_source: "auto",
  transforms: null,
  max_buffer_bytes: 1_048_576,
  has_api_key: true,
  enabled: true,
  created_at_ms: 1_760_000_000_000,
  key_count: 1,
  model_count: 0,
  last_probe: null,
  version: 3,
  updated_at_ms: 1_760_000_000_000,
};

describe("B1 新建不确定写：空 id/非行响应绝不自动核对或收敛草稿", () => {
  it("新建尚无服务端 id：直接拒绝，不调用详情 loader，不执行回填/reset 的 apply", async () => {
    const load = vi.fn(async () => validRow);
    const apply = vi.fn();
    await expect(loadVerifiedUpstreamRow("", load, apply)).rejects.toThrow(NEW_UPSTREAM_UNVERIFIABLE_MESSAGE);
    await expect(loadVerifiedUpstreamRow("   ", load, apply)).rejects.toThrow(/无法自动刷新核对/);
    expect(load).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it("POST 后只拿到列表重定向信封/非行/错 id/缺版本时：全部拒绝且不清空草稿", async () => {
    const listEnvelope = { items: [validRow], total: 1, limit: 25, offset: 0 };
    for (const bad of [
      listEnvelope,
      [validRow],
      null,
      { ...validRow, id: "up_other" },
      { ...validRow, version: undefined },
    ]) {
      const load = vi.fn(async () => bad);
      const apply = vi.fn();
      await expect(loadVerifiedUpstreamRow("up_01", load, apply)).rejects.toThrow(
        UPSTREAM_RELOAD_NOT_ROW_MESSAGE,
      );
      expect(load).toHaveBeenCalledTimes(1);
      expect(load).toHaveBeenCalledWith("up_01");
      expect(apply).not.toHaveBeenCalled();
    }
    expect(isMatchingUpstreamRow(listEnvelope, "up_01")).toBe(false);
    expect(isMatchingUpstreamRow(validRow, "up_01")).toBe(true);
  });

  it("已有 id 的更新核对路径不回归：只按真实 id 取行，校验后恰好回填一次并返回同一行", async () => {
    const load = vi.fn(async () => validRow);
    const applied: UpstreamRow[] = [];
    const row = await loadVerifiedUpstreamRow("up_01", load, (next) => applied.push(next));
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith("up_01");
    expect(applied).toEqual([validRow]);
    expect(row).toBe(validRow);
  });

  it("新建不确定告示诚实保留草稿与锁，提供新标签人工核对与显式放弃，不出现假核对 CTA", () => {
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ["/upstreams/new"] },
        createElement(NewUpstreamUncertainAlert, {
          title: "请求超时",
          onAbandon: () => undefined,
        }),
      ),
    );
    expect(html).toContain("请求超时：新建结果不确定，无法自动核对");
    expect(html).toContain("可能已经创建");
    expect(html).toContain("不会按名称猜测或自动重放保存");
    expect(html).toContain("草稿与全部密钥明文仍保留在本页内存，保存保持锁定");
    expect(html).toContain("在新标签打开上游列表核对");
    expect(html).toContain('href="/upstreams"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain("放弃草稿并解锁");
    expect(html).not.toContain("刷新核对");
    expect(html).not.toContain("正在核对");
  });
});
