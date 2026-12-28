#!/usr/bin/env node
/**
 * W6 ticket 09：全站自适应八档浏览器矩阵（1920 超宽档由 W13 票 104 按规范 14.4 补上，
 * 2560 档与 14.4 判据断言由 W14 票 111 补上）。
 *
 * 为什么是独立脚本：响应式缺陷（侧栏把主内容压到 127px、顶栏按钮被裁、抽屉固定
 * 820px 在 768 出屏）都不是 TypeScript/ESLint 能发现的，必须用真实视口驱动
 * Chromium 断言「关键控件可见、可点、不超出视口」。
 *
 * 覆盖（375 / 640 / 768 / 1024 / 1280 / 1536 / 1920 / 2560 八档逐档执行；
 * 六档断点 = 375 手机底 + Tailwind 默认五档 640/768/1024/1280/1536，1920/2560 是超宽屏补充档）：
 *   1. 登录页提交按钮在视口内可见；
 *   2. <lg 汉堡打开 off-canvas 侧栏、Esc 关闭，主内容宽度不被常驻侧栏挤压；
 *      ≥lg 侧栏常驻且可折叠；
 *   3. 顶栏主题、通知、刷新、用户菜单可见可点（窄屏允许收进“更多操作”溢出菜单）；
 *   4. 表格页横向滚动 + 冻结操作列在滚动前后都可达；
 *   4b. （W6 ticket 10）模型管理上游/公开两张表：375/768 横滚、操作列贴边 ≤16px、
 *       冻结操作列滚动前后可点、关闭模型行默认置尾；
 *   4b+. （W6 ticket 15）成员编排专项（375/1536）：左6右6/堆叠、行内字段随策略收敛、
 *       行内编辑变脏页头计数联动、候选按上游分组 chip 加入、搜索固定滚动区外、
 *       大列表（300 候选）高度有界；
 *   4c. （W6 ticket 11）其余数据表（连接密钥/上游渠道/用户/日志/审计/角色/价目/配置版本）：
 *       375/768 横滚、冻结操作列贴边可点、关闭行默认置尾、连接密钥显式排序尊重排序、
 *       日志排序列三态图标（未排序 ArrowUpDown 常驻）；
 *   5. 弹窗宽度/高度受视口约束、内容可滚、footer 竖排有间距；
 *      375/768 额外打开上游模型抽屉，断言左右边缘都在视口内、内容区可滚；
 *   6. 375 短视口（375×400）弹窗可滚，提交出口仍可达；
 *   7. 375 用 CDP 模拟粗指针，断言按钮触控目标 ≥44px、表格行高 ≥40px；
 *   8. 静态断点审计：只允许 Tailwind 默认断点，禁止 --breakpoint-* 自定义 token
 *      与 min-[…]/max-[…] 裸断点；图表/表格响应式容器 token 必须在位。
 *   9. （W6 ticket 12）登录页专项（未登录独立上下文）：375/667×375/768/1536 四档
 *      三态主题切换与持久化、登录框三档宽度 360/400/420（W10 review-14 收窄）、密码显隐 aria-pressed、
 *      顶部单槽位提示零占位、不推挤表单（登录失败旧固定错误容器已随票 198 删除）、
 *      667×375 横屏提交按钮免滚可见可点、登录成功/失败流程回归。
 *   10. （票 166）五类此前没进矩阵的页面：设置 / 运营设置 / 快速上手 / 模型试验 /
 *       上游详情——逐档（八档）打开断言 h1 对得上、不出现文档级横向滚动（规范 14.3），
 *       模型试验窄屏还断言参数面板排在对话区之前且首屏可达（用户故事 35）。
 *       页面清单是脚本里的 MATRIX_PAGES，静态检查
 *       `web/src/lib/responsive-matrix-coverage.test.ts` 断言五条路由在列。
 *   11. （票 208）宽屏筛选行专项（1024/1280/1536/1920/2560 五档，桌面栅格生效的全部档位，
 *       不挑档）：日志时间控件起止区间文本无截断（用户目标）、宽度恒为固定一档宽
 *       384px（占两列/占三列实测装不下后按票面回退口径退回固定宽度，换窗不跳宽）、
 *       时间控件与四个下拉同处第一行、控件宽度变化不挂 width/all 过渡（规范 16.2）。
 *       已知代价：1024 档四个下拉各约 62px（票 208 回执已记）。
 *
 * 运行：
 *   node web/tests/responsive_matrix.mjs                 # 自动在 3777 起隔离站点
 *   node web/tests/responsive_matrix.mjs --base-url http://127.0.0.1:3777
 *   node web/tests/responsive_matrix.mjs --channel msedge --headed
 *
 * 自动起站点时需要：
 *   - web/dist 已构建（cd web && npx vite build）；
 *   - api/.venv 可用（Windows: api/.venv/Scripts/python.exe；POSIX: api/.venv/bin/python）；
 *   - 3777 未被占用。脚本会使用临时 SQLite 与临时 ag-config，绝不触碰 3700/3600；
 *     退出时自动结束子进程。3700/3600 与主仓库工作树均被显式拒绝。
 *
 * 退出码：0 全部 PASS；1 有 FAIL；2 环境/依赖/站点未就绪。
 * 证据：web/tests/.logs/responsive/matrix-<时间戳>/（截图 + report.md/json + server.log）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { launchBrowser, loadPlaywright, parseCred, parseFlags, stamp } from "./lib/cli.mjs";
import { isolatedChildEnv, pythonExecutable } from "./lib/isolated_common.mjs";
import { settle } from "./lib/session.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const WEB_ROOT = path.join(ROOT, "web");
const API_ROOT = path.join(ROOT, "api");

const flags = parseFlags(process.argv.slice(2));
const BASE_URL_FLAG = (flags.get("base-url") || process.env.W6_BASE_URL || "").replace(/\/$/, "");
const PORT = Number(flags.get("port") || process.env.W6_MATRIX_PORT || 3777);
const HEADED = flags.has("headed");
const CHANNEL = flags.get("channel") || process.env.PLAYWRIGHT_CHANNEL || "";
const ADMIN_CRED = parseCred(flags.get("admin") || process.env.W6_ADMIN, { user: "admin", pass: "admin" });
const OUT = path.resolve(flags.get("out") || path.join(ROOT, "web", "tests", ".logs", "responsive", "matrix-" + stamp()));
// 票 125：开发期只跑指定用例（按 id 前缀，逗号分隔），例如 --only logs.mobile.
// 全量门禁仍不带这个开关，跑的是全部用例。
const ONLY = (flags.get("only") || "").split(",").map((item) => item.trim()).filter(Boolean);
// 矩阵跑的站点静态资源目录：默认仓库内 web/dist；门禁传入本轮的构建目录，
// 免得门禁为跑矩阵去覆盖仓库内的 dist（verify.sh 的红线）。
// 解析成绝对路径：env 传给以 api/ 为 cwd 的 uvicorn，相对路径会解析不到而悄悄回落 web/dist。
const DIST_DIR = path.resolve(flags.get("dist") || process.env.MATRIX_DIST || path.join(WEB_ROOT, "dist"));
fs.mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [
  { label: "375", width: 375, height: 667 },
  { label: "640", width: 640, height: 900 },
  { label: "768", width: 768, height: 1024 },
  { label: "1024", width: 1024, height: 768 },
  // 规范 14.3（2026-12-08 修订）：补齐 Tailwind 的 xl=1280，此前只有 1024 与 1536 之间空档。
  { label: "1280", width: 1280, height: 800 },
  { label: "1536", width: 1536, height: 864 },
  // W13 票 104（规范 14.4）：超宽屏 1920 一档，只看通用四项（侧栏/顶栏/表格/弹窗）。
  { label: "1920", width: 1920, height: 1080 },
  // W14 票 111/113（规范 14.4）：2560 一档，加断言「外壳流式铺满、限宽下沉到内容块、指标卡按 14.2 的列数阶梯（1536 起 6 列封顶）」。
  // 票 167：6 列封顶之后视口再变宽只把卡片变宽，断言用当时的列数算单卡宽（见 assertUltrawide）。
  { label: "2560", width: 2560, height: 1440 },
];

/**
 * 票 166：矩阵的显式页面清单。
 *
 * 审计里多个窄屏问题落在「设置、运营设置、快速上手、模型试验、上游详情」这五类页面上，
 * 而矩阵此前根本没打开过它们。清单是这份覆盖的单一事实来源：主循环按它逐个打开页面，
 * 静态检查 `web/src/lib/responsive-matrix-coverage.test.ts` 读它断言五条路由在列
 * （矩阵只出报告、CI 里 report-only，不能自己当那条阻塞检查）。
 *
 * heading 是页面 h1 文案：断言它出现才能区分「页面渲染」与「落到 404 / 登录页」。
 * `/upstreams/:id` 是模板路径，运行时用夹具里刚建的渠道 id 替换。
 */
const MATRIX_PAGES = [
  { id: "settings", path: "/settings/profile", heading: "用户设置", label: "设置" },
  { id: "ops-settings", path: "/ops-settings", heading: "运营设置", label: "运营设置" },
  { id: "quick-start", path: "/", heading: "快速上手", label: "快速上手" },
  { id: "playground", path: "/playground", heading: "模型试验", label: "模型试验" },
  { id: "upstream-detail", path: "/upstreams/:id", heading: null, label: "上游详情" },
];

/**
 * 票 166：窄三档（375/768/1536）历史上那 14 条既有失败——夹具与离线网关环境问题，
 * 无人认领（open-work-2026-12-08 A-7）。票面要求把它们作为「具名已知失败」单列一节，
 * 不当成新缺陷去追。这里只登记成因与归属；是否复现以本次报告里的实际结果为准。
 */
const KNOWN_NARROW_FAILURES = [
  { id: "runtime.console", cause: "`/api/v1/upstream-models` 播种 30s 超时后前端 404 资源报 console error", owner: "夹具/离线网关（open-work A-7）" },
  { id: "public-edit.375", cause: "`[data-slot=\"public-model-page\"]` 8s 超时（publicModelId 未播种）", owner: "矩阵夹具（open-work A-7）" },
  { id: "public-edit.768", cause: "`[data-slot=\"public-model-page\"]` 8s 超时（publicModelId 未播种）", owner: "矩阵夹具（open-work A-7）" },
  { id: "public-edit.1536", cause: "`[data-slot=\"public-model-page\"]` 8s 超时（publicModelId 未播种）", owner: "矩阵夹具（open-work A-7）" },
  { id: "public-edit.regression", cause: "公开模型保存回归依赖同一夹具，随播种超时失败", owner: "矩阵夹具（open-work A-7）" },
  { id: "member-board.375", cause: "成员编排候选依赖上游模型播种（POST /api/v1/upstream-models 30s 超时）", owner: "矩阵夹具（open-work A-7）" },
  { id: "member-board.1536", cause: "同上，300 候选大列表拿不到数据", owner: "矩阵夹具（open-work A-7）" },
  // flow-search.375 / .1536 已不在本表：2026-12-15 查明根因是「更多操作」菜单项没由
  // DropdownMenuItem 接管，点完菜单不关、整页留在 aria-hidden，窄屏按名字取不到阶段芯片；
  // 改由 DropdownMenuItem 接管后两档均通过（票 165 补）。
  { id: "drawer.375", cause: "上游模型抽屉依赖已播种的上游模型行", owner: "矩阵夹具（open-work A-7）" },
  { id: "drawer.768", cause: "同上", owner: "矩阵夹具（open-work A-7）" },
  { id: "models-table.upstream.375", cause: "上游模型表无行可断言（播种超时）", owner: "矩阵夹具（open-work A-7）" },
  { id: "models-table.upstream.768", cause: "同上", owner: "矩阵夹具（open-work A-7）" },
  { id: "models-table.public.768", cause: "公开模型表无行可断言（publicModelId 未播种）", owner: "矩阵夹具（open-work A-7）" },
];

const PLAYWRIGHT_TIMEOUT = 15_000;
const results = [];
let currentEvidence = [];
let browser = null;
let serverProc = null;
let serverLog = "";

class MatrixError extends Error {}

function assert(condition, message) {
  if (!condition) throw new MatrixError(message);
}

function baseUrl() {
  return BASE_URL_FLAG || "http://127.0.0.1:" + PORT;
}

function rel(target) {
  return path.relative(ROOT, target).replace(/\\/g, "/");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function test(id, name, fn) {
  if (ONLY.length > 0 && !ONLY.some((prefix) => id.startsWith(prefix))) return null;
  currentEvidence = [];
  const started = Date.now();
  try {
    const detail = await fn();
    const row = {
      id,
      name,
      status: "pass",
      detail: detail || "",
      evidence: currentEvidence.slice(),
      ms: Date.now() - started,
    };
    results.push(row);
    console.log("PASS " + id + " (" + row.ms + "ms)" + (detail ? " — " + detail : ""));
    return row;
  } catch (error) {
    const row = {
      id,
      name,
      status: "fail",
      detail: String((error && error.message) || error),
      evidence: currentEvidence.slice(),
      ms: Date.now() - started,
    };
    results.push(row);
    console.log("FAIL " + id + " — " + row.detail);
    return row;
  }
}

/* ------------------------------------------------------------------ *
 * 0. 静态审计：断点 token + 响应式容器 token（不依赖浏览器）
 * ------------------------------------------------------------------ */

function listSourceFiles(dir = path.join(WEB_ROOT, "src")) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(full);
    return /\.(?:css|ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

function staticAudit() {
  const violations = [];
  const rawBreakpoint = /(?:^|[\s"'`])(?:@)?(?:min|max)-\[/;
  for (const file of listSourceFiles()) {
    const text = fs.readFileSync(file, "utf8");
    const short = rel(file);
    // W14 票 113 / ADR-055：壳层改回纯流式后不再登记 xxl，任何自定义断点 token 都禁止。
    if (/--breakpoint-[A-Za-z0-9-]+\s*:/.test(text)) violations.push(short + "：自定义断点 token --breakpoint-*（只许用 Tailwind 默认五档）");
    // 曾经的 xxl: 变体随档位一起删除；再出现说明有人又给壳层加超宽开关。
    if (/\bxxl:[a-z]/.test(text)) violations.push(short + "：xxl: 变体已随档位删除（票 113）");
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (rawBreakpoint.test(line)) violations.push(short + ":" + (index + 1) + "：裸断点 min-[…]/max-[…]");
    });
  }
  const css = fs.readFileSync(path.join(WEB_ROOT, "src", "index.css"), "utf8");
  const missing = [];
  for (const token of [
    "--chart-height: 15rem",
    "--chart-height: 20rem",
    "--chart-height: 22.5rem",
    "@media (min-width: 48rem)",
    "@media (min-width: 96rem)",
    "@utility chart-frame",
    "@utility table-responsive",
    "--table-responsive-max-height",
  ]) {
    if (!css.includes(token)) missing.push(token);
  }
  return { violations, missing };
}

/* ------------------------------------------------------------------ *
 * 1. 隔离站点：绝对不碰 3700/3600
 * ------------------------------------------------------------------ */

async function waitForHealth(base, timeoutMs = 40_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(base + "/api/v1/health", { signal: AbortSignal.timeout(1500) });
      if (response.ok) return true;
      lastError = "HTTP " + response.status;
    } catch (error) {
      lastError = String((error && error.message) || error);
    }
    await sleep(400);
  }
  throw new MatrixError("隔离站点未在 " + timeoutMs + "ms 内就绪：" + lastError);
}

function tailServerLog(lines = 12) {
  if (!serverLog || !fs.existsSync(serverLog)) return "";
  return fs.readFileSync(serverLog, "utf8").split(/\r?\n/).slice(-lines).join("\n");
}

async function startIsolatedServer() {
  if (PORT === 3700 || PORT === 3600) {
    throw new MatrixError("拒绝在 3700/3600 上运行矩阵（必须使用隔离端口，如 3777）");
  }
  const base = baseUrl();
  // 端口上已有服务：拒绝复用，避免误测主用户平台或另一轮矩阵。
  try {
    const probe = await fetch(base + "/api/v1/health", { signal: AbortSignal.timeout(1200) });
    if (probe.ok) throw new MatrixError("端口 " + PORT + " 已有服务在运行；请换 --port 或传 --base-url 明确复用");
  } catch (error) {
    if (error instanceof MatrixError) throw error;
    // 连接失败 = 端口空闲，继续启动。
  }
  const distIndex = path.join(DIST_DIR, "index.html");
  if (!fs.existsSync(distIndex)) {
    throw new MatrixError("web/dist 不存在：先 cd web && npx vite build，或用 --base-url 指向已构建站点");
  }

  const serverDir = path.join(OUT, "server");
  fs.mkdirSync(path.join(serverDir, "ag-config"), { recursive: true });
  serverLog = path.join(serverDir, "server.log");
  const databaseFile = path.join(serverDir, "matrix.db").replace(/\\/g, "/");
  const env = isolatedChildEnv(serverDir, {
    PYTHONPATH: path.join(API_ROOT, "src"),
    SLIPSTREAM_DATABASE_URL: "sqlite:///" + databaseFile,
    SLIPSTREAM_AG_CONFIG_DIR: path.join(serverDir, "ag-config"),
    SLIPSTREAM_AG_DB_PATH: path.join(serverDir, "ag-config", "ag-data.db"),
    SLIPSTREAM_WEB_DIST_DIR: DIST_DIR,
    SLIPSTREAM_JOBS_ENABLED: "0",
    SLIPSTREAM_ADMIN_USERNAME: ADMIN_CRED.user,
    SLIPSTREAM_ADMIN_PASSWORD: ADMIN_CRED.pass,
    SLIPSTREAM_SECRET_KEY: "responsive-matrix-only",
    SLIPSTREAM_COOKIE_SECURE: "0",
    SLIPSTREAM_AG_BINARY: "",
    // 票 127：隔离栈没有数据面，管理接口必须如实声明为关闭（off = 未启用），
    // 保存走 ADR-038 的「写成功即生效」立即返回；否则会去拨 127.0.0.1:15000，
    // 等满 30s 确认截止后 502，造数全部超时。
    SLIPSTREAM_AG_ADMIN_ADDR: "off",
    // 默认 0（无真实网关时不需要监听）；接真实数据面时用环境变量覆盖成容器内的 3600。
    SLIPSTREAM_AG_LLM_PORT: process.env.SLIPSTREAM_AG_LLM_PORT || "0",
  });
  const logFd = fs.openSync(serverLog, "a");
  serverProc = spawn(
    pythonExecutable(API_ROOT, "W6_PYTHON"),
    ["-m", "uvicorn", "l06_api.app:create_app", "--factory", "--host", "127.0.0.1", "--port", String(PORT)],
    { cwd: API_ROOT, env, stdio: ["ignore", logFd, logFd], windowsHide: true },
  );
  serverProc.on("exit", (code) => {
    if (code !== null && code !== 0 && serverProc) {
      console.error("隔离站点提前退出，code=" + code + "\n" + tailServerLog());
    }
  });
  try {
    await waitForHealth(base);
  } catch (error) {
    throw new MatrixError(error.message + "\n" + tailServerLog());
  }
  return base;
}

function stopIsolatedServer() {
  if (!serverProc) return;
  const pid = serverProc.pid;
  serverProc = null;
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // 已退出
      }
    }
  }
}

/* ------------------------------------------------------------------ *
 * 2. 浏览器断言助手
 * ------------------------------------------------------------------ */

async function shot(page, name) {
  const file = path.join(OUT, name + ".png");
  try {
    await page.screenshot({ path: file, fullPage: false });
    currentEvidence.push(rel(file));
    return rel(file);
  } catch {
    return "";
  }
}

// W14 票 113 / ADR-055（规范 4.4、14.4）：外壳始终流式，任何超宽档都不封顶——
// ① 不横向溢出；② 内容列 = 主区域 − 两侧 32 内边距（max-width none、左右各 32）；
// ③ 限宽下沉到内容块：列表页拉满的搜索框 ≤ 48rem(768)，不许随视口拉成 2000px 长条。
// 指标卡列数按规范 14.2 的阶梯：<1536 四列 4+4，≥1536（2xl）六列 6+2，6 列封顶；再宽的视口只把卡片变宽、不加列（票 167）。
// 单卡宽 = (内容宽 − (列数−1)×gap) / 列数，所以 1920 与 2560 两档列数相同、宽度不同。
async function assertUltrawide(page, width, height) {
  await goto(page, "/dashboard");
  // 票 166：八张指标卡由八条报表查询各自落地，settle 之后仍可能只到齐一部分——
  // 先把「8 张卡都在」等出来再量几何，否则量到的是加载中的骨架（实测会数到 1 张）。
  await page
    .waitForFunction(() => document.querySelectorAll('[data-slot="metric-card-body"]').length >= 8, null, {
      timeout: 15_000,
    })
    .catch(() => {});
  const doc = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert(doc.scrollWidth <= doc.clientWidth + 1, width + " 下整页横向溢出：" + doc.scrollWidth + " > " + doc.clientWidth);
  const layout = await page.evaluate(() => {
    const main = document.querySelector("main");
    if (!main) return null;
    const col = main.firstElementChild;
    if (!col) return null;
    const mainBox = main.getBoundingClientRect();
    const colBox = col.getBoundingClientRect();
    // 票 152 起指标卡可点下钻：卡片根下多了一层 `<a>`，不能再按「body 的祖父」
    // 数卡（会数到 1）。改成从每张卡的 body 找回它的 Card 根。
    const cards = [...document.querySelectorAll('[data-slot="metric-card-body"]')].map(
      (node) => node.closest('[data-slot="card"]') ?? node,
    );
    const rows = new Map();
    for (const card of cards) {
      const top = Math.round(card.getBoundingClientRect().top);
      rows.set(top, (rows.get(top) || 0) + 1);
    }
    return {
      mainWidth: Math.round(mainBox.width),
      // 票 166：clientWidth 不含滚动条，内容列真正能用的宽度以它为准——
      // 用 border-box 宽度减内边距会在经典滚动条（15px）下恒差一个滚动条宽度。
      mainClientWidth: main.clientWidth,
      colWidth: Math.round(colBox.width),
      maxWidth: getComputedStyle(col).maxWidth,
      leftGap: Math.round(colBox.left - mainBox.left),
      // 票 166：右边界取 main 的内容盒右缘（mainBox.left + clientWidth），
      // 不含经典滚动条那 15px，否则右间距恒比左间距大一个滚动条宽度。
      rightGap: Math.round(mainBox.left + main.clientWidth - colBox.right),
      cardCount: cards.length,
      cardWidths: [...new Set(cards.map((card) => Math.round(card.getBoundingClientRect().width)))],
      rowCounts: [...rows.values()],
    };
  });
  assert(layout, width + " 下找不到主内容列（main > div）");
  assert(layout.maxWidth === "none", width + " 下内容 max-width 应为 none（外壳流式）：" + layout.maxWidth);
  assert(
    Math.abs(layout.colWidth - (layout.mainClientWidth - 64)) <= 1,
    width + " 下内容列未铺满主区域：内容 " + layout.colWidth + "，主区域 " + layout.mainClientWidth + " − 64 内边距",
  );
  assert(
    Math.abs(layout.leftGap - 32) <= 1 && Math.abs(layout.rightGap - 32) <= 1,
    width + " 下左右应只剩 main 内边距 32：" + layout.leftGap + "/" + layout.rightGap,
  );
  assert(layout.cardCount === 8, width + " 下指标卡不是 8 张：" + layout.cardCount);
  // 规范 14.2：< 1536 四列，≥ 1536（2xl）六列；八卡分别是 4+4 与 6+2。
  const cols = width >= 1536 ? 6 : 4;
  const expectedCard = Math.round((layout.colWidth - (cols - 1) * 12) / cols);
  assert(
    layout.cardWidths.length === 1 && Math.abs(layout.cardWidths[0] - expectedCard) <= 1,
    width + " 下指标卡宽度不是 " + expectedCard + "（" + cols + " 列）：" + layout.cardWidths.join("/"),
  );
  const expectedRows = cols === 6 ? [6, 2] : [4, 4];
  assert(
    layout.rowCounts.length === 2 && layout.rowCounts.every((count, i) => count === expectedRows[i]),
    width + " 下指标卡不是 " + cols + " 列（应为 " + expectedRows.join("+") + "）：" + layout.rowCounts.join(","),
  );
  // 内容块限宽（票 113）：上游列表的搜索框 searchGrow 拉满工具条，必须有 48rem 上限。
  await goto(page, "/upstreams");
  const searchWidth = await page.evaluate(() => {
    const skip = new Set(["checkbox", "radio", "hidden", "file", "range", "color"]);
    const widths = [...document.querySelectorAll("input")]
      .filter((el) => !skip.has(el.type))
      .filter((el) => {
        const box = el.getBoundingClientRect();
        return box.width > 0 && box.height > 0;
      })
      .map((el) => Math.round(el.getBoundingClientRect().width))
      .sort((a, b) => b - a);
    return widths[0] ?? 0;
  });
  assert(searchWidth > 0, width + " 下上游列表没找到任何输入框，断言无从判断");
  assert(searchWidth <= 768 + 1, width + " 下列表搜索框被拉宽到 " + searchWidth + "px（上限 48rem=768）");
  await shot(page, width + "-ultrawide");
  return "满宽 " + layout.colWidth + "px（左/右 " + layout.leftGap + "/" + layout.rightGap + "）、指标卡 " +
    layout.cardWidths[0] + "px × 8、" + cols + " 列（" + expectedRows.join("+") + "）、搜索框 " + searchWidth +
    "px、无横向滚动（视口高 " + height + "）";
}

/* 票 177（规范 6.8、14.2、14.3）：看板窄屏。
 * 修前实测（375）：分位卡是「首列 110–170px + 四列等分 + 20px 列缝」的固定网格，
 * 每列只剩 7px——8 个数字互相压字、末列被卡片右缘裁掉 24px、表头 P50..P99 挤成一团；
 * 页头窄屏动作簇没有宽度约束，主操作按内容撑到 411px，「更多操作」整颗落在视口外（x=381..427）；
 * 热力图 24 个小时列被压到 5px，小时标签在格子上叠字。
 * 判据按「读得清」写：每个数值落在自己格子里、格子容得下「样本不足」、不互相压、
 * 不出卡片内容区；页头动作都在视口内；热力图格子有可读宽度（窄屏允许卡片内横滚）。
 * 数据来自 ensureFlowSeeded 直接写进矩阵库的 10 条调用事件（成对样本 ≥ min_samples）。 */
async function assertDashboardNarrow(page, width, height, fixtures) {
  await ensureFlowSeeded(page, fixtures);
  await goto(page, "/dashboard");
  await page
    .waitForFunction(
      () =>
        document.querySelectorAll('[data-slot="metric-card-body"]').length >= 8,
      null,
      {
        timeout: 15_000,
      },
    )
    .catch(() => {});
  await page
    .waitForFunction(
      () =>
        document.querySelectorAll('[data-slot="latency-quantile"]').length ===
        8,
      null,
      {
        timeout: 15_000,
      },
    )
    .catch(() => {});
  await page.waitForTimeout(600);

  const doc = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert(
    doc.scrollWidth <= doc.clientWidth + 1,
    width + " 下整页横向溢出：" + doc.scrollWidth + " > " + doc.clientWidth,
  );

  // 1. 页头动作：时间区间与其余动作都在视口内；<md 时主操作与「更多」同处一行。
  const head = await page.evaluate(() => {
    const rect = (el) => {
      const b = el.getBoundingClientRect();
      return {
        x: Math.round(b.x),
        y: Math.round(b.y),
        w: Math.round(b.width),
        h: Math.round(b.height),
        right: Math.round(b.right),
      };
    };
    const row = document.querySelector('[data-slot="page-head-row"]');
    const buttons = [...row.querySelectorAll("button")]
      .filter((el) => el.getBoundingClientRect().width > 0)
      .map((el) => ({
        label: el.getAttribute("aria-label") || el.textContent.trim(),
        box: rect(el),
      }));
    const picker = row.querySelector('button[aria-label^="时间区间"]');
    const narrow = document.querySelector(
      '[data-slot="page-header-narrow-actions"]',
    );
    return {
      buttons,
      picker: picker
        ? {
            box: rect(picker),
            scrollW: picker.scrollWidth,
            clientW: picker.clientWidth,
          }
        : null,
      narrowVisible: narrow ? narrow.getBoundingClientRect().width > 0 : false,
      viewport: document.documentElement.clientWidth,
    };
  });
  assert(head.picker, width + " 页头缺少时间区间选择器");
  for (const button of head.buttons) {
    assert(
      button.box.x >= 0 && button.box.right <= head.viewport + 1,
      width +
        " 页头动作「" +
        button.label +
        "」出视口：x " +
        button.box.x +
        ".." +
        button.box.right +
        "（视口 " +
        head.viewport +
        "）",
    );
  }
  assert(
    head.picker.scrollW <= head.picker.clientW + 1,
    width +
      " 时间区间选择器文字溢出按钮：" +
      head.picker.scrollW +
      " > " +
      head.picker.clientW,
  );
  if (width < 768) {
    const more = head.buttons.find((button) => button.label === "更多操作");
    assert(
      head.narrowVisible && more,
      width + " 窄屏页头缺少「更多操作」入口（规范 14.2）",
    );
    assert(
      Math.abs(more.box.y - head.picker.box.y) <= 2,
      width +
        " 窄屏「更多操作」与时间区间掉成了两行：" +
        more.box.y +
        " / " +
        head.picker.box.y,
    );
  }

  // 2. 分位卡：8 个数值各自落在格子里、格子容得下「样本不足」、不压字、不出内容区。
  const card = await page.evaluate(() => {
    const rect = (el) => {
      const b = el.getBoundingClientRect();
      return {
        x: Math.round(b.x),
        y: Math.round(b.y),
        w: Math.round(b.width),
        h: Math.round(b.height),
        right: Math.round(b.right),
      };
    };
    const group = document.querySelector('[aria-label^="延迟分位横条图"]');
    if (!group) return null;
    return {
      group: rect(group),
      card: rect(group.closest('[data-slot="card"]')),
      text: group.textContent.replace(/\s+/g, " ").trim(),
      cells: [...group.querySelectorAll('[data-slot="latency-quantile"]')].map(
        (cell) => {
          const value = cell.querySelector(
            '[data-slot="latency-quantile-value"]',
          );
          const scale = cell.querySelector('[data-slot="latency-scale"]');
          return {
            box: rect(cell),
            value: value
              ? { text: value.textContent.trim(), box: rect(value) }
              : null,
            scaleHeight: scale
              ? Math.round(scale.getBoundingClientRect().height)
              : 0,
          };
        },
      ),
    };
  });
  assert(card, width + " 看板找不到延迟分位卡");
  assert(
    card.cells.length === 8,
    width + " 分位格子不是 8 个：" + card.cells.length,
  );
  for (const [index, cell] of card.cells.entries()) {
    assert(
      cell.value,
      width + " 第 " + (index + 1) + " 个分位格没有数值或「样本不足」",
    );
    assert(
      /^(\d+(\.\d+)?s|样本不足)$/.test(cell.value.text),
      width +
        " 第 " +
        (index + 1) +
        " 个分位格内容不是数值：" +
        cell.value.text,
    );
    assert(
      cell.box.w >= 48,
      width +
        " 第 " +
        (index + 1) +
        " 个分位格只有 " +
        cell.box.w +
        "px，容不下「样本不足」（需 ≥48）",
    );
    assert(
      cell.value.box.x >= cell.box.x - 1 &&
        cell.value.box.right <= cell.box.right + 1,
      width +
        " 第 " +
        (index + 1) +
        " 个分位数值跑出自己格子：" +
        cell.value.box.x +
        ".." +
        cell.value.box.right +
        " vs 格 " +
        cell.box.x +
        ".." +
        cell.box.right,
    );
    assert(
      cell.value.box.x >= card.group.x - 1 &&
        cell.value.box.right <= card.group.right + 1,
      width +
        " 第 " +
        (index + 1) +
        " 个分位数值出卡片内容区：" +
        cell.value.box.right +
        " > " +
        card.group.right,
    );
    assert(
      cell.scaleHeight > 0,
      width + " 第 " + (index + 1) + " 个分位格缺少比例尺横条",
    );
  }
  const valueRows = new Map();
  for (const cell of card.cells) {
    const key = Math.round(cell.value.box.y / 4);
    const bucket = valueRows.get(key) || [];
    bucket.push(cell.value.box);
    valueRows.set(key, bucket);
  }
  for (const [key, boxes] of valueRows) {
    boxes.sort((a, b) => a.x - b.x);
    for (let i = 1; i < boxes.length; i += 1) {
      assert(
        boxes[i - 1].right <= boxes[i].x + 1,
        width +
          " 分位数值互相压字（行 " +
          key +
          "）：" +
          boxes[i - 1].right +
          " > " +
          boxes[i].x,
      );
    }
  }
  for (const label of ["首字延迟", "请求耗时", "P50", "P75", "P95", "P99"]) {
    assert(
      card.text.includes(label),
      width + " 分位卡丢了「" + label + "」（票面要求语义不变）",
    );
  }

  // 3. 热力图：有数据时格子要读得清；<md 允许在卡片内横滚，md 起不许出现横向滚动。
  const heat = await page.evaluate(() => {
    const box = document.querySelector(
      '[role="img"][aria-label*="时段热力图"]',
    );
    if (!box) return { present: false };
    // 票 177：窄屏横滚容器由组件用 data-slot 标出，别按「父节点里第一个能滚的」猜。
    const scroller = box.closest('[data-slot="heatmap-scroll"]');
    const rows = [...box.querySelectorAll(":scope > div > div")];
    const firstRowCells = rows[0]
      ? [...rows[0].children]
          .slice(1, 4)
          .map((el) => Math.round(el.getBoundingClientRect().width))
      : [];
    const header = box.previousElementSibling;
    const headerCells = header
      ? [...header.children]
          .slice(1, 4)
          .map((el) => Math.round(el.getBoundingClientRect().width))
      : [];
    return {
      present: true,
      rowCount: rows.length,
      cellWidths: firstRowCells,
      headerWidths: headerCells,
      scrollWidth: scroller ? scroller.scrollWidth : 0,
      clientWidth: scroller ? scroller.clientWidth : 0,
    };
  });
  assert(
    heat.present,
    width + " 看板热力图没有渲染（矩阵应已播种 10 条调用事件）",
  );
  assert(
    heat.rowCount >= 2,
    width + " 热力图只剩 " + heat.rowCount + " 行（7D 应有 7 行）",
  );
  const minCell = Math.min(...heat.cellWidths, ...heat.headerWidths);
  assert(
    minCell >= 10,
    width + " 热力图格子被压到 " + minCell + "px（需 ≥10，否则小时标签叠字）",
  );
  if (width >= 768) {
    assert(
      heat.scrollWidth <= heat.clientWidth + 1,
      width +
        " 热力图在桌面档不该横滚：" +
        heat.scrollWidth +
        " > " +
        heat.clientWidth,
    );
  }

  // 4. 「查看分流」入口：<md 收在「更多操作」里，展开后必须在视口内可点。
  // 收进菜单的动作由 DropdownMenuItem 接管，角色是 menuitem（票 165 补）。
  const entry = page
    .getByRole("menuitem", { name: "查看分流" })
    .or(page.getByRole("button", { name: "查看分流" }));
  if (!(await visible(entry))) {
    const overflow = page.locator('[data-slot="page-header-overflow"]');
    assert(
      await visible(overflow),
      width + " 页头既没有「查看分流」也没有「更多操作」",
    );
    await overflow.click();
  }
  assert(await visible(entry), width + " 「查看分流」入口不可见");
  assertInViewport(
    await boxOf(entry),
    width,
    height,
    width + " 「查看分流」入口",
  );
  await page.keyboard.press("Escape");
  await closeOverlay(page);

  await shot(page, width + "-dashboard-narrow");
  return (
    "分位格 " +
    card.cells[0].box.w +
    "px/格、" +
    valueRows.size +
    " 行不压字；页头动作 " +
    head.buttons.length +
    " 个都在视口内" +
    (width < 768 ? "且同处一行" : "") +
    "；热力图 " +
    heat.rowCount +
    " 行、格子 " +
    minCell +
    "px（横滚 " +
    (heat.scrollWidth > heat.clientWidth + 1 ? "有" : "无") +
    "）；整页无横向溢出"
  );
}
async function goto(page, target) {
  const response = await page.goto(baseUrl() + target, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await settle(page, { quietMs: 350 });
  return response;
}

async function visible(locator) {
  return (await locator.count()) > 0 && (await locator.first().isVisible().catch(() => false));
}

async function boxOf(locator) {
  const box = await locator.first().boundingBox();
  if (!box) throw new MatrixError("元素没有布局盒（不可见）：" + (await locator.first().evaluate((node) => node.outerHTML.slice(0, 120)).catch(() => "")));
  return box;
}

function assertInViewport(box, width, height, label) {
  assert(box.x >= -0.5, label + " 左缘出屏：x=" + box.x);
  assert(box.y >= -0.5, label + " 上缘出屏：y=" + box.y);
  assert(box.x + box.width <= width + 0.5, label + " 右缘出屏：right=" + (box.x + box.width) + " > " + width);
  assert(box.y + box.height <= height + 0.5, label + " 下缘出屏：bottom=" + (box.y + box.height) + " > " + height);
}

async function assertClickableAtCenter(page, locator, label) {
  const box = await boxOf(locator);
  const hit = await page.evaluate(
    ({ x, y }) => {
      const node = document.elementFromPoint(x, y);
      return node ? node.outerHTML.slice(0, 160) : "";
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  );
  assert(hit.length > 0, label + " 中心点被视口裁剪，elementFromPoint 为空");
}

async function login(page) {
  await page.goto(baseUrl() + "/login", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.waitForTimeout(300);
  await page.fill("#login-username", ADMIN_CRED.user);
  await page.fill("#login-password", ADMIN_CRED.pass);
  await page.click('button[type="submit"]');
  const deadline = Date.now() + 45_000; // 冷服务器首登要加载全部懒 chunk，15s 会误报超时
  while (Date.now() < deadline) {
    if (!new URL(page.url()).pathname.startsWith("/login")) return;
    const error = await page.locator('[data-slot="login-notice"][data-tone="danger"]').first().innerText().catch(() => "");
    if (error) throw new MatrixError("登录失败：" + error);
    await page.waitForTimeout(200);
  }
  throw new MatrixError("登录超时（检查隔离站点与账号）");
}

async function seedFixtures(page) {
  const suffix = Date.now().toString(36);
  const user = {
    name: "响应式矩阵测试用户" + "·长名称用于撑开表格宽度".repeat(6) + suffix,
    username: "matrix_" + suffix,
    password: "Matrix12345!",
    // W6 ticket 21 合并后 user/agent 角色键已退役，内置角色为 admin/customer/reseller。
    role: "customer",
  };
  const created = await page.request.post(baseUrl() + "/api/v1/users", { data: user });
  if (!created.ok()) {
    throw new MatrixError("创建矩阵测试用户失败 HTTP " + created.status() + "：" + (await created.text()).slice(0, 300));
  }
  const upstreamName = "矩阵上游-" + suffix;
  // 票 123：默认指向本机死端口（UI 断言不需要上游在线）；接真实数据面时用
  // W13_MOCK_UPSTREAM_BASE_URL 指向自备的 mock upstream（原 ag-lab 探针已随 ops/ 删除），
  // AG 容器经 host.docker.internal 访问 WSL 宿主上的 mock。
  const upstreamBaseUrl = process.env.W13_MOCK_UPSTREAM_BASE_URL || "http://127.0.0.1:9";
  const upstream = await page.request.post(baseUrl() + "/api/v1/upstreams", {
    data: {
      name: upstreamName,
      base_url: upstreamBaseUrl,
      api_style: "openai_chat",
      api_key: "sk-matrix-" + suffix,
    },
  });
  if (!upstream.ok()) {
    throw new MatrixError("创建矩阵上游失败 HTTP " + upstream.status() + "：" + (await upstream.text()).slice(0, 300));
  }
  // W6 ticket 11：其余数据表的置尾/排序断言都要按 id 调管理端点（签发密钥、关用户）。
  return { userId: (await created.json()).id, userName: user.name, username: user.username, upstreamName, upstreamId: (await upstream.json()).id };
}

/* W6 ticket 11：其余数据表惰性播种——启用/关闭上游、启用/关闭连接密钥、关闭用户。
 * 长名无空格保证窄屏必然横滚；关闭行供「默认视图置尾」断言；
 * 关闭密钥名称字典序小于启用密钥（closed < open），供「显式升序排序尊重排序、不强制置尾」断言。 */
let rolloutSeeded = false;
async function ensureRolloutSeeded(page, fixtures) {
  if (rolloutSeeded) return;
  // 签发密钥会触发配置下发（apply），空库没有公开模型会 502——先保证模型表已播种。
  await ensureModelsSeeded(page, fixtures);
  const suffix = Date.now().toString(36);
  const long = "withaverylongunbreakablenameforoverflow";
  const post = async (url, data, label) => {
    const response = await page.request.post(baseUrl() + url, { data });
    if (!response.ok()) throw new MatrixError(label + "失败 HTTP " + response.status() + "：" + (await response.text()).slice(0, 300));
    return response.json();
  };
  const patch = async (url, data, label) => {
    const response = await page.request.patch(baseUrl() + url, { data });
    if (!response.ok()) throw new MatrixError(label + "失败 HTTP " + response.status() + "：" + (await response.text()).slice(0, 300));
    return response.json().catch(() => ({}));
  };
  const openUpstream = await post("/api/v1/upstreams", {
    name: "matrixrollupopen" + suffix + long,
    base_url: "http://127.0.0.1:9",
    api_style: "openai_chat",
    api_key: "sk-matrix-roll-o-" + suffix,
  }, "创建矩阵开启上游");
  const closedUpstream = await post("/api/v1/upstreams", {
    name: "matrixrollupclosed" + suffix + long,
    base_url: "http://127.0.0.1:9",
    api_style: "openai_chat",
    api_key: "sk-matrix-roll-c-" + suffix,
  }, "创建矩阵关闭上游");
  await patch("/api/v1/upstreams/" + closedUpstream.id, { enabled: false }, "关闭矩阵上游");
  const keyOpen = await post("/api/v1/users/" + fixtures.userId + "/api-keys", {
    user_id: fixtures.userId,
    name: "matrixkeyopen" + suffix + long,
  }, "创建矩阵密钥");
  const keyClosed = await post("/api/v1/users/" + fixtures.userId + "/api-keys", {
    user_id: fixtures.userId,
    name: "matrixkeyclosed" + suffix + long,
  }, "创建矩阵关闭密钥");
  await patch("/api/v1/api-keys/" + keyClosed.id + "/status", { status: "disabled" }, "关闭矩阵密钥");
  const closedUser = await post("/api/v1/users", {
    name: "矩阵关闭用户" + suffix + long,
    username: "matrixclosed_" + suffix,
    password: "Matrix12345!",
    role: "customer",
  }, "创建矩阵关闭用户");
  await patch("/api/v1/users/" + closedUser.id, { status: "disabled" }, "关闭矩阵用户");
  fixtures.rollout = {
    openUpstreamName: openUpstream.name,
    closedUpstreamName: closedUpstream.name,
    openKeyName: keyOpen.name || "matrixkeyopen" + suffix + long,
    closedKeyName: keyClosed.name || "matrixkeyclosed" + suffix + long,
    closedUsername: closedUser.name,
  };
  // 播种成功后才置位：中途失败（如造数接口超时）必须让后续调用重试，
  // 否则 fixtures 缺字段会让整条下游用例级联假失败（票 123）。
  rolloutSeeded = true;
}

/* W6 ticket 10：模型表数据惰性播种。「登记模型」入口是模型表（票 185 起为 DataTable）的空态 CTA——
 * 表格非空时消失，所以抽屉测试必须在空表下跑；模型表断言首次执行时才播种行
 * （无空格长名保证窄屏必然横滚；最后一个上游模型关闭，供「关闭行默认置尾」断言）。 */
let modelsSeeded = false;
async function ensureModelsSeeded(page, fixtures) {
  if (modelsSeeded) return;
  const wide = "matrixupstreammodel" + Date.now().toString(36) + "withaverylongunbreakablenameforoverflow";
  const makeModel = async (name, enabled) => {
    const response = await page.request.post(baseUrl() + "/api/v1/upstream-models", {
      data: { upstream_id: fixtures.upstreamId, name, model_type: "chat", enabled },
    });
    if (!response.ok()) {
      throw new MatrixError("创建矩阵上游模型失败 HTTP " + response.status() + "：" + (await response.text()).slice(0, 300));
    }
    return response.json();
  };
  const modelA = await makeModel(wide + "a", true);
  await makeModel(wide + "b", true);
  const closedModel = await makeModel(wide + "closed", false);
  // W6 ticket 11：公开模型必须 enabled（渲染器只取 enabled 公开模型，rendering.py :97），
  // 且必须挂一个成员：渲染器跳过无成员公开模型（contract invariant 1），全库只有无成员
  // 公开模型时，签发连接密钥触发的配置下发会以 APPLY_FAILED「nothing to render:
  // no public models」502 失败（矩阵 RED 轮实测）。成员随公开模型整页保存一次提交
  // （票 54 删掉了逐行挂成员的写接口）。
  const publicModel = await page.request.post(baseUrl() + "/api/v1/public-models", {
    data: {
      name: "matrixpublicmodel" + Date.now().toString(36) + "withaverylongunbreakablenameforoverflow",
      routing_mode: "failover",
      enabled: true,
      targets: [{ upstream_model_id: modelA.id, priority: 1 }],
    },
  });
  if (!publicModel.ok()) {
    throw new MatrixError("创建矩阵公开模型失败 HTTP " + publicModel.status() + "：" + (await publicModel.text()).slice(0, 300));
  }
  const publicJson = await publicModel.json();
  fixtures.upstreamModelName = wide;
  fixtures.closedUpstreamModelName = closedModel.name;
  fixtures.publicModelName = publicJson.name;
  fixtures.publicModelId = publicJson.id;
  // 成功后置位；失败必须可重试，否则 publicModelId 永远 undefined（票 123）。
  modelsSeeded = true;
}

async function openOverflow(page) {
  const trigger = page.getByRole("button", { name: "更多操作" });
  assert(await visible(trigger), "窄屏顶栏缺少「更多操作」溢出菜单入口");
  await trigger.click();
  await page.waitForTimeout(150);
}

async function closeOverlay(page) {
  // 两层 Escape：嵌套的“更多操作 → 主题”子菜单需要先关子菜单再关根菜单。
  for (let index = 0; index < 2; index += 1) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(180);
}

// W6 ticket 13 / W10 票60：通知中心专项（375）。通知只从 GET /api/v1/notifications
// 读取；这里用 page.route 返回一条确定性超长文案，再刷新应用保证不读旧查询缓存。
// 原生 title tooltip 无法进截图，所以 hover 详情断言行 title 属性全文并执行真实 hover；
// 最后点行验证跳 link、类型筛选验证按后端 type 过滤。
async function assertNotificationCenterNarrow(page) {
  const notificationPayload = {
    items: [{
      id: "matrix-notification-1",
      type: "runtime",
      title: "矩阵通知：上游渠道 glm-5.3 连接超时的超长标题用于验证标题单行省略与行尾时间不被挤压换行",
      summary: "矩阵通知正文：INTERNAL_ERROR 上游渠道连接超时，这段超长正文用于验证 375 视口下单行省略且 hover 可读完整详情，包含足够的字符让标题与正文都触发截断。",
      at_ms: Date.now(),
      link: "/logs",
    }],
    total: 1,
    total_capped: false,
    next_offset: null,
    unread_count: 1,
  };
  // 票146：面板关着只该请求 /notifications/count，列表 GET 要到点开才发。两条路分开拦，
  // 否则 count 会拿到列表信封（解析不出 unread_ids），且无法断言「关闭时不拉列表」。
  const listRequests = [];
  await page.route("**/api/v1/notifications**", async (route) => {
    if (route.request().url().includes("/api/v1/notifications/count")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ unread_count: 1, unread_ids: ["matrix-notification-1"] }),
      });
      return;
    }
    listRequests.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(notificationPayload),
    });
  });
  try {
    await goto(page, "/users");
    // 应用可能在登录后已经缓存过通知查询；刷新一次，让拦截到的信封成为首屏数据。
    await page.reload();
    await page.getByRole("button", { name: /^通知/ }).waitFor({ state: "visible", timeout: 5000 });
  } catch (error) {
    await page.unroute("**/api/v1/notifications**");
    throw error;
  }
  try {
  const bell = page.getByRole("button", { name: /^通知/ });
  assert(await visible(bell), "375 下通知按钮不可见");
  // 刷新完、面板还没开：列表一次都不该拉（票146 的「打开才拉」）。
  assert(listRequests.length === 0, "面板关闭时仍在拉通知列表：" + listRequests.join("、"));
  // 徽章数字来自 count 路由，口径与列表一致：刷新后首屏就该显示未读 1。
  assert(
    (await bell.getAttribute("aria-label")) === "通知，未读 1 条",
    "关闭状态的徽章没吃 count 的未读数：" + (await bell.getAttribute("aria-label")),
  );
  await bell.click();
  const panel = page.locator('[data-slot="notification-panel"]');
  await panel.waitFor({ state: "visible", timeout: 3000 });
  // 等开箱 zoom-in（95%→100%）动画落位再量盒，过早量会得到 320×0.95=304 的动画中间帧。
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-slot="notification-panel"]');
      return el !== null && el.getBoundingClientRect().width >= 318;
    },
    { timeout: 3000 },
  ).catch(() => {});
  const panelBox = await boxOf(panel);
  // 票09 约束 w-[min(20rem,100vw-2rem)]：375 下取 20rem 上限 320px，双边缘都在视口内。
  assert(panelBox.x >= 0 && panelBox.x + panelBox.width <= 375.5, "375 下通知面板超出视口：" + JSON.stringify(panelBox));
  assert(panelBox.width >= 318 && panelBox.width <= 344, "375 下面板未占满可用宽度（min(20rem, 100vw-2rem)）：width=" + panelBox.width);
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  assert(scrollWidth <= 375, "面板打开后页面横向溢出：scrollWidth=" + scrollWidth);

  const row = page.locator('[data-slot="notification-row"]').first();
  // 列表是点开后才请求的，所以要等它回来，不能指望面板一出现行就在。
  await row.waitFor({ state: "visible", timeout: 5000 });
  assert(listRequests.length === 1, "点开面板应当正好拉一次列表：" + listRequests.join("、"));
  assert(
    listRequests[0].includes("page_size=50"),
    "列表请求没有降到 50 条：" + listRequests[0],
  );
  assert(!listRequests[0].includes("page_size=200"), "列表请求仍是 200 条：" + listRequests[0]);
  const rowTitle = row.locator('[data-slot="notification-title"]');
  const rowTime = row.locator('[data-slot="notification-time"]');
  const rowDesc = row.locator('[data-slot="notification-desc"]');
  if (!(await visible(rowTime))) {
    const dump = await panel
      .evaluate((node) => {
        const li = node.querySelector('[data-slot="notification-row"]');
        return JSON.stringify({
          rows: node.querySelectorAll('[data-slot="notification-row"]').length,
          times: node.querySelectorAll('[data-slot="notification-time"]').length,
          firstRow: li ? li.outerHTML.slice(0, 800) : null,
        });
      })
      .catch(() => String());
    throw new MatrixError("通知行缺少 time 元素（诊断：" + dump + "）");
  }
  assert(await rowTime.getAttribute("datetime"), "time 元素缺 datetime 属性（机器可读时间）");
  const titleBox = await boxOf(rowTitle);
  const timeBox = await boxOf(rowTime);
  const rowBox = await boxOf(row);
  assert(Math.abs(timeBox.y - titleBox.y) <= 4, "时间与标题不在同一行：delta=" + (timeBox.y - titleBox.y).toFixed(1));
  assert(timeBox.x >= titleBox.x + titleBox.width - 1, "时间未在标题行尾（与标题重叠）");
  assert(timeBox.x + timeBox.width <= rowBox.x + rowBox.width + 0.5, "时间超出行右缘");
  // 正文单行省略：一行高（text-2xs 行高 16，规范 3.2）且长文案下 scrollWidth > clientWidth 证明 truncate 生效。
  const descBox = await boxOf(rowDesc);
  assert(descBox.height <= 20, "通知正文不是单行：height=" + descBox.height);
  const descTruncated = await rowDesc.evaluate((node) => node.scrollWidth > node.clientWidth);
  assert(descTruncated, "正文没有触发截断（文案不够长或未用 truncate）");
  // hover 完整详情：行 title 属性包含标题与正文全文。
  const detail = (await row.getAttribute("title")) ?? "";
  assert(detail.includes("超长标题") && detail.includes("hover 可读完整详情"), "行 hover 详情缺失或不完整：" + detail);
  await page.hover('[data-slot="notification-row"]');
  await shot(page, "375-notification-hover");

  // 类型筛选用后端 type：切到「配置」没有条目，切回「全部」恢复。
  await page.getByRole("button", { name: "配置", exact: true }).click();
  assert(await visible(page.getByText("这个分类下没有要处理的事")), "类型筛选没有按后端 type 过滤");
  await page.getByRole("button", { name: "全部", exact: true }).click();
  const firstRowButton = page.locator('[data-slot="notification-row"] button').first();
  assert(await visible(firstRowButton), "切回全部后通知行未恢复");
  // 点击行跳到后端给的 link，并关闭面板。
  await firstRowButton.click();
  await page.waitForURL("**/logs", { timeout: 5000 });
  assert(page.url().includes("/logs"), "点击通知行没有跳到 link：" + page.url());
  return "面板 " + Math.round(panelBox.width) + "px 双缘在视口内、时间行尾同高、正文单行截断、hover 详情完整、类型筛选与跳转可用";
  } finally {
    await page.unroute("**/api/v1/notifications**");
  }
}

async function assertTopbarCluster(page, width) {
  // 主题：≥md 直接入口；<md 收进“更多操作 → 主题”子菜单。
  const theme = page.getByRole("button", { name: "切换主题" });
  if (await visible(theme)) {
    await theme.click();
    assert(await visible(page.getByRole("menuitemradio", { name: /浅色/ })), "主题菜单没有浅色选项");
    await closeOverlay(page);
  } else {
    await openOverflow(page);
    const sub = page.getByRole("menuitem", { name: /主题/ }).first();
    assert(await visible(sub), "溢出菜单没有主题入口");
    await sub.click();
    const themeOption = page.getByRole("menuitemradio", { name: /浅色/ });
    if (!(await visible(themeOption))) {
      // 触屏/无 hover 环境用键盘右箭头打开子菜单。
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(200);
    }
    assert(await visible(themeOption), "溢出菜单主题子菜单没有选项");
    await closeOverlay(page);
  }

  // 通知：任何档位都必须有直接入口。
  const bell = page.getByRole("button", { name: /^通知/ });
  assert(await visible(bell), width + " 下通知按钮不可见");
  await bell.click();
  const panel = page.locator('[data-radix-popper-content-wrapper]').filter({ hasText: "通知" }).last();
  await panel.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
  assert(await visible(panel), width + " 下通知面板未打开");
  await closeOverlay(page);

  // 刷新：≥md 直接入口；<md 溢出菜单。
  let refresh = page.getByRole("button", { name: "刷新全部数据" });
  if (!(await visible(refresh))) {
    await openOverflow(page);
    refresh = page.getByRole("menuitem", { name: "刷新全部数据" });
    assert(await visible(refresh), "溢出菜单没有刷新入口");
  }
  await refresh.click();
  await page.waitForTimeout(400);
  await closeOverlay(page);

  // 用户菜单：任何档位都必须有直接入口，且退出登录可达。
  const userMenu = page.getByRole("button", { name: "用户菜单" });
  await userMenu.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  assert(await visible(userMenu), width + " 下用户菜单不可见");
  await userMenu.click();
  assert(await visible(page.getByRole("menuitem", { name: "退出登录" })), width + " 下用户菜单没有退出登录");
  await closeOverlay(page);
}

async function assertSidebar(page, width, height) {
  const main = page.locator("main").first();
  const mainBox = await boxOf(main);
  if (width < 1024) {
    assert(mainBox.width >= width - 1.5, width + " 下主内容被常驻侧栏挤压：main=" + mainBox.width + "px");
    const open = page.getByRole("button", { name: "打开导航" });
    assert(await visible(open), width + " 下缺少汉堡按钮");
    await open.click();
    // Sheet 打开动画 500ms：等落位后再量盒，避免量到 translateX 动画中的负坐标。
    await page.waitForTimeout(650);
    const sidebar = page.locator('[data-testid="app-sidebar"]:visible').first();
    assert(await visible(sidebar), width + " 下汉堡未打开侧栏");
    const sidebarBox = await boxOf(sidebar);
    assertInViewport(sidebarBox, width, height, "移动侧栏");
    const afterOpen = await boxOf(main);
    assert(Math.abs(afterOpen.width - mainBox.width) <= 1.5, width + " 下打开侧栏挤压了主内容宽度");
    await shot(page, width + "-sidebar-open");
    await closeOverlay(page);
    await page.waitForTimeout(300);
    assert(!(await visible(page.locator('[data-testid="app-sidebar"]:visible').first())), width + " 下 Esc 后侧栏未关闭");
  } else {
    assert(!(await visible(page.getByRole("button", { name: "打开导航" }))), width + " 下桌面仍显示汉堡按钮");
    const sidebar = page.locator('[data-testid="app-sidebar"]:visible').first();
    assert(await visible(sidebar), width + " 下桌面侧栏不可见");
    const expanded = await boxOf(sidebar);
    const toggle = page.getByRole("button", { name: /收起侧栏|展开侧栏/ }).first();
    assert(await visible(toggle), width + " 下缺少侧栏折叠按钮");
    await toggle.click();
    await page.waitForTimeout(350);
    const collapsed = await boxOf(sidebar);
    assert(collapsed.width < expanded.width - 100, width + " 下侧栏折叠未生效：" + expanded.width + " -> " + collapsed.width);
    await toggle.click();
    await page.waitForTimeout(350);
    await shot(page, width + "-sidebar-desktop");
  }
}

async function assertTable(page, width, height, fixtures) {
  await goto(page, "/users");
  // 列表视图展开全部用户，避免树视图默认折叠让测试行不在 DOM 视口内。
  const listView = page.getByRole("button", { name: "列表", exact: true });
  if (await visible(listView)) {
    await listView.click();
    await page.waitForTimeout(250);
  }
  const wrap = page.locator('[data-slot="table-wrap"]').first();
  await wrap.waitFor({ state: "visible", timeout: 8000 });
  const dims = await wrap.evaluate((node) => ({
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
    overflowX: getComputedStyle(node).overflowX,
  }));
  assert(dims.overflowX === "auto" || dims.overflowX === "scroll", "表格容器不是横向滚动容器");
  if (width < 1024) {
    assert(dims.scrollWidth > dims.clientWidth + 1, width + " 下表格没有横向滚动（scroll=" + dims.scrollWidth + " client=" + dims.clientWidth + "）");
  }
  const row = page.locator("tbody tr").filter({ hasText: fixtures.username }).first();
  await row.scrollIntoViewIfNeeded();
  const edit = row.getByRole("button", { name: "编辑" }).first();
  assert(await visible(edit), width + " 下测试用户行没有可点的编辑按钮");
  // 票 176：<lg 取消两端冻结——标识列随内容滚走；结构性不变量见 assertNarrowTable。
  const narrow = width < 1024 ? await assertNarrowTable(wrap, width, "用户表") : "";
  if (width >= 1024) {
    await wrap.evaluate((node) => { node.scrollLeft = 0; });
    await page.waitForTimeout(200);
    const startBox = await boxOf(edit);
    assert(startBox.x >= -0.5, width + " 下操作列左缘出屏（滚动到最左时）");
    assert(startBox.x + startBox.width <= width + 0.5, width + " 下操作列右缘出屏（冻结列失效）");
  }
  await wrap.evaluate((node) => { node.scrollLeft = node.scrollWidth; });
  await page.waitForTimeout(200);
  const endBox = await boxOf(edit);
  assert(endBox.x >= -0.5 && endBox.x + endBox.width <= width + 0.5, width + " 下操作列在横向滚动后不可达");
  await assertClickableAtCenter(page, edit, "表格操作列");
  await shot(page, width + "-table");
  return "表格 scroll/client=" + dims.scrollWidth + "/" + dims.clientWidth + "，操作列滚动到最右可达" +
    (narrow ? "，窄屏 " + narrow : "");
}

/** W6 ticket 10：模型管理两张表（上游 / 公开）的表格专项——窄屏横滚、冻结操作列可操作、
 * 操作列按钮贴近表格右边缘（≤16px）、关闭行默认置尾。复用票 09 的 table-responsive 与冻结列基建。 */
/** 票 162/166/176：<lg 工具条筛选区默认收起（规范 14.2），搜索框在折叠区里。
 * 先把工具条展开再操作，否则 fill 打在不可见元素上会超时。 */
async function openToolbarFilters(page, width) {
  if (width >= 1024) return;
  const toggle = page.locator('[data-slot="toolbar-filters-toggle"]');
  if (!(await visible(toggle))) return;
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
    await page.locator('[data-slot="toolbar-filters"]').waitFor({ state: "visible", timeout: 5000 });
  }
}

async function assertModelsTabTable(page, width, fixtures, tabKey) {
  await ensureModelsSeeded(page, fixtures);
  // W11 票82 起 /models 默认落在公开模型页签，上游模型表必须显式带 ?tab=upstream（票 123）。
  await goto(page, tabKey === "public" ? "/models?tab=public" : "/models?tab=upstream");
  const wrap = page.locator('[data-slot="table-wrap"]').first();
  await wrap.waitFor({ state: "visible", timeout: 8000 });
  const dims = await wrap.evaluate((node) => ({
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
    overflowX: getComputedStyle(node).overflowX,
  }));
  assert(dims.overflowX === "auto" || dims.overflowX === "scroll", "模型表容器不是横向滚动容器");
  assert(
    dims.scrollWidth > dims.clientWidth + 1,
    width + " 下" + (tabKey === "public" ? "公开" : "上游") + "模型表没有横向滚动（scroll=" + dims.scrollWidth + " client=" + dims.clientWidth + "）",
  );
  const modelName = tabKey === "public" ? fixtures.publicModelName : fixtures.upstreamModelName;
  if (tabKey === "public") {
    // W10 列表默认每页 25 行；公开模型里有自动注册项，播种行可能落到第 2 页。
    // 用服务端搜索把目标行拉回当前页，避免测试依赖总行数。
    await openToolbarFilters(page, width);
    await page.getByPlaceholder("搜索公开名或备注").fill(modelName);
    await page.waitForTimeout(400);
  }
  const row = page.locator("tbody tr").filter({ hasText: modelName }).first();
  await row.waitFor({ state: "visible", timeout: 8000 });
  // 表体在 table-responsive 容器内自滚动：375 下行可能整行在折叠区外，先滚入视口再量盒。
  await row.scrollIntoViewIfNeeded();
  const edit = row.getByRole("button", { name: "编辑" }).first();
  assert(await visible(edit), width + " 下" + (tabKey === "public" ? "公开" : "上游") + "模型行没有可点的编辑按钮");
  // 票 176：<lg 取消两端冻结；窄屏的结构性不变量见 assertNarrowTable。
  const narrow = width < 1024 ? await assertNarrowTable(wrap, width, tabKey === "public" ? "公开模型表" : "上游模型表") : "";
  if (width >= 1024) {
    await wrap.evaluate((node) => { node.scrollLeft = 0; });
    await page.waitForTimeout(200);
    const startBox = await boxOf(edit);
    assert(startBox.x >= -0.5 && startBox.x + startBox.width <= width + 0.5, width + " 下" + (tabKey === "public" ? "公开" : "上游") + "模型操作列滚动到最左时不可见（冻结列失效）");
  }
  await wrap.evaluate((node) => { node.scrollLeft = node.scrollWidth; });
  await page.waitForTimeout(200);
  await assertClickableAtCenter(page, edit, (tabKey === "public" ? "公开" : "上游") + "模型操作列");
  // 贴边：最后一个可交互元素的右缘与滚动容器右缘的距离 ≤16px（pr-2 = 8px 基线）；滚到最右才量（窄屏不冻结）。
  const edgeGap = await wrap.evaluate((node) => {
    const lastRow = node.querySelector("tbody tr:last-child");
    const buttons = lastRow ? Array.from(lastRow.querySelectorAll("td:last-child button")) : [];
    const last = buttons[buttons.length - 1];
    if (!last) return null;
    return node.getBoundingClientRect().right - last.getBoundingClientRect().right;
  });
  assert(edgeGap !== null, "操作列末行没有可量按钮");
  assert(edgeGap <= 16.5, width + " 下操作列最后一个按钮未贴右边缘（距容器右缘 " + Math.round(edgeGap) + "px > 16px）");
  // 关闭行默认置尾：播种的关闭模型必须排在全部启用模型之后（user story 41）。
  const order = await page.evaluate(
    ({ closed, enabledSuffix }) => {
      const rows = Array.from(document.querySelectorAll("tbody tr"));
      const index = (name) => rows.findIndex((tr) => tr.textContent.includes(name));
      return { closedIndex: index(closed), firstEnabledIndex: rows.findIndex((tr) => tr.textContent.includes(enabledSuffix)) };
    },
    { closed: fixtures.closedUpstreamModelName, enabledSuffix: fixtures.upstreamModelName },
  );
  if (tabKey !== "public") {
    assert(order.firstEnabledIndex >= 0 && order.closedIndex > order.firstEnabledIndex, "默认视图关闭模型行必须排在启用行之后（置尾失效：" + JSON.stringify(order) + "）");
  }
  await shot(page, width + "-models-" + tabKey);
  return (
    (tabKey === "public" ? "公开" : "上游") +
    "模型表 scroll/client=" + dims.scrollWidth + "/" + dims.clientWidth +
    "，操作列贴边 " + Math.round(edgeGap) + "px，滚动到最右可操作" +
    (narrow ? "，窄屏 " + narrow : "")
  );
}

/** 行序查询：在指定滚动容器内按文本找行号（找不到 = -1）。 */
async function rowIndexOf(wrap, text) {
  return wrap.evaluate((node, needle) => {
    const trs = Array.from(node.querySelectorAll("tbody tr"));
    return trs.findIndex((tr) => tr.textContent.includes(needle));
  }, text);
}

/** W6 ticket 11：其余数据表专项——窄屏横滚、冻结操作列滚动前后可点、
 * 操作列最后一个内容元素贴近滚动容器右缘（≤16px，pr-2 基线）、
 * 关闭行默认置尾（spec 提供 open/closed 行文本时）。
 * 表格无数据行（空态）时只断言容器契约并注明，播种表不受影响。 */
async function assertRolloutTable(page, width, fixtures, spec) {
  await ensureRolloutSeeded(page, fixtures);
  if (spec.seedModels) await ensureModelsSeeded(page, fixtures);
  await goto(page, spec.path);
  if (spec.listView) {
    const listView = page.getByRole("button", { name: "列表", exact: true });
    if (await visible(listView)) {
      await listView.click();
      await page.waitForTimeout(250);
    }
  }
  // 页签页把非当前页签的表格也留在 DOM 里（display:none）；只取可见的那张。
  const wrap = page.locator('[data-slot="table-wrap"]:visible').first();
  await wrap.waitFor({ state: "visible", timeout: 8000 });
  const dims = await wrap.evaluate((node) => ({
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
    overflowX: getComputedStyle(node).overflowX,
  }));
  assert(dims.overflowX === "auto" || dims.overflowX === "scroll", spec.label + "容器不是横向滚动容器");
  // 窄屏不强制横滚：装得下就没有横滚（集成后连接密钥表 768 恰好装下）。
  // 窄屏要守的是「数据列没被裁掉」，由下面的 assertNarrowTable 负责。
  // 操作列目标：优先 spec.rowText 的行，否则全表第一个操作按钮；无按钮列（价目）只锚行。
  const rows = wrap.locator("tbody tr");
  const rowLocator = spec.rowText ? rows.filter({ hasText: spec.rowText }).first() : null;
  const actionTarget = spec.actionButton
    ? (rowLocator ? rowLocator.getByRole("button", { name: spec.actionButton }).first() : wrap.getByRole("button", { name: spec.actionButton }).first())
    : rowLocator;
  const hasTarget = actionTarget && (await visible(actionTarget));
  if (!hasTarget) {
    await shot(page, width + "-rollout-" + spec.key);
    return spec.label + " 空表：容器横滚契约已验，无数据行可量冻结/贴边";
  }
  await actionTarget.scrollIntoViewIfNeeded();
  // 票 176：<lg 取消两端冻结——标识列随内容滚走、操作列只在最右可达；可见列数只作读数。
  const narrow = width < 1024
    ? await assertNarrowTable(wrap, width, spec.label)
    : "";
  if (spec.actionButton) {
    if (width >= 1024) {
      await wrap.evaluate((node) => { node.scrollLeft = 0; });
      await page.waitForTimeout(200);
      const startBox = await boxOf(actionTarget);
      assert(startBox.x >= -0.5 && startBox.x + startBox.width <= width + 0.5, width + " 下" + spec.label + "操作列滚动到最左时不可见（冻结列失效）");
    }
    await wrap.evaluate((node) => { node.scrollLeft = node.scrollWidth; });
    await page.waitForTimeout(200);
    const endBox = await boxOf(actionTarget);
    assert(endBox.x >= -0.5 && endBox.x + endBox.width <= width + 0.5, width + " 下" + spec.label + "操作列在横向滚动后不可达");
    await assertClickableAtCenter(page, actionTarget, spec.label + "操作列");
  }
  // 贴边在滚到最右后量：窄屏不冻结，操作列只在末端出现。
  await wrap.evaluate((node) => { node.scrollLeft = node.scrollWidth; });
  await page.waitForTimeout(150);
  // 贴边：末行操作单元格内最右内容的右缘与滚动容器右缘距离 ≤16px（无按钮时量任意内容元素）。
  const edgeGap = await wrap.evaluate((node) => {
    const lastRow = node.querySelector("tbody tr:last-child");
    if (!lastRow) return null;
    let maxRight = null;
    for (const el of lastRow.querySelectorAll("td:last-child *")) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && (maxRight === null || rect.right > maxRight)) maxRight = rect.right;
    }
    return maxRight === null ? null : node.getBoundingClientRect().right - maxRight;
  });
  assert(edgeGap !== null, spec.label + "末行没有可量元素");
  assert(edgeGap <= 16.5, width + " 下" + spec.label + "操作列未贴右边缘（距容器右缘 " + Math.round(edgeGap) + "px > 16px）");
  // 关闭行默认置尾（可选断言）。
  if (spec.closedRowText && spec.openRowText) {
    const openIndex = await rowIndexOf(wrap, spec.openRowText);
    const closedIndex = await rowIndexOf(wrap, spec.closedRowText);
    assert(openIndex >= 0 && closedIndex > openIndex, spec.label + "默认视图关闭行必须排在开启行之后（置尾失效：" + JSON.stringify({ openIndex, closedIndex }) + "）");
  }
  await shot(page, width + "-rollout-" + spec.key);
  return (
    spec.label + " scroll/client=" + dims.scrollWidth + "/" + dims.clientWidth +
    "，操作列贴边 " + Math.round(edgeGap) + "px" +
    (spec.actionButton ? "，操作列滚动到最右可达" : "") +
    (narrow ? "，窄屏 " + narrow : "")
  );
}

/**
 * 窄屏（<lg）表格的结构性不变量（维护者 2026-12-15 裁定；票 176 复核）。
 *
 * 「同屏可见数据列 ≥N」的口径作废：列有宽有窄是正常的，拿固定列数当门禁只会
 * 逼着实现去凑列宽。判据换成用户能不能拿到信息、能不能正常操作：
 *   1. 数据区非零：控制列与操作列合计宽度不超过容器可视宽度，容器里必须留出数据区；
 *   2. 操作可达：窄屏不冻结操作列（维护者 2026-12-16 裁定：<lg 冻结会吃掉数据区，
 *      操作列改为 lg 以上才冻结），但滚到最右后操作列必须完整落在容器内、里面有可点的控件；
 *   3. 信息有出路：被截断的单元格必须有看全貌的途径（title / 悬停看全原语）。
 * 规范 6.7：控制列（行选择、勾选）不计入数据列，可见列数只作报告里的读数。
 */
async function assertNarrowTable(wrap, width, label) {
  const probe = await wrap.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const row = node.querySelector("tbody tr");
    if (!row) return null;
    const headers = Array.from(node.querySelectorAll("thead th"));
    const measure = () =>
      Array.from(row.children).map((cell) => {
        const box = cell.getBoundingClientRect();
        const header = headers[cell.cellIndex];
        return {
          left: Math.round(box.left - rect.left),
          right: Math.round(box.right - rect.left),
          width: Math.round(box.width),
          header: (header?.textContent || "").trim(),
          // 控制列（规范 6.7）：行选择与勾选不是数据列。
          control:
            Boolean(cell.querySelector('[role="checkbox"]')) ||
            Boolean(cell.querySelector('input[type="checkbox"]')),
          // 内容被裁掉：内容宽超过单元格可视宽。
          truncated: cell.scrollWidth > cell.clientWidth + 1,
          // 看全貌的途径：title（悬停）或悬停看全原语的触发标记。
          fullText:
            Boolean(cell.getAttribute("title")) ||
            Boolean(cell.querySelector("[title]")) ||
            Boolean(cell.querySelector('[data-hover-info="trigger"]')),
          clickable: Boolean(cell.querySelector('button, a[href], [role="menuitem"]')),
        };
      });
    node.scrollLeft = 0;
    const atStart = measure();
    node.scrollLeft = node.scrollWidth;
    const atEnd = measure();
    node.scrollLeft = 0;
    return {
      container: Math.round(rect.width),
      overflow: Math.round(node.scrollWidth - node.clientWidth),
      cells: atStart,
      cellsAtEnd: atEnd,
      headers: headers.map((th) => (th.textContent || "").trim()),
      lastAtEnd: atEnd[atEnd.length - 1] || null,
    };
  });
  assert(probe !== null, label + " 没有可量的数据行");
  if (process.env.W6_MATRIX_DEBUG) console.log(label + " probe " + JSON.stringify(probe));
  // 末列是操作列；控制列（勾选）不计入数据列（规范 6.7）。
  const action = probe.cells[probe.cells.length - 1];
  const controlCells = probe.cells.filter((cell) => cell.control);
  const dataCells = probe.cells.filter((cell) => !cell.control && cell !== action);
  const widths = probe.cells
    .map((cell, index) => (probe.headers[index] || index) + " " + cell.width)
    .join("+");
  // 可见数据列只作报告读数，不作门禁（维护者 2026-12-15 裁定：可见列数口径作废）。
  const visibleData = dataCells.filter(
    (cell) => cell.left >= -0.5 && cell.right <= probe.container + 0.5,
  ).length;

  // 1. 数据区非零：控制列与操作列合计不超过容器可视宽度，容器里必须留出数据区。
  const frozenWidth = controlCells.reduce((sum, cell) => sum + cell.width, 0) + action.width;
  assert(
    frozenWidth <= probe.container + 1,
    width + " 下" + label + "控制列与操作列合计 " + frozenWidth + "px 超过容器可视宽 " +
      probe.container + "px（容器里必须留出数据区）；实测列宽 " + widths,
  );
  const dataArea = dataCells.reduce(
    (sum, cell) =>
      sum + Math.max(0, Math.min(cell.right, probe.container) - Math.max(cell.left, 0)),
    0,
  );
  assert(
    dataArea > 0,
    width + " 下" + label + "容器里没有数据区（容器 " + probe.container + "px；实测列宽 " + widths + "）",
  );

  // 2. 操作可达：窄屏不冻结操作列，滚到最右后它必须完整落在容器内，并且点得动。
  const actionAtEnd = probe.lastAtEnd;
  assert(
    actionAtEnd !== null && actionAtEnd.left >= -2 && actionAtEnd.right <= probe.container + 2,
    width + " 下" + label + "横向滚动到底后操作列不在容器内（左 " +
      (actionAtEnd ? actionAtEnd.left : "?") + " / 右 " + (actionAtEnd ? actionAtEnd.right : "?") +
      " / 容器 " + probe.container + "px）",
  );
  assert(action.clickable, width + " 下" + label + "操作列里没有可点的控件");

  // 3. 信息有出路：被截断的单元格必须能看全貌（悬停 / 触屏轻点）。
  const clipped = dataCells.filter((cell) => cell.truncated && !cell.fullText);
  assert(
    clipped.length === 0,
    width + " 下" + label + "有被截断又看不到全貌的单元格：" +
      clipped.map((cell) => cell.header).join("、"),
  );
  if (probe.overflow > 1) {
    // 不按「第一列」判冻结：表首可能还有勾选/序号列，标识列不是第 0 个单元格。
    // 判据是「滚到最右后左缘贴 0 且滚动前后位置没动」（sticky left 会一直贴 0）；
    // 只看贴 0 会误伤：溢出不多时中间某列滚到底也可能正好落在左缘（审计表 768 的分类列）。
    const pinnedNames = probe.cellsAtEnd
      .map((cell, index) => ({
        cell,
        start: probe.cells[index] || cell,
        header: probe.headers[index] || "#" + index,
      }))
      .filter(
        ({ cell, start }, index) =>
          index < probe.cellsAtEnd.length - 1 &&
          cell.left >= -0.5 &&
          cell.left <= 1.5 &&
          Math.abs(cell.left - start.left) < 2,
      )
      .map(({ cell, header }) => header + "(左缘 " + cell.left + "px)");
    assert(
      pinnedNames.length === 0,
      width + " 下" + label + "有列仍冻结在最左（滚到最右后仍贴在容器左缘：" + pinnedNames.join("、") +
        "；窄屏所有列都该随内容滚走）",
    );
    // 操作列自己的内容可能比容器还宽（640 下按钮带文字时 578px），此时只要求滚到最右后贴右缘。
    assert(
      probe.lastAtEnd.right >= probe.container - 2 && probe.lastAtEnd.right <= probe.container + 2,
      width + " 下" + label + "操作列没有贴到右缘（右缘 " + probe.lastAtEnd.right + "px / 容器 " +
        probe.container + "px）",
    );
  }
  return (
    "数据区 " + dataArea + "px · 可见数据列 " + visibleData + "/" + dataCells.length +
    "（只作读数）· 操作列可见可点"
  );
}

/** W6 ticket 11：连接密钥表显式排序尊重排序——默认视图关闭密钥置尾；
 * 点击「名称」升序后关闭密钥（字典序在前）必须排最前，不得强制置尾（user story 42）。 */
async function assertClientKeysRollout(page, width, fixtures) {
  // spec 里要读 fixtures.rollout 的播种名：必须先播种再构造 spec（对象字面量会立即求值）。
  await ensureRolloutSeeded(page, fixtures);
  await assertRolloutTable(page, width, fixtures, {
    key: "client-keys",
    path: "/client-keys",
    label: "连接密钥表",
    actionButton: "重命名",
    rowText: fixtures.rollout.openKeyName,
    openRowText: fixtures.rollout.openKeyName,
    closedRowText: fixtures.rollout.closedKeyName,
  });
  const nameTh = page.locator("th").filter({ hasText: "名称" }).first();
  // 三态图标（浏览器实证）：未排序 ArrowUpDown 常驻，点击后升序 ArrowUpNarrowWide。
  const beforeIcon = (await nameTh.locator("svg").first().getAttribute("class")) || "";
  assert(beforeIcon.includes("lucide-arrow-up-down"), "可排序列未排序必须常驻 ArrowUpDown（当前 " + beforeIcon + "）");
  // 375 下操作列是图标按钮（约 160px 宽），仍冻结在右侧；点名称表头左缘避开拦截。
  await nameTh.click({ position: { x: 5, y: 12 } });
  await page.waitForTimeout(300);
  assert((await nameTh.getAttribute("aria-sort")) === "ascending", "显式排序后名称列表头必须带 aria-sort=ascending");
  const afterIcon = (await nameTh.locator("svg").first().getAttribute("class")) || "";
  assert(afterIcon.includes("lucide-arrow-up-narrow-wide"), "升序必须显示 ArrowUpNarrowWide（当前 " + afterIcon + "）");
  const wrap2 = page.locator('[data-slot="table-wrap"]').first();
  const closedIndex = await rowIndexOf(wrap2, fixtures.rollout.closedKeyName);
  const openIndex = await rowIndexOf(wrap2, fixtures.rollout.openKeyName);
  assert(openIndex >= 0 && closedIndex >= 0 && closedIndex < openIndex, "显式按名称升序排序后必须尊重排序，关闭密钥（字典序在前）不得强制置尾：" + JSON.stringify({ closedIndex, openIndex }));
  await shot(page, width + "-rollout-client-keys-sorted");
  return "默认视图关闭密钥置尾；名称升序后关闭密钥回到字典序位置（尊重排序），三态图标随点击切换";
}

/**
 * 2026-12-16 列定义统一回归：页面列一律写 TableColumn 之后，DataTable 给列挂的 accessor 必须是
 * 标量（sortValue）。返回整行对象会让该列退出 TanStack 全局筛选（搜索框变成死控件），也会让
 * 字符串列首次点击排序变成降序。这两条在真实浏览器里钉住：用户树视图的客户端筛选与首次排序方向。
 * 只在 ≥1024 断言：更窄的档位工具条会把筛选收进「筛选（N）」开关，输入框不在首屏。
 */
async function assertUsersClientFilter(page, width, fixtures) {
  await ensureRolloutSeeded(page, fixtures);
  await goto(page, "/users");
  const input = page.getByPlaceholder("筛选用户名称 / 登录帐户");
  if (!(await visible(input))) {
    const tree = page.getByRole("button", { name: /树/ });
    if (await visible(tree)) await tree.click();
  }
  await input.waitFor({ state: "visible", timeout: 10_000 });
  const body = page.locator('[data-testid="data-table-body"]');
  const before = await body.locator("tr").count();
  assert(before > 1, width + " 用户树视图行数不足，无法验证筛选（" + before + " 行）");
  const keyword = fixtures.rollout.closedUsername;
  await input.fill(keyword);
  await page.waitForTimeout(300);
  const after = await body.locator("tr").count();
  assert(
    after >= 1 && after < before,
    width + " 客户端筛选没有按列值过滤：输入 " + keyword + " 前后行数 " + before + " → " + after,
  );
  const firstRow = await body.locator("tr").first().innerText();
  assert(
    firstRow.includes(keyword),
    width + " 筛选后首行不含关键词 " + keyword + "：" + firstRow.slice(0, 120),
  );
  await input.fill("");
  await page.waitForTimeout(300);
  const restored = await body.locator("tr").count();
  assert(restored === before, width + " 清空筛选后行数没有恢复：" + before + " → " + restored);
  // 首次点击字符串列必须是升序：accessor 返回整行对象时 TanStack 的 getAutoSortDir 会判成降序。
  // 用 DOM 派发点击：表头可能被尾部冻结的操作列表头盖住，命中测试不在这条用例的验证范围里。
  const header = page.locator("th", { hasText: "用户名称" }).first();
  await header.evaluate((node) => node.click());
  await page.waitForTimeout(300);
  const ariaSort = await page.locator("th", { hasText: "用户名称" }).first().getAttribute("aria-sort");
  assert(
    ariaSort === "ascending",
    width + " 用户名称列首次点击必须是升序（aria-sort=ascending），实际 " + ariaSort,
  );
  return "客户端筛选按列值过滤（" + before + " → " + after + " 行，清空恢复），用户名称首次点击升序";
}

/** W6 ticket 11：用户表列表视图——关闭用户置尾（树视图不参与置尾，由源码契约钉住）。 */
async function assertUsersRollout(page, width, fixtures) {
  await ensureRolloutSeeded(page, fixtures);
  return assertRolloutTable(page, width, fixtures, {
    key: "users",
    path: "/users",
    label: "用户表（列表视图）",
    actionButton: "编辑",
    rowText: fixtures.rollout.closedUsername,
    openRowText: fixtures.userName,
    closedRowText: fixtures.rollout.closedUsername,
    listView: true,
  });
}

/** W6 ticket 11：日志页服务端排序表头三态图标——未排序常驻 ArrowUpDown，
 * 点击后升序 ArrowUpNarrowWide；按钮可访问名保持「按词元排序」不被图标标签污染。
 * 矩阵站点只起用户平台 API（无 relay 流量），空态不渲染表格：此时三态图标契约
 * 由 check-ui-foundation 的 SortHeader SSR 断言覆盖，这里只验页面可达不崩。 */
async function assertLogsRollout(page, width, fixtures) {
  await goto(page, "/logs");
  const tokensBtn = page.getByRole("button", { name: "按词元排序", exact: true }).first();
  if (!(await visible(tokensBtn))) {
    await shot(page, width + "-rollout-logs");
    return "日志空态（矩阵站点无 relay 流量不渲染表格）：三态图标契约由 SSR 门禁覆盖";
  }
  const unsortedIcon = (await tokensBtn.locator("svg").first().getAttribute("class")) || "";
  assert(unsortedIcon.includes("lucide-arrow-up-down"), "未排序的日志排序列必须常驻 ArrowUpDown（当前 " + unsortedIcon + "）");
  await tokensBtn.click();
  await page.waitForTimeout(400);
  const ascBtn = page.getByRole("button", { name: "按词元排序", exact: true }).first();
  assert(await visible(ascBtn), "点击后「按词元排序」按钮可访问名被图标 aria-label 污染（必须 aria-hidden）");
  const ascIcon = (await ascBtn.locator("svg").first().getAttribute("class")) || "";
  assert(ascIcon.includes("lucide-arrow-up-narrow-wide"), "升序必须显示 ArrowUpNarrowWide（当前 " + ascIcon + "）");
  await shot(page, width + "-rollout-logs");
  return "未排序 ArrowUpDown 常驻、点击后升序图标切换、按钮可访问名不变";
}

async function assertDialog(page, width, height) {
  await goto(page, "/users");
  const create = page.getByRole("button", { name: "新建用户" }).first();
  assert(await visible(create), width + " 下缺少新建用户按钮");
  await create.click();
  const dialog = page.getByRole("dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(320);
  const box = await boxOf(dialog);
  assertInViewport(box, width, height, "弹窗");
  assert(box.width <= width - 16, width + " 下弹窗宽度未留出视口边距：" + box.width);
  const layout = await dialog.evaluate((node) => {
    const body = node.querySelector('[data-slot="dialog-body"]');
    const footer = node.querySelector('[data-slot="dialog-footer"]');
    const style = body ? getComputedStyle(body) : null;
    return {
      hasBody: body !== null,
      overflowY: style ? style.overflowY : "",
      maxHeight: style ? style.maxHeight : "",
      scrollHeight: body ? body.scrollHeight : 0,
      clientHeight: body ? body.clientHeight : 0,
      footerGap: footer ? getComputedStyle(footer).rowGap : "",
      footerDirection: footer ? getComputedStyle(footer).flexDirection : "",
    };
  });
  assert(layout.hasBody, width + " 下弹窗缺少 [data-slot=dialog-body] 滚动区");
  assert(layout.overflowY === "auto" || layout.overflowY === "scroll", width + " 下弹窗内容区不可滚（dialog-body overflow-y=" + layout.overflowY + "）");
  if (width < 640) {
    assert(layout.footerDirection.startsWith("column"), width + " 下弹窗 footer 未竖排");
    assert(Number.parseFloat(layout.footerGap || "0") >= 8, width + " 下弹窗 footer 竖排无 8px 间距");
  }
  await shot(page, width + "-dialog");
  await closeOverlay(page);
  await page.waitForTimeout(250);
  return "弹窗 " + Math.round(box.width) + "×" + Math.round(box.height) + "，dialog-body overflow-y=" + layout.overflowY;
}

async function assertShortViewportDialog(page) {
  // 本用例临时把视口压到 375×400；必须恢复，否则后面的 375 用例（抽屉/表格）
  // 都在 400px 高视口里跑，表格区被挤成 0 高，看起来像产品缺陷（票 123）。
  const restore = page.viewportSize() ?? { width: 375, height: 667 };
  try {
    await page.setViewportSize({ width: 375, height: 400 });
    await goto(page, "/users");
    await page.getByRole("button", { name: "新建用户" }).first().click();
    const dialog = page.getByRole("dialog").first();
    await dialog.waitFor({ state: "visible", timeout: 5000 });
    await page.waitForTimeout(320);
    const box = await boxOf(dialog);
    assertInViewport(box, 375, 400, "375×400 弹窗");
    const layout = await dialog.evaluate((node) => {
      const body = node.querySelector('[data-slot="dialog-body"]');
      if (!body) return { hasBody: false, overflowY: "", scrollHeight: 0, clientHeight: 0 };
      return {
        hasBody: true,
        overflowY: getComputedStyle(body).overflowY,
        scrollHeight: body.scrollHeight,
        clientHeight: body.clientHeight,
      };
    });
    assert(layout.hasBody, "短视口弹窗缺少 [data-slot=dialog-body] 滚动区");
    assert(layout.overflowY === "auto" || layout.overflowY === "scroll", "短视口弹窗不可滚");
    assert(layout.scrollHeight > layout.clientHeight + 1, "短视口弹窗内容超过高度却没有滚动区");
    await shot(page, "375x400-dialog-short");
    await closeOverlay(page);
    return "375×400 弹窗高 " + Math.round(box.height) + "，可滚（" + layout.scrollHeight + " > " + layout.clientHeight + "）";
  } finally {
    await page.setViewportSize(restore);
  }
}

async function assertDrawer(page, width, height) {
  // W11 票82 起 /models 默认落在公开模型页签，抽屉入口在「上游模型」页签（票 123）。
  await goto(page, "/models?tab=upstream");
  // 「登记上游模型」是页头主操作：表里有行（ticket 10 播种后）时也可走行内「编辑」，
  // 打开的是同一个 UpstreamModelDrawer，响应式断言等价。
  const create = page.getByRole("button", { name: "登记上游模型" }).first();
  let open = create;
  if (!(await visible(create))) {
    open = page.locator("tbody tr").first().getByRole("button", { name: "编辑" }).first();
    assert(await visible(open), width + " 下缺少登记模型入口或行内编辑入口（无法打开模型抽屉）");
  }
  await open.click();
  const drawer = page.locator('[data-slot="upstream-model-drawer"]');
  await drawer.waitFor({ state: "visible", timeout: 5000 });
  // 抽屉打开动画 500ms；动画中 rect 可能仍在视口外（正是 P0-3 的观感），落位后再断言。
  await page.waitForTimeout(650);
  const box = await boxOf(drawer);
  assert(box.x >= -0.5, width + " 下抽屉左侧出屏：x=" + box.x);
  assert(box.x + box.width <= width + 0.5, width + " 下抽屉右侧出屏：right=" + (box.x + box.width) + " > " + width);
  assert(box.width <= width, width + " 下抽屉宽度超过视口");
  if (width < 640) {
    assert(Math.abs(box.width - width) <= 1.5, width + " 下抽屉不是全宽：" + box.width);
  }
  const scroll = await drawer.evaluate((node) => {
    const candidates = [node, ...node.querySelectorAll("*")];
    const target = candidates.find((item) => {
      const style = getComputedStyle(item);
      return style.overflowY === "auto" || style.overflowY === "scroll";
    });
    return target
      ? { ok: true, scrollHeight: target.scrollHeight, clientHeight: target.clientHeight }
      : { ok: false };
  });
  assert(scroll.ok, width + " 下上游模型抽屉内容区没有可滚容器");
  if (width < 640) {
    assert(scroll.scrollHeight > scroll.clientHeight + 1, width + " 下窄屏抽屉内容溢出却不可滚");
  }
  await shot(page, width + "-upstream-drawer");
  await closeOverlay(page);
  await page.waitForTimeout(300);
  return "抽屉 " + Math.round(box.width) + "px（视口 " + width + "），内容区 overflow-y-auto（" + scroll.scrollHeight + "/" + scroll.clientHeight + "）";
}

/* W6 ticket 14：公开模型编辑页专项——紧凑布局（基本信息三列/策略三横卡/贴底常驻保存栏）、
 * 只读摘要折叠不占主编辑区、成员编排左6右6容器与内部滚动、脏标记变脏布局零位移、
 * 窄屏（375/768）堆叠且保存入口可见。
 * 变脏断言改备注字段：页头 h1 随名称变化，改名称会引入与脏标记无关的布局噪声。 */
async function assertPublicModelEdit(page, width, fixtures) {
  await ensureModelsSeeded(page, fixtures);
  assert(fixtures.publicModelId, "矩阵公开模型缺 id（publicModelId 未播种）");
  await goto(page, "/models/public/" + fixtures.publicModelId);
  await page.locator('[data-slot="public-model-page"]').waitFor({ state: "visible", timeout: 8000 });

  // 1. 保存/状态/未保存数量固定页头：不滚动即可见（sticky 页头挂在 main 滚动上下文）。
  const saveBar = page.locator('[data-slot="save-bar"]');
  assert(await visible(saveBar), width + " 下贴底保存栏（save-bar）不可见");
  const saveBtn = saveBar.getByRole("button", { name: "保存" }).first();
  assert(await visible(saveBtn), width + " 下贴底保存栏里的保存按钮不可见");
  const saveBox = await boxOf(saveBtn);
  const height = (VIEWPORTS.find((item) => item.width === width) || { height: 900 }).height;
  assertInViewport(saveBox, width, height, "贴底保存栏的保存按钮");

  // 2. 基本信息三列（≥md 同排；375 单列堆叠）与策略三张横向卡片。
  const nameBox = await boxOf(page.locator('[data-slot="field-name"]'));
  const noteBox = await boxOf(page.locator('[data-slot="field-note"]'));
  const enabledBox = await boxOf(page.locator('[data-slot="field-enabled"]'));
  const cards = page.locator('[data-slot="strategy-card"]');
  assert((await cards.count()) === 3, "策略卡必须恰好三张，实际 " + (await cards.count()));
  const cardBoxes = [await boxOf(cards.nth(0)), await boxOf(cards.nth(1)), await boxOf(cards.nth(2))];
  if (width >= 768) {
    assert(
      Math.abs(nameBox.y - noteBox.y) < 2 && Math.abs(nameBox.y - enabledBox.y) < 2,
      width + " 下基本信息不是三列（名称/备注/启用不同排）",
    );
    assert(
      Math.abs(cardBoxes[0].y - cardBoxes[1].y) < 2 && Math.abs(cardBoxes[0].y - cardBoxes[2].y) < 2,
      width + " 下策略不是三张横向卡片",
    );
  } else {
    assert(enabledBox.y > nameBox.y + 8, width + " 下基本信息未堆叠成单列");
    assert(cardBoxes[1].y > cardBoxes[0].y + 8, width + " 下策略卡未堆叠");
  }

  // 3. 成员编排容器：桌面左6右6，窄屏上下堆叠；两栏各自内部滚动且列头固定在滚动区外。
  const boardLeft = page.locator('[data-slot="member-board-left"]');
  const boardRight = page.locator('[data-slot="member-board-right"]');
  const leftBox = await boxOf(boardLeft);
  const rightBox = await boxOf(boardRight);
  if (width >= 1024) {
    assert(
      Math.abs(leftBox.y - rightBox.y) < 2 && rightBox.x >= leftBox.x + leftBox.width - 2,
      width + " 下成员编排不是左右两栏（左6右6）",
    );
  } else {
    assert(rightBox.y >= leftBox.y + leftBox.height - 2, width + " 下成员编排两栏未上下堆叠");
  }
  const columns = await page.evaluate(() => {
    const measure = (slot) => {
      const head = document.querySelector('[data-slot="member-column-head"][data-column="' + slot + '"]');
      const scroll = head && head.parentElement ? head.parentElement.querySelector('[data-slot="member-scroll"]') : null;
      if (!head || !scroll) return null;
      const headBox = head.getBoundingClientRect();
      const scrollBox = scroll.getBoundingClientRect();
      const style = getComputedStyle(scroll);
      return {
        headBottom: headBox.bottom,
        scrollTop: scrollBox.top,
        scrollHeight: scrollBox.height,
        overflowY: style.overflowY,
        maxHeightRaw: style.maxHeight,
        viewportH: window.innerHeight,
      };
    };
    return { left: measure("left"), right: measure("right") };
  });
  for (const key of ["left", "right"]) {
    const column = columns[key];
    assert(column !== null, key + " 栏缺少列头或滚动容器（member-column-head/member-scroll）");
    assert(column.overflowY === "auto" || column.overflowY === "scroll", key + " 栏不是内部滚动容器");
    const cap = Math.min(column.viewportH * 0.6, 560);
    assert(column.scrollHeight <= cap + 1, key + " 栏滚动区高 " + Math.round(column.scrollHeight) + "px 超过 min(60vh,560px)=" + Math.round(cap) + "px");
    assert(column.headBottom <= column.scrollTop + 2, key + " 栏列头未固定在滚动区上方（滚动会带走列头）");
  }

  // 4. 只读摘要折叠：默认收起不占主编辑区，展开后内容可见。
  const summary = page.locator('[data-slot="readonly-summary"]');
  assert(await visible(summary), width + " 下只读摘要折叠容器不可见");
  assert(!(await summary.evaluate((node) => node.hasAttribute("open"))), "只读摘要默认应折叠（不占主编辑区）");
  await summary.locator("summary").click();
  await page.waitForTimeout(150);
  assert(await summary.locator('[data-slot="public-model-summary"]').isVisible(), "只读摘要展开后内容不可见");
  await summary.locator("summary").click();
  await page.waitForTimeout(150);

  // 5. 硬验收：变脏前后字段位置/尺寸逐像素不变。滚动容器是 main（window.scrollY 恒 0），
  //    量测前后都把 main.scrollTop 归零，让视口坐标可直接比较（排除 fill 自动滚动的噪声）。
  //    量三组：变脏字段自身（宽度/高度/位置）、其后策略卡区、更后的成员编排区。
  const rectsOf = () =>
    page.evaluate(() => {
      // 用内容坐标（视口坐标 + 全部滚动祖先的滚动量）比较：main 与页面内层滚动区
      // （public-model-page 的 min-h-0 flex-1 overflow-y-auto）都可能因 fill 聚焦而滚动，
      // 只看视口坐标会把滚动误判成布局位移（票 123）。
      const rect = (slot) => {
        const node = document.querySelector('[data-slot="' + slot + '"]');
        const box = node.getBoundingClientRect();
        let dx = window.scrollX;
        let dy = window.scrollY;
        for (let el = node.parentElement; el; el = el.parentElement) {
          dx += el.scrollLeft || 0;
          dy += el.scrollTop || 0;
        }
        return { x: box.x + dx, y: box.y + dy, w: box.width, h: box.height };
      };
      return { note: rect("field-note"), strategy: rect("strategy-cards"), board: rect("member-board-grid") };
    });
  // 页面开了平滑滚动时，scrollTop=0 会动画过渡，量测会落在途中（票 123 的假位移）。
  const scrollMainTop = () =>
    page.evaluate(() => {
      const main = document.querySelector("main");
      if (!main) return;
      const previous = main.style.scrollBehavior;
      main.style.scrollBehavior = "auto";
      main.scrollTop = 0;
      main.style.scrollBehavior = previous;
    });
  await scrollMainTop();
  await page.waitForTimeout(150);
  const before = await rectsOf();
  await page.getByLabel("备注", { exact: true }).fill("矩阵脏标记断言");
  await page.waitForTimeout(300);
  await scrollMainTop();
  await page.waitForTimeout(150);
  const after = await rectsOf();
  const slotAbsolute = await page.evaluate(() => {
    const marker = document.querySelector('[data-slot="dirty-marker"]');
    return marker ? getComputedStyle(marker).position : "missing";
  });
  assert(slotAbsolute === "absolute", "脏标记槽不是绝对定位（position=" + slotAbsolute + "，会参与布局推挤）");
  const diff = (label, left, right) =>
    JSON.stringify(left) === JSON.stringify(right) ? "" : label + " " + JSON.stringify(left) + " → " + JSON.stringify(right) + "；";
  const shifts = diff("备注字段", before.note, after.note) + diff("策略卡区", before.strategy, after.strategy) + diff("成员编排区", before.board, after.board);
  assert(shifts === "", width + " 变脏后布局位移：" + shifts.trim());
  await shot(page, width + "-public-edit-dirty");

  // 6. 撤销按钮在字段固定操作槽：点击撤销备注原值且标记消失（data-dirty 在内层 dirty-field 上）。
  const reset = page.getByRole("button", { name: "撤销备注" });
  assert(await visible(reset), width + " 下备注字段缺少撤销按钮");
  await reset.click();
  await page.waitForTimeout(250);
  assert((await page.getByLabel("备注", { exact: true }).inputValue()) === "", "撤销备注后输入值未复原");
  const noteDirtyField = page.locator('[data-slot="field-note"] [data-slot="dirty-field"]');
  assert((await noteDirtyField.getAttribute("data-dirty")) === "false", "撤销后脏标记未清除");
  await shot(page, width + "-public-edit");
  return "保存入口可见 " + Math.round(saveBox.y) + "px，变脏零位移（字段/策略区/成员区逐像素一致），撤销入口可用";
}

/* W6 ticket 14：公开模型保存与错误回滚回归（1536 一次）——
 * 先拦截 PATCH 返回 500：表单值与脏标记必须保留、内联错误可见；
 * 解除拦截后走一次真保存：脏标记清零、服务端名称更新（ticket 12 单 PATCH 契约）。 */
async function assertPublicModelSaveRollback(page, fixtures) {
  await ensureModelsSeeded(page, fixtures);
  await goto(page, "/models/public/" + fixtures.publicModelId);
  await page.locator('[data-slot="public-model-page"]').waitFor({ state: "visible", timeout: 8000 });
  const saveBtn = page.locator('[data-slot="save-bar"]').getByRole("button", { name: "保存" }).first();

  await page.route(/\/api\/v1\/public-models\/[^/]+$/, (route) => {
    if (route.request().method() === "PATCH") {
      void route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ code: "INTERNAL_ERROR", message: "矩阵模拟保存失败", request_id: "matrix" }),
      });
    } else {
      void route.continue();
    }
  });
  await page.getByLabel("备注", { exact: true }).fill("矩阵回滚回归");
  await saveBtn.click();
  await page.getByRole("alert").filter({ hasText: "这次没有生效" }).first().waitFor({ state: "visible", timeout: 8000 });
  assert((await page.getByLabel("备注", { exact: true }).inputValue()) === "矩阵回滚回归", "保存失败后备注输入被清空（回滚契约破坏）");
  const noteDirtyField = page.locator('[data-slot="field-note"] [data-slot="dirty-field"]');
  assert((await noteDirtyField.getAttribute("data-dirty")) === "true", "保存失败后脏标记丢失");
  await page.unroute(/\/api\/v1\/public-models\/[^/]+$/);

  await page.getByRole("button", { name: "撤销备注" }).click();
  const unique = "矩阵公开模型改名" + Date.now().toString(36);
  // 必填字段标签会跟一个「*」（field.tsx RequiredMark），exact:true 匹配不到。
  await page.getByLabel(/^名称/).fill(unique);
  await saveBtn.click();
  const nameDirtyField = page.locator('[data-slot="field-name"] [data-slot="dirty-field"]');
  await page.waitForFunction(
    () => document.querySelector('[data-slot="field-name"] [data-slot="dirty-field"]')?.getAttribute("data-dirty") === "false",
    { timeout: 10_000 },
  ).catch(() => {});
  assert(
    (await nameDirtyField.getAttribute("data-dirty")) === "false",
    "保存成功后脏标记未清零（保存失败或响应未回填 baseline）",
  );
  const listed = await (await page.request.get(baseUrl() + "/api/v1/public-models")).json();
  // 列表端点返回裸数组（routers_models.list_public_models -> list[dict]），兼容 {items} 形状。
  const savedNames = (Array.isArray(listed) ? listed : listed.items ?? []).map((item) => item.name);
  assert(
    savedNames.includes(unique),
    "保存后服务端名称未更新（单 PATCH 未生效）",
  );
  await shot(page, "1536-public-edit-saved");
  return "500 拦截：错误内联+值/脏标记保留；解除后真保存：脏清零+服务端已更新";
}

/* W6 ticket 17：分流图播种——矩阵站点没有 relay 流量，直接向隔离 SQLite 写
 * usage/charge 行（与 api/tests/integration/test_reports_flow_focus.py 同一張
 * 路径表），让分流图有确定性的 9 节点闭包可供搜索断言。 */
let flowSeeded = false;
async function ensureFlowSeeded(page, fixtures) {
  if (flowSeeded) return;
  void fixtures;
  const serverDirs = [path.join(OUT, "server"), path.join(path.dirname(OUT), "server")];
  const serverDir = serverDirs.find((dir) => fs.existsSync(dir));
  if (!serverDir) throw new MatrixError("分流播种找不到隔离站点 server 目录");
  const databaseName = fs.existsSync(path.join(serverDir, "matrix.db"))
    ? "matrix.db"
    : fs.readdirSync(serverDir).find((name) => name.endsWith(".sqlite"));
  if (!databaseName) throw new MatrixError("分流播种找不到隔离站点 SQLite 数据库");
  const databaseFile = path.join(serverDir, databaseName).replace(/\\/g, "/");
  const script = path.join(OUT, "seed-flow-events.py");
  fs.writeFileSync(
    script,
    [
      "import sys, time",
      "from sqlalchemy import create_engine",
      "from sqlalchemy.orm import sessionmaker",
      "from l04_repo.orm import GatewayUsageEventORM, UserORM",
      "",
      'engine = create_engine("sqlite:///" + sys.argv[1])',
      "Session = sessionmaker(bind=engine, future=True)",
      "now = int(time.time() * 1000)",
      'USERS = [("usr_mflow_a", "流甲"), ("usr_mflow_b", "流乙"), ("usr_mflow_c", "流丙")]',
      "PATHS = [",
      '    ("usr_mflow_a", "matrixflow公开甲", "matrixflow上游A", "matrixflow渠道X"),',
      '    ("usr_mflow_a", "matrixflow公开甲", "matrixflow上游B", "matrixflow渠道Y"),',
      '    ("usr_mflow_b", "matrixflow公开甲", "matrixflow上游A", "matrixflow渠道Y"),',
      '    ("usr_mflow_c", "matrixflow公开甲", "matrixflow上游A", "matrixflow渠道X"),',
      '    ("usr_mflow_b", "matrixflow公开乙", "matrixflow上游A", "matrixflow渠道X"),',
      '    ("usr_mflow_c", "matrixflow公开乙", "matrixflow上游B", "matrixflow渠道X"),',
      '    ("usr_mflow_c", "matrixflow公开丙", "matrixflow上游A", "matrixflow渠道X"),',
      '    ("usr_mflow_a", "matrixflow公开乙", "matrixflow上游A", "matrixflow渠道Y"),',
      '    ("usr_mflow_b", "matrixflow公开丙", "matrixflow上游B", "matrixflow渠道Y"),',
      '    ("usr_mflow_a", "matrixflow公开丙", "matrixflow上游B", "matrixflow渠道X"),',
      "]",
      "with Session() as session:",
      '    if session.get(GatewayUsageEventORM, "evt_mflow_0") is not None:',
      '        print("already")',
      "        raise SystemExit(0)",
      "    for user_id, name in USERS:",
      "        if session.get(UserORM, user_id) is None:",
      "            session.add(UserORM(id=user_id, name=name, balance_micro=0, created_at_ms=now))",
      "    for index, (user_id, public_model, upstream_model, channel) in enumerate(PATHS):",
      "        at = now - 3_600_000 * (index + 1)",
      '        event_id = "evt_mflow_%d" % index',
      "        session.add(GatewayUsageEventORM(",
      "            event_id=event_id,",
      "            started_at_ms=at,",
      "            completed_at_ms=at + 1000,",
      "            duration_ms=1000,",
      "            time_to_first_token_ms=100,",
      "            http_status=200,",
      "            public_model=public_model,",
      "            upstream_model=upstream_model,",
      "            upstream_name=channel,",
      "            charge_user_id=user_id,",
      "            input_tokens=10,",
      "            output_tokens=5,",
      "            total_tokens=15,",
      '            cost_status="ok",',
      "            cost_amount_micro=1000,",
      '            cost_currency="USD",',
      '            charge_status="ok",',
      "            charge_amount_micro=1000,",
      '            charge_currency="USD",',
      "        ))",
      "    session.commit()",
      'print("seeded")',
      "",
    ].join("\n"),
  );
  const python = pythonExecutable(API_ROOT, "W6_PYTHON");
  const result = spawnSync(python, [script, databaseFile], {
    encoding: "utf8",
    env: isolatedChildEnv(serverDir, { PYTHONPATH: path.join(API_ROOT, "src") }),
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new MatrixError("分流播种失败：" + (result.stderr || result.stdout || "").slice(0, 400));
  }
  flowSeeded = true;
}

/* W6 ticket 17：分流搜索专项——页头入口、无独立请求链路面板、无「已隐藏」芯片块、
 * 隐藏阶段卡片高度稳定、阶段轴在右/搜索在左（窄屏堆叠）、搜索高亮链路计数、
 * 仅显示链路、清除恢复全图。期望计数来自上方播种的 10 条路径（确定性）。 */
async function assertFlowSearch(page, width, fixtures) {
  await ensureFlowSeeded(page, fixtures);
  await goto(page, "/dashboard");
  // 1. 看板不再有独立「请求链路」面板；「查看分流」入口移到页头仍可达。
  assert((await page.getByText("请求链路", { exact: true }).count()) === 0, "看板仍渲染独立请求链路面板");
  const entry = page
    .getByRole("menuitem", { name: "查看分流" })
    .or(page.getByRole("button", { name: "查看分流" }));
  // 票 165（规范 14.2）：<md 页头只留主操作，其余动作收进「更多操作」菜单；菜单项
  // 由 DropdownMenuItem 接管（角色 menuitem），点完菜单关闭、页面不再留在 aria-hidden。
  // 这里断言的是入口可达，不是字面常显——先从菜单里展开再点。
  if (!(await visible(entry))) {
    const overflow = page.locator('[data-slot="page-header-overflow"]');
    assert(await visible(overflow), width + " 页头缺少「查看分流」入口，也没有「更多操作」菜单");
    await overflow.click();
  }
  assert(await visible(entry), width + " 页头缺少「查看分流」入口");
  await entry.click();
  const canvas = page.locator('[role="img"][aria-label*="桑基"]');
  await canvas.waitFor({ state: "visible", timeout: 10_000 });
  await page.waitForTimeout(700);

  // 2. 无「已隐藏」芯片块；阶段轴在右（≥lg）/堆叠在画布下（<lg），搜索在左。
  assert((await page.getByText("已隐藏：", { exact: true }).count()) === 0, "「已隐藏」芯片块仍存在");
  const search = page.locator('[data-slot="flow-search-input"]');
  const axis = page.locator('[data-slot="flow-stage-axis"]');
  assert(await visible(search), width + " 分流搜索框不可见");
  assert(await visible(axis), width + " 分流阶段轴不可见");
  const searchBox = await boxOf(search);
  const axisBox = await boxOf(axis);
  const canvasBox = await boxOf(canvas);
  if (width >= 1024) {
    assert(searchBox.x < canvasBox.x + 2, width + " 搜索框不在画布左上（轴右搜索左）");
    assert(axisBox.x >= canvasBox.x + canvasBox.width - 1, width + " 阶段轴不在画布右侧");
  } else {
    assert(axisBox.y >= canvasBox.y + canvasBox.height - 1, width + " 窄屏阶段轴未堆叠在画布下方");
    assert(searchBox.y <= canvasBox.y, width + " 窄屏搜索框不在画布上方");
  }

  // 3. 高度稳定：隐藏一个阶段前后，趋势卡片高度不变（芯片块已删，W5 跳动源）。
  const trendCard = page.locator('[data-slot="card"]').filter({ hasText: "用量趋势" }).first();
  const cardHeight = async () => (await boxOf(trendCard)).height;
  await page.waitForTimeout(300);
  const heightBefore = await cardHeight();
  await axis.getByRole("button", { name: "公开模型" }).click();
  await page.waitForTimeout(1_200);
  const heightAfter = await cardHeight();
  assert(Math.abs(heightAfter - heightBefore) <= 1, width + " 隐藏阶段后卡片高度跳动：" + heightBefore + " → " + heightAfter);
  assert((await page.getByText("已隐藏：", { exact: true }).count()) === 0, width + " 隐藏后出现「已隐藏」芯片块");
  await axis.getByRole("button", { name: "公开模型" }).click();
  await page.waitForTimeout(900);

  // 4. 搜索高亮：命中 1（公开甲），闭包 = 3 用户 + key + 上游A/B + 渠道X/Y。
  await search.fill("公开甲");
  const status = page.locator('[data-slot="flow-search-status"]');
  await page.waitForTimeout(400);
  const highlightText = (await status.innerText()).trim();
  assert(
    highlightText === "命中 1 · 链路 9 节点 / 10 边",
    width + " 搜索高亮状态不符（期望 命中 1 · 链路 9 节点 / 10 边）：" + highlightText,
  );

  // 5. 仅显示搜索目标：只保留该链；清除后恢复全图。
  const onlyToggle = page.getByRole("switch", { name: "仅显示搜索目标" });
  assert(await visible(onlyToggle), width + " 缺少「仅显示搜索目标」开关");
  await onlyToggle.click();
  await page.waitForTimeout(500);
  const onlyText = (await status.innerText()).trim();
  assert(
    onlyText === "仅显示链路：9 节点 / 10 边",
    width + " 仅显示链状态不符：" + onlyText,
  );
  await search.fill("");
  await page.waitForTimeout(500);
  const clearedText = (await status.innerText()).trim();
  assert(clearedText === "", width + " 清除搜索后未恢复全图（状态残留）：" + clearedText);
  assert(!(await onlyToggle.isEnabled()), width + " 清除搜索后「仅显示」开关应禁用");
  await shot(page, width + "-flow-search");
  return "轴右搜索左（" + Math.round(axisBox.x - canvasBox.x) + "px）· 高度 " + Math.round(heightBefore) + "→" + Math.round(heightAfter) + " 稳定 · 搜索高亮 9/10 · 仅显示链 · 清除恢复";
}
async function assertMemberBoard(page, width, fixtures) {
  await ensureModelsSeeded(page, fixtures);
  await goto(page, "/models/public/" + fixtures.publicModelId);
  await page.locator('[data-slot="public-model-page"]').waitFor({ state: "visible", timeout: 8000 });
  const boardLeft = page.locator('[data-slot="member-board-left"]');
  const boardRight = page.locator('[data-slot="member-board-right"]');
  const leftBox = await boxOf(boardLeft);
  const rightBox = await boxOf(boardRight);
  if (width >= 1024) {
    assert(
      Math.abs(leftBox.y - rightBox.y) < 2 && rightBox.x >= leftBox.x + leftBox.width - 2,
      width + " 下成员编排不是左右两栏（左7右5）",
    );
  } else {
    assert(rightBox.y >= leftBox.y + leftBox.height - 2, width + " 下成员编排两栏未上下堆叠");
  }

  // 搜索入口固定在滚动区外：成员候选改走 AsyncCombobox（票 52/53），入口不再
  // 是常驻输入框，但必须仍在 member-scroll 之外，滚动候选列表时不会跟着滚走。
  const searchOutside = await page.evaluate(() => {
    const trigger = document.querySelector('[data-slot="member-candidate-search"] [role="combobox"]');
    const scroll = document.querySelector('[data-slot="member-board-right"] [data-slot="member-scroll"]');
    return Boolean(trigger && scroll && !scroll.contains(trigger));
  });
  assert(searchOutside, "候选搜索入口必须在 member-scroll 之外（固定列头）");

  const rows = page.locator('[data-slot="member-board-left"] [data-slot="member-row"]');
  const fieldInput = (label) =>
    page.locator('[data-slot="member-board-left"] [data-slot="member-row"] input[aria-label="' + label + '"]').first();
  const hasInput = async (label) => (await fieldInput(label).count()) > 0;
  const isDisabled = async (label) => fieldInput(label).isDisabled();
  assert((await rows.count()) === 1, "播种场景应恰好一行成员，实际 " + (await rows.count()));
  assert(await hasInput("优先级"), "failover 行内必须有优先级输入");
  assert(!(await isDisabled("优先级")), "failover 的优先级必须可编辑");
  assert(await isDisabled("权重") && (await isDisabled("条件")), "failover 的权重/条件必须禁用（W9 起字段常驻，不再隐藏）");

  // 行内字段随策略收敛（1536 桌面）：切策略卡后字段集合跟着变，非当前策略字段完全不渲染。
  if (width >= 1024) {
    await page.locator('[data-slot="strategy-card"]', { hasText: "weighted" }).first().click();
    await page.waitForTimeout(200);
    assert(await hasInput("权重") && !(await isDisabled("权重")), "weighted 的权重必须可编辑");
    assert(await isDisabled("条件"), "weighted 的条件必须禁用");
    await page.locator('[data-slot="strategy-card"]', { hasText: "conditional" }).first().click();
    await page.waitForTimeout(200);
    assert(await hasInput("条件") && !(await isDisabled("条件")), "conditional 的条件必须可编辑");
    assert(await isDisabled("权重"), "conditional 的权重必须禁用");
    assert(await visible(page.locator('[data-slot="chip-order"]').first()), "conditional 行应有顺序徽标");
    await page.locator('[data-slot="strategy-card"]', { hasText: "failover" }).first().click();
    await page.waitForTimeout(200);
  }

  // 行内编辑变脏 → 页头摘要联动；撤销全部后摘要回到「所有修改已保存」、值回基线。
  const dirtySummary = page.locator('[data-slot="dirty-summary"]').first();
  assert((await dirtySummary.textContent())?.includes("所有修改已保存"), "行内编辑前应显示所有修改已保存");
  const priorityInput = rows.first().locator('input[aria-label="优先级"]');
  await priorityInput.fill("3");
  await page.waitForTimeout(250);
  const countText = (await dirtySummary.textContent()) ?? "";
  assert(countText.includes("未保存 1 项"), "页头摘要应显示未保存 1 项，实际「" + countText.trim() + "」");
  await page.getByRole("button", { name: "撤销全部" }).first().click();
  await page.waitForTimeout(250);
  assert((await dirtySummary.textContent())?.includes("所有修改已保存"), "撤销全部后摘要应回到所有修改已保存");
  assert((await priorityInput.inputValue()) === "1", "撤销后 priority 应回基线值");

  // 加入成员走 AsyncCombobox：打开搜索、按模型名精确过滤、选中即加入左栏。
  const candidateName = fixtures.upstreamModelName + "b";
  const combobox = page.locator('[data-slot="member-candidate-search"] [role="combobox"]').first();
  await combobox.click();
  const search = page.getByPlaceholder("搜索上游模型名或上游渠道");
  await search.fill(candidateName);
  await page.waitForTimeout(500);
  const option = page.locator('[role="option"]').filter({ hasText: candidateName }).first();
  assert(await visible(option), "按模型名搜索应找到候选 " + candidateName);
  const beforeRows = await rows.count();
  await option.click();
  await page.waitForTimeout(300);
  assert((await rows.count()) === beforeRows + 1, "选中候选后左栏应新增一行成员");
  assert((await dirtySummary.textContent())?.includes("未保存"), "加入成员后应有未保存摘要");

  // 无命中时显示空态；搜索入口仍在滚动区外。
  await combobox.click();
  await search.fill("matrix-no-such-model");
  await page.waitForTimeout(400);
  assert(await visible(page.getByText("没有匹配的上游模型")), "搜索无命中时应显示候选空态");
  const stillOutside = await page.evaluate(() => {
    const trigger = document.querySelector('[data-slot="member-candidate-search"] [role="combobox"]');
    const scroll = document.querySelector('[data-slot="member-board-right"] [data-slot="member-scroll"]');
    return Boolean(trigger && scroll && !scroll.contains(trigger));
  });
  assert(stillOutside, "搜索打开后候选搜索入口必须仍在滚动区外");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);

  // 清理加入的成员：按上游模型名精确定位行并移除，回到基线（后续测试依赖零脏态）。
  const joinedRow = page.locator('[data-slot="member-row"]').filter({ hasText: candidateName }).first();
  await joinedRow.locator('[data-slot="member-row-remove"]').click();
  await page.waitForTimeout(300);
  assert((await rows.count()) === beforeRows, "移除新成员后应回到基线行数");

  // 大列表预算（1536 一次）：临时播种 300 个候选模型，候选只按一页 25 条渲染，
  // 页面不被拉长；「加载下一页」仍在，不一次铺开 300 条。
  if (width >= 1024) {
    for (let index = 0; index < 300; index += 1) {
      const response = await page.request.post(baseUrl() + "/api/v1/upstream-models", {
        data: { upstream_id: fixtures.upstreamId, name: "matrixbulk" + String(index).padStart(3, "0") + "-bulk", model_type: "chat", enabled: true },
      });
      if (!response.ok()) throw new MatrixError("批量播种候选失败 HTTP " + response.status());
    }
    await goto(page, "/models/public/" + fixtures.publicModelId);
    await page.locator('[data-slot="member-board-left"]').waitFor({ state: "visible", timeout: 8000 });
    await page.locator('[data-slot="member-candidate-search"] [role="combobox"]').first().click();
    await page.getByPlaceholder("搜索上游模型名或上游渠道").fill("matrixbulk");
    await page.waitForTimeout(700);
    const bulkOptions = await page.locator('[role="option"]').filter({ hasText: "matrixbulk" }).count();
    assert(bulkOptions > 0 && bulkOptions <= 25, "候选结果应按每页 25 条截断，实际 " + bulkOptions);
    assert(await visible(page.getByRole("button", { name: /加载下一页/ })), "有下一页时应提供「加载下一页」");
    const docHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    assert(docHeight < 8000, "大列表下页面不得被无限拉长，scrollHeight=" + docHeight);
    await page.keyboard.press("Escape");
  }

  // 收尾：撤销成员编排（若仍有脏态），保证零脏态离开页面。
  if ((await dirtySummary.textContent())?.includes("未保存")) {
    await page.getByRole("button", { name: "撤销全部" }).first().click();
    await page.waitForTimeout(200);
  }
  assert((await dirtySummary.textContent())?.includes("所有修改已保存"), "成员编排专项结束必须回到零脏态");
  await shot(page, width + "-member-board");
  return "行内字段随策略收敛、脏计数联动、AsyncCombobox 加入/移除往返、搜索固定" + (width >= 1024 ? "、大列表分页有界" : "");
}

/* W6 ticket 12：登录页专项——三态主题（复用全站 slipstream.theme 存储）、登录框三档
 * 宽度（360/400/420，W10 review-14 收窄）、密码显隐、错误零位移（票 198：错误进顶部
 * 单槽位、表单零位移、槽位矮视口可见 + 字段 aria-invalid + 失败详情进通知中心）、
 * 667×375 横屏免滚可见提交按钮、成功/失败流程回归。
 * 全部跑在未登录的独立上下文里，不污染主矩阵的已登录会话。 */
async function openLoginContext(width, height) {
  const context = await browser.newContext({
    viewport: { width, height },
    baseURL: baseUrl(),
    locale: "zh-CN",
  });
  const loginPage = await context.newPage();
  loginPage.setDefaultTimeout(PLAYWRIGHT_TIMEOUT);
  await loginPage.goto(baseUrl() + "/login", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await loginPage.waitForTimeout(400);
  return { context, loginPage };
}

async function assertLoginTheme(width, height) {
  const { context, loginPage } = await openLoginContext(width, height);
  try {
    const switcher = loginPage.locator('[data-slot="login-theme"]');
    assert(await visible(switcher), width + " 下登录页主题切换器不可见");
    for (const name of ["浅色", "深色", "跟随系统"]) {
      assert(await visible(loginPage.getByRole("button", { name, exact: true })), width + " 下主题选项不可见：" + name);
    }
    const stored = () => loginPage.evaluate(() => localStorage.getItem("slipstream.theme"));
    const isDark = () => loginPage.evaluate(() => document.documentElement.classList.contains("dark"));
    // 深色：显式选择立即生效并持久化（全站 slipstream.theme，不另起存储）。
    await loginPage.getByRole("button", { name: "深色", exact: true }).click();
    await loginPage.waitForTimeout(250);
    assert(await isDark(), width + " 下选深色后 html 未切 .dark");
    assert((await stored()) === "dark", width + " 下选深色后 slipstream.theme 未持久化为 dark");
    // 刷新后仍是深色：持久化生效（index.html 反闪烁脚本同源，刷新无白闪回退）。
    await loginPage.reload({ waitUntil: "domcontentloaded" });
    await loginPage.waitForTimeout(400);
    assert(await isDark(), width + " 下刷新后深色主题丢失（持久化失效）");
    assert(await visible(switcher), width + " 下刷新后主题切换器不可见");
    // 跟随系统：矩阵默认 prefers-color-scheme=light → 应回落浅色。
    await loginPage.getByRole("button", { name: "跟随系统", exact: true }).click();
    await loginPage.waitForTimeout(250);
    assert(!(await isDark()), width + " 下跟随系统应回落浅色（矩阵 prefers-color-scheme=light）");
    assert((await stored()) === "system", width + " 下跟随系统未持久化为 system");
    // 浅色：显式选择。
    await loginPage.getByRole("button", { name: "浅色", exact: true }).click();
    await loginPage.waitForTimeout(250);
    assert(!(await isDark()), width + " 下选浅色后 html 仍有 .dark");
    assert((await stored()) === "light", width + " 下选浅色未持久化为 light");
    await shot(loginPage, "login-theme-" + width);
    return "深色生效+持久化、刷新保持、跟随系统回落浅色、浅色生效（slipstream.theme 全站同源）";
  } finally {
    await context.close().catch(() => {});
  }
}

async function assertLoginWidths() {
  const cases = [
    { width: 640, height: 900, expect: 360, tier: "基础 360" },
    { width: 768, height: 1024, expect: 400, tier: "md 400" },
    { width: 1536, height: 864, expect: 420, tier: "2xl 420" },
  ];
  const measured = [];
  for (const item of cases) {
    const { context, loginPage } = await openLoginContext(item.width, item.height);
    try {
      const card = loginPage.locator('[data-slot="login-card"]');
      assert(await visible(card), item.width + " 下登录卡片不可见");
      const box = await boxOf(card);
      const actual = Math.round(box.width);
      measured.push(item.width + "→" + actual);
      assert(
        Math.abs(box.width - item.expect) <= 2,
        item.width + " 下登录框宽度 " + actual + "px ≠ " + item.tier + "px（W10 review-14 三档 360/400/420）",
      );
      await shot(loginPage, "login-width-" + item.width);
    } finally {
      await context.close().catch(() => {});
    }
  }
  return "三档实测 " + measured.join("、") + "（±2px）";
}

async function assertLoginPasswordToggle(width) {
  const { context, loginPage } = await openLoginContext(width, 667);
  try {
    const password = loginPage.locator("#login-password");
    const toggle = loginPage.locator('[data-slot="login-password-toggle"]');
    assert(await visible(toggle), width + " 下密码显隐按钮不可见");
    assert((await password.getAttribute("type")) === "password", "密码框默认必须隐藏");
    assert((await toggle.getAttribute("aria-pressed")) === "false", "显隐按钮初始 aria-pressed 必须是 false");
    await toggle.click();
    await loginPage.waitForTimeout(150);
    assert((await password.getAttribute("type")) === "text", "点击显隐按钮后密码必须可见（type=text）");
    assert((await toggle.getAttribute("aria-pressed")) === "true", "显示态 aria-pressed 必须是 true");
    assert((await toggle.getAttribute("aria-label")) === "隐藏密码", "显示态可访问名必须是「隐藏密码」");
    await toggle.click();
    await loginPage.waitForTimeout(150);
    assert((await password.getAttribute("type")) === "password", "再次点击后密码必须重新隐藏");
    assert((await toggle.getAttribute("aria-pressed")) === "false", "隐藏态 aria-pressed 必须回到 false");
    await shot(loginPage, "login-password-toggle-" + width);
    return "密码显示/隐藏往返可用，aria-pressed 与可访问名随状态切换";
  } finally {
    await context.close().catch(() => {});
  }
}

/** 错误零位移（照票 14 手法）：提交前后逐像素量登录框/按钮矩形；错误文字由顶部单槽位
 * 承载（票 198，不占布局流），槽位出现不得推动表单；同时断言字段标红、aria-invalid、
 * 且不回退为写本机通知历史（票 69 起通知中心只读服务端）。 */
async function assertLoginErrorZeroShift(width, height) {
  const { context, loginPage } = await openLoginContext(width, height);
  try {
    const rectsOf = () =>
      loginPage.evaluate(() => {
        const rect = (node) => {
          if (!node) return null;
          const box = node.getBoundingClientRect();
          return { x: box.x, y: box.y, w: box.width, h: box.height };
        };
        const input = document.querySelector("#login-username");
        return {
          card: rect(document.querySelector('[data-slot="login-card"]')),
          button: rect(document.querySelector('button[type="submit"]')),
          borderColor: input ? getComputedStyle(input).borderColor : "",
          ariaInvalid: input ? input.getAttribute("aria-invalid") : "",
        };
      });
    // 零占位：无提示时顶部槽位不得渲染，表单不因提示有无而预留空间（票 198）。
    assert(
      (await loginPage.locator('[data-slot="login-notice"]').count()) === 0,
      width + " 无提示时登录页不得渲染提示槽位（零占位）",
    );
    await loginPage.fill("#login-username", ADMIN_CRED.user);
    await loginPage.fill("#login-password", "matrix-wrong-password-" + Date.now().toString(36));
    await loginPage.waitForTimeout(150);
    const before = await rectsOf();
    assert(before.ariaInvalid !== "true", "提交前输入框不应已标红（aria-invalid 提前置位）");
    await loginPage.click('button[type="submit"]');
    await loginPage.locator('[data-slot="login-notice"]').waitFor({ state: "visible", timeout: 10_000 });
    await loginPage.waitForTimeout(300);
    const after = await rectsOf();
    assert(after.ariaInvalid === "true", "登录失败后用户名输入框必须 aria-invalid=true（user story 49）");
    const rgb = (after.borderColor.match(/\d+/g) ?? []).map(Number);
    assert(
      rgb.length >= 3 && rgb[0] > rgb[1] && rgb[0] > rgb[2] && after.borderColor !== before.borderColor,
      "出错字段边框必须是红色系且相对正常态有变化（正常 " + before.borderColor + " → 失败 " + after.borderColor + "）",
    );
    // 零位移：顶部槽位出现前后，登录框与提交按钮的位置必须不变（槽位不占布局流）。
    const shift = (label, left, right) =>
      JSON.stringify(left) === JSON.stringify(right) ? "" : label + " " + JSON.stringify(left) + " → " + JSON.stringify(right) + "；";
    const shifts = shift("登录框", before.card, after.card) + shift("提交按钮", before.button, after.button);
    assert(shifts === "", width + " 登录失败后表单位移（顶部槽位不得推动表单）：" + shifts.trim());
    assertInViewport(
      { x: after.button.x, y: after.button.y, width: after.button.w, height: after.button.h },
      width,
      height,
      "错误出现后的提交按钮",
    );
    // 票 69 起通知中心只读 GET /api/v1/notifications（服务端按事实派生），登录失败只留在
    // 顶部槽位；本机不再保存通知历史（静态断言在 check-ui-foundation 里钉住不允许写）。
    const notice = loginPage.locator('[data-slot="login-notice"]');
    assert((await notice.count()) === 1, width + " 提示槽位必须只有一个（同时只一条，票 198）");
    const slotText = (await notice.innerText()).trim();
    assert(slotText.length > 0, "登录失败必须在顶部提示槽位给出服务端原文");
    // 槽位文字必须完整落在视口内（矮视口下不被根容器裁切）。
    const slotBox = await boxOf(notice);
    assertInViewport(slotBox, width, height, "顶部提示槽位");
    await shot(loginPage, "login-error-zero-shift-" + width);
    return "表单/按钮逐像素零位移，错误进顶部单槽位（零占位、槽位完整可见），字段红色系边框+aria-invalid，未写本机通知历史";
  } finally {
    await context.close().catch(() => {});
  }
}

async function assertLoginLandscapeSubmit() {
  const { context, loginPage } = await openLoginContext(667, 375);
  try {
    const submit = loginPage.locator('button[type="submit"]');
    assert(await visible(submit), "667×375 横屏提交按钮不可见");
    const box = await boxOf(submit);
    assertInViewport(box, 667, 375, "横屏提交按钮");
    await assertClickableAtCenter(loginPage, submit, "横屏提交按钮");
    // 票 198：横屏矮视口（触发 max-height:480px 压缩）下触发一次登录错误，
    // 顶部槽位文字必须完整可见，不被根容器裁切；槽位不继承 login-landscape-hide。
    await loginPage.fill("#login-username", ADMIN_CRED.user);
    await loginPage.fill("#login-password", "matrix-landscape-wrong-" + Date.now().toString(36));
    await loginPage.click('button[type="submit"]');
    const notice = loginPage.locator('[data-slot="login-notice"]');
    await notice.waitFor({ state: "visible", timeout: 10_000 });
    assert((await notice.innerText()).trim().length > 0, "横屏登录失败后顶部槽位必须带错误文字");
    assertInViewport(await boxOf(notice), 667, 375, "横屏顶部提示槽位");
    await shot(loginPage, "login-landscape-667x375");
    return "提交按钮免滚可见可点（user story 33）；登录错误槽位在横屏矮视口完整可见（票 198）";
  } finally {
    await context.close().catch(() => {});
  }
}

async function assertLoginFlowRegression() {
  const { context, loginPage } = await openLoginContext(768, 1024);
  try {
    // 失败流程：错误可见（顶部单槽位文案），不推挤布局。
    await loginPage.fill("#login-username", ADMIN_CRED.user);
    await loginPage.fill("#login-password", "matrix-not-the-password");
    await loginPage.click('button[type="submit"]');
    const inline = loginPage.locator('[data-slot="login-notice"]');
    await inline.waitFor({ state: "visible", timeout: 10_000 });
    assert((await inline.innerText()).trim().length > 0, "登录失败必须在顶部槽位显示错误文案");
    // 成功流程：正确凭据后离开 /login 进入控制台。
    await loginPage.fill("#login-username", ADMIN_CRED.user);
    await loginPage.fill("#login-password", ADMIN_CRED.pass);
    await loginPage.click('button[type="submit"]');
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (!new URL(loginPage.url()).pathname.startsWith("/login")) break;
      await loginPage.waitForTimeout(200);
    }
    const landed = new URL(loginPage.url()).pathname;
    assert(!landed.startsWith("/login"), "登录成功后未离开 /login（超时）");
    await shot(loginPage, "login-flow-success");
    return "失败路径内联错误可见；成功路径进入控制台（" + landed + "）";
  } finally {
    await context.close().catch(() => {});
  }
}

/**
 * 缺陷回归（规范 15.1「支持系统深色模式与用户手动切换」、2.7「主题一致性」）：
 * OS 深色下在登录页显式选「浅色」再登录，控制台必须保持浅色，顶栏菜单/存储/colorScheme
 * 一致，且选择写入服务端用户偏好（否则服务端 system 会被解析成深色覆盖刚选的浅色）。
 * 独立上下文模拟 OS 深色，结束后把 admin 偏好恢复为 system，避免污染主矩阵。
 */
async function assertLoginThemePersistAfterLogin() {
  const context = await browser.newContext({
    viewport: { width: 1536, height: 864 },
    baseURL: baseUrl(),
    locale: "zh-CN",
    colorScheme: "dark",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(PLAYWRIGHT_TIMEOUT);
  try {
    await page.goto(baseUrl() + "/login", { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForTimeout(400);
    const isDark = () => page.evaluate(() => document.documentElement.classList.contains("dark"));
    const stored = () => page.evaluate(() => localStorage.getItem("slipstream.theme"));
    const colorScheme = () => page.evaluate(() => document.documentElement.style.colorScheme);
    // 模拟 OS 深色必须真的生效：服务端默认 system 下登录页初始是深色。
    assert(await isDark(), "colorScheme=dark 下登录页初始应为深色（OS 深色模拟未生效）");
    await page.getByRole("button", { name: "浅色", exact: true }).click();
    await page.waitForTimeout(250);
    assert(!(await isDark()), "登录页选浅色后 html 仍有 .dark");
    assert((await stored()) === "light", "登录页选浅色后 slipstream.theme 未持久化为 light");
    assert((await colorScheme()) === "light", "登录页选浅色后 colorScheme 不是 light");

    await page.fill("#login-username", ADMIN_CRED.user);
    await page.fill("#login-password", ADMIN_CRED.pass);
    await page.click('button[type="submit"]');
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (!new URL(page.url()).pathname.startsWith("/login")) break;
      const error = await page.locator('[data-slot="login-notice"][data-tone="danger"]').first().innerText().catch(() => "");
      if (error) throw new MatrixError("登录失败：" + error);
      await page.waitForTimeout(200);
    }
    assert(!new URL(page.url()).pathname.startsWith("/login"), "登录成功后未离开 /login（超时）");
    const themeTrigger = page.getByRole("button", { name: "切换主题" });
    await themeTrigger.waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(600);

    assert(!(await isDark()), "登录进入控制台后被服务端旧偏好覆盖为深色（登录页选择的浅色未保持）");
    assert((await stored()) === "light", "登录进入控制台后 slipstream.theme 不再是 light：" + (await stored()));
    assert((await colorScheme()) === "light", "登录进入控制台后 colorScheme 不是 light：" + (await colorScheme()));
    const triggerTitle = await themeTrigger.getAttribute("title");
    assert(triggerTitle === "主题：浅色", "顶栏主题入口 title 不是「主题：浅色」：" + triggerTitle);
    await themeTrigger.click();
    const lightItem = page.getByRole("menuitemradio", { name: "浅色" });
    await lightItem.waitFor({ state: "visible", timeout: 5000 });
    assert(
      (await lightItem.getAttribute("aria-checked")) === "true",
      "顶栏主题菜单「浅色」未显示为选中（aria-checked=" + (await lightItem.getAttribute("aria-checked")) + "）",
    );
    await page.keyboard.press("Escape");

    const prefsResponse = await page.request.get(baseUrl() + "/api/v1/bootstrap");
    assert(prefsResponse.ok(), "登录后读取启动接口失败 HTTP " + prefsResponse.status());
    const prefs = await prefsResponse.json();
    assert(
      prefs.preferences?.theme === "light",
      "登录页选择浅色未写入服务端用户偏好，实际：" + JSON.stringify(prefs.preferences),
    );
    await shot(page, "login-theme-persist-after-login");
    return "OS 深色下登录页选浅色并登录：html/localStorage/colorScheme 均保持 light，顶栏菜单显示浅色，服务端偏好已保存 light";
  } finally {
    // 恢复 admin 偏好为 system（已登录请求自带 cookie；未登录时忽略失败），不污染主矩阵。
    await page.request
      .put(baseUrl() + "/api/v1/auth/preferences", { data: { theme: "system" } })
      .catch(() => {});
    await context.close().catch(() => {});
  }
}

async function assertCoarsePointer(page, fixtures) {
  // 复用已登录 cookies，在独立的移动+触摸上下文里测，避免影响主矩阵的桌面指针环境。
  const storageState = await page.context().storageState();
  const touchContext = await browser.newContext({
    viewport: { width: 375, height: 667 },
    baseURL: baseUrl(),
    locale: "zh-CN",
    hasTouch: true,
    isMobile: true,
    storageState,
  });
  const touchPage = await touchContext.newPage();
  touchPage.setDefaultTimeout(PLAYWRIGHT_TIMEOUT);
  try {
    // hasTouch/isMobile 之外再用 CDP 明确覆盖 pointer 媒体特性（Blink 支持该特性名）。
    try {
      const cdp = await touchContext.newCDPSession(touchPage);
      await cdp.send("Emulation.setEmulatedMedia", {
        media: "screen",
        features: [{ name: "pointer", value: "coarse" }],
      });
    } catch {
      // 旧版 Chromium 不支持 features 时，hasTouch/isMobile 仍可能已给出 coarse。
    }
    await goto(touchPage, "/users");
    const metrics = await touchPage.evaluate(() => {
      // 行选择框（role=checkbox）不在 44×44 的「动作按钮」口径里：它的视觉尺寸是 16×16，
      // 热区由 index.css 的 ::after 扩到 44×44（票 176 复核），量它的边框盒只会量到 16px。
      const button = Array.from(document.querySelectorAll("main button")).find((node) => {
        if (node.getAttribute("role") === "checkbox") return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== "hidden";
      });
      const selectTh = Array.from(document.querySelectorAll("main thead th")).find((th) =>
        th.querySelector('button[role="checkbox"]'),
      );
      const cell = document.querySelector("main tbody td");
      const coarse = matchMedia("(pointer: coarse)").matches;
      return {
        coarse,
        button: button ? { width: button.getBoundingClientRect().width, height: button.getBoundingClientRect().height } : null,
        cell: cell ? cell.getBoundingClientRect().height : 0,
        selectColumn: selectTh ? selectTh.getBoundingClientRect().width : 0,
      };
    });
    assert(metrics.coarse, "hasTouch/isMobile + CDP 均未能模拟 (pointer: coarse)，触控断言无法生效");
    assert(metrics.button !== null, "用户页没有可测量按钮");
    assert(metrics.button.height >= 43.5, "粗指针按钮高度 <44px：" + metrics.button.height);
    assert(metrics.button.width >= 43.5, "粗指针按钮宽度 <44px：" + metrics.button.width);
    assert(metrics.cell >= 39.5, "粗指针表格行高 <40px：" + metrics.cell);
    // 票 176 复核：勾选列曾因 44px 的 min-width 撑到 68px，375 档吃掉一列可见数据。
    assert(
      metrics.selectColumn <= 48,
      "粗指针勾选列宽 >48px（勾选框不该撑宽控制列）：" + metrics.selectColumn,
    );
    // 票 176：触摸拖动必须真的滚动表格（旧报告的「拖不动」在 375 上要能自证已修好）。
    const scrollStart = await touchPage.evaluate(() => {
      const wrap = document.querySelector('[data-slot="table-wrap"]');
      if (!wrap) return null;
      wrap.scrollLeft = 0;
      return { scrollLeft: wrap.scrollLeft, scrollWidth: wrap.scrollWidth, clientWidth: wrap.clientWidth };
    });
    assert(scrollStart !== null, "触控页找不到表格滚动容器");
    assert(
      scrollStart.scrollWidth > scrollStart.clientWidth + 1,
      "375 触控页表格没有横向溢出，触摸拖动检查失去意义（scroll=" + scrollStart.scrollWidth + " client=" + scrollStart.clientWidth + "）",
    );
    const wrapBox = await touchPage.locator('[data-slot="table-wrap"]').first().boundingBox();
    assert(wrapBox !== null, "触控页表格滚动容器不可见");
    const touchGesture = await touchContext.newCDPSession(touchPage);
    const gestureY = Math.round(wrapBox.y + Math.min(wrapBox.height / 2, 60));
    try {
      await touchGesture.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: Math.round(wrapBox.x + wrapBox.width - 40), y: gestureY }],
      });
      for (let step = 1; step <= 6; step += 1) {
        await touchGesture.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: Math.round(wrapBox.x + wrapBox.width - 40 - step * 25), y: gestureY }],
        });
        await touchPage.waitForTimeout(30);
      }
      await touchGesture.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } finally {
      await touchGesture.detach().catch(() => {});
    }
    await touchPage.waitForTimeout(300);
    const scrollEnd = await touchPage.evaluate(() => {
      const wrap = document.querySelector('[data-slot="table-wrap"]');
      return wrap ? Math.round(wrap.scrollLeft) : null;
    });
    assert(scrollEnd !== null && scrollEnd > 1, "375 触摸拖动后表格 scrollLeft 仍为 " + scrollEnd + "（表格拖不动）");
    await shot(touchPage, "375-coarse-pointer");

    // 回归：粗指针兜底曾给 button 加 44px 最小宽度、给 [role=switch] 加 44px 最小高度，
    // 把 36×20 的开关轨道撑成 44×44 的圆块；关闭态在深色底上几乎与背景融在一起。
    // 视觉保持规范 7.4 的 20×36，热区由 ::after 扩到 44×44，且开/关的底色与滑块位置可辨。
    await goto(touchPage, "/upstreams/" + fixtures.upstreamId);
    const enabledSwitch = touchPage.getByRole("switch", { name: "启用该上游渠道" });
    await enabledSwitch.waitFor({ state: "visible", timeout: 8000 });
    const readSwitch = () =>
      enabledSwitch.evaluate((node) => {
        const thumb = node.firstElementChild;
        const box = (element) => {
          const rect = element.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        };
        const root = node.getBoundingClientRect();
        const after = getComputedStyle(node, "::after");
        const hit = (x, y) => {
          const target = document.elementFromPoint(x, y);
          return target === node || (target !== null && node.contains(target));
        };
        return {
          ...box(node),
          state: node.getAttribute("data-state"),
          thumb: thumb ? { ...box(thumb), translate: getComputedStyle(thumb).translate } : null,
          background: getComputedStyle(node).backgroundColor,
          after: { content: after.content, width: after.width, height: after.height },
          // 热区：轨道边框盒外左侧 3px、上方 9px 仍必须命中开关。
          hitLeft: hit(root.left - 3, root.top + root.height / 2),
          hitTop: hit(root.left + root.width / 2, root.top - 9),
        };
      });
    const checked = await readSwitch();
    let toggled = false;
    let unchecked;
    try {
      assert(checked.state === "checked", "隔离夹具开关未处于启用态：" + JSON.stringify(checked));
      // 真正操作一次开关，确认两态不是只改 CSS 属性；仅改隔离夹具，结束后恢复启用。
      await enabledSwitch.click();
      await touchPage.waitForFunction(
        (element) => element.getAttribute("data-state") === "unchecked" && !element.disabled,
        await enabledSwitch.elementHandle(),
        { timeout: 8000 },
      );
      toggled = true;
      // Root/Thumb 有短过渡，等状态落色后再读计算样式，避免把动画起点误判为关态。
      await touchPage.waitForTimeout(250);
      unchecked = await readSwitch();
    } finally {
      if (toggled) {
        await enabledSwitch.click();
        await touchPage.waitForFunction(
          (element) => element.getAttribute("data-state") === "checked" && !element.disabled,
          await enabledSwitch.elementHandle(),
          { timeout: 8000 },
        );
        await touchPage.waitForTimeout(250);
      }
    }
    assert(
      Math.abs(checked.width - 36) <= 0.5 && Math.abs(checked.height - 20) <= 0.5,
      "375 粗指针开关轨道被撑大，应保持 36×20，实际 " + checked.width + "×" + checked.height,
    );
    assert(
      checked.thumb !== null && checked.thumb.width === 16 && checked.thumb.height === 16,
      "开关滑块应保持 16×16：" + JSON.stringify(checked.thumb),
    );
    assert(
      checked.after.content !== "none" &&
        checked.after.width === "44px" &&
        checked.after.height === "44px" &&
        checked.hitLeft &&
        checked.hitTop,
      "开关视觉收小后触控热区未覆盖轨道外 44×44 目标：" + JSON.stringify(checked),
    );
    assert(unchecked !== undefined, "开关未实际切到关闭态，无法核对两态差异");
    assert(
      checked.background !== unchecked.background && checked.thumb.translate !== unchecked.thumb.translate,
      "开关开/关两态的底色与滑块位置必须可辨：" + JSON.stringify({ checked, unchecked }),
    );
    await shot(touchPage, "375-coarse-switch");
    return (
      "粗指针按钮 " + Math.round(metrics.button.width) + "×" + Math.round(metrics.button.height) +
      "，行高 " + Math.round(metrics.cell) + "，触摸拖动 scrollLeft 0→" + scrollEnd +
      "；开关 " + checked.width + "×" + checked.height +
      "，热区 " + checked.after.width + "×" + checked.after.height +
      "，两态底色 " + checked.background + " → " + unchecked.background +
      "，滑块位移 " + checked.thumb.translate + " → " + unchecked.thumb.translate
    );
  } finally {
    await touchContext.close().catch(() => {});
  }
}

/* ------------------------------------------------------------------ *
 * 3. 主流程
 * ------------------------------------------------------------------ */

function assertIsolationPort(url) {
  let parsed = null;
  try {
    parsed = new URL(url);
  } catch {
    throw new MatrixError("--base-url 不是合法 URL：" + url);
  }
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  if (port === "3700" || port === "3600") {
    throw new MatrixError("拒绝使用 3700/3600 运行矩阵：请用隔离端口（如 3777）或另起隔离站点");
  }
}

/**
 * 日志列表桩（票 125/208 共用）：隔离站点没有真实使用日志，路由拦截给 /logs 固定 30 行，
 * 布局断言才有表体可量。票 147 起日志列表响应必带 filter_counts：页面的状态下拉直接读
 * `logsQuery.data.filter_counts.groups`，桩里缺这个字段会让整页抛错（票 163 报的
 * logs.mobile.* 七档与 runtime.console 全红）。这里按后端 routers_ops.py 的真实形状给
 * 30 条全成功的数据：status 组 + 五个状态类的命中数（filter_counts_payload 保留 0）。
 * 调用方负责在 finally 里 page.unroute 同一路由。
 */
async function routeLogsStub(page) {
  const now = Date.now();
  const items = Array.from({ length: 30 }, (_, index) => ({
    event_id: "matrix-log-" + index,
    correlation_key: "matrix-correlation-" + index,
    started_at_ms: now - index * 60_000,
    completed_at_ms: now - index * 60_000 + 1200,
    duration_ms: 1200,
    time_to_first_token_ms: 300,
    http_status: 200,
    public_model: "matrix-public-model",
    requested_model: "matrix-public-model",
    request_upstream_model: "matrix-upstream-model",
    upstream_model: "matrix-upstream-model",
    upstream_model_id: "ups_matrix_model",
    target_priority: 1,
    provider: "qianxin",
    user_id: "usr_matrix",
    user_name: "matrix",
    api_key_id: "key_matrix",
    api_key_label: "matrix-key",
    input_tokens: 100,
    output_tokens: 50,
    total_tokens: 150,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cache_ratio: null,
    throughput_tps: 40,
    is_stream: true,
    has_error: false,
    has_payload: true,
    error: "",
    result_kind: "ok",
    attempts_count: 1,
    has_attempts: false,
    last_failure_status: null,
    last_failure_error_type: "",
    last_failure_error_message: "",
    cost_micro: 1000,
    margin_micro: 200,
    charge_micro: 2000,
    currency: "USD",
    estimate: false,
  }));
  const filterCounts = {
    groups: [
      { key: "status", counts: { __all__: 30, error: 0, ok: 30, "2xx": 30, "4xx": 0, "5xx": 0 } },
    ],
  };
  await page.route(/\/api\/v1\/logs(\?[^/]*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items, total: 30, total_capped: false, next_offset: null, filter_counts: filterCounts }),
    });
  });
}

/**
 * 票 125：窄屏列表页高度收口（手机竖屏一屏看得到表体）。
 * <lg：日志筛选区默认收起，只留「筛选」开关与刷新；<md：分页只留 总计+上/下页+第 x / y 页；
 * 表体在矮窗口至少留三行高度（表头 + 3×52）。
 */
async function assertLogsNarrowHeight(page, width, height) {
  await routeLogsStub(page);
  try {
    await goto(page, "/logs");
    await page.locator("tbody tr").first().waitFor({ timeout: PLAYWRIGHT_TIMEOUT });
    // 票 162：折叠开关由通用工具条 PageToolbar 提供（全部列表页同一份实现）。
    const toggle = page.locator('[data-slot="toolbar-filters-toggle"]');
    // 折叠区按 aria-controls 精确锚定：页面上可能有第二处 toolbar-filters（抽屉等），
    // 只靠 data-slot 会量到别的元素。
    const filtersId = await toggle.getAttribute("aria-controls");
    const filters = filtersId ? page.locator("#" + filtersId) : page.locator('[data-slot="toolbar-filters"]');
    const pagination = page.locator('[data-slot="pagination"]');
    if (width < 1024) {
      assert(await visible(toggle), width + " 下缺少「筛选」折叠开关（<lg 应出现）");
      assert((await toggle.getAttribute("aria-expanded")) === "false", width + " 下筛选区应默认收起");
      if (process.env.W6_MATRIX_DEBUG) {
        console.log("DEBUG filters " + JSON.stringify({
          id: filtersId,
          count: await page.locator('[data-slot="toolbar-filters"]').count(),
          toggleCount: await page.locator('[data-slot="toolbar-filters-toggle"]').count(),
          cls: await filters.getAttribute("class"),
          display: await filters.evaluate((node) => getComputedStyle(node).display),
          box: await filters.boundingBox(),
        }));
      }
      assert(!(await filters.isVisible()), width + " 下收起态仍露出筛选输入区");
      await toggle.click();
      assert((await toggle.getAttribute("aria-expanded")) === "true", width + " 展开后 aria-expanded 未更新");
      assert(await filters.isVisible(), width + " 展开后筛选输入区不可见");
      await toggle.click();
      assert(!(await filters.isVisible()), width + " 再次收起失败");
    } else {
      assert(!(await visible(toggle)), width + " 下不该出现窄屏「筛选」开关（≥lg 常显）");
      assert(await filters.isVisible(), width + " 下筛选区应常显");
    }
    if (width < 768) {
      const box = await pagination.boundingBox();
      assert(box !== null && box.height <= 64, width + " 下紧凑分页应 ≤64px，实际 " + (box ? Math.round(box.height) : "null"));
      const text = (await pagination.innerText()).replace(/\s+/g, " ");
      assert(/第 \d+ \/ \d+ 页/.test(text), width + " 下分页缺少「第 x / y 页」紧凑文案：" + text.slice(0, 80));
      assert(!(await page.getByRole("button", { name: "首页" }).isVisible()), width + " 下紧凑分页不该露出「首页」");
    }
    const metrics = await page.evaluate(() => {
      const table = document.querySelector("table");
      if (!table) return null;
      // 票 176 起表格是两层：内层 table-wrap 只滚横轴（overflow-y: clip），纵向滚动在它的父级
      // （table-responsive 的限高或 fill 的 flex-1）。表体高度要量真正的纵向滚动容器。
      let scroller = table.parentElement;
      while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
        scroller = scroller.parentElement;
      }
      if (!scroller) return null;
      const sbox = scroller.getBoundingClientRect();
      const rows = [...document.querySelectorAll('[data-testid="data-table-body"] tr')].filter((tr) => {
        const b = tr.getBoundingClientRect();
        return b.top >= sbox.top - 1 && b.bottom <= sbox.bottom + 1;
      }).length;
      return { scroller: Math.round(scroller.clientHeight), rows };
    });
    assert(metrics !== null, width + " 下找不到表体滚动容器");
    assert(metrics.scroller >= 140, width + " 下表体被压到 " + metrics.scroller + "px（应 ≥140，约表头+3 行）");
    assert(metrics.rows >= 2, width + " 下表体完整可见行数 " + metrics.rows + "（应 ≥2）");
    // 截图放在横滚与可见列断言之前：断言失败时也要留下当时的样子（修复前对照图就是靠这个取的）。
    await shot(page, width + "-logs-narrow-height");
    // 票 176：日志表进横滚用例——修复前矩阵里日志表从未渲染过，横滚与窄屏可见列没人验。
    const logsWrap = page.locator('[data-slot="table-wrap"]:visible').first();
    const logsScroll = await logsWrap.evaluate((node) => ({
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth,
      overflowX: getComputedStyle(node).overflowX,
    }));
    assert(logsScroll.overflowX === "auto" || logsScroll.overflowX === "scroll", "日志表容器不是横向滚动容器");
    let logsNarrow = "";
    if (width < 1024) {
      assert(
        logsScroll.scrollWidth > logsScroll.clientWidth + 1,
        width + " 下日志表没有横向滚动（scroll=" + logsScroll.scrollWidth + " client=" + logsScroll.clientWidth + "）",
      );
      // 日志表：「模型」列随模型名（204px）属内容宽，窄屏只守结构性不变量。
      logsNarrow = await assertNarrowTable(logsWrap, width, "日志表");
    }
    return (width < 1024 ? "开关收起/展开可用" : "开关不出现、筛选常显") + " · 表体 " + metrics.scroller + "px · 完整行 " + metrics.rows + " · 分页 " + (width < 768 ? "紧凑" : "常规") +
      (logsNarrow ? " · 日志表 " + logsNarrow : "");
  } finally {
    await page.unroute(/\/api\/v1\/logs(\?[^/]*)?$/);
  }
}

/**
 * 票 208：宽屏筛选行专项（≥lg 五档 1024/1280/1536/1920/2560，桌面栅格生效的全部档位，
 * 不挑档——宽屏此前没有任何筛选行断言）。
 *
 * 口径沿革：票 208 先按裁定让时间控件参与第一行栅格（lg:grid-cols-6，占两列→占三列），
 * 浏览器实测占两列时 1024/1280 档可用文本只有 148px / 234px，占三列时 1024 档 264px，
 * 都装不下 41 字的起止区间（文本 287px；占三列从 1280 档起装得下，但第一行只剩
 * 时间 + 3 个下拉、状态下拉换行，行结构已坏），于是走到票面回退口径的终点「退回固定
 * 宽度」：lg:w-96 = 384px（可用文本 287px）。
 * 因此本用例断言的是回退后的形状：
 *   1. 起止区间文本无截断（scrollWidth 不大于 clientWidth）——用户目标，票面明说不为栅格牺牲它；
 *   2. 时间控件宽度恒为 384px（w-96）：每个档位都断言同一常量，换窗不跳宽（票 179 取舍随回退回归），
 *      回到装不下区间的旧一档宽（176px）或参与栅格（宽度随档位变）都会红；
 *   3. 时间控件与四个下拉同处第一行（ui/select 附带的 sr-only 原生 select 按 position 排除）；
 *   4. 宽度变化不挂 width/all 过渡（规范 16.2）。
 * 已知代价（回执已记）：1024 档四个下拉各约 62px。
 */
async function assertLogsFilterRowGrid(page, width) {
  await routeLogsStub(page);
  try {
    await goto(page, "/logs");
    await page.locator("tbody tr").first().waitFor({ timeout: PLAYWRIGHT_TIMEOUT });
    const trigger = page.getByRole("button", { name: /^时间区间：/ });
    assert(await visible(trigger), width + " 下找不到时间区间触发按钮");
    const metrics = await trigger.evaluate((node) => {
      const wrap = node.parentElement; // 栅格项：TimeRangePicker 的根节点
      const grid = wrap.parentElement; // 筛选区第一行栅格
      const gs = getComputedStyle(grid);
      const tracks = gs.gridTemplateColumns.split(" ").map(parseFloat).filter((n) => n > 0);
      const label = node.querySelector("span");
      const wrapBox = wrap.getBoundingClientRect();
      // ui/select 的 Select 在栅格里附带一个 sr-only 的原生 <select>（绝对定位、1×1），
      // 它不是真正的栅格项，量第一行时按 position 排除（否则第一行会多数一个）。
      const inFlow = [...grid.children].filter(
        (child) => getComputedStyle(child).position !== "absolute",
      );
      const children = inFlow.map((child) => child.getBoundingClientRect());
      return {
        trackCount: tracks.length,
        restTracks: tracks.slice(1),
        wrapWidth: Math.round(wrapBox.width * 10) / 10,
        firstRowCount: children.filter((box) => Math.abs(box.top - wrapBox.top) <= 1).length,
        buttonWidth: Math.round(node.getBoundingClientRect().width * 10) / 10,
        // 票 208：lg:w-96 挂在 TimeRangePicker 的根节点（wrap）上，transition 断言必须同时量
        // 栅格项根节点与触发按钮，不能只量按钮。duration 一并取——浏览器初始态
        // transition-property 是 all 但 duration 为 0s，不能把无过渡的初始值当成违规。
        wrapTransitionProperty: getComputedStyle(wrap).transitionProperty,
        wrapTransitionDuration: getComputedStyle(wrap).transitionDuration,
        transitionProperty: getComputedStyle(node).transitionProperty,
        transitionDuration: getComputedStyle(node).transitionDuration,
        labelScroll: label ? label.scrollWidth : -1,
        labelClient: label ? label.clientWidth : -1,
        childDebug: inFlow.map((child) => ({
          tag: child.tagName,
          cls: String(child.className).slice(0, 60),
          top: Math.round(child.getBoundingClientRect().top),
        })),
      };
    });
    if (process.env.W6_MATRIX_DEBUG) {
      console.log("DEBUG filter-row children " + JSON.stringify(metrics.childDebug));
    }
    assert(
      metrics.labelScroll <= metrics.labelClient + 1,
      width + " 时间区间被截断（文本 " + metrics.labelScroll + "px > 可见 " + metrics.labelClient + "px）——区间完整可见是票 208 的用户目标",
    );
    assert(
      Math.abs(metrics.wrapWidth - 384) <= 2,
      width + " 时间控件应固定一档宽 384px（lg:w-96，换窗不跳宽），实测 " + metrics.wrapWidth + "px",
    );
    assert(
      Math.abs(metrics.buttonWidth - metrics.wrapWidth) <= 2,
      width + " 触发按钮应撑满栅格项（[&>button]:w-full），按钮 " + metrics.buttonWidth + "px / 项 " + metrics.wrapWidth + "px",
    );
    assert(
      metrics.trackCount === 5,
      width + " 第一行栅格应为 auto + 四轨（5 轨），实测 " + metrics.trackCount + " 轨",
    );
    assert(
      metrics.restTracks.every((t) => Math.abs(t - metrics.restTracks[0]) <= 0.5),
      width + " 四个下拉的轨应等宽，实测 " + metrics.restTracks.join("/"),
    );
    assert(
      metrics.firstRowCount === 5,
      width + " 第一行应有 5 个筛选项（时间控件 + 四个下拉）同处一行，实测 " + metrics.firstRowCount,
    );
    // 过渡检查：transition-property 含 width / all 且对应 duration > 0 才算真的在动画宽度。
    const animatesLayout = (property, duration) => {
      const props = String(property).split(",").map((part) => part.trim());
      const durations = String(duration).split(",").map((part) => parseFloat(part) || 0);
      return props.some((prop, index) => {
        const seconds = durations.length > 0 ? durations[Math.min(index, durations.length - 1)] : 0;
        if (!(seconds > 0)) return false;
        return prop === "all" || prop === "width";
      });
    };
    const transitionOffenders = [
      { who: "时间控件栅格项", property: metrics.wrapTransitionProperty, duration: metrics.wrapTransitionDuration },
      { who: "时间区间触发按钮", property: metrics.transitionProperty, duration: metrics.transitionDuration },
    ].filter((entry) => animatesLayout(entry.property, entry.duration));
    assert(
      transitionOffenders.length === 0,
      width + " 时间控件不得动画宽度（规范 16.2），" +
        transitionOffenders
          .map((entry) => entry.who + " transition-property=" + entry.property + " / duration=" + entry.duration)
          .join("；"),
    );
    await shot(page, width + "-logs-filter-row");
    return (
      "固定一档宽 " + metrics.wrapWidth + "px · 区间文本 " + metrics.labelScroll + "px ≤ 可见 " + metrics.labelClient + "px（无截断）· 第一行 " + metrics.firstRowCount + " 项 · 下拉轨 " + Math.round(metrics.restTracks[0]) + "px"
    );
  } finally {
    await page.unroute(/\/api\/v1\/logs(\?[^/]*)?$/);
  }
}

/* ------------------------------------------------------------------ *
 * 票 166：五类页面进矩阵（设置 / 运营设置 / 快速上手 / 模型试验 / 上游详情）
 * ------------------------------------------------------------------ */

/** 页面清单里的模板路径换成夹具里的真实 id。 */
function resolveMatrixPath(spec, fixtures) {
  return spec.path === "/upstreams/:id" ? "/upstreams/" + fixtures.upstreamId : spec.path;
}

/**
 * 打开页面并断言「渲染的确实是这一页」（h1 对得上，不是 404/登录页），
 * 且不出现文档级横向滚动（规范 14.3：横向滚动只允许发生在表格容器内部）。
 */
async function assertPageCoverage(page, spec, width, height, fixtures) {
  const target = resolveMatrixPath(spec, fixtures);
  await goto(page, target);
  const heading = page.locator("h1").first();
  assert(await visible(heading), spec.label + " 页没有可见 h1（可能落到登录页或 404）：" + target);
  const text = (await heading.innerText()).trim();
  const expected = spec.heading ?? fixtures.upstreamName;
  assert(text.includes(expected), spec.label + " 页 h1 是「" + text + "」，期望含「" + expected + "」");
  const doc = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert(
    doc.scrollWidth <= doc.clientWidth + 1,
    width + " 下" + spec.label + "页横向溢出（规范 14.3）：scrollWidth " + doc.scrollWidth + " > clientWidth " + doc.clientWidth,
  );
  await shot(page, width + "-page-" + spec.id);
  return "h1「" + text + "」· 无横向溢出（" + doc.scrollWidth + "=" + doc.clientWidth + "）";
}

/**
 * 票 166（用户故事 35）：模型试验窄屏把参数面板排到首屏——手机上不必先滚过整个
 * 对话区与会话列表。桌面三栏顺序不变（会话 / 对话 / 参数）。
 */

/**
 * 票 177 明写的四组切换按钮（维度 / 指标 / 热力图区间 / 热力图指标）：
 * 窄屏下每组都要横向不出屏、看得见、点得动（不被别的层盖住）。
 */
async function assertDashboardToggleGroups(page, width, fixtures) {
  await ensureFlowSeeded(page, fixtures);
  await goto(page, "/dashboard");
  const names = ["维度", "指标", "热力图区间", "热力图指标"];
  const summary = [];
  for (const name of names) {
    const group = page.locator('[aria-label="' + name + '"]').first();
    assert((await group.count()) > 0, width + " 看板找不到切换按钮组：" + name);
    await group.scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    const info = await group.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const items = [...node.querySelectorAll('[role="radio"], button')].map((item) => {
        const ibox = item.getBoundingClientRect();
        const hit = document.elementFromPoint(
          ibox.left + ibox.width / 2,
          ibox.top + ibox.height / 2,
        );
        return {
          text: (item.textContent || "").trim(),
          width: Math.round(ibox.width),
          height: Math.round(ibox.height),
          hit: hit === item || item.contains(hit),
        };
      });
      return {
        inViewport: box.left >= -1 && box.right <= window.innerWidth + 1,
        items,
      };
    });
    assert(info.inViewport, width + " 看板切换按钮组横向出屏：" + name);
    assert(info.items.length > 0, width + " 看板切换按钮组没有可点项：" + name);
    const blocked = info.items.filter((item) => !item.hit);
    assert(
      blocked.length === 0,
      width + " 看板切换按钮组有被盖住点不着的项（" + name + "）：" +
        blocked.map((item) => item.text).join("、"),
    );
    summary.push(name + " " + info.items.length + " 项");
  }
  return summary.join("；");
}
async function assertPlaygroundNarrow(page, width, height) {
  await goto(page, "/playground");
  const params = page.locator('[data-slot="playground-params"]');
  const chat = page.locator('[data-slot="playground-chat"]');
  assert(await visible(params), width + " 下找不到参数面板（data-slot=playground-params）");
  assert(await visible(chat), width + " 下找不到对话区（data-slot=playground-chat）");
  const pbox = await params.boundingBox();
  const cbox = await chat.boundingBox();
  assert(pbox !== null && cbox !== null, width + " 下量不到参数面板/对话区位置");
  if (width < 1024) {
    assert(
      pbox.y < cbox.y,
      width + " 下参数面板应排在对话区之前：参数 y=" + Math.round(pbox.y) + "，对话 y=" + Math.round(cbox.y),
    );
    assert(pbox.y < height - 120, width + " 下参数面板首屏不可达：y=" + Math.round(pbox.y) + "，视口高 " + height);
    const title = params.getByText("参数", { exact: true }).first();
    const tbox = (await title.count()) > 0 ? await title.boundingBox() : null;
    assert(tbox !== null && tbox.y + tbox.height <= height, width + " 下参数面板标题不在首屏内");
    await shot(page, width + "-playground-params-first");
    return "参数面板 y=" + Math.round(pbox.y) + " 在对话区 y=" + Math.round(cbox.y) + " 之前，标题首屏可见（视口高 " + height + "）";
  }
  assert(cbox.x < pbox.x, width + " 下桌面三栏顺序变了：对话 x=" + Math.round(cbox.x) + "，参数 x=" + Math.round(pbox.x));
  return "桌面三栏：对话 x=" + Math.round(cbox.x) + " 在参数 x=" + Math.round(pbox.x) + " 左侧";
}

async function main() {
  assertIsolationPort(baseUrl());
  console.log("W6 响应式矩阵：" + baseUrl() + " → " + rel(OUT));
  const staticResult = staticAudit();
  await test("static.breakpoints", "静态断点审计（只用 Tailwind 默认五档、无裸 min/max）", () => {
    assert(staticResult.violations.length === 0, "发现断点违规：\n" + staticResult.violations.join("\n"));
    return "src 下无自定义断点 token（壳层流式，票 113）、无 min-[…]/max-[…] 裸断点、无 xxl: 变体";
  });
  await test("static.tokens", "响应式容器 token 就位（chart 240/320/360 + table）", () => {
    assert(staticResult.missing.length === 0, "缺少响应式容器 token：\n" + staticResult.missing.join("\n"));
    return "chart 15rem(240)/20rem(320)/22.5rem(360) + chart-frame + table-responsive";
  });

  if (BASE_URL_FLAG) {
    console.log("使用外部站点：" + BASE_URL_FLAG + "（不启动隔离服务）");
  } else {
    console.log("启动隔离站点 127.0.0.1:" + PORT + "（临时 SQLite，不触碰 3700/3600）…");
    await startIsolatedServer();
    console.log("隔离站点就绪：" + baseUrl());
  }

  const playwright = await loadPlaywright();
  if (!playwright) {
    throw new MatrixError("找不到 playwright / playwright-core；先在 web 包安装依赖");
  }
  const launched = await launchBrowser(playwright, { channel: CHANNEL, headed: HEADED });
  browser = launched.browser;
  console.log("浏览器：" + JSON.stringify(launched.options));

  // 登录页：每个视口独立（未登录）上下文。
  for (const viewport of VIEWPORTS) {
    await test("login." + viewport.label, viewport.label + " 登录页提交按钮可见", async () => {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        baseURL: baseUrl(),
        locale: "zh-CN",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(PLAYWRIGHT_TIMEOUT);
      try {
        // 登录页没有 main 容器，不走 settle 的 main 等待。
        await page.goto(baseUrl() + "/login", { waitUntil: "domcontentloaded", timeout: 30_000 });
        await page.waitForTimeout(500);
        const submit = page.locator('button[type="submit"]');
        assert(await visible(submit), viewport.label + " 登录页提交按钮不可见");
        const box = await boxOf(submit);
        assertInViewport(box, viewport.width, viewport.height, "登录页提交按钮");
        const doc = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
        assert(doc.scrollWidth <= doc.innerWidth + 1, viewport.label + " 登录页水平溢出：" + doc.scrollWidth + " > " + doc.innerWidth);
        await shot(page, viewport.label + "-login");
        return "提交按钮 y=" + Math.round(box.y) + " … " + Math.round(box.y + box.height) + "（视口高 " + viewport.height + "）";
      } finally {
        await context.close();
      }
    });
  }

  // W6 ticket 12：登录页专项（未登录独立上下文，不污染主矩阵会话）。
  await test("login.theme.375", "375 登录页三态主题切换与持久化", () => assertLoginTheme(375, 667));
  await test("login.theme.667x375", "667×375 横屏登录页三态主题切换可见", () => assertLoginTheme(667, 375));
  await test("login.theme.768", "768 登录页三态主题切换与持久化", () => assertLoginTheme(768, 1024));
  await test("login.theme.1536", "1536 登录页三态主题切换与持久化", () => assertLoginTheme(1536, 864));
  await test("login.widths", "登录框三档宽度 360/400/420（640/768/1536 实测，W10 review-14 收窄）", () => assertLoginWidths());
  await test("login.password-toggle", "375 登录页密码显隐切换与 aria-pressed", () => assertLoginPasswordToggle(375));
  await test("login.error-zero-shift", "375 登录失败表单零位移、错误进顶部单槽位、字段标红、详情进通知中心", () =>
    assertLoginErrorZeroShift(375, 667));
  // 票 198：矮视口横屏（高 375，触发 max-height:480px 压缩）下槽位文字必须完整可见。
  await test("login.error-zero-shift.landscape", "667×375 横屏登录失败槽位可见、表单零位移（max-height:480px 档）", () =>
    assertLoginErrorZeroShift(667, 375));
  await test("login.landscape", "667×375 横屏提交按钮免滚可见可点", () => assertLoginLandscapeSubmit());
  await test("login.flow.regression", "登录成功与失败流程回归", () => assertLoginFlowRegression());
  await test(
    "login.theme.persist-after-login",
    "OS 深色下登录页选浅色并登录：控制台保持浅色、顶栏一致且写入服务端偏好（规范 15.1 / 2.7）",
    () => assertLoginThemePersistAfterLogin(),
  );

  // 登录一次，后续只改视口；cookie 与 localStorage 在同一上下文内保持。
  const context = await browser.newContext({
    viewport: { width: VIEWPORTS[0].width, height: VIEWPORTS[0].height },
    baseURL: baseUrl(),
    locale: "zh-CN",
  });
  // 通知中心票 60 起只读 GET /api/v1/notifications；确定性行由专项里的
  // page.route 拦截接口返回，不再往 localStorage 播种。
  const page = await context.newPage();
  page.setDefaultTimeout(PLAYWRIGHT_TIMEOUT);
  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    // 票 123：404 之类资源消息必须带 URL 才能判断是产品资源还是浏览器噪声。
    const url = message.location()?.url || "";
    if (text.includes("Download the React DevTools") || text.includes("ResizeObserver loop")) return;
    if (text.includes("401") || text.includes("Unauthorized")) return;
    // 网络层资源消息不算 console 回归：错误治理（ticket 07）把 5xx 呈现为页面内联
    // 错误/通知中心，public-edit.regression 会真实触发一次模拟 500（与上方 401 排除同因）。
    if (/Failed to load resource/.test(text) && /status of 5\d\d/.test(text)) return;
    consoleErrors.push(url ? text + " @ " + url : text);
  });
  page.on("pageerror", (error) => consoleErrors.push("pageerror: " + String(error)));
  let fixtures = null;
  try {
    await login(page);
    fixtures = await seedFixtures(page);
    console.log("测试数据：user=" + fixtures.username + " upstream=" + fixtures.upstreamName);

    for (const viewport of VIEWPORTS) {
      const { label, width, height } = viewport;
      await page.setViewportSize({ width, height });
      await test("shell." + label, label + " 侧栏开合与主内容宽度", async () => {
        await goto(page, "/users");
        await assertSidebar(page, width, height);
        return width < 1024
          ? "汉堡开合正常，主内容 " + width + "px 不被常驻侧栏挤压"
          : "桌面侧栏常驻且 240↔64 折叠正常";
      });
      await test("topbar." + label, label + " 顶栏主题/通知/刷新/用户菜单可见可点", async () => {
        await goto(page, "/users");
        await assertTopbarCluster(page, width);
        return "四项操作均可见并完成一次真实点击";
      });
      await test("table." + label, label + " 表格横滚 + 冻结操作列可达", async () => {
        return await assertTable(page, width, height, fixtures);
      });
      // 票 166：此前完全没进矩阵的五类页面（设置/运营设置/快速上手/模型试验/上游详情）。
      for (const spec of MATRIX_PAGES) {
        await test("page." + spec.id + "." + label, label + " " + spec.label + "页渲染且无横向溢出", () =>
          assertPageCoverage(page, spec, width, height, fixtures));
      }
      // 票 166（用户故事 35）：模型试验窄屏参数面板首屏可达；桌面三栏顺序不变。
      await test("playground.order." + label, label + " 模型试验参数面板排布（窄屏首屏 / 桌面三栏）", () =>
        assertPlaygroundNarrow(page, width, height));
      // 票 125：手机高度收口（筛选收起 / 紧凑分页 / 表体三行下限）。
      await test("logs.mobile." + label, label + " 日志表横滚 + 可见数据列 + 窄屏高度（筛选收起、紧凑分页、表体三行）", () =>
        assertLogsNarrowHeight(page, width, height));
      // 票 208：宽屏筛选行专项——时间控件固定一档宽（占两列/占三列实测装不下后按票面回退口径落地）、区间完整可见。
      // 档位写死为桌面栅格生效的全部五档（1024/1280/1536/1920/2560），不挑档。
      if (width >= 1024) {
        await test("logs.filter-row." + label, label + " 日志时间控件固定一档宽 384px、区间完整可见、五个筛选项同处第一行", () =>
          assertLogsFilterRowGrid(page, width));
      }
      // 2026-12-16 列定义统一回归：客户端筛选按列值过滤 + 字符串列首次点击升序。
      if (width >= 1024) {
        await test("users.client-filter." + label, label + " 用户树视图客户端筛选按列值过滤 + 首次点击升序（列定义统一回归）", () =>
          assertUsersClientFilter(page, width, fixtures));
      }
      // 票 177：看板窄屏（375/768）——8 个分位数字、页头动作、热力图读得清。
      if (width === 375 || width === 768) {
        await test("dashboard.narrow." + label, label + " 看板窄屏：分位数字完整可读、页头动作与热力图不出屏", () =>
          assertDashboardNarrow(page, width, height, fixtures));
        // 票 177 明写的四组切换按钮（维度 / 指标 / 热力图区间 / 热力图指标）。
        await test("dashboard.toggles." + label, label + " 看板四组切换按钮可见可点且不出屏", () =>
          assertDashboardToggleGroups(page, width, fixtures));
      }
      await test("dialog." + label, label + " 弹窗不超出视口且内容可滚", async () => {
        return await assertDialog(page, width, height);
      });
      // W14 票 113（规范 4.4、14.4）：1536/1920/2560 三档都验「外壳流式 + 内容块限宽」。
      if (width >= 1536) {
        await test("ultrawide." + label, label + " 超宽屏：外壳流式铺满、限宽下沉到内容块，指标卡 " + (width >= 1536 ? "6 列（6+2）" : "4 列（4+4）"), () =>
          assertUltrawide(page, width, height));
      }
      if (width === 375) {
        await test("dialog.375x400", "375×400 短视口弹窗可滚、不裁提交区", () => assertShortViewportDialog(page));
        await test("touch.375", "375 粗指针触控目标 ≥44px、行高 ≥40px、开关视觉 36×20 且两态可辨", () => assertCoarsePointer(page, fixtures));
        // W6 ticket 13：通知中心窄屏专项（占满可用宽度 + 时间行尾 + 单行省略 + hover 详情 + 清空可点）。
        await test("notification.375", "375 通知中心窄屏可操作与紧凑行布局", () => assertNotificationCenterNarrow(page));
      }
      if (width === 375 || width === 768) {
        await test("drawer." + label, label + " 上游模型抽屉不超出视口且内容可滚", () => assertDrawer(page, width, height));
        // W6 ticket 10：模型管理两张表的表格专项（横滚 + 冻结操作列 + 贴边 + 关闭置尾）。
        await test("models-table.upstream." + label, label + " 上游模型表横滚 + 操作列贴边可操作 + 关闭行置尾", () =>
          assertModelsTabTable(page, width, fixtures, "upstream"));
        await test("models-table.public." + label, label + " 公开模型表横滚 + 操作列贴边可操作", () =>
          assertModelsTabTable(page, width, fixtures, "public"));
        // W6 ticket 11：全站其余数据表的表格专项（横滚 + 冻结操作列 + 贴边 + 关闭置尾 + 显式排序尊重排序）。
        await test("rollout-table.client-keys." + label, label + " 连接密钥表横滚 + 贴边 + 关闭行置尾 + 显式排序尊重排序", () =>
          assertClientKeysRollout(page, width, fixtures));
        await test("rollout-table.upstreams." + label, label + " 上游渠道表横滚 + 贴边 + 关闭行置尾", () =>
          assertRolloutTable(page, width, fixtures, {
            key: "upstreams", path: "/upstreams", label: "上游渠道表", actionButton: "编辑",
            rowText: fixtures.rollout?.openUpstreamName,
            openRowText: fixtures.rollout?.openUpstreamName,
            closedRowText: fixtures.rollout?.closedUpstreamName,
          }));
        await test("rollout-table.users." + label, label + " 用户表列表视图关闭行置尾 + 贴边", () =>
          assertUsersRollout(page, width, fixtures));
        await test("rollout-table.logs." + label, label + " 日志表排序三态图标 + 横滚容器", () =>
          assertLogsRollout(page, width, fixtures));
        await test("rollout-table.audits." + label, label + " 审计表横滚 + 冻结操作列贴边", () =>
          assertRolloutTable(page, width, fixtures, {
            key: "audits", path: "/audits", label: "审计表", actionButton: "详情", rowText: "admin",
          }));
        await test("rollout-table.roles." + label, label + " 角色表横滚 + 冻结操作列贴边", () =>
          assertRolloutTable(page, width, fixtures, {
            key: "roles", path: "/users?tab=roles", label: "角色表", actionButton: "查看权限",
            // 角色行内容窄，768 下本就放得下：只要求容器可横滚，不强制溢出。
            expectOverflow: false,
          }));
        await test("rollout-table.pricing." + label, label + " 价目表横滚 + 操作列贴边", () =>
          assertRolloutTable(page, width, fixtures, {
            key: "pricing", path: "/models?tab=pricing", label: "价目表", actionButton: null,
            rowText: fixtures.upstreamModelName, seedModels: true,
          }));
        await test("rollout-table.config-revisions." + label, label + " 配置版本表横滚 + 冻结操作列贴边", () =>
          assertRolloutTable(page, width, fixtures, {
            key: "config-revisions", path: "/gateway-policies?tab=revisions", label: "配置版本表", actionButton: "详情",
            // 版本行内容窄：只要求容器可横滚；有行时验冻结/贴边，空表只验容器。
            expectOverflow: false,
          }));
      }
      // W6 ticket 14：公开模型编辑页专项（375/768 堆叠 + 保存入口可见；1536 桌面紧凑布局
      // + 变脏零位移）；保存/错误回滚回归只在 1536 跑一次（改名不回滚 fixtures，视口档末尾）。
      if (width === 375 || width === 768 || width === 1536) {
        await test("public-edit." + label, label + " 公开模型编辑页紧凑布局与脏标记零位移", () =>
          assertPublicModelEdit(page, width, fixtures));
        if (width === 1536) {
          await test("public-edit.regression", "公开模型保存与错误回滚回归（贴底保存栏）", () =>
            assertPublicModelSaveRollback(page, fixtures));
        }
        // W6 ticket 15：成员编排专项——1536 全量行内编辑 + 大列表预算；375 堆叠 + chip 加入。
        if (width === 375 || width === 1536) {
          await test("member-board." + label, label + " 成员编排行内编辑与分组候选", () =>
            assertMemberBoard(page, width, fixtures));
        }
      }
      // W6 ticket 17：分流搜索专项（375 窄屏堆叠布局 + 1536 桌面轴右/搜索左，
      // 两档都断言入口、高度稳定、搜索高亮、仅显示链与清除恢复）。
      if (width === 375 || width === 1536) {
        await test("flow-search." + label, label + " 分流图搜索聚焦专项（入口/高度/轴右搜索左/仅显示链）", () =>
          assertFlowSearch(page, width, fixtures));
      }
    }
    await test("runtime.console", "六档交互无新增 console error / 未捕获异常", () => {
      assert(consoleErrors.length === 0, "console/page error：" + consoleErrors.slice(0, 5).join(" | "));
      return "console error 0 条";
    });
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
    browser = null;
  }
}

function writeReport() {
  const pass = results.filter((row) => row.status === "pass").length;
  const fail = results.filter((row) => row.status === "fail").length;
  const lines = [];
  lines.push("# W6 响应式矩阵报告（ticket 09）");
  lines.push("");
  lines.push("- 时间：" + new Date().toISOString());
  lines.push("- Base：" + baseUrl());
  lines.push("- 视口：" + VIEWPORTS.map((item) => item.width + "×" + item.height).join(" / "));
  lines.push("- 结果：PASS " + pass + " / FAIL " + fail + " / 共 " + results.length);
  lines.push(
    "- 已知失败复现：" +
      KNOWN_NARROW_FAILURES.filter((known) => results.some((row) => row.id === known.id && row.status === "fail")).length +
      " / " +
      KNOWN_NARROW_FAILURES.length +
      "（窄三档夹具与环境问题，见本节末「已知失败」）",
  );
  lines.push("- 隔离站点日志：" + (serverLog ? "`" + rel(serverLog) + "`" : "未启动（--base-url）"));
  lines.push("");
  lines.push("| 检查 | 结果 | 说明 |");
  lines.push("| --- | --- | --- |");
  for (const row of results) {
    const detail = row.status === "fail" ? row.detail : row.detail || "";
    lines.push("| " + row.id + " | " + (row.status === "pass" ? "PASS" : "FAIL") + " | " + detail.replace(/\|/g, "/").replace(/\n/g, " ") + " |");
  }
  lines.push("");
  lines.push("## 已知失败（窄三档，具名）");
  lines.push("");
  lines.push(
    "票 166：窄三档（375/768/1536）那组既有失败是夹具与离线网关环境问题、无人认领" +
      "（open-work-2026-12-08 A-7），本波不追、也不当作合入阻塞。逐条对本次实跑结果：",
  );
  lines.push("");
  lines.push("| 用例 | 成因 | 归属 | 本次结果 |");
  lines.push("| --- | --- | --- | --- |");
  for (const known of KNOWN_NARROW_FAILURES) {
    const row = results.find((item) => item.id === known.id);
    const state =
      row === undefined ? "本次未跑到" : row.status === "fail" ? "复现（已知，不算新缺陷）" : "本次 PASS（未复现）";
    lines.push("| " + known.id + " | " + known.cause + " | " + known.owner + " | " + state + " |");
  }
  lines.push("");
  lines.push("表外出现的新失败按上面的 FAIL 行逐条查，不要塞回这张表。");
  lines.push("");
  lines.push("## 证据");
  lines.push("");
  for (const row of results) {
    if (row.evidence.length === 0) continue;
    lines.push("- " + row.id + "：" + row.evidence.map((item) => "`" + item + "`").join(" "));
  }
  fs.writeFileSync(path.join(OUT, "report.md"), lines.join("\n"));
  fs.writeFileSync(
    path.join(OUT, "report.json"),
    JSON.stringify({ base: baseUrl(), viewports: VIEWPORTS, serverLog: serverLog ? rel(serverLog) : "", results }, null, 2),
  );
  return { pass, fail };
}

main()
  .then(() => {
    const { pass, fail } = writeReport();
    console.log("");
    console.log("PASS " + pass + " · FAIL " + fail + " · 证据 " + rel(OUT));
    process.exitCode = fail > 0 ? 1 : 0;
  })
  .catch((error) => {
    console.error("矩阵环境错误：" + String((error && error.stack) || error));
    if (serverLog) console.error("\n隔离站点日志尾部：\n" + tailServerLog());
    process.exitCode = 2;
  })
  .finally(() => {
    if (browser) void browser.close().catch(() => {});
    stopIsolatedServer();
  });
