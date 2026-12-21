#!/usr/bin/env node
/**
 * W16 票 206 验收：分区卡片的标题分隔线与下方内容不再贴死。
 *
 * 缺陷形态（2026-12-19 裁定的缺陷级检查）：SectionCard 的内容区是 ui/card 的
 * CardContent（cardPadding(size) + pt-0），上内边距为 0，标题分隔线紧贴下方内容。
 * 修复落在分区卡片这一层（web/src/components/governance/panel.tsx），根节点带
 * data-slot="section-card" 供本用例与票 210 的 G-21 结构断言定位；卡片内容原语
 * （web/src/components/ui/card.tsx）本体不改。
 *
 * 测量口径（票面裁定）：断言分区卡片内容区的计算样式上内边距大于 0；
 * 不量两元素的像素差（会被行高与字体差异带偏）。不锁具体数值。
 *
 * 覆盖（按规则修，用例抽查六处真实页面；超宽屏原型页用同一生产组件，随原语生效）：
 *   公开模型编辑页、运营设置·系统状态、运营设置·汇率、
 *   网关策略·流量策略（只读摘要）、网关策略·护栏、网关策略·MCP。
 *   网关策略的「配置版本」页签不走该原语（票面已核），不在覆盖里。
 *
 * 运行（先构建 dist 到临时目录，不要写 web/dist）：
 *   cd web && npx vite build --outDir <临时目录>/dist --emptyOutDir
 *   node ops/checks/acceptance/w16_t206_section_card_spacing.mjs --web-root <临时目录>
 *
 * 退出码：0 全部 PASS；1 有 FAIL；2 环境/依赖未就绪。
 * 证据：默认写 ops/checks/.logs/acceptance/w16-t206-section-card-spacing-<时间戳>/（不入库）；--out 可覆盖。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { launchBrowser, loadPlaywright, parseCred, parseFlags, stamp } from "../lib/cli.mjs";
import { openSession, settle } from "../lib/session.mjs";
import { createIsolatedSite } from "../lib/isolated-site.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const WEB_ROOT = path.join(ROOT, "web");
const API_ROOT = path.join(ROOT, "api");

const flags = parseFlags(process.argv.slice(2));
const API_PORT = Number(flags.get("api-port") || process.env.W16_T206_API_PORT || 3945);
const WEB_PORT = Number(flags.get("web-port") || process.env.W16_T206_WEB_PORT || 3946);
const HEADED = flags.has("headed");
const CHANNEL = flags.get("channel") || process.env.PLAYWRIGHT_CHANNEL || "";
const ADMIN_CRED = parseCred(flags.get("admin") || process.env.W16_T206_ADMIN, { user: "admin", pass: "admin" });
const SITE_WEB_ROOT = path.resolve(flags.get("web-root") || WEB_ROOT);
const OUT = path.resolve(
  flags.get("out") ||
    process.env.W16_T206_OUT ||
    path.join(ROOT, "ops", "checks", ".logs", "acceptance", "w16-t206-section-card-spacing-" + stamp()),
);
fs.mkdirSync(OUT, { recursive: true });

const VIEWPORT = { width: 1440, height: 900 };
const results = [];
const measurements = [];
let currentEvidence = [];
let browser = null;
class CheckError extends Error {}

function assert(condition, message) {
  if (!condition) throw new CheckError(message);
}
function rel(target) {
  return path.relative(ROOT, target).replace(/\\/g, "/");
}
async function test(id, name, fn) {
  currentEvidence = [];
  try {
    const detail = await fn();
    results.push({ id, name, status: "pass", detail: detail || "", evidence: currentEvidence.slice() });
    console.log("PASS " + id + (detail ? " / " + detail : ""));
    return true;
  } catch (error) {
    const message = String((error && error.message) || error);
    results.push({ id, name, status: "fail", detail: message, evidence: currentEvidence.slice() });
    console.log("FAIL " + id + " / " + message);
    return false;
  }
}
async function shot(page, name) {
  const file = path.join(OUT, name + ".png");
  await page.screenshot({ path: file, fullPage: false });
  currentEvidence.push(rel(file));
  return rel(file);
}

const isolatedSite = createIsolatedSite({
  apiRoot: API_ROOT,
  webRoot: SITE_WEB_ROOT,
  apiPort: API_PORT,
  webPort: WEB_PORT,
  outDir: path.join(OUT, "server"),
  dbName: "w16-t206.db",
  secretKey: "w16-t206-acceptance-only",
  adminCred: ADMIN_CRED,
});

async function openAdminSession(base) {
  const session = await openSession(browser, { base, apiBase: base, role: "admin", viewport: VIEWPORT });
  const outcome = await session.login(ADMIN_CRED);
  assert(outcome.ok, "登录失败：" + outcome.message);
  return session;
}

/**
 * 单页断言：页面上每个分区卡片的内容区，计算样式上内边距必须大于 0。
 * 只认 data-slot="section-card" 根下的卡片内容原语（data-slot="card-content"）。
 * 只量当前可见的卡片：网关策略页三个面板常挂载，非活动面板带 hidden，
 * 隐藏面板里的卡片在它自己的页签那一路已经量过。
 */
async function assertSectionCardContentSpacing(session, route, label, waitSelector) {
  const page = session.page;
  await page.goto(session.base + route, { waitUntil: "domcontentloaded" });
  await settle(page, { quietMs: 400 });
  const waitTarget = waitSelector || '[data-slot="section-card"]:visible';
  await page.locator(waitTarget).first().waitFor({ state: "visible", timeout: 15000 });

  const readout = await page.evaluate(() => {
    const isVisible = (element) =>
      typeof element.checkVisibility === "function"
        ? element.checkVisibility()
        : element.offsetParent !== null || element.getClientRects().length > 0;
    const cards = [...document.querySelectorAll('[data-slot="section-card"]')].filter(isVisible);
    return cards.map((card) => {
      const content = card.querySelector(':scope > [data-slot="card-content"]');
      if (!content) return { title: "", topPadding: -1, hasContent: false };
      const title = card.querySelector("h3")?.textContent?.trim() || "";
      const topPadding = Number.parseFloat(getComputedStyle(content).paddingTop);
      return { title, topPadding, hasContent: true };
    });
  });
  assert(readout.length >= 1, label + "：页面上没有可见的分区卡片（data-slot=section-card）");
  for (const card of readout) {
    assert(card.hasContent, label + "「" + card.title + "」：卡片根下没有卡片内容原语（data-slot=card-content）");
    assert(
      Number.isFinite(card.topPadding) && card.topPadding > 0,
      label + "「" + card.title + "」：内容区计算样式上内边距为 " + card.topPadding + "px，应大于 0（分隔线与下方内容贴死，规范 6.4 / 7.8）",
    );
    measurements.push(label + "「" + card.title + "」内容区 paddingTop = " + card.topPadding + "px");
  }
  await shot(page, label + "-light-1440x900");
  return readout.length + " 张分区卡片，paddingTop " + readout.map((card) => card.topPadding).join("/") + "px";
}

/**
 * 回归：卡片内容原语本体未改（票 206 验收项）。分区卡片只覆写自己的内容区间距，
 * 普通卡片（Card + CardHeader + CardContent，如看板 ChartCard）的内容区仍保留
 * 原语的 pt-0（计算样式上内边距 0），不随本票一起变大。
 */
async function assertPlainCardContentUnchanged(session, route, label) {
  const page = session.page;
  await page.goto(session.base + route, { waitUntil: "domcontentloaded" });
  await settle(page, { quietMs: 400 });
  await page
    .locator('[data-slot="card"] [data-slot="card-content"]:visible')
    .first()
    .waitFor({ state: "visible", timeout: 15000 });

  const readout = await page.evaluate(() => {
    const isVisible = (element) =>
      typeof element.checkVisibility === "function"
        ? element.checkVisibility()
        : element.offsetParent !== null || element.getClientRects().length > 0;
    const contents = [...document.querySelectorAll('[data-slot="card"] [data-slot="card-content"]')].filter(isVisible);
    return contents.map((content) => {
      const card = content.closest('[data-slot="card"]');
      const title = card?.querySelector("h3")?.textContent?.trim() || "";
      const topPadding = Number.parseFloat(getComputedStyle(content).paddingTop);
      return { title, topPadding };
    });
  });
  assert(readout.length >= 1, label + "：页面上没有可见的普通卡片内容区（data-slot=card-content）");
  for (const card of readout) {
    assert(
      Number.isFinite(card.topPadding) && card.topPadding === 0,
      label + "「" + card.title + "」：普通卡片内容区计算样式上内边距为 " + card.topPadding + "px，应保持卡片内容原语的 pt-0 不变（票 206）",
    );
    measurements.push(label + "「" + card.title + "」普通卡片内容区 paddingTop = " + card.topPadding + "px");
  }
  return readout.length + " 张普通卡片，paddingTop " + readout.map((card) => card.topPadding).join("/") + "px";
}

async function runChecks(base) {
  const session = await openAdminSession(base);

  const pick = (payload) => (Array.isArray(payload) ? payload : payload && Array.isArray(payload.items) ? payload.items : []);
  const publicModels = pick((await session.apiGet("/api/v1/public-models")).body);
  assert(publicModels[0], "种子数据里没有公开模型（隔离站点 seed_demo 失败？）");
  const publicModelId = String(publicModels[0].id);

  await test("section-card.content-top-padding", "分区卡片内容区计算样式上内边距大于 0，普通卡片内容原语保持 pt-0（六处抽查，不量像素差）", async () => {
    const notes = [];
    notes.push("公开模型编辑：" + (await assertSectionCardContentSpacing(session, "/models/public/" + publicModelId, "公开模型编辑")));
    notes.push("运营设置·系统状态：" + (await assertSectionCardContentSpacing(session, "/ops-settings/runtime", "运营设置-系统状态")));
    notes.push("运营设置·汇率：" + (await assertSectionCardContentSpacing(session, "/ops-settings/fx", "运营设置-汇率")));
    notes.push("网关策略·流量策略：" + (await assertSectionCardContentSpacing(session, "/gateway-policies", "网关策略-流量策略")));
    notes.push("网关策略·护栏：" + (await assertSectionCardContentSpacing(session, "/gateway-policies?tab=guardrails", "网关策略-护栏")));
    notes.push("网关策略·MCP：" + (await assertSectionCardContentSpacing(session, "/gateway-policies?tab=mcp", "网关策略-MCP")));
    notes.push("看板普通卡片（内容原语未改）：" + (await assertPlainCardContentUnchanged(session, "/dashboard", "看板")));
    return notes.join("；");
  });

  await session.close();
}

async function main() {
  if ([API_PORT, WEB_PORT].some((port) => [3700, 3600, 8000].includes(port))) {
    console.error("拒绝在 3700/3600/8000 上运行（隔离端口应为 " + API_PORT + "/" + WEB_PORT + "）");
    process.exitCode = 2;
    return;
  }
  const playwright = await loadPlaywright();
  if (!playwright) {
    console.error("未找到 playwright / playwright-core（先在 web 目录 npm install）");
    process.exitCode = 2;
    return;
  }
  let base;
  try {
    base = await isolatedSite.start();
    console.log("隔离站点已起：" + base + "（API " + API_PORT + "，webRoot " + SITE_WEB_ROOT + "）");
  } catch (error) {
    console.error(String((error && error.message) || error));
    process.exitCode = 2;
    return;
  }
  const launched = await launchBrowser(playwright, { channel: CHANNEL, headed: HEADED });
  browser = launched.browser;
  try {
    await runChecks(base);
  } catch (error) {
    console.error(String((error && error.message) || error));
    results.push({ id: "run", name: "验收脚本执行", status: "fail", detail: String((error && error.message) || error), evidence: [] });
  } finally {
    if (browser) await browser.close().catch(() => {});
    isolatedSite.stop();
  }
  const failed = results.filter((row) => row.status === "fail");
  const report = [
    "# W16 票 206 · 分区卡片分隔线与内容间距 浏览器验收",
    "",
    "- 时间：" + new Date().toISOString(),
    "- 站点：" + base,
    "- webRoot：" + SITE_WEB_ROOT,
    "- 视口：" + VIEWPORT.width + "×" + VIEWPORT.height + "（channel " + (CHANNEL || "默认") + "）",
    "- 测量口径：分区卡片内容区（data-slot=card-content）的计算样式 paddingTop > 0，不量两元素像素差",
    "- 结果：" + (results.length - failed.length) + "/" + results.length + " 通过",
    "",
    "## 断言结果",
    "",
    ...results.map(
      (row) =>
        "- " + (row.status === "pass" ? "PASS " : "FAIL ") + row.id + " · " + row.name + (row.detail ? " / " + row.detail : "") +
        (row.evidence.length > 0 ? " / " + row.evidence.join(", ") : ""),
    ),
    "",
    "## 度量",
    "",
    ...measurements.map((line) => "- " + line),
    "",
  ].join("\n");
  fs.writeFileSync(path.join(OUT, "report.md"), report, "utf8");
  console.log("报告：" + path.join(OUT, "report.md"));
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(String((error && error.stack) || error));
  process.exitCode = 1;
});
