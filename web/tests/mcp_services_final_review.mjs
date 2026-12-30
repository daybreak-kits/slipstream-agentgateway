#!/usr/bin/env node
/**
 * Real-browser component regressions for the final MCP admin review fixes.
 *
 * Runs the actual McpServicesPage plus real secret/audience/lifecycle panels
 * under Vite and headless Chromium. Only controlPlane network calls and
 * bootstrap permissions are bridged to the fixture (see tests/harness/*-bridge.ts).
 *
 *   node web/tests/mcp_services_final_review.mjs
 *
 * Exit 0: every regression passed; exit 1: a check failed or browser/runtime error.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createServer } from "vite";

import { launchBrowser, loadPlaywright } from "./lib/cli.mjs";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HARNESS_PATH = "/tests/harness/mcp-services-review.html";
async function reservePort() {
  return await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

async function openFixture(browser, base, { clockTime = null } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(String(error.message || error)));
  if (clockTime !== null) await page.clock.install({ time: clockTime });
  await page.goto(base + HARNESS_PATH, { waitUntil: "domcontentloaded", timeout: 30000 });
  try {
    await page
      .locator('[data-mcp-secret-panel="mcp_install"]')
      .waitFor({ state: "attached", timeout: 20000 });
  } catch (error) {
    const rootText = await page
      .locator("#root")
      .innerText()
      .catch(() => "");
    await context.close();
    throw new Error(
      "harness did not mount: " +
        error.message.split("\n")[0] +
        " | console=" +
        JSON.stringify(consoleErrors.slice(0, 5)) +
        " | pageErrors=" +
        JSON.stringify(pageErrors.slice(0, 5)) +
        " | root=" +
        JSON.stringify(rootText.slice(0, 300)),
    );
  }
  return { context, page, consoleErrors, pageErrors };
}

async function counts(page) {
  return await page.evaluate(() => structuredClone(window.__mcpReviewApi.counts));
}

async function waitFor(check, message, timeout = 8000) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("timed out: " + message + (lastError ? " (" + lastError.message + ")" : ""));
}

async function testFaDirtyInputsSurviveFiltering(browser, base) {
  const { context, page, consoleErrors, pageErrors } = await openFixture(browser, base);
  try {
    const draft = page.locator("article", {
      has: page.locator('[data-mcp-secret-panel="mcp_install"]'),
    });
    const otherDraft = page.locator("article", {
      has: page.locator('[data-mcp-audience-panel="mcp_zebra"]'),
    });
    const secretPanel = page.locator('[data-mcp-secret-panel="mcp_install"]');
    const secret = draft.locator('[data-mcp-secret-input="api_key"]');
    const audience = page.locator('[data-mcp-audience-panel="mcp_install"]');
    const role = page.locator('[data-audience-role="reseller"]');
    await draft.waitFor({ state: "visible" });
    await role.waitFor({ state: "visible" });
    assert.equal(
      await secret.isDisabled(),
      false,
      "unstored disabled draft should accept staged secret input",
    );
    assert.equal(await page.evaluate(() => window.__mcpReviewDirty()), false);

    const typedSecret = "review-secret-staged-0123456789";
    await secret.fill(typedSecret);
    await waitFor(
      () => page.evaluate(() => window.__mcpReviewDirty()),
      "secret dirty guard registers",
    );
    assert.equal(await secretPanel.getAttribute("data-mcp-secret-dirty"), "true");
    assert.equal(
      await page.evaluate(() => window.__mcpReviewDirtyDescription()),
      "有尚未提交的 MCP 秘密值输入；离开会丢弃这些输入，已保存的绑定不会改变。",
    );
    assert.equal(await audience.getAttribute("data-audience-dirty"), "false");

    await role.click();
    await waitFor(
      async () => (await audience.getAttribute("data-audience-dirty")) === "true",
      "audience draft becomes dirty",
    );
    assert.equal(await role.getAttribute("aria-checked"), "true");
    assert.equal(await page.evaluate(() => window.__mcpReviewDirty()), true);
    assert.equal(await page.evaluate(() => Boolean(window.__mcpReviewDirtyDescription())), true);
    await page.evaluate(() => {
      window.__mcpReviewInput = document.querySelector('[data-mcp-secret-input="api_key"]');
    });

    await page.locator("#mcp-draft-filter-text").fill("Zebra");
    await draft.waitFor({ state: "hidden" });
    assert.equal(await otherDraft.isVisible(), true);
    assert.equal(await page.getByText("显示 1 / 共 2 个草稿").isVisible(), true);
    assert.equal(await secret.count(), 1, "filtered card must stay mounted");
    assert.equal(await secret.inputValue(), typedSecret, "staged secret survives hiding");
    assert.equal(await secretPanel.getAttribute("data-mcp-secret-dirty"), "true");
    assert.equal(
      await audience.getAttribute("data-audience-dirty"),
      "true",
      "audience draft survives hiding",
    );
    assert.equal(await role.getAttribute("aria-checked"), "true");
    assert.equal(
      await page.evaluate(
        () =>
          window.__mcpReviewInput === document.querySelector('[data-mcp-secret-input="api_key"]'),
      ),
      true,
      "filtering must not remount the input",
    );
    assert.equal(
      await page.evaluate(() => window.__mcpReviewDirty()),
      true,
      "global dirty guard remains registered while hidden",
    );

    await page.getByRole("button", { name: "清除服务筛选", exact: true }).click();
    await draft.waitFor({ state: "visible" });
    assert.equal(await secret.inputValue(), typedSecret);
    assert.equal(await secret.isDisabled(), false);
    assert.equal(await secretPanel.getAttribute("data-mcp-secret-dirty"), "true");
    assert.equal(await audience.getAttribute("data-audience-dirty"), "true");
    assert.equal(await role.getAttribute("aria-checked"), "true");
    assert.equal(
      await page.evaluate(
        () =>
          window.__mcpReviewInput === document.querySelector('[data-mcp-secret-input="api_key"]'),
      ),
      true,
    );
    assert.equal(await page.evaluate(() => window.__mcpReviewDirty()), true);
    assert.equal(
      await page.evaluate(() => window.__mcpReviewDirtyDescription()),
      "有尚未提交的 MCP 秘密值输入；离开会丢弃这些输入，已保存的绑定不会改变。",
    );
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function testFaUncertainSecretLockSurvivesFiltering(browser, base) {
  const { context, page, consoleErrors, pageErrors } = await openFixture(browser, base);
  try {
    const draft = page.locator("article", {
      has: page.locator('[data-mcp-secret-panel="mcp_install"]'),
    });
    const otherDraft = page.locator("article", {
      has: page.locator('[data-mcp-audience-panel="mcp_zebra"]'),
    });
    const secretPanel = page.locator('[data-mcp-secret-panel="mcp_install"]');
    const secret = secretPanel.locator('[data-mcp-secret-input="api_key"]');
    // CSS text locator still resolves while the card is hidden; getByRole intentionally excludes hidden trees.
    const setButton = secretPanel.locator("button").filter({ hasText: "设置绑定" });
    const alert = secretPanel.locator("[data-secret-uncertain]");
    const typedSecret = "review-timeout-secret-0123456789";
    await draft.waitFor({ state: "visible" });
    await secret.fill(typedSecret);
    await page.evaluate(() => {
      window.__mcpReviewApi.secretFailureMode = "timeout";
    });
    await setButton.click();
    await alert.waitFor({ state: "visible" });
    assert.match(await alert.innerText(), /请求超时/);
    assert.match(await alert.innerText(), /服务端可能已生效/);
    assert.equal((await counts(page)).applySecretBindings, 1);
    assert.equal(await secret.inputValue(), typedSecret);
    assert.equal(await secret.isDisabled(), true);
    assert.equal(await setButton.isDisabled(), true);
    const before = await counts(page);
    await page.evaluate(() => {
      window.__mcpReviewInput = document.querySelector('[data-mcp-secret-input="api_key"]');
    });

    const filter = page.locator("#mcp-draft-filter-text");
    await filter.fill("Zebra");
    await draft.waitFor({ state: "hidden" });
    assert.equal(await alert.count(), 1, "uncertain alert stays mounted while hidden");
    assert.equal(await alert.isVisible(), false);
    assert.equal(await secret.inputValue(), typedSecret);
    assert.equal(await secret.isDisabled(), true);
    assert.equal(await setButton.isDisabled(), true);
    assert.equal(
      await page.evaluate(
        () =>
          window.__mcpReviewInput === document.querySelector('[data-mcp-secret-input="api_key"]'),
      ),
      true,
      "uncertain panel is not remounted",
    );
    assert.deepEqual(await counts(page), before, "hiding must not issue verification GETs");

    await page.getByRole("button", { name: "清除服务筛选", exact: true }).click();
    await draft.waitFor({ state: "visible" });
    await alert.waitFor({ state: "visible" });
    assert.equal(
      await alert.count(),
      1,
      "lock and warning are still present after restoring visibility",
    );
    assert.equal(await secret.inputValue(), typedSecret);
    assert.equal(await secret.isDisabled(), true);
    assert.equal(await setButton.isDisabled(), true);
    assert.equal(
      await page.evaluate(
        () =>
          window.__mcpReviewInput === document.querySelector('[data-mcp-secret-input="api_key"]'),
      ),
      true,
    );
    assert.deepEqual(
      await counts(page),
      before,
      "visibility round-trip must not verify, unlock, or retry",
    );
    assert.equal(await otherDraft.isVisible(), true);

    await alert.getByRole("button", { name: "刷新核对", exact: true }).click();
    await alert.waitFor({ state: "hidden" });
    await waitFor(
      async () => !(await secret.isDisabled()),
      "explicit verification unlocks the staged input",
    );
    assert.equal(
      await secret.inputValue(),
      typedSecret,
      "verification does not discard the staged input",
    );
    assert.equal(await setButton.isEnabled(), true);
    const verified = await counts(page);
    assert.equal(
      verified.sourceCatalog,
      before.sourceCatalog + 1,
      "explicit reload refetches the source catalog",
    );
    assert.equal(
      verified.listDrafts,
      before.listDrafts + 1,
      "explicit reload refetches the drafts list",
    );
    assert.equal(
      verified.getDraft,
      before.getDraft,
      "secret verification uses the page list reload, not the audience getDraft path",
    );
    assert.equal(verified.applySecretBindings, 1, "no automatic retry of the uncertain write");
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function testFbRegistrationFreshEvidence(browser, base) {
  const clockStart = 1_800_000_000_000;
  const { context, page, consoleErrors, pageErrors } = await openFixture(browser, base, {
    clockTime: clockStart,
  });
  try {
    const header = page.getByRole("button", { name: "登记服务草稿", exact: true });
    const source = page.getByRole("button", { name: "用此来源登记草稿", exact: true });
    const pageReason = page.locator('[data-mcp-register-reason="page"]');
    const cardReason = page.locator('[data-mcp-register-reason="source"]');
    const draftFormSubmit = page.getByRole("button", { name: "保存草稿", exact: true });
    await source.waitFor({ state: "visible" });
    assert.equal(await header.isEnabled(), true, "fresh runtime: header registration enabled");
    assert.equal(await source.isEnabled(), true, "fresh runtime: source-card registration enabled");
    assert.equal(await draftFormSubmit.count(), 0);

    // Offline fresh report: capability remains enabled but available=false.
    await page.evaluate(() => {
      const api = window.__mcpReviewApi;
      api.runtimeAvailable = false;
      api.runtimeReason = "受控运行时暂不可用：浏览器回归注入离线";
      api.runtimeStamp = Date.now();
    });
    await page.clock.fastForward(15_000);
    await waitFor(
      async () => await header.isDisabled(),
      "header disables for offline runtime evidence",
    );
    assert.equal(
      await source.isDisabled(),
      true,
      "source-card registration must disable with the header",
    );
    await pageReason.waitFor({ state: "visible" });
    assert.match(await pageReason.innerText(), /受控运行时暂不可用/);
    assert.equal(await cardReason.isVisible(), true, "source card shows a visible blocked reason");
    assert.match(await cardReason.innerText(), /受控运行时暂不可用/);
    await source.evaluate((node) => node.click());
    assert.equal(
      await draftFormSubmit.count(),
      0,
      "disabled source entry cannot open a draft form",
    );

    // Fresh report recovers both entrances together.
    await page.evaluate(() => {
      const api = window.__mcpReviewApi;
      api.runtimeAvailable = true;
      api.runtimeReason =
        "当前使用假运行时：仅用于测试与本地模拟，不会启动本机程序或连接真实 MCP 服务。";
      api.runtimeStamp = Date.now();
    });
    await page.clock.fastForward(15_000);
    await waitFor(
      async () => (await header.isEnabled()) && (await source.isEnabled()),
      "fresh evidence re-enables both registration entrances",
    );
    assert.equal(await pageReason.count(), 0);
    assert.equal(await cardReason.count(), 0);

    // Keep the same observation and let fake timers cross its 30 second TTL.
    await page.clock.fastForward(15_001);
    await waitFor(
      async () => await header.isDisabled(),
      "header disables when observation TTL expires",
    );
    assert.equal(await source.isDisabled(), true, "source-card entry also disables at TTL expiry");
    await pageReason.waitFor({ state: "visible" });
    assert.match(await pageReason.innerText(), /运行时观察已过期/);
    assert.match(await cardReason.innerText(), /运行时观察已过期/);
    await source.evaluate((node) => node.click());
    assert.equal(
      await draftFormSubmit.count(),
      0,
      "expired cached source cannot open a draft form",
    );

    // A new fresh observation restores both entries consistently.
    await page.evaluate(() => {
      window.__mcpReviewApi.runtimeStamp = Date.now();
    });
    await page.clock.fastForward(15_000);
    await waitFor(
      async () => (await header.isEnabled()) && (await source.isEnabled()),
      "fresh evidence after TTL re-enables both entrances",
    );
    assert.equal(await pageReason.count(), 0);
    assert.equal(await cardReason.count(), 0);
    assert.equal(await draftFormSubmit.count(), 0);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function testFbPendingCreateRejectsExpiredConfirmation(browser, base) {
  const clockStart = 1_800_000_000_000;
  const { context, page, consoleErrors, pageErrors } = await openFixture(browser, base, {
    clockTime: clockStart,
  });
  try {
    const target = page.locator("article", {
      has: page.locator('[data-mcp-secret-panel="mcp_install"]'),
    });
    const nameInput = page.locator("#mcp-service-name");
    const dirtyName = "Review Unsubmitted Draft Name";
    const dirtyDescription = "有尚未保存的 MCP 服务草稿修改；离开会丢失这些修改。";
    const submit = page.locator('form button[type="submit"]').filter({ hasText: "保存草稿" });
    await target.getByRole("button", { name: "编辑草稿", exact: true }).click();
    await nameInput.waitFor({ state: "visible" });
    assert.equal(await nameInput.inputValue(), "Install Helper");
    await nameInput.fill(dirtyName);
    await waitFor(
      () => page.evaluate(() => window.__mcpReviewDirty()),
      "edited draft registers dirty",
    );
    assert.equal(await page.evaluate(() => window.__mcpReviewDirtyDescription()), dirtyDescription);
    await page.evaluate(() => {
      window.__mcpReviewPendingName = document.querySelector("#mcp-service-name");
      window.__mcpReviewPendingSubmit = document.querySelector('form button[type="submit"]');
    });

    const header = page.getByRole("button", { name: "登记服务草稿", exact: true });
    assert.equal(await header.isEnabled(), true, "fresh runtime allows starting a create request");
    await header.click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ state: "visible" });
    assert.equal(
      await dialog
        .getByRole("heading", { name: "切换上方草稿编辑对象？", exact: true })
        .isVisible(),
      true,
    );
    const confirm = dialog.getByRole("button", { name: "切换编辑对象", exact: true });
    assert.equal(await confirm.isEnabled(), true);

    // The pending request was legitimate when queued. Keep the dialog open while
    // the same observation crosses its 30 second TTL and the background disables.
    await page.clock.fastForward(30_001);
    await waitFor(
      () =>
        page.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll("button")).filter(
            (button) => button.textContent?.trim() === "登记服务草稿",
          );
          return (
            buttons.length === 2 &&
            buttons.every((button) => button.disabled && button.title.includes("运行时观察已过期"))
          );
        }),
      "background registration disables while confirmation remains pending",
    );
    const pageReason = page.locator('[data-mcp-register-reason="page"]');
    await pageReason.waitFor({ state: "visible" });
    assert.match(await pageReason.innerText(), /运行时观察已过期/);
    assert.equal(await dialog.isVisible(), true, "confirmation stays open until the user decides");
    assert.equal(await confirm.isEnabled(), true);

    await confirm.click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(
      await nameInput.inputValue(),
      dirtyName,
      "expired pending create must leave the dirty edit values untouched",
    );
    assert.equal(await nameInput.isEnabled(), true);
    assert.equal(
      await page.evaluate(
        () =>
          window.__mcpReviewPendingName === document.querySelector("#mcp-service-name") &&
          window.__mcpReviewPendingSubmit === document.querySelector('form button[type="submit"]'),
      ),
      true,
      "expired confirmation must not replace the edit form or its save action",
    );
    assert.equal(
      await page.getByRole("heading", { name: "编辑服务草稿", exact: true }).isVisible(),
      true,
    );
    assert.equal(
      await page.getByRole("heading", { name: "登记服务草稿", exact: true }).count(),
      0,
      "no new registration form opens after expiry",
    );
    assert.equal(await submit.count(), 1, "no second form or save action appears");
    assert.equal(await page.evaluate(() => window.__mcpReviewDirty()), true);
    assert.equal(await page.evaluate(() => window.__mcpReviewDirtyDescription()), dirtyDescription);
    assert.equal(await pageReason.isVisible(), true, "the expired reason remains visible");
    assert.match(await pageReason.innerText(), /运行时观察已过期/);

    // No stale pending action may fire on its own while the observation stays expired.
    await page.clock.fastForward(1_000);
    assert.equal(await dialog.count(), 0, "pending confirmation was cleared");
    assert.equal(await nameInput.inputValue(), dirtyName);
    assert.equal(await page.getByRole("heading", { name: "登记服务草稿", exact: true }).count(), 0);

    // Fresh evidence restores only the entrances. The retained dirty edit still
    // requires a fresh explicit confirmation, which then opens registration normally.
    await page.evaluate(() => {
      window.__mcpReviewApi.runtimeStamp = Date.now();
    });
    await page.clock.fastForward(15_000);
    await waitFor(
      async () => (await header.isEnabled()) && (await pageReason.count()) === 0,
      "fresh evidence after expiry restores header registration",
    );
    assert.equal(
      await dialog.count(),
      0,
      "recovery alone must not activate the stale create request",
    );
    assert.equal(await nameInput.inputValue(), dirtyName);
    assert.equal(
      await page.evaluate(
        () => window.__mcpReviewPendingName === document.querySelector("#mcp-service-name"),
      ),
      true,
      "old dirty edit stays mounted through recovery",
    );
    await header.click();
    await dialog.waitFor({ state: "visible" });
    assert.equal(
      await nameInput.inputValue(),
      dirtyName,
      "fresh confirmation still protects dirty input",
    );
    await confirm.click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(
      await page.getByRole("heading", { name: "登记服务草稿", exact: true }).isVisible(),
      true,
      "fresh explicit confirmation opens the new registration form",
    );
    assert.equal(await page.getByRole("heading", { name: "编辑服务草稿", exact: true }).count(), 0);
    assert.equal(await nameInput.inputValue(), "", "new draft form starts blank");
    assert.equal(await submit.count(), 1);
    assert.equal(
      await page.evaluate(
        () => window.__mcpReviewPendingName !== document.querySelector("#mcp-service-name"),
      ),
      true,
      "only a fresh confirmation replaces the old editor with a new instance",
    );
    await waitFor(
      async () => !(await page.evaluate(() => window.__mcpReviewDirty())),
      "the fresh blank create form has no inherited dirty draft",
    );
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}
async function testFcLiteralTextFilters(browser, base) {
  const { context, page, consoleErrors, pageErrors } = await openFixture(browser, base);
  try {
    const draftFilter = page.locator("#mcp-draft-filter-text");
    const install = page.locator("article", {
      has: page.locator('[data-mcp-secret-panel="mcp_install"]'),
    });
    const zebra = page.locator("article", {
      has: page.locator('[data-mcp-audience-panel="mcp_zebra"]'),
    });
    const clear = page.getByRole("button", { name: "清除服务筛选", exact: true });
    await install.waitFor({ state: "visible" });

    await draftFilter.fill("all");
    await waitFor(
      async () => (await install.isVisible()) && !(await zebra.isVisible()),
      "literal all matches only Install Helper",
    );
    assert.equal(
      new URL(page.url()).searchParams.get("draft_q"),
      "all",
      "literal all stays in URL",
    );
    assert.equal(await draftFilter.inputValue(), "all");
    assert.equal(await page.getByText("显示 1 / 共 2 个草稿").isVisible(), true);
    assert.equal(await zebra.count(), 1, "non-matching card remains mounted");
    assert.equal(await clear.isVisible(), true);

    await draftFilter.fill("   ");
    await page.locator('[data-mcp-empty="drafts-no-match"]').waitFor({ state: "visible" });
    assert.equal(
      new URL(page.url()).searchParams.get("draft_q"),
      "   ",
      "whitespace-only query is literal, not trimmed to all",
    );
    assert.equal(await install.isVisible(), false);
    assert.equal(await zebra.isVisible(), false);
    assert.equal(await install.count(), 1);
    assert.equal(await page.getByText("显示 0 / 共 2 个草稿").isVisible(), true);

    await draftFilter.fill("");
    await waitFor(
      async () => (await install.isVisible()) && (await zebra.isVisible()),
      "explicit empty literal matches all non-empty haystacks",
    );
    assert.equal(
      new URL(page.url()).searchParams.has("draft_q"),
      true,
      "explicit empty text stays present in URL",
    );
    assert.equal(new URL(page.url()).searchParams.get("draft_q"), "");
    assert.equal(await page.getByText("显示 2 / 共 2 个草稿").isVisible(), true);
    assert.equal(
      await clear.isVisible(),
      true,
      "present empty text is still an active filter with a clear action",
    );

    await clear.click();
    await waitFor(
      async () => !new URL(page.url()).searchParams.has("draft_q"),
      "clear removes the text parameter",
    );
    await waitFor(
      async () => (await clear.count()) === 0,
      "clear action disappears after state settles",
    );
    assert.equal(await page.getByText("2 个", { exact: true }).first().isVisible(), true);

    const sourceFilter = page.locator("#mcp-source-filter-text");
    const sourceButton = page.getByRole("button", { name: "用此来源登记草稿", exact: true });
    await sourceFilter.fill("all");
    await page.locator('[data-mcp-empty="sources-no-match"]').waitFor({ state: "visible" });
    assert.equal(new URL(page.url()).searchParams.get("source_q"), "all");
    assert.equal(
      await sourceButton.count(),
      0,
      "source all is literal and this fixture has no source containing it",
    );
    await page.getByRole("button", { name: "清除来源筛选", exact: true }).first().click();
    await sourceButton.waitFor({ state: "visible" });
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function main() {
  const port = await reservePort();
  const cacheDir = path.join(WEB_ROOT, "node_modules", ".vite-mcp-review");
  const server = await createServer({
    configFile: false,
    root: WEB_ROOT,
    cacheDir,
    logLevel: "error",
    plugins: [react(), tailwindcss()],
    optimizeDeps: { entries: ["tests/harness/mcp-services-review.html"] },
    resolve: {
      alias: [
        {
          find: /^@\/lib\/control-plane$/,
          replacement: path.join(WEB_ROOT, "tests", "harness", "control-plane-bridge.ts"),
        },
        {
          find: /^@\/lib\/permissions$/,
          replacement: path.join(WEB_ROOT, "tests", "harness", "permissions-bridge.ts"),
        },
        { find: "@", replacement: path.join(WEB_ROOT, "src") },
      ],
    },
    server: { host: "127.0.0.1", port, strictPort: true, hmr: false },
  });
  let browser = null;
  let failed = 0;
  try {
    await server.listen();
    const base = "http://127.0.0.1:" + port;
    const playwright = await loadPlaywright();
    assert.ok(playwright, "playwright-core must be installed under web");
    ({ browser } = await launchBrowser(playwright, {
      channel: process.env.MCP_REVIEW_BROWSER_CHANNEL || "msedge",
    }));
    const tests = [
      [
        "F-A(a)",
        "staged secret + audience edits survive filter hide/restore with dirty guards",
        testFaDirtyInputsSurviveFiltering,
      ],
      [
        "F-A(b)",
        "uncertain secret lock survives filter hide/restore; only explicit verification GETs unlock",
        testFaUncertainSecretLockSurvivesFiltering,
      ],
      [
        "F-B",
        "header and per-source registration share fresh runtime evidence incl. TTL, offline and recovery",
        testFbRegistrationFreshEvidence,
      ],
      [
        "F-B(confirm)",
        "pending create confirmation revalidates TTL at execution, preserves dirty editor and recovers",
        testFbPendingCreateRejectsExpiredConfirmation,
      ],
      [
        "F-C",
        "text filters treat all, whitespace and explicit empty literally; clear restores default",
        testFcLiteralTextFilters,
      ],
    ];
    const only = (process.env.MCP_REVIEW_ONLY || "").split(",").filter(Boolean);
    for (const [id, title, run] of tests) {
      if (only.length > 0 && !only.includes(id)) continue;
      try {
        await run(browser, base);
        console.log("PASS " + id + " " + title);
      } catch (error) {
        failed += 1;
        console.log(
          "FAIL " +
            id +
            " " +
            title +
            " :: " +
            String(error.stack || error)
              .split("\n")
              .slice(0, 14)
              .join(" | "),
        );
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    await server.close().catch(() => {});
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
  if (failed > 0) {
    console.log("RESULT: " + failed + " failed");
    process.exitCode = 1;
  } else {
    console.log("RESULT: all real-browser component regressions passed");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
