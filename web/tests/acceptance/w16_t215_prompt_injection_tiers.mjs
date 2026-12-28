#!/usr/bin/env node
/**
 * W16 票 215 验收：提示词注入四档挡位与界面（网关策略 › 流量策略）。
 *
 * 核验接缝（票面）：浏览器端到端——四档可下拉切换并保存下发、预设可编辑覆盖（预设与标记
 * 由策略有效态接口下发，前端不另存）、页面写明当前生效档与所有被自定义的档、没有更新按钮
 * （负向断言）、禁用与错误写明原因、保存强确认里的定性提示不含具体数字、四态齐全。
 *
 * 运行（先构建 dist 到临时目录，不要写 web/dist）：
 *   cd web && npx vite build --outDir <临时目录>/dist --emptyOutDir
 *   node web/tests/acceptance/w16_t215_prompt_injection_tiers.mjs --dist <临时目录>/dist --out <证据目录>
 *
 * 退出码：0 全部 PASS；1 有 FAIL；2 环境/依赖未就绪。
 * 隔离站点：临时 SQLite + 临时 ag-config（在系统临时目录，结束即删）；不访问 3700/3600/8000。
 */
import fs from "node:fs";
import os from "node:os";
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
const API_PORT = Number(flags.get("api-port") || process.env.W16_T215_API_PORT || 3951);
const WEB_PORT = Number(flags.get("web-port") || process.env.W16_T215_WEB_PORT || 3952);
const HEADED = flags.has("headed");
const CHANNEL = flags.get("channel") || process.env.PLAYWRIGHT_CHANNEL || "";
const ADMIN_CRED = parseCred(flags.get("admin") || process.env.W16_T215_ADMIN, {
  user: "admin",
  pass: "admin",
});
const DIST = path.resolve(flags.get("dist") || path.join(WEB_ROOT, "dist"));
const OUT = path.resolve(
  flags.get("out") ||
    process.env.W16_T215_OUT ||
    path.join(ROOT, "web", "tests", ".logs", "acceptance", "w16-t215-prompt-injection-" + stamp()),
);
fs.mkdirSync(OUT, { recursive: true });
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "w16-t215-site-"));
// 隔离站点没有基座网关管理口：关掉管理端探活，保存下发不等默认 127.0.0.1:15000 的 30 秒超时。
process.env.SLIPSTREAM_AG_ADMIN_ADDR = "off";

const VIEWPORT = { width: 1440, height: 900 };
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
  try {
    const detail = await fn();
    results.push({
      id,
      name,
      status: "pass",
      detail: detail || "",
      evidence: currentEvidence.slice(),
    });
    console.log("PASS " + id + (detail ? " / " + detail : ""));
    return true;
  } catch (error) {
    const message = String((error && error.message) || error);
    results.push({
      id,
      name,
      status: "fail",
      detail: message,
      evidence: currentEvidence.slice(),
    });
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
  webRoot: WEB_ROOT,
  distDir: DIST,
  apiPort: API_PORT,
  webPort: WEB_PORT,
  outDir: WORK,
  dbName: "w16-t215.db",
  secretKey: "w16-t215-acceptance-only",
  adminCred: ADMIN_CRED,
});

async function openAdminSession(base) {
  const session = await openSession(browser, {
    base,
    apiBase: base,
    role: "admin",
    viewport: VIEWPORT,
    outDir: OUT,
  });
  const outcome = await session.login(ADMIN_CRED);
  assert(outcome.ok, "登录失败：" + outcome.message);
  return session;
}

async function waitForText(page, text, timeout = 10000) {
  await page.waitForFunction(
    (needle) => (document.body.innerText || "").includes(needle),
    text,
    { timeout },
  );
}

async function waitEnabled(page, locator, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await locator.isEnabled()) return;
    await page.waitForTimeout(100);
  }
  throw new CheckError("控件未在 " + timeout + "ms 内变为可用");
}

async function injectionCard(page) {
  return page.locator('[data-slot="prompt-injection"]').first();
}

async function injectionText(page) {
  const card = await injectionCard(page);
  return (await card.innerText()).trim();
}

/** 注入卡与页面主区的按钮文案：负向断言没有「更新 / 拉取 / 联网 / 升级」类按钮。 */
async function buttonLabels(page, selector) {
  return page.locator(selector).evaluateAll((nodes) =>
    nodes
      .filter((node) => {
        if (typeof node.checkVisibility === "function") return node.checkVisibility();
        return node.offsetParent !== null || node.getClientRects().length > 0;
      })
      .map((node) => (node.textContent || "").replace(/\s+/g, " ").trim()),
  );
}

const UPDATE_LABEL = /更新|拉取|联网|升级|检查版本/;

async function assertNoUpdateButtons(page, scopeLabel) {
  const inCard = await buttonLabels(
    page,
    '[data-slot="prompt-injection"] button, [data-slot="prompt-injection"] [role="button"]',
  );
  assert(
    inCard.every((label) => !UPDATE_LABEL.test(label)),
    scopeLabel + "的注入卡里出现了更新/拉取类按钮：" + inCard.join("、"),
  );
  const inMain = await buttonLabels(page, "main button");
  assert(
    inMain.every((label) => !UPDATE_LABEL.test(label)),
    scopeLabel + "页面出现了更新/拉取类按钮：" + inMain.join("、"),
  );
}

async function apiPolicies(session) {
  const response = await session.apiGet("/api/v1/policies");
  assert(response.status === 200, "GET /api/v1/policies 失败：" + response.status);
  return response.body;
}

async function runChecks(base) {
  const session = await openAdminSession(base);
  const page = session.page;

  await test("readonly-default", "只读态：当前生效档 off、已自定义的档为空、作用范围说明与无更新按钮", async () => {
    await page.goto(base + "/gateway-policies", { waitUntil: "domcontentloaded" });
    await settle(page, { quietMs: 400 });
    await (await injectionCard(page)).waitFor({ state: "visible", timeout: 15000 });
    const body = await apiPolicies(session);
    const effective = body.effective.prompt_injection;
    assert(effective.gear === "off", "默认生效档应为 off，实际 " + effective.gear);
    const text = await injectionText(page);
    for (const needle of [
      "当前生效档",
      "off（未启用）",
      "已自定义的档",
      "无（全部使用后端预设文本）",
      "只注入走 chat 端点（/v1/chat/completions）的入站请求；responses",
      "anthropic 与 gemini 未实测",
      "请先移除其一",
      "本页不做联网拉取或版本更新",
    ]) {
      assert(text.includes(needle), "只读注入卡缺少「" + needle + "」，实际：" + text.slice(0, 400));
    }
    assert(!text.includes("最小开关"), "只读注入卡仍残留票 214 的最小开关文案");
    assert(!/(^|\D)(26|42)(\D|$)/.test(text), "注入卡不应出现单个请求样本数字 26 / 42");
    assert(!(await page.locator("main").innerText()).includes("最小开关"), "页面仍残留「最小开关」文案");
    await assertNoUpdateButtons(page, "只读态");
    await shot(page, "01-readonly-off-1440x900");
    return "生效档 off、无自定义档、无更新按钮；预设来自有效态（marker=" + effective.marker + "）";
  });

  await test("edit-four-gears-and-overrides", "编辑态：四档下拉、预设来自后端、覆盖可编辑、就地错误与禁用原因、撤销覆盖", async () => {
    const body = await apiPolicies(session);
    const effective = body.effective.prompt_injection;
    const marker = effective.marker;
    const presets = Object.fromEntries(effective.gears.map((item) => [item.gear, item.preset]));
    await page.locator("main").getByRole("button", { name: "编辑", exact: true }).click();
    await page.locator('[data-slot="prompt-injection-text-lite"]').waitFor({ state: "visible" });

    // 刚进编辑态零改动：保存按钮禁用，保存栏写明原因（规范 7.5）。
    const saveButton = page.locator('[data-slot="save-bar"]').getByRole("button", { name: "保存", exact: true });
    assert(await saveButton.isDisabled(), "刚进入编辑态（零改动）保存按钮应禁用");
    const idleBarText = await page.locator('[data-slot="save-bar"]').innerText();
    assert(idleBarText.includes("没有待保存修改"), "零改动时保存栏未写明禁用的原因：" + idleBarText);

    for (const gear of ["lite", "full", "ultra"]) {
      const value = await page.locator('[data-slot="prompt-injection-text-' + gear + '"]').inputValue();
      assert(
        value === presets[gear],
        gear + " 档编辑器初值必须等于后端下发的预设文本（前端不另存），实际：" + value.slice(0, 80),
      );
    }
    const editText = await injectionText(page);
    assert(editText.includes(marker), "编辑卡未展示后端下发的固定标记：" + marker);
    assert(
      !editText.includes("SLIPSTREAM-PROMPT-GUARD") || marker === "SLIPSTREAM-PROMPT-GUARD",
      "前端不得写死固定标记文本",
    );

    // 四档下拉：打开列表，确认 off / lite / full / ultra 四个选项齐全，并切到 lite。
    const trigger = page.locator("#policy-prompt-injection-gear");
    assert((await trigger.innerText()).includes("off"), "默认下拉应显示 off，实际：" + (await trigger.innerText()));
    await trigger.click();
    await page.locator('[role="option"]').first().waitFor({ state: "visible" });
    const optionLabels = await page.locator('[role="option"]').evaluateAll((nodes) =>
      nodes.map((node) => (node.textContent || "").replace(/\s+/g, " ").trim()),
    );
    assert(optionLabels.length === 4, "下拉选项应有四档，实际：" + optionLabels.join(" / "));
    for (const gear of ["off", "lite", "full", "ultra"]) {
      assert(
        optionLabels.some((label) => label.startsWith(gear)),
        "下拉缺少 " + gear + " 档，实际：" + optionLabels.join(" / "),
      );
    }
    await page.locator('[role="option"]').filter({ hasText: /^lite/ }).click();
    await waitForText(page, "草稿挡位：lite");
    assert((await trigger.innerText()).includes("lite"), "切档后下拉未显示 lite");

    // 非法覆盖：首行缺固定标记 → 就地 role=alert 报错、保存门禁与按钮 title 写明原因。
    const liteInput = page.locator('[data-slot="prompt-injection-text-lite"]');
    await liteInput.fill("没有标记的覆盖");
    await page.locator('[data-slot="prompt-injection-error-lite"]').waitFor({ state: "visible" });
    const errorText = await page.locator('[data-slot="prompt-injection-error-lite"]').innerText();
    assert(errorText.includes("首行必须是固定标记 " + marker), "就地错误未写明固定标记：" + errorText);
    assert(errorText.includes("放回首行"), "就地错误未写清怎么办：" + errorText);
    assert(
      (await liteInput.getAttribute("aria-invalid")) === "true",
      "非法覆盖的输入框必须 aria-invalid=true",
    );
    const blocked = page.locator('[data-slot="save-blocked"]');
    await blocked.waitFor({ state: "visible" });
    assert(
      (await blocked.innerText()).includes("流量策略暂不能保存：提示词注入：lite 档覆盖文本首行必须是固定标记"),
      "页级保存门禁未显示注入覆盖原因：" + (await blocked.innerText()),
    );
    assert(await saveButton.isDisabled(), "非法覆盖时保存按钮必须禁用");
    assert(
      ((await saveButton.getAttribute("title")) || "").includes("首行必须是固定标记"),
      "禁用的保存按钮 title 未写明原因：" + (await saveButton.getAttribute("title")),
    );
    const dryRunButton = page
      .locator('[data-slot="save-bar"]')
      .getByRole("button", { name: "试运行校验", exact: true });
    assert(await dryRunButton.isDisabled(), "非法覆盖时试运行校验按钮必须禁用");
    await shot(page, "03-invalid-override-reason-1440x900");

    // 修正 lite 覆盖，再给 ultra 写覆盖（两档同时自定义）。
    const liteOverride = marker + "\n自定义 lite 验收覆盖：只回答订单相关问题。";
    const ultraOverride = marker + "\n自定义 ultra 验收覆盖：逐条核对并在越界时拒绝。";
    await liteInput.fill(liteOverride);
    await page.locator('[data-slot="prompt-injection-error-lite"]').waitFor({ state: "detached" });
    await blocked.waitFor({ state: "detached" });
    await waitEnabled(page, saveButton);
    await page.locator('[data-slot="prompt-injection-text-ultra"]').fill(ultraOverride);
    await waitForText(page, "草稿已自定义");
    const summaryText = await page.locator('[data-slot="prompt-injection-summary"]').innerText();
    assert(summaryText.includes("lite 已自定义"), "草稿摘要未列出 lite 自定义档：" + summaryText);
    assert(summaryText.includes("ultra 已自定义"), "草稿摘要未列出 ultra 自定义档：" + summaryText);

    // 撤销覆盖：给 full 改一行再撤销，输入与状态回到后端预设。
    const fullInput = page.locator('[data-slot="prompt-injection-text-full"]');
    await fullInput.fill(presets.full + "\n临时修改一行");
    await waitForText(page, "草稿已自定义");
    await page
      .locator('[data-slot="prompt-injection-gear-full"]')
      .getByRole("button", { name: "撤销覆盖", exact: true })
      .click();
    await page.waitForFunction(
      ({ id, expected }) => document.getElementById(id)?.value === expected,
      { id: "policy-prompt-injection-full", expected: presets.full },
    );
    const fullSlotText = await page.locator('[data-slot="prompt-injection-gear-full"]').innerText();
    assert(fullSlotText.includes("使用后端预设"), "撤销覆盖后 full 档应回到「使用后端预设」，实际：" + fullSlotText);
    const afterUndoSummary = await page.locator('[data-slot="prompt-injection-summary"]').innerText();
    assert(!afterUndoSummary.includes("full 已自定义"), "撤销 full 覆盖后摘要不应再列 full：" + afterUndoSummary);
    await assertNoUpdateButtons(page, "编辑态");
    await shot(page, "02-edit-tier-overrides-1440x900");
    return "四档下拉齐全并切到 lite；预设初值逐字等于后端下发；非法覆盖就地报错且保存禁用写明原因；lite/ultra 覆盖与 full 撤销覆盖均生效";
  });

  await test("save-confirm-and-dispatch", "保存强确认：定性提示不含 26/42，输入「下发」后保存并下发，只读态显示生效档与全部自定义档", async () => {
    const body = await apiPolicies(session);
    const marker = body.effective.prompt_injection.marker;
    const liteOverride = marker + "\n自定义 lite 验收覆盖：只回答订单相关问题。";
    const ultraOverride = marker + "\n自定义 ultra 验收覆盖：逐条核对并在越界时拒绝。";
    const saveButton = page.locator('[data-slot="save-bar"]').getByRole("button", { name: "保存", exact: true });
    await waitEnabled(page, saveButton);
    await saveButton.click();
    const dialog = page.locator('[role="alertdialog"]');
    await dialog.waitFor({ state: "visible" });
    const dialogText = (await dialog.innerText()).replace(/\s+/g, " ");
    assert(dialogText.includes("保存并下发"), "确认框标题未写明保存并下发：" + dialogText.slice(0, 120));
    assert(
      dialogText.includes("切档会改变每个 chat 请求的输入用量"),
      "保存强确认缺少定性提示「切档会改变每个 chat 请求的输入用量」：" + dialogText,
    );
    const note = await dialog.locator('[data-slot="save-confirm-prompt-injection"]').innerText();
    assert(note.includes("切档会改变每个 chat 请求的输入用量"), "定性提示槽位缺文案：" + note);
    assert(!/\d/.test(note), "定性提示不得含具体数字（26 / 42 是单个请求样本）：" + note);
    assert(!/(^|\D)(26|42)(\D|$)/.test(dialogText), "确认框出现了样本数字 26 / 42：" + dialogText);
    const dialogButtons = await dialog.locator("button").evaluateAll((nodes) =>
      nodes.map((node) => (node.textContent || "").replace(/\s+/g, " ").trim()),
    );
    assert(
      dialogButtons.every((label) => !UPDATE_LABEL.test(label)),
      "确认框里出现了更新/拉取类按钮：" + dialogButtons.join("、"),
    );
    const confirmButton = dialog.getByRole("button", { name: "保存", exact: true });
    assert(await confirmButton.isDisabled(), "强确认未输入「下发」前确认按钮必须禁用");
    assert(
      ((await confirmButton.getAttribute("title")) || "").includes("请先输入「下发」"),
      "强确认禁用按钮未写明原因",
    );
    await dialog.locator('[data-slot="confirm-dialog-require-input"]').fill("下发");
    await waitEnabled(page, confirmButton);
    await shot(page, "05-confirm-prompt-injection-1440x900");

    const [response] = await Promise.all([
      page.waitForResponse(
        (item) =>
          new URL(item.url()).pathname === "/api/v1/policy-bundle" && item.request().method() === "PUT",
      ),
      confirmButton.click(),
    ]);
    assert(response.status() === 200, "保存下发失败：HTTP " + response.status() + " " + (await response.text()).slice(0, 300));
    const savedBody = await response.json();
    assert(savedBody.policies.config.prompt_injection.gear === "lite", "保存后的 gear 应为 lite");
    assert(
      JSON.stringify(savedBody.policies.config.prompt_injection.overrides) ===
        JSON.stringify({ lite: liteOverride, ultra: ultraOverride }),
      "保存后的覆盖不是 lite+ultra 两份：" + JSON.stringify(savedBody.policies.config.prompt_injection),
    );
    assert(
      JSON.stringify(savedBody.policies.effective.prompt_injection.customized) === JSON.stringify(["lite", "ultra"]),
      "有效态未列全两个自定义档：" + JSON.stringify(savedBody.policies.effective.prompt_injection.customized),
    );

    await page.locator('[data-slot="prompt-injection-text-lite"]').waitFor({ state: "detached" });
    await waitForText(page, "当前实际注入文本（lite 档）");
    await waitForText(page, "lite 已自定义");
    const cardText = await injectionText(page);
    assert(!cardText.includes("off（未启用）"), "保存后当前生效档不应还是 off");
    assert(cardText.includes("lite 已自定义"), "只读态未列出 lite 已自定义：" + cardText.slice(0, 300));
    assert(cardText.includes("ultra 已自定义"), "只读态未列出 ultra 已自定义：" + cardText.slice(0, 300));
    assert(cardText.includes(liteOverride), "只读态的实际注入文本应为 lite 覆盖全文");
    const pre = await page.locator('[data-slot="prompt-injection-active-text"]').innerText();
    assert(pre === liteOverride, "只读态当前实际注入文本与 lite 覆盖不一致：\n" + pre.slice(0, 200));
    await assertNoUpdateButtons(page, "保存后只读态");
    await shot(page, "04-saved-readonly-1440x900");
    return "强确认定性提示通过（无 26/42）；保存下发后只读态显示生效档 lite 与全部自定义档 lite/ultra，实际注入文本为 lite 覆盖";
  });

  await test("switch-gear-and-dispatch", "切档 lite → full 并保存下发：覆盖保留、当前实际注入文本切换为 full 预设", async () => {
    const body = await apiPolicies(session);
    const marker = body.effective.prompt_injection.marker;
    const liteOverride = marker + "\n自定义 lite 验收覆盖：只回答订单相关问题。";
    const fullPreset = body.effective.prompt_injection.gears.find((item) => item.gear === "full").preset;
    await page.locator("main").getByRole("button", { name: "编辑", exact: true }).click();
    await page.locator('[data-slot="prompt-injection-text-lite"]').waitFor({ state: "visible" });
    await page.locator("#policy-prompt-injection-gear").click();
    await page.locator('[role="option"]').filter({ hasText: /^full/ }).click();
    await waitForText(page, "草稿挡位：full");
    // 切档不动各档覆盖：lite 仍显示自定义覆盖文本。
    assert(
      (await page.locator('[data-slot="prompt-injection-text-lite"]').inputValue()) === liteOverride,
      "切档后 lite 自定义覆盖被改动，应在草稿中保留",
    );
    const saveButton = page.locator('[data-slot="save-bar"]').getByRole("button", { name: "保存", exact: true });
    await waitEnabled(page, saveButton);
    await saveButton.click();
    const dialog = page.locator('[role="alertdialog"]');
    await dialog.waitFor({ state: "visible" });
    assert(
      (await dialog.innerText()).includes("切档会改变每个 chat 请求的输入用量"),
      "切档保存的强确认缺少定性提示",
    );
    await dialog.locator('[data-slot="confirm-dialog-require-input"]').fill("下发");
    const confirmButton = dialog.getByRole("button", { name: "保存", exact: true });
    await waitEnabled(page, confirmButton);
    const [response] = await Promise.all([
      page.waitForResponse(
        (item) =>
          new URL(item.url()).pathname === "/api/v1/policy-bundle" && item.request().method() === "PUT",
      ),
      confirmButton.click(),
    ]);
    assert(response.status() === 200, "切档保存失败：HTTP " + response.status() + " " + (await response.text()).slice(0, 300));
    const savedBody = await response.json();
    assert(savedBody.policies.config.prompt_injection.gear === "full", "切档保存后 gear 应为 full");
    assert(
      JSON.stringify(savedBody.policies.config.prompt_injection.overrides) ===
        JSON.stringify({
          lite: liteOverride,
          ultra: marker + "\n自定义 ultra 验收覆盖：逐条核对并在越界时拒绝。",
        }),
      "切档保存不应清掉各档覆盖：" + JSON.stringify(savedBody.policies.config.prompt_injection.overrides),
    );
    assert(
      savedBody.policies.effective.prompt_injection.active_text === fullPreset,
      "切到 full 后实际生效文本应为 full 预设",
    );
    await page.locator('[data-slot="prompt-injection-text-full"]').waitFor({ state: "detached" });
    await waitForText(page, "当前实际注入文本（full 档）");
    const pre = await page.locator('[data-slot="prompt-injection-active-text"]').innerText();
    assert(pre === fullPreset, "只读态实际注入文本未切换为 full 预设：\n" + pre.slice(0, 200));
    const cardText = await injectionText(page);
    assert(!pre.includes("自定义 lite 验收覆盖"), "切档后旧 lite 覆盖不应留在实际注入文本中");
    assert(cardText.includes("lite 已自定义") && cardText.includes("ultra 已自定义"), "切档后只读态仍应列出全部已自定义的档");
    await shot(page, "06-gear-full-saved-1440x900");
    return "下拉切到 full 并保存下发：gear=full、lite/ultra 覆盖保留、当前实际注入文本为 full 预设（旧 lite 覆盖不再生效）";
  });

  await test("four-states", "四态齐全：加载骨架、错误态+重试、空态+重新加载策略、正常态", async () => {
    const realBody = await apiPolicies(session);

    // 加载态：拦住 GET /api/v1/policies，页面应显示整页骨架。
    const routePattern = "**/api/v1/policies";
    let releaseLoad;
    const loadGate = new Promise((resolve) => {
      releaseLoad = resolve;
    });
    let markLoadDone;
    const loadDone = new Promise((resolve) => {
      markLoadDone = resolve;
    });
    const loadingHandler = async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      try {
        await loadGate;
        await route.continue();
      } catch {
        // 页面退出或已解除路由时忽略——此时请求已不再需要继续。
      } finally {
        markLoadDone();
      }
    };
    await page.route(routePattern, loadingHandler);
    try {
      await page.goto(base + "/gateway-policies", { waitUntil: "domcontentloaded" });
      await page.locator('[data-slot="gateway-policies-loading"]').waitFor({ state: "visible", timeout: 8000 });
      await shot(page, "07-state-loading-1440x900");
      releaseLoad();
      await page.locator('[data-slot="prompt-injection"]').first().waitFor({ state: "visible", timeout: 15000 });
      await Promise.race([loadDone, page.waitForTimeout(2000)]);
    } finally {
      releaseLoad();
      await Promise.race([loadDone, page.waitForTimeout(2000)]);
      await page.unroute(routePattern, loadingHandler).catch(() => {});
    }

    // 错误态：GET /api/v1/policies 返回 500，应就地说明失败与重试；重试后恢复。
    const errorHandler = async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          code: "INTERNAL_ERROR",
          message: "验收模拟的策略加载失败",
          request_id: "w16-t215",
          details: {},
        }),
      });
    };
    const retry = page.locator("main").getByRole("button", { name: "重试", exact: true });
    await page.route(routePattern, errorHandler);
    try {
      await page.goto(base + "/gateway-policies", { waitUntil: "domcontentloaded" });
      await waitForText(page, "策略配置加载失败");
      const errorText = await page.locator("main").innerText();
      assert(errorText.includes("GET /api/v1/policies"), "错误态未写明失败步骤：" + errorText.slice(0, 300));
      assert(
        errorText.includes("验收模拟的策略加载失败"),
        "错误态未展示服务端返回的中文原因：" + errorText.slice(0, 300),
      );
      assert(
        !errorText.includes("Internal Server Error"),
        "错误态不应把英文 5xx 原文直接暴露给用户：" + errorText.slice(0, 300),
      );
      await retry.waitFor({ state: "visible" });
      await shot(page, "08-state-error-1440x900");
    } finally {
      await page.unroute(routePattern, errorHandler).catch(() => {});
    }
    await retry.click();
    await page.locator('[data-slot="prompt-injection"]').first().waitFor({ state: "visible", timeout: 15000 });
    await waitForText(page, "当前生效档");

    // 空态：有效态里的预设挡位为空，应显示空态（标题 + 说明 + 下一步按钮）；点按钮重新加载后恢复。
    let emptyHits = 0;
    const emptyHandler = async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      emptyHits += 1;
      if (emptyHits === 1) {
        const emptyBody = structuredClone(realBody);
        emptyBody.effective.prompt_injection = {
          ...emptyBody.effective.prompt_injection,
          gear: "off",
          gears: [],
          customized: [],
          active_text: null,
        };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(emptyBody),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(realBody),
      });
    };
    await page.route(routePattern, emptyHandler);
    try {
      await page.goto(base + "/gateway-policies", { waitUntil: "domcontentloaded" });
      const emptySlot = page.locator('[data-slot="prompt-injection-empty"]');
      await emptySlot.waitFor({ state: "visible", timeout: 15000 });
      const emptyText = await emptySlot.innerText();
      assert(emptyText.includes("后端没有下发提示词注入预设文本"), "空态标题未说明为什么没有：" + emptyText);
      assert(emptyText.includes("重新加载策略"), "空态缺少下一步按钮：" + emptyText);
      assert(
        (await page.locator('[data-slot="prompt-injection-text-lite"]').count()) === 0,
        "空态下不应渲染覆盖编辑器",
      );
      await shot(page, "09-state-empty-1440x900");
      await emptySlot.getByRole("button", { name: "重新加载策略", exact: true }).click();
      await emptySlot.waitFor({ state: "detached", timeout: 10000 });
      await waitForText(page, "当前实际注入文本");
    } finally {
      await page.unroute(routePattern, emptyHandler).catch(() => {});
    }

    return "加载（骨架 data-slot=gateway-policies-loading）、错误（策略配置加载失败 + 重试恢复）、空（预设为空 + 重新加载策略恢复）、正常（生效档与注入文本）四态均验证";
  });

  await test("narrow-and-negative", "窄屏 390×844 无横向溢出；全页无更新/拉取类按钮（负向断言）", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + "/gateway-policies", { waitUntil: "domcontentloaded" });
    await settle(page, { quietMs: 400 });
    await (await injectionCard(page)).waitFor({ state: "visible", timeout: 15000 });
    const metrics = await (await injectionCard(page)).evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        width: rect.width,
        viewport: window.innerWidth,
        docWidth: document.documentElement.scrollWidth,
      };
    });
    assert(metrics.left >= 0 && metrics.right <= metrics.viewport + 0.5, "注入卡在窄屏超出视口：" + JSON.stringify(metrics));
    assert(metrics.docWidth <= metrics.viewport + 1, "页面在 390 宽出现横向滚动：" + JSON.stringify(metrics));
    await assertNoUpdateButtons(page, "窄屏");
    await shot(page, "10-narrow-390x844");
    await page.setViewportSize(VIEWPORT);
    return "390×844 注入卡宽 " + Math.round(metrics.width) + "px 未溢出；页面与注入卡没有更新/拉取类按钮";
  });

  // console / 未捕获异常：错误态测试有意制造一次 500，资源加载失败那一行属预期，其余必须为空。
  const expectedConsole = session.consoleErrors.filter((line) =>
    /Failed to load resource: the server responded with a status of 500/.test(line),
  );
  const unexpectedConsole = session.consoleErrors.filter(
    (line) => !/Failed to load resource: the server responded with a status of 500/.test(line),
  );
  await test("console-clean", "全程无非预期 console error 与未捕获异常（错误态预期 500 资源日志除外）", async () => {
    assert(
      unexpectedConsole.length === 0,
      "出现非预期 console error：" + unexpectedConsole.slice(0, 3).join(" | "),
    );
    assert(session.pageErrors.length === 0, "出现未捕获异常：" + session.pageErrors.slice(0, 3).join(" | "));
    return "console error 0 条" + (expectedConsole.length > 0 ? "（预期 500 资源日志 " + expectedConsole.length + " 条）" : "") + "，未捕获异常 0 条";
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
  } catch (error) {
    console.error("隔离站点启动失败：" + String((error && error.stack) || error));
    process.exitCode = 2;
    return;
  }
  try {
    ({ browser } = await launchBrowser(playwright, { channel: CHANNEL, headed: HEADED }));
    await runChecks(base);
  } catch (error) {
    console.error("验收脚本异常：" + String((error && error.stack) || error));
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    isolatedSite.stop();
    try {
      fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // 临时目录清理失败不改变验收结论
    }
  }
  const passed = results.filter((item) => item.status === "pass").length;
  const failed = results.length - passed;
  console.log("\nRESULT " + passed + "/" + results.length + " passed" + (failed > 0 ? "，" + failed + " failed" : ""));
  console.log("证据目录：" + OUT);
  if (failed > 0 || results.length === 0) process.exitCode = 1;
}

await main();
