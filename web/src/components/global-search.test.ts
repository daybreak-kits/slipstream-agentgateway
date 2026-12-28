import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { visibleNavSections } from "@/components/layout/nav-items";
import { Command } from "@/components/ui/command";
import {
  composePaletteGroups,
  filterHits,
  paletteActions,
  paletteObjectPath,
  paletteOpsActions,
  palettePageLinks,
  paletteShortcut,
  type PaletteGroup,
  type SearchHit,
} from "@/lib/command-palette";

import { PaletteGroupList } from "./global-search";

/**
 * 票 96 第二段：命令面板「动作」一组；票 153 补「运维」「跳到页面」两组与对象直达地址。
 * （规范 8.1 / 7.10 / 13）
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

  it("公开模型新建只按 public_models:write：无 targets 创建不再要求上游模型读权限", () => {
    expect(
      paletteActions(allow("public_models:write")).map((action) => action.label),
    ).toEqual(["新建公开模型"]);
    expect(
      paletteActions(allow("public_models:read", "upstream_models:read")).map(
        (action) => action.label,
      ),
    ).not.toContain("新建公开模型");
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
  it("新建动作落到对应入口：公开模型直达整页编辑器，其余带 ?new=1 与页签", () => {
    const paths = Object.fromEntries(
      paletteActions(() => true).map((action) => [action.label, action.path]),
    );
    expect(paths).toEqual({
      新建上游渠道: "/upstreams?new=1",
      新建公开模型: "/models/public/new",
      登记上游模型: "/models?tab=upstream&new=1",
      新建用户: "/users?new=1",
      新建角色: "/users?tab=roles&new=1",
      新建密钥: "/client-keys?new=1",
    });
    // ?new=1 是页面认的分派参数，不是动作组自己的状态。
    for (const [label, path] of Object.entries(paths)) {
      if (label === "新建公开模型") expect(path).toBe("/models/public/new");
      else expect(path).toMatch(/[?&]new=1$/);
    }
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

  it("三组固定入口在前（动作、运维、跳到页面），对象分组在后", () => {
    const groups = composePaletteGroups("", () => true, objectGroups);
    expect(groups.map((group) => group.heading)).toEqual(["动作", "运维", "跳到页面", "上游"]);
    expect(groups[0]?.items.map((item) => item.label)).toEqual(ALL_LABELS);
    expect(groups[3]?.items.map((item) => item.label)).toEqual(["openai-main"]);
  });

  it("无权限时三组固定入口都为空，对象分组照旧（整组不渲染交给渲染层）", () => {
    const groups = composePaletteGroups("", () => false, objectGroups);
    expect(groups.slice(0, 3).map((group) => group.items)).toEqual([[], [], []]);
    expect(groups[3]?.items).toHaveLength(1);
    const html = renderGroups(groups);
    expect(html).not.toContain("动作");
    expect(html).not.toContain("运维");
    expect(html).not.toContain("跳到页面");
    expect(html).toContain("openai-main");
  });

  it("query 同时过滤固定入口与对象", () => {
    const groups = composePaletteGroups("模型", () => true, objectGroups);
    expect(groups[0]?.items.map((item) => item.label)).toEqual(["新建公开模型", "登记上游模型"]);
    expect(groups[1]?.items).toEqual([]);
    expect(groups[2]?.items.map((item) => item.label)).toEqual(["模型管理", "模型试验"]);
    expect(groups[3]?.items).toEqual([]);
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

describe("对象命中的落地地址（票 153：直达对象页，否则列表页 + 定位参数）", () => {
  it("有详情路由的直达对象页：上游、有写权限的公开模型", () => {
    expect(paletteObjectPath.upstream("u1")).toBe("/upstreams/u1");
    expect(paletteObjectPath.publicModel("p1", true)).toBe("/models/public/p1");
  });

  it("没有详情路由的五类落到列表页，带上 focus 与落地页认识的页签/视图", () => {
    expect(paletteObjectPath.upstreamModel("m1")).toBe("/models?tab=upstream&focus=m1");
    // 公开模型详情要求写权限（规范 7.10）：没有就不深链，退回页签定位。
    expect(paletteObjectPath.publicModel("p1", false)).toBe("/models?tab=public&focus=p1");
    expect(paletteObjectPath.clientKey("k1")).toBe("/client-keys?focus=k1");
    expect(paletteObjectPath.user("u1")).toBe("/users?view=list&focus=u1");
    expect(paletteObjectPath.role("r1")).toBe("/users?tab=roles&focus=r1");
  });
});

describe("跳到页面组（票 153：与侧栏可见页面一一对应）", () => {
  const sidebarPaths = (can: (permission: string) => boolean) =>
    visibleNavSections(can).flatMap((section) => section.items.map((item) => item.path));

  it("权限齐全时就是侧栏的全部页面，顺序与路径都一致", () => {
    expect(palettePageLinks(() => true).map((page) => page.path)).toEqual(
      sidebarPaths(() => true),
    );
  });

  it("按同一套权限过滤：无权限的页面不出现", () => {
    const can = allow("users:read");
    const paths = palettePageLinks(can).map((page) => page.path);
    expect(paths).toEqual(sidebarPaths(can));
    expect(paths).toContain("/users");
    expect(paths).not.toContain("/upstreams");
    expect(palettePageLinks(() => false)).toEqual([]);
  });

  it("参数化路由跳父路径，不占侧栏的旧入口不在其中", () => {
    const paths = palettePageLinks(() => true).map((page) => page.path);
    expect(paths).toContain("/ops-settings");
    expect(paths).not.toContain("/settings");
    expect(paths.some((path) => path.includes(":"))).toBe(false);
  });
});

describe("运维动作组（票 153 / 规范 7.10）", () => {
  const labels = (granted: string[]) => paletteOpsActions(allow(...granted)).map((a) => a.label);

  it("权限齐全时给齐四条，落到各自动作所在的页签", () => {
    expect(
      Object.fromEntries(paletteOpsActions(() => true).map((action) => [action.label, action.path])),
    ).toEqual({
      充值: "/users?view=list",
      改价: "/models?tab=pricing",
      回滚配置版本: "/gateway-policies?tab=revisions",
      手动下发配置: "/ops-settings/runtime",
    });
  });

  it("充值是用户管理的写操作：只有 users:read 不出现", () => {
    expect(labels(["users:read"])).not.toContain("充值");
    expect(labels(["users:read", "users:update"])).toContain("充值");
  });

  it("改价要能开价目页签，且至少有成本价或售价之一的写权限", () => {
    expect(labels(["public_models:read", "upstream_models:read"])).not.toContain("改价");
    expect(
      labels(["public_models:read", "upstream_models:read", "upstream_models:write"]),
    ).toContain("改价");
    expect(
      labels(["public_models:read", "upstream_models:read", "public_models:write"]),
    ).toContain("改价");
  });

  it("回滚与手动下发都要 config:write，只读权限整条不出现", () => {
    expect(labels(["policies:read", "config:read"])).not.toContain("回滚配置版本");
    expect(labels(["policies:read", "config:read", "config:write"])).toContain("回滚配置版本");
    expect(labels(["settings:read"])).not.toContain("手动下发配置");
    expect(labels(["settings:read", "config:write"])).toContain("手动下发配置");
  });

  it("一条权限都没有时整组为空", () => {
    expect(paletteOpsActions(() => false)).toEqual([]);
  });
});

describe("斜杠聚焦搜索（规范 8.1）", () => {
  const press = (
    key: string,
    mods: Partial<{ meta: boolean; ctrl: boolean; alt: boolean }> = {},
  ) => ({
    key,
    metaKey: mods.meta ?? false,
    ctrlKey: mods.ctrl ?? false,
    altKey: mods.alt ?? false,
  });
  const page = { tagName: "BODY" };

  it("斜杠在任何非输入处打开面板并聚焦搜索", () => {
    expect(paletteShortcut(press("/"), page)).toBe("focus");
  });

  it("输入框、文本域、下拉与可编辑区域里斜杠是打字，不抢", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(paletteShortcut(press("/"), { tagName })).toBeNull();
    }
    expect(paletteShortcut(press("/"), { tagName: "DIV", isContentEditable: true })).toBeNull();
  });

  it("带修饰键的斜杠让给浏览器", () => {
    expect(paletteShortcut(press("/", { meta: true }), page)).toBeNull();
    expect(paletteShortcut(press("/", { ctrl: true }), page)).toBeNull();
    expect(paletteShortcut(press("/", { alt: true }), page)).toBeNull();
  });

  it("⌘K / Ctrl+K 开关面板，在输入框里也能用", () => {
    expect(paletteShortcut(press("k", { meta: true }), page)).toBe("toggle");
    expect(paletteShortcut(press("K", { ctrl: true }), { tagName: "INPUT" })).toBe("toggle");
    expect(paletteShortcut(press("k"), page)).toBeNull();
  });
});
