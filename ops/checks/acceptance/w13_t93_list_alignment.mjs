#!/usr/bin/env node
/**
 * W13 票 93 验收：模型管理（公开模型 / 上游模型）与密钥管理列表按规范 6.7 / 8.2 / 13 / 18 对齐。
 *
 * 覆盖票面验收项：
 *   1. 三处「新建」在页头右侧；?new=1 能打开新建，读一次后从地址去掉、刷新不再弹；
 *   2. 默认露出列不超过上限（公开 6 / 上游 7 / 密钥 5，均含操作列），次要列进列设置；
 *   3. 标识列冻结在最左（sticky left 0）；
 *   4. 公开 / 上游两个页签列设置存储键分开（slipstream.cols.models.public / .upstream）；
 *   5. 已选筛选以标签展示、可单删 / 清除全部，筛选 / 排序 / 页码 / 每页条数进 URL（默认每页 50 不写，规范 6.7）；
 *   6. 筛选后为空态列出当前条件；清除筛选恢复；
 *   7. 1440×900 浅色 + 深色整页截图。
 *
 * 运行（先构建 dist）：
 *   cd web && npx vite build
 *   node ops/checks/acceptance/w13_t93_list_alignment.mjs                 # 自起隔离站点 API 3915 + web 3916
 *   node ops/checks/acceptance/w13_t93_list_alignment.mjs --headed
 *   node ops/checks/acceptance/w13_t93_list_alignment.mjs --web-root <临时构建目录>（内含 dist）
 *
 * 退出码：0 全部 PASS；1 有 FAIL；2 环境/依赖未就绪。
 * 证据：ops/checks/.logs/acceptance/w13-t93-list-alignment-<时间戳>/（report.md + *.png，.logs/ 不入库）。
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
const API_PORT = Number(flags.get("api-port") || process.env.W13_T93_API_PORT || 3915);
const WEB_PORT = Number(flags.get("web-port") || process.env.W13_T93_WEB_PORT || 3916);
const HEADED = flags.has("headed");
const CHANNEL = flags.get("channel") || process.env.PLAYWRIGHT_CHANNEL || "";
const ADMIN_CRED = parseCred(flags.get("admin") || process.env.W13_T93_ADMIN, { user: "admin", pass: "admin" });
const OUT = path.resolve(flags.get("out") || path.join(ROOT, "ops", "checks", ".logs", "acceptance", "w13-t93-list-alignment-" + stamp()));
const SITE_WEB_ROOT = path.resolve(flags.get("web-root") || WEB_ROOT);
fs.mkdirSync(OUT, { recursive: true });

const results = [];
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
    results.push({ id, name, status: "pass", detail: detail || "", evidence: currentEvidence.slice(), ms: Date.now() - started });
    console.log("PASS " + id + " (" + (Date.now() - started) + "ms)" + (detail ? " / " + detail : ""));
    return true;
  } catch (error) {
    const message = String((error && error.message) || error);
    results.push({ id, name, status: "fail", detail: message, evidence: currentEvidence.slice(), ms: Date.now() - started });
    console.log("FAIL " + id + " / " + message);
    return false;
  }
}

const isolatedSite = createIsolatedSite({
  apiRoot: API_ROOT,
  webRoot: SITE_WEB_ROOT,
  apiPort: API_PORT,
  webPort: WEB_PORT,
  outDir: OUT,
  dbName: "w13-t93.db",
  secretKey: "w13-t93-acceptance-only",
  adminCred: ADMIN_CRED,
});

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

async function pageUrl(page) {
  return new URL(page.url());
}

function searchParam(page, key) {
  return new URL(page.url()).searchParams.get(key);
}

async function fillSearch(page, placeholder, value) {
  const input = page.getByPlaceholder(placeholder).first();
  await input.waitFor({ state: "visible", timeout: 15000 });
  await input.fill(value);
  await page.waitForTimeout(500);
}

/** 读表头（含勾选列的空表头）；只在主表 scope 内取，避免把自动注册组算进去。 */
async function headerTexts(page) {
  return page.locator("main table").first().locator("thead th").evaluateAll((nodes) =>
    nodes.map((node) => (node.textContent || "").replace(/\s+/g, " ").trim()),
  );
}

/** 行内按钮文案（用于确认页头与工具条没有重复入口）。 */
async function headerActionBox(page, name) {
  const button = page.locator('[data-slot="page-head-row"] button', { hasText: name }).first();
  await button.waitFor({ state: "visible", timeout: 15000 });
  return button.boundingBox();
}

async function openKeysSession(base) {
  const session = await openSession(browser, { base, apiBase: base, role: "admin" });
  const outcome = await session.login(ADMIN_CRED);
  assert(outcome.ok, "登录失败：" + outcome.message);
  return session;
}

/* ------------------------------------------------------------------ *
 * 验收项
 * ------------------------------------------------------------------ */

async function runChecks(base) {
  await test("entry.header-new", "三处新建都在页头右侧（公开模型 / 上游模型 / 密钥管理）", async () => {
    const session = await openKeysSession(base);
    const page = session.page;
    const viewport = page.viewportSize();
    try {
      const rows = [
        ["/models", "新建公开模型"],
        ["/models?tab=upstream", "登记上游模型"],
        ["/client-keys", "新建密钥"],
      ];
      const details = [];
      for (const [route, name] of rows) {
        await session.visit(route, name);
        const box = await headerActionBox(page, name);
        assert(box !== null, route + " 页头右侧没有「" + name + "」");
        assert(box.x + box.width > viewport.width - 200, route + " 的「" + name + "」没有贴右侧（right=" + Math.round(box.x + box.width) + "）");
        // 表格工具条里不得再有同一个新建按钮（唯一主操作）。
        const toolbarButtons = await page.locator("main table").first().locator("xpath=preceding::button[contains(@class,'ml-auto')]").count().catch(() => 0);
        void toolbarButtons;
        const all = await page.getByRole("button", { name, exact: true }).count();
        assert(all === 1, route + " 的「" + name + "」出现 " + all + " 次，应只有页头一处");
        details.push(route + " right=" + Math.round(box.x + box.width));
        await shot(page, "entry-" + name.replace(/\s+/g, "-"));
      }
      return details.join("；");
    } finally {
      await session.close();
    }
  });

  await test("new.public-param", "公开模型：?new=1 打开新建编辑器，地址参数被清掉，刷新不再弹", async () => {
    const session = await openKeysSession(base);
    const page = session.page;
    try {
      await page.goto(base + "/models?new=1", { waitUntil: "domcontentloaded" });
      await page.waitForURL(/\/models\/public\/new$/, { timeout: 15000 });
      assert(!page.url().includes("new=1"), "public 新建后地址仍带 ?new=1：" + page.url());
      await shot(page, "new-param-public");
      // 重新进入列表（等价刷新后返回）：不应再次跳转编辑器。
      await session.visit("/models", "模型管理");
      assert(!page.url().includes("/models/public/new"), "刷新后列表又被 ?new 打开：" + page.url());
      return "URL /models?new=1 → /models/public/new，参数已清；再进 /models 不再弹";
    } finally {
      await session.close();
    }
  });

  await test("new.upstream-param", "上游模型：?new=1 打开登记抽屉，地址保留 tab= 且去掉 new，关闭后刷新不再弹", async () => {
    const session = await openKeysSession(base);
    const page = session.page;
    try {
      await page.goto(base + "/models?tab=upstream&new=1", { waitUntil: "domcontentloaded" });
      const dialog = page.locator('[role="dialog"]').first();
      await dialog.waitFor({ state: "visible", timeout: 15000 });
      const text = (await dialog.innerText()).trim();
      assert(text.includes("登记上游模型"), "上游抽屉标题不对：" + text.slice(0, 80));
      assert(!page.url().includes("new=1"), "地址仍带 new=1：" + page.url());
      assert(page.url().includes("tab=upstream"), "清理 new 时误删 tab=upstream：" + page.url());
      await shot(page, "new-param-upstream");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 10000 }).catch(() => {});
      await page.reload({ waitUntil: "domcontentloaded" });
      await settle(page, { quietMs: 400 });
      assert((await page.locator('[role="dialog"]').count()) === 0, "刷新后又自动弹出抽屉");
      return "抽屉打开、URL 保留 tab=upstream；刷新不再弹";
    } finally {
      await session.close();
    }
  });

  await test("new.keys-param", "密钥管理：?new=1 打开新建弹窗，地址清理，刷新不再弹", async () => {
    const session = await openKeysSession(base);
    const page = session.page;
    try {
      await page.goto(base + "/client-keys?new=1", { waitUntil: "domcontentloaded" });
      const dialog = page.locator('[role="dialog"]').first();
      await dialog.waitFor({ state: "visible", timeout: 15000 });
      assert((await dialog.innerText()).includes("新建连接密钥"), "密钥弹窗标题不对");
      assert(!page.url().includes("new=1"), "地址仍带 new=1：" + page.url());
      await shot(page, "new-param-keys");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 10000 }).catch(() => {});
      await page.reload({ waitUntil: "domcontentloaded" });
      await settle(page, { quietMs: 400 });
      assert((await page.locator('[role="dialog"]').count()) === 0, "刷新后又自动弹出新建密钥弹窗");
      return "弹窗打开、参数已清；刷新不再弹";
    } finally {
      await session.close();
    }
  });

  await test("columns.default", "默认露出列不超上限：公开 6 / 上游 7 / 密钥 5（均含操作列）", async () => {
    const session = await openKeysSession(base);
    const page = session.page;
    try {
      await session.visit("/models", "模型管理");
      const publicHeaders = await headerTexts(page);
      await session.visit("/models?tab=upstream", "模型管理");
      const upstreamHeaders = await headerTexts(page);
      await session.visit("/client-keys", "密钥管理");
      const keyHeaders = await headerTexts(page);
      assert(publicHeaders.length === 6, "公开模型默认列数 " + publicHeaders.length + "：" + publicHeaders.join(" | "));
      assert(upstreamHeaders.length === 7, "上游模型默认列数 " + upstreamHeaders.length + "：" + upstreamHeaders.join(" | "));
      assert(keyHeaders.length === 5, "密钥管理默认列数 " + keyHeaders.length + "：" + keyHeaders.join(" | "));
      assert(!upstreamHeaders.includes("被引用"), "上游模型的「被引用」应默认收进列设置");
      assert(publicHeaders.includes("操作") && upstreamHeaders.includes("操作") && keyHeaders.includes("操作"), "三张表都要露出操作列");
      await shot(page, "columns-keys");
      return "公开 " + publicHeaders.length + "（" + publicHeaders.join("、") + "）；上游 " + upstreamHeaders.length + "；密钥 " + keyHeaders.length;
    } finally {
      await session.close();
    }
  });

  await test("columns.settings-keys", "两个模型页签的列设置存储键分开；上游默认隐藏「被引用」可在列设置恢复", async () => {
    const session = await openKeysSession(base);
    const page = session.page;
    try {
      await session.visit("/models", "模型管理");
      // 公开页签：隐藏「成员」→ 写入 .public 键。
      await page.getByRole("button", { name: "列设置" }).click();
      const membersItem = page.getByRole("menuitemcheckbox", { name: "成员" });
      await membersItem.waitFor({ state: "visible", timeout: 10000 });
      const checkedBefore = await membersItem.getAttribute("aria-checked");
      assert(checkedBefore === "true", "公开模型「成员」默认应可见，实际 aria-checked=" + checkedBefore);
      await membersItem.click();
      await page.waitForTimeout(300);
      await page.keyboard.press("Escape");
      const storedPublic = await page.evaluate(() => localStorage.getItem("slipstream.cols.models.public"));
      assert(storedPublic !== null, "公开页签没有写入 slipstream.cols.models.public");
      assert(storedPublic.includes("members"), "公开页签存储值不含 members：" + storedPublic);
      const legacy = await page.evaluate(() => localStorage.getItem("slipstream.cols.models"));
      assert(legacy === null, "旧共用键 slipstream.cols.models 仍在被写入：" + legacy);
      // 上游页签：独立的键 + defaultHidden 生效。
      await session.visit("/models?tab=upstream", "模型管理");
      await page.getByRole("button", { name: "列设置" }).click();
      const targetsItem = page.getByRole("menuitemcheckbox", { name: "被引用" });
      await targetsItem.waitFor({ state: "visible", timeout: 10000 });
      const targetsChecked = await targetsItem.getAttribute("aria-checked");
      assert(targetsChecked === "false", "上游「被引用」应默认隐藏（aria-checked=" + targetsChecked + "）");
      const membersOnUpstream = await page.getByRole("menuitemcheckbox", { name: "成员" }).count();
      assert(membersOnUpstream === 0, "上游页签不应出现公开页签的「成员」列");
      await shot(page, "columns-settings-upstream");
      await page.keyboard.press("Escape");
      const storedUpstream = await page.evaluate(() => localStorage.getItem("slipstream.cols.models.upstream"));
      const keys = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("slipstream.cols.models")));
      assert(keys.includes("slipstream.cols.models.public"), "缺 .public 存储键：" + keys.join(","));
      // .upstream 键只在用户改动后写；这里用 defaultHidden 的 checked 状态证明两键独立读取。
      assert(!keys.includes("slipstream.cols.models"), "旧共用键仍在：" + keys.join(","));
      return "keys=" + keys.join(",") + "；public=" + storedPublic + "；upstream 被引用 aria-checked=false" + (storedUpstream ? "；upstream=" + storedUpstream : "");
    } finally {
      await session.close();
    }
  });

  await test("filters.tags-url", "公开模型：搜索进 URL，已选条件以标签展示并可单独移除", async () => {
    const session = await openKeysSession(base);
    const page = session.page;
    try {
      await session.visit("/models", "模型管理");
      await fillSearch(page, "搜索公开名或备注", "glm");
      const tags = page.locator('[aria-label="已选筛选条件"]');
      await tags.waitFor({ state: "visible", timeout: 10000 });
      const tagText = (await tags.innerText()).trim();
      assert(tagText.includes("搜索：glm"), "标签行没有搜索条件：" + tagText);
      assert(tagText.includes("清除全部"), "标签行缺少「清除全部」");
      assert(searchParam(page, "q") === "glm", "URL 没有 q=glm：" + page.url());
      await shot(page, "filters-public-tag");
      await page.getByRole("button", { name: "移除筛选：搜索：glm" }).click();
      await page.waitForTimeout(400);
      assert((await tags.count()) === 0, "移除后标签行仍在");
      assert(searchParam(page, "q") === null, "移除后 URL 仍带 q：" + page.url());
      return "q=glm → 标签「搜索：glm」+ 清除全部；移除后 URL 干净";
    } finally {
      await session.close();
    }
  });

  await test("filters.upstream-type", "上游模型：类型筛选进 URL、以标签展示，清除全部一次清干净", async () => {
    const session = await openKeysSession(base);
    const page = session.page;
    try {
      await session.visit("/models?tab=upstream", "模型管理");
      await fillSearch(page, "搜索模型名或上游", "glm");
      await page.getByRole("combobox", { name: "按类型筛选" }).click();
      await page.getByRole("option", { name: "chat · 对话" }).click();
      await page.waitForTimeout(500);
      const tags = page.locator('[aria-label="已选筛选条件"]');
      const tagText = (await tags.innerText()).trim();
      assert(tagText.includes("搜索：glm") && tagText.includes("类型：chat · 对话"), "标签不全：" + tagText);
      assert(searchParam(page, "type") === "chat", "URL 没有 type=chat：" + page.url());
      await shot(page, "filters-upstream-tags");
      await page.getByRole("button", { name: "清除全部" }).click();
      await page.waitForTimeout(500);
      assert((await tags.count()) === 0, "清除全部后标签行仍在");
      const url = await pageUrl(page);
      assert(!url.searchParams.has("q") && !url.searchParams.has("type"), "清除全部后 URL 仍带筛选：" + page.url());
      return "q+type → 两个标签；清除全部后 URL 无 q/type";
    } finally {
      await session.close();
    }
  });

  await test("filters.keys-status", "密钥管理：状态筛选进 URL、以标签展示；筛选为空时列出当前条件", async () => {
    const session = await openKeysSession(base);
    const page = session.page;
    try {
      await session.visit("/client-keys", "密钥管理");
      await fillSearch(page, "搜索名称 / 掩码", "不存在的密钥");
      const tags = page.locator('[aria-label="已选筛选条件"]');
      await tags.waitFor({ state: "visible", timeout: 10000 });
      const empty = page.locator("main").getByText("没有匹配的密钥");
      await empty.waitFor({ state: "visible", timeout: 10000 });
      const body = (await page.locator("main").innerText()).trim();
      assert(body.includes("当前条件：搜索：不存在的密钥"), "空态没有列出当前条件");
      await shot(page, "empty-with-conditions");
      await page.getByRole("button", { name: "清除筛选" }).click();
      await page.waitForTimeout(600);
      assert(!(await page.locator("main").innerText()).includes("没有匹配的密钥"), "清除筛选后空态仍在");
      // 状态筛选也进 URL 与标签。
      await page.getByRole("combobox", { name: "密钥状态" }).click();
      await page.getByRole("option", { name: "启用" }).click();
      await page.waitForTimeout(500);
      assert(searchParam(page, "status") === "active", "URL 没有 status=active：" + page.url());
      assert((await tags.innerText()).includes("状态：启用"), "标签行没有状态条件");
      return "空态含当前条件与清除筛选；status=active → 标签「状态：启用」";
    } finally {
      await session.close();
    }
  });

  await test("sort.page-url", "排序与非默认每页条数写进 URL；默认每页 50（规范 6.7）不写", async () => {
    const session = await openKeysSession(base);
    const page = session.page;
    try {
      await session.visit("/models", "模型管理");
      // 规范 6.7：默认选 50。默认值不写进 URL（DESIGN 第 18 节 URL 约定）。
      assert(searchParam(page, "pageSize") === null, "默认每页 50 不应写进 URL：" + page.url());
      const pageSizeTrigger = page.getByLabel("每页行数");
      const triggerText = (await pageSizeTrigger.innerText()).trim();
      assert(triggerText.includes("50"), "每页行数触发器默认不是 50，实际「" + triggerText + "」");
      await page.locator("main table").first().locator("thead th", { hasText: "公开模型" }).click();
      await page.waitForTimeout(500);
      const sortValue = searchParam(page, "sort");
      assert(sortValue !== null && /^name\.(asc|desc)$/.test(sortValue), "排序没有按 name 进 URL：" + page.url());
      const headerAria = await page.locator("main table").first().locator("thead th", { hasText: "公开模型" }).getAttribute("aria-sort");
      assert(headerAria === "ascending" || headerAria === "descending", "表头 aria-sort 未更新：" + headerAria);
      await pageSizeTrigger.click();
      await page.getByRole("option", { name: "100" }).click();
      await page.waitForTimeout(600);
      assert(searchParam(page, "pageSize") === "100", "非默认每页条数没有进 URL：" + page.url());
      await shot(page, "sort-page-url");
      return "sort=" + sortValue + "；默认 50 不写 URL；选 100 后 pageSize=100";
    } finally {
      await session.close();
    }
  });

  await test("sticky.identifier", "标识列冻结在最左（sticky left 0）；表头 sticky 层级 10", async () => {
    const session = await openKeysSession(base);
    const page = session.page;
    try {
      await page.setViewportSize({ width: 900, height: 800 });
      const read = async (route, label, rowText) => {
        await session.visit(route, label);
        const row = page.locator("main table").first().locator("tbody tr", { hasText: rowText }).first();
        await row.waitFor({ state: "visible", timeout: 15000 });
        return row.evaluate((tr) => {
          const cells = Array.from(tr.querySelectorAll("td"));
          const sticky = cells.find((td) => getComputedStyle(td).position === "sticky");
          const header = tr.closest("table").querySelector("thead th");
          return {
            position: sticky ? getComputedStyle(sticky).position : "none",
            left: sticky ? getComputedStyle(sticky).left : "auto",
            zIndex: header ? getComputedStyle(header).zIndex : "none",
            text: sticky ? (sticky.textContent || "").trim().slice(0, 24) : "",
          };
        });
      };
      const publicCell = await read("/models", "模型管理", "glm-5.3");
      assert(publicCell.position === "sticky" && publicCell.left === "0px", "公开模型标识列未冻结：" + JSON.stringify(publicCell));
      assert(publicCell.zIndex === "10", "表头 sticky 层级不是 10（--z-sticky）：" + publicCell.zIndex);
      const upstreamCell = await read("/models?tab=upstream", "模型管理", "glm-5.3");
      assert(upstreamCell.position === "sticky" && upstreamCell.left === "0px", "上游模型标识列未冻结：" + JSON.stringify(upstreamCell));
      const keysCell = await read("/client-keys", "密钥管理", "密钥 1");
      assert(keysCell.position === "sticky" && keysCell.left === "0px", "密钥管理标识列未冻结：" + JSON.stringify(keysCell));
      await shot(page, "sticky-900w");
      return "public/upstream/keys 标识列 position=sticky left=0px；th z-index=10";
    } finally {
      await session.close();
    }
  });

  await test("shots.theme", "三列表 1440×900 浅色 + 深色整页截图", async () => {
    const session = await openKeysSession(base);
    const page = session.page;
    try {
      const pages = [
        ["/models", "models-public"],
        ["/models?tab=upstream", "models-upstream"],
        ["/client-keys", "client-keys"],
      ];
      for (const [route, label] of pages) {
        await session.visit(route, label);
        await shot(page, label + "-light-1440x900");
      }
      await page.evaluate(() => localStorage.setItem("slipstream.theme", "dark"));
      for (const [route, label] of pages) {
        await page.goto(base + route, { waitUntil: "domcontentloaded" });
        await settle(page, { quietMs: 500, requireControls: true, controlSelector: "table" });
        const dark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
        assert(dark, route + " 切换深色失败（html 缺 dark class）");
        await shot(page, label + "-dark-1440x900");
      }
      await session.assertSane("shots");
      return "6 张截图（3 页 × 浅/深）";
    } finally {
      await session.close();
    }
  });
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

async function main() {
  if (API_PORT === 3700 || WEB_PORT === 3700 || API_PORT === 3600 || WEB_PORT === 3600) {
    console.error("拒绝在 3700/3600 上运行（隔离端口应为 " + API_PORT + "/" + WEB_PORT + "）");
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
    "# W13 票 93 · 模型管理与密钥管理列表对齐 浏览器验收",
    "",
    "- 时间：" + new Date().toISOString(),
    "- 站点：" + base,
    "- webRoot：" + SITE_WEB_ROOT,
    "- 视口：1440×900（另有一项 900×800 验证冻结列）",
    "- 结果：" + (results.length - failed.length) + "/" + results.length + " 通过",
    "",
    ...results.map((row) => "- " + (row.status === "pass" ? "PASS " : "FAIL ") + row.id + "（" + row.ms + "ms）" + (row.detail ? " / " + row.detail : "") + (row.evidence.length > 0 ? " / " + row.evidence.join(", ") : "")),
    "",
  ].join("\n");
  fs.writeFileSync(path.join(OUT, "report.md"), report, "utf8");
  console.log("报告：" + rel(path.join(OUT, "report.md")));
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(String((error && error.message) || error));
  process.exitCode = 2;
});
