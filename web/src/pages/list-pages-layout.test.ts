import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * W11 票 81：列表页一屏布局的源码契约。
 *
 * 票 80 提供了地基（页面根 flex h-full min-h-0 flex-col、DataTable fill、
 * Tabs fill）；本票负责把这些页面接上，并用契约锁住接线方式，后续改动不能
 * 把某一页悄悄退回整页滚动：
 *   1. 页面根容器贴住视口：页内滚动，main 不滚；
 *   2. 页头 / 筛选条 shrink-0，表格 fill（表体自己滚、分页贴底）；
 *   3. 页签页（用户 / 策略）的内容区高度固定，切页签时主滚动容器不忽有忽无；
 *   4. 例外页（上游详情 + 改写规则编辑）保持整页滚动。
 */
const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), "utf8");

/** 取出一个 JSX 元素（含自闭合标签）的源码片段。 */
function jsxElements(text: string, tag: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${tag}\\b`, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const start = match.index;
    let i = start + tag.length + 1;
    let quote: string | null = null;
    let depth = 0;
    for (; i < text.length; i += 1) {
      const ch = text[i];
      if (quote !== null) {
        if (ch === "\\") {
          i += 1;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
      } else if (ch === ">" && depth === 0) {
        break;
      }
    }
    out.push(text.slice(start, i + 1));
  }
  return out;
}

/** 元素是否带某个布尔属性（fill / shrink-0 之类）。 */
const hasProp = (element: string, prop: string): boolean =>
  new RegExp(`(^|[\\s{])${prop}(?=[\\s}=])`).test(element);

/** 元素的 className 里是否包含给定的类。 */
const hasClass = (element: string, cls: string): boolean =>
  /className="[^"]*\b/.test(element) &&
  element.split("className=\"")[1]?.split('"')[0]?.split(/\s+/).includes(cls) === true;

describe("票 81：列表页根容器贴住视口", () => {
  const pages = [
    "./users.tsx",
    "./roles.tsx",
    "./gateway-policies.tsx",
    "./audits.tsx",
    "./client_keys.tsx",
    "./upstreams.tsx",
  ];

  // 页面直接渲染的表格，或它委托的面板里的表格（用户列表面板 / 配置版本页签）。
  const tableHosts: Record<string, string[]> = {
    "./users.tsx": ["../components/users/users-panel.tsx"],
    "./roles.tsx": [],
    "./gateway-policies.tsx": ["./config_revisions.tsx"],
    "./audits.tsx": ["../components/audits/auth-failures-panel.tsx"],
    "./client_keys.tsx": [],
    "./upstreams.tsx": [],
  };

  for (const page of pages) {
    it(`${page} 根容器是 flex h-full min-h-0 flex-col gap-4`, () => {
      expect(read(page)).toContain('className="flex h-full min-h-0 flex-col gap-4"');
    });

    it(`${page} 的表格都传 fill`, () => {
      const hosts = [page, ...(tableHosts[page] ?? [])];
      const tables = hosts.flatMap((host) => jsxElements(read(host), "DataTable"));
      expect(tables.length).toBeGreaterThan(0);
      for (const table of tables) {
        expect(hasProp(table, "fill")).toBe(true);
      }
    });
  }

  it("playground 桌面端根容器撑满可视高度（移动端仍整页滚）", () => {
    const text = read("./playground.tsx");
    expect(text).toContain('className="flex min-h-0 flex-col gap-3 lg:h-full"');
    // 不再用硬编码 calc 高度：行容器吃满根节点剩余高度。
    expect(text).not.toContain("lg:h-[calc(");
    expect(text).toContain('className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row"');
  });
});

describe("票 81：页头与工具条固定，不参与收缩", () => {
  const pages = [
    "./users.tsx",
    "./gateway-policies.tsx",
    "./audits.tsx",
    "./client_keys.tsx",
    "./upstreams.tsx",
    "./playground.tsx",
  ];

  for (const page of pages) {
    it(`${page} 的 PageHeader 是 shrink-0`, () => {
      const headers = jsxElements(read(page), "PageHeader");
      expect(headers.length).toBeGreaterThan(0);
      for (const header of headers) {
        expect(hasClass(header, "shrink-0")).toBe(true);
      }
    });
  }

  it("roles 页签的计数/刷新条与权限报错行固定", () => {
    const text = read("./roles.tsx");
    expect(text).toContain('className="flex shrink-0 flex-wrap items-center gap-2"');
    expect(text).toContain('className="shrink-0 text-2xs text-danger-text"');
  });

  it("审计页的视图页签与筛选行固定", () => {
    const text = read("./audits.tsx");
    expect(text).toContain('className="flex shrink-0 gap-1 border-b border-border"');
    expect(text).toContain('className="flex shrink-0 flex-wrap items-center gap-2"');
  });

  it("上游列表页的只读提示与筛选条固定", () => {
    const text = read("./upstreams.tsx");
    expect(text).toContain('className="shrink-0 rounded-lg border border-border');
    expect(text).toContain('className="flex shrink-0 flex-wrap items-center gap-2"');
  });
});

describe("票 81：页签内容区高度固定，切页签不跳动", () => {
  it("用户页两个面板都保持挂载，只切换显示类", () => {
    const text = read("./users.tsx");
    expect(text).toContain('className="shrink-0"\n        ariaLabel="用户管理分区"');
    expect(text).toContain(
      'className={active === "users" ? "flex min-h-0 flex-1 flex-col" : "hidden"}',
    );
    // 角色页签同样占满内容区（高度恒定）。
    expect(text).toContain('<div className="flex min-h-0 flex-1 flex-col">');
  });

  it("策略页内容区 flex-1 + min-h-0，三个表单页签各自内部滚动", () => {
    const text = read("./gateway-policies.tsx");
    expect(text).toContain('className="flex min-h-0 flex-1 flex-col overflow-hidden"');
    const scrollable = text.match(/"min-h-0 flex-1 overflow-y-auto"/g) ?? [];
    expect(scrollable).toHaveLength(3);
    expect(text).toContain(
      '<div className="flex min-h-0 flex-1 flex-col">\n            <ConfigRevisionsTab />',
    );
  });

  it("审计页两个视图各占一个填满的面板", () => {
    const text = read("./audits.tsx");
    expect(text).toContain("<AuthFailuresPanel />");
    const panel = read("../components/audits/auth-failures-panel.tsx");
    expect(panel).toContain('className="flex min-h-0 flex-1 flex-col gap-3"');
    expect(jsxElements(panel, "DataTable").every((table) => hasProp(table, "fill"))).toBe(true);
  });
});

describe("票 81：例外页保持整页滚动", () => {
  it("上游详情 / 改写规则编辑没有接入一屏布局", () => {
    const detail = read("./upstream_detail.tsx");
    expect(detail).not.toContain('className="flex h-full min-h-0 flex-col gap-4"');
    expect(jsxElements(detail, "DataTable").some((table) => hasProp(table, "fill"))).toBe(false);
  });
});
