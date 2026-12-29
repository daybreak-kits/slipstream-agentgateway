import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CandidatePublicStateMark, MemberChipFlow } from "./member-chip-flow";
import type { Upstream } from "@/types";

/**
 * W11 票83：成员候选面板的「是否对外」标识。
 *
 * public_state 由后端按「有没有启用的直连别名」派生，前端只做文案与配色，不按名字拼；
 * 字段缺省（undefined）一律按未知处理，绝不能当成公开。标识本身渲染成
 * data-slot="member-candidate-public-state" 的小圆点：绿点 = 外部可直调，灰点 = 不可。
 */
const MARK = {
  slot: 'data-slot="member-candidate-public-state"',
  green: "bg-success",
  gray: "bg-faint",
};

function renderMark(state: "public" | "internal" | "custom" | undefined): string {
  return renderToStaticMarkup(createElement(CandidatePublicStateMark, { state }));
}

describe("CandidatePublicStateMark", () => {
  it("公开：绿点，说明写「外部可直接调用它的直连别名」", () => {
    const html = renderMark("public");
    expect(html).toContain(MARK.slot);
    expect(html).toContain('data-public-state="public"');
    expect(html).toContain(MARK.green);
    expect(html).not.toContain(MARK.gray);
    expect(html).toContain('aria-label="公开：外部可直接调用它的直连别名"');
  });

  it("仅内部：灰点，说明外部调不到但自家路由组合照常可用", () => {
    const html = renderMark("internal");
    expect(html).toContain('data-public-state="internal"');
    expect(html).toContain(MARK.gray);
    expect(html).not.toContain(MARK.green);
    expect(html).toContain("外部调不到它的直连别名");
    expect(html).toContain("路由组合照常可用");
  });

  it("自定义：灰点，说明直连别名被删或改成了多成员组合", () => {
    const html = renderMark("custom");
    expect(html).toContain('data-public-state="custom"');
    expect(html).toContain(MARK.gray);
    expect(html).not.toContain(MARK.green);
    expect(html).toContain("改成了多成员组合");
  });

  it("字段缺省按未知处理：灰点，不当成公开", () => {
    const html = renderMark(undefined);
    expect(html).toContain('data-public-state="unknown"');
    expect(html).toContain(MARK.gray);
    expect(html).not.toContain(MARK.green);
    expect(html).toContain("不能判断外部能否直接调用它");
  });
});

/**
 * 已选成员表格形态（用户反馈：行间留白让每行像按钮，应该是一张表）：
 * 整张表只有外层一圈 rounded-card + border，行与行之间只有一条 border-t（divide-y），
 * 行内不再自带边框/圆角/外边距/独立底色；窄屏仍是隐藏表头的卡片式堆叠。
 */
const flowMembers = [
  { upstream_model_id: "um_01", priority: "1", weight: "2", when: "" },
  { upstream_model_id: "um_02", priority: "2", weight: "1", when: "" },
];
const flowFallback = new Map([
  ["um_01", "zai-01/glm-5.3"],
  ["um_02", "zai-01/glm-5.3-flash"],
]);

// 成员表头用 useUpstreams 读页面级 ["upstreams"] 缓存，渲染壳需要 QueryClient。
const flowQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderFlow(): string {
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: flowQueryClient },
      createElement(MemberChipFlow, {
        members: flowMembers,
        fallbackNames: flowFallback,
        mode: "failover" as const,
        onChange: () => undefined,
        // 候选列表首屏由服务端分页拉取：静态渲染不跑 effect，这里只需给个可调用的 load。
        load: async () => ({ items: [], total: 0, total_capped: false, next_offset: null }),
      }),
    ),
  );
}

/** 取指定 data-slot 的 <div> 开标签（含 class），用来断言行/容器各自的样式契约。 */
function openTags(html: string, slot: string): string[] {
  return [...html.matchAll(new RegExp('<div[^>]*data-slot="' + slot + '"[^>]*>', "g"))].map(
    (match) => match[0],
  );
}

describe("MemberChipFlow 已选成员：一张连续表格", () => {
  it("只有一个表格容器，外框是 rounded-card + border", () => {
    const html = renderFlow();
    const tables = openTags(html, "member-table");
    expect(tables).toHaveLength(1);
    expect(tables[0]).toContain("rounded-card");
    expect(tables[0]).toContain("border border-border");
    expect(html.match(/rounded-card/g) ?? []).toHaveLength(1);
  });

  it("行内没有边框、圆角、外边距与独立底色（不再像一排按钮）", () => {
    const html = renderFlow();
    const rows = openTags(html, "member-row");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).not.toMatch(/\bmb-\d/);
      expect(row).not.toContain("rounded");
      expect(row).not.toMatch(/\bborder(?:-[a-z]+)?\b/);
      expect(row).not.toContain("bg-surface");
    }
  });

  it("行间由表体 divide-y 画分隔线，表头自带下边框", () => {
    const html = renderFlow();
    const body = openTags(html, "member-table-body");
    expect(body).toHaveLength(1);
    expect(body[0]).toContain("divide-y");
    const head = openTags(html, "member-table-head");
    expect(head).toHaveLength(1);
    expect(head[0]).toContain("border-b border-border");
    // 窄屏隐藏表头，行内 CellLabel 补字段名（lg 起才恢复表头）。
    expect(head[0]).toContain("hidden");
    expect(head[0]).toContain("lg:grid");
  });

  it("表头列名沿用既有叫法，首列是拖动手柄；展开仍在成员格内", () => {
    const html = renderFlow();
    for (const label of ["拖动", "优先级", "权重", "条件", "成员 / 上游"]) {
      expect(html).toContain(">" + label + "<");
    }
    expect(html.match(/data-slot="member-row-drag"/g) ?? []).toHaveLength(2);
    expect(html.match(/data-slot="member-row-expand"/g) ?? []).toHaveLength(2);
    expect(html).toContain('title="拖到另一成员行可对换优先级、权重、条件；聚焦后按 ↑ / ↓ 与相邻成员对换"');
    expect(html).toContain('aria-live="polite"');
  });
});

describe("F35：已有 conditional 模型打开即显示 E20 多密钥告警", () => {
  function renderConditional(options: {
    keyCount?: number;
    savedTargets?: Array<{ upstream_model_id: string; upstream_name: string }>;
    members?: typeof flowMembers;
  }): string {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const upstream = {
      id: "up_multi",
      name: "multi-upstream",
      ...(options.keyCount === undefined ? {} : { key_count: options.keyCount }),
    } as unknown as Upstream;
    client.setQueryData(["upstreams"], [upstream]);
    return renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(MemberChipFlow, {
          members: options.members ?? flowMembers,
          fallbackNames: new Map([["um_01", "multi-upstream/glm-5.3"]]),
          mode: "conditional" as const,
          onChange: () => undefined,
          load: async () => ({ items: [], total: 0, total_capped: false, next_offset: null }),
          savedTargets: options.savedTargets ?? [],
        }),
      ),
    );
  }

  it("未点选任何候选：已保存成员指向 key_count>1 的上游时立即告警", () => {
    const html = renderConditional({
      keyCount: 2,
      savedTargets: [{ upstream_model_id: "um_01", upstream_name: "multi-upstream" }],
    });
    expect(html).toContain('data-slot="e20-hint"');
    expect(html).toContain("每目标仅使用第一把密钥");
  });

  it("单密钥或旧载荷缺 key_count 时不误报；草稿只剩无风险成员时告警消失", () => {
    const savedTargets = [
      { upstream_model_id: "um_01", upstream_name: "multi-upstream" },
      { upstream_model_id: "um_02", upstream_name: "multi-upstream" },
    ];
    expect(renderConditional({ keyCount: 1, savedTargets })).not.toContain('data-slot="e20-hint"');
    expect(renderConditional({ savedTargets })).not.toContain('data-slot="e20-hint"');
    expect(
      renderConditional({
        keyCount: 2,
        savedTargets,
        members: [{ upstream_model_id: "um_other", priority: "1", weight: "", when: "" }],
      }),
    ).not.toContain('data-slot="e20-hint"');
  });
});
