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

async function openFixture(
  browser,
  base,
  {
    clockTime = null,
    scenario = "",
    search = "",
    viewport = { width: 1440, height: 900 },
    hasTouch = false,
  } = {},
) {
  const context = await browser.newContext({
    viewport,
    hasTouch,
    ...(hasTouch ? { isMobile: true } : {}),
  });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(String(error.message || error)));
  if (clockTime !== null) await page.clock.install({ time: clockTime });
  const query = search || (scenario ? "scenario=" + encodeURIComponent(scenario) : "");
  await page.goto(base + HARNESS_PATH + (query ? "?" + query : ""), {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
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

async function writeRequests(page, method) {
  return await page.evaluate(
    (wanted) => window.__mcpReviewApi.requests.filter((entry) => entry.method === wanted),
    method,
  );
}

async function fireTwice(target) {
  await target.evaluate((element) => {
    const activate = () =>
      element.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, view: window }),
      );
    activate();
    activate();
  });
}

async function submitTwice(form) {
  await form.evaluate((element) => {
    const submit = () =>
      element.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    submit();
    submit();
  });
}

async function advancePoll(page, previousListCount) {
  await page.clock.fastForward(15_000);
  await waitFor(
    async () => (await counts(page)).listDrafts > previousListCount,
    "15s polling refreshes the served draft list",
  );
}

async function testF01AudienceFreezesEditBaseline(browser, base) {
  const { context, page, pageErrors, consoleErrors } = await openFixture(browser, base, {
    clockTime: 1_800_000_000_000,
    scenario: "audience-reseller",
  });
  try {
    const panel = page.locator('[data-mcp-audience-panel="mcp_install"]');
    await panel.locator('[data-audience-role="reseller"]').waitFor({ state: "visible" });
    assert.equal(
      await panel.locator('[data-audience-role="reseller"]').getAttribute("aria-checked"),
      "true",
    );
    await panel.locator('[data-audience-role="customer"]').click();
    assert.equal(await panel.getAttribute("data-audience-dirty"), "true");
    const editedReseller = await panel
      .locator('[data-audience-role="reseller"]')
      .getAttribute("aria-checked");
    const editedCustomer = await panel
      .locator('[data-audience-role="customer"]')
      .getAttribute("aria-checked");
    assert.equal(editedReseller, "true");
    assert.equal(editedCustomer, "true");

    const beforePoll = (await counts(page)).listDrafts;
    await page.evaluate(() => {
      const api = window.__mcpReviewApi;
      const draft = api.drafts.find((item) => item.id === "mcp_install");
      draft.version = 2;
      draft.audience_mode = "restricted";
      draft.audience_roles = ["customer"];
      draft.audience_users = [];
      draft.updated_at_ms = Date.now();
    });
    await advancePoll(page, beforePoll);
    await panel
      .locator("[data-audience-actual]")
      .getByText("服务版本 v2", { exact: true })
      .waitFor({ state: "visible" });
    assert.equal(
      await panel.locator('[data-audience-role="reseller"]').getAttribute("aria-checked"),
      editedReseller,
      "poll must not rewrite dirty local role selection",
    );
    assert.equal(
      await panel.locator('[data-audience-role="customer"]').getAttribute("aria-checked"),
      editedCustomer,
    );
    assert.equal(await panel.getAttribute("data-audience-dirty"), "true");

    await panel.locator('[data-audience-save=""]').click();
    await waitFor(
      async () => (await writeRequests(page, "updateAudience")).length === 1,
      "one audience save request",
    );
    const first = (await writeRequests(page, "updateAudience"))[0];
    assert.equal(first.args[0], "mcp_install");
    assert.equal(
      first.args[1].version,
      1,
      "audience save uses the version frozen when local editing began",
    );
    assert.equal(first.args[1].mode, "restricted");
    assert.deepEqual([...first.args[1].role_keys].sort(), ["customer", "reseller"]);
    await panel.locator("[data-audience-error]").waitFor({ state: "visible" });
    assert.match(
      await panel.locator("[data-audience-error]").innerText(),
      /受众已被别人修改|服务已被更新到 v2/,
    );
    assert.equal(
      await panel.locator('[data-audience-role="reseller"]').getAttribute("aria-checked"),
      "true",
      "409 preserves the dirty draft",
    );
    assert.equal(
      await panel.locator('[data-audience-role="customer"]').getAttribute("aria-checked"),
      "true",
    );
    assert.deepEqual(
      await counts(page).then((value) => value.updateAudience),
      1,
      "no automatic retry",
    );

    const beforeReload = (await counts(page)).getDraft;
    await panel.locator('[data-audience-reload=""]').click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ state: "visible" });
    await dialog.getByRole("button", { name: "放弃修改并加载最新", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await waitFor(
      async () => (await counts(page)).getDraft > beforeReload,
      "explicit audience load fetches latest draft",
    );
    await waitFor(
      async () => (await panel.getAttribute("data-audience-dirty")) === "false",
      "explicit reload replaces the local draft with latest",
    );
    assert.equal(
      await panel.locator('[data-audience-role="customer"]').getAttribute("aria-checked"),
      "true",
    );
    assert.equal(
      await panel.locator('[data-audience-role="reseller"]').getAttribute("aria-checked"),
      "false",
    );
    assert.equal(await panel.locator("[data-audience-error]").count(), 0);

    await panel.locator('[data-audience-role="reseller"]').click();
    assert.equal(await panel.getAttribute("data-audience-dirty"), "true");
    await panel.locator('[data-audience-save=""]').click();
    await waitFor(
      async () => (await writeRequests(page, "updateAudience")).length === 2,
      "save after explicit reload",
    );
    const second = (await writeRequests(page, "updateAudience"))[1];
    assert.equal(second.args[1].version, 2, "verified baseline becomes the new expected version");
    await waitFor(
      async () => (await page.evaluate(() => window.__mcpReviewApi.drafts[0].version)) === 3,
      "save advances verified baseline",
    );
    await panel
      .locator("[data-audience-actual]")
      .getByText("服务版本 v3", { exact: true })
      .waitFor({ state: "visible" });
    await waitFor(
      async () => (await panel.getAttribute("data-audience-dirty")) === "false",
      "successful save converges draft to saved state",
    );
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function testF01SecretFreezesStagedAndConfirmationBaselines(browser, base) {
  const newValue = "fresh-review-secret-0123456789abcdef";
  {
    const { context, page } = await openFixture(browser, base, { clockTime: 1_800_000_000_000 });
    try {
      const panel = page.locator('[data-mcp-secret-panel="mcp_install"]');
      const input = panel.locator('[data-mcp-secret-input="api_key"]');
      await input.fill(newValue);
      const beforePoll = (await counts(page)).listDrafts;
      await page.evaluate(() => {
        const draft = window.__mcpReviewApi.drafts.find((item) => item.id === "mcp_install");
        draft.version = 2;
        draft.name = "Renamed by another admin";
      });
      await advancePoll(page, beforePoll);
      await page
        .locator('[data-mcp-draft-card="mcp_install"]')
        .getByText("mcp_install · 版本 v2", { exact: true })
        .waitFor({ state: "visible" });
      assert.equal(await input.inputValue(), newValue, "poll keeps staged secret input");
      await panel.getByRole("button", { name: "设置绑定", exact: true }).click();
      await waitFor(
        async () => (await writeRequests(page, "applySecretBindings")).length === 1,
        "one set request",
      );
      const request = (await writeRequests(page, "applySecretBindings"))[0];
      assert.equal(
        request.args[1].version,
        1,
        "staged secret uses the draft version frozen at edit start",
      );
      assert.equal(request.args[1].changes[0].action, "set");
      await waitFor(
        async () => /这次没有生效/.test(await panel.innerText()),
        "409 conflict is shown",
      );
      assert.equal(
        await input.inputValue(),
        newValue,
        "conflict preserves the only copy of the staged secret",
      );
      assert.equal((await counts(page)).applySecretBindings, 1, "no automatic retry");
      await panel.getByRole("button", { name: "重新加载最新内容", exact: true }).click();
      await waitFor(
        async () =>
          (await counts(page)).listDrafts > beforePoll + 0 &&
          !/这次没有生效/.test(await panel.innerText()),
        "explicit verified reload clears conflict with latest state",
      );
      await waitFor(
        async () =>
          !(await panel.getByRole("button", { name: "设置绑定", exact: true }).isDisabled()),
        "verified reload unlocks retry",
      );
      assert.equal(await input.inputValue(), newValue, "verified reload preserves staged secret");
      await panel.getByRole("button", { name: "设置绑定", exact: true }).click();
      await waitFor(
        async () => (await writeRequests(page, "applySecretBindings")).length === 2,
        "set retry after verified reload",
      );
      assert.equal(
        (await writeRequests(page, "applySecretBindings"))[1].args[1].version,
        2,
        "verified reload advances staged draft baseline",
      );
      await waitFor(
        async () => (await input.inputValue()) === "",
        "successful set clears staged value",
      );
    } finally {
      await context.close();
    }
  }
  {
    const { context, page } = await openFixture(browser, base, {
      clockTime: 1_800_000_000_000,
      scenario: "secret-bound",
    });
    try {
      const panel = page.locator('[data-mcp-secret-panel="mcp_install"]');
      const input = panel.locator('[data-mcp-secret-input="api_key"]');
      await input.fill(newValue);
      await panel.getByRole("button", { name: "替换绑定", exact: true }).click();
      const dialog = page.getByRole("alertdialog");
      await dialog.waitFor({ state: "visible" });
      const beforePoll = (await counts(page)).listDrafts;
      await page.evaluate(() => {
        const draft = window.__mcpReviewApi.drafts.find((item) => item.id === "mcp_install");
        draft.version = 2;
        draft.secret_bindings[0].binding_version = 2;
        draft.secret_bindings[0].version_id = "v2_" + "cd".repeat(32);
        draft.secret_bindings[0].updated_at_ms = Date.now();
      });
      await advancePoll(page, beforePoll);
      await panel.getByText("绑定版本 v2", { exact: false }).waitFor({ state: "visible" });
      assert.equal(
        await dialog.isVisible(),
        true,
        "poll keeps the pending replace confirmation open",
      );
      await dialog.getByRole("button", { name: "替换绑定", exact: true }).click();
      await waitFor(
        async () => (await writeRequests(page, "applySecretBindings")).length === 1,
        "one replace request",
      );
      const request = (await writeRequests(page, "applySecretBindings"))[0];
      assert.equal(
        request.args[1].version,
        1,
        "replace confirm keeps draft version from confirmation open",
      );
      assert.equal(
        request.args[1].changes[0].expected_binding_version,
        1,
        "replace confirm keeps binding version from confirmation open",
      );
      assert.equal(request.args[1].changes[0].value, newValue);
      await waitFor(
        async () => /这次没有生效/.test(await panel.innerText()),
        "replace CAS conflict is shown",
      );
      assert.equal(
        await input.inputValue(),
        newValue,
        "conflicting replace preserves staged secret",
      );
      await panel.getByRole("button", { name: "重新加载最新内容", exact: true }).click();
      await waitFor(
        async () => !/这次没有生效/.test(await panel.innerText()),
        "verified reload clears replace conflict",
      );
      await waitFor(
        async () =>
          !(await panel.getByRole("button", { name: "替换绑定", exact: true }).isDisabled()),
        "replace can be retried after verification",
      );
      await panel.getByRole("button", { name: "替换绑定", exact: true }).click();
      await dialog.waitFor({ state: "visible" });
      await dialog.getByRole("button", { name: "替换绑定", exact: true }).click();
      await waitFor(
        async () => (await writeRequests(page, "applySecretBindings")).length === 2,
        "replace retry after verified reload",
      );
      const retry = (await writeRequests(page, "applySecretBindings"))[1];
      assert.equal(retry.args[1].version, 2);
      assert.equal(
        retry.args[1].changes[0].expected_binding_version,
        2,
        "verified reload updates binding baseline",
      );
      await waitFor(
        async () => (await input.inputValue()) === "",
        "successful replace clears staged input",
      );
    } finally {
      await context.close();
    }
  }
  {
    const { context, page } = await openFixture(browser, base, {
      clockTime: 1_800_000_000_000,
      scenario: "secret-bound",
    });
    try {
      const panel = page.locator('[data-mcp-secret-panel="mcp_install"]');
      await panel.getByRole("button", { name: "撤销绑定", exact: true }).click();
      const dialog = page.getByRole("alertdialog");
      await dialog.waitFor({ state: "visible" });
      const beforePoll = (await counts(page)).listDrafts;
      await page.evaluate(() => {
        const draft = window.__mcpReviewApi.drafts.find((item) => item.id === "mcp_install");
        draft.version = 2;
        draft.secret_bindings[0].binding_version = 3;
        draft.secret_bindings[0].version_id = "v3_" + "ef".repeat(32);
        draft.secret_bindings[0].updated_at_ms = Date.now();
      });
      await advancePoll(page, beforePoll);
      await panel.getByText("绑定版本 v3", { exact: false }).waitFor({ state: "visible" });
      await dialog.getByRole("button", { name: "撤销绑定", exact: true }).click();
      await waitFor(
        async () => (await writeRequests(page, "applySecretBindings")).length === 1,
        "one revoke request",
      );
      const request = (await writeRequests(page, "applySecretBindings"))[0];
      assert.equal(
        request.args[1].version,
        1,
        "revoke confirm keeps draft version from confirmation open",
      );
      assert.equal(request.args[1].changes[0].action, "revoke");
      assert.equal(
        request.args[1].changes[0].expected_binding_version,
        1,
        "revoke confirm keeps binding version from confirmation open",
      );
      await waitFor(
        async () => /这次没有生效/.test(await panel.innerText()),
        "revoke CAS conflict is shown",
      );
    } finally {
      await context.close();
    }
  }
}

async function testF01LifecycleFreezesPendingConfirmation(browser, base) {
  const { context, page, pageErrors, consoleErrors } = await openFixture(browser, base, {
    clockTime: 1_800_000_000_000,
    scenario: "secret-bound",
  });
  try {
    const panel = page.locator('[data-mcp-lifecycle-panel="mcp_install"]');
    const enable = panel.getByRole("button", { name: "启用服务", exact: true });
    await enable.waitFor({ state: "visible" });
    assert.equal(
      await enable.isEnabled(),
      true,
      "fixture is enable-eligible with a declared binding",
    );
    await enable.click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ state: "visible" });
    assert.match(await dialog.innerText(), /当前草稿版本 v1/);
    const beforePoll = (await counts(page)).listDrafts;
    await page.evaluate(() => {
      const draft = window.__mcpReviewApi.drafts.find((item) => item.id === "mcp_install");
      draft.version = 2;
      draft.name = "Changed while confirm was open";
      draft.updated_at_ms = Date.now();
    });
    await advancePoll(page, beforePoll);
    await page
      .getByText(/版本 v2/)
      .first()
      .waitFor({ state: "visible" });
    assert.equal(
      await dialog.isVisible(),
      true,
      "poll keeps pending lifecycle confirmation open with frozen copy",
    );
    assert.match(await dialog.innerText(), /当前草稿版本 v1/);
    await dialog.getByRole("button", { name: "启用", exact: true }).click();
    await waitFor(
      async () => (await writeRequests(page, "enableService")).length === 1,
      "one enable request",
    );
    const request = (await writeRequests(page, "enableService"))[0];
    assert.equal(request.args[0], "mcp_install");
    assert.equal(
      request.args[1].version,
      1,
      "enable confirmation sends the version frozen when opened",
    );
    await waitFor(
      async () => /最新服务版本 v2/.test(await panel.innerText()),
      "lifecycle 409 shows latest version",
    );
    assert.equal((await counts(page)).enableService, 1, "no automatic retry");
    await panel.getByRole("button", { name: "重新加载", exact: true }).click();
    await waitFor(
      async () => !/最新服务版本 v2/.test(await panel.innerText()),
      "explicit lifecycle reload clears conflict",
    );
    await waitFor(
      async () => await enable.isEnabled(),
      "enable remains retryable after verified reload",
    );
    await enable.click();
    await dialog.waitFor({ state: "visible" });
    assert.match(
      await dialog.innerText(),
      /当前草稿版本 v2/,
      "new confirmation after verification uses verified baseline",
    );
    await dialog.getByRole("button", { name: "启用", exact: true }).click();
    await waitFor(
      async () => (await writeRequests(page, "enableService")).length === 2,
      "retry enable after verified reload",
    );
    assert.equal((await writeRequests(page, "enableService"))[1].args[1].version, 2);
    await panel
      .getByRole("button", { name: "停用服务", exact: true })
      .waitFor({ state: "visible" });
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function submitTwiceFrom(button) {
  await button.evaluate((element) => {
    const form = element.form;
    if (!form) throw new Error("submit button has no form");
    const submit = () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    submit();
    submit();
  });
}

async function confirmTwice(page, label) {
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor({ state: "visible" });
  const button = dialog.getByRole("button", { name: label, exact: true });
  await fireTwice(button);
}

async function testF02DraftSynchronousGuards(browser, base) {
  const { context, page, pageErrors, consoleErrors } = await openFixture(browser, base);
  try {
    const draftForm = page
      .locator("form")
      .filter({ has: page.locator('button[type="submit"]', { hasText: "保存草稿" }) });
    const saveDraft = draftForm.locator('button[type="submit"]');
    await page.evaluate(() => {
      window.__mcpReviewApi.writeDelayMs = 120;
    });

    // Create: two submit events in one tick produce exactly one request.
    await page.getByRole("button", { name: "登记服务草稿", exact: true }).click();
    await page.locator("#mcp-service-name").waitFor({ state: "visible" });
    await page.locator("#mcp-service-name").fill("Review Double Submit Create");
    await page.locator("#mcp-param-collection").fill("handbook");
    await submitTwiceFrom(saveDraft);
    await page.waitForTimeout(20);
    assert.equal(
      (await writeRequests(page, "createDraft")).length,
      1,
      "one create request for two same-tick submits",
    );
    await waitFor(
      async () =>
        (await writeRequests(page, "createDraft")).length === 1 &&
        (await page.locator("#mcp-service-name").count()) === 0,
      "create settles successfully",
    );
    assert.equal((await counts(page)).createDraft, 1);
    assert.equal(
      await page.getByText("Review Double Submit Create", { exact: true }).first().isVisible(),
      true,
    );

    // Create definite error: latch releases on settle and retry succeeds exactly once.
    await page.evaluate(() => {
      window.__mcpReviewApi.failWrites.createDraft = 1;
    });
    await page.getByRole("button", { name: "登记服务草稿", exact: true }).click();
    await page.locator("#mcp-service-name").waitFor({ state: "visible" });
    await page.locator("#mcp-service-name").fill("Review Retry Create");
    await page.locator("#mcp-param-collection").fill("handbook");
    await submitTwiceFrom(saveDraft);
    await waitFor(
      async () => /模拟暂时失败/.test(await draftForm.innerText()),
      "create definite failure is shown",
    );
    assert.equal(
      (await writeRequests(page, "createDraft")).length,
      2,
      "first create retry attempt emits one request",
    );
    assert.equal(
      await page.locator("#mcp-service-name").inputValue(),
      "Review Retry Create",
      "failed create keeps the draft",
    );
    await submitTwiceFrom(saveDraft);
    await waitFor(
      async () => (await page.locator("#mcp-service-name").count()) === 0,
      "create succeeds after definite error",
    );
    assert.equal(
      (await writeRequests(page, "createDraft")).length,
      3,
      "post-error create retry is strictly one request",
    );
    assert.equal(
      await page.getByText("Review Retry Create", { exact: true }).first().isVisible(),
      true,
    );

    // Update: error then retry, each double submit produces one request only.
    const card = page.locator('[data-mcp-draft-card="mcp_install"]');
    await card.getByRole("button", { name: "编辑草稿", exact: true }).click();
    await page
      .getByRole("heading", { name: "编辑服务草稿", exact: true })
      .waitFor({ state: "visible" });
    await page.locator("#mcp-service-name").fill("Review Guarded Update");
    await page.evaluate(() => {
      window.__mcpReviewApi.failWrites.updateDraft = 1;
    });
    await submitTwiceFrom(saveDraft);
    await waitFor(
      async () => /模拟暂时失败/.test(await draftForm.innerText()),
      "update definite failure is shown",
    );
    assert.equal(
      (await writeRequests(page, "updateDraft")).length,
      1,
      "one update request for two same-tick submits",
    );
    assert.equal(
      await page.locator("#mcp-service-name").inputValue(),
      "Review Guarded Update",
      "failed update preserves input",
    );
    await submitTwiceFrom(saveDraft);
    await waitFor(
      async () =>
        (await page.getByRole("heading", { name: "编辑服务草稿", exact: true }).count()) === 0,
      "update succeeds after error",
    );
    const updates = await writeRequests(page, "updateDraft");
    assert.equal(updates.length, 2, "retry emits exactly one further update request");
    assert.equal(updates[0].args[1].version, 1);
    assert.equal(updates[1].args[1].version, 1);
    assert.equal(updates[1].args[1].name, "Review Guarded Update");
    assert.equal(
      await card.getByRole("heading", { name: "Review Guarded Update", exact: true }).isVisible(),
      true,
    );
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function testF02AudienceSynchronousGuard(browser, base) {
  const { context, page, pageErrors, consoleErrors } = await openFixture(browser, base);
  try {
    const panel = page.locator('[data-mcp-audience-panel="mcp_install"]');
    await panel.locator('[data-audience-role="reseller"]').click();
    assert.equal(await panel.getAttribute("data-audience-dirty"), "true");
    await page.evaluate(() => {
      const api = window.__mcpReviewApi;
      api.writeDelayMs = 120;
      api.failWrites.updateAudience = 1;
    });
    const save = panel.locator('[data-audience-save=""]');
    await submitTwiceFrom(save);
    await waitFor(
      async () => /模拟暂时失败/.test(await panel.innerText()),
      "audience definite failure is shown",
    );
    assert.equal(
      (await writeRequests(page, "updateAudience")).length,
      1,
      "one audience request for two same-tick submits",
    );
    assert.equal(
      await panel.getAttribute("data-audience-dirty"),
      "true",
      "failure keeps dirty local draft",
    );
    assert.equal(
      await panel.locator('[data-audience-role="reseller"]').getAttribute("aria-checked"),
      "true",
    );
    await submitTwiceFrom(save);
    await waitFor(
      async () => (await panel.getAttribute("data-audience-dirty")) === "false",
      "audience retry succeeds",
    );
    const requests = await writeRequests(page, "updateAudience");
    assert.equal(requests.length, 2, "audience error retry emits exactly one further request");
    assert.equal(requests[1].args[1].version, 1);
    assert.deepEqual([...requests[1].args[1].role_keys].sort(), ["customer", "reseller"]);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function testF02SecretSynchronousGuards(browser, base) {
  const typed = "double-submit-secret-0123456789abcdef";
  {
    const { context, page } = await openFixture(browser, base);
    try {
      const panel = page.locator('[data-mcp-secret-panel="mcp_install"]');
      const input = panel.locator('[data-mcp-secret-input="api_key"]');
      await input.fill(typed);
      await page.evaluate(() => {
        const api = window.__mcpReviewApi;
        api.writeDelayMs = 120;
        api.failWrites.applySecretBindings = 1;
      });
      const setButton = panel.getByRole("button", { name: "设置绑定", exact: true });
      await fireTwice(setButton);
      await waitFor(
        async () => /模拟暂时失败/.test(await panel.innerText()),
        "secret set definite failure is shown",
      );
      assert.equal(
        (await writeRequests(page, "applySecretBindings")).length,
        1,
        "one set request for two same-tick clicks",
      );
      assert.equal(await input.inputValue(), typed, "failed set preserves secret input");
      await fireTwice(setButton);
      await waitFor(
        async () => (await input.inputValue()) === "",
        "set succeeds after definite error",
      );
      assert.equal(
        (await writeRequests(page, "applySecretBindings")).length,
        2,
        "post-error set retry emits one request",
      );
      assert.equal((await writeRequests(page, "applySecretBindings"))[1].args[1].version, 1);
    } finally {
      await context.close();
    }
  }
  for (const [action, label, confirmLabel, seedInput] of [
    ["replace", "替换绑定", "替换绑定", true],
    ["revoke", "撤销绑定", "撤销绑定", false],
  ]) {
    const { context, page } = await openFixture(browser, base, { scenario: "secret-bound" });
    try {
      const panel = page.locator('[data-mcp-secret-panel="mcp_install"]');
      const input = panel.locator('[data-mcp-secret-input="api_key"]');
      if (seedInput) await input.fill(typed);
      await page.evaluate(() => {
        const api = window.__mcpReviewApi;
        api.writeDelayMs = 120;
        api.failWrites.applySecretBindings = 1;
      });
      await panel.getByRole("button", { name: label, exact: true }).click();
      await confirmTwice(page, confirmLabel);
      await waitFor(
        async () => /模拟暂时失败/.test(await panel.innerText()),
        action + " definite failure is shown",
      );
      assert.equal(
        (await writeRequests(page, "applySecretBindings")).length,
        1,
        "one " + action + " request for two same-tick confirmations",
      );
      if (seedInput)
        assert.equal(
          await input.inputValue(),
          typed,
          "failed " + action + " keeps only-copy input",
        );
      await page.getByRole("alertdialog").waitFor({ state: "hidden" });
      await panel.getByRole("button", { name: label, exact: true }).click();
      const dialog = page.getByRole("alertdialog");
      await dialog.waitFor({ state: "visible" });
      await dialog.getByRole("button", { name: confirmLabel, exact: true }).click();
      await waitFor(
        async () => (await counts(page)).applySecretBindings === 2,
        action + " retry settles",
      );
      if (action === "replace") {
        await panel.getByText("绑定版本 v2", { exact: false }).waitFor({ state: "visible" });
      } else {
        await waitFor(
          async () => (await panel.innerText()).includes("未设置"),
          "revoke success updates binding state",
        );
      }
      assert.equal(
        (await writeRequests(page, "applySecretBindings")).length,
        2,
        "retry after error emits one request",
      );
      if (seedInput)
        assert.equal(await input.inputValue(), "", action + " success clears staged input");
    } finally {
      await context.close();
    }
  }
}

async function testF02LifecycleSynchronousGuards(browser, base) {
  // Direct cleanup action: no confirmation dialog; the connected handler itself must reject re-entry.
  {
    const { context, page } = await openFixture(browser, base, { scenario: "lifecycle-recycle" });
    try {
      const panel = page.locator('[data-mcp-lifecycle-panel="mcp_install"]');
      const cleanup = panel.getByRole("button", { name: "重试清理", exact: true });
      await page.evaluate(() => {
        const api = window.__mcpReviewApi;
        api.writeDelayMs = 120;
        api.failWrites.cleanupService = 1;
      });
      await fireTwice(cleanup);
      await waitFor(
        async () => /模拟暂时失败/.test(await panel.innerText()),
        "cleanup definite failure is shown",
      );
      assert.equal(
        (await writeRequests(page, "cleanupService")).length,
        1,
        "one cleanup request for two same-tick clicks",
      );
      await fireTwice(cleanup);
      await waitFor(
        async () =>
          (await panel.getByRole("button", { name: "启用服务", exact: true }).count()) === 1,
        "cleanup retry removes pending recycle state",
      );
      assert.equal(
        (await writeRequests(page, "cleanupService")).length,
        2,
        "cleanup error retry emits one further request",
      );
    } finally {
      await context.close();
    }
  }
  for (const [scenario, action, openLabel, confirmLabel, failureText, successButton] of [
    ["secret-bound", "enableService", "启用服务", "启用", "启用服务", "停用服务"],
    ["lifecycle-enabled", "disableService", "停用服务", "停用", "停用服务", "重试清理"],
    ["", "deleteService", "删除服务", "删除", "删除服务", "重试删除"],
  ]) {
    const { context, page } = await openFixture(browser, base, { scenario });
    try {
      const panel = page.locator('[data-mcp-lifecycle-panel="mcp_install"]');
      await page.evaluate((method) => {
        const api = window.__mcpReviewApi;
        api.writeDelayMs = 120;
        api.failWrites[method] = 1;
      }, action);
      await panel.getByRole("button", { name: openLabel, exact: true }).click();
      await confirmTwice(page, confirmLabel);
      await waitFor(
        async () => /模拟暂时失败/.test(await panel.innerText()),
        failureText + " definite failure is shown",
      );
      assert.equal(
        (await writeRequests(page, action)).length,
        1,
        "one " + action + " request for two same-tick confirmations",
      );
      await page.getByRole("alertdialog").waitFor({ state: "hidden" });
      await panel.getByRole("button", { name: openLabel, exact: true }).click();
      const dialog = page.getByRole("alertdialog");
      await dialog.waitFor({ state: "visible" });
      await dialog.getByRole("button", { name: confirmLabel, exact: true }).click();
      await waitFor(async () => (await counts(page))[action] === 2, action + " retry settles");
      await panel
        .getByRole("button", { name: successButton, exact: true })
        .waitFor({ state: "visible" });
      assert.equal(
        (await writeRequests(page, action)).length,
        2,
        action + " error retry emits one further request",
      );
    } finally {
      await context.close();
    }
  }
}

async function openRolesFixture(browser, base, { scenario = "", openNew = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(String(error.message || error)));
  const query = new URLSearchParams({ view: "roles" });
  if (openNew) query.set("open", "new");
  if (scenario) query.set("scenario", scenario);
  await page.goto(base + HARNESS_PATH + "?" + query.toString(), {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
  try {
    await page
      .locator('tr, [role="row"]')
      .filter({ hasText: "运营自定义角色" })
      .first()
      .waitFor({ state: "attached", timeout: 20000 });
  } catch (error) {
    const rootText = await page
      .locator("#root")
      .innerText()
      .catch(() => "");
    await context.close();
    throw new Error(
      "roles harness did not mount: " +
        error.message.split("\n")[0] +
        " | console=" +
        JSON.stringify(consoleErrors.slice(0, 5)) +
        " | pageErrors=" +
        JSON.stringify(pageErrors.slice(0, 5)) +
        " | root=" +
        JSON.stringify(rootText.slice(0, 500)),
    );
  }
  return { context, page, consoleErrors, pageErrors };
}

async function roleRequests(page, method) {
  return await page.evaluate(
    (wanted) => window.__mcpReviewApi.roleRequests.filter((entry) => entry.method === wanted),
    method,
  );
}

async function testF03RoleRegistryFailureBlocksIncompleteWrites(browser, base) {
  // New role: initial registry failure must not seed an empty permission baseline or allow submit.
  {
    const { context, page, pageErrors, consoleErrors } = await openRolesFixture(browser, base, {
      scenario: "roles-permissions-fail",
      openNew: true,
    });
    try {
      const dialog = page.locator('[data-layer="modal"][role="dialog"]');
      await dialog.waitFor({ state: "visible" });
      const name = dialog.locator("#role-name");
      await name.waitFor({ state: "visible" });
      await name.fill("故障恢复新角色");
      const create = dialog.getByRole("button", { name: "创建角色", exact: true });
      const errorPanel = dialog.locator("[data-role-permissions-error]");
      await errorPanel.waitFor({ state: "visible" });
      assert.match(await errorPanel.innerText(), /权限注册表加载失败（回归注入）/);
      assert.match(await errorPanel.innerText(), /提交已禁用|不能提交|暂不能/);
      assert.equal(
        await create.isDisabled(),
        true,
        "create submit stays disabled while registry failed",
      );
      assert.match((await create.getAttribute("title")) ?? "", /权限注册表/);
      await fireTwice(create);
      assert.equal(
        (await roleRequests(page, "create")).length,
        0,
        "disabled registry-failed create sends no request",
      );
      assert.equal(
        await dialog.getByRole("checkbox").count(),
        0,
        "failed registry does not pretend there are zero permissions",
      );
      const retry = dialog.getByRole("button", { name: "重试加载权限注册表", exact: true });
      await retry.click();
      await errorPanel.waitFor({ state: "hidden" });
      const usePermission = dialog.getByRole("checkbox", { name: /mcp:use/ });
      await usePermission.waitFor({ state: "visible" });
      assert.equal(
        await usePermission.getAttribute("aria-checked"),
        "true",
        "retry success seeds default mcp:use",
      );
      assert.equal(
        await dialog.getByRole("checkbox", { name: /mcp:manage/ }).getAttribute("aria-checked"),
        "false",
      );
      assert.equal(
        await create.isEnabled(),
        true,
        "valid create becomes available after successful retry",
      );
      await fireTwice(create);
      await waitFor(
        async () => (await roleRequests(page, "create")).length === 1,
        "one create request after double activation",
      );
      const created = (await roleRequests(page, "create"))[0].args[0];
      assert.equal(created.name, "故障恢复新角色");
      assert.deepEqual(
        created.permissions,
        ["mcp:use"],
        "new role submission carries loaded default, never [] from failed registry",
      );
      await dialog.waitFor({ state: "hidden" });
      assert.equal(
        (await roleRequests(page, "create")).length,
        1,
        "double activation does not issue a second create",
      );
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);
    } finally {
      await context.close();
    }
  }
  // Existing custom role: cannot submit blind edits while registry failed; after retry, explicit clear still sends [].
  {
    const { context, page, pageErrors, consoleErrors } = await openRolesFixture(browser, base, {
      scenario: "roles-permissions-fail",
    });
    try {
      const row = page.locator("tr", { hasText: "运营自定义角色" });
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      const dialog = page.locator('[data-layer="modal"][role="dialog"]');
      await dialog.waitFor({ state: "visible" });
      const name = dialog.locator("#role-name");
      assert.equal(await name.inputValue(), "运营自定义角色");
      await name.fill("故障恢复后的运营角色");
      const save = dialog.getByRole("button", { name: "保存", exact: true });
      const errorPanel = dialog.locator("[data-role-permissions-error]");
      await errorPanel.waitFor({ state: "visible" });
      assert.match(await errorPanel.innerText(), /权限注册表加载失败（回归注入）/);
      assert.equal(await save.isDisabled(), true, "edit save stays disabled while registry failed");
      await fireTwice(save);
      assert.equal(
        (await roleRequests(page, "update")).length,
        0,
        "failed registry edit sends no request",
      );
      await dialog.getByRole("button", { name: "重试加载权限注册表", exact: true }).click();
      await errorPanel.waitFor({ state: "hidden" });
      const usePermission = dialog.getByRole("checkbox", { name: /mcp:use/ });
      await usePermission.waitFor({ state: "visible" });
      assert.equal(
        await usePermission.getAttribute("aria-checked"),
        "true",
        "existing role permissions render from loaded registry",
      );
      assert.equal(
        await save.isEnabled(),
        true,
        "valid edit becomes available after successful retry",
      );
      const mcpSection = dialog.locator("section", { hasText: "受管 MCP" });
      await mcpSection.getByRole("button", { name: "清空", exact: true }).click();
      assert.equal(
        await usePermission.getAttribute("aria-checked"),
        "false",
        "explicit clear remains possible after registry loaded",
      );
      assert.equal(await save.isEnabled(), true);
      await fireTwice(save);
      await waitFor(
        async () => (await roleRequests(page, "update")).length === 1,
        "one update request after explicit clear",
      );
      const patch = (await roleRequests(page, "update"))[0];
      assert.equal(patch.args[1].name, "故障恢复后的运营角色");
      assert.deepEqual(
        patch.args[1].permissions,
        [],
        "explicit empty selection still submits [] and is not replaced by defaults",
      );
      assert.equal(patch.args[1].version, 4);
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await roleRequests(page, "update")).length, 1);
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);
    } finally {
      await context.close();
    }
  }
}

async function radioGeometry(locator) {
  return await locator.evaluate((element) => {
    element.scrollIntoView({ block: "center", inline: "center" });
    const rect = element.getBoundingClientRect();
    const after = getComputedStyle(element, "::after");
    const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const hitAt = (dx, dy) => {
      const hit = document.elementFromPoint(center.x + dx, center.y + dy);
      return hit === element || (hit instanceof Node && element.contains(hit));
    };
    return {
      width: rect.width,
      height: rect.height,
      afterContent: after.content,
      afterWidth: after.width,
      afterHeight: after.height,
      hitsInside44: [
        hitAt(-21, 0),
        hitAt(21, 0),
        hitAt(0, -21),
        hitAt(0, 21),
        hitAt(-15, -15),
        hitAt(15, 15),
      ],
      missesOutside44: [hitAt(-23, 0), hitAt(23, 0), hitAt(0, -23), hitAt(0, 23)],
    };
  });
}

async function testF04RadioKeepsVisualGeometryAndTouchTarget(browser, base) {
  const { context, page, pageErrors, consoleErrors } = await openFixture(browser, base, {
    viewport: { width: 375, height: 812 },
    hasTouch: true,
  });
  try {
    assert.equal(
      await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches),
      true,
      "touch Chromium fixture exposes coarse pointer media query",
    );
    const panel = page.locator('[data-mcp-audience-panel="mcp_install"]');
    const restrictedSelector = '[data-audience-option="restricted"]';
    const allSelector = '[data-audience-option="all_active_users"]';
    const restricted = panel.locator(restrictedSelector);
    await restricted.waitFor({ state: "visible" });
    for (const selector of [restrictedSelector, allSelector]) {
      const metrics = await radioGeometry(panel.locator(selector));
      assert.equal(metrics.width, 16, selector + " visual width stays 16px on coarse pointer");
      assert.equal(metrics.height, 16, selector + " visual height stays 16px on coarse pointer");
      assert.notEqual(
        metrics.afterContent,
        "none",
        selector + " exposes an invisible ::after hit area",
      );
      assert.equal(metrics.afterWidth, "44px", selector + " hit pseudo width is 44px");
      assert.equal(metrics.afterHeight, "44px", selector + " hit pseudo height is 44px");
      assert.deepEqual(
        metrics.hitsInside44,
        [true, true, true, true, true, true],
        selector + " 44px hit area receives pointers in every direction",
      );
      assert.deepEqual(
        metrics.missesOutside44,
        [false, false, false, false],
        selector + " pseudo does not inflate beyond 44px",
      );
    }
    assert.equal(
      await panel.locator(restrictedSelector).getAttribute("aria-checked"),
      "true",
      "restricted remains the selected radio",
    );
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      panel: (() => {
        const rect = document
          .querySelector('[data-mcp-audience-panel="mcp_install"]')
          .getBoundingClientRect();
        return { left: rect.left, right: rect.right };
      })(),
    }));
    assert.equal(
      overflow.doc <= overflow.viewport,
      true,
      "375px layout has no horizontal document overflow: " + JSON.stringify(overflow),
    );
    assert.equal(
      overflow.panel.left >= 0 && overflow.panel.right <= overflow.viewport,
      true,
      "audience panel stays within viewport",
    );

    const all = panel.locator(allSelector);
    await all.focus();
    await page.keyboard.press("Space");
    await waitFor(
      async () => (await panel.getAttribute("data-audience-mode")) === "all_active_users",
      "Space selects focused radio",
    );
    assert.equal(await all.getAttribute("aria-checked"), "true");
    assert.equal(
      await panel.getAttribute("data-audience-dirty"),
      "true",
      "keyboard radio change edits the draft",
    );
    const restrictedAgain = panel.locator(restrictedSelector);
    await restrictedAgain.focus();
    await page.keyboard.press("Space");
    await waitFor(
      async () => (await panel.getAttribute("data-audience-mode")) === "restricted",
      "Space selects restricted again",
    );
    assert.equal(await restrictedAgain.getAttribute("aria-checked"), "true");
    assert.equal(await panel.locator("[data-audience-restricted-editor]").isVisible(), true);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function testF05UnknownAudienceOptionsDoNotClaimDeletion(browser, base) {
  const { context, page, pageErrors, consoleErrors } = await openFixture(browser, base, {
    scenario: "audience-ghost",
  });
  try {
    const panel = page.locator('[data-mcp-audience-panel="mcp_install"]');
    const errorAlert = panel.locator('[data-audience-options-error=""]');
    await errorAlert.waitFor({ state: "visible" });
    assert.match(await errorAlert.innerText(), /可选角色和用户加载失败（回归注入）/);
    const roleCheckbox = panel.locator('[data-audience-role="ghost_role"]');
    const userCheckbox = panel.locator('[data-audience-user="ghost_user"]');
    const roleLabel = roleCheckbox.locator("xpath=ancestor::label");
    const userLabel = userCheckbox.locator("xpath=ancestor::label");
    assert.equal(
      await roleCheckbox.getAttribute("aria-checked"),
      "true",
      "saved role remains selected when options cannot load",
    );
    assert.equal(
      await userCheckbox.getAttribute("aria-checked"),
      "true",
      "saved user remains selected when options cannot load",
    );
    assert.match(await roleLabel.innerText(), /暂不可核对/);
    assert.match(await userLabel.innerText(), /暂不可核对/);
    assert.doesNotMatch(await roleLabel.innerText(), /可能已删除|已删除/);
    assert.doesNotMatch(await userLabel.innerText(), /可能已删除|已删除/);
    assert.match(await panel.innerText(), /已选清单仍会保留/);
    assert.equal(
      await roleCheckbox.isEnabled(),
      true,
      "saved selections stay editable without options",
    );
    const retry = errorAlert.getByRole("button", { name: "重试加载可选角色和用户", exact: true });
    await retry.click();
    await errorAlert.waitFor({ state: "hidden" });
    await waitFor(
      async () =>
        /可能已删除/.test(await roleLabel.innerText()) &&
        /可能已删除/.test(await userLabel.innerText()),
      "successful options reload accurately marks unknown saved ids as missing",
    );
    assert.match(await roleLabel.innerText(), /未在当前可选列表中找到（可能已删除）/);
    assert.match(await userLabel.innerText(), /未在当前可选列表中找到（可能已删除）/);
    assert.equal(
      await roleCheckbox.getAttribute("aria-checked"),
      "true",
      "reload keeps saved role selected",
    );
    assert.equal(
      await userCheckbox.getAttribute("aria-checked"),
      "true",
      "reload keeps saved user selected",
    );
    assert.equal(
      (await counts(page)).audienceOptions,
      2,
      "initial failure plus explicit retry success only",
    );
    const knownRole = panel.locator('[data-audience-role="customer"]');
    await knownRole.waitFor({ state: "visible" });
    assert.equal(await knownRole.getAttribute("aria-checked"), "false");
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function testR43UncertainDraftReloadKeepsDraft(browser, base) {
  const { context, page, consoleErrors, pageErrors } = await openFixture(browser, base);
  try {
    const target = page.locator("article", {
      has: page.locator('[data-mcp-secret-panel="mcp_install"]'),
    });
    const nameInput = page.locator("#mcp-service-name");
    const submit = page.locator('form button[type="submit"]').filter({ hasText: "保存草稿" });
    await target.getByRole("button", { name: "编辑草稿", exact: true }).click();
    await nameInput.waitFor({ state: "visible" });
    const original = await page.evaluate(() => structuredClone(window.__mcpReviewApi.drafts[0]));
    const typedName = "Audit Unsaved Timeout Name";
    await nameInput.fill(typedName);
    await waitFor(() => page.evaluate(() => window.__mcpReviewDirty()), "edited draft is dirty");
    await page.evaluate(() => {
      window.__mcpReviewApi.updateDraftFailureMode = "timeout";
      window.__mcpOriginalEditInput = document.querySelector("#mcp-service-name");
    });
    await submit.click();
    const uncertain = page.locator("[data-mcp-draft-uncertain]");
    await uncertain.waitFor({ state: "visible" });
    const uncertainText = await uncertain.innerText();
    assert.match(uncertainText, /请求超时/);
    assert.match(uncertainText, /服务端可能已生效/);
    assert.equal(await nameInput.inputValue(), typedName);
    assert.equal(await nameInput.isDisabled(), true);
    assert.equal(await submit.isDisabled(), true);
    const timedOut = await counts(page);
    assert.equal(timedOut.updateDraft, 1, "one write reached the fixture and timed out");
    const serverDuringTimeout = await page.evaluate(() =>
      structuredClone(window.__mcpReviewApi.drafts[0]),
    );
    assert.equal(serverDuringTimeout.name, original.name, "fixture did not persist the write");
    assert.equal(serverDuringTimeout.version, original.version);

    await uncertain.getByRole("button", { name: "刷新核对", exact: true }).click();
    await uncertain.waitFor({ state: "hidden" });
    const notice = page.locator("[data-mcp-verify-notice]");
    await notice.waitFor({ state: "visible" });
    const noticeText = await notice.innerText();
    assert.match(noticeText, /核对完成：服务器仍是旧版本/);
    assert.match(noticeText, new RegExp("仍为版本 v" + original.version));
    assert.match(noticeText, /未写入本次保存/);
    assert.match(noticeText, /未保存草稿已保留/);
    assert.match(noticeText, /不会自动重放请求/);
    assert.doesNotMatch(noticeText, /已保存并立即生效|保存成功/);
    assert.equal(
      await nameInput.inputValue(),
      typedName,
      "server old value must not replace local input",
    );
    assert.equal(await nameInput.isEnabled(), true, "verification releases the uncertain lock");
    assert.equal(await submit.isEnabled(), true);
    assert.equal(await page.evaluate(() => window.__mcpReviewDirty()), true);
    assert.equal(
      await page.evaluate(
        () => window.__mcpOriginalEditInput === document.querySelector("#mcp-service-name"),
      ),
      true,
      "preserved form keeps the same input instance and dirty baseline",
    );
    const verified = await counts(page);
    assert.equal(verified.updateDraft, 1, "verification must not replay the timed-out write");
    assert.equal(verified.sourceCatalog, timedOut.sourceCatalog + 1);
    assert.equal(verified.listDrafts, timedOut.listDrafts + 1);
    const serverAfterVerify = await page.evaluate(() =>
      structuredClone(window.__mcpReviewApi.drafts[0]),
    );
    assert.equal(serverAfterVerify.name, original.name);
    assert.equal(serverAfterVerify.version, original.version);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal((await counts(page)).updateDraft, 1, "no delayed automatic retry after unlock");

    // Explicit abandon remains available and is still guarded by the existing confirmation.
    const footerCancel = submit
      .locator("xpath=..")
      .getByRole("button", { name: "取消", exact: true });
    assert.equal(await footerCancel.isEnabled(), true);
    await footerCancel.click();
    const discard = page.getByRole("alertdialog");
    await discard.waitFor({ state: "visible" });
    assert.match(await discard.innerText(), /放弃未保存的草稿修改/);
    await discard.getByRole("button", { name: "取消", exact: true }).click();
    await discard.waitFor({ state: "hidden" });
    assert.equal(await nameInput.inputValue(), typedName);

    // Retrying is an explicit new user action; it succeeds only after the transport recovers.
    await page.evaluate(() => {
      window.__mcpReviewApi.updateDraftFailureMode = "none";
    });
    await submit.click();
    await nameInput.waitFor({ state: "hidden" });
    await waitFor(
      () => page.evaluate(() => window.__mcpReviewDirty() === false),
      "explicit retry saved",
    );
    const serverAfterRetry = await page.evaluate(() =>
      structuredClone(window.__mcpReviewApi.drafts[0]),
    );
    assert.equal(serverAfterRetry.name, typedName);
    assert.equal(serverAfterRetry.version, original.version + 1);
    assert.equal((await counts(page)).updateDraft, 2, "only timeout plus explicit user retry");
    assert.equal(await notice.count(), 0, "notice clears when a new save starts");
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function testR43AudienceCancelReloadIsNotFailure(browser, base) {
  const { context, page, consoleErrors, pageErrors } = await openFixture(browser, base);
  try {
    const panel = page.locator('[data-mcp-audience-panel="mcp_install"]');
    await panel.waitFor({ state: "visible" });
    await panel.locator('[data-audience-option="restricted"]').click();
    const role = panel.locator('[data-audience-role="reseller"]');
    await role.waitFor({ state: "visible" });
    await role.click();
    await waitFor(
      async () => (await panel.getAttribute("data-audience-dirty")) === "true",
      "audience draft dirty",
    );
    const before = await counts(page);
    await panel.locator('[data-audience-refresh=""]').click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ state: "visible" });
    assert.match(await dialog.innerText(), /放弃.*未保存|未保存.*放弃|加载最新/);
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      await panel.locator("[data-audience-error]").count(),
      0,
      "cancel is not an error alert",
    );
    assert.equal(await panel.locator("[data-audience-reload-error]").count(), 0);
    assert.doesNotMatch(await panel.innerText(), /加载最新受众失败|已取消加载最新/);
    assert.equal(await panel.getAttribute("data-audience-dirty"), "true");
    assert.equal(await role.getAttribute("aria-checked"), "true");
    assert.equal(
      (await counts(page)).getDraft,
      before.getDraft,
      "cancel issues no latest-read request",
    );
    assert.equal((await counts(page)).updateAudience, before.updateAudience);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function testR43ConcurrentAdvanceKeepsLocalUntilExplicitChoice(browser, base) {
  const { context, page, consoleErrors, pageErrors } = await openFixture(browser, base);
  try {
    const name = page.locator("#mcp-service-name");
    const desc = page.locator("#mcp-service-description");
    const max = page.locator("#mcp-param-max_results");
    const submit = page.locator("form button[type=submit]").filter({ hasText: "保存草稿" });
    const notice = page.locator("[data-mcp-verify-notice]");
    const uncertain = page.locator("[data-mcp-draft-uncertain]");
    const snapshot = page.locator("[data-mcp-server-snapshot]");
    const writeCount = () =>
      page.evaluate(
        () => window.__mcpReviewApi.requests.filter((r) => r.method === "updateDraft").length,
      );
    await openEditFor(page);
    await name.fill("本地 A 未保存的名称");
    await desc.fill("本地 A 未保存的说明");
    await max.fill("7");
    await page.evaluate(() => {
      window.__mcpReviewApi.updateDraftFailureMode = "timeout";
      window.__r43Input = document.querySelector("#mcp-service-name");
    });
    await submit.click();
    await uncertain.waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.__mcpReviewApi.drafts[0].version), 1);
    // A times out without landing; another admin/tab saves a v2 that need not contain A payload.
    await page.evaluate(() => {
      const d = window.__mcpReviewApi.drafts[0];
      d.name = "管理员 B 已保存的名称";
      d.description = "管理员 B 已保存的说明";
      d.params.max_results = 11;
      d.version = 2;
    });
    await uncertain.getByRole("button", { name: "刷新核对", exact: true }).click();
    await uncertain.waitFor({ state: "hidden" });
    await notice.waitFor({ state: "visible" });
    const text = await notice.innerText();
    assert.match(text, /服务器已有较新版本，本地草稿仍保留/);
    assert.match(text, /v1 变为 v2/);
    assert.match(text, /不能证明本次写入已落库/);
    assert.match(text, /不代表 v2 包含你的修改/);
    assert.doesNotMatch(text, /已保存并立即生效|保存成功/);
    assert.equal(await name.inputValue(), "本地 A 未保存的名称");
    assert.equal(await desc.inputValue(), "本地 A 未保存的说明");
    assert.equal(await max.inputValue(), "7");
    assert.equal(
      await page.evaluate(() => window.__r43Input === document.querySelector("#mcp-service-name")),
      true,
    );
    assert.equal(await page.evaluate(() => window.__mcpReviewDirty()), true);
    assert.equal(await name.isEnabled(), true);
    assert.equal(await submit.isEnabled(), true);
    assert.equal(await snapshot.getAttribute("data-mcp-server-version"), "v2");
    const snap = await snapshot.innerText();
    assert.match(snap, /管理员 B 已保存的名称/);
    assert.match(snap, /管理员 B 已保存的说明/);
    assert.match(snap, /11/);
    assert.match(
      await snapshot.locator("[data-mcp-server-diff]").innerText(),
      /服务名称、说明、已声明参数存在差异/,
    );
    assert.equal(await writeCount(), 1, "verification must not replay timed-out write");
    // Only this explicit destructive choice may replace local values and advance the baseline.
    await page.locator("[data-mcp-adopt-latest]").click();
    await waitFor(
      async () => (await name.inputValue()) === "管理员 B 已保存的名称",
      "adopt latest",
    );
    assert.equal(await desc.inputValue(), "管理员 B 已保存的说明");
    assert.equal(await max.inputValue(), "11");
    assert.equal(await page.evaluate(() => window.__mcpReviewDirty()), false);
    assert.equal(await notice.count(), 0);
    assert.equal(await page.evaluate(() => window.__mcpReviewApi.drafts[0].version), 2);
    // Second concurrent round: keeping local preserves same form and v2 baseline; save must conflict.
    await name.fill("第二轮本地 A 名称");
    await desc.fill("第二轮本地 A 说明");
    await max.fill("9");
    await page.evaluate(() => {
      window.__r43Input2 = document.querySelector("#mcp-service-name");
    });
    await submit.click();
    await uncertain.waitFor({ state: "visible" });
    await page.evaluate(() => {
      const d = window.__mcpReviewApi.drafts[0];
      d.name = "管理员 B 第三次保存";
      d.description = "第三版服务器内容";
      d.params.max_results = 13;
      d.version = 3;
    });
    await uncertain.getByRole("button", { name: "刷新核对", exact: true }).click();
    await uncertain.waitFor({ state: "hidden" });
    await notice.waitFor({ state: "visible" });
    const text2 = await notice.innerText();
    assert.match(text2, /v2 变为 v3/);
    assert.match(text2, /本地草稿仍保留/);
    assert.equal(await name.inputValue(), "第二轮本地 A 名称");
    assert.equal(await desc.inputValue(), "第二轮本地 A 说明");
    assert.equal(await max.inputValue(), "9");
    assert.equal(
      await page.evaluate(() => window.__r43Input2 === document.querySelector("#mcp-service-name")),
      true,
    );
    assert.equal(await page.evaluate(() => window.__mcpReviewDirty()), true);
    assert.match(
      await snapshot.locator("[data-mcp-server-name]").innerText(),
      /管理员 B 第三次保存/,
    );
    assert.match(await snapshot.locator('[data-mcp-server-param="max_results"]').innerText(), /13/);
    await page.locator("[data-mcp-keep-local]").click();
    await notice.waitFor({ state: "hidden" });
    assert.equal(await name.inputValue(), "第二轮本地 A 名称");
    assert.equal(await page.evaluate(() => window.__mcpReviewDirty()), true);
    await page.evaluate(() => {
      window.__mcpReviewApi.updateDraftFailureMode = "none";
    });
    await submit.click();
    await waitFor(async () => {
      const form = page.locator("form").filter({ has: page.locator("#mcp-service-name") });
      return /其他管理员|已被|没有生效|v3/.test(await form.innerText());
    }, "explicit save returns conflict");
    const serverFinal = await page.evaluate(() => structuredClone(window.__mcpReviewApi.drafts[0]));
    assert.equal(serverFinal.version, 3);
    assert.equal(serverFinal.name, "管理员 B 第三次保存");
    assert.equal(serverFinal.params.max_results, 13);
    assert.equal(await name.inputValue(), "第二轮本地 A 名称");
    assert.equal(
      await page.evaluate(() => window.__r43Input2 === document.querySelector("#mcp-service-name")),
      true,
    );
    assert.equal(await writeCount(), 3, "timeout + timeout + one explicit conflict save");
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function testR43CancelDuringVerifyDiscardsLateResponse(browser, base) {
  const { context, page, consoleErrors, pageErrors } = await openFixture(browser, base);
  try {
    const name = page.locator("#mcp-service-name");
    const submit = page.locator("form button[type=submit]").filter({ hasText: "保存草稿" });
    const uncertain = page.locator("[data-mcp-draft-uncertain]");
    await openEditFor(page);
    await name.fill("核对在途时放弃的本地草稿");
    await page.evaluate(() => {
      window.__mcpReviewApi.updateDraftFailureMode = "timeout";
    });
    await submit.click();
    await uncertain.waitFor({ state: "visible" });
    await page.evaluate(() => {
      const d = window.__mcpReviewApi.drafts[0];
      d.name = "迟到的服务器新版本不应重开编辑器";
      d.version = 2;
      window.__mcpReviewApi.readGate = true;
    });
    const before = await counts(page);
    await uncertain.getByRole("button", { name: "刷新核对", exact: true }).click();
    await waitFor(
      () => page.evaluate(() => window.__mcpReviewApi.pendingReads.length >= 1),
      "delayed refresh GET in flight",
    );
    const footerCancel = submit
      .locator("xpath=..")
      .getByRole("button", { name: "取消", exact: true });
    assert.equal(await footerCancel.isEnabled(), true);
    await footerCancel.click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ state: "visible" });
    assert.match(await dialog.innerText(), /放弃未保存的草稿修改/);
    await dialog.getByRole("button", { name: "放弃修改", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await waitFor(
      async () => (await page.locator("#mcp-service-name").count()) === 0,
      "editor closed after explicit discard",
    );
    // The fixture deliberately ignores abort: even then late GETs must be discarded by editor generation.
    for (let i = 0; i < 5; i += 1) {
      await page.evaluate(() => window.__mcpReviewApi.releasePendingReads());
      await page.waitForTimeout(100);
    }
    await page.evaluate(() => {
      window.__mcpReviewApi.readGate = false;
    });
    await page.waitForTimeout(250);
    assert.equal(
      await page.locator("#mcp-service-name").count(),
      0,
      "late response must not reopen editor",
    );
    assert.equal(await page.locator("form").filter({ hasText: "保存草稿" }).count(), 0);
    assert.equal(await page.locator("[data-mcp-verify-notice]").count(), 0);
    assert.equal(
      await page.getByText("迟到的服务器新版本不应重开编辑器", { exact: true }).count(),
      0,
    );
    const after = await counts(page);
    const requests = await page.evaluate(
      () => window.__mcpReviewApi.requests.filter((r) => r.method === "updateDraft").length,
    );
    const server = await page.evaluate(() => structuredClone(window.__mcpReviewApi.drafts[0]));
    assert.equal(server.version, 2);
    assert.equal(server.name, "迟到的服务器新版本不应重开编辑器");
    assert.equal(requests, 1);
    assert.equal(after.updateDraft, 1);
    assert.equal(await page.evaluate(() => window.__mcpReviewApi.pendingReads.length), 0);
    assert.equal(after.sourceCatalog, before.sourceCatalog + 1);
    assert.equal(after.listDrafts, before.listDrafts);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function openEditFor(page) {
  const target = page.locator("article", {
    has: page.locator('[data-mcp-secret-panel="mcp_install"]'),
  });
  await target.getByRole("button", { name: "编辑草稿", exact: true }).click();
  await page.locator("#mcp-service-name").waitFor({ state: "visible" });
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
        {
          find: /^@\/lib\/roles$/,
          replacement: path.join(WEB_ROOT, "tests", "harness", "roles-bridge.ts"),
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
        "F05(options)",
        "audience options failure keeps saved ids as unconfirmed without claiming deletion; successful retry marks true missing ids",
        testF05UnknownAudienceOptionsDoNotClaimDeletion,
      ],
      [
        "F04(radio)",
        "coarse-pointer 375x812 radios stay 16px visual with 44px invisible hit area, no overflow, and keyboard selection",
        testF04RadioKeepsVisualGeometryAndTouchTarget,
      ],
      [
        "F03(roles)",
        "RolesTab registry failure blocks blind create/edit submission, offers in-dialog retry, then restores defaults and explicit clear semantics",
        testF03RoleRegistryFailureBlocksIncompleteWrites,
      ],
      [
        "F02(draft)",
        "same-tick double submit issues one create/update request; definite failure releases latch and retry works",
        testF02DraftSynchronousGuards,
      ],
      [
        "F02(audience)",
        "same-tick double save issues one audience request; definite failure releases latch and retry works",
        testF02AudienceSynchronousGuard,
      ],
      [
        "F02(secret)",
        "same-tick double activation issues one secret set/replace/revoke request; definite failure releases latch and retry works",
        testF02SecretSynchronousGuards,
      ],
      [
        "F02(lifecycle)",
        "same-tick double activation issues one enable/disable/cleanup/delete request; definite failure releases latch and retry works",
        testF02LifecycleSynchronousGuards,
      ],
      [
        "F01(audience)",
        "dirty audience draft freezes edit baseline; poll v2 cannot be overwritten; explicit reload converges and unlocks retry",
        testF01AudienceFreezesEditBaseline,
      ],
      [
        "F01(secret)",
        "staged secret, replace and revoke freeze draft/binding baselines; poll v2 still sends frozen v1 and verifies explicitly",
        testF01SecretFreezesStagedAndConfirmationBaselines,
      ],
      [
        "F01(lifecycle)",
        "pending lifecycle confirmation freezes draft snapshot; poll v2 still sends v1; verified reload advances baseline",
        testF01LifecycleFreezesPendingConfirmation,
      ],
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
      [
        "R43(P-02)",
        "uncertain draft update: server still old preserves local input/dirty, reports not persisted, no replay, explicit retry succeeds",
        testR43UncertainDraftReloadKeepsDraft,
      ],
      [
        "R43(S-06)",
        "dirty audience reload cancellation keeps draft without reporting a load failure",
        testR43AudienceCancelReloadIsNotFailure,
      ],
      [
        "R43(P-02-concurrent)",
        "uncertain edit while another admin advances: preserve local/snapshot/diff, only explicit adopt/keep; old baseline conflicts",
        testR43ConcurrentAdvanceKeepsLocalUntilExplicitChoice,
      ],
      [
        "R43(P-02-cancel)",
        "explicit discard while verification GET is in flight: late advanced response is discarded and never reopens editor",
        testR43CancelDuringVerifyDiscardsLateResponse,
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
