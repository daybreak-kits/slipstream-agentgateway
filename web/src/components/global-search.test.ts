import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Command } from "@/components/ui/command";
import {
  composePaletteGroups,
  filterHits,
  paletteActions,
  type PaletteGroup,
  type SearchHit,
} from "@/lib/command-palette";

import { PaletteGroupList } from "./global-search";

/**
 * 票 96 第二段：命令面板「动作」一组（规范 8.1 / 7.10）。
 * 命令面板只在打开时才挂载分组，SSR 打不开状态，所以直接测两件事：
 * 纯函数 paletteActions 的权限过滤与 ?new=1 深链，以及 PaletteGroupList 的分组渲染结构。
 */
function renderGroups(groups: PaletteGroup[]): string {
  return renderToStaticMarkup(
    createElement(
      Command,
      { shouldFilter: false },
      createElement(PaletteGroupList, { groups, onPick: () => {} }),
    ),
  );
}

/** 只放行给定权限的 can()，其余 false。 */
function allow(...granted: string[]): (permission: string) => boolean {
  return (permission) => granted.includes(permission);
}

const ALL_LABELS = [
  "新建上游渠道",
  "新建公开模型",
  "登记上游模型",
  "新建用户",
  "新建角色",
  "新建密钥",
];

describe("命令面板动作组的权限过滤（规范 7.10）", () => {
  it("权限齐全时给齐六个新建入口，与列表页页头一一对应", () => {
    const actions = paletteActions(() => true);
    expect(actions.map((action) => action.label)).toEqual(ALL_LABELS);
  });

  it("没有权限时不渲染任何动作，整组为空（无权限整组不渲染）", () => {
    const actions = paletteActions(() => false);
    expect(actions).toEqual([]);
    expect(renderGroups([{ heading: "动作", items: actions }])).not.toContain("动作");
  });

  it("上游渠道只看 upstreams:read + upstreams:write", () => {
    expect(paletteActions(allow("upstreams:read")).map((action) => action.label)).toEqual([]);
    expect(
      paletteActions(allow("upstreams:read", "upstreams:write")).map((action) => action.label),
    ).toEqual(["新建上游渠道"]);
  });

  it("公开模型的入口与页头一致：public_models:write 且 upstream_models:read", () => {
    expect(
      paletteActions(allow("public_models:read", "public_models:write")).map(
        (action) => action.label,
      ),
    ).toEqual([]);
    expect(
      paletteActions(
        allow("public_models:read", "public_models:write", "upstream_models:read"),
      ).map((action) => action.label),
    ).toContain("新建公开模型");
  });

  it("登记上游模型跟着页面口径走：任一模型读权限 + 上游模型写（票 155）", () => {
    // 光有写权限还是打不开 /models，所以不出现。
    expect(paletteActions(allow("upstream_models:write")).map((action) => action.label)).toEqual(
      [],
    );
    // 页面能靠公开模型读或上游模型读打开，两种都该出现。
    expect(
      paletteActions(allow("public_models:read", "upstream_models:write")).map(
        (action) => action.label,
      ),
    ).toEqual(["登记上游模型"]);
    expect(
      paletteActions(allow("upstream_models:read", "upstream_models:write")).map(
        (action) => action.label,
      ),
    ).toEqual(["登记上游模型"]);
  });

  it("角色页签按 roles:read 显隐，新建角色还要 roles:write", () => {
    const labels = (granted: string[]) => paletteActions(allow(...granted)).map((a) => a.label);
    expect(labels(["users:read", "roles:write"])).not.toContain("新建角色");
    expect(labels(["users:read", "roles:read"])).not.toContain("新建角色");
    expect(labels(["users:read", "roles:read", "roles:write"])).toContain("新建角色");
  });

  it("新建密钥需要 apikeys:read + apikeys:write", () => {
    expect(paletteActions(allow("apikeys:write")).map((action) => action.label)).toEqual([]);
    expect(paletteActions(allow("apikeys:read", "apikeys:write")).map((a) => a.label)).toEqual([
      "新建密钥",
    ]);
  });
});

describe("命令面板动作组的 ?new=1 深链（票 92/93/94 的页面分派）", () => {
  it("每个动作落到对应列表页，并带上该页认识的 ?new=1 与页签", () => {
    const paths = Object.fromEntries(
      paletteActions(() => true).map((action) => [action.label, action.path]),
    );
    expect(paths).toEqual({
      新建上游渠道: "/upstreams?new=1",
      新建公开模型: "/models?new=1",
      登记上游模型: "/models?tab=upstream&new=1",
      新建用户: "/users?new=1",
      新建角色: "/users?tab=roles&new=1",
      新建密钥: "/client-keys?new=1",
    });
    // ?new=1 是页面认的分派参数，不是动作组自己的状态。
    for (const path of Object.values(paths)) expect(path).toMatch(/[?&]new=1$/);
  });

  it("动作能被同一个本地过滤器搜到（新建 / 模型 / 无命中）", () => {
    const actions = paletteActions(() => true);
    expect(filterHits(actions, "模型").map((action) => action.label)).toEqual([
      "新建公开模型",
      "登记上游模型",
    ]);
    expect(filterHits(actions, "新建")).toHaveLength(6);
    // 动作名本身也能整串搜到（回车直接执行的前提：先能选中）。
    expect(filterHits(actions, "新建上游渠道").map((action) => action.label)).toEqual([
      "新建上游渠道",
    ]);
    expect(filterHits(actions, "新建角色").map((action) => action.label)).toEqual(["新建角色"]);
    expect(filterHits(actions, "glm")).toEqual([]);
  });
});

describe("命令面板分组组装（动作组排最前，产物进渲染层）", () => {
  const objectGroups: PaletteGroup[] = [
    {
      heading: "上游",
      items: [
        {
          id: "upstream-1",
          label: "openai-main",
          detail: "https://api.openai.com",
          path: "/upstreams/1",
          keywords: "openai-main https://api.openai.com",
        } satisfies SearchHit,
      ],
    },
  ];

  it("第一组是「动作」，动作在前、对象分组在后", () => {
    const groups = composePaletteGroups("", () => true, objectGroups);
    expect(groups.map((group) => group.heading)).toEqual(["动作", "上游"]);
    expect(groups[0]?.items.map((item) => item.label)).toEqual(ALL_LABELS);
    expect(groups[1]?.items.map((item) => item.label)).toEqual(["openai-main"]);
  });

  it("无权限时动作组为空，对象分组照旧（整组不渲染交给渲染层）", () => {
    const groups = composePaletteGroups("", () => false, objectGroups);
    expect(groups[0]).toEqual({ heading: "动作", items: [] });
    expect(groups[1]?.items).toHaveLength(1);
    const html = renderGroups(groups);
    expect(html).not.toContain("动作");
    expect(html).toContain("openai-main");
  });

  it("query 同时过滤动作与对象", () => {
    const groups = composePaletteGroups("模型", () => true, objectGroups);
    expect(groups[0]?.items.map((item) => item.label)).toEqual(["新建公开模型", "登记上游模型"]);
    expect(groups[1]?.items).toEqual([]);
  });
});

describe("命令面板动作组的渲染（规范 8.1：按对象类型分组、标注类型）", () => {
  it("动作组有「动作」标题，逐条渲染名称与目标类型，空分组不渲染", () => {
    const actions = paletteActions(() => true);
    const html = renderGroups([{ heading: "动作", items: actions }]);
    expect(html).toContain("动作");
    for (const action of actions) {
      expect(html).toContain(action.label);
    }
    expect(html).toContain("模型管理 · 上游模型");
    expect(html).toContain("用户管理 · 角色");
    expect(renderGroups([{ heading: "动作", items: [] }])).not.toContain("动作");
  });
});
