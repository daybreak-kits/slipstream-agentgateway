#!/usr/bin/env node
/**
 * Slipstream 全站浏览器验收（ticket 20 前置）
 *
 * 覆盖（对应 docs/ACCEPTANCE.md「自动可执行」条目）：
 *   - 登录页品牌、错误密码、真实登录
 *   - 管理员登录后主导航 8+ 页面逐页加载、无错误边界/NaN/undefined、console 无 error
 *   - 网关策略现行表单页签（流量策略/护栏）可打开且有编辑入口；旧 MCP 页签/深链已退场（ticket 02）
 *   - 上游详情四个 Tab（连接与密钥/路由与模型/请求与响应/其他设置）可切换；逐模型探测/逐把密钥测试
 *   - 模型管理两 Tab、公开模型「编辑」进整页 /models/public/:id（单 PATCH/唯一保存/成员 chip）
 *   - 设置拆分为「用户设置 / 运营设置」两个独立页面（运营设置五段含连接地址、系统参数、单点登录）
 *   - 看板三 Tab + 分流隐藏阶段（后端 collapse 投影）+ 8 KPI 卡（≥1,000 进位 fmtCompactCount，DESIGN.md 第 12 节）+ 热力图三档
 *   - 日志模型列两行 +「N 次尝试」路由链 popover + 费用两行
 *   - 表格操作列 sticky 冻结、头身对齐、数字格式；字段级脏标记与语义色
 *   - 模型试验 18 项参数（默认 chat 模型显示思考档位）、会话复制/删除/重试、模型对话框
 *   - 客户看不到成本/管理员/用户管理入口；用户设置从头像菜单进入；已删入口 /cost 落 404 或用户设置、/admins 落 404；后端权限边界（/reports/margin 403、/bills/my-spend 200）
 *   - 分销商可进用户页、仍无成本
 *
 * 运行前提：
 *   1) 默认自起隔离站点（临时 SQLite + 空闲端口，带演示数据；需要 --dist 或 web/dist 的构建产物）
 *   2) 显式传 --base-url（双端口时再传 --api-url）时才指向你已经启动的外部站点
 *   3) 浏览器：优先 playwright；没有则 playwright-core + 本机 Edge/Chrome（--channel msedge|chrome 或 PLAYWRIGHT_CHROMIUM_EXECUTABLE）
 *
 * 用法：
 *   node web/tests/acceptance_browser.mjs                                              # 自起隔离站点
 *   node web/tests/acceptance_browser.mjs --base-url http://127.0.0.1:3780             # 显式指向单端口站点
 *   node web/tests/acceptance_browser.mjs --base-url http://localhost:5173 --api-url http://localhost:<用户平台端口>  # Vite HMR 模式
 *   node web/tests/acceptance_browser.mjs --channel msedge --headed
 *   node web/tests/acceptance_browser.mjs --admin admin:admin --user wangwu:admin --agent lisi:admin
 *   node web/tests/acceptance_browser.mjs --strict      # PENDING 也当失败（ticket 06/10/16 合入后用作发布门禁）
 *   node web/tests/acceptance_browser.mjs --only login.brand,playground.params
 *
 * 退出码：0 全部通过（允许 PENDING）；1 有 FAIL；2 环境/依赖未就绪（未执行验收，不算通过）
 * 证据：web/tests/.logs/acceptance/<时间戳>/report.json + report.md + *.png（.logs/ 已在 web/tests/.gitignore 中，不入库）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { launchBrowser, loadPlaywright, parseCred, parseFlags, stamp } from "./lib/cli.mjs";
import { startIsolatedSite } from "./lib/isolated_site.mjs";
import { openTargetedSession } from "./lib/session.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");

/* ------------------------------------------------------------------ *
 * 0. 参数与配置
 * ------------------------------------------------------------------ */

const flags = parseFlags(process.argv.slice(2));
// 不给默认端口：没传 --base-url 就由脚本自己起隔离站点（临时 SQLite + 空闲端口）。
// 端口写死过 http://localhost:3700，那是维护者正在用的平台，登录会吊销他的会话。
let BASE_URL = (flags.get("base-url") || process.env.ACCEPTANCE_BASE_URL || "").replace(/\/$/, "");
// 显式只传 --base-url 时按单端口同源处理（API_URL 跟 BASE_URL 同址）；--api-url 用于 Vite HMR 双端口。
let API_URL = (flags.get("api-url") || process.env.ACCEPTANCE_API_URL || BASE_URL).replace(/\/$/, "");
const STRICT = flags.has("strict");
const HEADED = flags.has("headed");
const CHANNEL = flags.get("channel") || process.env.PLAYWRIGHT_CHANNEL || "";
const ONLY = flags.has("only") ? String(flags.get("only")).split(",").map((s) => s.trim()).filter(Boolean) : null;
const TEXT_IGNORE = flags.has("text-ignore") ? new RegExp(String(flags.get("text-ignore")), "g") : null;

const ADMIN_CRED = parseCred(flags.get("admin") || process.env.ACCEPTANCE_ADMIN, { user: "admin", pass: "admin" });
const USER_CRED = parseCred(flags.get("user") || process.env.ACCEPTANCE_USER, { user: "wangwu", pass: "admin" });
const AGENT_CRED = parseCred(flags.get("agent") || process.env.ACCEPTANCE_AGENT, { user: "lisi", pass: "admin" });

const OUT = path.resolve(flags.get("out") || path.join(ROOT, "web", "tests", ".logs", "acceptance", stamp()));
fs.mkdirSync(OUT, { recursive: true });

const CONSOLE_IGNORE = [
  "Download the React DevTools",
  "ResizeObserver loop",
  ...(flags.has("console-ignore") ? String(flags.get("console-ignore")).split(",").filter(Boolean) : []),
];

/* ------------------------------------------------------------------ *
 * 1. 结果模型
 * ------------------------------------------------------------------ */

const results = [];
let currentEvidence = [];

class CheckError extends Error {}
class MissingError extends Error {}
class SkipError extends Error {}

function assert(condition, message) {
  if (!condition) throw new CheckError(message);
}

function assertIncludes(haystack, needle, label) {
  assert(haystack.includes(needle), (label || "文案") + "缺少「" + needle + "」");
}

async function test(id, title, fn, options) {
  const opts = options || {};
  if (ONLY && !ONLY.includes(id)) return;
  if (opts.skip) {
    results.push({ id, title, status: "skip", detail: opts.skip, evidence: [] });
    return;
  }
  currentEvidence = [];
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ id, title, status: "pass", detail: detail || "", evidence: currentEvidence, ms: Date.now() - started });
    console.log("PASS  " + id + "  " + title);
  } catch (error) {
    const isMissing = error instanceof MissingError;
    const isSkip = error instanceof SkipError;
    const status = isSkip ? "skip" : isMissing && opts.pending ? "pending" : "fail";
    const suffix = status === "pending" ? "（待 " + opts.pending + " 合入）" : "";
    results.push({
      id,
      title,
      status,
      detail: String(error.message || error) + suffix,
      evidence: currentEvidence,
      ms: Date.now() - started,
    });
    const mark = status === "pass" ? "PASS" : status === "fail" ? "FAIL" : status === "pending" ? "PENDING" : "SKIP";
    console.log(mark + "  " + id + "  " + title + " —— " + String(error.message || error) + suffix);
  } finally {
    currentEvidence = [];
  }
}

function summary() {
  const counts = { pass: 0, fail: 0, pending: 0, skip: 0 };
  for (const r of results) counts[r.status] = (counts[r.status] || 0) + 1;
  return counts;
}

/* ------------------------------------------------------------------ *
 * 2. 浏览器与页面辅助
 * ------------------------------------------------------------------ */

/**
 * 会话（登录 / 访问 / 断言 / 取证）全部在 lib/session.mjs，这里只给它本脚本的配置。
 * 截图通过 evidence 回调登记到当前用例的证据列表（test() 每条都会重置 currentEvidence）。
 *
 * 目标地址必须在调用时才取：BASE_URL / API_URL 由 main() 在起了隔离站点之后才赋值，
 * 模块加载时抄走的是空串；openTargetedSession 对空目标直接停跑，不创建任何会话（票 197、222）。
 */
function sessionOptions() {
  return {
    base: BASE_URL,
    apiBase: API_URL,
    consoleIgnore: CONSOLE_IGNORE,
    textIgnore: TEXT_IGNORE,
    outDir: OUT,
    evidence: (file) => currentEvidence.push(file),
  };
}

/**
 * 焦点描边量测（票 202；规范 15.2、0.3 第 5 条）。
 *
 * 量法：输入框必须已被键盘聚焦、描边确实出现；取描边外沿（边框盒各边外扩「描边宽度 + 偏移」），
 * 要求四边都落在各级裁切祖先（overflow 不是 visible 的父级，量到弹层为止）的可见范围内。
 * 只量输入框自身的边框盒会漏掉被裁掉的描边；鼠标点进时描边不一定出现，量了会假绿。
 * 先等弹层进场动画结束：动画期间的缩放会让余量读数失真。
 */
async function measureFocusRing(input) {
  await input.evaluate(async (el) => {
    const pending = [];
    for (let node = el; node; node = node.parentElement) {
      for (const animation of node.getAnimations()) {
        // 循环动画（加载指示一类）等不到结束，跳过。
        if (animation.effect && animation.effect.getTiming().iterations === Infinity) continue;
        pending.push(animation.finished.catch(() => {}));
      }
    }
    await Promise.race([Promise.all(pending), new Promise((resolve) => setTimeout(resolve, 2000))]);
    return true;
  });
  return await input.evaluate((el) => {
    const style = getComputedStyle(el);
    const width = parseFloat(style.outlineWidth);
    const offset = parseFloat(style.outlineOffset);
    const shown = style.outlineStyle !== "none" && width > 0;
    const grow = shown ? width + offset : 0;
    const rect = el.getBoundingClientRect();
    const ring = { top: rect.top - grow, right: rect.right + grow, bottom: rect.bottom + grow, left: rect.left - grow };
    // 可见范围至少是视口本身（裁切到视口外的描边同样不可见）；不能从 ±Infinity 起算，
    // 否则元素没有裁切祖先时四边余量恒为 Infinity，裁切断言永远不可能失败（规范 19.4）。
    const clip = { top: 0, right: window.innerWidth, bottom: window.innerHeight, left: 0 };
    let clippers = 0;
    for (let node = el.parentElement; node; node = node.parentElement) {
      const computed = getComputedStyle(node);
      const clipsX = computed.overflowX !== "visible";
      const clipsY = computed.overflowY !== "visible";
      if (clipsX || clipsY) {
        // 裁切发生在内边距盒（边框内侧）；滚动条占的那一条也不算可见范围。
        const box = node.getBoundingClientRect();
        const top = box.top + node.clientTop;
        const left = box.left + node.clientLeft;
        if (clipsY) {
          clip.top = Math.max(clip.top, top);
          clip.bottom = Math.min(clip.bottom, top + node.clientHeight);
        }
        if (clipsX) {
          clip.left = Math.max(clip.left, left);
          clip.right = Math.min(clip.right, left + node.clientWidth);
        }
        clippers += 1;
      }
      if (node.getAttribute("role") === "dialog") break;
    }
    const round = (value) => Math.round(value * 10) / 10;
    const margin = {
      top: round(ring.top - clip.top),
      right: round(clip.right - ring.right),
      bottom: round(clip.bottom - ring.bottom),
      left: round(ring.left - clip.left),
    };
    return {
      focused: document.activeElement === el,
      focusVisible: el.matches(":focus-visible"),
      outlineStyle: style.outlineStyle,
      outlineWidth: width,
      outlineOffset: offset,
      margin,
      clippers,
    };
  });
}

const RING_SIDE_NAMES = { top: "上", right: "右", bottom: "下", left: "左" };

function describeFocusRing(ring) {
  return (
    "描边 " + ring.outlineWidth + "px / 偏移 " + ring.outlineOffset + "px，四边到可见范围的余量 " +
    Object.keys(RING_SIDE_NAMES).map((side) => RING_SIDE_NAMES[side] + " " + ring.margin[side]).join(" / ") +
    " px，裁切祖先 " + ring.clippers + " 个"
  );
}

/** 描边量测的判定：焦点在、描边出现、四边余量都不为负（留 0.5px 给亚像素取整）。 */
function assertFocusRingInside(ring, label) {
  assert(
    ring.focused && ring.focusVisible,
    label + "：焦点不在搜索框上，或不是键盘进入（:focus-visible 不成立），量不到焦点描边",
  );
  assert(
    ring.outlineStyle !== "none" && ring.outlineWidth > 0,
    label + "：键盘聚焦后焦点描边没有出现（outline-style " + ring.outlineStyle + "）",
  );
  // 票 202：这组断言的缺陷形态就是「描边被裁切」，所以必须真的量到至少一个裁切祖先
  // （Command / 弹层容器的 overflow-hidden）；没有裁切祖先说明量测口径失效，不能算通过。
  assert(
    ring.clippers > 0,
    label + "：描边量测没有找到任何裁切祖先（overflow 非 visible），无法证明不被裁切（规范 19.4）",
  );
  const clipped = Object.keys(RING_SIDE_NAMES).filter((side) => ring.margin[side] < -0.5);
  assert(
    clipped.length === 0,
    label + "：焦点描边被裁切（" + clipped.map((side) => RING_SIDE_NAMES[side] + "边").join("、") + "，规范 15.2）。" +
      describeFocusRing(ring),
  );
  return describeFocusRing(ring);
}




/* ------------------------------------------------------------------ *
 * 3. 预检
 * ------------------------------------------------------------------ */

async function preflight() {
  const problems = [];
  try {
    const health = await fetch(API_URL + "/api/v1/health", { signal: AbortSignal.timeout(5000) });
    if (!health.ok) problems.push("用户平台 /api/v1/health 返回 " + health.status + "（" + API_URL + "）");
  } catch (error) {
    problems.push("用户平台不可达 " + API_URL + "：" + String(error.message || error));
  }
  try {
    const web = await fetch(BASE_URL + "/login", { signal: AbortSignal.timeout(5000) });
    if (!web.ok) problems.push("管理台 /login 返回 " + web.status + "（" + BASE_URL + "）");
  } catch (error) {
    problems.push("管理台不可达 " + BASE_URL + "：" + String(error.message || error));
  }
  return problems;
}

/* ------------------------------------------------------------------ *
 * 4. 主流程
 * ------------------------------------------------------------------ */

const meta = {
  startedAt: new Date().toISOString(),
  baseUrl: BASE_URL,
  apiUrl: API_URL,
  strict: STRICT,
  node: process.version,
  playwright: null,
  browser: null,
  artifacts: path.relative(ROOT, OUT).replace(/\\/g, "/"),
};

function writeReport(infraError) {
  const counts = summary();
  const report = { meta, infraError: infraError || null, summary: counts, results };
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));
  const lines = [];
  lines.push("# Slipstream 浏览器验收报告");
  lines.push("");
  lines.push("- 时间：" + meta.startedAt + " → " + new Date().toISOString());
  lines.push("- 管理台：" + BASE_URL + " · 用户平台：" + API_URL);
  lines.push("- 浏览器：" + (meta.playwright || "未加载") + " · " + (meta.browser || "-"));
  lines.push("- 结果： PASS " + counts.pass + " / FAIL " + counts.fail + " / PENDING " + counts.pending + " / SKIP " + counts.skip);
  if (infraError) lines.push("- 未执行原因：" + infraError);
  lines.push("");
  lines.push("| 检查 | 状态 | 说明 |");
  lines.push("|---|---|---|");
  for (const r of results) {
    lines.push("| " + r.id + " | " + r.status.toUpperCase() + " | " + String(r.detail || "").replace(/\|/g, "\\|").slice(0, 300) + " |");
  }
  lines.push("");
  lines.push("证据（截图与 JSON 均在 " + meta.artifacts + "/）：");
  for (const r of results) for (const file of r.evidence || []) lines.push("- " + file);
  fs.writeFileSync(path.join(OUT, "report.md"), lines.join("\n") + "\n");
  console.log("");
  console.log("报告：" + path.relative(ROOT, OUT).replace(/\\/g, "/") + "/report.md");
  console.log("证据目录：" + path.relative(ROOT, OUT).replace(/\\/g, "/") + "/");
}

async function main() {
  console.log("# Slipstream 浏览器验收");
  // 没显式给目标就自己起一套：临时 SQLite + 空闲端口，绝不默认指向别人正在用的实例。
  let site = null;
  if (!BASE_URL) {
    site = await startIsolatedSite({
      apiRoot: path.join(ROOT, "api"),
      distDir: flags.get("dist") || process.env.ACCEPTANCE_DIST || path.join(ROOT, "web", "dist"),
      outDir: OUT,
      admin: ADMIN_CRED,
      seedDemo: true,
      label: "acceptance",
    });
    BASE_URL = site.baseUrl;
    API_URL = site.baseUrl;
    console.log("隔离站点：" + BASE_URL + "（自起，临时 SQLite）");
    process.on("exit", () => site.stop());
  }
  meta.baseUrl = BASE_URL;
  meta.apiUrl = API_URL;
  try {
    await runAcceptance();
  } finally {
    if (site) site.stop();
  }
}

async function runAcceptance() {
  console.log("管理台 " + BASE_URL + " · 用户平台 " + API_URL + " · 证据 " + meta.artifacts);
  console.log("");

  const playwright = await loadPlaywright();
  if (!playwright) {
    const message = [
      "未找到 playwright / playwright-core。",
      "  方案 A（本仓零依赖，推荐）：cd web && npm i -D playwright-core && node web/tests/acceptance_browser.mjs --channel msedge",
      "  方案 B：cd web && npm i -D playwright && npx playwright install chromium",
      "  方案 C：用 browser MCP（Playwright MCP）按 docs/ACCEPTANCE.md 的「浏览器 MCP 手测路径」逐条执行，证据存 web/tests/.logs/acceptance/<时间戳>/",
    ].join("\n");
    meta.playwright = "missing";
    writeReport(message);
    console.error(message);
    process.exit(2);
  }
  meta.playwright = playwright.module;

  const problems = await preflight();
  if (problems.length > 0) {
    const message = [
      "服务未就绪，跳过浏览器验收：",
      ...problems.map((p) => "  - " + p),
      "  默认不传 --base-url 时由脚本自起隔离站点；请确认构建产物存在（--dist 或 web/dist）且目标可达。",
      "  显式指向外部实例：--base-url <管理台地址>（Vite HMR 再加 --api-url <用户平台地址>）。",
    ].join("\n");
    writeReport(message);
    console.error(message);
    process.exit(2);
  }

  let browser;
  try {
    const launched = await launchBrowser(playwright, { channel: CHANNEL, headed: HEADED, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "" });
    browser = launched.browser;
    meta.browser = JSON.stringify(launched.options);
  } catch (error) {
    const message = String(error.message || error) + "\n  检查 Edge/Chrome 是否安装；或用 --channel msedge / PLAYWRIGHT_CHROMIUM_EXECUTABLE 指定可执行文件。";
    writeReport(message);
    console.error(message);
    process.exit(2);
  }

  const admin = await openTargetedSession(browser, { role: "admin", ...sessionOptions() });
  admin.cred = ADMIN_CRED;

  /** 已删入口/错误地址的统一判定：404 页文案（各页面版本略有差异，合并一处维护）。 */
  const isMissingPageText = (text) => /页面不存在|没有这个页面|找不到页面|404|Not Found/i.test(text);

  /* ---------- 登录页 ---------- */
  await test("login.brand", "登录页品牌（title/logo/驭流+Slipstream）", async () => {
    const before = admin.consoleErrors.length;
    await admin.gotoLogin();
    const title = await admin.page.title();
    assertIncludes(title, "驭流", "页面 title");
    assertIncludes(title, "Slipstream", "页面 title");
    const logo = admin.page.locator('img[src*="logo-v10-contrast.svg"]');
    // dev server 首屏要等 Vite 编译 + React 挂载，先等选择器出现再断言
    await admin.page.waitForSelector('img[src*="logo-v10-contrast.svg"]', { state: "visible", timeout: 15000 }).catch(() => {});
    assert((await logo.count()) > 0, "登录页缺少 logo-v10-contrast.svg");
    assert(await logo.first().isVisible(), "登录页 logo 不可见");
    const text = await admin.page.locator("body").innerText();
    assertIncludes(text, "驭流", "登录页文案");
    // 品牌副行被 text-transform: uppercase 渲染为 SLIPSTREAM，正文 innerText 因此不含原大小写；按不区分大小写断言。
    assertIncludes(text.toLowerCase(), "slipstream", "登录页文案");
    admin.assertNoNewErrors(before, "登录页");
    await admin.shot("login-brand");
    return "title=" + title;
  });

  await test("login.wrong-password", "错误密码显示后端错误信息且停留在登录页", async () => {
    await admin.gotoLogin();
    const wrong = { user: ADMIN_CRED.user, pass: "definitely-wrong-" + Date.now() };
    await admin.submitLogin(wrong);
    const outcome = await admin.waitLoginOutcome();
    assert(!outcome.ok, "错误密码竟然登录成功");
    assert(/用户名或密码错误|登录失败|401/.test(outcome.message), "错误提示不符合预期：" + outcome.message);
    assert(new URL(admin.page.url()).pathname.startsWith("/login"), "错误密码后离开了 /login");
    assert(admin.pageErrors.length === 0, "错误密码流程出现未捕获异常：" + admin.pageErrors.join(" | "));
    await admin.shot("login-wrong-password");
    return "提示：" + outcome.message;
  });

  await test("api.health", "用户平台 /api/v1/health 可用", async () => {
    const health = await admin.apiGet("/api/v1/health");
    assert(health.status === 200, "健康检查返回 " + health.status);
    return JSON.stringify(health.body).slice(0, 200);
  });

  await test("login.admin", "管理员真实登录成功并拿到全部权限", async () => {
    const before = admin.consoleErrors.length;
    const outcome = await admin.login(ADMIN_CRED);
    if (!outcome.ok) throw new CheckError("管理员登录失败：" + outcome.message + "（先跑 seed_demo.py）");
    await admin.settle();
    const me = await admin.apiGet("/api/v1/auth/me");
    assert(me.status === 200, "/api/v1/auth/me 返回 " + me.status);
    const permissions = (me.body && me.body.permissions) || [];
    assert(permissions.includes("billing:cost"), "管理员缺少 billing:cost 权限");
    assert(permissions.includes("roles:read"), "管理员缺少 roles:read 权限");
    admin.assertNoNewErrors(before, "登录后首页");
    await admin.shot("login-admin-home");
    return "权限 " + permissions.length + " 项 · 角色 " + (me.body && me.body.role);
  });

  /* ---------- 主导航 ---------- */
  let adminLinks = [];

  await test("admin.nav", "管理员主导航渲染 8+ 个页面入口", async () => {
    await admin.ensureAuthed();
    adminLinks = await admin.navLinks();
    assert(adminLinks.length >= 8, "侧栏只渲染了 " + adminLinks.length + " 个导航项，要求 ≥ 8");
    for (const link of adminLinks) {
      assert(link.href.startsWith("/"), "导航项 href 异常：" + JSON.stringify(link));
      assert(link.label.length > 0, "导航项缺少文案：" + link.href);
    }
    return adminLinks.map((l) => l.label + "(" + l.href + ")").join(" ");
  });

  await test("shell.command-palette", "Ctrl+K 全局搜索可打开、搜索并 Esc 关闭；搜索框焦点描边四边不被弹层裁切", async () => {
    await admin.ensureAuthed();
    await admin.visit("/", "全局概览");
    const from = admin.consoleErrors.length;
    // 自起站点没有演示数据（票 197 修好种子前灌不进去）：先确认有一个名字含 glm 的
    // 可搜对象，保证「搜索 glm 有命中」这半段在任何空站点上都可复现。
    const listed = await admin.page.request.get(API_URL + "/api/v1/upstreams?page_size=200", { headers: { Accept: "application/json" } });
    assert(listed.status() === 200, "上游列表返回 " + listed.status());
    const upstreams = ((await listed.json()) || {}).items || [];
    if (!upstreams.some((row) => String(row.name || "").includes("glm"))) {
      const created = await admin.page.request.post(API_URL + "/api/v1/upstreams", {
        headers: { Accept: "application/json" },
        data: {
          name: "glm-搜索探针上游",
          base_url: "http://127.0.0.1:9/v1",
          api_style: "openai_chat",
          api_key: "sk-probe-search-only",
        },
      });
      assert(created.status() === 201 || created.status() === 200, "创建搜索探针上游失败：" + created.status());
    }
    // 票 202：描边量测要键盘进入（Ctrl+K 落焦），鼠标点进会假绿；先量描边再打字。
    await admin.page.keyboard.press("Control+k");
    const dialog = admin.page.getByRole("dialog");
    await dialog.waitFor({ state: "visible", timeout: 8000 });
    const input = dialog.getByPlaceholder(/搜索上游/);
    await input.waitFor({ state: "visible", timeout: 5000 });
    const ring = assertFocusRingInside(await measureFocusRing(input), "全局搜索弹层");
    await admin.shot("shell-command-palette-focus-ring");
    await input.fill("glm");
    await admin.page.waitForTimeout(900);
    const text = await dialog.innerText();
    assert(!text.includes("正在加载"), "全局搜索仍在加载");
    assert(!text.includes("没有匹配的结果"), "搜索 glm 没有匹配结果");
    assert(text.includes("共 ") && text.includes("条"), "全局搜索缺少结果计数");
    await admin.shot("shell-command-palette");
    await admin.page.keyboard.press("Escape");
    await admin.page.waitForTimeout(400);
    assert((await admin.page.getByRole("dialog").count()) === 0, "Esc 未能关闭全局搜索");
    admin.assertNoNewErrors(from, "全局搜索");
    return "Ctrl+K 打开搜索，glm 有命中，Esc 关闭；" + ring;
  });

  await test("shell.combobox-focus-ring", "异步组合框下拉：键盘进入后搜索框焦点描边四边不被裁切（票 202）", async () => {
    await admin.ensureAuthed();
    await admin.visit("/logs", "使用日志");
    const from = admin.consoleErrors.length;
    const trigger = admin.page.getByRole("combobox", { name: "按公开模型筛选" }).first();
    await trigger.waitFor({ state: "visible", timeout: 10000 });
    // 键盘进入：聚焦触发器后按 Enter 打开下拉（触发器只在点击、Enter、空格时打开，方向键不开）。
    await trigger.focus();
    await admin.page.keyboard.press("Enter");
    const search = admin.page.getByPlaceholder("搜索公开模型名").first();
    await search.waitFor({ state: "visible", timeout: 5000 });
    const ring = assertFocusRingInside(await measureFocusRing(search), "组合框下拉");
    await admin.shot("shell-combobox-focus-ring");
    await admin.page.keyboard.press("Escape");
    admin.assertNoNewErrors(from, "组合框下拉");
    return ring;
  });

  await test("shell.theme-toggle", "顶栏主题切换在浅色/深色/跟随系统间生效", async () => {
    await admin.ensureAuthed();
    await admin.visit("/", "全局概览");
    const html = admin.page.locator("html");
    const before = (await html.getAttribute("class")) ?? "";
    // 主题入口是顶栏下拉菜单（触发按钮 aria-label=切换主题，选项角色 menuitemradio）。
    const pickTheme = async (label) => {
      await admin.page.getByRole("button", { name: "切换主题" }).first().click();
      await admin.page.getByRole("menuitemradio", { name: label, exact: true }).first().click();
      await admin.page.waitForTimeout(300);
    };
    await pickTheme("深色");
    assert(((await html.getAttribute("class")) ?? "").includes("dark"), "切到深色后 <html> 没有 dark class");
    await pickTheme("浅色");
    assert(!((await html.getAttribute("class")) ?? "").includes("dark"), "切到浅色后 <html> 仍是 dark");
    await admin.shot("shell-theme-light");
    await pickTheme("深色");
    await admin.shot("shell-theme-dark");
    await pickTheme("跟随系统");
    const after = (await html.getAttribute("class")) ?? "";
    assert(before.includes("dark") === after.includes("dark"), "恢复跟随系统后主题与初始不一致");
    return "浅色/深色/跟随系统 均可切换";
  });

  await test("dashboard.kpis", "看板 KPI：数字口径、八卡图标语义与轻盈分类配色", async () => {
    await admin.ensureAuthed();
    const from = admin.consoleErrors.length;
    await admin.visit("/dashboard", "数据看板");
    await admin.page.locator("main").getByText("请求量", { exact: true }).first().waitFor({ state: "visible", timeout: 15000 });

    // 指标 → 期望图标（形状即语义）：缓存用 Database、平均输出速度用 Gauge、成本用
    // CircleDollarSign，费用 Receipt / 请求 Activity / 词元 Layers / RPM Timer / TPM Zap。
    const EXPECTED = [
      ["请求量", "activity"],
      ["词元", "layers"],
      ["缓存", "database"],
      ["费用", "receipt"],
      ["成本 · 毛利率", "circle-dollar-sign"],
      ["平均输出速度", "gauge"],
      ["RPM 请求/分", "timer"],
      ["TPM 词元/分", "zap"],
    ];
    const cards = await admin.page.evaluate((labels) => {
      const iconName = (svg) => {
        const classes = (svg.getAttribute("class") || "").split(/\s+/);
        const primary = classes.find((name) => name.startsWith("lucide-"));
        return primary ? primary.slice("lucide-".length) : "";
      };
      return labels.map((label) => {
        const leaves = Array.from(document.querySelectorAll("main *")).filter(
          (el) => el.children.length === 0 && (el.textContent || "").trim() === label,
        );
        const card = leaves[0]?.closest('[data-slot="card"]');
        if (!card) return { label, missing: true };
        const svg = card.querySelector("svg.lucide");
        const badge = svg?.closest("span");
        return {
          label,
          missing: false,
          icon: svg ? iconName(svg) : "",
          iconClass: (svg?.getAttribute("class") || "") + " " + (badge?.getAttribute("class") || ""),
          bg: badge ? getComputedStyle(badge).backgroundColor : "",
          value: (card.querySelector(".tnum")?.textContent || "").trim(),
        };
      });
    }, EXPECTED.map(([label]) => label));

    // ① 八卡都在，且每卡同时有图标形状 + 文字标签（双重编码，不只靠颜色区分）。
    for (const [label] of EXPECTED) {
      assert(cards.some((card) => card.label === label && !card.missing), "看板缺少 KPI 卡：" + label);
      assert(cards.find((card) => card.label === label).icon !== "", label + " 缺少图标形状");
    }

    // ② 图标语义：八卡八形，形状与指标一一对应。
    const iconNames = cards.map((card) => card.icon);
    assert(new Set(iconNames).size === 8, "八卡图标形状必须互不相同，实际：" + iconNames.join("、"));
    for (const [label, icon] of EXPECTED) {
      const card = cards.find((item) => item.label === label);
      assert(card.icon === icon, label + " 图标应为 " + icon + "，实际：" + card.icon);
    }

    // ③ 轻盈分类配色：至少 5 种可区分图标底色；缓存与输出速度不同色；最多一张卡用 primary。
    const backgrounds = cards.map((card) => card.bg);
    assert(new Set(backgrounds).size >= 5, "KPI 图标底色至少 5 种可区分色，实际 " + new Set(backgrounds).size + " 种");
    const cacheBg = cards.find((card) => card.label === "缓存").bg;
    const speedBg = cards.find((card) => card.label === "平均输出速度").bg;
    assert(cacheBg !== speedBg, "缓存与输出速度图标底色不能相同（不得再共用 info 灰）");
    const primaryCards = cards.filter((card) => /bg-primary\/15|text-primary\b/.test(card.iconClass));
    assert(primaryCards.length <= 1, "KPI 图标最多一张卡用 primary，不能再四张卡共用");
    for (const card of cards) assert(!/text-info\b/.test(card.iconClass), card.label + " 图标不得再用 info 灰");

    // ④ 数字口径（DESIGN.md 第 12 节）：计数/词元/TPM 看板指标卡 ≥1,000 进位
    // fmtCompactCount（K 起、2 位小数、千分位），千位以内整数；每档到「下一档 SI 值 ×10」
    // 才升级：K 档 1.00K 至 9,999.99K，M 及以上各档 10.00 至 9,999.99（10,000.00K 应是 10.00M）。
    const COUNT_RE =
      /^-?(?:(?:[1-9]\d{0,2}|[1-9],\d{3})\.\d{2}K|(?:[1-9]\d{1,2}|[1-9],\d{3})\.\d{2}[MBTPEZY]|\d{1,3})$/;
    const RPM_RE = /^\d{1,3}(?:,\d{3})*\.\d{2}$/;
    const MONEY_RE = /^-?[¥$€]?\d{1,3}(?:,\d{3})*\.\d{2}$/;
    const valueOf = (label) => cards.find((card) => card.label === label).value;
    for (const label of ["请求量", "词元", "TPM 词元/分"]) {
      assert(
        COUNT_RE.test(valueOf(label)),
        label + " 必须是 <1,000 整数或两位小数的紧凑进位（K/M/B/…），实际：" + valueOf(label),
      );
    }
    assert(RPM_RE.test(valueOf("RPM 请求/分")), "RPM 必须两位小数，实际：" + valueOf("RPM 请求/分"));
    for (const label of ["费用", "成本 · 毛利率"]) {
      assert(MONEY_RE.test(valueOf(label)), label + " 必须两位小数金额，实际：" + valueOf(label));
    }
    const cacheValue = valueOf("缓存");
    assert(
      cacheValue === "无缓存" || COUNT_RE.test(cacheValue),
      "缓存必须 <1,000 整数、两位小数紧凑进位或「无缓存」，实际：" + cacheValue,
    );
    const speed = valueOf("平均输出速度");
    assert(
      /^\d{1,3}(?:,\d{3})*(?:\.\d)? t\/s$/.test(speed) || speed === "-",
      "平均输出速度必须是 t/s 速率或占位，实际：" + speed,
    );

    await admin.shot("dashboard-kpis");
    admin.assertNoNewErrors(from, "看板 KPI");
    return "八卡数字口径 + 8 个图标形状 + " + new Set(backgrounds).size + " 种分类底色";
  });

  await test("dashboard.tabs", "看板三标签（柱形/面积/分流）与热力图 7D/30D/365D 可切换", async () => {
    await admin.ensureAuthed();
    const from = admin.consoleErrors.length;
    await admin.visit("/dashboard", "数据看板");
    const tablist = admin.page.getByRole("tablist", { name: "图表类型" });
    assert((await tablist.count()) > 0, "看板缺少图表类型 tablist");
    for (const label of ["柱形图", "面积图", "分流图"]) {
      await admin.page.getByRole("tab", { name: label }).first().click();
      await admin.page.waitForTimeout(900);
      await admin.assertSane("看板/" + label);
      await admin.shot("dashboard-" + label);
    }
    for (const label of ["7D", "30D", "365D"]) {
      await admin.page.getByText(label, { exact: true }).first().click();
      await admin.page.waitForTimeout(700);
      await admin.assertSane("看板/热力图 " + label);
    }
    await admin.shot("dashboard-heatmap-365d");
    admin.assertNoNewErrors(from, "看板切换");
    return "柱形图/面积图/分流图 + 7D/30D/365D 全部可切换";
  });

  await test("pricing.edit", "价目管理成本列可内联编辑并保存（验证后还原）", async () => {
    await admin.ensureAuthed();
    const from = admin.consoleErrors.length;
    await admin.visit("/models?tab=pricing", "价目");
    // 现行口径：价目是模型管理的页签（W10 票62 并页）；上游进价表行内编辑（aria-label=<模型> 入价成本单价），改值后点同行「保存」落盘。
    const inputs = admin.page.locator('input[aria-label$="入价成本单价"]');
    await inputs.first().waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
    assert((await inputs.count()) > 0, "价目表没有可编辑的成本单价输入框");
    const input = inputs.first();
    const original = await input.inputValue();
    assert(original !== "", "首个模型没有成本价，无法验证编辑保存");
    const bumped = (Number(original) + 1).toFixed(6);
    const rowSave = () => admin.page.locator("tbody tr").filter({ has: inputs.first() }).getByRole("button", { name: /保存/ }).first();
    await input.fill(bumped);
    await rowSave().waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
    await rowSave().click();
    await admin.page.getByText("价目已保存").first().waitFor({ state: "visible", timeout: 10000 });
    await admin.shot("pricing-edit-saved");
    await input.fill(original);
    await rowSave().click();
    await admin.page.waitForTimeout(1500);
    admin.assertNoNewErrors(from, "价目编辑");
    await admin.page.reload({ waitUntil: "domcontentloaded" });
    await admin.settle();
    const restored = await admin.page.locator('input[aria-label$="入价成本单价"]').first().inputValue();
    assert(Number(restored) === Number(original), "成本价未还原：" + restored + " != " + original);
    await admin.shot("pricing-edit-restored");
    return "成本单价可编辑保存并已还原为 " + original;
  });

  await test("admin.pages", "主导航每个页面可加载且 console 无 error", async () => {
    await admin.ensureAuthed();
    if (adminLinks.length === 0) adminLinks = await admin.navLinks();
    assert(adminLinks.length > 0, "导航尚未采集");
    const failures = [];
    for (const link of adminLinks) {
      const from = admin.consoleErrors.length;
      try {
        const response = await admin.page.goto(BASE_URL + link.href, { waitUntil: "domcontentloaded", timeout: 30000 });
        await admin.settle();
        assert(response && response.status() < 400, "HTTP " + (response ? response.status() : "?"));
        await admin.assertSane(link.label || link.href);
        admin.assertNoNewErrors(from, link.label || link.href);
        await admin.shot("admin-page-" + (link.label || link.href));
      } catch (error) {
        failures.push((link.label || link.href) + " " + link.href + "：" + String(error.message || error));
        await admin.shot("FAIL-admin-page-" + (link.label || link.href));
      }
    }
    assert(failures.length === 0, "页面失败 " + failures.length + " 个：" + failures.join("；"));
    return "巡检 " + adminLinks.length + " 个页面，全部通过";
  });

  await test("admin.governance", "策略/护栏页面可打开且有编辑入口；旧 MCP 页签/深链已退场", async () => {
    // W10 票62：治理表单页签并入网关策略；ticket 02 / ADR-107：旧 MCP 页签已退场。
    const expectations = [
      { path: "/gateway-policies?tab=policies", label: "策略", markers: ["编辑", "原始 JSON"], screenshot: "admin-policies" },
      { path: "/gateway-policies?tab=guardrails", label: "护栏", markers: ["添加护栏", "编辑", "正则"], screenshot: "admin-guardrails" },
    ];
    const missing = [];
    for (const item of expectations) {
      const visited = await admin.visit(item.path, item.label);
      if (!item.markers.some((marker) => visited.text.includes(marker))) {
        missing.push(item.label + "（找不到 " + item.markers.join(" / ") + "）");
      }
      await admin.shot(item.screenshot);
    }
    assert(missing.length === 0, "治理页面缺少可编辑入口：" + missing.join("；"));
    const legacy = await admin.visit("/gateway-policies?tab=mcp", "旧 MCP 深链");
    assert(legacy.text.includes("原始 JSON"), "旧 ?tab=mcp 应回落流量策略并显示其工具条");
    for (const forbidden of ["新增服务器", "整份 MCP 文档", "命令 cmd", "环境变量 env"]) {
      assert(!legacy.text.includes(forbidden), "旧 MCP 页签/编辑器不应再出现：" + forbidden);
    }
    await admin.shot("admin-mcp-retired");
    return "流量策略/护栏可打开且有编辑入口；旧 MCP 深链回落且无旧编辑器";
  });

  /** 上游列表数据：有的接口回裸数组，有的回 {items}。 */
  async function listUpstreams() {
    const upstreams = await admin.apiGet("/api/v1/upstreams");
    assert(upstreams.status === 200, "/api/v1/upstreams 返回 " + upstreams.status);
    const items = Array.isArray(upstreams.body) ? upstreams.body : (upstreams.body && upstreams.body.items) || [];
    assert(items.length > 0, "没有上游数据（先跑 seed_demo.py）");
    return items;
  }

  await test("upstream.detail-tabs", "上游详情四 Tab（连接与密钥/路由与模型/请求与响应/其他设置）可切换", async () => {
    const items = await listUpstreams();
    const upstream = items[0];
    const visited = await admin.visit("/upstreams/" + upstream.id, "上游详情");
    for (const label of ["连接与密钥", "路由与模型", "请求与响应", "其他设置"]) {
      assertIncludes(visited.text, label, "上游详情 Tab");
    }
    for (const label of ["路由与模型", "请求与响应", "其他设置", "连接与密钥"]) {
      const button = admin.page.getByRole("tab", { name: label, exact: true }).first();
      assert((await button.count()) > 0, "找不到 Tab 按钮：" + label);
      await button.click();
      await admin.page.waitForTimeout(300);
      await admin.assertSane("上游详情/" + label);
      await admin.shot("upstream-tab-" + label);
    }
    return "上游 " + (upstream.name || upstream.id) + " 四个 Tab 存在且可切换";
  });

  await test("upstream.test-jump", "列表「测试」只跳转详情「路由与模型」，不再发 test-connection、不再全局 pending", async () => {
    const items = await listUpstreams();
    const target = items.find((item) => (item.model_count ?? 0) > 0) || items[0];
    await admin.visit("/upstreams", "上游渠道");
    const testRequests = [];
    const onRequest = (request) => {
      if (request.url().includes("/test-connection")) testRequests.push(request.url());
    };
    admin.page.on("request", onRequest);
    try {
      const row = admin.page.locator("tbody tr", { hasText: target.name }).first();
      assert((await row.count()) > 0, "列表找不到上游行：" + target.name);
      const testButton = row.getByRole("button", { name: "测试", exact: true }).first();
      assert((await testButton.count()) > 0, "上游行内缺少「测试」按钮");
      await testButton.click();
      // 旧实现先发请求并禁灰所有行；新实现立即跳转并带 ?tab=routing。
      await admin.page.waitForURL(/\/upstreams\/[^/]+\?tab=routing/, { timeout: 10000 });
    } finally {
      admin.page.off("request", onRequest);
    }
    assert(testRequests.length === 0, "列表页「测试」仍在发 test-connection：" + testRequests.join("、"));
    await admin.settle();
    const activeTab = admin.page.locator('[role="tab"][aria-selected="true"]').first();
    const activeText = await activeTab.innerText();
    assert(activeText.includes("路由与模型"), "跳转后未定位到「路由与模型」Tab，当前：" + activeText);
    await admin.assertSane("上游详情/路由与模型（跳转）");
    await admin.shot("upstream-test-jump");
    return "行内测试跳转到 " + admin.page.url().replace(BASE_URL, "") + "，无 test-connection 请求";
  });

  await test("upstream.route-model-test", "路由与模型：单模型测试 + 本页测试跳过已关闭模型 + 可取消 + 失败行会话内展示", async () => {
    await admin.ensureAuthed();
    const items = await listUpstreams();
    // 优先本地假上游（seed 里 127.0.0.1:8000 会快速连接失败），失败行几秒内可见；
    // 否则退回任意有模型的上游（真实上游/假 key 也会很快 401）。
    const withModels = items.filter((item) => (item.model_count ?? 0) >= 3);
    assert(withModels.length > 0, "没有至少 3 个模型的上游（先跑 seed_demo.py）");
    const target = withModels.find((item) => String(item.base_url || "").includes("127.0.0.1")) || withModels[0];
    const listModels = async () => {
      const res = await admin.apiGet("/api/v1/upstream-models?page_size=200&upstream_id=" + encodeURIComponent(target.id));
      assert(res.status === 200, "/api/v1/upstream-models 返回 " + res.status);
      return Array.isArray(res.body) ? res.body : (res.body && res.body.items) || [];
    };
    const rawModels = await listModels();
    const isClosed = (model) => model.availability?.state === "closed" || model.enabled === false;
    const normalModel = rawModels.find((model) => !isClosed(model));
    const closedCandidate = rawModels.find((model) => model.id !== normalModel?.id && !isClosed(model));
    const coolingCandidate = rawModels.find(
      (model) => model.id !== normalModel?.id && model.id !== closedCandidate?.id && !isClosed(model),
    );
    assert(normalModel && closedCandidate && coolingCandidate, "目标上游需要至少 3 个启用中的模型（当前 " + rawModels.length + " 个）");
    const patchModel = async (id, data) => {
      const res = await admin.page.request.patch(admin.apiBase + "/api/v1/upstream-models/" + id, { data });
      assert(res.ok(), "设置上游模型状态失败 HTTP " + res.status() + "：" + (await res.text()).slice(0, 200));
    };
    const cleanup = async () => {
      try {
        await admin.page.request.patch(admin.apiBase + "/api/v1/upstream-models/" + closedCandidate.id, { data: { enabled: true } });
      } catch {
        // 清理失败不改变验收结论
      }
      try {
        await admin.page.request.patch(admin.apiBase + "/api/v1/upstream-models/" + coolingCandidate.id, { data: { cooldown_until_ms: 0 } });
      } catch {
        // 清理失败不改变验收结论
      }
    };
    try {
      // 票 205：一个已关闭（不参与探测、行内禁用并写明原因），一个冷却中（仍参与探测）。
      await patchModel(closedCandidate.id, { enabled: false });
      await patchModel(coolingCandidate.id, { cooldown_until_ms: Date.now() + 3_600_000 });
      const models = await listModels();
      const closedModel = models.find((model) => model.id === closedCandidate.id);
      const coolingModel = models.find((model) => model.id === coolingCandidate.id);
      const inlineModel = models.find((model) => model.id === normalModel.id);
      assert(closedModel && closedModel.availability?.state === "closed", "关闭后模型可用性状态应为 closed：" + JSON.stringify(closedModel));
      assert(coolingModel && coolingModel.availability?.state === "cooling", "设冷却后模型可用性状态应为 cooling：" + JSON.stringify(coolingModel));
      const expectedOpenIds = models.filter((model) => !isClosed(model)).map((model) => model.id);
      assert(expectedOpenIds.includes(coolingModel.id), "冷却中的模型必须仍在启用探测集合里");

      await admin.visit("/upstreams/" + target.id + "?tab=routing", "上游详情/路由与模型");
      const activeText = await admin.page.locator('[role="tab"][aria-selected="true"]').first().innerText();
      assert(activeText.includes("路由与模型"), "?tab=routing 未定位到「路由与模型」Tab");

      const rowByName = (name) =>
        admin.page.locator("tbody tr").filter({ has: admin.page.getByText(name, { exact: true }) }).first();
      const probeColumnIndex = await admin.page.evaluate(() => {
        const headers = [...document.querySelectorAll("thead th")];
        return headers.findIndex((th) => (th.textContent || "").trim().includes("测试结果"));
      });
      assert(probeColumnIndex >= 0, "路由与模型表缺少「测试结果」列");

      // 已关闭行：行内「测试」禁用，原因用可见文字写明并通过 aria-describedby 关联。
      const closedRow = rowByName(closedModel.name);
      await closedRow.waitFor({ state: "visible", timeout: 10000 });
      const closedTestButton = closedRow.getByRole("button", { name: "测试", exact: true }).first();
      assert(await closedTestButton.isDisabled(), "已关闭模型行内「测试」必须禁用");
      const closedReason = closedRow.getByText("已关闭，不测试", { exact: true }).first();
      assert(await closedReason.isVisible(), "已关闭模型行内「测试」缺少可见禁用原因文字（不能只靠悬停提示）");
      const describedBy = await closedTestButton.getAttribute("aria-describedby");
      assert(describedBy !== null && describedBy !== "", "已关闭模型行内「测试」缺少 aria-describedby 关联原因");
      assert((await admin.page.locator("#" + describedBy).first().innerText()).includes("已关闭"), "禁用原因关联文字不含「已关闭」");
      await admin.assertSane("上游详情/路由与模型（已关闭行）");

      // 冷却中的模型仍可测试（关闭只指状态 closed）。
      const coolingRow = rowByName(coolingModel.name);
      await coolingRow.waitFor({ state: "visible", timeout: 10000 });
      const coolingTestButton = coolingRow.getByRole("button", { name: "测试", exact: true }).first();
      assert(!(await coolingTestButton.isDisabled()), "冷却中的模型行内「测试」不应禁用");

      // 单模型测试：挑启用中的行（不取表格第一行），测试结果列出现 连通/失败/超时/连接失败。
      const inlineRow = rowByName(inlineModel.name);
      const rowTestButton = inlineRow.getByRole("button", { name: "测试", exact: true }).first();
      // 行操作按钮按写权限渲染（auth/me 返回后才出现），先等按钮可见再断言。
      await rowTestButton.waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
      assert((await rowTestButton.count()) > 0, "启用模型行内缺少「测试」按钮");
      const probeCell = inlineRow.locator("td").nth(probeColumnIndex);
      await rowTestButton.click();
      const deadline = Date.now() + 30000;
      let probeText = "";
      while (Date.now() < deadline) {
        probeText = await probeCell.innerText().catch(() => "");
        if (/连通|失败|超时|连接失败/.test(probeText)) break;
        await admin.page.waitForTimeout(300);
      }
      assert(/连通|失败|超时|连接失败/.test(probeText), "单模型测试未出现会话内结果徽章，当前：" + probeText);
      await admin.shot("upstream-model-probe-single");

      // 本页测试（票 133：服务端分页后只作用于当前页；票 205：只测启用中的模型并写明跳过）。
      const allButton = admin.page.getByRole("button", { name: "测试本页", exact: true }).first();
      await allButton.waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
      assert((await allButton.count()) > 0, "缺少「测试本页」按钮");
      const probeBodies = [];
      const onProbeRequest = (request) => {
        if (request.method() !== "POST" || !request.url().includes("/api/v1/upstreams/" + target.id + "/models/probe")) return;
        try {
          probeBodies.push(request.postDataJSON());
        } catch {
          // 非 JSON 请求体不计入
        }
      };
      admin.page.on("request", onProbeRequest);
      try {
        await allButton.click();
        const bodyDeadline = Date.now() + 30000;
        while (Date.now() < bodyDeadline && probeBodies.length < expectedOpenIds.length) {
          await admin.page.waitForTimeout(150);
        }
        await admin.page.waitForFunction(
          (expected) => {
            const text = document.querySelector("main")?.innerText || "";
            return (
              new RegExp("本次会话：[\\s\\S]*共\\s*" + expected + "(?!\\d)").test(text) &&
              document.querySelector('[role="progressbar"]') === null
            );
          },
          expectedOpenIds.length,
          { timeout: 30000 },
        );
      } finally {
        admin.page.off("request", onProbeRequest);
      }
      const requestedIds = probeBodies.flatMap((body) => [
        ...((body && Array.isArray(body.model_ids) ? body.model_ids : [])),
        ...(body && body.model_id ? [body.model_id] : []),
      ]);
      assert(probeBodies.length > 0, "测试本页未发出任何探测请求");
      assert(!requestedIds.includes(closedModel.id), "测试本页仍对已关闭模型发探测请求：" + closedModel.name);
      assert(requestedIds.includes(coolingModel.id), "冷却中的模型应参与探测，实际请求：" + JSON.stringify(requestedIds));
      for (const id of expectedOpenIds) {
        assert(requestedIds.includes(id), "启用中的模型未被测试：" + id);
      }
      const skipText = await admin.page.getByText(/已跳过\s*1\s*个已关闭模型/).first().innerText().catch(() => "");
      assert(/已跳过\s*1\s*个已关闭模型/.test(skipText), "结果区缺少「已跳过 1 个已关闭模型」：" + skipText);
      assert(skipText.includes(closedModel.name), "结果区跳过清单未列出已关闭模型名：" + skipText);
      await admin.assertSane("上游详情/路由与模型（跳过已关闭）");
      await admin.shot("upstream-model-probe-skipped");

      // 清空结果：会话内结果可清空，跳过清单随会话清空。
      const clearButton = admin.page.getByRole("button", { name: "清空结果", exact: true }).first();
      assert((await clearButton.count()) > 0, "缺少「清空结果」按钮");
      await clearButton.click();
      await admin.page.waitForTimeout(300);
      const clearedText = await probeCell.innerText().catch(() => "");
      assert(!/连通|失败|超时|连接失败/.test(clearedText), "清空结果后仍残留探测徽章：" + clearedText);
      assert(!/已跳过\s*1\s*个已关闭模型/.test(await admin.mainText()), "清空结果后仍残留跳过清单");

      // 可取消：把探测响应压住一会儿，运行中进度与取消入口才稳定可见。
      const probeRoute = "**/api/v1/upstreams/" + target.id + "/models/probe";
      await admin.page.route(probeRoute, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 800));
        try {
          await route.continue();
        } catch {
          // 前端已中止时请求可能已取消
        }
      });
      try {
        await allButton.click();
        const cancelButton = admin.page.getByRole("button", { name: /取消测试/ }).first();
        await cancelButton.waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
        assert((await cancelButton.count()) > 0, "本页测试没有运行中进度/取消入口");
        await cancelButton.click();
        const cancelled = admin.page.getByText(/已取消/).first();
        await cancelled.waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
        assert((await cancelled.count()) > 0, "取消后没有「已取消」标记");
      } finally {
        await admin.page.unroute(probeRoute);
      }
      await admin.assertSane("上游详情/路由与模型（已取消）");
      await admin.shot("upstream-model-probe-cancelled");
      return (
        "单模型结果=" +
        probeText.replace(/\s+/g, " ").trim() +
        "；本页测试请求 " +
        requestedIds.length +
        " 个启用模型、跳过 " +
        closedModel.name +
        "（冷却中仍参与）；可取消、结果可清空"
      );
    } finally {
      await cleanup();
    }
  });

  await test("models.two-tabs", "模型管理用「上游模型/公开模型」两个 Tab 承载", async () => {
    const visited = await admin.visit("/models", "模型管理");
    const tabs = await admin.page.getByRole("tab").evaluateAll((els) => els.map((el) => (el.textContent || "").trim()));
    assert(tabs.includes("上游模型") && tabs.includes("公开模型"), "模型管理页没有两个 Tab；当前按钮文案：" + tabs.slice(0, 30).join("/"));
    assertIncludes(visited.text, "上游模型", "模型管理页");
    await admin.page.getByRole("tab", { name: "公开模型", exact: true }).first().click();
    await admin.page.waitForTimeout(400);
    await admin.assertSane("模型管理/公开模型");
    await admin.shot("admin-model-management-tabs");
    return "上游模型 / 公开模型 双 Tab 存在且可切换";
  });

  await test("models.upstreamDrawer", "上游模型编辑：100vh 抽屉、固定底栏、滚动、冷却互斥与小屏全宽", async () => {
    await admin.ensureAuthed();
    const from = admin.consoleErrors.length;
    const modelsRes = await admin.apiGet("/api/v1/upstream-models?page_size=200");
    assert(modelsRes.status === 200, "/api/v1/upstream-models 返回 " + modelsRes.status);
    const models = Array.isArray(modelsRes.body) ? modelsRes.body : (modelsRes.body && modelsRes.body.items) || [];
    assert(models.length > 0, "没有上游模型数据（先跑 seed_demo.py）");
    const model = models[0];
    const MARK = "ticket11-acceptance-" + Date.now();
    const cleanup = async () => {
      // 释放行冷却 + 删除本用例创建的周期规则（备注带 MARK），保证验收幂等。
      try {
        await admin.page.request.patch(admin.apiBase + "/api/v1/upstream-models/" + model.id, { data: { cooldown_until_ms: 0 } });
        const rulesRes = await admin.apiGet("/api/v1/availability-rules?page_size=200");
        const rules = Array.isArray(rulesRes.body) ? rulesRes.body : (rulesRes.body && rulesRes.body.items) || [];
        for (const rule of rules) {
          // 前缀而不是本轮的 MARK：失败的上一轮留下的规则也要清掉，否则「删除规则」会有多个入口。
          if (rule.scope === "upstream_model" && rule.scope_id === model.id && String(rule.note || "").startsWith("ticket11-acceptance-")) {
            await admin.page.request.delete(admin.apiBase + "/api/v1/availability-rules/" + rule.id);
          }
        }
      } catch {
        // 清理失败不改变验收结论
      }
      await admin.page.setViewportSize({ width: 1440, height: 900 });
    };
    try {
      // 直接深链到上游模型页签：只跑本用例（--only）时默认页签是「公开模型」。
      await admin.visit("/models?tab=upstream", "模型管理/上游模型");
      const row = admin.page.locator("tr", { hasText: model.name }).first();
      await row.waitFor({ state: "visible", timeout: 15000 });
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      const drawer = admin.page.locator('[data-slot="upstream-model-drawer"]');
      await drawer.waitFor({ state: "visible", timeout: 8000 });
      // Sheet 有 slide-in 动画（500ms）：等几何稳定后再量 100vh / 宽度 / 贴边。
      await admin.page.waitForTimeout(800);
      const viewport = admin.page.viewportSize();

      // ① 大屏：右侧满高 100vh、宽 760–860px、贴右边缘；四个分组齐全。
      const box = await drawer.boundingBox();
      assert(box, "抽屉没有可见区域");
      assert(Math.abs(box.height - viewport.height) <= 2, "抽屉必须满高（100vh），实际 " + JSON.stringify(box));
      assert(box.width >= 760 && box.width <= 861, "大屏抽屉宽应在 760–860px，实际 " + box.width);
      assert(Math.abs(box.x + box.width - viewport.width) <= 1, "抽屉必须贴右边缘，实际 x=" + box.x);
      const drawerText = await drawer.innerText();
      for (const label of ["基本信息", "能力与参数", "价格", "状态与冷却"]) assertIncludes(drawerText, label, "抽屉分组");
      await admin.shot("models-upstream-drawer-large");

      // ② 内容区滚动、底部「取消 / 保存」固定：滚动前后保存按钮视口位置不变。
      const save = drawer.getByRole("button", { name: "保存", exact: true });
      assert((await save.count()) === 1, "抽屉必须有唯一「保存」主按钮");
      const before = await save.boundingBox();
      const scroller = drawer.locator(".overflow-y-auto").first();
      const metrics = await scroller.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
      assert(metrics.scrollHeight > metrics.clientHeight, "抽屉内容必须可滚动（不了一屏时不该挤扁底栏），实际 " + JSON.stringify(metrics));
      await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await admin.page.waitForTimeout(250);
      const after = await save.boundingBox();
      assert(before && after && Math.abs(before.y - after.y) <= 1, "滚动后底部按钮必须固定，before=" + JSON.stringify(before) + " after=" + JSON.stringify(after));
      assert(after.y + after.height >= viewport.height - 80 && after.y + after.height <= viewport.height - 2, "底部按钮必须贴着视口底部，实际 " + JSON.stringify(after));
      await admin.shot("models-upstream-drawer-scrolled");

      // ③ 09 脏标记：字段改动 → 已修改点 + 未保存摘要 + 保存变主按钮；撤销全部后清零并中性禁用。
      await scroller.evaluate((el) => { el.scrollTop = 0; });
      const nameInput = drawer.locator("input.font-mono").first();
      const originalName = await nameInput.inputValue();
      await nameInput.fill(originalName + "-dirty");
      await drawer.getByText("已修改", { exact: true }).first().waitFor({ state: "visible", timeout: 5000 });
      assertIncludes(await drawer.innerText(), "未保存 1 项", "未保存摘要");
      assert(!(await save.isDisabled()), "有未保存修改时保存按钮必须可用（主按钮）");
      await drawer.getByRole("button", { name: "撤销全部", exact: true }).click();
      await admin.page.waitForTimeout(200);
      assert((await nameInput.inputValue()) === originalName, "撤销全部必须回填基线值");
      assert(await save.isDisabled(), "干净状态下保存按钮必须中性禁用");

      // ④ 冷却互斥：设单次冷却 → 周期模式禁用 + 互斥说明（含截止）→ 唯一解除。
      await drawer.locator('[data-mode="single"]').click();
      await drawer.getByRole("button", { name: "1 小时", exact: true }).click();
      await drawer.getByRole("button", { name: "设置冷却", exact: true }).click();
      await drawer.getByText("冷却中", { exact: true }).waitFor({ state: "visible", timeout: 10000 });
      assert(await drawer.locator('[data-mode="periodic"]').isDisabled(), "单次冷却生效时周期模式必须禁用");
      const coolingText = await drawer.innerText();
      assertIncludes(coolingText, "单次冷却生效期间不能创建或改期周期冷却", "互斥说明");
      assertIncludes(coolingText, "当前单次冷却至", "互斥说明含截止时间");
      const release = drawer.locator('[data-slot="cooldown-release"]');
      assert((await release.count()) === 1, "冷却中必须恰好一个「解除」入口");
      await release.click();
      await drawer.getByText("无冷却", { exact: true }).waitFor({ state: "visible", timeout: 10000 });

      // ⑤ 周期窗口（UI 建 00:00–00:00 全天窗口）→ 单次模式禁用 + 阻塞规则与窗口结束时间；解除只跳过当前窗口。
      await drawer.locator('[data-mode="periodic"]').click();
      await drawer.locator('input[type="time"]').nth(0).fill("00:00");
      await drawer.locator('input[type="time"]').nth(1).fill("00:00");
      await drawer.getByPlaceholder("如：每日凌晨例行维护").fill(MARK);
      await drawer.getByRole("button", { name: "设置周期冷却", exact: true }).click();
      await drawer.getByText("已有周期冷却", { exact: true }).waitFor({ state: "visible", timeout: 10000 });
      await drawer.getByText("冷却中", { exact: true }).waitFor({ state: "visible", timeout: 10000 });
      assert(await drawer.locator('[data-mode="single"]').isDisabled(), "周期窗口生效时单次模式必须禁用");
      const windowText = await drawer.innerText();
      assertIncludes(windowText, "周期冷却窗口生效期间不能设置单次冷却", "互斥说明");
      assertIncludes(windowText, "窗口至", "互斥说明含窗口结束时间");
      // 摘要走 ruleSummary 的「每天 00:00 至 00:00」口径（旧断言写的是「00:00–00:00」）。
      assertIncludes(windowText, "每天 00:00 至 00:00", "互斥说明含阻塞规则摘要");
      await admin.shot("models-upstream-drawer-cooldown-conflict");
      await drawer.locator('[data-slot="cooldown-release"]').click();
      await drawer.getByText("无冷却", { exact: true }).waitFor({ state: "visible", timeout: 10000 });
      // 删除周期规则（需要显式确认），删除后单次模式恢复可用。
      await drawer.getByRole("button", { name: "删除规则", exact: true }).click();
      const confirm = admin.page.getByRole("alertdialog");
      await confirm.waitFor({ state: "visible", timeout: 5000 });
      await confirm.getByRole("button", { name: "删除规则", exact: true }).click();
      await admin.page.waitForTimeout(600);
      assert(!(await drawer.locator('[data-mode="single"]').isDisabled()), "删除周期规则后单次模式应恢复可用");

      // ⑥ 小屏（390×844）：窄屏全屏（宽=视口宽、高=100vh）。
      await admin.page.setViewportSize({ width: 390, height: 844 });
      await admin.page.waitForTimeout(400);
      const small = await drawer.boundingBox();
      assert(small && Math.abs(small.width - 390) <= 2, "窄屏抽屉必须全宽，实际 " + JSON.stringify(small));
      assert(Math.abs(small.height - 844) <= 2, "窄屏抽屉必须满高，实际 " + JSON.stringify(small));
      await admin.shot("models-upstream-drawer-small");

      // ⑦ 未保存离开提示：先造一个未提交的周期草稿（改窗口时间），再点「取消」应弹确认。
      await drawer.locator('[data-mode="periodic"]').click();
      await drawer.locator('input[type="time"]').nth(0).fill("01:00");
      await admin.page.waitForTimeout(200);
      await drawer.getByRole("button", { name: "取消", exact: true }).click();
      const discard = admin.page.getByRole("alertdialog");
      await discard.waitFor({ state: "visible", timeout: 5000 });
      await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
      await drawer.waitFor({ state: "hidden", timeout: 5000 });
      admin.assertNoNewErrors(from, "上游模型抽屉");
      return "大屏 820×900 满高贴右、内容滚动底栏固定、脏标记/撤销、单次与周期互斥+唯一解除、小屏 390 全宽、未保存离开确认";
    } finally {
      await cleanup();
    }
  });

  await test("models.modelsdevAutoDraft", "models.dev 自动命中：兑入只补本地草稿、关闭提醒且放弃不改服务端、保存才写价格与参数", async () => {
    await admin.ensureAuthed();
    const from = admin.consoleErrors.length;
    const status = await admin.apiGet("/api/v1/upstream-models/modelsdev-status");
    assert(status.status === 200, "/api/v1/upstream-models/modelsdev-status 返回 " + status.status);
    if (!((status.body && status.body.models) > 0)) {
      throw new SkipError("本地没有 models.dev 快照：先在模型页工具条点「同步 models.dev」");
    }
    const upstreamsRes = await admin.apiGet("/api/v1/upstreams?page_size=200");
    assert(upstreamsRes.status === 200, "/api/v1/upstreams 返回 " + upstreamsRes.status);
    const upstreams = Array.isArray(upstreamsRes.body) ? upstreamsRes.body : (upstreamsRes.body && upstreamsRes.body.items) || [];
    if (upstreams.length === 0) throw new SkipError("没有上游（先跑 seed_demo.py）");
    const name = "claude-haiku-4-5";
    const createdRes = await admin.page.request.post(admin.apiBase + "/api/v1/upstream-models", {
      data: { upstream_id: upstreams[0].id, name, model_type: "chat" },
    });
    assert(createdRes.status() === 201, "创建自动匹配临时上游模型返回 " + createdRes.status());
    const created = await createdRes.json();
    const modelId = created.id;
    const cleanup = async () => {
      try {
        await admin.page.keyboard.press("Escape");
        await admin.page.waitForTimeout(200);
        const discard = admin.page.getByRole("alertdialog");
        if (await discard.count()) {
          const giveUp = discard.getByRole("button", { name: "放弃修改", exact: true });
          if (await giveUp.count()) await giveUp.click();
          await admin.page.waitForTimeout(200);
        }
      } catch {
        // 清理失败不改变验收结论
      }
      try {
        await admin.page.request.delete(admin.apiBase + "/api/v1/upstream-models/" + modelId);
      } catch {
        // 清理失败不改变验收结论
      }
    };
    try {
      // 创建时保存已自动填过；仅清理“上下文上限 + 缓存读价”两格，构造合法基线（非手填零、非空价格）。
      const resetRes = await admin.page.request.patch(admin.apiBase + "/api/v1/upstream-models/" + modelId, {
        data: {
          version: created.version,
          parameters: { ...(created.parameters || {}), max_input_tokens: 0 },
          params_source: "models.dev",
          cache_read_per_1m: null,
        },
      });
      assert(resetRes.status() === 200, "准备浏览器草稿基线返回 " + resetRes.status());
      const baselineRes = await admin.apiGet("/api/v1/upstream-models/" + modelId);
      const baseline = baselineRes.body;
      assert(baseline.parameters.max_input_tokens === 0 && baseline.cache_read_per_1m == null, "基线应保留待补的上限与缓存读价空桶");

      await admin.visit("/models?tab=upstream", "模型管理/上游模型");
      await admin.page.getByRole("textbox", { name: "搜索" }).first().fill(name);
      const row = admin.page.locator("tr", { hasText: name }).first();
      await row.waitFor({ state: "visible", timeout: 15000 });
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      const drawer = admin.page.locator('[data-slot="upstream-model-drawer"]');
      await drawer.waitFor({ state: "visible", timeout: 8000 });
      const save = drawer.getByRole("button", { name: "保存", exact: true });
      const waitDirty = async () => {
        for (let i = 0; i < 100; i += 1) {
          if (!(await save.isDisabled())) return;
          await admin.page.waitForTimeout(100);
        }
        throw new CheckError("点击从 models.dev 兑入后保存按钮一直禁用（预览未合入草稿）");
      };
      assert(await save.isDisabled(), "自动预览前干净基线保存必须禁用");

      await drawer.getByRole("button", { name: "从 models.dev 兑入", exact: true }).click();
      await waitDirty();
      const draftText = await drawer.innerText();
      assertIncludes(draftText, "未保存", "兑入草稿摘要");
      assertIncludes(draftText, "来源 models.dev", "参数来源徽章");
      assert(!draftText.includes("已兑入并保存"), "兑入反馈不得声称已保存");
      const previewed = await admin.apiGet("/api/v1/upstream-models/" + modelId);
      assert(JSON.stringify(previewed.body) === JSON.stringify(baseline), "自动兑入预览后服务端行必须逐字段完全不变");
      await admin.shot("models-modelsdev-auto-draft");

      // 想退出：必须先提醒并确认；放弃后重新打开为原干净基线。
      await admin.page.keyboard.press("Escape");
      const discardDraft = admin.page.getByRole("alertdialog");
      await discardDraft.waitFor({ state: "visible", timeout: 5000 });
      await discardDraft.getByRole("button", { name: "放弃修改", exact: true }).click();
      await drawer.waitFor({ state: "hidden", timeout: 8000 });
      const afterDiscard = await admin.apiGet("/api/v1/upstream-models/" + modelId);
      assert(JSON.stringify(afterDiscard.body) === JSON.stringify(baseline), "放弃自动兑入草稿后服务端行必须逐字段完全不变");

      // 再兑入后明确点保存：只在这里 PATCH，参数与价格才落库。
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      await drawer.waitFor({ state: "visible", timeout: 8000 });
      await admin.page.waitForTimeout(300);
      assert(await save.isDisabled(), "放弃后重新打开保存必须禁用");
      await drawer.getByRole("button", { name: "从 models.dev 兑入", exact: true }).click();
      await waitDirty();
      await save.click();
      await drawer.waitFor({ state: "hidden", timeout: 15000 });
      const saved = (await admin.apiGet("/api/v1/upstream-models/" + modelId)).body;
      assert(saved.version > baseline.version, "保存草稿后版本必须递增");
      assert(saved.parameters.max_input_tokens === 200000, "保存后应写回快照上下文上限，实际 " + saved.parameters.max_input_tokens);
      assert(typeof saved.cache_read_per_1m === "string" && Number(saved.cache_read_per_1m) > 0, "保存后缓存读价应为正数，实际 " + saved.cache_read_per_1m);
      assert(saved.params_source === "models.dev", "保存预览参数后来源应为 models.dev，实际 " + saved.params_source);
      assert(saved.modelsdev_provider === baseline.modelsdev_provider && saved.modelsdev_model === baseline.modelsdev_model, "自动预览未改绑定，保存不应意外写入绑定");
      await admin.shot("models-modelsdev-auto-saved");
      admin.assertNoNewErrors(from, "models.dev 自动兑入草稿");
      return "自动命中只改本地草稿、保存按钮可点、关闭提醒、放弃服务端逐字段不变、仅点保存后价格与参数落库且来源 models.dev";
    } finally {
      await cleanup();
    }
  });

  await test("models.modelsdevBind", "models.dev 未命中：手动预览只改草稿、放弃不改服务端、保存才绑定与解除", async () => {
    await admin.ensureAuthed();
    const from = admin.consoleErrors.length;
    const status = await admin.apiGet("/api/v1/upstream-models/modelsdev-status");
    assert(status.status === 200, "/api/v1/upstream-models/modelsdev-status 返回 " + status.status);
    if (!((status.body && status.body.models) > 0)) {
      throw new SkipError("本地没有 models.dev 快照：先在模型页工具条点「同步 models.dev」");
    }
    // 绑定目标：快照里带上下文长度的真实条目（兑入会把它回填到表单）。
    let candidate = null;
    for (const query of ["gpt", "claude", "glm", "llama"]) {
      const res = await admin.apiGet("/api/v1/upstream-models/modelsdev-candidates?q=" + encodeURIComponent(query) + "&limit=20");
      assert(res.status === 200, "modelsdev-candidates 返回 " + res.status);
      const items = (res.body && res.body.items) || [];
      candidate = items.find((item) => item.provider && item.model && item.max_input_tokens > 0) || candidate;
      if (candidate) break;
    }
    if (candidate === null) throw new SkipError("快照里没有带上下文长度的候选条目");
    // 候选必须能被自己的关键词搜到（搜索框按子串匹配），否则换不到稳定选择器。
    const selfRes = await admin.apiGet("/api/v1/upstream-models/modelsdev-candidates?q=" + encodeURIComponent(candidate.model) + "&limit=20");
    assert(selfRes.status === 200, "候选自查返回 " + selfRes.status);
    const selfItems = (selfRes.body && selfRes.body.items) || [];
    if (!selfItems.some((item) => item.provider === candidate.provider && item.model === candidate.model)) {
      throw new SkipError("候选 " + candidate.model + " 在自己的关键词下搜不到");
    }

    const upstreamsRes = await admin.apiGet("/api/v1/upstreams?page_size=200");
    assert(upstreamsRes.status === 200, "/api/v1/upstreams 返回 " + upstreamsRes.status);
    const upstreams = Array.isArray(upstreamsRes.body) ? upstreamsRes.body : (upstreamsRes.body && upstreamsRes.body.items) || [];
    if (upstreams.length === 0) throw new SkipError("没有上游（先跑 seed_demo.py）");
    const MARK = "modelsdev-bind-" + Date.now();
    const name = "acceptance/" + MARK;
    const createdRes = await admin.page.request.post(admin.apiBase + "/api/v1/upstream-models", {
      data: { upstream_id: upstreams[0].id, name, model_type: "chat" },
    });
    assert(createdRes.status() === 201, "创建临时上游模型返回 " + createdRes.status());
    const modelId = (await createdRes.json()).id;
    const cleanup = async () => {
      // 关抽屉：草稿被兑入改过时先确认放弃，再删临时模型，保证验收幂等。
      try {
        await admin.page.keyboard.press("Escape");
        await admin.page.waitForTimeout(200);
        const discard = admin.page.getByRole("alertdialog");
        if (await discard.count()) {
          const giveUp = discard.getByRole("button", { name: "放弃修改", exact: true });
          if (await giveUp.count()) await giveUp.click();
          await admin.page.waitForTimeout(200);
        }
      } catch {
        // 关闭失败不改变验收结论
      }
      try {
        await admin.page.request.delete(admin.apiBase + "/api/v1/upstream-models/" + modelId);
      } catch {
        // 清理失败不改变验收结论
      }
    };
    try {
      // 页签默认是「公开模型」；上游模型列表必须带 ?tab=upstream 才可直接深链。
      await admin.visit("/models?tab=upstream", "模型管理/上游模型");
      await admin.page.getByRole("textbox", { name: "搜索" }).first().fill(MARK);
      const row = admin.page.locator("tr", { hasText: name }).first();
      await row.waitFor({ state: "visible", timeout: 15000 });
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      const drawer = admin.page.locator('[data-slot="upstream-model-drawer"]');
      await drawer.waitFor({ state: "visible", timeout: 8000 });
      await admin.page.waitForTimeout(400);
      const initialRes = await admin.apiGet("/api/v1/upstream-models/" + modelId);
      assert(initialRes.status === 200, "初始取回上游模型返回 " + initialRes.status);
      const before = initialRes.body;
      assert(before.modelsdev_provider === "" && before.modelsdev_model === "", "新临时模型初始应为未绑定");

      // 随机名按名称兑入必然未命中：自动打开「手动指定条目」弹窗并预填短名。
      await drawer.getByRole("button", { name: "从 models.dev 兑入", exact: true }).click();
      const dialog = admin.page.getByRole("dialog", { name: "手动指定 models.dev 条目" });
      await dialog.waitFor({ state: "visible", timeout: 10000 });
      const queryInput = dialog.getByLabel("搜索 models.dev 条目");
      await queryInput.waitFor({ state: "visible", timeout: 5000 });
      const prefill = await queryInput.inputValue();
      assert(prefill === MARK, "弹窗应预填模型短名，实际「" + prefill + "」");

      // 搜索真实条目 → 选中 → 只读预览入草稿（绝不直接写绑定或回填服务端）。
      await queryInput.fill(candidate.model);
      const option = dialog.locator("button[aria-pressed]").filter({ hasText: candidate.model }).first();
      await option.waitFor({ state: "visible", timeout: 10000 });
      await option.click();
      assert((await option.getAttribute("aria-pressed")) === "true", "选中候选行必须高亮 aria-pressed");
      await admin.shot("models-modelsdev-bind-selected");
      await dialog.getByRole("button", { name: "填入草稿", exact: true }).click();
      await dialog.waitFor({ state: "hidden", timeout: 15000 });

      // 第一次预览：抽屉显示草稿绑定、来源徽章、未保存提示与可点的保存主按钮。
      const save = drawer.getByRole("button", { name: "保存", exact: true });
      await drawer.getByText(/草稿绑定 models\.dev：/).waitFor({ state: "visible", timeout: 10000 });
      let draftText = await drawer.innerText();
      assertIncludes(draftText, candidate.provider + " / " + candidate.model, "草稿绑定行");
      assertIncludes(draftText, "尚未保存", "草稿绑定标记");
      assertIncludes(draftText, "来源 models.dev", "参数来源徽章");
      assertIncludes(draftText, "解除绑定", "草稿绑定行");
      assert(!(await save.isDisabled()), "预览填入草稿后保存按钮必须可用");
      const beforeSave = await admin.apiGet("/api/v1/upstream-models/" + modelId);
      assert(beforeSave.status === 200, "预览后取回上游模型返回 " + beforeSave.status);
      assert(beforeSave.body.version === before.version, "只读预览不得递增版本");
      assert(beforeSave.body.modelsdev_provider === "" && beforeSave.body.modelsdev_model === "", "只读预览不得写绑定");
      assert((beforeSave.body.parameters || {}).max_input_tokens !== candidate.max_input_tokens, "只读预览不得写参数");
      assert(beforeSave.body.cache_read_per_1m == null, "只读预览不得写缓存价");
      await admin.shot("models-modelsdev-draft-unsaved");

      // 关闭 → 必须提醒未保存；确认放弃后服务端仍与预览前逐字段相同。
      await admin.page.keyboard.press("Escape");
      const discardDraft = admin.page.getByRole("alertdialog");
      await discardDraft.waitFor({ state: "visible", timeout: 5000 });
      assertIncludes(await discardDraft.innerText(), "放弃修改", "关闭草稿提醒");
      await discardDraft.getByRole("button", { name: "放弃修改", exact: true }).click();
      await drawer.waitFor({ state: "hidden", timeout: 8000 });
      const afterDiscard = await admin.apiGet("/api/v1/upstream-models/" + modelId);
      assert(afterDiscard.status === 200, "放弃后取回上游模型返回 " + afterDiscard.status);
      assert(JSON.stringify(afterDiscard.body) === JSON.stringify(beforeSave.body), "放弃草稿后服务端行必须完全不变");

      // 重新打开：没有残留假保存状态。再次选择同一候选，点保存才提交一次完整 PATCH。
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      await drawer.waitFor({ state: "visible", timeout: 8000 });
      await admin.page.waitForTimeout(300);
      assert(await save.isDisabled(), "重新打开后干净表单保存必须禁用");
      assert(!(await drawer.innerText()).includes("来源 models.dev"), "放弃的预览不得污染重新打开的基线");
      await drawer.getByRole("button", { name: "从 models.dev 兑入", exact: true }).click();
      await dialog.waitFor({ state: "visible", timeout: 10000 });
      await queryInput.fill(candidate.model);
      await option.waitFor({ state: "visible", timeout: 10000 });
      await option.click();
      await dialog.getByRole("button", { name: "填入草稿", exact: true }).click();
      await dialog.waitFor({ state: "hidden", timeout: 15000 });
      await drawer.getByText(/草稿绑定 models\.dev：/).waitFor({ state: "visible", timeout: 10000 });
      await save.click();
      await drawer.waitFor({ state: "hidden", timeout: 15000 });
      const saved = await admin.apiGet("/api/v1/upstream-models/" + modelId);
      assert(saved.status === 200, "保存后取回上游模型返回 " + saved.status);
      assert(saved.body.modelsdev_provider === candidate.provider, "保存后 provider 未落库");
      assert(saved.body.modelsdev_model === candidate.model, "保存后 model 未落库");
      assert(saved.body.version > before.version, "保存后版本必须递增");
      const params = saved.body.parameters || {};
      assert(
        params.max_input_tokens === candidate.max_input_tokens,
        "保存后上下文长度未落库，实际 " + params.max_input_tokens + " / 期望 " + candidate.max_input_tokens,
      );
      assert(saved.body.params_source === "models.dev", "随参数保存的来源应为 models.dev，实际 " + saved.body.params_source);
      await admin.shot("models-modelsdev-saved");

      // 解除绑定也只改草稿：界面立即消失但服务端仍有绑定，放弃后绑定仍在。
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      await drawer.waitFor({ state: "visible", timeout: 8000 });
      await drawer.getByText(/已绑定 models\.dev：/).waitFor({ state: "visible", timeout: 10000 });
      assert(await save.isDisabled(), "保存成功重开后应为干净基线");
      await drawer.getByRole("button", { name: "解除绑定", exact: true }).click();
      await drawer.getByText(/已绑定 models\.dev：/).waitFor({ state: "hidden", timeout: 5000 });
      assert(!(await save.isDisabled()), "解除草稿绑定后保存按钮必须可用");
      const stillBound = await admin.apiGet("/api/v1/upstream-models/" + modelId);
      assert(stillBound.status === 200, "解除草稿后取回返回 " + stillBound.status);
      assert(stillBound.body.modelsdev_provider === candidate.provider && stillBound.body.modelsdev_model === candidate.model, "未点保存时不得清除服务端绑定");
      assert(stillBound.body.version === saved.body.version, "解除草稿绑定不得递增服务端版本");
      await admin.page.keyboard.press("Escape");
      await discardDraft.waitFor({ state: "visible", timeout: 5000 });
      await discardDraft.getByRole("button", { name: "放弃修改", exact: true }).click();
      await drawer.waitFor({ state: "hidden", timeout: 8000 });
      const afterUnbindDiscard = await admin.apiGet("/api/v1/upstream-models/" + modelId);
      assert(afterUnbindDiscard.body.modelsdev_provider === candidate.provider && afterUnbindDiscard.body.modelsdev_model === candidate.model, "放弃解除后绑定必须保持");
      assert(afterUnbindDiscard.body.version === saved.body.version, "放弃解除后版本必须不变");

      // 再解除并明确保存：只清绑定，之前保存的参数/价格保留。
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      await drawer.waitFor({ state: "visible", timeout: 8000 });
      await drawer.getByRole("button", { name: "解除绑定", exact: true }).click();
      await save.click();
      await drawer.waitFor({ state: "hidden", timeout: 15000 });
      const cleared = await admin.apiGet("/api/v1/upstream-models/" + modelId);
      assert(cleared.status === 200, "解除保存后取回返回 " + cleared.status);
      assert(cleared.body.modelsdev_provider === "" && cleared.body.modelsdev_model === "", "保存解除后绑定字段必须清空");
      assert(cleared.body.version > saved.body.version, "解除保存也要经过版本化 PATCH");
      assert((cleared.body.parameters || {}).max_input_tokens === candidate.max_input_tokens, "解绑不应回滚已保存参数");
      await admin.shot("models-modelsdev-unbound-saved");
      admin.assertNoNewErrors(from, "models.dev 手动绑定");
      return "未命中自动开弹窗、预填短名、预览只填本地草稿、关闭提醒且放弃不改服务端、保存才写入绑定/参数/来源、解除草稿放弃保留、保存解除清空";
    } finally {
      await cleanup();
    }
  });


  /* ---------- 模型试验 ---------- */
  // 票 226：面板实际 18 项参数（API 密钥输入框已按 ADR-036 移除；system prompt 已改叫「系统提示词」），
  // 另加模型选择入口共 19 项。思考档位仅 chat 模型显示（票 18），默认选中应为 chat 模型（票 226 裁定 1B）。
  const PLAYGROUND_PARAMS = [
    "系统提示词", "流式", "temperature", "top_p", "top_k",
    "frequency_penalty", "presence_penalty", "seed", "max_tokens", "max_completion_tokens",
    "stop", "n", "response_format", "logprobs", "top_logprobs", "user", "思考档位",
    "额外请求字段",
  ];

  await test("playground.params", "模型试验 18 项参数齐全（默认 chat 模型显示思考档位）", async () => {
    await admin.visit("/playground", "模型试验");
    // 等默认模型落到选择入口上（未选中时按钮文案是「选择模型」），再展开分组读面板。
    await admin.page
      .waitForFunction(
        () => {
          const button = document.querySelector('button[title="选择公开模型与思考等级"]');
          return Boolean(button && !(button.textContent || "").includes("选择模型"));
        },
        null,
        { timeout: 8000 },
      )
      .catch(() => {});
    // 「高级」分组默认折叠（params-panel.tsx ParamGroup defaultOpen=false），先展开再读 innerText
    const advanced = admin.page.getByRole("button", { name: /^高级/ }).first();
    if ((await advanced.count()) > 0) {
      await advanced.click();
      await admin.page.waitForTimeout(250);
    }
    const text = await admin.page.locator("main").first().innerText();
    const lower = text.toLowerCase();
    assert(
      lower.includes("18 项采样/输出参数全部透传"),
      "模型试验空态文案应写 18 项采样/输出参数（当前面板 18 项），实际：未找到该文案",
    );
    const missing = PLAYGROUND_PARAMS.filter((param) => !lower.includes(param.toLowerCase()));
    assert(missing.length === 0, "参数面板缺少 " + missing.length + " 项：" + missing.join("、"));
    // 票 226 裁定 1B：默认模型优先选 chat 类，模型试验首屏就应显示思考档位控件。
    const thinking = admin.page.locator("#playground-thinking");
    assert(
      (await thinking.count()) > 0 && (await thinking.isVisible()),
      "新开模型试验页未显示思考档位控件（默认模型应优先选 chat 类）",
    );
    // 模型选择入口：按钮文案在有选中模型时会变成模型名，用 title 定位
    const modelTrigger = admin.page.locator('button[title="选择公开模型与思考等级"]').first();
    assert((await modelTrigger.count()) > 0, "缺少模型选择入口（button[title=\"选择公开模型与思考等级\"]）");
    await admin.shot("playground-params");
    return PLAYGROUND_PARAMS.length + " 项参数 + 模型选择入口 = " + (PLAYGROUND_PARAMS.length + 1) + " 项";
  });

  await test("playground.actions", "会话复制/删除/重试按钮存在", async () => {
    await admin.visit("/playground", "模型试验");
    const missing = [];
    for (const label of ["复制会话", "删除会话", "重试最近一轮"]) {
      const count = await admin.page.locator('[aria-label="' + label + '"]').count();
      if (count === 0) missing.push(label);
    }
    assert(missing.length === 0, "缺少会话操作按钮：" + missing.join("、"));
    await admin.shot("playground-session-actions");
    return "复制/删除/重试按钮均在 DOM 中";
  });

  await test("playground.model-dialog", "模型选择对话框：列表内联、全部加载、本地搜索、无分页、当前模型可见与四态可用", async () => {
    await admin.visit("/playground", "模型试验");
    // 等模型试验默认选中第一个可用模型（未选中时按钮文案是「选择模型」）。
    await admin.page
      .waitForFunction(
        () => {
          const button = document.querySelector('button[title="选择公开模型与思考等级"]');
          return Boolean(button && !(button.textContent || "").includes("选择模型"));
        },
        null,
        { timeout: 8000 },
      )
      .catch(() => {});
    const trigger = admin.page.locator('button[title="选择公开模型与思考等级"]').first();
    assert((await trigger.count()) > 0, "找不到模型选择入口（button[title=\"选择公开模型与思考等级\"]）");

    const waitText = async (locator, pattern, timeoutMs, label) => {
      const deadline = Date.now() + timeoutMs;
      let last = "";
      while (Date.now() < deadline) {
        if ((await locator.count()) > 0) {
          last = (await locator.first().innerText().catch(() => "")).trim();
          if (pattern.test(last)) return last;
        }
        await admin.page.waitForTimeout(100);
      }
      throw new CheckError((label || "元素") + " 在 " + timeoutMs + "ms 内没有出现匹配 " + pattern + " 的文案，实际：" + last);
    };

    // 等弹窗开启动画（zoom-in）结束再量尺寸，避免量到缩放中的中间高度。
    const settleDialog = async (loc) => {
      await loc.evaluate(async (node) => {
        const animations = node.getAnimations();
        await Promise.race([
          Promise.all(animations.map((animation) => animation.finished.catch(() => {}))),
          new Promise((resolve) => setTimeout(resolve, 1000)),
        ]);
      });
    };

    const routePattern = "**/api/v1/public-models*";
    const probeIds = [];
    let dialog = admin.page.locator('[role="dialog"]').last();

    try {
      await trigger.click();
      dialog = admin.page.locator('[role="dialog"]').last();
      await dialog.waitFor({ state: "visible", timeout: 5000 });
      await settleDialog(dialog);

      // 旧文案已删除；列表一次加载全部启用公开模型，说明写明即时筛选、无分页。
      const dialogText = await dialog.innerText();
      assert(!dialogText.includes("最近使用会置顶"), "界面仍出现「最近使用会置顶」文案");
      assert(!dialogText.includes("每页 25 条"), "弹窗说明仍写死「每页 25 条」");
      assert(!dialogText.includes("每页行数可调"), "弹窗说明仍写「每页行数可调」");
      assert(!dialogText.includes("服务端分页"), "弹窗说明仍写「服务端分页」");
      assert(!dialogText.includes("翻页"), "弹窗说明仍写「翻页」");
      assert(dialogText.includes("即时筛选"), "弹窗说明没有写明即时筛选");
      assert(dialogText.includes("无分页"), "弹窗说明没有写明无分页");
      const search = dialog.locator('input[placeholder*="搜索"]');
      assert((await search.count()) > 0, "模型对话框缺少搜索输入框");

      // 当前模型行固定在列表上方，且徽标不再误报「未选择」。
      const currentRow = dialog.locator('[data-slot="model-dialog-current"]');
      await currentRow.waitFor({ state: "visible", timeout: 5000 });
      const currentNameLocator = currentRow.locator('[data-slot="model-dialog-current-name"]');
      const currentName = await waitText(
        currentNameLocator,
        /^(?!未选择模型$).+/,
        5000,
        "当前模型名",
      );
      const badge = currentRow.locator('[data-slot="model-dialog-badge"]');
      const badgeText = await waitText(badge, /^\d+ 个目标$/, 8000, "当前模型徽标");
      const badgeChecked = badgeText;
      assert(badgeChecked !== "未选择", "当前模型徽标仍误报「未选择」");

      // 当前模型行必须真的露在标题栏下方：标题栏（sticky 背景）不能压住行首或徽标。
      const overlapProbe = await dialog.evaluate((node) => {
        const row = node.querySelector('[data-slot="model-dialog-current"]');
        const badgeNode = node.querySelector('[data-slot="model-dialog-badge"]');
        const nameNode = node.querySelector('[data-slot="model-dialog-current-name"]');
        const probe = (el, rx, ry) => {
          if (!el) return null;
          const box = el.getBoundingClientRect();
          const top = document.elementFromPoint(box.x + box.width * rx, box.y + box.height * ry);
          return {
            hit: Boolean(top && (top === el || el.contains(top) || top.contains(el))),
            topSlot: top ? top.getAttribute("data-slot") : null,
          };
        };
        return {
          row: probe(row, 0.2, 0.15),
          name: probe(nameNode, 0.5, 0.5),
          badge: probe(badgeNode, 0.5, 0.5),
        };
      });
      assert(overlapProbe.row && overlapProbe.row.hit, "当前模型行被遮挡：" + JSON.stringify(overlapProbe));
      assert(overlapProbe.name && overlapProbe.name.hit, "当前模型名被遮挡：" + JSON.stringify(overlapProbe));
      assert(overlapProbe.badge && overlapProbe.badge.hit, "当前模型徽标被遮挡：" + JSON.stringify(overlapProbe));

      // 徽标数据来源：按模型名查公开模型，目标数与后端一致。
      const listed = await admin.apiGet("/api/v1/public-models?page_size=200&sort=name.asc&enabled=true");
      assert(listed.status === 200, "公开模型列表返回 " + listed.status);
      const exactModel = ((listed.body && listed.body.items) || []).find((row) => row.name === currentName);
      assert(Boolean(exactModel), "列表里找不到当前模型 " + currentName + "（种子数据异常？）");
      const expectedTargets = (exactModel.target_count ?? 0) + " 个目标";
      assert(
        badgeChecked === expectedTargets,
        "当前模型徽标应为「" + expectedTargets + "」，实际「" + badgeChecked + "」",
      );

      const list = dialog.locator('[data-slot="model-dialog-list"]');
      await list.waitFor({ state: "visible", timeout: 5000 });
      const optionName = '[data-slot="model-dialog-option-name"]';
      await list.locator('[cmdk-item]').first().waitFor({ state: "visible", timeout: 8000 });
      const initialOptionCount = await list.locator('[cmdk-item]').count();
      assert(initialOptionCount > 0, "弹窗内列表没有可见候选条目");
      const firstOptionText = (await list.locator('[cmdk-item]').first().innerText()).trim();
      assert(firstOptionText.length > 0 && firstOptionText.includes("目标"), "候选条目缺少模型信息：" + firstOptionText);

      const currentBox = await currentRow.boundingBox();
      const listBox = await list.boundingBox();
      assert(Boolean(currentBox) && Boolean(listBox), "量不到当前模型行或列表的位置");
      assert(
        currentBox.y + currentBox.height <= listBox.y + 1,
        "当前模型行不在列表上方：" + JSON.stringify({ currentBox, listBox }),
      );
      assert(await currentRow.isVisible(), "当前模型行与列表没有同时可见");

      // 不再渲染分页条：列表一次加载全部候选。
      assert(
        (await dialog.locator('[data-slot="pagination"]').count()) === 0,
        "模型选择弹窗仍渲染分页条",
      );
      await admin.shot("playground-model-dialog");

      // 列表区保留最小高度并内部滚动；弹窗本体在常规 1440×900 下不应实际溢出（短视口才允许弹窗本体滚动）。
      const listMetrics = await list.evaluate((node) => {
        const style = getComputedStyle(node);
        const dialogNode = node.closest('[role="dialog"]');
        const dialogStyle = dialogNode ? getComputedStyle(dialogNode) : null;
        return {
          overflowY: style.overflowY,
          height: node.getBoundingClientRect().height,
          clientHeight: node.clientHeight,
          dialogOverflowY: dialogStyle ? dialogStyle.overflowY : "",
          dialogScrollHeight: dialogNode ? dialogNode.scrollHeight : 0,
          dialogClientHeight: dialogNode ? dialogNode.clientHeight : 0,
        };
      });
      assert(
        listMetrics.overflowY === "auto" || listMetrics.overflowY === "scroll",
        "列表区不是内部滚动容器（overflow-y=" + listMetrics.overflowY + "）",
      );
      assert(
        listMetrics.dialogScrollHeight <= listMetrics.dialogClientHeight + 1,
        "常规 1440×900 下弹窗本体不应实际溢出（scrollHeight=" +
          listMetrics.dialogScrollHeight +
          "，clientHeight=" +
          listMetrics.dialogClientHeight +
          "，overflow-y=" +
          listMetrics.dialogOverflowY +
          "）",
      );
      const fixedHeight = Math.round(listMetrics.height);
      assert(fixedHeight > 0, "列表区没有固定高度");
      await admin.page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 4000 }).catch(() => {});

      // 造 26 条名字包含当前模型名的公开模型，验证它们与当前模型全部加载在同一列表里（无分页）。
      // 前缀 000 排在当前模型名（种子以 127 开头）前，搜索时 26 条包含匹配与精确模型同列。
      for (let index = 1; index <= 26; index += 1) {
        const suffix = String(index).padStart(2, "0");
        const created = await admin.page.request.post(API_URL + "/api/v1/public-models", {
          headers: { Accept: "application/json" },
          data: {
            name: "000-207-" + currentName + "-" + suffix,
            note: "票 207 浏览器验收临时模型",
            routing_mode: "failover",
            enabled: true,
            targets: [],
          },
        });
        assert(created.status() === 201 || created.status() === 200, "创建临时公开模型失败：" + created.status());
        const createdBody = await created.json().catch(() => ({}));
        if (createdBody && createdBody.id) probeIds.push(createdBody.id);
      }

      await trigger.click();
      dialog = admin.page.locator('[role="dialog"]').last();
      await dialog.waitFor({ state: "visible", timeout: 5000 });
      await settleDialog(dialog);
      const currentRow2 = dialog.locator('[data-slot="model-dialog-current"]');
      const badge2 = currentRow2.locator('[data-slot="model-dialog-badge"]');
      const badgeAfterCreate = await waitText(badge2, /^\d+ 个目标$/, 10000, "加载全部候选后的当前模型徽标");
      assert(
        badgeAfterCreate === expectedTargets,
        "加载全部候选后当前模型徽标应为「" + expectedTargets + "」，实际「" + badgeAfterCreate + "」",
      );
      assert(
        (await dialog.locator('[data-slot="model-dialog-current-missing"]').count()) === 0,
        "当前模型在启用候选里，弹窗却误报「不在候选里」",
      );

      const list2 = dialog.locator('[data-slot="model-dialog-list"]');
      await list2.locator("[cmdk-item]").first().waitFor({ state: "visible", timeout: 8000 });
      assert(
        (await dialog.locator('[data-slot="pagination"]').count()) === 0,
        "候选超过一页时弹窗又渲染了分页条",
      );
      const loadedOptionNames = await list2
        .locator("[cmdk-item] " + optionName)
        .evaluateAll((nodes) => nodes.map((node) => (node.textContent || "").trim()));
      assert(
        loadedOptionNames.filter((name) => name.startsWith("000-207-" + currentName + "-")).length === 26,
        "同一列表里没有加载全部 26 条 000-207-* 临时模型，实际候选 " + loadedOptionNames.length + " 条",
      );
      assert(
        loadedOptionNames.includes(currentName),
        "同一列表里找不到当前模型 " + currentName,
      );
      const scrollMetrics = await list2.evaluate((node) => ({
        clientHeight: node.clientHeight,
        scrollHeight: node.scrollHeight,
        height: node.getBoundingClientRect().height,
        overflowY: getComputedStyle(node).overflowY,
      }));
      assert(
        scrollMetrics.scrollHeight > scrollMetrics.clientHeight,
        "列表区内容超过固定高度时没有内部滚动（" + JSON.stringify(scrollMetrics) + "）",
      );
      assert(
        Math.round(scrollMetrics.height) === fixedHeight,
        "列表区高度不是固定值：首屏 " + fixedHeight + "，全部加载场景 " + scrollMetrics.height,
      );
      const scrollTopAfter = await list2.evaluate((node) => {
        node.scrollTop = 120;
        return node.scrollTop;
      });
      assert(scrollTopAfter > 0, "列表区设置了固定高度但不能内部滚动");

      // 本地即时过滤：搜当前模型名，同一列表里能找到精确模型条目，不再翻页或请求服务端。
      const search2 = dialog.locator('input[placeholder*="搜索"]');
      await search2.fill(currentName);
      await list2.locator("[cmdk-item]").first().waitFor({ state: "visible", timeout: 8000 });
      const exactOptionFound = await list2
        .locator("[cmdk-item] " + optionName)
        .evaluateAll((nodes, target) => nodes.some((node) => (node.textContent || "").trim() === target), currentName);
      assert(exactOptionFound, "按当前模型名搜索后，列表里没有精确等值的模型条目 " + currentName);
      const filteredOptionNames = await list2
        .locator("[cmdk-item] " + optionName)
        .evaluateAll((nodes) => nodes.map((node) => (node.textContent || "").trim()));
      assert(
        filteredOptionNames.filter((name) => name.startsWith("000-207-" + currentName + "-")).length === 26,
        "按当前模型名本地过滤后没有保留全部 26 条包含匹配的临时模型",
      );
      assert(await currentRow2.isVisible(), "搜索后当前模型行不再可见");
      const heightAfterSearch = Math.round(await list2.evaluate((node) => node.getBoundingClientRect().height));
      assert(heightAfterSearch === fixedHeight, "搜索结果下列表区高度发生变化：" + heightAfterSearch + " ≠ " + fixedHeight);
      await admin.shot("playground-model-dialog-search-current");

      // 空态：无匹配关键词单独呈现，可清除搜索回到列表。
      await search2.fill("zz-no-such-model-207");
      const empty = dialog.locator('[data-slot="model-dialog-empty"]');
      await empty.waitFor({ state: "visible", timeout: 8000 });
      const emptyText = await empty.innerText();
      assert(/没有匹配的模型/.test(emptyText), "空态没有写明没有匹配的模型：" + emptyText);
      assert(/清除搜索/.test(emptyText), "空态缺少清除搜索的下一步：" + emptyText);
      const heightEmpty = Math.round(await list2.evaluate((node) => node.getBoundingClientRect().height));
      assert(heightEmpty === fixedHeight, "空态下列表区高度发生变化：" + heightEmpty + " ≠ " + fixedHeight);
      await admin.shot("playground-model-dialog-empty");
      await empty.getByRole("button", { name: "清除搜索" }).click();
      await list2.locator("[cmdk-item]").first().waitFor({ state: "visible", timeout: 8000 });
      assert((await search2.inputValue()) === "", "清除搜索后搜索框没有清空");

      // 加载态：重新打开弹窗时请求未返回，单独呈现骨架，不冒充空态。
      await admin.page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 4000 }).catch(() => {});
      let releaseSlow;
      const slowGate = new Promise((resolve) => {
        releaseSlow = resolve;
      });
      const slowHandler = async (route) => {
        try {
          await slowGate;
          await route.continue();
        } catch {
          // 请求被取消时忽略
        }
      };
      await admin.page.route(routePattern, slowHandler);
      try {
        await trigger.click();
        dialog = admin.page.locator('[role="dialog"]').last();
        await dialog.waitFor({ state: "visible", timeout: 5000 });
        await settleDialog(dialog);
        const loading = dialog.locator('[data-slot="model-dialog-loading"]');
        await loading.waitFor({ state: "visible", timeout: 6000 });
        assert((await dialog.locator('[data-slot="model-dialog-empty"]').count()) === 0, "加载态同时显示了空态");
        await admin.shot("playground-model-dialog-loading");
        if (releaseSlow) releaseSlow();
        const listAfterLoading = dialog.locator('[data-slot="model-dialog-list"]');
        await listAfterLoading.locator("[cmdk-item]").first().waitFor({ state: "visible", timeout: 8000 });
      } finally {
        if (releaseSlow) releaseSlow();
        await admin.page.unroute(routePattern, slowHandler);
      }

      // 错误态：写清哪一步、为什么、怎么办，并可重试恢复。
      await admin.page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 4000 }).catch(() => {});
      const failHandler = async (route) => {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ detail: "模拟公开模型列表服务不可用" }),
        });
      };
      await admin.page.route(routePattern, failHandler);
      let errorText = "";
      try {
        await trigger.click();
        dialog = admin.page.locator('[role="dialog"]').last();
        await dialog.waitFor({ state: "visible", timeout: 5000 });
        await settleDialog(dialog);
        const errorBox = dialog.locator('[data-slot="model-dialog-error"]');
        await errorBox.waitFor({ state: "visible", timeout: 8000 });
        errorText = await errorBox.innerText();
        assert(/模型列表加载失败/.test(errorText), "错误态没有说明哪一步失败：" + errorText);
        assert(/查询公开模型候选/.test(errorText), "错误态没有写明失败的是哪一步：" + errorText);
        assert(/请检查网络/.test(errorText) && /重试/.test(errorText), "错误态没有写明怎么办：" + errorText);
        await admin.shot("playground-model-dialog-error");
      } finally {
        await admin.page.unroute(routePattern, failHandler);
      }
      const retryButton = dialog.locator('[data-slot="model-dialog-error"]').getByRole("button", { name: "重试" });
      assert((await retryButton.count()) > 0, "错误态缺少重试按钮：" + errorText);
      await retryButton.click();
      const listAfterRetry = dialog.locator('[data-slot="model-dialog-list"]');
      await listAfterRetry.locator("[cmdk-item]").first().waitFor({ state: "visible", timeout: 8000 });
      assert((await dialog.locator('[data-slot="model-dialog-error"]').count()) === 0, "重试成功后错误态仍然存在");

      await admin.page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 4000 }).catch(() => {});
      return (
        "弹窗内联列表一次加载 " +
        loadedOptionNames.length +
        " 条候选（含 26 条 000-207-* 临时模型）；当前模型 " +
        currentName +
        " 徽标=" +
        badgeChecked +
        "；无分页且搜当前模型可命中；列表固定高 " +
        fixedHeight +
        "px 内部滚动；空/加载/错误/重试四态均通过"
      );
    } finally {
      await admin.page.unroute(routePattern).catch(() => {});
      if (probeIds.length > 0) {
        await admin.page.request
          .patch(API_URL + "/api/v1/public-models/batch", {
            headers: { Accept: "application/json" },
            data: { ids: probeIds, action: "delete" },
          })
          .catch(() => {});
      }
    }
  });

  /* ---------- 设置 ---------- */
  await test("settings.groups", "运营设置·系统参数当前字段齐全（整段一个表单，W10 W5-ding）", async () => {
    const visited = await admin.visit("/ops-settings/system", "运营设置·系统参数");
    // 票 226 裁定 2A：整段一个表单只渲染字段标签，分组标题不再显示；默认限流参数已在 W10 W2 删除。
    const expectedFields = [
      "报表币种",
      "展示时区",
      "请求日志保留",
      "审计日志保留",
      "请求正文记录",
      "周期任务间隔",
      "保留完整内容的版本数",
    ];
    const missing = expectedFields.filter((field) => !visited.text.includes(field));
    assert(missing.length === 0, "运营设置·系统参数缺少字段：" + missing.join("、"));
    const save = admin.page.getByRole("button", { name: "保存系统参数" });
    assert((await save.count()) === 1, "系统参数应有且只有一个「保存系统参数」按钮，实际 " + (await save.count()));
    await admin.shot("settings-groups");
    return expectedFields.length + " 个系统参数字段均在，整段一个表单";
  });

  await test("settings.ia", "设置拆分为「用户设置 / 运营设置」两个独立页面并含连接地址", async () => {
    const userVisited = await admin.visit("/settings", "用户设置");
    assert(userVisited.text.includes("用户设置"), "用户设置页缺少标题「用户设置」");
    const userSections = ["个人资料", "主题", "我的花费"].filter((label) => !userVisited.text.includes(label));
    assert(userSections.length === 0, "用户设置缺少子导航：" + userSections.join("、"));
    const opsVisited = await admin.visit("/ops-settings/connection", "运营设置·连接地址");
    assert(opsVisited.text.includes("运营设置"), "运营设置页缺少标题「运营设置」");
    const opsSections = ["连接地址", "系统参数", "汇率", "系统状态", "单点登录"].filter(
      (label) => !opsVisited.text.includes(label),
    );
    assert(opsSections.length === 0, "运营设置缺少子导航：" + opsSections.join("、"));
    const addresses = ["网关公开接入地址", "网关内网接入地址", "网关管理接口地址"].filter(
      (label) => !opsVisited.text.includes(label),
    );
    assert(addresses.length === 0, "运营设置·连接地址缺少地址字段：" + addresses.join("、"));
    await admin.shot("settings-ia");
    return "用户设置 3 段（/settings）与运营设置 5 段含连接地址三字段（/ops-settings/connection）分属独立页面";
  });

  /* ---------- 信息架构（spec 目标态） ---------- */
  await test("nav.spec-labels", "导航术语为 模型试验/上游渠道/密钥管理/模型管理（价目为模型管理页签）", async () => {
    await admin.ensureAuthed();
    const links = await admin.navLinks();
    const labels = links.map((l) => l.label);
    // W10 票62：价目管理并进「模型管理」的价目页签，侧栏不再有独立「价目管理」项。
    const required = ["模型试验", "上游渠道", "密钥管理", "模型管理"];
    const missing = required.filter((label) => !labels.includes(label));
    assert(missing.length === 0, "导航缺少：" + missing.join("、") + "；当前为 " + labels.join("/"));
    for (const old of ["游乐场", "客户端密钥", "上游", "对外模型", "封禁"]) {
      assert(!labels.includes(old), "导航仍用旧术语：" + old);
    }
    assert(!labels.some((label) => label === "渠道" || /(^|[^游])渠道$/.test(label)), "导航出现裸「渠道」：" + labels.join("/"));
    return "术语与 spec 一致；公开模型在模型管理 Tab";
  });

  await test("availability.removed", "可用性不再作为独立导航页", async () => {
    await admin.ensureAuthed();
    const links = await admin.navLinks();
    const hit = links.find((l) => l.href === "/availability" || l.label === "可用性");
    if (hit) throw new MissingError("侧栏仍有「可用性」入口：" + hit.href + "（应并入模型管理的关闭/启用/冷却/解除）");
    return "无独立可用性入口";
  });

  /* ---------- 客户 ---------- */
  const user = await openTargetedSession(browser, { role: "customer", ...sessionOptions() });
  user.cred = USER_CRED;
  let userLoggedIn = false;

  await test("user.nav-hidden", "客户侧栏无受限入口，用户设置走顶栏头像菜单", async () => {
    const outcome = await user.login(USER_CRED);
    if (!outcome.ok) throw new SkipError("客户 " + USER_CRED.user + " 登录失败：" + outcome.message + "（seed 提供 wangwu/admin，可用 --user 覆盖）");
    userLoggedIn = true;
    await user.settle();
    const links = await user.navLinks();
    const hrefs = links.map((l) => l.href);
    const forbidden = ["/bills", "/cost", "/revenue", "/admins", "/users", "/roles"].filter((href) => hrefs.includes(href));
    assert(forbidden.length === 0, "客户侧栏出现受限/已删入口：" + forbidden.join("、"));
    // ADR-041：用户设置从侧栏撤下（改走顶栏头像菜单），侧栏客户 6 项。
    assert(!hrefs.includes("/settings"), "客户侧栏不应再有「用户设置」入口（ADR-041：走头像菜单）");
    assert(hrefs.length >= 6, "客户导航项过少（预期含看板/日志/模型试验等）：" + hrefs.join("、"));
    for (const required of ["/dashboard", "/logs", "/playground"]) {
      assert(hrefs.includes(required), "客户侧栏缺少 " + required + "，实际：" + hrefs.join("、"));
    }
    await user.page.getByRole("button", { name: "用户菜单" }).click();
    const settingsItem = user.page.getByRole("menuitem", { name: "用户设置" });
    await settingsItem.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
    assert((await settingsItem.count()) > 0 && (await settingsItem.isVisible()), "顶栏头像菜单缺少「用户设置」入口");
    await settingsItem.click();
    await user.settle();
    const path = new URL(user.page.url()).pathname;
    assert(path.startsWith("/settings"), "点击头像菜单「用户设置」未进入 /settings，实际：" + path);
    const settingsText = await user.mainText();
    assert(settingsText.includes("用户设置"), "用户设置页缺少标题「用户设置」");
    assert(settingsText.includes("我的花费"), "客户用户设置未显示「我的花费」（billing:spend 应可见）");
    await user.shot("user-nav");
    return "可见导航：" + links.map((l) => l.label).join("/") + "；用户设置经头像菜单进入 /settings，我的花费可见";
  });

  await test("user.cost-forbidden", "客户看不到运营成本，/admins 被前端拦截", async () => {
    if (!userLoggedIn) {
      const outcome = await user.login(USER_CRED);
      userLoggedIn = outcome.ok;
    }
    await user.ensureAuthed();
    assert(userLoggedIn, "客户未登录，跳过");
    // /cost、/revenue 已随账单页删除（不是重定向）：客户直连应落到 404 页或被引导到用户设置，且不出现运营成本
    {
      const from = user.consoleErrors.length;
      await user.page.goto(BASE_URL + "/cost", { waitUntil: "domcontentloaded" });
      await user.settle();
      const path = new URL(user.page.url()).pathname;
      const text = await user.mainText();
      assert(path.startsWith("/settings") || isMissingPageText(text), "/cost 既不是 404 也没引导到用户设置，实际 " + path);
      user.assertNoNewErrors(from, "/cost");
      await user.shot("user-cost-gone");
    }
    {
      const from = user.consoleErrors.length;
      await user.page.goto(BASE_URL + "/admins", { waitUntil: "domcontentloaded" });
      await user.settle();
      const text = await user.mainText();
      // /admins 随 W10 票62 角色管理并进 /users?tab=roles 而删除（无重定向），直连应落到 404 页。
      assert(isMissingPageText(text), "/admins（已删入口）未落到 404 页，实际：" + text.slice(0, 80));
      user.assertNoNewErrors(from, "/admins");
      await user.shot("user-forbidden-admins");
    }
    return "运营成本不可见 · /cost 已删（404/引导） · /admins 已删（404）";
  });

  await test("user.api-permissions", "客户后端无 billing:cost，成本接口 403", async () => {
    await user.ensureAuthed();
    assert(userLoggedIn, "客户未登录，跳过");
    const me = await user.apiGet("/api/v1/auth/me");
    assert(me.status === 200, "/api/v1/auth/me 返回 " + me.status);
    const permissions = (me.body && me.body.permissions) || [];
    assert(!permissions.includes("billing:cost"), "客户 permissions 含 billing:cost：" + permissions.join(","));
    assert(permissions.includes("billing:spend"), "客户缺少 billing:spend");
    assert(!permissions.includes("users:read"), "客户 permissions 含 users:read");
    // W2 事件行金额模型：/cost/entries 与 /charge/entries 已退役删除；现行边界是
    // 毛利报表需 billing:cost（客户 403）与我的花费需 billing:spend（客户 200）。
    const margin = await user.apiGet("/api/v1/reports/margin");
    assert(margin.status === 403, "客户访问 /api/v1/reports/margin 返回 " + margin.status + "，应 403");
    const spend = await user.apiGet("/api/v1/bills/my-spend?range=30d&scope=self");
    assert(spend.status === 200, "客户访问 /api/v1/bills/my-spend 返回 " + spend.status + "，应 200");
    return "permissions " + permissions.length + " 项 · /reports/margin 403 · /bills/my-spend 200";
  });

  const agent = await openTargetedSession(browser, { role: "reseller", ...sessionOptions() });
  agent.cred = AGENT_CRED;
  await test("agent.permissions", "分销商可管用户但看不到成本", async () => {
    const outcome = await agent.login(AGENT_CRED);
    if (!outcome.ok) throw new SkipError("分销商 " + AGENT_CRED.user + " 登录失败：" + outcome.message + "（seed 提供 lisi/admin，可用 --agent 覆盖）");
    await agent.settle();
    const me = await agent.apiGet("/api/v1/auth/me");
    const permissions = (me.body && me.body.permissions) || [];
    assert(permissions.includes("users:create"), "分销商缺少 users:create");
    assert(permissions.includes("billing:subtree"), "分销商缺少 billing:subtree");
    assert(!permissions.includes("billing:cost"), "分销商不应有 billing:cost");
    const links = await agent.navLinks();
    const hrefs = links.map((l) => l.href);
    assert(hrefs.includes("/users"), "分销商侧栏缺少「用户」入口");
    assert(!hrefs.includes("/cost") && !hrefs.includes("/revenue"), "分销商侧栏不应出现「成本（运营）」或旧营收入口");
    await agent.shot("agent-nav");
    return "users:create + billing:subtree，无 billing:cost";
  });

  await test("api.switches", "策略/护栏接口可读；旧 MCP 接口 410 退场", async () => {
    await admin.ensureAuthed();
    for (const apiPath of ["/api/v1/policies", "/api/v1/guardrails"]) {
      const response = await admin.apiGet(apiPath);
      assert(response.status === 200, apiPath + " 返回 " + response.status);
    }
    const legacy = await admin.apiGet("/api/v1/mcp-servers");
    assert(legacy.status === 410, "旧 MCP 接口应返回 410，实际 " + legacy.status);
    return "policies / guardrails 均 200；mcp-servers 410 ENDPOINT_RETIRED";
  });

  /* ---------- 五期新增交互（ticket 17 补充 / ticket 18 矩阵） ---------- */
  await test("models.public-page", "公开模型「编辑」进整页：三段/唯一保存/成员 chip/脏标记", async () => {
    await admin.ensureAuthed();
    const list = await admin.apiGet("/api/v1/public-models");
    const items = Array.isArray(list.body) ? list.body : (list.body && list.body.items) || [];
    assert(items.length > 0, "/api/v1/public-models 无数据（先跑 seed_demo.py）");
    const model = items[0];
    const from = admin.consoleErrors.length;
    const visited = await admin.visit("/models/public/" + model.id, "公开模型单页");
    const path = new URL(admin.page.url()).pathname;
    assert(path === "/models/public/" + model.id, "未进入公开模型单页，实际 " + path);
    for (const label of ["基本信息", "成员编排"]) assertIncludes(visited.text, label, "公开模型单页");
    const save = admin.page.getByRole("button", { name: "保存", exact: true });
    assert((await save.count()) === 1, "整页应有且只有一个「保存」按钮，实际 " + (await save.count()));
    for (const old of ["保存整页", "保存成员"]) assert(!visited.text.includes(old), "仍有旧保存文案：" + old);
    const chips = admin.page.locator('[data-slot="member-row"]');
    assert((await chips.count()) > 0, "成员编排没有渲染成员行");
    // 票 226：公开模型单页底部用 DirtySummary（data-slot=dirty-summary）显示「未保存 N 项」，
    // 字段级脏标记为 data-slot=dirty-marker；旧的 dirty-count 徽章只属于区块标题槽。
    const summary = admin.page.locator('[data-slot="dirty-summary"]');
    assert((await summary.count()) === 1, "底部应有唯一脏摘要槽，实际 " + (await summary.count()));
    assert(
      (await summary.innerText()).includes("所有修改已保存"),
      "首次载入摘要应为「所有修改已保存」，实际：" + (await summary.innerText()),
    );
    assert((await admin.page.locator('[data-slot="dirty-marker"]').count()) === 0, "首次载入不应有字段脏标记");
    const note = admin.page.getByLabel("备注").first();
    assert((await note.count()) > 0, "找不到「备注」字段");
    await note.fill((await note.inputValue()) + " acceptance-dirty");
    await admin.page.waitForTimeout(300);
    assert((await admin.page.locator('[data-slot="dirty-marker"]').count()) > 0, "修改备注后未出现字段脏标记");
    const dirtySummaryText = await summary.innerText();
    assert(
      dirtySummaryText.includes("未保存 1 项"),
      "修改备注后底部脏摘要应显示「未保存 1 项」，实际：" + dirtySummaryText,
    );
    await admin.page.getByRole("button", { name: "撤销全部" }).first().click();
    await admin.page.waitForTimeout(300);
    assert((await admin.page.locator('[data-slot="dirty-marker"]').count()) === 0, "撤销全部后字段脏标记未清零");
    assert(
      (await summary.innerText()).includes("所有修改已保存"),
      "撤销全部后摘要应恢复「所有修改已保存」，实际：" + (await summary.innerText()),
    );
    admin.assertNoNewErrors(from, "公开模型单页");
    await admin.shot("models-public-page");
    return "单页三段 + 唯一保存 + 成员行 " + (await chips.count()) + " 行 + 脏标记/撤销";
  });

  await test("logs.attempts", "日志模型列两行 + 尝试列（N 次尝试 popover / 无链路记录）+ 费用两行", async () => {
    await admin.ensureAuthed();
    const from = admin.consoleErrors.length;
    const visited = await admin.visit("/logs", "使用日志");
    assert(visited.text.includes("模型"), "日志表缺少「模型」列");
    assert(visited.text.includes("尝试"), "日志表缺少「尝试」列");
    // 费用列两行：金额行 title=花费（向用户计费），明细行 title=成本（付上游进价）；可见文本只有金额，标签在 title 属性上。
    const chargeLine = admin.page.locator('p[title^="花费"]');
    const costLine = admin.page.locator('p[title^="成本"]');
    await chargeLine.first().waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
    assert((await chargeLine.count()) > 0, "日志费用列缺少「花费」行");
    assert((await costLine.count()) > 0, "日志费用列缺少「成本」行（两行展示）");
    const chainButtons = admin.page.getByRole("button", { name: /次尝试的路由链/ });
    const noChain = admin.page.getByText("无链路记录", { exact: true });
    const hasAttempts = (await chainButtons.count()) > 0;
    const hasNoChain = (await noChain.count()) > 0;
    assert(hasAttempts || hasNoChain, "尝试列既没有「N 次尝试」按钮也没有「无链路记录」降级文案");
    let popoverText = "";
    if (hasAttempts) {
      await chainButtons.first().click();
      await admin.page.waitForTimeout(800);
      const popover = admin.page.locator("[data-radix-popper-content-wrapper]").first();
      popoverText = (await popover.count()) > 0 ? await popover.innerText() : "";
      assert(/路由链|次尝试|第 1 次|attempt/i.test(popoverText || (await admin.mainText())), "尝试 popover 未展示路由链内容");
      await admin.page.keyboard.press("Escape");
    }
    admin.assertNoNewErrors(from, "日志尝试列");
    await admin.shot("logs-attempts");
    return "模型列两行 + 尝试列（" + (hasAttempts ? "N 次尝试 popover" : "无链路记录降级") + "）+ 费用两行";
  });

  await test("dashboard.flow-hide", "分流图隐藏阶段：图例触发 collapse 请求、后端守恒、最少 2 段、可恢复", async () => {
    await admin.ensureAuthed();
    const from = admin.consoleErrors.length;
    // 后端契约先行：collapse 隐藏段但 totals 守恒、stages 减少；隐藏 4 段 422
    const base = await admin.apiGet("/api/v1/reports/flow");
    assert(base.status === 200, "/api/v1/reports/flow 返回 " + base.status);
    const collapsed = await admin.apiGet("/api/v1/reports/flow?collapse=model");
    assert(collapsed.status === 200, "collapse=model 返回 " + collapsed.status);
    assert(JSON.stringify(base.body.totals) === JSON.stringify(collapsed.body.totals), "collapse 后 totals 不守恒");
    assert((collapsed.body.stages || []).length === (base.body.stages || []).length - 1, "collapse 后 stages 数量未减少");
    const tooMany = await admin.apiGet("/api/v1/reports/flow?collapse=key,model,upstream,channel");
    assert(tooMany.status === 422, "隐藏 4 段应 422，实际 " + tooMany.status);
    // 前端：点图例应把隐藏阶段作为 collapse 查询参数发给后端（无前端 splice）
    await admin.visit("/dashboard", "数据看板");
    await admin.page.getByRole("tab", { name: "分流图" }).first().click();
    await admin.page.waitForTimeout(1200);
    const legend = admin.page.locator('[aria-label="分流阶段轴"]');
    assert((await legend.count()) > 0, "分流图缺少阶段轴（aria-label=分流阶段轴）");
    assert((await legend.locator("button").count()) >= 5, "阶段轴应列出 5 个阶段");
    const collapseRequests = [];
    const onRequest = (request) => {
      const url = request.url();
      if (url.includes("/api/v1/reports/flow") && url.includes("collapse=")) collapseRequests.push(url);
    };
    admin.page.on("request", onRequest);
    try {
      await legend.getByRole("button", { name: "公开模型" }).first().click();
      await admin.page.waitForTimeout(1500);
      assert(collapseRequests.length > 0, "隐藏阶段后没有带 collapse 的 flow 请求（疑似前端 splice）");
      assert(/collapse=model/.test(collapseRequests[0]), "collapse 参数未包含 model：" + collapseRequests[0]);
      // 再隐藏两段 → 只剩 2 段，应到下限；第三段按钮禁用并提示
      await legend.getByRole("button", { name: "上游模型" }).first().click();
      await admin.page.waitForTimeout(900);
      await legend.getByRole("button", { name: "上游", exact: true }).first().click();
      await admin.page.waitForTimeout(1200);
      const hint = await admin.mainText();
      assert(/至少保留两个可见阶段|已到下限/.test(hint), "隐藏到 2 段后未出现下限提示");
      const restored = [];
      for (const label of ["公开模型", "上游模型", "上游"]) {
        const button = legend.getByRole("button", { name: label, exact: true }).first();
        if ((await button.count()) > 0) {
          await button.click();
          await admin.page.waitForTimeout(700);
          restored.push(label);
        }
      }
      assert(restored.length >= 2, "隐藏阶段后无法通过图例恢复");
    } finally {
      admin.page.off("request", onRequest);
    }
    admin.assertNoNewErrors(from, "分流隐藏阶段");
    await admin.shot("dashboard-flow-hide");
    return "collapse 请求 " + collapseRequests.length + " 次 · totals 守恒 · stages-1 · 4 段隐藏 422 · 图例可恢复";
  });

  await test("tables.align-sticky", "表格：操作列 sticky 冻结在最后一列、数字列头身同用右对齐", async () => {
    await admin.ensureAuthed();
    const from = admin.consoleErrors.length;
    await admin.visit("/models?tab=pricing", "价目");
    const sticky = await admin.page.evaluate(() => {
      for (const table of document.querySelectorAll("table")) {
        const ths = [...table.querySelectorAll("thead th")];
        const last = ths[ths.length - 1];
        if (!last) continue;
        if (last.className.includes("sticky") && last.className.includes("right-0")) {
          return { ok: true, text: last.innerText.trim() };
        }
      }
      return { ok: false };
    });
    assert(sticky.ok, "没有任何表格的操作列表头冻结在最后一列");
    const aligned = await admin.page.evaluate(() => {
      for (const table of document.querySelectorAll("table")) {
        const ths = [...table.querySelectorAll("thead th")];
        const idx = ths.findIndex((th) => th.className.includes("text-right"));
        if (idx < 0) continue;
        const td = table.querySelector("tbody tr td:nth-child(" + (idx + 1) + ")");
        return { header: ths[idx].innerText.trim(), headerRight: true, bodyRight: !!td && td.className.includes("text-right") };
      }
      return null;
    });
    assert(aligned, "没有任何表格存在数字右对齐表头");
    assert(aligned.bodyRight, "数字列头身对齐不一致（" + aligned.header + "）：表体未右对齐");
    admin.assertNoNewErrors(from, "表格对齐/冻结");
    await admin.shot("tables-align-sticky");
    return "操作列「" + sticky.text + "」sticky right-0 · 数字列「" + aligned.header + "」头身同用右对齐";
  });

  await browser.close();

  const counts = summary();
  writeReport(null);
  console.log("");
  console.log("==================================================");
  console.log("PASS " + counts.pass + " · FAIL " + counts.fail + " · PENDING " + counts.pending + " · SKIP " + counts.skip);
  if (counts.fail > 0) {
    console.log("失败清单：");
    for (const r of results.filter((item) => item.status === "fail")) {
      console.log("  ✗ " + r.id + " " + r.title);
      console.log("    " + r.detail);
      for (const file of r.evidence) console.log("    证据：" + file);
    }
  }
  if (counts.pending > 0 && !STRICT) console.log("PENDING 是已知未合并 ticket 的目标态检查；发布前用 --strict 复查。");
  const failed = counts.fail > 0 || (STRICT && (counts.pending > 0 || counts.skip > 0));
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error("验收脚本异常：" + (error && error.stack ? error.stack : error));
  try {
    writeReport(String(error && error.message ? error.message : error));
  } catch {
    // 报告写失败也要保持非零退出
  }
  process.exit(2);
});
