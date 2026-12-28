#!/usr/bin/env node
/**
 * 09 ticket 门禁：语义色 token、字段级脏标记原语与 toast 统一策略。
 *
 * 纯函数边界另有 src 下的 vitest 单测（frontend-test 门禁）；本脚本沿用 check-ui-foundation
 * 的做法：用 Vite 的 SSR 加载器把真实 TS/TSX 编译进内存，断言设计 token、纯函数行为与组件 SSR
 * 出的 DOM/class；再对外层页面做源码接线契约（哪些表单用了原语、哪些操作行用了语义按钮）。
 *
 * 规范 19.4 的检查映射见 DESIGN.md 第 20 节。本脚本负责的编号与条款：
 *   G-01 部分  裸值：只对 HoverInfo 一个组件扫魔法色值（规范 0.4、2.3；不是全站扫描，存量见第 20 节）
 *   G-04 部分  原生控件：行内编辑流等处不得手写 <button>（规范 0.3、7.9、18.2；不是全站扫描）
 *   G-05 部分  图标按钮 aria-label：只覆盖关键控件（规范 15.2、7.2；outline:none 的全站扫描在 check-ui-foundation）
 *   G-06 部分  label 与禁用原因：只覆盖冷却面板、受保护账号、只读原因等具体位置（规范 7.5、12）
 *   toast 时长与关闭按钮：规范 10.2、ADR-052（不在 19.4 的 G 编号里；取值见 DESIGN.md 第 7 节；
 *     notify 的接线行为由 src/lib/notify.test.ts 的 vitest 行为断言覆盖，本脚本只保留 Toaster 接线）
 *
 * 用法：node scripts/check-semantic-dirty.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(webRoot, p), "utf8");
const MODEL_TAB_SOURCES = ["src/pages/models.tsx", "src/components/models/upstream-models-tab.tsx", "src/components/models/public-models-tab.tsx"];
const readModels = () => MODEL_TAB_SOURCES.map(read).join("");

const checks = [];
const check = (name, fn) => checks.push({ name, fn });
const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};
const includesAll = (haystack, needles, label) => {
  const missing = needles.filter((needle) => !haystack.includes(needle));
  expect(missing.length === 0, label + " 缺少：" + missing.join("、"));
};

// ---------- 1. 语义 token（index.css） ----------
check("index.css：语义五档补齐 text/soft 三件套并映射到 @theme（规范 2.3）", () => {
  const css = read("src/index.css");
  includesAll(
    css,
    [
      "--info: #1d4ed8;",
      "--info-text: #1d4ed8;",
      "--info-soft: #dbeafe;",
      "--neutral: #475569;",
      "--neutral-text: #475569;",
      "--neutral-soft: #f1f5f9;",
      "--info: #60a5fa;",
      "--info-text: #93c5fd;",
      "--info-soft: #172554;",
      "--neutral: #94a3b8;",
      "--neutral-text: #94a3b8;",
      "--neutral-soft: #1e293b;",
      "--color-info: var(--info);",
      "--color-info-text: var(--info-text);",
      "--color-info-soft: var(--info-soft);",
      "--color-neutral: var(--neutral);",
      "--color-neutral-text: var(--neutral-text);",
      "--color-neutral-soft: var(--neutral-soft);",
    ],
    "语义 token",
  );
  expect(!css.includes("--info: #5b6573"), "旧的灰色 --info 必须收敛为信息蓝");
  expect(!css.includes("rgba(96, 165, 250, 0.14)"), "深色浅底必须用实色（规范 2.3）");
});

// ---------- 2. 纯函数/模块契约 ----------
let server;
const load = async (id) => server.ssrLoadModule(id);
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const render = (element) =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(MemoryRouter, null, element),
    ),
  );

check("semantic-tone：五档 tone 与文字/底色/描边工具类映射", async () => {
  const { SEMANTIC_TONES, TONE_TEXT, TONE_SOFT_BG, TONE_BORDER, toneText } = await load(
    "/src/lib/semantic-tone.ts",
  );
  expect(
    JSON.stringify([...SEMANTIC_TONES]) ===
      JSON.stringify(["success", "warning", "info", "danger", "neutral"]),
    "SEMANTIC_TONES 必须是 success/warning/info/danger/neutral 五档",
  );
  includesAll(TONE_TEXT, [], "");
  expect(TONE_TEXT.success === "text-success-text", "success 文字色");
  expect(TONE_TEXT.warning === "text-warning-text", "warning 文字色");
  expect(TONE_TEXT.info === "text-info-text", "info 文字色必须是信息蓝 token");
  expect(TONE_TEXT.danger === "text-danger-text", "danger 文字色");
  expect(TONE_TEXT.neutral === "text-neutral-text", "neutral 文字色");
  expect(TONE_SOFT_BG.success === "bg-success-soft", "success 浅底");
  expect(TONE_SOFT_BG.warning === "bg-warning-soft", "warning 浅底");
  expect(TONE_SOFT_BG.info === "bg-info-soft", "info 浅底");
  expect(TONE_SOFT_BG.danger === "bg-danger-soft", "danger 浅底");
  expect(TONE_SOFT_BG.neutral === "bg-neutral-soft", "neutral 浅底");
  expect(TONE_BORDER.warning === "border-warning", "warning 描边");
  expect(toneText("info") === "text-info-text", "toneText helper");
});

check("icons.ACTION_TONES：七个语义动词映射 + 全量图标都有 tone", async () => {
  const { ACTION_ICONS, ACTION_TONES } = await load("/src/lib/icons.ts");
  const expected = {
    enable: "success",
    disable: "warning",
    cooldown: "warning",
    releaseCooldown: "success",
    testConnection: "info",
    delete: "danger",
    edit: "neutral",
  };
  for (const [key, tone] of Object.entries(expected)) {
    expect(
      ACTION_TONES[key] === tone,
      "ACTION_TONES." + key + " 必须是 " + tone + "，实际 " + ACTION_TONES[key],
    );
  }
  const tones = new Set(["success", "warning", "info", "danger", "neutral"]);
  for (const key of Object.keys(ACTION_ICONS)) {
    expect(tones.has(ACTION_TONES[key]), "ACTION_TONES 缺少 " + key + " 或 tone 非法");
  }
});

// ---------- 3. 语义组件 SSR 契约 ----------
check("ActionButton：动作=图标 + 语义文字色 + 文案", async () => {
  const { ActionButton } = await load("/src/components/ui/action-button.tsx");
  const cases = {
    enable: "text-success-text",
    disable: "text-warning-text",
    cooldown: "text-warning-text",
    releaseCooldown: "text-success-text",
    testConnection: "text-info-text",
    delete: "text-danger-text",
    edit: "text-neutral-text",
  };
  for (const [action, toneClass] of Object.entries(cases)) {
    const html = render(
      createElement(ActionButton, { action, onClick: () => {} }, "动作" + action),
    );
    expect(html.includes(toneClass), action + " 必须带 " + toneClass);
    expect(html.includes("<svg"), action + " 必须带图标（不能只靠颜色）");
    expect(html.includes("动作" + action), action + " 必须保留文字标签");
  }
});

check("Badge tone=info：信息蓝底 + 信息蓝字", async () => {
  const { Badge } = await load("/src/components/ui/badge.tsx");
  const html = render(createElement(Badge, { tone: "info" }, "测试"));
  expect(
    html.includes("bg-info-soft") && html.includes("text-info-text"),
    "Badge info 必须是信息蓝三件套，实际：" + html,
  );
});

check("Alert variant=info：信息蓝底 + Info 图标", async () => {
  const { Alert } = await load("/src/components/ui/alert.tsx");
  const html = render(createElement(Alert, { variant: "info" }, "提示"));
  expect(
    html.includes("bg-info-soft") && html.includes("text-info-text"),
    "Alert info 必须是信息蓝三件套，实际：" + html,
  );
  expect(html.includes("<svg"), "Alert info 必须带图标");
});

// ---------- 4. 脏标记原语 ----------
check("diffFields：默认 Object.is、baseline=null 空集、equals 覆盖", async () => {
  const { diffFields, sameArray, sameSet, sameJson } = await load("/src/lib/dirty-fields.ts");
  const changed = diffFields({ name: "a", count: 1 }, { name: "a", count: 2 });
  expect(changed.size === 1 && changed.has("count"), "只应把变化的字段标脏");
  expect(diffFields({ name: "a" }, { name: "a" }).size === 0, "完全相同时不应有脏字段");
  expect(diffFields(null, { name: "a" }).size === 0, "baseline 为 null（新表单）时不标脏");
  const withSet = diffFields(
    { permissions: new Set(["a"]) },
    { permissions: new Set(["a"]) },
    { equals: { permissions: sameSet } },
  );
  expect(withSet.size === 0, "sameSet 覆盖后内容相同的 Set 不应标脏");
  const setChanged = diffFields(
    { permissions: new Set(["a"]) },
    { permissions: new Set(["a", "b"]) },
    { equals: { permissions: sameSet } },
  );
  expect(setChanged.has("permissions"), "Set 内容变化必须标脏");
  expect(sameArray([1, 2], [1, 2]) === true, "sameArray 内容相同");
  expect(sameArray([1, 2], [2, 1]) === false, "sameArray 顺序不同");
  expect(sameJson({ a: 1 }, { a: 1 }) === true, "sameJson 结构相同");
});

check("useDirtyFields：返回 dirtyFields/dirtyCount/isDirty/isDirtyField", async () => {
  const { useDirtyFields } = await load("/src/lib/use-dirty-fields.ts");
  function Probe(props) {
    const state = useDirtyFields(props.baseline, props.current);
    return createElement(
      "span",
      { "data-dirty": state.isDirty ? "true" : "false" },
      JSON.stringify({
        count: state.dirtyCount,
        fields: [...state.dirtyFields].sort(),
        isDirty: state.isDirty,
        name: state.isDirtyField("name"),
      }),
    );
  }
  const html = render(
    createElement(Probe, {
      baseline: { name: "a", title: "x" },
      current: { name: "a", title: "y" },
    }),
  );
  expect(html.includes("&quot;title&quot;"), "dirtyFields 必须含 title，实际：" + html);
  expect(
    html.includes("count&quot;:1") && html.includes("isDirty&quot;:true"),
    "dirtyCount 必须为 1 且 isDirty=true，实际：" + html,
  );
  expect(html.includes("&quot;name&quot;:false"), "未变化的 name 不应标脏，实际：" + html);
});

check(
  "DirtyField：脏时浅底 + 已修改点 + 撤销该项、无左侧警示线（W7 A 方案）；干净时不渲染标记",
  async () => {
    const { DirtyField } = await load("/src/components/ui/dirty-field.tsx");
    const input = createElement("input", { defaultValue: "v", "aria-label": "字段" });
    const dirtyHtml = render(
      createElement(DirtyField, { dirty: true, onReset: () => {}, children: input }),
    );
    includesAll(dirtyHtml, ["bg-warning-soft", "已修改", "撤销该项", "dirty-marker"], "脏字段标记");
    expect(dirtyHtml.includes("<svg"), "撤销该项按钮必须带图标");
    expect(
      !dirtyHtml.includes("恢复该项") && !dirtyHtml.includes(">恢复<"),
      "脏字段的「恢复」必须改叫「撤销」（规范 9.4 / 票 97）",
    );
    expect(
      !dirtyHtml.includes("dirty-bar"),
      "W7 ticket 12：脏字段不得再渲染左侧 2px 警示线（dirty-bar）",
    );
    expect(!dirtyHtml.includes("w-0.5"), "不得以任何竖条元素变相恢复左侧警示线");
    const cleanHtml = render(
      createElement(DirtyField, { dirty: false, onReset: () => {}, children: input }),
    );
    expect(!cleanHtml.includes("已修改"), "干净字段不应出现「已修改」");
    expect(!cleanHtml.includes("bg-warning-soft"), "干净字段不应有警示浅底");
    expect(cleanHtml.includes("<input"), "干净字段仍需渲染子内容");
  },
);

check(
  "DirtyCountBadge/DirtySummary/DirtySaveButton/DirtyFooter：计数、保存中与中性禁用",
  async () => {
    const { DirtyCountBadge, DirtySummary, DirtySaveButton, DirtyFooter } = await load(
      "/src/components/ui/dirty-field.tsx",
    );
    // W8 票06：计数徽章改用固定槽——0 项时槽位仍在（徽章不出现也不让标题行换行/变高）。
    const cleanSlot = render(createElement(DirtyCountBadge, { count: 0 }));
    includesAll(
      cleanSlot,
      ['data-slot="dirty-count-slot"', "shrink-0", "w-24"],
      "0 项时仍保留固定槽",
    );
    expect(!cleanSlot.includes("项未保存"), "0 项时槽内不渲染计数文案（不留假徽章）");
    expect(cleanSlot.includes('aria-hidden="true"'), "空槽必须对读屏隐藏");
    const countHtml = render(createElement(DirtyCountBadge, { count: 3 }));
    includesAll(
      countHtml,
      ["3 项未保存", "bg-warning-soft", 'data-slot="dirty-count-slot"', 'data-slot="dirty-count"'],
      "未保存计数徽章",
    );
    expect(!countHtml.includes('aria-hidden="true"'), "有计数时徽章不得对读屏隐藏");
    const summaryHtml = render(createElement(DirtySummary, { count: 2, onResetAll: () => {} }));
    includesAll(summaryHtml, ["未保存 2 项", "撤销全部"], "底部未保存摘要");
    expect(
      !summaryHtml.includes("恢复全部"),
      "底部摘要的「恢复全部」必须改叫「撤销全部」（规范 9.4 / 票 97）",
    );
    includesAll(
      render(createElement(DirtySummary, { count: 2, saving: true })),
      ["保存中"],
      "保存中摘要",
    );
    includesAll(render(createElement(DirtySummary, { count: 0 })), ["所有修改已保存"], "干净摘要");

    const dirtyBtn = render(
      createElement(DirtySaveButton, { dirty: true, onClick: () => {} }, "保存"),
    );
    expect(!dirtyBtn.includes(' disabled=""'), "脏状态下保存按钮应可用");
    expect(dirtyBtn.includes("bg-primary"), "脏状态下保存按钮应是主按钮");
    const cleanBtn = render(
      createElement(DirtySaveButton, { dirty: false, onClick: () => {} }, "保存"),
    );
    expect(cleanBtn.includes(' disabled=""'), "干净状态下保存按钮必须禁用（中性）");
    expect(cleanBtn.includes("bg-surface-2"), "干净状态下保存按钮必须是中性色，实际：" + cleanBtn);
    const pendingBtn = render(
      createElement(DirtySaveButton, { dirty: true, pending: true }, "保存"),
    );
    expect(
      pendingBtn.includes(' disabled=""') && pendingBtn.includes("保存中"),
      "保存中必须禁用并显示进度",
    );
    expect(
      pendingBtn.includes('data-slot="spinner"') &&
        pendingBtn.includes("motion-reduce:animate-none"),
      "保存中必须复用 ui/spinner（自带 motion-reduce 降级），不得手写 Loader2 + animate-spin",
    );

    const footer = render(
      createElement(
        DirtyFooter,
        { count: 2, onResetAll: () => {}, saving: false },
        createElement("button", { type: "button" }, "保存"),
      ),
    );
    includesAll(
      footer,
      ["sticky", "bottom-0", "未保存 2 项", "撤销全部", "保存"],
      "脏表单底部动作条",
    );
    expect(
      !footer.includes("backdrop-blur") && !footer.includes("bg-surface/95"),
      "底栏必须不透明（规范 2.6 反模式：普通卡片不做玻璃拟态，浮层与底栏不放背景模糊）",
    );
    const dirtySource = read("src/components/ui/dirty-field.tsx");
    expect(
      !dirtySource.includes("Loader2") && !dirtySource.includes("animate-spin"),
      "进度必须走 ui/spinner，不得手写旋转动画",
    );
    includesAll(dirtySource, ["@/components/ui/spinner", "<Spinner"], "脏表单进度指示器");
    // 票 97：保存按钮的进行时交给 Button 的 loading（规范 7.3），不再手写 Spinner + 禁用分支。
    includesAll(
      dirtySource,
      ["loading={pending}", "loadingLabel={savingLabel}"],
      "脏表单保存按钮必须用 Button 的 loading",
    );
    expect(
      !dirtySource.includes("pending ?"),
      "脏表单保存按钮不得再手写 pending 分支（票 97 / 规范 7.3）",
    );
    // 票 97：撤销图标只从项目唯一图标库映射取（规范 7.11）。
    expect(dirtySource.includes("ACTION_ICONS.undo"), "「撤销」必须用 ACTION_ICONS.undo");
    expect(
      !dirtySource.includes('from "lucide-react"'),
      "页面/组件不得直接 import lucide-react（规范 7.11：图标只从 lib/icons.ts 取）",
    );
    expect(!dirtySource.includes("恢复"), "dirty-field.tsx 不应再有「恢复」字样（票 97 / 规范 9.4）");
  },
);

// ---------- 5. toast 统一策略（规范 10.2、ADR-052） ----------
check("toast-policy：常规 3s、错误与警示 8s、右上且避开顶栏、不可被调用方覆盖", async () => {
  const {
    NOTIFY_DURATION_MS,
    NOTIFY_ERROR_DURATION_MS,
    TOAST_POSITION,
    TOAST_OFFSET,
    TOAST_VISIBLE_COUNT,
    withToastDefaults,
  } = await load("/src/lib/toast-policy.ts");
  expect(NOTIFY_DURATION_MS === 3000, "常规时长必须是 3 秒，实际 " + NOTIFY_DURATION_MS);
  expect(
    NOTIFY_ERROR_DURATION_MS === 8000,
    "错误类与警示类必须是 8 秒（ADR-052），实际 " + NOTIFY_ERROR_DURATION_MS,
  );
  expect(
    TOAST_POSITION === "top-right",
    "toast 必须在右上（避开表格底部与操作列），实际 " + TOAST_POSITION,
  );
  expect(TOAST_OFFSET.top >= 64, "右上 toast 必须下移避开 64px 顶栏，实际 top=" + TOAST_OFFSET.top);
  expect(TOAST_VISIBLE_COUNT === 3, "同屏最多 3 条");
  const defaults = withToastDefaults();
  expect(defaults.duration === 3000 && defaults.closeButton === true, "默认必须常规 3s + 关闭按钮");
  const errorDefaults = withToastDefaults(undefined, "error");
  expect(
    errorDefaults.duration === 8000 && errorDefaults.closeButton === true,
    "错误类与警示类必须 8s + 关闭按钮，实际 " + errorDefaults.duration,
  );
  const forcedLong = withToastDefaults({ duration: 60000, closeButton: false });
  expect(
    forcedLong.duration === 3000,
    "调用方给的长 duration 必须被常规 3s 覆盖，实际 " + forcedLong.duration,
  );
  const forcedShort = withToastDefaults({ duration: 1000, closeButton: false }, "error");
  expect(
    forcedShort.duration === 8000,
    "错误与警示提示即使调用方给了短 duration 也必须覆盖成 8s，实际 " + forcedShort.duration,
  );
  expect(forcedShort.closeButton === true, "调用方不能关掉关闭按钮");
});

// notify 的 error/warning 分支由 src/lib/notify.test.ts 的 vitest 行为断言覆盖
// （规范 19.4、ADR-052 决策 5：不再新增对源码字符串的断言）；这里只钉 Toaster 的接线。
check("接线：Toaster 的位置/时长来自 toast-policy 常量（notify 行为见 src/lib/notify.test.ts）", () => {
  const sonner = read("src/components/ui/sonner.tsx");
  includesAll(
    sonner,
    [
      'from "@/lib/toast-policy"',
      "position={TOAST_POSITION}",
      "offset={TOAST_OFFSET}",
      "duration: NOTIFY_DURATION_MS",
    ],
    "components/ui/sonner.tsx",
  );
});

// ---------- 6. 表单接线（抽屉/弹窗/页面三种） ----------
check("抽屉表单 role-drawer：字段级脏标记 + 权限区块计数 + 底部未保存摘要", () => {
  const text = read("src/components/roles/role-drawer.tsx");
  includesAll(
    text,
    [
      "useDirtyFields",
      "sameSet",
      "DirtyField",
      "DirtyCountBadge",
      "SheetFooter",
      "DirtySummary",
      "DirtySaveButton",
      "onReset",
    ],
    "role-drawer 接线",
  );
});

check("弹窗表单 edit-user-dialog：字段级脏标记 + 语义状态选项 + 底部未保存摘要", () => {
  const text = read("src/components/users/edit-user-dialog.tsx");
  includesAll(
    text,
    [
      "useDirtyFields",
      "DirtyField",
      "DialogFooter",
      "DirtySummary",
      "DirtySaveButton",
      "onReset",
      "text-success-text",
      "text-warning-text",
    ],
    "edit-user-dialog 接线",
  );
});

check("页面表单 ops_settings：连接地址用脏标记原语 + 撤销 + 底部摘要", () => {
  const text = read("src/pages/ops_settings.tsx");
  includesAll(
    text,
    ["useDirtyFields", "DirtyField", "DirtyFooter", "DirtySaveButton", "onReset"],
    "ops_settings 接线",
  );
});

// ---------- 6b. 上游模型满高抽屉与冷却互斥（ticket 11） ----------
check("cooldown-state：单次/周期互斥与阻塞说明", async () => {
  const { cooldownModeState } = await load("/src/components/models/cooldown-state.ts");
  const now = 1_700_000_000_000;
  const fmt = (ms) => "T" + ms;
  const baseRule = {
    id: "rule_1",
    kind: "cooldown",
    scope: "upstream_model",
    scope_id: "m1",
    recurrence: "once",
    expires_at_ms: now + 3_600_000,
    schedule_json: null,
    note: "",
    created_at_ms: now,
  };
  const call = (overrides) =>
    cooldownModeState({
      row: { enabled: true },
      rules: [],
      scope: "upstream_model",
      scopeId: "m1",
      nowMs: now,
      formatDeadline: fmt,
      ...overrides,
    });

  // 1) 常态：没有冷却、不阻塞模式、没有解除入口。
  const normal = call({});
  expect(
    !normal.cooling && !normal.blockedSingle && !normal.blockedPeriodic && !normal.releaseVisible,
    "常态不应有冷却/阻塞/解除",
  );
  expect(
    normal.singleBlockReason === "" && normal.periodicBlockReason === "",
    "常态不应有阻塞说明",
  );
  expect(normal.coolingUntilMs === 0, "常态冷却截止必须为 0，实际 " + normal.coolingUntilMs);

  // 2) 单次冷却生效：周期模式禁用；单次模式仍可用（改期）；解除可见。
  const single = call({
    row: {
      enabled: true,
      cooldown_until_ms: now + 3_600_000,
      availability: { state: "cooling", cooldown_until_ms: now + 3_600_000 },
    },
    rules: [baseRule],
  });
  expect(single.cooling, "单次冷却中 cooling 必须为 true");
  expect(
    single.singleActiveRule && single.singleActiveRule.id === "rule_1",
    "必须识别生效中的单次规则",
  );
  expect(
    single.coolingUntilMs === now + 3_600_000,
    "冷却截止应取规则截止，实际 " + single.coolingUntilMs,
  );
  expect(single.blockedPeriodic === true && single.blockedSingle === false, "单次生效只禁周期模式");
  expect(
    single.periodicBlockReason.includes("单次冷却生效期间不能创建或改期周期冷却"),
    "周期禁用要给出互斥原因：" + single.periodicBlockReason,
  );
  expect(
    single.periodicBlockReason.includes("T" + (now + 3_600_000)),
    "周期禁用原因要含单次截止时间：" + single.periodicBlockReason,
  );
  expect(single.releaseVisible === true, "冷却中必须给出解除入口");

  // 3) 周期窗口生效（行冷却但无单次规则）：单次模式禁用；说明含阻塞规则与窗口结束时间。
  const periodicRule = {
    ...baseRule,
    id: "rule_2",
    recurrence: "daily",
    expires_at_ms: null,
    schedule_json: JSON.stringify({ windows: [{ start: "02:00", end: "04:00" }] }),
  };
  const periodic = call({
    row: {
      enabled: true,
      cooldown_until_ms: now + 1_800_000,
      availability: { state: "cooling", cooldown_until_ms: now + 1_800_000 },
    },
    rules: [periodicRule],
  });
  expect(periodic.cooling && periodic.releaseVisible, "周期窗口生效时也必须显示冷却与解除");
  expect(
    periodic.periodicActiveRule && periodic.periodicActiveRule.id === "rule_2",
    "必须识别周期窗口规则",
  );
  expect(
    periodic.blockedSingle === true && periodic.blockedPeriodic === false,
    "周期窗口生效只禁单次模式",
  );
  expect(
    periodic.singleBlockReason.includes("周期冷却窗口生效期间不能设置单次冷却"),
    "单次禁用要给出互斥原因：" + periodic.singleBlockReason,
  );
  expect(
    periodic.singleBlockReason.includes("T" + (now + 1_800_000)),
    "单次禁用原因要含窗口结束时间：" + periodic.singleBlockReason,
  );
  expect(
    periodic.singleBlockReason.includes("每天"),
    "单次禁用原因要含阻塞规则摘要：" + periodic.singleBlockReason,
  );

  // 4) 缺 availability:read（rules=null）降级：仍显示冷却与解除，但不猜着禁用模式。
  const unknown = call({
    row: {
      enabled: true,
      cooldown_until_ms: now + 600_000,
      availability: { state: "cooling", cooldown_until_ms: now + 600_000 },
    },
    rules: null,
  });
  expect(unknown.cooling && unknown.releaseVisible, "规则不可读时仍应显示冷却与解除");
  expect(
    unknown.blockedSingle === false && unknown.blockedPeriodic === false,
    "规则不可读时不能猜着禁用模式",
  );

  // 5) 其它 scope / ban 规则不得被当成生效冷却。
  const other = call({
    row: {
      enabled: true,
      cooldown_until_ms: now + 600_000,
      availability: { state: "cooling", cooldown_until_ms: now + 600_000 },
    },
    rules: [
      { ...baseRule, id: "rule_x", scope: "public_model", scope_id: "p1" },
      { ...baseRule, id: "rule_y", kind: "ban", expires_at_ms: null },
    ],
  });
  expect(
    other.singleActiveRule === null && other.periodicActiveRule === null,
    "其它 scope/ban 规则不得被当成生效冷却",
  );
  expect(other.blockedSingle === false && other.blockedPeriodic === false, "其它规则不得误禁模式");

  // 6) 已关闭的行仍有冷却：解除入口照常给出。
  const closed = call({
    row: { enabled: false, cooldown_until_ms: now + 600_000, availability: { state: "closed" } },
  });
  expect(
    closed.cooling === true && closed.releaseVisible === true,
    "关闭的行若有未来冷却截止仍应显示解除入口",
  );
});

check("CooldownControlPanel：模式禁用/互斥说明/唯一解除/选中态", async () => {
  const { CooldownControlPanel } = await load("/src/components/models/cooldown-panel.tsx");
  const baseState = {
    cooling: false,
    coolingUntilMs: 0,
    singleActiveRule: null,
    periodicActiveRule: null,
    blockedSingle: false,
    blockedPeriodic: false,
    singleBlockReason: "",
    periodicBlockReason: "",
    releaseVisible: false,
  };
  const panel = (state, extra) =>
    render(
      createElement(CooldownControlPanel, {
        state,
        mode: "single",
        onModeChange: () => {},
        onRelease: () => {},
        singleForm: createElement("div", null, "单次冷却表单"),
        periodicForm: createElement("div", null, "周期冷却表单"),
        ...extra,
      }),
    );
  const tagOf = (html, marker) => {
    const match = html.match(new RegExp("<button[^>]*" + marker + "[^>]*>"));
    return match ? match[0] : "";
  };
  const source = read("src/components/models/cooldown-panel.tsx");
  includesAll(
    source,
    ["ToggleGroup", "ToggleGroupItem", 'type="single"'],
    "模式卡必须复用 ui/toggle-group 单选原语",
  );
  expect(
    !source.includes("function ModeCard"),
    "手写 ModeCard（button + aria-pressed）必须删除，改由 ToggleGroupItem 承担单选语义",
  );

  // 1) 常态：两种模式都可选，无互斥提示、无解除入口；单次模式选中态明显且只渲染当前表单。
  const normal = panel(baseState);
  expect(
    normal.includes('data-slot="cooldown-panel"'),
    "冷却面板缺少 data-slot 标记：" + normal.slice(0, 200),
  );
  expect(!normal.includes('data-slot="cooldown-conflict"'), "常态不应出现互斥提示");
  expect(!normal.includes('data-slot="cooldown-release"'), "常态不应出现解除入口");
  const normalSingle = tagOf(normal, 'data-mode="single"');
  const normalPeriodic = tagOf(normal, 'data-mode="periodic"');
  // Radix ToggleGroup type="single" 用 radio 语义（role="radio" + aria-checked），不手写 aria-pressed。
  const pressed = (tag) =>
    tag.includes('aria-checked="true"') || tag.includes('aria-pressed="true"');
  const unpressed = (tag) =>
    tag.includes('aria-checked="false"') || tag.includes('aria-pressed="false"');
  expect(
    pressed(normalSingle) && normalSingle.includes("border-primary"),
    "选中的单次模式必须有明显选中态：" + normalSingle,
  );
  expect(unpressed(normalPeriodic), "未选中的周期模式必须暴露未选中态（aria-checked=false）");
  // 原语基类自带 disabled: 变体类名，这里只匹配布尔 disabled 属性，避免误判。
  const hasDisabledAttr = (tag) => /\sdisabled(?:=|\s|>)/.test(tag);
  expect(
    !hasDisabledAttr(normalSingle) && !hasDisabledAttr(normalPeriodic),
    "常态两种模式都不应禁用",
  );
  expect(
    normal.includes("单次冷却表单") && !normal.includes("周期冷却表单"),
    "只渲染当前选中模式表单",
  );

  // 2) 周期窗口生效：单次模式禁用 + 互斥说明（含窗口结束时间）+ 唯一解除。
  const singleReason =
    "周期冷却窗口生效期间不能设置单次冷却；阻塞规则：每天 02:00 至 04:00；窗口至 11-20 12:00，可先解除跳过本窗口";
  const blockedSingle = panel(
    {
      ...baseState,
      cooling: true,
      coolingUntilMs: 1,
      blockedSingle: true,
      singleBlockReason: singleReason,
      releaseVisible: true,
    },
    { mode: "single" },
  );
  expect(
    tagOf(blockedSingle, 'data-mode="single"').includes("disabled"),
    "周期窗口生效时必须禁用单次模式",
  );
  expect(blockedSingle.includes('data-slot="cooldown-conflict"'), "互斥冲突必须有醒目的提示块");
  expect(blockedSingle.includes("周期冷却窗口生效期间不能设置单次冷却"), "互斥提示缺少原因");
  expect(blockedSingle.includes("窗口至 11-20 12:00"), "互斥提示缺少窗口结束时间");
  expect(
    (blockedSingle.match(/data-slot="cooldown-release"/g) || []).length === 1,
    "冷却中必须恰好一个解除入口",
  );

  // 3) 单次冷却生效：周期模式禁用 + 互斥说明；解除入口按 pending 禁用。
  const periodicReason =
    "单次冷却生效期间不能创建或改期周期冷却；当前单次冷却至 11-20 12:00，请先解除单次冷却";
  const blockedPeriodic = panel(
    {
      ...baseState,
      cooling: true,
      coolingUntilMs: 1,
      blockedPeriodic: true,
      periodicBlockReason: periodicReason,
      releaseVisible: true,
    },
    { mode: "single", pending: true },
  );
  expect(
    tagOf(blockedPeriodic, 'data-mode="periodic"').includes("disabled"),
    "单次冷却生效时必须禁用周期模式",
  );
  expect(blockedPeriodic.includes("单次冷却生效期间不能创建或改期周期冷却"), "互斥提示缺少原因");
  expect(
    blockedPeriodic.includes("仅跳过当前窗口") ||
      blockedPeriodic.includes("只跳过本窗口") ||
      blockedPeriodic.includes("跳过本窗口"),
    "解除入口要说明只跳过本窗口",
  );
  expect(
    tagOf(blockedPeriodic, 'data-slot="cooldown-release"').includes("disabled"),
    "解除动作 pending 时必须禁用",
  );

  // 4) 选中周期模式：换表单、切换态正确。
  const periodicMode = panel(baseState, { mode: "periodic" });
  expect(pressed(tagOf(periodicMode, 'data-mode="periodic"')), "周期模式选中态");
  expect(
    periodicMode.includes("周期冷却表单") && !periodicMode.includes("单次冷却表单"),
    "切换模式后只渲染周期表单",
  );
});

check("上游模型满高抽屉：右侧满高、视口自适应宽度、四组内容、固定底栏与 09 脏标记", () => {
  const text = read("src/components/models/upstream-model-drawer.tsx");
  includesAll(
    text,
    [
      // 右侧满高抽屉：侧边、满高（h-dvh）、宽度封顶 820px 且受视口约束（W6 票09 自适应改造）
      "SheetContent",
      'side="right"',
      "h-dvh",
      "w-full",
      "sm:w-[min(820px,calc(100vw-2rem))]",
      "sm:max-w-[calc(100vw-2rem)]",
      // 固定壳 + 唯一纵向滚动正文（SheetHeader / SheetBody）+ 固定底栏
      "SheetHeader",
      "SheetBody",
      "shrink-0",
      "border-t",
      // 四个分组
      "基本信息",
      "能力与参数",
      "价格",
      "状态与冷却",
      // 09 脏标记原语
      "useDirtyFields",
      "DirtyField",
      "DirtyCountBadge",
      "DirtyFooter",
      "DirtySaveButton",
      "onReset",
      // 冷却面板 + 互斥推导
      "CooldownControlPanel",
      "cooldownModeState",
      "useAvailabilityRulesQuery",
      "availability:read",
      // 未保存离开与保存状态（票 59 起走统一 SaveFeedback：等待/失败文案是常量，不再写字面量）
      "ConfirmDialog",
      "SAVE_PENDING_LABEL",
      "announceSaveFailed",
      "取消",
    ],
    "上游模型满高抽屉",
  );
  // 保存是唯一主按钮：只有一个 DirtySaveButton，其余按钮不得用 primary 变体。
  expect(
    (text.match(/<DirtySaveButton/g) || []).length === 1,
    "抽屉必须恰好一个主保存按钮（DirtySaveButton）",
  );
  expect(
    !text.includes('variant="primary"'),
    "除保存外的按钮不得用 primary 变体（保存是唯一主按钮）",
  );
});

// ---------- 6c. W8 票06：思考档能力声明 + 未保存计数固定槽 ----------
check("上游模型抽屉：思考档位只声明能力，默认档编辑控件已删除（W8 票06）", () => {
  const text = read("src/components/models/upstream-model-drawer.tsx");
  includesAll(
    text,
    ["思考档位", "REASONING_LEVELS.map", "toggleReasoningLevel", "reasoning_levels"],
    "思考档位能力声明",
  );
  expect(
    !text.includes("默认思考档"),
    "上游模型抽屉不得再有「默认思考档」编辑控件（默认档归公开模型/试验，W8 票06）",
  );
  expect(
    !text.includes("default_reasoning_level"),
    "抽屉不得直接编辑 default_reasoning_level（默认档归公开模型/试验）",
  );
});

check("未保存计数固定槽：分组标题不换行、徽章出现/消失不改变标题行高度（W8 票06）", () => {
  const drawer = read("src/components/models/upstream-model-drawer.tsx");
  const section = drawer.slice(
    drawer.indexOf("function DrawerSection"),
    drawer.indexOf("export function UpstreamModelDrawer"),
  );
  includesAll(section, ["DirtyCountBadge", "min-w-0", "truncate"], "分组标题固定槽与说明不换行");
  expect(!section.includes("flex-wrap"), "分组标题不得换行（徽章出现不得把说明挤到第二行）");
  // 全站继续复用既有 DirtyField 零位移标记槽（不新造字段级脏标记）。
  const dirty = read("src/components/ui/dirty-field.tsx");
  includesAll(
    dirty,
    ['data-slot="dirty-marker"', "absolute"],
    "DirtyField 字段级标记槽保持绝对定位零位移",
  );
  for (const file of [
    "src/components/models/upstream-model-drawer.tsx",
    "src/components/models/public-model-page.tsx",
    "src/components/roles/role-drawer.tsx",
  ]) {
    includesAll(read(file), ["DirtyField"], file + " 必须复用统一 DirtyField 零位移原语");
  }
});

check("接线：两处上游模型编辑改用抽屉，冷却入口只在抽屉", () => {
  for (const file of ["src/components/models/upstream-models-tab.tsx", "src/components/upstreams/models-panel.tsx"]) {
    const text = read(file);
    expect(text.includes("upstream-model-drawer"), file + " 必须使用满高抽屉编辑上游模型");
    expect(!text.includes("upstream-model-dialog"), file + " 不能再引用旧弹窗");
    expect(
      !text.includes("CooldownManageDialog"),
      file + " 冷却控制必须收进抽屉（行内不再弹冷却窗）",
    );
  }
  const models = readModels();
  expect(!models.includes("cooldownFor"), "行内不再保留冷却快捷入口（冷却只从抽屉进入）");
  const panel = read("src/components/upstreams/models-panel.tsx");
  expect(panel.includes("releaseCooldown"), "上游详情模型行冷却中要保留「解除」快捷入口");
});

check("冷却表单：单次预设/自定义截止与周期规则编辑", async () => {
  const { SingleCooldownFields, PeriodicCooldownFields } = await load(
    "/src/components/models/cooldown-panel.tsx",
  );

  // 单次：1/3/6/12/24/72 小时预设 + 自定义截止 + 原因 + 到期时刻说明，默认选中 1 小时。
  const single = render(
    createElement(SingleCooldownFields, {
      pending: false,
      onSubmit: () => {},
      onDirtyChange: () => {},
    }),
  );
  includesAll(
    single,
    [
      "1 小时",
      "3 小时",
      "6 小时",
      "12 小时",
      "24 小时",
      "72 小时",
      "自定义截止",
      "到期时刻",
      "原因",
      "设置冷却",
    ],
    "单次冷却表单",
  );
  const pressed = single.match(/aria-pressed="true"/g) || [];
  expect(pressed.length === 1, "单次冷却默认必须恰好选中一个时长预设，实际 " + pressed.length);
  expect(single.includes("<svg"), "提交按钮必须带语义图标（不只靠颜色）");

  // 周期：已有周期规则（摘要 + 删除规则）+ 重复方式/时间窗/备注 + 提交。
  const periodicRule = {
    id: "rule_2",
    kind: "cooldown",
    scope: "upstream_model",
    scope_id: "m1",
    recurrence: "daily",
    expires_at_ms: null,
    schedule_json: JSON.stringify({ windows: [{ start: "02:00", end: "04:00" }] }),
    note: "",
    created_at_ms: 1,
  };
  const periodic = render(
    createElement(PeriodicCooldownFields, {
      scope: "upstream_model",
      scopeId: "m1",
      rules: [periodicRule],
      pending: false,
      onSubmit: () => {},
      onRemoveRule: () => {},
      onDirtyChange: () => {},
    }),
  );
  includesAll(
    periodic,
    [
      "已有周期冷却",
      "每天 02:00 至 04:00",
      "删除规则",
      "重复方式",
      "开始时间",
      "结束时间",
      "备注",
      "设置周期冷却",
    ],
    "周期冷却表单",
  );
  expect(!periodic.includes("仅跳过当前窗口"), "周期表单不得混入单次解除语义");
});

// ---------- 7. 行内语义动作按钮接线 ----------
const actionFiles = [
  ["src/components/models/upstream-models-tab.tsx", ["edit", "delete", "releaseCooldown", "disable", "enable"]],
  ["src/components/models/public-models-tab.tsx", ["copy", "edit", "delete", "disable", "enable"]],
  ["src/pages/upstreams.tsx", ["edit", "delete", "testConnection", "disable", "enable"]],
  ["src/pages/client_keys.tsx", ["rename", "resetKey", "delete", "disable", "enable"]],
  ["src/pages/roles.tsx", ["edit", "delete"]],
  [
    "src/components/users/users-panel.tsx",
    [
      "recharge",
      "adjustBalance",
      "transactions",
      "resetKey",
      "edit",
      "delete",
      "disable",
      "enable",
    ],
  ],
  ["src/components/upstreams/keys-panel.tsx", ["rename", "replaceKey", "delete", "testConnection"]],
  [
    "src/components/upstreams/models-panel.tsx",
    ["edit", "delete", "disable", "enable", "testConnection", "fetchModels", "releaseCooldown"],
  ],
  ["src/components/models/cooldown-panel.tsx", ["releaseCooldown", "cooldown", "delete"]],
  ["src/components/models/upstream-model-drawer.tsx", ["enable", "disable"]],
  ["src/pages/upstream_detail.tsx", ["testConnection"]],
];
const legacyIconKeys = [
  "delete",
  "disable",
  "enable",
  "cooldown",
  "releaseCooldown",
  "testConnection",
];
for (const [file, actions] of actionFiles) {
  check("语义动作按钮：" + file, () => {
    const text = read(file);
    expect(text.includes("ActionButton"), file + " 必须改用 ActionButton 统一图标 + 语义色");
    for (const action of actions) {
      expect(text.includes('"' + action + '"'), file + " 缺少 action=" + action);
    }
    for (const key of legacyIconKeys) {
      expect(
        !text.includes("<ACTION_ICONS." + key),
        file + " 仍直接渲染 <ACTION_ICONS." + key + "，应改用 ActionButton",
      );
    }
  });
}

check("用户关闭：可逆操作不弹确认（DESIGN.md 第 8 节 / ADR-044），受保护账号按钮置灰并用 title 说明", () => {
  const text = read("src/components/users/users-panel.tsx");
  // review-14：原因只放 title，不在操作列显示「不可关闭/不可删除」文字。
  includesAll(
    text,
    ["usePermissions", "me?.id", "当前账号不可关闭", "根用户不可关闭", "disabled"],
    "当前账号/根用户关闭按钮的禁用说明",
  );
  expect(
    !text.includes("disableTarget"),
    "关闭/重新启用是可逆操作，不得再弹二次确认弹窗（可逆操作直接执行）",
  );
  expect(!/关闭用户「/.test(text), "用户关闭确认弹窗必须删除");
});

// ---------- 8. 公开模型单页编辑器（W5 ticket 13） ----------
const publicModelFixture = (patch = {}) => ({
  id: "pm_01",
  name: "glm-5.3",
  routing_mode: "failover",
  note: "主力对话模型",
  enabled: true,
  created_at_ms: Date.parse("2026-11-10T09:00:00"),
  targets: [
    {
      id: "mt_02",
      public_model_id: "pm_01",
      upstream_model_id: "um_02",
      upstream_model_name: "glm-5.3-flash",
      upstream_name: "zai-01",
      priority: 2,
      weight: 1,
      when: null,
      enabled: true,
    },
    {
      id: "mt_01",
      public_model_id: "pm_01",
      upstream_model_id: "um_01",
      upstream_model_name: "glm-5.3",
      upstream_name: "zai-01",
      priority: 1,
      weight: 1,
      when: null,
      enabled: true,
    },
  ],
  ...patch,
});
const dirtyStateOf = (fields) => ({
  dirtyFields: new Set(fields),
  dirtyCount: fields.length,
  isDirty: fields.length > 0,
  isDirtyField: (field) => fields.includes(field),
});
const pageForm = (patch = {}) => ({
  name: "glm-5.3",
  routing_mode: "failover",
  note: "主力对话模型",
  enabled: true,
  members: [
    { upstream_model_id: "um_01", priority: "1", weight: "1", when: "" },
    { upstream_model_id: "um_02", priority: "2", weight: "1", when: "" },
  ],
  ...patch,
});
// 保存反馈夹具：与产品共用 state.ts 的状态机（模块在起好 vite 之后载入，见 run 段）。
let saveFeedbackApi = null;
const feedbackOf = (input = { status: "idle" }) => {
  const { saveFeedbackSnapshot, saveButtonLabel } = saveFeedbackApi;
  const snapshot = saveFeedbackSnapshot(input);
  const pending = snapshot.phase === "pending" || snapshot.phase === "slow";
  return {
    ...snapshot,
    pending,
    slow: snapshot.phase === "slow",
    buttonLabel: saveButtonLabel(pending, "保存"),
    error: input.error ?? null,
    reset: () => {},
  };
};
const pageProps = (patch = {}) => ({
  model: publicModelFixture(),
  form: pageForm(),
  // 票 53：候选改走服务端搜索；票 59：保存反馈走 SaveFeedback 控制器。
  loadCandidates: chipLoadCandidates,
  // 票 53：成员名从 fallbackNames 取（不再有 upstreamModels props）。
  fallbackNames: chipFallbackNames,
  dirty: dirtyStateOf(["name"]),
  memberDiffCount: 0,
  saving: false,
  feedback: feedbackOf(),
  reloadingLatest: false,
  onReloadLatest: () => {},
  permissions: { canWriteBasics: true, canWriteTargets: true, missing: [] },
  onFormChange: () => {},
  onMembersChange: () => {},
  onResetField: () => {},
  onResetAll: () => {},
  onSave: () => {},
  ...patch,
});
const buttonsContaining = (html, text) =>
  [...html.matchAll(/<button\b[\s\S]*?<\/button>/g)]
    .map((match) => match[0])
    .filter((button) => button.includes(text));
// Button 基类含 disabled: 变体类名，判断真实禁用态要看 disabled 属性。
const buttonDisabled = (button) => /\sdisabled(?:=""|(?=[\s>]))/.test(button);

check("public-model-form：草稿 hydrate、单 PATCH 载荷、分权与整页校验", async () => {
  const {
    EMPTY_PUBLIC_MODEL_FORM,
    formOf,
    normalizeForm,
    patchPayloadOf,
    permissionSaveBlockers,
    publicModelPermissions,
    validateForm,
  } = await load("/src/components/models/public-model-form.ts");
  const form = formOf(publicModelFixture());
  expect(
    form.name === "glm-5.3" && form.routing_mode === "failover" && form.enabled === true,
    "formOf 必须回填基本字段",
  );
  expect(form.note === "主力对话模型", "formOf 必须回填备注");
  expect(form.members.length === 2, "formOf 必须带入成员草稿");
  expect(
    form.members[0].upstream_model_id === "um_02",
    "成员草稿保持服务端 targets 顺序（fixture 故意乱序）",
  );
  expect(
    form.members[0].priority === "2" && form.members[0].weight === "1",
    "成员数字字段必须转成字符串",
  );
  expect(
    EMPTY_PUBLIC_MODEL_FORM.name === "" && EMPTY_PUBLIC_MODEL_FORM.members.length === 0,
    "空草稿不能带成员",
  );
  const noteOnly = patchPayloadOf({ ...form, name: "  glm-5.3  ", note: " 备注 " }, form);
  expect(
    noteOnly.name === "glm-5.3" && noteOnly.note === "备注",
    "单 PATCH 载荷必须 trim 名称/备注，实际 " + JSON.stringify(noteOnly),
  );
  expect(
    !("targets" in noteOnly),
    "成员未改的基础字段 PATCH 不得携带 targets（F31 单权保存不触发 403）",
  );
  // 成员真脏时才带 targets；新建无成员不携带。
  const payload = patchPayloadOf(
    {
      ...form,
      members: form.members.map((member) =>
        member.upstream_model_id === "um_01" ? { ...member, weight: "3" } : member,
      ),
    },
    form,
  );
  expect(
    Array.isArray(payload.targets) && payload.targets.length === 2,
    "成员真脏时 PATCH 必须携带 targets",
  );
  expect(
    payload.targets[0].priority === 1 && payload.targets[1].priority === 2,
    "targets 必须按 priority 升序提交",
  );
  expect(
    !("enabled" in payload) && payload.routing_mode === "failover",
    "策略必带；启用与基线相同则不带（不覆盖上游连带关闭）",
  );
  expect(typeof payload.targets[0].weight === "number", "targets weight 必须是数字");
  const noWeight = patchPayloadOf(
    {
      ...form,
      members: [{ upstream_model_id: "um_01", priority: "1", weight: "", when: "" }],
    },
    form,
  );
  expect(noWeight.targets[0].weight === 0, "空 weight 必须提交成 0");
  const newBaseOnly = patchPayloadOf(
    { ...EMPTY_PUBLIC_MODEL_FORM, name: "base-only" },
    null,
  );
  expect(!("targets" in newBaseOnly), "无 targets 创建不得携带 targets");
  const full = publicModelPermissions(() => true);
  expect(full.canWriteBasics && full.canWriteTargets && full.missing.length === 0, "双权角色不应缺权限");
  const basicOnly = publicModelPermissions(
    (permission) => permission === "public_models:write",
  );
  expect(
    basicOnly.canWriteBasics &&
      !basicOnly.canWriteTargets &&
      basicOnly.missing.join(",") === "model_targets:write",
    "只缺成员写权限时必须精确点名 model_targets:write",
  );
  expect(
    permissionSaveBlockers(basicOnly, new Set(["name", "note"])).length === 0,
    "单权写基础字段（仅 public_models:write）不得被成员权限阻断",
  );
  const targetBlockers = permissionSaveBlockers(basicOnly, new Set(["members"]));
  expect(
    targetBlockers.length === 1 && targetBlockers[0].includes("model_targets:write"),
    "成员真脏但缺成员写权限必须阻断并点名",
  );
  const none = publicModelPermissions(() => false);
  expect(
    none.missing.join(",") === "public_models:write,model_targets:write" &&
      !none.canWriteBasics &&
      !none.canWriteTargets,
    "缺权限必须按固定顺序返回，且不得放开基础或成员写",
  );
  const targetsOnly = publicModelPermissions(
    (permission) => permission === "model_targets:write",
  );
  expect(
    !targetsOnly.canWriteBasics &&
      targetsOnly.canWriteTargets &&
      targetsOnly.missing.join(",") === "public_models:write" &&
      permissionSaveBlockers(targetsOnly, new Set()).some((reason) =>
        reason.includes("public_models:write"),
      ),
    "无 public_models:write 时即便有成员写权限也不能保存基础字段",
  );
  expect(
    validateForm({ ...form, name: "  " }).some((error) => error.includes("名称")),
    "名称不能为空",
  );
  expect(
    validateForm({ ...form, members: [] }).some((error) => error.includes("至少保留 1 个成员")),
    "至少要保留一个成员",
  );
  expect(
    validateForm({ ...form, members: [] }, { allowEmptyMembers: true }).length === 0,
    "单权新建无 targets 时必须允许成员为空",
  );
  expect(
    validateForm({ ...form, members: [form.members[0], { ...form.members[0] }] }).some((error) =>
      error.includes("成员重复"),
    ),
    "重复成员必须报错",
  );
  const conditional = normalizeForm({
    ...form,
    routing_mode: "conditional",
    members: [
      { upstream_model_id: "um_01", priority: "1", weight: "", when: "" },
      { upstream_model_id: "um_02", priority: "2", weight: "", when: "" },
    ],
  });
  expect(
    validateForm(conditional).some((error) => error.includes("末位")),
    "conditional 非末位成员不能留空 when",
  );
  expect(
    normalizeForm(conditional).members.length === 2 &&
      normalizeForm(conditional).members[0].when === "",
    "normalizeForm 必须保留成员 when",
  );
});

check("PublicModelPageView：单页三段 + 页头 h1/状态/脏标记 + 唯一「保存」", async () => {
  const { PublicModelPageView } = await load("/src/components/models/public-model-page.tsx");
  const html = render(createElement(PublicModelPageView, pageProps()));
  expect(!html.includes("tablist"), "公开模型编辑器不能再有页签");
  expect(!html.includes('role="tab"'), "不能再有 tab role");
  expect(/<h1[^>]*>/.test(html), "页头必须是 h1");
  includesAll(html, ["glm-5.3", "failover · 故障转移", "正常", "未保存 1 项"], "页头状态与脏标记");
  // W8 票06：未保存数量只在摘要里出现一次（计数徽章固定槽只用于分组标题，页头不再重复）。
  expect(!html.includes("1 项未保存"), "页头不得重复渲染「N 项未保存」计数徽章");
  const basic = html.indexOf("基本信息");
  const members = html.indexOf("成员编排");
  const summary = html.indexOf("只读摘要");
  expect(
    basic >= 0 && members > basic && summary > members,
    "三段顺序必须是 基本信息 → 成员编排 → 只读摘要",
  );
  const saveButtons = buttonsContaining(html, "保存");
  expect(saveButtons.length === 1, "整页只能有一个保存按钮，实际 " + saveButtons.length);
  expect(!html.includes("保存整页"), "旧「保存整页」文案必须移除");
  expect(!html.includes("保存成员"), "旧成员保存按钮必须移除");
  // 票 95：保存与未保存数量固定在页面底部常驻操作栏（data-slot=save-bar），页头只留名称/分类/状态。
  const headStart = html.indexOf('data-slot="page-head"');
  const saveBarStart = html.indexOf('data-slot="save-bar"');
  expect(
    headStart >= 0 && saveBarStart > headStart,
    "保存与未保存数量必须固定在贴底常驻操作栏（data-slot=save-bar），不得回页头",
  );
  expect(
    !html.includes('data-slot="header-save"'),
    "页头不得再渲染 header-save 保存区（票 95 已移到底部操作栏）",
  );
  const summaryStart = html.indexOf('data-slot="readonly-summary"');
  const summaryHtml = html.slice(summaryStart);
  expect(
    summaryStart > headStart && summaryStart < saveBarStart,
    "只读摘要折叠容器在页头之后、保存栏之前（不占主编辑区）",
  );
  expect(!/<input|<textarea|<select/i.test(summaryHtml), "只读摘要内不得有可编辑控件");
  includesAll(
    summaryHtml,
    ["渲染策略", "优先级", "冷却", "上游模型"],
    "只读摘要必须说明渲染语义与冷却归属（中文口径）",
  );
});

check(
  "PublicModelPageView：保存失败保留脏标记、保存中进度、缺权限禁用保存并点名权限键",
  async () => {
    const { PublicModelPageView } = await load("/src/components/models/public-model-page.tsx");
    // 票 59：失败反馈走统一 SaveFeedback——标题是 SAVE_FAILED_LABEL（「这次没有生效」），原因单独一行。
    const failed = render(
      createElement(
        PublicModelPageView,
        pageProps({
          feedback: feedbackOf({ status: "error", error: new Error("数据库暂时不可用") }),
        }),
      ),
    );
    includesAll(
      failed,
      ["这次没有生效", "数据库暂时不可用", "未保存 1 项"],
      "失败时必须保留脏标记与用户输入",
    );
    const saving = render(createElement(PublicModelPageView, pageProps({ saving: true })));
    // 票 59：保存中按钮的文案是 SAVE_PENDING_LABEL（「正在生效」），不再是「保存中」。
    includesAll(saving, ["正在生效"], "保存中必须显示进度");
    expect(
      buttonsContaining(saving, "正在生效").every((button) => buttonDisabled(button)),
      "保存中按钮必须禁用",
    );
    const readOnly = render(
      createElement(
        PublicModelPageView,
        pageProps({
          dirty: dirtyStateOf([]),
          permissions: {
            canWriteBasics: false,
            canWriteTargets: false,
            missing: ["public_models:write", "model_targets:write"],
          },
        }),
      ),
    );
    includesAll(
      readOnly,
      [
        "缺少权限",
        "public_models:write",
        "model_targets:write",
        "名称、策略、备注与启用状态",
        "成员编排",
      ],
      "缺权限时必须点名两个权限键与影响范围",
    );
    expect(buttonDisabled(buttonsContaining(readOnly, "保存")[0]), "缺权限时保存必须禁用");
    expect(/<fieldset[^>]*disabled/.test(readOnly), "缺权限时字段必须只读");
    const partial = render(
      createElement(
        PublicModelPageView,
        pageProps({
          permissions: {
            canWriteBasics: true,
            canWriteTargets: false,
            missing: ["model_targets:write"],
          },
        }),
      ),
    );
    includesAll(
      partial,
      ['data-slot="targets-permission-alert"', "成员编排只读", "model_targets:write"],
      "单权基础角色：成员区只读并点名缺的权限",
    );
    expect(!partial.includes("public_models:write"), "已具备的权限不应出现在缺失提示里");
    expect(!partial.includes("缺少权限，页面只读"), "单权基础角色不得被整页只读");
    expect(!buttonDisabled(buttonsContaining(partial, "保存")[0]), "单权基础字段必须可保存");
    const partialFieldsets = [...partial.matchAll(/<fieldset([^>]*)>/g)].map((match) => match[0]);
    expect(
      partialFieldsets.length === 3 &&
        !partialFieldsets[0].includes("disabled") &&
        !partialFieldsets[1].includes("disabled") &&
        partialFieldsets[2].includes("disabled"),
      "单权基础角色：基本信息/策略可编辑，只有成员 fieldset 禁用",
    );
    const partialMembers = render(
      createElement(
        PublicModelPageView,
        pageProps({
          dirty: dirtyStateOf(["members"]),
          permissions: {
            canWriteBasics: true,
            canWriteTargets: false,
            missing: ["model_targets:write"],
          },
        }),
      ),
    );
    expect(
      buttonDisabled(buttonsContaining(partialMembers, "保存")[0]) &&
        partialMembers.includes("不能提交成员编排改动"),
      "成员草稿真脏但缺 model_targets:write 时必须禁用保存并写明原因",
    );
  },
);

check("PublicModelPageView：成员校验与 conditional 末位兜底提示", async () => {
  const { PublicModelPageView } = await load("/src/components/models/public-model-page.tsx");
  includesAll(
    render(createElement(PublicModelPageView, pageProps())),
    ["至少保留 1 个成员", "成员不可重复", "只有末位成员可以留空条件"],
    "成员规则提示",
  );
  const empty = render(
    createElement(PublicModelPageView, pageProps({ form: pageForm({ members: [] }) })),
  );
  includesAll(empty, ["至少保留 1 个成员"], "空成员校验提示");
  expect(buttonDisabled(buttonsContaining(empty, "保存")[0]), "成员非法时不能保存");
  const duplicate = render(
    createElement(
      PublicModelPageView,
      pageProps({
        form: pageForm({
          members: [
            { upstream_model_id: "um_01", priority: "1", weight: "1", when: "" },
            { upstream_model_id: "um_01", priority: "2", weight: "1", when: "" },
          ],
        }),
      }),
    ),
  );
  includesAll(duplicate, ["成员重复"], "重复成员提示");
  expect(buttonDisabled(buttonsContaining(duplicate, "保存")[0]), "重复成员时不能保存");
  const conditional = pageForm({
    routing_mode: "conditional",
    members: [
      { upstream_model_id: "um_01", priority: "1", weight: "", when: 'request.user_id == "u1"' },
      { upstream_model_id: "um_02", priority: "2", weight: "", when: "" },
    ],
  });
  includesAll(
    render(createElement(PublicModelPageView, pageProps({ form: conditional }))),
    ["conditional", "末位兜底", "glm-5.3-flash"],
    "conditional 末位兜底提示",
  );
  const badConditional = pageForm({
    routing_mode: "conditional",
    members: [
      { upstream_model_id: "um_01", priority: "1", weight: "", when: "" },
      { upstream_model_id: "um_02", priority: "2", weight: "", when: "" },
    ],
  });
  includesAll(
    render(createElement(PublicModelPageView, pageProps({ form: badConditional }))),
    ["只有末位成员可以留空条件"],
    "末位兜底校验提示",
  );
});

check("接线：公开模型编辑器单页（无 Tab、单 PATCH、双权限、脏标记与脏守卫）", () => {
  const text = read("src/components/models/public-model-editor.tsx");
  includesAll(
    text,
    [
      "PublicModelPageView",
      "useDirtyFields",
      "usePermissions",
      "useDirtyGuard",
      "controlPlane.models.updatePublicModel",
      "publicModelSessionReducer",
      "publicModelSaveRequest",
    ],
    "公开模型编辑器接线",
  );
  expect(!text.includes("model?.version"), "保存版本不得取轮询最新的 model.version（F07）");
  const formContract = read("src/components/models/public-model-form.ts");
  includesAll(
    formContract,
    [
      "public_models:write",
      "model_targets:write",
      "publicModelPermissions",
      "permissionSaveBlockers",
      "targetsChanged",
    ],
    "分权契约",
  );
  expect(!formContract.includes("function missingPermissions"), "旧双权固定 missingPermissions 必须删除");
  const sessionContract = read("src/components/models/public-model-edit-session.ts");
  includesAll(
    sessionContract,
    ["baseVersion", "publicModelSessionReducer", "publicModelSaveRequest", "rebased"],
    "F07 编辑会话版本锁定与显式核对重定基线契约",
  );
  expect(!text.includes("Tabs"), "必须移除 Tabs 引入与使用");
  expect(!text.includes("保存整页") && !text.includes("保存成员"), "旧保存文案必须移除");
  expect((text.match(/save\.mutate\(/g) ?? []).length === 1, "整页只能有一个保存入口");
  includesAll(
    text,
    ["updatePublicModel", "publicModelSaveRequest"],
    "保存必须走单次更新操作且版本取自草稿会话基线",
  );
  const page = read("src/components/models/public-model-page.tsx");
  expect(!page.includes("Tabs"), "单页视图不得使用 Tabs");
  expect(
    page.includes("DirtySaveButton") &&
      page.includes("DirtySummary") &&
      !page.includes("DirtyFooter"),
    "保存/状态/未保存数量必须固定页头（ticket 14 后公开模型页不再用底部 DirtyFooter）",
  );
  expect(
    !page.includes("DirtyCountBadge"),
    "W8 票06：页头未保存数量由摘要统一呈现，不重复渲染计数徽章",
  );
});

// ---------- 9. 公开模型成员编排 chip 流（W5 ticket 14） ----------
const chipUpstreamModels = [
  {
    id: "um_01",
    upstream_id: "up_01",
    name: "glm-5.3",
    upstream_name: "zai-01",
    model_type: "chat",
    enabled: true,
    created_at_ms: 0,
  },
  {
    id: "um_02",
    upstream_id: "up_01",
    name: "glm-5.3-flash",
    upstream_name: "zai-01",
    model_type: "chat",
    enabled: true,
    created_at_ms: 0,
  },
  {
    id: "um_03",
    upstream_id: "up_02",
    name: "nebula-chat-1",
    upstream_name: "nebula-01",
    model_type: "chat",
    enabled: true,
    created_at_ms: 0,
  },
  {
    id: "um_04",
    upstream_id: "up_02",
    name: "nebula-embed-1",
    upstream_name: "nebula-01",
    model_type: "embedding",
    enabled: true,
    created_at_ms: 0,
  },
];
const chipMembers = [
  { upstream_model_id: "um_01", priority: "1", weight: "1", when: "" },
  { upstream_model_id: "um_02", priority: "2", weight: "1", when: "" },
  { upstream_model_id: "um_03", priority: "2", weight: "1", when: "" },
];
const conditionalMembers = [
  { upstream_model_id: "um_01", priority: "1", weight: "", when: 'request.tier == "pro"' },
  { upstream_model_id: "um_02", priority: "2", weight: "", when: 'request.tier == "std"' },
  { upstream_model_id: "um_03", priority: "3", weight: "", when: "" },
];
// 票 53：MemberChipFlow 不再收 upstreamModels，成员名从 fallbackNames（id → 上游渠道/模型）取。
const chipFallbackNames = new Map([
  ["um_01", "zai-01/glm-5.3"],
  ["um_02", "zai-01/glm-5.3-flash"],
  ["um_03", "nebula-01/nebula-chat-1"],
  ["um_04", "nebula-01/nebula-embed-1"],
]);
// 候选由服务端按关键词分页返回；静态渲染里不会调用 load。
const chipLoadCandidates = async () => ({
  items: [],
  total: 0,
  total_capped: false,
  next_offset: null,
});
const inputTags = (html, label) =>
  [...html.matchAll(new RegExp('<input[^>]*aria-label="' + label + '"[^>]*>', "g"))].map(
    (match) => match[0],
  );

check("member-chip：成员名统一「上游渠道/模型」，按 priority 分层且同层保序", async () => {
  const chip = await load("/src/components/models/member-chip.ts");
  expect(
    chip.memberChipLabel("zai-01", "glm-5.3") === "zai-01/glm-5.3",
    "成员名必须是「上游渠道/模型」",
  );
  expect(chip.memberChipLabel(" zai-01 ", " glm-5.3 ") === "zai-01/glm-5.3", "成员名必须 trim");
  expect(chip.memberChipLabel(undefined, "glm-5.3") === "glm-5.3", "上游渠道缺失时只显示模型名");
  const labelOf = chip.memberLabeler(chipUpstreamModels, new Map([["um_gone", "glm-4.6"]]));
  expect(
    labelOf("um_01") === "zai-01/glm-5.3",
    "memberLabeler 必须输出上游渠道/模型，实际 " + labelOf("um_01"),
  );
  expect(labelOf("um_gone") === "glm-4.6", "上游模型列表缺失时回退服务端 join 名");
  expect(!labelOf("um_01").includes(" · "), "成员名不能再用「模型名 · 上游名」");
  const layers = chip.memberLayers(chipMembers, labelOf, "failover");
  expect(
    JSON.stringify(layers.map((layer) => layer.title)) === JSON.stringify(["第 1 层", "第 2 层"]),
    "按 priority 升序分两层，实际 " + JSON.stringify(layers.map((layer) => layer.title)),
  );
  expect(
    layers[0].chips.length === 1 && layers[1].chips.length === 2,
    "同 priority 必须归入同一层",
  );
  expect(
    JSON.stringify(layers[1].chips.map((item) => item.label)) ===
      JSON.stringify(["zai-01/glm-5.3-flash", "nebula-01/nebula-chat-1"]),
    "同层保持草稿顺序，实际 " + JSON.stringify(layers[1].chips.map((item) => item.label)),
  );
  expect(
    JSON.stringify(layers.flatMap((layer) => layer.chips.map((item) => item.order))) ===
      JSON.stringify([1, 2, 3]),
    "chip order 必须是分层后的全局 1-based 顺序",
  );
  expect(chip.memberLayers([], labelOf, "failover").length === 0, "空成员不能凭空造层");
});

check("member-chip：conditional 顺序、末位兜底与多密钥提示", async () => {
  const chip = await load("/src/components/models/member-chip.ts");
  const labelOf = chip.memberLabeler(chipUpstreamModels, new Map());
  const chips = chip
    .memberLayers(conditionalMembers, labelOf, "conditional")
    .flatMap((layer) => layer.chips);
  expect(
    JSON.stringify(chips.map((item) => item.order)) === JSON.stringify([1, 2, 3]),
    "conditional 必须给出顺序徽标序号",
  );
  expect(
    JSON.stringify(chips.map((item) => item.fallback)) === JSON.stringify([false, false, true]),
    "只有末位 when 留空的成员是兜底",
  );
  const fallback = chip.conditionalFallback(conditionalMembers, labelOf, "conditional");
  expect(
    fallback !== null && fallback.label === "nebula-01/nebula-chat-1",
    "conditionalFallback 必须返回末位兜底成员",
  );
  expect(
    chip.conditionalFallback(
      conditionalMembers.map((item) => ({ ...item, when: "true" })),
      labelOf,
      "conditional",
    ) === null,
    "末位 when 非空时没有兜底",
  );
  expect(
    chip.conditionalFallback(chipMembers, labelOf, "failover") === null,
    "仅 conditional 模式才有末位兜底",
  );
  const hint = chip.conditionalMultiKeyHint([{ upstream_model_id: "um_01" }], chipUpstreamModels, [
    { id: "up_01", name: "zai-01", key_count: 3 },
  ]);
  expect(typeof hint === "string" && hint.includes("E20"), "多密钥提示必须提到 E20");
  expect(
    chip.conditionalMultiKeyHint([{ upstream_model_id: "um_01" }], chipUpstreamModels, [
      { id: "up_01", name: "zai-01", key_count: 1 },
    ]) === null,
    "单密钥不提示 E20",
  );
});

check("MemberChipFlow：已选成员表格化、候选服务端搜索（SSR，W7 票05）", async () => {
  const flowView = await load("/src/components/models/member-chip-flow.tsx");
  const html = render(
    createElement(flowView.MemberChipFlow, {
      members: chipMembers,
      fallbackNames: chipFallbackNames,
      mode: "failover",
      onChange: () => {},
      load: chipLoadCandidates,
    }),
  );
  includesAll(
    html,
    [
      'data-slot="member-chip-flow"',
      'data-slot="member-table"',
      'data-slot="member-table-head"',
      'data-slot="member-row"',
      'data-slot="member-board-left"',
      'data-slot="member-board-right"',
      "优先级",
      "成员 / 上游",
      "同层 P2C 平权",
      "zai-01/glm-5.3",
      "zai-01/glm-5.3-flash",
      "nebula-01/nebula-chat-1",
    ],
    "成员表格与行内编辑流",
  );
  expect(
    !html.includes("glm-5.3 · zai-01") && !html.includes("zai-01 · glm-5.3"),
    "成员命名不能再用「模型名 · 上游名」",
  );
  expect((html.match(/data-slot="member-row"/g) ?? []).length === 3, "每个成员一行");
  // W9：三字段始终渲染（优先级/权重/条件，中文 aria-label）；非当前策略的字段 disabled，
  // 不再隐藏列——表头与列宽在策略切换时保持稳定。
  expect(inputTags(html, "优先级").length === 3, "每行必须有一个 优先级 行内输入");
  expect(inputTags(html, "权重").length === 3, "每行也必须渲染 权重 输入（failover 下 disabled）");
  expect(inputTags(html, "条件").length === 3, "每行也必须渲染 条件 输入（failover 下 disabled）");
  expect(
    inputTags(html, "权重").every((tag) => tag.includes('disabled=""')),
    "failover 的 权重 输入必须 disabled",
  );
  expect(
    inputTags(html, "条件").every((tag) => tag.includes('disabled=""')),
    "failover 的 条件 输入必须 disabled",
  );
  expect((html.match(/data-slot="member-row-remove"/g) ?? []).length === 3, "每行一个移除按钮");
  expect(
    (html.match(/data-slot="member-row-expand"/g) ?? []).length === 3,
    "每行一个显式展开 chevron",
  );
  includesAll(
    html,
    ["移除 zai-01/glm-5.3", "移除 nebula-01/nebula-chat-1", "展开更多配置 zai-01/glm-5.3"],
    "移除/展开按钮必须点名成员",
  );
  // 票 53：候选改成输入即搜索的服务端搜索框，候选 chip 全量原位渲染与双态一并下线。
  expect(html.includes('role="combobox"'), "候选区必须是输入即搜索的 combobox");

  const weighted = render(
    createElement(flowView.MemberChipFlow, {
      members: [
        { upstream_model_id: "um_04", priority: "0", weight: "60", when: "" },
        { upstream_model_id: "um_03", priority: "0", weight: "40", when: "" },
      ],
      fallbackNames: chipFallbackNames,
      mode: "weighted",
      onChange: () => {},
      load: chipLoadCandidates,
    }),
  );
  const weightInputs = inputTags(weighted, "权重");
  expect(weightInputs.length === 2, "weighted 每行必须可编辑 权重");
  expect(
    weightInputs.every((tag) => !tag.includes('disabled=""')),
    "weighted 的 权重 输入必须可编辑",
  );
  expect(
    weightInputs.some((tag) => tag.includes('value="60"')),
    "权重 输入必须回显草稿值",
  );
  expect(
    inputTags(weighted, "条件").every((tag) => tag.includes('disabled=""')),
    "weighted 的 条件 输入必须 disabled",
  );
  includesAll(weighted, ["权重"], "weighted 表头出现中文「权重」");
  expect(!weighted.includes("表达式"), "weighted 表头不得出现「表达式」");

  const conditional = render(
    createElement(flowView.MemberChipFlow, {
      members: conditionalMembers,
      fallbackNames: chipFallbackNames,
      mode: "conditional",
      onChange: () => {},
      load: chipLoadCandidates,
    }),
  );
  expect(
    (conditional.match(/data-slot="chip-order"/g) ?? []).length === 3,
    "conditional 每行必须显示顺序徽标",
  );
  expect(
    (conditional.match(/data-slot="chip-fallback"/g) ?? []).length === 1,
    "只有末位成员显示兜底标签",
  );
  expect(inputTags(conditional, "条件").length === 3, "conditional 每行渲染 条件 输入");
  expect(
    inputTags(conditional, "条件").every((tag) => !tag.includes('disabled=""')),
    "conditional 的 条件 输入必须可编辑",
  );
  expect(
    inputTags(conditional, "条件").some((tag) => tag.includes('value="request.tier')),
    "条件 输入必须回显 CEL 谓词",
  );
  expect(
    inputTags(conditional, "权重").every((tag) => tag.includes('disabled=""')),
    "conditional 的 权重 输入必须 disabled",
  );
  includesAll(
    conditional,
    ["末位兜底", "request.tier", "条件"],
    "conditional 必须显示 条件 与兜底，表头为中文「条件」",
  );
});

check("PublicModelPageView：成员表格新命名、末位兜底与成员脏标记", async () => {
  const { PublicModelPageView } = await load("/src/components/models/public-model-page.tsx");
  const html = render(
    createElement(PublicModelPageView, pageProps({ fallbackNames: chipFallbackNames })),
  );
  // 票 53：候选改成输入即搜索的服务端搜索框（AsyncCombobox），不再有「搜索上游渠道或模型」的旧写法。
  includesAll(
    html,
    [
      'data-slot="member-chip-flow"',
      'data-slot="member-table"',
      "优先级",
      "zai-01/glm-5.3",
      "输入上游渠道或模型名搜索",
      "点击图标加入",
    ],
    "单页成员表格",
  );
  expect(
    !html.includes("glm-5.3 · zai-01") && !html.includes("zai-01 · glm-5.3"),
    "成员名不能再是「模型名 · 上游名」",
  );
  const dirtyMembers = render(
    createElement(
      PublicModelPageView,
      pageProps({ fallbackNames: chipFallbackNames, dirty: dirtyStateOf(["members"]) }),
    ),
  );
  const memberSection = dirtyMembers.slice(
    dirtyMembers.indexOf("成员编排"),
    dirtyMembers.indexOf("只读摘要"),
  );
  includesAll(
    memberSection,
    ['data-slot="dirty-field"', 'data-dirty="true"', "已修改", "撤销成员编排"],
    "成员段必须有脏标记与撤销入口",
  );
  const conditional = render(
    createElement(
      PublicModelPageView,
      pageProps({
        fallbackNames: chipFallbackNames,
        form: pageForm({
          routing_mode: "conditional",
          members: [
            {
              upstream_model_id: "um_01",
              priority: "1",
              weight: "",
              when: 'request.tier == "pro"',
            },
            { upstream_model_id: "um_02", priority: "2", weight: "", when: "" },
          ],
        }),
      }),
    ),
  );
  includesAll(
    conditional,
    ["条件路由末位兜底：zai-01/glm-5.3-flash", "末位兜底"],
    "conditional 兜底必须用新命名",
  );
});

check("接线：成员 chip 流替换 MemberBoard，新建与编辑共用整页编辑器", () => {
  const page = read("src/components/models/public-model-page.tsx");
  includesAll(page, ["MemberChipFlow", "DirtyField", "撤销成员编排"], "成员段接线");
  expect(!page.includes("MemberBoard"), "单页编辑器不得再用 MemberBoard");
  expect(!page.includes('" · "'), "单页编辑器不得再用「模型名 · 上游名」拼接");
  const models = readModels();
  const legacyEditor = "Member" + "Editor";
  expect(!models.includes(legacyEditor), "票 63：列表不得再引用旧成员编辑器");
  expect(!models.includes("PublicModelCreateDialog"), "票 63：新建不得再走独立弹窗");
  includesAll(models, ['navigate("/models/public/new")'], "列表新建入口");
  const editor = read("src/components/models/public-model-editor.tsx");
  includesAll(
    editor,
    ["isNew", "createPublicModel", "publicModelSessionReducer", "initialPublicModelSession"],
    "新建复用整页编辑器",
  );
  const editSession = read("src/components/models/public-model-edit-session.ts");
  includesAll(editSession, ["EMPTY_PUBLIC_MODEL_FORM", "patchPayloadOf"], "新建空草稿与无 targets 载荷契约");
  const flow = read("src/components/models/member-chip-flow.tsx");
  includesAll(
    flow,
    [
      'data-slot="member-row"',
      'data-slot="member-candidates"',
      'data-slot="member-table"',
      "搜索上游模型名或上游渠道",
      "末位兜底",
    ],
    "行内编辑流结构契约",
  );
  includesAll(flow, ["@/components/ui/button"], "行内编辑流必须复用 Button 原语");
  expect(
    !flow.includes("<button"),
    "行内编辑流不得手写 <button>（成员行、移除、候选 chip 都走原语）",
  );
  const chip = read("src/components/models/member-chip.ts");
  includesAll(
    chip,
    [
      "memberChipLabel",
      "memberLayers",
      "conditionalFallback",
    ],
    "纯函数契约",
  );
});

// ---------- 10. 统一悬浮详情 HoverInfo（W7 ticket 08）：语义色与稳定态 ----------
check("HoverInfo 浮层：底色与前景走语义 token，不写死颜色（浅深主题自适应）", () => {
  const src = read("src/components/ui/hover-info.tsx");
  includesAll(src, ["bg-popover", "text-popover-foreground"], "浮层底色与前景色");
  const magic = src.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g);
  expect(!magic, "浮层不得出现魔法色值：" + (magic ?? []).join("、"));
});

check(
  "HoverInfo：禁用与空内容是稳定态——不浮层、不新增焦点落点、禁用标记 aria-disabled",
  async () => {
    const { HoverInfo } = await load("/src/components/ui/hover-info.tsx");
    const disabled = render(
      createElement(
        HoverInfo,
        { content: "详情", disabled: true },
        createElement("span", null, "关闭"),
      ),
    );
    expect(disabled.includes('aria-disabled="true"'), "禁用态必须标记 aria-disabled");
    expect(!disabled.includes('tabindex="0"'), "禁用态不得新增焦点落点");
    const empty = render(
      createElement(HoverInfo, { content: "" }, createElement("span", null, "关闭")),
    );
    expect(!empty.includes('tabindex="0"'), "空内容不得新增焦点落点（没有详情可读）");
    expect(!empty.includes('aria-disabled="true"'), "空内容不是禁用，只是没有详情可展示");
  },
);

// ---------- 11. 模型参数列（W7 ticket 09）：语义色与缺失值口径 ----------
check("参数列与悬浮详情：走语义色 token，不写死颜色", () => {
  const src = read("src/components/models/model-params-cell.tsx");
  includesAll(src, ["text-body", "text-faint"], "参数单元格与详情行必须走语义色");
  const magic = src.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g);
  expect(!magic, "参数单元格不得出现魔法色值：" + (magic ?? []).join("、"));
});

check("缺失值口径：两处模型表共用同一个「未配置」写法", () => {
  const vocab = read("src/components/models/model-vocab.ts");
  expect(vocab.includes('PARAM_MISSING = "未配置"'), "缺失值口径必须收在一个常量里");
  const models = readModels();
  const panel = read("src/components/upstreams/models-panel.tsx");
  for (const [file, text] of [
    ["models.tsx", models],
    ["models-panel.tsx", panel],
  ]) {
    expect(
      text.includes("ModelParamsCell"),
      file + " 必须复用共享参数单元格（缺失值口径不得各写各的）",
    );
    expect(!text.includes("未声明"), file + " 参数列不得再出现旧口径「未声明」");
  }
});

// ---------- 12. 模型状态图标（W7 ticket 10）：语义色与单一文案来源 ----------
check("状态图标：走语义色 token，不写死颜色（浅深主题自适应）", () => {
  const src = read("src/components/ui/status-icon.tsx");
  includesAll(src, ["toneText"], "状态图标必须走语义色映射（lib/semantic-tone）");
  const magic = src.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g);
  expect(!magic, "状态图标不得出现魔法色值：" + (magic ?? []).join("、"));
});

check("状态文案口径：关闭/冷却/未知三态文案收在 statusDetailText 一处", async () => {
  const { statusDetailText } = await load("/src/components/ui/status-icon.tsx");
  expect(statusDetailText("closed") === "已关闭，人工启用后恢复", "关闭文案口径漂移");
  expect(statusDetailText("unknown") === "状态未知", "未知文案口径漂移");
  expect(statusDetailText("normal") === "", "normal 没有详情文案");
  const cooling = statusDetailText("cooling", 1795000000000);
  expect(
    /冷却中，\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} 后解除/.test(cooling),
    "冷却文案格式漂移：" + cooling,
  );
  expect(statusDetailText("cooling") === "冷却中", "没有解除时间时只写「冷却中」");
});

// ---------- run ----------
server = await createServer({
  configFile: join(webRoot, "vite.config.ts"),
  root: webRoot,
  logLevel: "silent",
  server: { middlewareMode: true },
  appType: "custom",
});
// 夹具里的保存反馈要与产品同一份状态机，vite 起好之后才能载入。
saveFeedbackApi = await load("/src/lib/save-feedback/state.ts");

const failures = [];
try {
  for (const { name, fn } of checks) {
    try {
      await fn();
      console.log("ok   - " + name);
    } catch (error) {
      failures.push({ name, message: error && error.message ? error.message : String(error) });
      console.log(
        "FAIL - " + name + "\n       " + (error && error.message ? error.message : error),
      );
    }
  }
} finally {
  await server.close();
}

console.log("\n" + (checks.length - failures.length) + "/" + checks.length + " checks passed");
if (failures.length > 0) {
  console.error("\n未通过的契约：");
  for (const failure of failures) console.error("- " + failure.name + "：" + failure.message);
  process.exitCode = 1;
}
