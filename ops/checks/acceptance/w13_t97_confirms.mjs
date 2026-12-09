#!/usr/bin/env node
/**
 * W13 票 97 验收：确认框文案与加载态（ADR-053 / 规范 10.3、7.2、9.4）。
 *
 * 覆盖票面验收项：
 *   1. 批量删除上游渠道：普通确认，标题写对象与条数、描述写后果，按钮只写「删除」；
 *   2. 回滚旧版本：强确认，未输入「回滚」前确认按钮禁用，输入后才可用；
 *   3. 可逆操作（批量启用）不弹确认，直接执行；
 *   4. 重置连接密钥、重置他人密码：普通确认写清影响条数；
 *   5. 保存失败的错误提示带「重试」动作（0.4④ / 规范 10.2）。
 * 截图：批量删除确认框、回滚强确认框各浅色 + 深色 1440×900，错误提示浅色一张。
 *
 * 运行（先把 dist 构建到临时目录）：
 *   cd web && npx vite build --outDir C:/Users/microsoft/worksapce/webdev/w13-tmp/build97/dist --emptyOutDir
 *   node ops/checks/acceptance/w13_t97_confirms.mjs --web-root C:/Users/microsoft/worksapce/webdev/w13-tmp/build97
 *
 * 退出码：0 全部 PASS；1 有 FAIL；2 环境/依赖未就绪。
 * 证据：默认写 ops/checks/.logs/acceptance/w13-t97-confirms-<时间戳>/（已忽略，不入库）；--out 可覆盖。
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
const API_PORT = Number(flags.get("api-port") || process.env.W13_T97_API_PORT || 3927);
const WEB_PORT = Number(flags.get("web-port") || process.env.W13_T97_WEB_PORT || 3928);
const HEADED = flags.has("headed");
const CHANNEL = flags.get("channel") || process.env.PLAYWRIGHT_CHANNEL || "";
const ADMIN_CRED = parseCred(flags.get("admin") || process.env.W13_T97_ADMIN, { user: "admin", pass: "admin" });
const SITE_WEB_ROOT = path.resolve(flags.get("web-root") || WEB_ROOT);
const OUT = path.resolve(
  flags.get("out") ||
    process.env.W13_T97_OUT ||
    path.join(ROOT, "ops", "checks", ".logs", "acceptance", "w13-t97-confirms-" + stamp()),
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
function measure(label, box) {
  measurements.push(
    label + " = " + ["x=" + Math.round(box.x), "y=" + Math.round(box.y), "w=" + Math.round(box.width), "h=" + Math.round(box.height)].join(" "),
  );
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
  dbName: "w13-t97.db",
  secretKey: "w13-t97-acceptance-only",
  adminCred: ADMIN_CRED,
});

async function openAdminSession(base) {
  const session = await openSession(browser, { base, apiBase: base, role: "admin", viewport: VIEWPORT });
  const outcome = await session.login(ADMIN_CRED);
  assert(outcome.ok, "登录失败：" + outcome.message);
  return session;
}

async function gotoPage(session, route, waitFor) {
  const page = session.page;
  await page.goto(session.base + route, { waitUntil: "domcontentloaded" });
  await settle(page, { quietMs: 400, requireControls: true });
  if (waitFor) await waitFor.waitFor({ state: "visible", timeout: 20000 });
  return page;
}

async function setTheme(page, theme) {
  await page.evaluate((value) => localStorage.setItem("slipstream.theme", value), theme);
}

/** 当前弹窗必须写明：谁受影响、影响多少、后果是什么（规范 10.3）。 */
async function dialogText(dialog) {
  return (await dialog.innerText()).replace(/\s+/g, " ");
}

/** 取消在左、危险在右；默认焦点在取消（规范 10.3）。 */
async function assertDialogLayout(page, dialog, confirmName) {
  const cancel = dialog.getByRole("button", { name: "取消", exact: true });
  const confirm = dialog.getByRole("button", { name: confirmName, exact: true });
  assert((await cancel.count()) === 1, "确认框缺「取消」按钮");
  assert((await confirm.count()) === 1, "确认框缺「" + confirmName + "」按钮");
  const cancelBox = measure("dialog.cancel", await cancel.boundingBox());
  const confirmBox = measure("dialog.confirm", await confirm.boundingBox());
  assert(cancelBox.x < confirmBox.x, "按钮顺序不对：取消应在左、危险动作在右");
  const classes = (await confirm.getAttribute("class")) || "";
  assert(classes.includes("bg-danger"), "危险动作的确认按钮不是 danger 变体（class 缺 bg-danger）");
  await page.waitForTimeout(250);
  const focused = await page.evaluate(() => {
    const el = document.activeElement;
    return el === null ? "" : (el.textContent || "").trim();
  });
  assert(focused === "取消", "默认焦点不在「取消」上（当前焦点文本：" + focused + "）");
  measure("dialog.width", await dialog.boundingBox());
  return { cancel, confirm };
}

/** 批量删除上游渠道的确认框；返回弹窗 locator。 */
async function openBatchDeleteDialog(page) {
  const checkboxes = page.getByRole("checkbox", { name: /^选择 / });
  await checkboxes.first().waitFor({ state: "visible", timeout: 20000 });
  const rows = await checkboxes.count();
  assert(rows >= 2, "上游列表可勾选行不足 2 行（实际 " + rows + " 行），无法验证「影响条数」");
  await checkboxes.nth(0).click();
  await checkboxes.nth(1).click();
  const trigger = page.getByRole("button", { name: "批量删除", exact: true });
  await trigger.waitFor({ state: "visible", timeout: 10000 });
  await trigger.click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor({ state: "visible", timeout: 10000 });
  return dialog;
}

/** 打开配置版本详情抽屉并点「回滚到此版本」，返回强确认弹窗。 */
async function openRollbackDialog(page) {
  const detail = page.getByRole("button", { name: "详情", exact: true }).first();
  await detail.waitFor({ state: "visible", timeout: 20000 });
  await detail.click();
  const rollback = page.getByRole("button", { name: /回滚到此版本/ }).first();
  await rollback.waitFor({ state: "visible", timeout: 20000 });
  await rollback.click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor({ state: "visible", timeout: 10000 });
  return dialog;
}

async function assertBatchDeleteDialog(page, themeLabel) {
  const dialog = await openBatchDeleteDialog(page);
  const text = await dialogText(dialog);
  assert(text.includes("删除选中的 2 个上游渠道？"), themeLabel + "：确认框标题没有写清对象与条数（" + text + "）");
  assert(text.includes("这 2 个上游渠道的全部密钥"), themeLabel + "：确认框没有写明连带删除的后果");
  assert(text.includes("不可逆"), themeLabel + "：确认框没有写明不可逆");
  const { cancel } = await assertDialogLayout(page, dialog, "删除");
  const confirmText = await dialog.getByRole("button", { name: "删除", exact: true }).innerText();
  assert(confirmText.trim() === "删除", themeLabel + "：确认按钮应只写动词「删除」，实际「" + confirmText.trim() + "」");
  const file = await shot(page, "batch-delete-confirm-" + themeLabel + "-1440x900");
  await cancel.click();
  await dialog.waitFor({ state: "hidden", timeout: 10000 });
  return "弹窗：" + text.slice(0, 80) + "…；截图 " + file;
}

async function assertRollbackDialog(page, themeLabel) {
  const dialog = await openRollbackDialog(page);
  const text = await dialogText(dialog);
  assert(text.includes("回滚到版本"), themeLabel + "：强确认标题没有写清回滚目标（" + text + "）");
  assert(text.includes("覆盖当前生效配置"), themeLabel + "：强确认没有写明后果");
  assert(text.includes("请输入「回滚」二字确认"), themeLabel + "：强确认没有要求输入「回滚」");
  const { cancel, confirm } = await assertDialogLayout(page, dialog, "回滚");
  assert(await confirm.isDisabled(), themeLabel + "：未输入「回滚」时确认按钮应禁用");
  const disabledTitle = await confirm.getAttribute("title");
  assert(disabledTitle && disabledTitle.length > 0, themeLabel + "：禁用的确认按钮没有写原因（title 为空）");
  const input = dialog.getByLabel(/输入「回滚」以确认/).first();
  await input.waitFor({ state: "visible", timeout: 10000 });
  // 输入错的短语不能解锁，避免「随便打两个字」绕过强确认。
  await input.fill("确认");
  await page.waitForTimeout(150);
  assert(await confirm.isDisabled(), themeLabel + "：输入不匹配的短语后确认按钮仍应禁用");
  await input.fill("回滚");
  await page.waitForTimeout(150);
  assert(!(await confirm.isDisabled()), themeLabel + "：输入「回滚」后确认按钮应可用");
  const file = await shot(page, "rollback-strong-confirm-" + themeLabel + "-1440x900");
  await cancel.click();
  await dialog.waitFor({ state: "hidden", timeout: 10000 });
  return "输入不匹配保持禁用、输入「回滚」解锁；禁用原因：" + disabledTitle + "；截图 " + file;
}

async function runChecks(base) {
  const session = await openAdminSession(base);
  const page = session.page;

  try {
    await test("batch-delete.confirm-light", "批量删除上游渠道：普通确认写清 2 条与后果，按钮只写「删除」（浅色 1440×900）", async () => {
      await setTheme(page, "light");
      await gotoPage(session, "/upstreams", page.getByRole("checkbox", { name: /^选择 / }).first());
      const dark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
      assert(!dark, "浅色主题下 html 不应带 dark class");
      return await assertBatchDeleteDialog(page, "light");
    });
  } catch (error) {
    /* test() 已记录失败 */
  }

  try {
    await test("reversible.no-confirm", "批量启用是可逆操作：直接执行，不弹确认框", async () => {
      // 上一条测试取消后选中状态仍在（确认框取消不清选择），直接点批量启用。
      // 隔离站点没有基座网关，真实下发会等 30s 后 502；本项只验证「有没有多出确认框」，
      // 用浏览器内路由把这一笔 PATCH 直接成功返回，不改其它行为。
      const routePattern = "**/api/v1/upstreams/batch";
      await page.route(routePattern, async (route) => {
        if (route.request().method() !== "PATCH") {
          await route.continue();
          return;
        }
        const payload = JSON.parse(route.request().postData() || "{}");
        const ids = Array.isArray(payload.ids) ? payload.ids : [];
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ changed: ids, missing: [], failed: [], action: payload.action || "enable" }),
        });
      });
      const trigger = page.getByRole("button", { name: "批量启用", exact: true });
      await trigger.waitFor({ state: "visible", timeout: 10000 });
      await trigger.click();
      const toast = page.locator("[data-sonner-toast]").filter({ hasText: "批量启用完成" }).first();
      await toast.waitFor({ state: "visible", timeout: 15000 });
      assert((await page.getByRole("alertdialog").count()) === 0, "批量启用不应弹确认框");
      await page.unroute(routePattern);
      return "直接执行并提示「批量启用完成」，全程无 alertdialog（隔离站点无基座网关，PATCH 成功由浏览器内路由返回）";
    });
  } catch (error) {
    /* 同上 */
  }

  try {
    await test("batch-delete.confirm-dark", "批量删除确认框深色截图（1440×900）", async () => {
      await setTheme(page, "dark");
      await gotoPage(session, "/upstreams", page.getByRole("checkbox", { name: /^选择 / }).first());
      const dark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
      assert(dark, "切换深色失败（html 缺 dark class）");
      return await assertBatchDeleteDialog(page, "dark");
    });
  } catch (error) {
    /* 同上 */
  }

  await setTheme(page, "light").catch(() => {});

  try {
    await test("rollback.strong-confirm-light", "回滚旧版本：强确认要求输入「回滚」，未输入时禁用（浅色 1440×900）", async () => {
      await gotoPage(session, "/gateway-policies?tab=revisions", page.getByRole("button", { name: "详情", exact: true }).first());
      return await assertRollbackDialog(page, "light");
    });
  } catch (error) {
    /* 同上 */
  }

  try {
    await test("rollback.strong-confirm-dark", "回滚强确认框深色截图（1440×900）", async () => {
      await setTheme(page, "dark");
      await page.reload({ waitUntil: "domcontentloaded" });
      await settle(page, { quietMs: 400, requireControls: true });
      return await assertRollbackDialog(page, "dark");
    });
  } catch (error) {
    /* 同上 */
  }

  await setTheme(page, "light").catch(() => {});

  try {
    await test("reset-connection-key.confirm", "重置连接密钥：普通确认写明影响 1 把与旧材料失效", async () => {
      await gotoPage(session, "/client-keys", page.getByRole("button", { name: "重置", exact: true }).first());
      await page.getByRole("button", { name: "重置", exact: true }).first().click();
      const dialog = page.getByRole("alertdialog");
      await dialog.waitFor({ state: "visible", timeout: 10000 });
      const text = await dialogText(dialog);
      assert(text.includes("重置") && text.includes("密钥"), "重置密钥确认框标题应写清对象：" + text);
      assert(text.includes("将重置 1 把密钥"), "重置密钥确认框应写明影响 1 把：" + text);
      assert(text.includes("旧材料立即失效"), "重置密钥确认框应写明后果（旧材料立即失效）");
      const { cancel } = await assertDialogLayout(page, dialog, "重置密钥");
      await cancel.click();
      await dialog.waitFor({ state: "hidden", timeout: 10000 });
      return text.slice(0, 90) + "…";
    });
  } catch (error) {
    /* 同上 */
  }

  try {
    await test("reset-password.confirm", "重置他人密码：先普通确认写明影响 1 个账号与会话注销", async () => {
      await gotoPage(session, "/users", page.getByRole("button", { name: "改密", exact: true }).first());
      // 登录账号是「内部平台」（种子：admin），它的严格后代「财务对账」才是可重置他人密码的行；
      // 自己那行改密属于自助改密（要旧密码），不该弹重置确认。
      const row = page.getByRole("row").filter({ hasText: "财务对账" }).first();
      await row.waitFor({ state: "visible", timeout: 20000 });
      await row.getByRole("button", { name: "改密", exact: true }).click();
      const dialog = page.getByRole("alertdialog");
      await dialog.waitFor({ state: "visible", timeout: 10000 });
      const text = await dialogText(dialog);
      assert(text.includes("重置用户「财务对账」的密码？"), "重置密码确认框标题应写清对象：" + text);
      assert(text.includes("将重置 1 个账号的密码"), "重置密码确认框应写明影响 1 个账号：" + text);
      assert(text.includes("会话全部注销"), "重置密码确认框应写明后果（会话全部注销）");
      const { cancel } = await assertDialogLayout(page, dialog, "重置密码");
      await cancel.click();
      await dialog.waitFor({ state: "hidden", timeout: 10000 });
      return text.slice(0, 90) + "…";
    });
  } catch (error) {
    /* 同上 */
  }

  try {
    await test("pricing.save-failed-retry", "价目行内保存失败：错误提示带「重试」动作（规范 10.2）", async () => {
      await gotoPage(session, "/models?tab=pricing", page.locator('input[id^="price-input-"]').first());
      const routePattern = "**/api/v1/upstream-models/*";
      await page.route(routePattern, async (route) => {
        if (route.request().method() !== "PATCH") {
          await route.continue();
          return;
        }
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ code: "INTERNAL_ERROR", message: "验收模拟保存失败", request_id: "w13-t97" }),
        });
      });
      const priceInput = page.locator('input[id^="price-input-"]').first();
      await priceInput.fill("3.21");
      await priceInput.press("Enter");
      const toast = page.locator("[data-sonner-toast]").filter({ hasText: "保存失败" }).first();
      await toast.waitFor({ state: "visible", timeout: 15000 });
      const retry = toast.getByRole("button", { name: "重试", exact: true });
      assert((await retry.count()) === 1, "保存失败提示没有「重试」动作");
      assert((await toast.innerText()).includes("验收模拟保存失败"), "保存失败提示没有写清哪一步失败");
      // 等 toast 入场动画结束再截图，否则可能拍到半透明的一帧。
      await page.waitForTimeout(500);
      assert(await toast.isVisible(), "保存失败提示在截图前消失了");
      measure("toast", await toast.boundingBox());
      const file = await shot(page, "pricing-save-failed-retry-light-1440x900");
      await page.unroute(routePattern);
      await page.reload({ waitUntil: "domcontentloaded" });
      return "toast：保存失败 / 验收模拟保存失败 / 重试；截图 " + file;
    });
  } catch (error) {
    /* 同上 */
  }

  await setTheme(page, "light").catch(() => {});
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
    "# W13 票 97 · 确认框文案与加载态 浏览器验收",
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
