#!/usr/bin/env node
/**
 * W13 票 103 验收：筛选命中数量（规范 6.7 / 交底 §10 / ADR-053）。
 *
 * 覆盖票面验收项：
 *   1. 有限集合下拉的每个选项后面显示命中数量，且与计数接口一致；
 *   2. 数量随当前其它筛选条件变化（上游渠道搜索、用户角色 -> 状态计数）；
 *   3. 0 条的选项显示 0 并禁用；拿不到计数时不显示数字（不拿 0 冒充）；
 *   4. 远程搜索下拉（模型/上游/用户）与关键词输入框不显示数量；
 *   5. 日志状态下拉：全部状态 = 成功 + 错误，2xx+4xx+5xx 逐项，结果分类 0 条的禁用。
 *   6. 可访问性（红线 6）：选项无障碍名含命中数「名称（N）」，0 条的禁用项带可读原因。
 * 截图：上游渠道页、日志页展开状态下拉各浅色 + 深色 1440×900。
 *
 * 运行（先把 dist 构建到临时目录）：
 *   cd web && npx vite build --outDir C:/Users/microsoft/worksapce/webdev/w13-tmp/build103/dist --emptyOutDir
 *   node ops/checks/acceptance/w13_t103_filter_counts.mjs --web-root C:/Users/microsoft/worksapce/webdev/w13-tmp/build103
 *
 * 退出码：0 全部 PASS；1 有 FAIL；2 环境/依赖未就绪。
 * 证据：默认写 ops/checks/.logs/acceptance/w13-t103-filter-counts-<时间戳>/（已忽略，不入库）；--out 可覆盖。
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
const API_PORT = Number(flags.get("api-port") || process.env.W13_T103_API_PORT || 3937);
const WEB_PORT = Number(flags.get("web-port") || process.env.W13_T103_WEB_PORT || 3938);
const HEADED = flags.has("headed");
const CHANNEL = flags.get("channel") || process.env.PLAYWRIGHT_CHANNEL || "msedge";
const ADMIN_CRED = parseCred(flags.get("admin") || process.env.W13_T103_ADMIN, { user: "admin", pass: "admin" });
const SITE_WEB_ROOT = path.resolve(flags.get("web-root") || WEB_ROOT);
const OUT = path.resolve(
  flags.get("out") ||
    process.env.W13_T103_OUT ||
    path.join(ROOT, "ops", "checks", ".logs", "acceptance", "w13-t103-filter-counts-" + stamp()),
);
fs.mkdirSync(OUT, { recursive: true });

const VIEWPORT = { width: 1440, height: 900 };
const COUNT_SLOT = '[data-slot="select-option-count"]';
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
  dbName: "w13-t103.db",
  secretKey: "w13-t103-acceptance-only",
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

/** 打开带命中数的下拉，等计数请求回来（数字没齐就重开一次，最多 5 秒）。 */
async function openCountedSelect(page, label) {
  const trigger = page.getByRole("combobox", { name: label });
  await trigger.waitFor({ state: "visible", timeout: 20000 });
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await trigger.click();
    const listbox = page.getByRole("listbox");
    await listbox.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
    const options = page.getByRole("option");
    const total = await options.count();
    if (total > 0) {
      let withCount = 0;
      for (let i = 0; i < total; i += 1) withCount += await options.nth(i).locator(COUNT_SLOT).count();
      if (withCount === total) return options;
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }
  throw new CheckError(label + "：下拉选项没有全部显示命中条数");
}

/** 读出当前展开下拉的每一行：{label, count, disabled}。 */
async function readOptions(options) {
  const total = await options.count();
  const rows = [];
  for (let i = 0; i < total; i += 1) {
    const option = options.nth(i);
    const full = (await option.innerText()).replace(/\\s+/g, " ").trim();
    const slot = option.locator(COUNT_SLOT);
    const hasCount = (await slot.count()) > 0;
    const countText = hasCount ? (await slot.innerText()).trim() : "";
    const label = hasCount && countText ? full.slice(0, full.lastIndexOf(countText)).trim() : full;
    const ariaDisabled = await option.getAttribute("aria-disabled");
    const dataDisabled = await option.getAttribute("data-disabled");
    rows.push({
      index: i,
      label,
      count: hasCount ? Number(countText) : undefined,
      disabled: ariaDisabled === "true" || dataDisabled !== null,
      accessibleName: (await option.getAttribute("aria-label")) ?? "",
    });
  }
  return rows;
}

/**
 * 红线 6 / 票 103：选项的无障碍名必须含命中数。
 * 用浏览器算出的可访问名（getByRole 的 name 匹配）判断，而不是只读 aria-label；
 * 命中数节点在 ItemText 之外，不补名字的话读屏听不到数量。
 */
async function assertCountedAccessibleNames(page, rows) {
  const listbox = page.getByRole("listbox");
  for (const row of rows) {
    if (row.count === undefined) continue;
    const name = row.label + "（" + row.count + "）";
    const matched = await listbox.getByRole("option", { name, exact: true }).count();
    assert(matched === 1, "选项「" + row.label + "」的无障碍名应为「" + name + "」，实际匹配 " + matched + " 个");
  }
}

/** 红线 6：禁用的选项必须写明原因；aria-describedby 指向的文本要能读到。 */
async function assertDisabledReason(option) {
  const describedBy = await option.getAttribute("aria-describedby");
  assert(describedBy, "禁用项缺少 aria-describedby（禁用必须写明原因）");
  const text = await option.evaluate((el) => {
    const id = el.getAttribute("aria-describedby");
    const node = id ? el.ownerDocument.getElementById(id) : null;
    return node ? (node.textContent ?? "") : "";
  });
  assert(text.includes("当前条件下没有匹配"), "禁用原因必须写明「当前条件下没有匹配」，实际「" + text + "」");
}

async function closeSelect(page) {
  await page.keyboard.press("Escape");
  await page.getByRole("listbox").waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
}

function findRow(rows, label) {
  const row = rows.find((item) => item.label === label);
  assert(row, "下拉里没有选项「" + label + "」：" + rows.map((item) => item.label + "(" + item.count + ")").join(" / "));
  return row;
}

function findCounts(body, key) {
  const group = (body && body.groups ? body.groups : []).find((item) => item.key === key);
  assert(group, "计数接口没有返回维度 " + key + "：" + JSON.stringify(body));
  return group.counts;
}

async function runChecks(base) {
  const session = await openAdminSession(base);
  const page = session.page;

  try {
    await test("upstreams.counts.parity", "上游渠道：状态下拉三项都带数字，且与计数接口一致（全部 = 启用 + 关闭）", async () => {
      await gotoPage(session, "/upstreams", page.getByRole("combobox", { name: "按状态筛选" }));
      const options = await openCountedSelect(page, "按状态筛选");
      const rows = await readOptions(options);
      const counts = findCounts((await session.apiGet("/api/v1/upstreams/filter-counts")).body, "enabled");
      assert(rows.length === 3, "状态下拉应有 3 项，实际 " + rows.length);
      const expected = [
        { label: "全部", count: counts.__all__ },
        { label: "启用", count: counts.enabled },
        { label: "关闭", count: counts.disabled },
      ];
      for (const item of expected) assert(findRow(rows, item.label).count === item.count, item.label + " 的数字与接口不一致：" + JSON.stringify(rows));
      assert(counts.__all__ === counts.enabled + counts.disabled, "接口口径不成立：全部 ≠ 启用 + 关闭");
      const dataRows = await page.locator("tbody tr").count();
      assert(dataRows > 0, "下拉展开时列表没有数据行（计数不应阻塞列表）");
      measure("upstreams-status-select", await page.getByRole("listbox").boundingBox());
      await closeSelect(page);
      return "全部 " + counts.__all__ + " / 启用 " + counts.enabled + " / 关闭 " + counts.disabled + "；列表 " + dataRows + " 行";
    });
  } catch (error) {
    results.push({ id: "upstreams.counts.parity", name: "上游渠道计数", status: "fail", detail: String(error.message), evidence: currentEvidence.slice() });
    console.log("FAIL upstreams.counts.parity / " + error.message);
  }

  try {
    await test("upstreams.zero-count.disabled", "上游渠道：0 条的「关闭」显示 0 且不可选，「全部」不因 0 条禁用", async () => {
      await gotoPage(session, "/upstreams", page.getByRole("combobox", { name: "按状态筛选" }));
      const rows = await readOptions(await openCountedSelect(page, "按状态筛选"));
      const disabled = findRow(rows, "关闭");
      const all = findRow(rows, "全部");
      assert(disabled.count === 0, "种子数据所有渠道都启用，关闭应为 0，实际 " + disabled.count);
      assert(disabled.disabled, "0 条的「关闭」选项应禁用");
      assert(!all.disabled, "「全部」选项不应被禁用");
      await closeSelect(page);
      return "关闭 = 0 且禁用；全部 = " + all.count + " 可选";
    });
  } catch (error) {
    results.push({ id: "upstreams.zero-count.disabled", name: "上游渠道 0 条禁用", status: "fail", detail: String(error.message), evidence: [] });
    console.log("FAIL upstreams.zero-count.disabled / " + error.message);
  }

  try {
    await test("upstreams.a11y.counts", "上游渠道：选项无障碍名含「名称（N）」，0 条的禁用项带可读原因（红线 6 / 票 103）", async () => {
      await gotoPage(session, "/upstreams", page.getByRole("combobox", { name: "按状态筛选" }));
      const options = await openCountedSelect(page, "按状态筛选");
      const rows = await readOptions(options);
      await assertCountedAccessibleNames(page, rows);
      const closed = findRow(rows, "关闭");
      assert(closed.disabled, "0 条的「关闭」应禁用（本条检查的前提）");
      await assertDisabledReason(options.nth(closed.index));
      const all = findRow(rows, "全部");
      assert((await options.nth(all.index).getAttribute("aria-describedby")) === null, "可选中的选项不应挂禁用原因");
      await closeSelect(page);
      return rows.map((row) => row.label + "「" + row.accessibleName + "」" + (row.disabled ? "（禁用，带原因）" : "")).join(" / ");
    });
  } catch (error) {
    results.push({ id: "upstreams.a11y.counts", name: "上游渠道计数可访问性", status: "fail", detail: String(error.message), evidence: [] });
    console.log("FAIL upstreams.a11y.counts / " + error.message);
  }

  try {
    await test("upstreams.counts.follow-search", "上游渠道：搜索后计数随关键词变化（全部 4 -> 1）", async () => {
      await gotoPage(session, "/upstreams", page.getByRole("combobox", { name: "按状态筛选" }));
      const search = page.getByPlaceholder("搜索上游标志、别名或接口地址");
      await search.fill("nebula");
      await page.waitForResponse(
        (response) => response.url().includes("/api/v1/upstreams/filter-counts") && response.url().includes("q=nebula"),
        { timeout: 15000 },
      ).catch(() => {});
      await page.waitForTimeout(600);
      const rows = await readOptions(await openCountedSelect(page, "按状态筛选"));
      const counts = findCounts((await session.apiGet("/api/v1/upstreams/filter-counts?q=nebula")).body, "enabled");
      assert(findRow(rows, "全部").count === counts.__all__, "搜索后「全部」数字与接口不一致：" + JSON.stringify(rows));
      assert(findRow(rows, "启用").count === counts.enabled, "搜索后「启用」数字与接口不一致");
      assert(counts.__all__ < 4, "搜索 nebula 后命中数应小于 4，实际 " + counts.__all__);
      await page.locator("tbody tr").filter({ hasText: "nebula" }).first().waitFor({ state: "visible", timeout: 15000 });
      await closeSelect(page);
      return "全部 " + counts.__all__ + " / 启用 " + counts.enabled;
    });
  } catch (error) {
    results.push({ id: "upstreams.counts.follow-search", name: "上游渠道计数随搜索变化", status: "fail", detail: String(error.message), evidence: [] });
    console.log("FAIL upstreams.counts.follow-search / " + error.message);
  }

  try {
    await test("client-keys.counts.parity", "连接密钥：状态下拉三项带数字且与计数接口一致", async () => {
      await gotoPage(session, "/client-keys", page.getByRole("combobox", { name: "密钥状态" }));
      const rows = await readOptions(await openCountedSelect(page, "密钥状态"));
      const counts = findCounts((await session.apiGet("/api/v1/api-keys/filter-counts")).body, "status");
      assert(rows.length === 3, "密钥状态下拉应有 3 项，实际 " + rows.length);
      assert(findRow(rows, "全部状态").count === counts.__all__, "「全部状态」数字不一致：" + JSON.stringify(rows));
      assert(findRow(rows, "启用").count === counts.active, "「启用」数字不一致");
      assert(findRow(rows, "已关闭").count === counts.disabled, "「已关闭」数字不一致");
      await closeSelect(page);
      return "全部 " + counts.__all__ + " / 启用 " + counts.active + " / 已关闭 " + counts.disabled;
    });
  } catch (error) {
    results.push({ id: "client-keys.counts.parity", name: "连接密钥计数", status: "fail", detail: String(error.message), evidence: [] });
    console.log("FAIL client-keys.counts.parity / " + error.message);
  }

  try {
    await test("public-models.status-filter", "公开模型：新增状态下拉带数字（0 条的「关闭」禁用），选「启用」写进 URL 且列表有行", async () => {
      await gotoPage(session, "/models?tab=public", page.getByRole("combobox", { name: "按模型状态筛选" }));
      const rows = await readOptions(await openCountedSelect(page, "按模型状态筛选"));
      const counts = findCounts((await session.apiGet("/api/v1/public-models/filter-counts")).body, "enabled");
      assert(findRow(rows, "全部状态").count === counts.__all__, "「全部状态」数字不一致：" + JSON.stringify(rows));
      assert(findRow(rows, "启用").count === counts.enabled, "「启用」数字不一致");
      assert(findRow(rows, "关闭").count === counts.disabled, "「关闭」数字不一致");
      if (counts.disabled === 0) assert(findRow(rows, "关闭").disabled, "0 条的「关闭」应禁用");
      await page.getByRole("option", { name: /^启用/ }).click();
      await page.waitForURL(/status=enabled/, { timeout: 10000 });
      await settle(page, { quietMs: 400 });
      assert((await page.locator("tbody tr").count()) > 0, "选「启用」后列表没有行");
      return "全部 " + counts.__all__ + " / 启用 " + counts.enabled + " / 关闭 " + counts.disabled + "；URL " + page.url().split("?")[1];
    });
  } catch (error) {
    results.push({ id: "public-models.status-filter", name: "公开模型状态下拉", status: "fail", detail: String(error.message), evidence: [] });
    console.log("FAIL public-models.status-filter / " + error.message);
  }

  try {
    await test("upstream-models.status-filter", "上游模型：新增状态下拉带数字且与计数接口一致", async () => {
      await gotoPage(session, "/models?tab=upstream", page.getByRole("combobox", { name: "按模型状态筛选" }));
      const rows = await readOptions(await openCountedSelect(page, "按模型状态筛选"));
      const counts = findCounts((await session.apiGet("/api/v1/upstream-models/filter-counts")).body, "enabled");
      assert(findRow(rows, "全部状态").count === counts.__all__, "「全部状态」数字不一致：" + JSON.stringify(rows));
      assert(findRow(rows, "启用").count === counts.enabled, "「启用」数字不一致");
      assert(findRow(rows, "关闭").count === counts.disabled, "「关闭」数字不一致");
      await closeSelect(page);
      return "全部 " + counts.__all__ + " / 启用 " + counts.enabled + " / 关闭 " + counts.disabled;
    });
  } catch (error) {
    results.push({ id: "upstream-models.status-filter", name: "上游模型状态下拉", status: "fail", detail: String(error.message), evidence: [] });
    console.log("FAIL upstream-models.status-filter / " + error.message);
  }

  try {
    await test("users.role-filter-and-counts", "用户列表：新增角色下拉带数字、与角色计数一致；选「客户」写入 ?role= 且列表按角色过滤", async () => {
      await gotoPage(session, "/users", page.getByRole("button", { name: "列表", exact: true }));
      await page.getByRole("button", { name: "列表", exact: true }).click();
      await page.waitForURL(/view=list/, { timeout: 10000 });
      await settle(page, { quietMs: 500 });
      const trigger = page.getByRole("combobox", { name: "用户角色" });
      await trigger.waitFor({ state: "visible", timeout: 20000 });
      const rows = await readOptions(await openCountedSelect(page, "用户角色"));
      const counts = findCounts((await session.apiGet("/api/v1/users/filter-counts")).body, "role");
      const all = findRow(rows, "全部角色");
      assert(all.count === counts.__all__, "「全部角色」数字与接口不一致：" + JSON.stringify(rows) + " 接口 " + JSON.stringify(counts));
      const customer = findRow(rows, "客户");
      assert(customer.count === counts.customer, "「客户」数字与接口不一致：" + JSON.stringify(rows));
      assert(!customer.disabled, "「客户」有成员时不应禁用");
      await page.getByRole("option", { name: /^客户/ }).click();
      await page.waitForURL(/role=customer/, { timeout: 10000 });
      await page.locator("tbody tr").filter({ hasText: "客户" }).first().waitFor({ state: "visible", timeout: 15000 });
      return "全部角色 " + all.count + " / 客户 " + customer.count + "（接口 role 组 " + JSON.stringify(counts) + "）";
    });
  } catch (error) {
    results.push({ id: "users.role-filter-and-counts", name: "用户角色下拉与计数", status: "fail", detail: String(error.message), evidence: [] });
    console.log("FAIL users.role-filter-and-counts / " + error.message);
  }

  try {
    await test("users.status-counts-follow-role", "用户列表：选了角色之后，状态下拉的计数按角色过滤（与接口 role=customer 一致）", async () => {
      await gotoPage(session, "/users?view=list&role=customer", page.getByRole("combobox", { name: "用户状态" }));
      const rows = await readOptions(await openCountedSelect(page, "用户状态"));
      const counts = findCounts((await session.apiGet("/api/v1/users/filter-counts?role=customer")).body, "status");
      assert(findRow(rows, "全部状态").count === counts.__all__, "角色过滤后「全部状态」数字不一致：" + JSON.stringify(rows) + " 接口 " + JSON.stringify(counts));
      assert(findRow(rows, "启用").count === counts.active, "角色过滤后「启用」数字不一致");
      assert(findRow(rows, "关闭").count === counts.disabled, "角色过滤后「关闭」数字不一致");
      await closeSelect(page);
      return "role=customer 下 全部 " + counts.__all__ + " / 启用 " + counts.active + " / 关闭 " + counts.disabled;
    });
  } catch (error) {
    results.push({ id: "users.status-counts-follow-role", name: "用户状态计数随角色变化", status: "fail", detail: String(error.message), evidence: [] });
    console.log("FAIL users.status-counts-follow-role / " + error.message);
  }

  try {
    await test("logs.counts.groups", "日志：状态下拉 9 项都带数字，全部状态 = 成功 + 错误，2xx/4xx/5xx 逐项，结果分类 0 条禁用", async () => {
      await gotoPage(session, "/logs", page.getByRole("combobox", { name: "按状态筛选" }));
      const rows = await readOptions(await openCountedSelect(page, "按状态筛选"));
      assert(rows.length === 9, "日志状态下拉应有 9 项，实际 " + rows.length + "：" + JSON.stringify(rows));
      const all = findRow(rows, "全部状态").count ?? 0;
      const failed = findRow(rows, "全部错误").count ?? 0;
      const ok = findRow(rows, "全部成功").count ?? 0;
      const two = findRow(rows, "2XX 成功").count ?? 0;
      const four = findRow(rows, "4XX 客户端错误").count ?? 0;
      const five = findRow(rows, "5XX 服务端错误").count ?? 0;
      assert(all === ok + failed, "全部状态(" + all + ") ≠ 成功(" + ok + ") + 错误(" + failed + ")");
      assert(ok === two, "全部成功(" + ok + ") ≠ 2XX(" + two + ")");
      assert(failed === four + five, "全部错误(" + failed + ") ≠ 4XX(" + four + ") + 5XX(" + five + ")");
      for (const label of ["超时", "客户端断开", "上游错误"]) {
        const row = findRow(rows, label);
        assert(row.count === 0, "种子日志没有 " + label + "，应为 0，实际 " + row.count);
        assert(row.disabled, "0 条的「" + label + "」应禁用");
      }
      assert(!findRow(rows, "全部状态").disabled, "「全部状态」即使 0 条也应可选");
      measure("logs-status-select", await page.getByRole("listbox").boundingBox());
      return "全部 " + all + " / 成功 " + ok + " / 错误 " + failed + " / 2xx " + two + " / 4xx " + four + " / 5xx " + five;
    });
  } catch (error) {
    results.push({ id: "logs.counts.groups", name: "日志计数分组", status: "fail", detail: String(error.message), evidence: [] });
    console.log("FAIL logs.counts.groups / " + error.message);
  }

  try {
    await test("logs.free-text-no-count", "日志：远程搜索下拉与关键词输入框不显示数量", async () => {
      await gotoPage(session, "/logs", page.getByRole("combobox", { name: "按状态筛选" }));
      const keyword = page.getByRole("textbox", { name: "关键词或查询语法" });
      await keyword.waitFor({ state: "visible", timeout: 10000 });
      assert((await keyword.getAttribute("value")) === null || (await keyword.inputValue()) === "", "关键词输入框不应预填计数");
      const modelCombo = page.getByRole("combobox", { name: "按公开模型筛选" });
      await modelCombo.click();
      await page.waitForTimeout(800);
      const slotCount = await page.locator(COUNT_SLOT).count();
      assert(slotCount === 0, "远程搜索下拉里出现了计数标记：" + slotCount);
      const trimmed = (await keyword.inputValue()).trim();
      assert(!/\\d+$/.test(trimmed), "关键词输入框里出现了计数样式的数字：" + trimmed);
      await page.keyboard.press("Escape");
      return "远程搜索下拉计数标记 0 个；关键词输入框为空";
    });
  } catch (error) {
    results.push({ id: "logs.free-text-no-count", name: "自由文本不显示计数", status: "fail", detail: String(error.message), evidence: [] });
    console.log("FAIL logs.free-text-no-count / " + error.message);
  }

  try {
    await test("logs.zero-count-keyword", "日志：关键词无命中时 全部状态 显示 0，其余选项 0 且禁用，列表给空态", async () => {
      await gotoPage(session, "/logs", page.getByRole("combobox", { name: "按状态筛选" }));
      const keyword = page.getByRole("textbox", { name: "关键词或查询语法" });
      await keyword.fill("w13-no-such-keyword");
      await page.getByRole("button", { name: "查询", exact: true }).click();
      await page.waitForURL(/keyword=w13-no-such-keyword/, { timeout: 10000 });
      await page.getByText("没有匹配的日志").first().waitFor({ state: "visible", timeout: 20000 });
      const rows = await readOptions(await openCountedSelect(page, "按状态筛选"));
      const all = findRow(rows, "全部状态");
      assert(all.count === 0, "无命中时「全部状态」应显示 0，实际 " + all.count);
      assert(!all.disabled, "「全部状态」即使 0 条也应可选");
      for (const row of rows.filter((item) => item.label !== "全部状态")) {
        assert(row.count === 0 && row.disabled, "无命中时「" + row.label + "」应为 0 且禁用，实际 " + JSON.stringify(row));
      }
      return "9 项全部 0；除「全部状态」外均禁用；列表空态可见";
    });
  } catch (error) {
    results.push({ id: "logs.zero-count-keyword", name: "日志无命中时 0 条禁用", status: "fail", detail: String(error.message), evidence: [] });
    console.log("FAIL logs.zero-count-keyword / " + error.message);
  }

  try {
    await test("screenshots.upstreams", "上游渠道页：展开状态下拉，浅色 + 深色 1440×900", async () => {
      await setTheme(page, "light");
      await gotoPage(session, "/upstreams", page.getByRole("combobox", { name: "按状态筛选" }));
      await openCountedSelect(page, "按状态筛选");
      // 浮层有 fade-in/zoom-in 入场动画（ui/select 的 data-state=open 动画类）：等动画结束再截，
      // 否则截到的是半透明甚至还在 trigger 位置缩放的帧。
      await page.waitForTimeout(400);
      const light = await shot(page, "upstreams-status-counts-light-1440x900");
      await closeSelect(page);
      await setTheme(page, "dark");
      await page.reload({ waitUntil: "domcontentloaded" });
      await settle(page, { quietMs: 400, requireControls: true });
      await openCountedSelect(page, "按状态筛选");
      await page.waitForTimeout(400);
      const dark = await shot(page, "upstreams-status-counts-dark-1440x900");
      await closeSelect(page);
      return light + " / " + dark;
    });
  } catch (error) {
    results.push({ id: "screenshots.upstreams", name: "上游渠道页截图", status: "fail", detail: String(error.message), evidence: currentEvidence.slice() });
    console.log("FAIL screenshots.upstreams / " + error.message);
  }

  try {
    await test("screenshots.logs", "日志页：展开状态下拉，浅色 + 深色 1440×900", async () => {
      await setTheme(page, "light");
      await gotoPage(session, "/logs", page.getByRole("combobox", { name: "按状态筛选" }));
      await openCountedSelect(page, "按状态筛选");
      await page.waitForTimeout(400);
      const light = await shot(page, "logs-status-counts-light-1440x900");
      await closeSelect(page);
      await setTheme(page, "dark");
      await page.reload({ waitUntil: "domcontentloaded" });
      await settle(page, { quietMs: 400, requireControls: true });
      await openCountedSelect(page, "按状态筛选");
      await page.waitForTimeout(400);
      const dark = await shot(page, "logs-status-counts-dark-1440x900");
      await closeSelect(page);
      return light + " / " + dark;
    });
  } catch (error) {
    results.push({ id: "screenshots.logs", name: "日志页截图", status: "fail", detail: String(error.message), evidence: currentEvidence.slice() });
    console.log("FAIL screenshots.logs / " + error.message);
  }

  await setTheme(page, "light").catch(() => {});
  const freshness = session.errorsSince({ console: 0, page: 0 });
  if (freshness.consoleErrors.length > 0 || freshness.pageErrors.length > 0) {
    console.log("WARN 控制台错误：" + JSON.stringify(freshness).slice(0, 300));
  }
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
    "# W13 票 103 · 筛选命中数量 浏览器验收",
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
