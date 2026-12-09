#!/usr/bin/env node
/**
 * W13 票 95 验收：表单页保存位置、必填标注与改密/密钥的密码显示切换。
 *
 * 覆盖票面验收项：
 *   1. 上游详情 / 公开模型 / 网关策略三处整页保存移到底部常驻操作栏（data-slot=save-bar），页头不再有保存；
 *   2. 必填：表单顶部「* 为必填项」+ 标签星号（ui/field 的 RequiredFieldsNote / RequiredMark）；
 *   3. 改密对话框三个密码框都是 PasswordInput（显示/隐藏切换按钮带 aria-label），必填星号与禁用原因在位；
 *   4. 三页整页截图：1440×900 浅色 + 深色，底栏可见。
 *
 * 运行（先构建 dist 到临时目录）：
 *   cd web && npx vite build --outDir C:/Users/microsoft/worksapce/webdev/w13-tmp/build95/dist --emptyOutDir
 *   node ops/checks/acceptance/w13_t95_form_pages.mjs --web-root C:/Users/microsoft/worksapce/webdev/w13-tmp/build95
 *
 * 退出码：0 全部 PASS；1 有 FAIL；2 环境/依赖未就绪。
 * 证据：默认写 ops/checks/.logs/acceptance/w13-t95-form-pages-<时间戳>/（已忽略，不入库）；--out 可覆盖。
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
const API_PORT = Number(flags.get("api-port") || process.env.W13_T95_API_PORT || 3925);
const WEB_PORT = Number(flags.get("web-port") || process.env.W13_T95_WEB_PORT || 3926);
const HEADED = flags.has("headed");
const CHANNEL = flags.get("channel") || process.env.PLAYWRIGHT_CHANNEL || "";
const ADMIN_CRED = parseCred(flags.get("admin") || process.env.W13_T95_ADMIN, { user: "admin", pass: "admin" });
const SITE_WEB_ROOT = path.resolve(flags.get("web-root") || WEB_ROOT);
const OUT = path.resolve(
  flags.get("out") ||
    process.env.W13_T95_OUT ||
    path.join(ROOT, "ops", "checks", ".logs", "acceptance", "w13-t95-form-pages-" + stamp()),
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
  const started = Date.now();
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
function measure(label, box) {
  measurements.push(label + " = " + ["x=" + Math.round(box.x), "y=" + Math.round(box.y), "w=" + Math.round(box.width), "h=" + Math.round(box.height)].join(" "));
  return box;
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
  dbName: "w13-t95.db",
  secretKey: "w13-t95-acceptance-only",
  adminCred: ADMIN_CRED,
});

async function openAdminSession(base) {
  const session = await openSession(browser, { base, apiBase: base, role: "admin", viewport: VIEWPORT });
  const outcome = await session.login(ADMIN_CRED);
  assert(outcome.ok, "登录失败：" + outcome.message);
  return session;
}

/** 读两个 id：上游渠道与公开模型各取第一条（种子数据由隔离站点 seed_demo 提供）。 */
async function readSeedIds(session) {
  const pick = (payload) => (Array.isArray(payload) ? payload : payload && Array.isArray(payload.items) ? payload.items : []);
  const upstreams = pick((await session.apiGet("/api/v1/upstreams")).body);
  const publicModels = pick((await session.apiGet("/api/v1/public-models")).body);
  return {
    upstreamId: upstreams[0] ? String(upstreams[0].id) : null,
    publicModelId: publicModels[0] ? String(publicModels[0].id) : null,
  };
}

/** 贴底操作栏必须可见、贴住视口底部，且页头没有保存区。 */
async function assertSaveBar(page, label) {
  const bar = page.locator('[data-slot="save-bar"]').first();
  await bar.waitFor({ state: "visible", timeout: 15000 });
  const box = measure(label + ".save-bar", await bar.boundingBox());
  assert(box.y + box.height <= VIEWPORT.height + 1, label + "：贴底保存栏超出视口底部（y+h=" + Math.round(box.y + box.height) + "）");
  assert(box.y > VIEWPORT.height / 2, label + "：保存栏没有贴在页面底部（y=" + Math.round(box.y) + "）");
  const saveButton = bar.getByRole("button", { name: /保存/ }).first();
  assert(await saveButton.isVisible(), label + "：底部保存栏里没有「保存」按钮");
  // 规范 4.2：表单页底部主按钮 lg(40)，同一保存栏里的次要按钮同档（票 95 修复）。
  const barButtons = bar.locator("button");
  const barButtonCount = await barButtons.count();
  for (let index = 0; index < barButtonCount; index += 1) {
    const button = barButtons.nth(index);
    if (!(await button.isVisible())) continue;
    const buttonBox = await button.boundingBox();
    if (!buttonBox) continue;
    const text = (await button.innerText()).replace(/\s+/g, " ").trim().slice(0, 20);
    measure(label + ".save-bar-button-" + index, buttonBox);
    assert(
      buttonBox.height >= 39,
      label + "：保存栏按钮「" + text + "」高度 " + Math.round(buttonBox.height) + "px，应为 lg(40)（规范 4.2）",
    );
  }
  assert((await page.locator('[data-slot="header-save"]').count()) === 0, label + "：页头仍渲染 header-save 保存区");
  return box;
}

/** 必填标注：表单顶部说明 + 标签星号。 */
async function assertRequired(page, label) {
  const note = page.getByText("* 为必填项", { exact: false }).first();
  await note.waitFor({ state: "visible", timeout: 15000 });
  const marks = await page.locator('[data-slot="required-mark"]').count();
  assert(marks >= 1, label + "：没有渲染必填星号（data-slot=required-mark）");
  return label + " 顶部说明 + " + marks + " 个星号";
}

async function gotoPage(session, route, waitSelector) {
  const page = session.page;
  await page.goto(session.base + route, { waitUntil: "domcontentloaded" });
  await settle(page, { quietMs: 400, requireControls: true });
  if (waitSelector) await page.locator(waitSelector).first().waitFor({ state: "visible", timeout: 15000 });
  return page;
}

async function setTheme(page, theme) {
  await page.evaluate((value) => localStorage.setItem("slipstream.theme", value), theme);
}

async function runChecks(base) {
  const session = await openAdminSession(base);
  const page = session.page;

  await page.goto(base + "/upstreams", { waitUntil: "domcontentloaded" });
  await settle(page, { quietMs: 400 });
  const ids = await readSeedIds(session);
  assert(ids.upstreamId, "种子数据里没有上游渠道（隔离站点 seed_demo 失败？）");
  assert(ids.publicModelId, "种子数据里没有公开模型（隔离站点 seed_demo 失败？）");

  try {
    await test("upstream-detail.save-bar", "上游详情：保存与测试连接在贴底常驻操作栏，页头无保存", async () => {
      const page = await gotoPage(session, "/upstreams/" + ids.upstreamId, '[data-slot="save-bar"]');
      const box = await assertSaveBar(page, "上游详情");
      const testConnection = page.locator('[data-slot="save-bar"]').getByRole("button", { name: /测试连接/ }).first();
      assert(await testConnection.isVisible(), "上游详情：底栏左侧缺「测试连接」");
      const required = await assertRequired(page, "上游详情");
      await shot(page, "upstream-detail-light-1440x900");
      return "底栏 y=" + Math.round(box.y) + "；" + required;
    });
  } catch (error) { /* 交给 finally 统计 */ }

  try {
    await test("public-model.save-bar", "公开模型：保存与未保存数量在贴底常驻操作栏，页头无保存", async () => {
      const page = await gotoPage(session, "/models/public/" + ids.publicModelId, '[data-slot="save-bar"]');
      const box = await assertSaveBar(page, "公开模型");
      const required = await assertRequired(page, "公开模型");
      await shot(page, "public-model-light-1440x900");
      return "底栏 y=" + Math.round(box.y) + "；" + required;
    });
  } catch (error) { /* 同上 */ }

  try {
    await test("gateway-policies.save-bar", "网关策略：试运行校验/保存在贴底常驻操作栏，三个分区共享一条保存链", async () => {
      const page = await gotoPage(session, "/gateway-policies", '[data-slot="save-bar"]');
      const box = await assertSaveBar(page, "网关策略");
      const bar = page.locator('[data-slot="save-bar"]').first();
      assert(await bar.getByRole("button", { name: /试运行校验/ }).first().isVisible(), "网关策略：底栏缺「试运行校验」");
      // 页面默认是只读摘要，点「编辑」进表单；必填字段属于「请求内重试 / 健康驱逐」子表单，默认关着，
      // 打开后再断言星号（断言完随即关回去，避免留下未保存改动）。
      await page.getByRole("button", { name: "编辑" }).first().click();
      await page.waitForTimeout(300);
      const retrySwitch = page.getByRole("switch", { name: "启用请求内重试" }).first();
      await retrySwitch.click();
      await page.waitForTimeout(300);
      const required = await assertRequired(page, "网关策略");
      await shot(page, "gateway-policies-light-1440x900");
      await retrySwitch.click();
      await page.waitForTimeout(300);
      return "底栏 y=" + Math.round(box.y) + "；" + required;
    });
  } catch (error) { /* 同上 */ }

  try {
    await test("change-password.password-input", "改密对话框：三个密码框统一 PasswordInput（显示/隐藏切换）且必填星号在位", async () => {
      const page = await gotoPage(session, "/settings", 'main');
      await page.getByRole("button", { name: /修改密码/ }).first().click();
      const dialog = page.getByRole("dialog").first();
      await dialog.waitFor({ state: "visible", timeout: 15000 });
      // 等弹窗入场动画结束再量宽度，否则量到的是动画中途的缩放值。
      await page.waitForTimeout(500);
      const passwordInputs = dialog.locator('input[type="password"]');
      const count = await passwordInputs.count();
      assert(count === 3, "改密对话框应有 3 个密码框，实际 " + count);
      const toggles = dialog.getByRole("button", { name: /显示密码|隐藏密码/ });
      assert((await toggles.count()) === 3, "改密对话框应有 3 个密码显示/隐藏切换，实际 " + (await toggles.count()));
      const marks = await dialog.locator('[data-slot="required-mark"]').count();
      assert(marks === 3, "改密对话框应有 3 个必填星号，实际 " + marks);
      const note = await dialog.getByText("* 为必填项", { exact: false }).count();
      assert(note >= 1, "改密对话框缺表单顶部「* 为必填项」");
      const save = dialog.getByRole("button", { name: /保存新密码/ }).first();
      assert(await save.isDisabled(), "密码框都为空时「保存新密码」应禁用");
      const title = await save.getAttribute("title");
      assert(title && title.length > 0, "禁用的「保存新密码」没有写原因（title 为空）");
      // 切换一次显示状态：同一个输入框的宽度不得变化（规范 12：切换只换图标，不换布局）。
      const oldField = dialog.locator("#change-password-old");
      const before = await oldField.boundingBox();
      await toggles.first().click();
      const after = await oldField.boundingBox();
      assert(Math.abs(before.width - after.width) < 1, "显示/隐藏切换改变了输入框宽度");
      await shot(page, "change-password-dialog-light-1440x900");
      return "3 个密码框 + 3 个切换，禁用原因：" + title;
    });
  } catch (error) { /* 同上 */ }

  // 深色主题：三页各一张整页截图（切换后底栏仍可见）。
  await test("shots.dark", "三页 1440×900 深色整页截图（底栏可见）", async () => {
    await setTheme(page, "dark");
    const routes = [
      ["/upstreams/" + ids.upstreamId, "upstream-detail", "上游详情"],
      ["/models/public/" + ids.publicModelId, "public-model", "公开模型"],
      ["/gateway-policies", "gateway-policies", "网关策略"],
    ];
    for (const [route, label, name] of routes) {
      const page2 = await gotoPage(session, route, '[data-slot="save-bar"]');
      const dark = await page2.evaluate(() => document.documentElement.classList.contains("dark"));
      assert(dark, name + "：切换深色失败（html 缺 dark class）");
      await assertSaveBar(page2, "(深色)" + name);
      await shot(page2, label + "-dark-1440x900");
    }
    await setTheme(page, "light");
    return "3 张深色截图";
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
    "# W13 票 95 · 表单页保存/必填/改密 浏览器验收",
    "",
    "- 时间：" + new Date().toISOString(),
    "- 站点：" + base,
    "- webRoot：" + SITE_WEB_ROOT,
    "- 视口：" + VIEWPORT.width + "×" + VIEWPORT.height + "（Edge channel " + (CHANNEL || "默认") + "）",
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
  process.exitCode = 2;
});
