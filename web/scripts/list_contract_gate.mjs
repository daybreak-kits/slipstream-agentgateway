#!/usr/bin/env node
/**
 * 列表契约门禁（票 136；规范 6.2、7.7、13、17.6；DESIGN.md 第 20 节）。
 *
 * 三条曾经踩过的问题，改前会红：
 *   检查一 列表渲染的行数与后端 total 对得上，能翻到最后一页（票 133 修的那类
 *          「只取第一页再客户端过滤/分页」）；
 *   检查二 单个页面里未登记的竖向滚动容器为 0 个（票 135 修的那类双滚动条）；
 *   检查三 数据量可能很大的列表给出批量动作，且批量删除走确认（票 134）。
 *
 * 只做静态结构核对，不依赖浏览器与构建产物，因此在默认门禁里跑（19.4）。
 * 覆盖范围写在 DESIGN.md 第 20 节「不占 G 编号」段落；登记表与 DESIGN.md 第 6 节
 * 的内部滚动登记一一对应，登记被删掉或对应实现消失时在这里变红。
 *
 * 用法：node web/scripts/list_contract_gate.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => readFileSync(join(repoRoot, rel), "utf8");

/** 去掉整行注释与块注释：注释里提到的类名不算滚动容器。 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => (line.trimStart().startsWith("//") ? "" : line))
    .join("\n");
}

const source = (rel) => stripComments(read(rel));

// 竖向滚动：overflow-auto / overflow-scroll / overflow-y-auto / overflow-y-scroll。
// 横向溢出（overflow-x-*）是表格内部的事，不算页面级滚动容器（规范 6.2）。
const SCROLL = /overflow-(?:y-)?(?:auto|scroll)\b/g;
const scrollCount = (text) => (text.match(SCROLL) ?? []).length;
const scrollHit = (text) => !!text.match(SCROLL);

const results = [];
const fail = (check, name, detail) => results.push({ check, name, detail, ok: false });
const pass = (check, name, detail) => results.push({ check, name, detail, ok: true });

// —— 检查一：列表取数完整性（规范 7.7 表格、13 URL 即状态、17.6 分页数据）——
// table："paging" = DataTable 的 paging={{ mode: "server" … }}；"server" = 表格自带的 server={{ … }}
const LISTS = [
  {
    id: "上游详情 · 路由与模型",
    module: "web/src/components/upstreams/models-panel.tsx",
    table: "paging",
    urlState: true,
  },
  {
    id: "模型管理 · 上游模型",
    module: "web/src/components/models/upstream-models-tab.tsx",
    table: "server",
    urlState: true,
  },
  {
    id: "模型管理 · 公开模型",
    module: "web/src/components/models/public-models-tab.tsx",
    table: "server",
    urlState: true,
  },
  {
    id: "模型管理 · 价目 · 上游进价",
    module: "web/src/components/pricing/upstream-prices.tsx",
    table: "server",
  },
  {
    id: "模型管理 · 价目 · 缓存价",
    module: "web/src/components/pricing/cache-prices.tsx",
    table: "server",
  },
  {
    id: "模型管理 · 价目 · 公开售价",
    module: "web/src/components/pricing/public-prices.tsx",
    table: "server",
  },
  {
    id: "用户管理 · 用户列表",
    module: "web/src/components/users/users-panel.tsx",
    table: "paging",
    urlState: true,
  },
];

function checkPaging(list) {
  const text = source(list.module);
  const missing = [];
  // 票 193：服务端分页统一由 lib/table-server 的 serverPaging 拼装（含 hasActiveFilters），
  // 页面自己不再写 mode: "server" 与 offset↔页码换算。
  const serverPaging =
    /serverPaging\(\{/.test(text) || /server=\{\{/.test(text);
  if (!serverPaging) missing.push("分页不是服务端模式");
  if (!/\.data\?\.total/.test(text)) missing.push("总数没取后端 total");
  if (!/onOffsetChange:|onPageChange:/.test(text)) missing.push("没有翻页回调");
  if (!/onPageSizeChange:/.test(text)) missing.push("没有每页条数回调");
  // offset / pageSize 进 queryKey，翻页才会重新取数（否则只是本地切片）。
  if (!/queryKey:\s*\[[^\]]*\boffset\b[^\]]*\]/.test(text))
    missing.push("翻页参数没进请求键");
  if (/\brows\.slice\(/.test(text)) missing.push("对当前页做了客户端切片");
  if (list.urlState) {
    if (!/useListUrlState\(/.test(text)) missing.push("分页与筛选没写进 URL");
    if (!/pageSizeOptions:\s*PAGE_SIZE_OPTIONS/.test(text))
      missing.push("每页条数不是规范档位");
  }
  if (missing.length === 0) pass(1, list.id, "服务端分页 + 后端 total + 可翻页");
  else fail(1, list.id, missing.join("、"));
}
for (const list of LISTS) checkPaging(list);

// —— 检查二：单页可滚动容器（规范 6.2；例外按 DESIGN.md 第 6 节登记）——
// 例外登记：每条对应 DESIGN.md 第 6 节的一处内部滚动，必须真的还存在。
const SCROLL_EXCEPTIONS = [
  {
    id: "价目页签的竖向滚动",
    module: "web/src/components/pricing/pricing-tab.tsx",
    slot: "pricing-sections",
  },
  {
    id: "公开模型自动组的候选列表",
    module: "web/src/components/models/public-models-tab.tsx",
    slot: "auto-models-list",
  },
  { id: "模型试验 · 结果区", module: "web/src/pages/playground.tsx" },
  {
    id: "模型试验 · 参数面板",
    module: "web/src/components/playground/params-panel.tsx",
  },
  {
    id: "模型试验 · 会话列表",
    module: "web/src/components/playground/session-list.tsx",
  },
  {
    id: "模型试验 · 模型选择弹窗的候选列表",
    module: "web/src/components/playground/model-dialog.tsx",
    slot: "model-dialog-list",
  },
];

// fillTable：主表吃满高度、滚动只留在表体，此时页面上不允许再有别的滚动容器。
// allowUnregistered：显式声明的未登记滚动容器上限，缺省 0（旧的「非 fill 最多 1 个」容忍已删除）。
const SURFACES = [
  {
    id: "上游详情 · 路由与模型",
    modules: ["web/src/components/upstreams/models-panel.tsx"],
    fillTable: true,
  },
  {
    id: "模型管理 · 上游模型",
    modules: ["web/src/components/models/upstream-models-tab.tsx"],
    fillTable: true,
  },
  {
    id: "模型管理 · 公开模型",
    modules: ["web/src/components/models/public-models-tab.tsx"],
    fillTable: true,
  },
  {
    id: "模型管理 · 价目",
    modules: [
      "web/src/components/pricing/pricing-tab.tsx",
      "web/src/components/pricing/upstream-prices.tsx",
      "web/src/components/pricing/cache-prices.tsx",
      "web/src/components/pricing/public-prices.tsx",
    ],
  },
  {
    id: "模型试验",
    modules: [
      "web/src/pages/playground.tsx",
      "web/src/components/playground/params-panel.tsx",
      "web/src/components/playground/session-list.tsx",
    ],
    expectExceptions: 3,
  },
  {
    id: "模型试验 · 模型选择弹窗",
    modules: ["web/src/components/playground/model-dialog.tsx"],
    expectExceptions: 1,
  },
  {
    // 浮层正文：弹窗/抽屉的 DialogContent / SheetContent 是固定壳，滚动只由
    // DialogBody / SheetBody / AlertDialogBody 原语承担，调用点文件不得自带滚动。
    id: "浮层正文",
    modules: [
      "web/src/components/upstreams/discover-dialog.tsx",
      "web/src/components/models/modelsdev-bind-dialog.tsx",
      "web/src/components/pricing/price-io.tsx",
      "web/src/components/logs/query-syntax-help.tsx",
      "web/src/components/logs/log-detail-drawer.tsx",
      "web/src/components/roles/role-drawer.tsx",
      "web/src/pages/audits.tsx",
      "web/src/pages/config_revisions.tsx",
      "web/src/components/models/upstream-model-drawer.tsx",
    ],
    allowUnregistered: 0,
    expectExceptions: 0,
  },
];

function checkSurface(surface) {
  const texts = new Map(surface.modules.map((rel) => [rel, source(rel)]));
  let scrolls = 0;
  for (const text of texts.values()) scrolls += scrollCount(text);

  const registered = SCROLL_EXCEPTIONS.filter((e) =>
    surface.modules.includes(e.module)
  );
  const stale = registered.filter((e) => {
    const text = texts.get(e.module);
    if (scrollCount(text) === 0) return true;
    if (e.slot && !text.includes('data-slot="' + e.slot + '"')) return true;
    return false;
  });
  const unregistered = scrolls - registered.length;
  // 每个 surface 显式声明允许多少未登记滚动（默认 0，不按是否 fill 放宽）。
  const allowUnregistered = surface.allowUnregistered ?? 0;

  const problems = [];
  // 主表吃满高度是「只留表体一条滚动」的另一半：不接 fill，表体会在自己的矮窗口里另滚一条。
  if (surface.fillTable && !/\n\s*fill\b/.test(texts.get(surface.modules[0])))
    problems.push("主表没接 fill，表体会另起一条滚动");
  if (stale.length > 0)
    problems.push("登记例外已失效：" + stale.map((e) => e.id).join("、"));
  if (unregistered > allowUnregistered)
    problems.push(
      "未登记的竖向滚动容器 " +
        unregistered +
        " 个（允许 " +
        allowUnregistered +
        " 个）"
    );
  if (
    surface.expectExceptions !== undefined &&
    registered.length !== surface.expectExceptions
  )
    problems.push(
      "登记例外应为 " +
        surface.expectExceptions +
        " 处，实际 " +
        registered.length +
        " 处"
    );

  if (problems.length === 0) {
    const detail =
      "未登记滚动容器 " +
      Math.max(unregistered, 0) +
      " 个" +
      (registered.length > 0 ? "，登记例外 " + registered.length + " 处" : "");
    pass(2, surface.id, detail);
  } else {
    fail(2, surface.id, problems.join("；"));
  }
}
for (const surface of SURFACES) checkSurface(surface);

// 页面骨架：路由与模型页签的内容区不能再套一层滚动（票 135）。
const detailPage = source("web/src/pages/upstream_detail.tsx");
const routingBranch = detailPage.match(/routingTab\s*\?\s*"([^"]*)"/);
if (!routingBranch) {
  fail(
    2,
    "上游详情 · 页签内容区",
    "找不到 routingTab 的条件类名，无法确认路由与模型页签不自己滚"
  );
} else if (scrollHit(routingBranch[1])) {
  fail(
    2,
    "上游详情 · 页签内容区",
    "路由与模型页签的内容区仍自己滚，会与表体叠成两条滚动"
  );
} else {
  pass(2, "上游详情 · 页签内容区", "路由与模型页签不自己滚，高度交给表格");
}

if (scrollHit(source("web/src/pages/models.tsx"))) {
  fail(2, "模型管理 · 页面骨架", "页面根自己滚，三个页签会各自再滚一次");
} else {
  pass(2, "模型管理 · 页面骨架", "页面根不滚，滚动收在页签内容区");
}

// —— 检查三：大数据量列表的批量动作（规范 7.7 批量操作条；10.3 破坏性动作）——
// 用户表等票 154 落地后再纳入（票面写明）。
const BULK_TARGETS = [
  { id: "上游详情 · 路由与模型", module: "web/src/components/upstreams/models-panel.tsx" },
  { id: "模型管理 · 上游模型", module: "web/src/components/models/upstream-models-tab.tsx" },
  { id: "模型管理 · 公开模型", module: "web/src/components/models/public-models-tab.tsx" },
  { id: "用户管理 · 用户列表", module: "web/src/components/users/users-panel.tsx" },
];

// 选择列表头（默认 aria「全选当前列表」）收在 table-selection 里，页面只接线（票 193）：
// 单独核对共享组件，逐页只核对是否用了它。
const selectionComponent = source("web/src/components/table-selection.tsx");
if (
  /headerLabel = "全选当前列表"/.test(selectionComponent) &&
  /aria-label=\{headerLabel\}/.test(selectionComponent)
) {
  pass(3, "选择列共享组件", "表头默认带「全选当前列表」的 aria-label");
} else {
  fail(3, "选择列共享组件", "共享选择列没有「全选当前列表」的默认 aria-label");
}

function checkBulk(target) {
  const text = source(target.module);
  const missing = [];
  if (!/useState<Set<string>>\(/.test(text))
    missing.push("没有整页共用的选中集合");
  if (!/selectionColumn[<(]/.test(text) || !/onToggleAll:/.test(text))
    missing.push("没有全选当前列表的选择列（selectionColumn）");
  if (!/selected(?:\.size|Rows\.length)\s*>\s*0/.test(text))
    missing.push("批量操作条没有按选中数出现");
  if (!/批量删除/.test(text)) missing.push("没有批量删除");
  if (!/batchDeleteOpen/.test(text) || !/<ConfirmDialog/.test(text))
    missing.push("批量删除没有确认弹窗");
  // 用户批量写统一经 funds-write.submitUserBatch 生成 body；须同时证明页面传的是选中集合且 helper 真正写入 ids。
  const viaFundsHelper =
    /submitUserBatch\(controlPlane\.users,\s*selected,\s*vars\)/.test(text) &&
    /ids:\s*Array\.from\(ids\)/.test(source("web/src/lib/funds-write.ts"));
  if (!/ids:\s*(?:Array\.from\(selected\)|selectedIds)/.test(text) && !viaFundsHelper)
    missing.push("批量请求没带上选中的 id");
  if (missing.length === 0) pass(3, target.id, "选择列 + 批量条 + 确认弹窗");
  else fail(3, target.id, missing.join("、"));
}
for (const target of BULK_TARGETS) checkBulk(target);

// —— 汇总 ——
const TITLES = {
  1: "检查一 · 列表行数与后端总数一致（规范 7.7、13、17.6）",
  2: "检查二 · 单页不允许未登记的竖向滚动容器（规范 6.2）",
  3: "检查三 · 大数据量列表有批量动作（规范 7.7、10.3）",
};
let current = 0;
for (const item of results) {
  if (item.check !== current) {
    current = item.check;
    if (current > 1) console.log("");
    console.log(TITLES[current]);
  }
  console.log(
    (item.ok ? "ok   " : "FAIL ") + item.name + "：" + item.detail
  );
}

const failed = results.filter((r) => !r.ok);
console.log("");
if (failed.length > 0) {
  console.log(
    "列表契约：3 条检查 / " +
      results.length +
      " 项，FAIL " +
      failed.length +
      " 项（登记方式见 DESIGN.md 第 20 节）"
  );
  process.exitCode = 1;
} else {
  console.log("列表契约：3 条检查 / " + results.length + " 项全部通过");
}
