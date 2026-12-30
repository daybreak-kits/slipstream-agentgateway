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

/** 取某一列的源码片段：从列定义声明起找它的 key，到下一列的 key 为止（列定义只有 TableColumn 一种形态）。 */
function columnSource(text: string, key: string): string {
  const start = text.indexOf(`key: "${key}"`, text.indexOf("TableColumn<"));
  if (start < 0) return "";
  const end = text.indexOf('key: "', start + 1);
  return text.slice(start, end < 0 ? text.length : end);
}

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
  element.split('className="')[1]?.split('"')[0]?.split(/\s+/).includes(cls) === true;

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

  it("playground 1280 起三栏撑满视口；1024–1279 会话+对话同排、参数下沉并由主区滚动", () => {
    const text = read("./playground.tsx");
    expect(text).toContain('className="flex min-h-0 flex-col gap-3 xl:h-full"');
    // 不写死像素/calc 高度：1280 起行容器吃满根节点剩余高度，1024 两行布局自然撑高由主区滚动。
    expect(text).not.toContain("lg:h-[calc(");
    expect(text).toContain(
      'className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row lg:flex-wrap xl:flex-nowrap"',
    );
    expect(text).toContain("lg:order-3 lg:w-full xl:w-96 xl:shrink-0 2xl:w-104");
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

  it("roles 页签的计数条与权限报错行固定", () => {
    const text = read("./roles.tsx");
    expect(text).toContain('className="shrink-0 text-2sm text-faint"');
    expect(text).toContain('className="flex shrink-0 flex-wrap items-center gap-2"');
    expect(text).toContain('className="text-2xs text-danger-text"');
  });

  it("审计页的视图页签（统一 TabBar）与筛选行固定", () => {
    const text = read("./audits.tsx");
    // 票 94 / 规范 7.9：并列视图用统一 TabBar，不再手写 role="tablist"。
    expect(text).toContain("<TabBar");
    expect(text).toContain('ariaLabel="审计视图"');
    expect(text).not.toContain('role="tablist"');
    // 票 162：筛选行不再由页面自建，改由列表工具条承载（计数走 filterCount）。
    expect(text).not.toContain('className="flex shrink-0 flex-wrap items-center gap-2"');
    expect(text).toContain("filterCount={activeTags.length}");
    expect(text).toContain("toolbar:");
  });

  it("上游列表页的只读提示固定；筛选控件改为 DataTable 工具条承载（票 92）", () => {
    const text = read("./upstreams.tsx");
    expect(text).toContain('className="shrink-0 rounded-lg border border-border');
    // 工具条不再由页面自建外层 div：搜索、状态筛选、批量动作与列设置同处 DataTable 工具条
    //（规范 6.7 筛选项放列表上方工具条；列设置必须与其它工具条动作同行）。
    expect(text).not.toContain('className="flex shrink-0 flex-wrap items-center gap-2"');
    expect(text).toContain("toolbar:");
    expect(text).toContain("toolbarEnd:");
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

  it("策略页内容区 flex-1 + min-h-0，三个现行滚动页签（流量策略/护栏/提示词注入）各自内部滚动", () => {
    const text = read("./gateway-policies.tsx");
    expect(text).toContain('className="flex min-h-0 flex-1 flex-col overflow-hidden"');
    const scrollable = text.match(/"min-h-0 flex-1 overflow-y-auto"/g) ?? [];
    // ticket 02：旧 MCP 表单页签已退场，滚动容器从 4 个减为 3 个。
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

describe("票 92：列表公共件在上游渠道列表落地（规范 6.7 / 8.2 / 13）", () => {
  const text = read("./upstreams.tsx");

  it("「新建上游渠道」在页头右侧，不再占工具条（规范 8.2）", () => {
    const headers = jsxElements(text, "PageHeader");
    expect(headers).toHaveLength(1);
    expect(headers[0]).toContain("actions={");
    expect(headers[0]).toContain("新建上游渠道");
    expect(headers[0]).toContain('navigate("/upstreams/new")');
    expect(text).not.toContain("新建上游渠道</Button>\n          </div>");
  });

  it("?new=1 打开时自动进入新建，读完把 new 从地址里去掉（刷新/返回不再弹）", () => {
    expect(text).toContain('import { useOpenNewFromQuery } from "@/lib/use-open-new-from-query"');
    expect(text).toContain("useOpenNewFromQuery(openNew)");
    expect(text).not.toContain('searchParams.get("new")');
    expect(text).toContain('navigate("/upstreams/new")');
  });

  it("上游标志是左冻结的标识列：sticky left + 宽度下限 13rem + 不换行（长名不折两行）", () => {
    const nameStart = text.indexOf('key: "name"');
    const aliasStart = text.indexOf('key: "alias"');
    expect(nameStart).toBeGreaterThan(-1);
    expect(aliasStart).toBeGreaterThan(nameStart);
    const nameColumn = text.slice(nameStart, aliasStart);
    expect(nameColumn).toContain('identifier: true');
    expect(nameColumn).toContain('width: "13rem"');
    expect(nameColumn).toContain("whitespace-nowrap");
    // 选择列在标识列左边，操作列仍是最右的冻结列（照现状顺序）。
    expect(text.indexOf('key: "select"')).toBeLessThan(nameStart);
    expect(text.indexOf('key: "actions"')).toBeGreaterThan(aliasStart);
    expect(text).toContain('sticky: "right"');
  });

  it("类型列按内容宽度收缩，不再占固定 8rem（维护者批注）", () => {
    const typeStart = text.indexOf('key: "type"');
    const keyCountStart = text.indexOf('key: "keyCount"');
    expect(typeStart).toBeGreaterThan(-1);
    const typeColumn = text.slice(typeStart, keyCountStart);
    expect(typeColumn).not.toContain('width: "8rem"');
    expect(typeColumn).toContain("ACTION_COLUMN_SIZING_CLASS");
    // 全称标签（Anthropic Messages）会撑到约 150px；列表用 shared.API_STYLE_SHORT 短名（Anthropic）后约 92-100px。
    expect(typeColumn).toMatch(/API_STYLE_SHORT\[row\.api_style\]/);
  });

  it("默认露出 7 列：密钥数默认收进列设置（规范 6.7）；列设置存储键由 DataTable 升版", () => {
    expect(text).toContain('defaultHidden={["keyCount"]}');
    expect(text).toContain('storageKey="slipstream.cols.upstreams"');
  });

  it("已选筛选条件用 FilterTags 显示在结果上方，可单删并带清除全部", () => {
    expect(text).toContain("FilterTags");
    expect(text).toContain("onClearAll");
    expect(text).toContain('key: "q"');
    expect(text).toContain('key: "status"');
    expect(text).toContain("filterTags={");
  });

  it("筛选、排序、页码、每页条数由 URL 状态管理（规范 13）", () => {
    expect(text).toContain("useListUrlState(");
    expect(text).toContain("filterDefaults:");
    expect(text).toContain('status: "all"');
    expect(text).toContain("pageSizeOptions: PAGE_SIZE_OPTIONS");
    expect(text).toContain("sortableColumns:");
    expect(text).not.toContain("useState<ServerSortState | null>(null)");
    expect(text).not.toContain("const [offset, setOffset] = useState(0)");
  });

  it("筛选后为空时空状态原样列出当前条件并给清除筛选（规范 11.3）", () => {
    expect(text).toContain("filterEmptyDescription(");
    expect(text).toContain("清除筛选");
  });
});

describe("票 94：用户 / 角色 / 审计列表对齐（规范 6.7 / 8.2 / 13）", () => {
  const users = read("./users.tsx");
  const usersPanel = read("../components/users/users-panel.tsx");
  const roles = read("./roles.tsx");
  const audits = read("./audits.tsx");
  const authPanel = read("../components/audits/auth-failures-panel.tsx");

  it("用户管理：新建动作在页头，随页签给「新建用户 / 新建角色」（规范 8.2）", () => {
    const headers = jsxElements(users, "PageHeader");
    expect(headers).toHaveLength(1);
    expect(headers[0]).toContain("actions={");
    expect(headers[0]).toContain("新建用户");
    expect(headers[0]).toContain("新建角色");
    expect(headers[0]).toContain("setUserCreateOpen(true)");
    expect(headers[0]).toContain("setRoleCreateOpen(true)");
    // 工具条只承载筛选与视图切换（票 162 的 filterCount）；面板内的「新建用户」只留在空态，
    // 入口动作统一在页头（票 94），计数条右侧是「刷新」（票 159）。
    expect(usersPanel).toContain("filterCount={tagsForView.length}");
    expect(usersPanel).not.toMatch(/toolbar:\s*\(\s*<Button/);
  });

  it("?new=1 读完删参数，按当前页签打开对应对话框；权限未定时先等（规范 8.2）", () => {
    expect(users).toContain('import { useOpenNewFromQuery } from "@/lib/use-open-new-from-query"');
    expect(users).toContain("useOpenNewFromQuery(openNew)");
    expect(users).not.toContain('searchParams.get("new")');
  });

  it("用户列表：筛选/排序/页码/每页条数走 URL 状态，?role= 并入筛选键（规范 13）", () => {
    expect(usersPanel).toContain("useListUrlState(");
    expect(usersPanel).toContain('role: ""');
    expect(usersPanel).toContain('status: "all"');
    expect(usersPanel).toContain("pageSizeOptions: PAGE_SIZE_OPTIONS");
    expect(usersPanel).toContain("sortableColumns: [...SORTABLE_COLUMNS]");
    expect(usersPanel).not.toContain("const [offset, setOffset] = useState(0)");
    expect(usersPanel).not.toContain("onRoleFilterChange");
    expect(usersPanel).toContain("filterTags={");
    expect(usersPanel).toContain("roleName.get(roleFilter)");
    // 空态原样列出当前条件（规范 11.3）。
    expect(usersPanel).toContain("filterEmptyDescription(");
    // 视图也进 URL：否则分享带筛选/页码的链接会落回树视图，参数看起来失效。
    expect(usersPanel).toContain('searchParams.get("view") === "list"');
    expect(usersPanel).toContain('params.set("view", "list")');
  });

  it("用户表标识列在最左并用 identifier 标记（维护者 2026-12-15 裁定不冻结）", () => {
    const userColumn = columnSource(usersPanel, "user");
    expect(userColumn).toContain("identifier: true");
    expect(userColumn).toContain('width: "13rem"');
  });

  it("角色列表：筛选/排序/页码写进 URL，用 DataTable 的 server 分页渲染本地切片（规范 13）", () => {
    expect(roles).toContain("useListUrlState(");
    expect(roles).toContain("ROLE_SORTABLE_COLUMNS");
    expect(roles).toContain("pagedRoles");
    // 服务端分页由 lib/table-server 的 serverPaging 唯一拼装（票 193）。
    expect(roles).toContain("serverPaging(");
    expect(roles).toContain("filterTags={");
    expect(roles).toContain("清除筛选");
    // 客户端全局筛选改为受控的 URL 搜索（同一份状态驱动标签与地址）。
    expect(roles).not.toContain("filterPlaceholder=");
  });

  it("角色表标识列在最左并用 identifier 标记（维护者 2026-12-15 裁定不冻结）", () => {
    const keyColumn = columnSource(roles, "key");
    expect(keyColumn).toContain("identifier: true");
    expect(keyColumn).toContain('width: "9rem"');
  });

  it("审计视图页签写进地址 ?tab=auth，无权限深链清理参数（规范 8.2）", () => {
    expect(audits).toContain("useSearchParams()");
    expect(audits).toContain('searchParams.get("tab")');
    expect(audits).toContain("withTabParam");
    expect(audits).toContain("canAuthFailures");
  });

  it("审计筛选与页码走 URL 状态，沿用票 53「回车/失焦才应用」的草稿交互（规范 13）", () => {
    expect(audits).toContain("useListUrlState(");
    expect(audits).toContain('filterDefaults: { actor: "", action: "", category: "" }');
    expect(audits).toContain("auditFilterValues({ actor: actorDraft, action: actionDraft })");
    expect(audits).toContain("filterTags={");
    expect(audits).toContain('key: "actor"');
    expect(audits).toContain('key: "action"');
  });

  it("审计按分类筛选：词表与后端 CATEGORIES 对齐，选项立即应用、可单删（票 129）", () => {
    expect(audits).toContain('{ value: "config", label: "配置下发" }');
    expect(audits).toContain('{ value: SELECT_ALL_VALUE, label: "全部分类" }');
    expect(audits).toContain('{ value: "channel", label: "上游渠道" }');
    expect(audits).toContain('{ value: "key", label: "密钥" }');
    expect(audits).toContain('listState.setFilter("category"');
    expect(audits).toContain('key: "category"');
    expect(audits).toContain("按分类筛选");
  });

  it("审计表时间列在最左并用 identifier 标记（维护者 2026-12-15 裁定不冻结）", () => {
    const auditsTime = columnSource(audits, "created_at");
    expect(auditsTime).toContain('className: "tnum"');
    expect(auditsTime).toContain("identifier: true");
    expect(auditsTime).toContain('width: "12rem"');
    const panelTime = columnSource(authPanel, "started_at");
    expect(panelTime).toContain("identifier: true");
    expect(panelTime).toContain('width: "12rem"');
  });

  it("认证失败面板四态齐全：loading + error + onRetry，页码进 URL（规范 11 / 13）", () => {
    expect(authPanel).toContain("loading={query.isPending}");
    expect(authPanel).toContain("onRetry={() => void query.refetch()}");
    expect(authPanel).toContain("emptyDescription=");
    expect(authPanel).toContain("useListUrlState(");
  });
});

describe("票 81：例外页保持整页滚动", () => {
  it("上游详情 / 改写规则编辑没有接入一屏布局", () => {
    const detail = read("./upstream_detail.tsx");
    expect(detail).not.toContain('className="flex h-full min-h-0 flex-col gap-4"');
  });
});

describe("票 135：上游详情的模型面板只留一条滚动区", () => {
  // 规范 6.2 判定顺序第 5 条：一页只有一张主表时表格填满剩余高度。
  it("模型面板的表格接一屏配方：面板根是 flex 列，表格传 fill", () => {
    const panel = read("../components/upstreams/models-panel.tsx");
    expect(panel).toContain('className="flex min-h-0 flex-1 flex-col gap-3"');
    const tables = jsxElements(panel, "DataTable");
    expect(tables.length).toBeGreaterThan(0);
    for (const table of tables) {
      expect(hasProp(table, "fill")).toBe(true);
    }
  });

  it("上游详情的页签内容区不再给模型面板套一层滚动", () => {
    const detail = read("./upstream_detail.tsx");
    expect(detail).toContain(
      'routingTab ? "flex min-h-0 flex-1 flex-col" : "min-h-0 flex-1 overflow-y-auto"',
    );
  });
});

describe("使用日志：筛选区是一张栅格，两行右端由列轨对齐（票 179）", () => {
  const text = read("./logs.tsx");
  // 只看工具条里的筛选区：工具条之外的按钮（延迟提示重试、空态清除）不归票 179 管。
  const block = text.slice(text.indexOf("<PageToolbar"), text.indexOf("</PageToolbar>"));
  const help = read("../components/logs/query-syntax-help.tsx");

  it("时间控件经占两列/占三列实测装不下后，按票 208 回退口径固定一档宽且区间完整可见（规范 6.4 第 7 条）", () => {
    // 回退形状 = 票 179 的第一行栅格（auto + 四份 1fr），时间控件固定一档宽。
    // 固定宽只允许 lg:w-96（384px）：浏览器实测占两列时 1024/1280 档可用文本只有
    // 148px / 234px、占三列 1024 档 264px，都装不下 41 字的起止区间（文本 287px）；
    // 回退口径的终点是「固定宽 + 区间完整可见」。
    expect(block).toContain("lg:grid-cols-[auto_repeat(4,minmax(0,1fr))]");
    expect(block).toContain('"col-span-2 w-full lg:col-span-1 lg:w-96 [&>button]:w-full"');
    // 负向：装不下区间的旧写死宽度类不得回流（含任意断点前缀——子串判定把 lg:w-44 一并拦住）。
    for (const fixedWidth of ["w-28", "w-40", "w-44", "w-56"]) {
      expect(block).not.toContain(fixedWidth);
    }
    // 换窗宽度不做过渡（规范 16.2：width 不可动画，transition-all 禁用）。
    expect(block).not.toMatch(/transition-(?:all|\[width\])/);
  });

  it("第二行吃同一张栅格的整行轨，右端对齐由列轨给，不再手写靠右", () => {
    expect(block).toContain('"col-span-full flex flex-wrap items-center justify-between gap-3"');
    expect(block).not.toContain("ml-auto");
  });

  it("两行在同一张栅格里：第二行不是栅格的兄弟，折叠也没被模板类顶掉", () => {
    const gridAt = block.indexOf('<div className="grid w-full');
    const rowTwoAt = block.indexOf("col-span-full");
    expect(gridAt).toBeGreaterThan(-1);
    expect(rowTwoAt).toBeGreaterThan(gridAt);
    // 栅格与第二行之间只该出现自闭合控件；出现 </div> 就说明第二行掉到栅格外面去了。
    expect(block.slice(gridAt, rowTwoAt)).not.toContain("</div>");
    // PageToolbar 靠 "hidden lg:flex" 折叠；bodyClassName 里再写显示类会把 hidden 顶掉，
    // 窄屏折叠就失效（票 179 实测：原来的 "block w-full space-y-4" 让 375 折不起来）。
    const bodyClasses = (block.match(/bodyClassName="([^"]*)"/)?.[1] ?? "")
      .split(" ")
      .filter(Boolean);
    for (const displayClass of ["block", "flex", "grid", "inline", "inline-flex", "hidden"]) {
      expect(bodyClasses).not.toContain(displayClass);
    }
  });

  it("按钮组瘦身：查询语法改关键词框旁的图标按钮并带可访问名称，重置只在有已启用筛选时出现", () => {
    const keywordAt = block.indexOf("<Input");
    const syntaxAt = block.indexOf("<QuerySyntaxHelp");
    expect(keywordAt).toBeGreaterThan(0);
    expect(syntaxAt).toBeGreaterThan(keywordAt);
    expect(help).toContain("<IconButton");
    expect(help).toContain('aria-label="查看查询语法"');
    expect(help).not.toContain("<Button");
    expect(block).toContain("{activeTags.length > 0 ? (");
  });

  it("关键词框不再等宽、不再压字号，与输入类控件一致（规范 7.4）", () => {
    expect(block).toContain('"min-w-0 max-w-3xl flex-1"');
    expect(block).not.toContain('"h-9 min-w-0');
    expect(block).not.toContain("font-mono");
  });

  it("折叠行按钮与展开后的控件同档（规范 4.2），开合不跳档", () => {
    expect(block).not.toContain("h-8");
    const panel = read("../components/governance/panel.tsx");
    const toolbar = panel.slice(
      panel.indexOf("export function PageToolbar"),
      panel.indexOf("interface ErrorStateProps"),
    );
    expect(toolbar).not.toContain('size="sm"');
  });

  it("列设置入口落在第二行按钮组末尾，由 DataTable portal 渲染", () => {
    const columnSettingsAt = text.indexOf('id="logs-column-settings"');
    const refreshAt = text.indexOf('"正在拉取…" : "刷新"');
    expect(columnSettingsAt).toBeGreaterThan(refreshAt);
    expect(text).toContain('columnSettingsPortal="logs-column-settings"');
  });

  it("页面上不再出现回流说明与上次回流时间（拉取结果改走 toast）", () => {
    expect(text).not.toContain("回流");
    expect(text).not.toContain("LogsPullNote");
    expect(text).toContain("toast.success");
    expect(text).toContain("toast.warning");
  });
});

/**
 * 票 153 的定位参数（?focus=<id>）在六个列表页上的接线契约。
 *
 * 坑：`focusRow` 收到的是一个判据函数，传 `(row) => row.id === focusId` 时，
 * focusId 为 null 也仍然「是个函数」，DataTable 就当成已有定位目标，于是没带
 * 定位参数时每一页都挂一条「定位的记录不在当前页」的假提示（隔离站实测）。
 * 因此判据必须整体按 focusId 有无来传：没有参数就是 undefined。
 */
describe("列表页定位参数：没带 focus 时不得进入定位态", () => {
  const cases: [string, string][] = [
    ["src/pages/client_keys.tsx", "row.id === focusId"],
    ["src/pages/logs.tsx", "row.event_id === focusId"],
    ["src/pages/roles.tsx", "role.id === focusId"],
    ["src/components/users/users-panel.tsx", "row.id === focusId"],
    ["src/components/models/public-models-tab.tsx", "row.id === focusId"],
    ["src/components/models/upstream-models-tab.tsx", "row.id === focusId"],
  ];

  for (const [file, predicate] of cases) {
    it(file + " 的 focusRow 以 focusId 为条件", () => {
      const text = read("../" + file.replace(/^src\//, ""));
      // 判据必须整体挂在 focusId 上：没给定位参数时传 undefined，DataTable 才不进定位态。
      expect(text).toContain("focusRow={focusId ? (");
      expect(text).toContain(predicate + " : undefined}");
      // 反向：出现无条件的 focusRow={(x) => ...} 就是回退到假提示的写法。
      expect(text).not.toMatch(/focusRow=\{\(\w+\) => /);
    });
  }
});
