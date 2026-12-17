#!/usr/bin/env node
/**
 * 首页可操作耗时（W6 票 70 工作包 B，第五个数「首页可操作 1 秒」）。
 *
 * 口径：登录后的首页，从「开始导航」到「可以点击」——main 已渲染、骨架屏
 * （.animate-pulse / [aria-busy]）消失、并且至少有一个可见可点的控件。每轮用新的
 * 浏览器上下文（HTTP 缓存是冷的，对上 ADR-042 的「冷缓存」口径），登录走 API 拿
 * cookie，登录耗时不计入。
 *
 * 浏览器用仓库里已有的工具（ops/checks/lib/cli.mjs 的 loadPlaywright /
 * launchBrowser：优先 --channel，其次 playwright 自带 chromium，再退回本机
 * Edge/Chrome）。量不了时退出码 3 并输出 {"skipped": "原因"}，由 perf_baseline.py
 * 记为「跳过」。
 *
 *   node ops/checks/perf_home_ready.mjs --base http://127.0.0.1:3810 \
 *        --runs 10 --user perf-admin --pass perf-admin-2026 --out <dir> --json <file>
 */
import fs from "node:fs";
import path from "node:path";

import { launchBrowser, loadPlaywright, parseFlags } from "./lib/cli.mjs";

const CONTROL_SELECTOR =
  "button, a, input, select, textarea, [role='button'], [role='tab']";

/** 页面内探测：main 可见、没有骨架屏、至少一个可见可点控件。 */
function interactiveProbe(selector) {
  const main = document.querySelector("main");
  if (!main) return false;
  const style = getComputedStyle(main);
  if (style.display === "none" || style.visibility === "hidden") return false;
  if (main.querySelectorAll(".animate-pulse, [aria-busy='true']").length > 0) return false;
  for (const node of Array.from(main.querySelectorAll(selector))) {
    if (node.getAttribute("aria-hidden") === "true" || node.closest('[aria-hidden="true"]')) continue;
    const nodeStyle = getComputedStyle(node);
    if (nodeStyle.display === "none" || nodeStyle.visibility === "hidden") continue;
    const rect = node.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return true;
  }
  return false;
}

function writeJson(file, payload) {
  if (!file) return;
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(payload, null, 2) + "\n", "utf8");
}

async function main() {
  const flags = parseFlags();
  // 不设默认目标：这是对「某个正在运行的环境」量性能，端口由调用者显式给出。
  const base = String(flags.get("base") || process.env.PERF_BASE_URL || "").replace(/\/$/, "");
  if (!base) throw new Error("缺少目标：用 --base http://127.0.0.1:<端口> 指向你要测的环境（没有默认值，避免误测别人的实例）");
  const runs = Math.max(1, Number(flags.get("runs") || 10));
  const user = String(flags.get("user") || "perf-admin");
  const pass = String(flags.get("pass") || "perf-admin-2026");
  const outDir = String(flags.get("out") || "");
  const jsonPath = String(flags.get("json") || "");
  const channel = String(flags.get("channel") || "");
  const headed = flags.get("headed") === "true";
  const timeoutMs = Math.max(2000, Number(flags.get("timeout") || 30000));
  const interactiveTimeoutMs = Math.max(1000, Number(flags.get("ready-timeout") || 15000));

  const skip = (reason) => {
    writeJson(jsonPath, { base, skipped: reason });
    console.log(JSON.stringify({ skipped: reason }));
    process.exit(3);
  };

  const playwright = await loadPlaywright();
  if (!playwright) {
    skip("本机没有 playwright/playwright-core（web/node_modules 里也没有）");
  }
  let browser;
  let launchOptions = {};
  try {
    const launched = await launchBrowser(playwright, { channel, headed });
    browser = launched.browser;
    launchOptions = launched.options || {};
  } catch (error) {
    skip("浏览器启动失败：" + String(error.message || error).slice(0, 400));
  }

  const screenshots = [];
  const runsMs = [];
  try {
    for (let index = 0; index < runs; index += 1) {
      // 每轮全新上下文：HTTP 缓存为空，等于冷缓存打开首页。
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: "zh-CN",
      });
      const login = await context.request.post(base + "/api/v1/auth/login", {
        data: { username: user, password: pass },
        headers: { "content-type": "application/json" },
      });
      if (!login.ok()) {
        const text = await login.text().catch(() => "");
        throw new Error("登录失败 HTTP " + login.status() + "：" + text.slice(0, 300));
      }
      const page = await context.newPage();
      page.setDefaultTimeout(timeoutMs);
      const started = Date.now();
      await page.goto(base + "/", { waitUntil: "commit", timeout: timeoutMs });
      await page.waitForFunction(interactiveProbe, CONTROL_SELECTOR, {
        timeout: interactiveTimeoutMs,
        polling: 16,
      });
      runsMs.push(Date.now() - started);
      if (index === 0 && outDir) {
        fs.mkdirSync(outDir, { recursive: true });
        const shot = path.join(outDir, "home-first-run.png");
        await page.screenshot({ path: shot, fullPage: false });
        screenshots.push(shot);
      }
      // 记录页面里已经出现的首个可见控件，作为证据。
      if (index === 0) {
        const firstControl = await page
          .evaluate((selector) => {
            const main = document.querySelector("main");
            if (!main) return "";
            for (const node of Array.from(main.querySelectorAll(selector))) {
              const rect = node.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0) {
                return (node.textContent || node.getAttribute("aria-label") || node.tagName || "")
                  .trim()
                  .slice(0, 60);
              }
            }
            return "";
          }, CONTROL_SELECTOR)
          .catch(() => "");
        if (firstControl) screenshots.push("first-control: " + firstControl);
      }
      await context.close();
    }
  } finally {
    try {
      await browser.close();
    } catch {
      // 关闭失败不影响结果
    }
  }

  runsMs.sort((left, right) => left - right);
  const middle = Math.floor(runsMs.length / 2);
  const medianMs =
    runsMs.length % 2 ? runsMs[middle] : Math.round((runsMs[middle - 1] + runsMs[middle]) / 2);
  const payload = {
    base,
    browser: launchOptions.channel || launchOptions.executablePath || "playwright-chromium",
    runsMs,
    medianMs,
    screenshots,
  };
  writeJson(jsonPath, payload);
  console.log(
    JSON.stringify({ medianMs, runsMs, browser: payload.browser, screenshots: screenshots.length })
  );
}

main().catch((error) => {
  writeJson(String(parseFlags().get("json") || ""), {
    skipped: "测量出错：" + String(error.message || error).slice(0, 500),
  });
  console.error("[perf-home] " + String(error.stack || error));
  process.exit(1);
});
