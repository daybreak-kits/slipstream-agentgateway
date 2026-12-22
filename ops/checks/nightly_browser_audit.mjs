#!/usr/bin/env node
/**
 * 每晚浏览器审计（W6 票 70 / 决策票 16「重型浏览器审计：截图矩阵、响应式，每晚一次」）。
 *
 * 串行跑三个现成的审计脚本，各自起一个一次性隔离站点（临时 SQLite + 临时
 * ag-config + web/dist 静态托管，拒绝 3700/3600），跑完立即关停：
 *
 *   1. responsive_matrix.mjs  响应式矩阵：六档视口（含 1920 超宽档）、三态主题、登录框宽度、
 *                             横屏提交按钮可见可点，逐页截图；
 *   2. interaction_audit.mjs  全站交互审计：逐页操作可见控件，抓 console/
 *                             pageerror/错误边界/5xx，看对话框、校验、二次确认；
 *   3. acceptance/ui_layout_regression.mjs  永久浏览器几何回归：弹窗滚动归属与标题/底栏固定、
 *                             文本域最小行数、表格吸顶与操作列、抽屉关闭、窄屏与短视口浮层。
 *
 * 三个脚本都会把截图与 report.md/json 写进 --out 目录，CI 直接把这个目录
 * 上传成 artifact。任一审计非零退出，本脚本也非零退出；CI 侧是
 * continue-on-error，只出报告、不让 main 变红。
 *
 * 用法：
 *   node ops/checks/nightly_browser_audit.mjs --channel chrome
 *   node ops/checks/nightly_browser_audit.mjs --out ops/checks/.logs/ci-browser
 *   node ops/checks/nightly_browser_audit.mjs --web-root <含 dist 的目录>   # 本机验证用
 *   node ops/checks/nightly_browser_audit.mjs --audits interaction --only /logs   # 只冒烟一页
 *
 * 前提：web/dist 已构建（cd web && npm run build，或本机用 --web-root 指向
 * 仓库外的构建产物）；Python 解释器按 lib/isolated-site.mjs 转发的统一规则挑选
 * （W7_PYTHON → api/.venv → PATH 上的 python，实现见 lib/isolated_common.mjs）。
 *
 * 退出码：0 三个审计都过；1 至少一个失败（或站点起不来）；2 环境未就绪。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_CREDS, parseCred, parseFlags, stamp } from "./lib/cli.mjs";
import { createIsolatedSite } from "./lib/isolated-site.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const API_ROOT = path.join(ROOT, "api");

const flags = parseFlags(process.argv.slice(2));
const WEB_ROOT = path.resolve(flags.get("web-root") || path.join(ROOT, "web"));
const CHANNEL = flags.get("channel") || process.env.PLAYWRIGHT_CHANNEL || "";
const ADMIN = parseCred(flags.get("admin") || process.env.AUDIT_ADMIN, DEFAULT_CREDS.admin);
const MAX_CONTROLS = String(flags.get("max-controls") || 200);
//: 只跑其中几个审计（逗号分隔），本机冒烟时用，例如 --audits interaction。
const SELECTED = String(flags.get("audits") || "responsive,interaction,ui-layout")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);
//: 交互审计的 --only（页面路径，逗号分隔），只缩小交互审计范围。
const ONLY = flags.get("only") || "";
const OUT = path.resolve(
  flags.get("out") || path.join(ROOT, "ops", "checks", ".logs", "nightly-browser", stamp()),
);

const AUDITS = [
  {
    id: "responsive",
    script: "responsive_matrix.mjs",
    dbName: "audit-responsive.sqlite",
    apiPort: 3781,
    webPort: 3782,
    args: (dir, url) => ["--base-url", url, "--out", path.join(dir, "evidence")],
  },
  {
    id: "interaction",
    script: "interaction_audit.mjs",
    dbName: "audit-interaction.sqlite",
    apiPort: 3783,
    webPort: 3784,
    args: (dir, url) => [
      "--base-url",
      url,
      "--api-url",
      url,
      "--out",
      path.join(dir, "evidence"),
      "--max-controls",
      MAX_CONTROLS,
      ...(ONLY ? ["--only", ONLY] : []),
    ],
  },
  {
    id: "ui-layout",
    script: "acceptance/ui_layout_regression.mjs",
    dbName: "audit-ui-layout.sqlite",
    apiPort: 3785,
    webPort: 3786,
    args: (dir, url) => ["--base-url", url, "--out", path.join(dir, "evidence")],
  },
];

function runNode(script, args, logPath) {
  return new Promise((resolve) => {
    const fd = fs.openSync(logPath, "a");
    const child = spawn(process.execPath, [path.join(HERE, script), ...args], {
      cwd: ROOT,
      stdio: ["ignore", fd, fd],
    });
    const done = (code) => {
      try {
        fs.closeSync(fd);
      } catch {
        // 已关闭
      }
      resolve(code === null ? 1 : code);
    };
    child.on("error", (error) => {
      fs.appendFileSync(logPath, "启动失败：" + String((error && error.stack) || error) + "\n");
      done(2);
    });
    child.on("exit", done);
  });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const startedAt = new Date().toISOString();
  const rows = [];
  console.log("浏览器审计证据目录：" + OUT);
  for (const audit of AUDITS.filter((entry) => SELECTED.includes(entry.id))) {
    const dir = path.join(OUT, audit.id);
    fs.mkdirSync(dir, { recursive: true });
    const logPath = path.join(dir, "audit.log");
    const site = createIsolatedSite({
      apiRoot: API_ROOT,
      webRoot: WEB_ROOT,
      apiPort: audit.apiPort,
      webPort: audit.webPort,
      outDir: dir,
      dbName: audit.dbName,
      secretKey: "nightly-browser-audit",
      adminCred: ADMIN,
    });
    const started = Date.now();
    let baseUrl = "";
    let code = 2;
    try {
      baseUrl = await site.start();
      const args = audit.args(dir, baseUrl);
      if (CHANNEL) args.push("--channel", CHANNEL);
      console.log("— " + audit.id + "：" + baseUrl + "（" + audit.script + "）");
      code = await runNode(audit.script, args, logPath);
    } catch (error) {
      fs.appendFileSync(logPath, String((error && error.stack) || error) + "\n");
      console.error("— " + audit.id + " 站点未就绪，见 " + path.relative(ROOT, logPath));
      code = 2;
    } finally {
      site.stop();
    }
    rows.push({
      id: audit.id,
      script: audit.script,
      status: code === 0 ? "pass" : "fail",
      exitCode: code,
      ms: Date.now() - started,
      baseUrl,
      evidence: path.relative(ROOT, dir),
    });
    console.log((code === 0 ? "PASS " : "FAIL ") + audit.id + " exit=" + code);
  }
  const summary = { startedAt, finishedAt: new Date().toISOString(), out: OUT, audits: rows };
  fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  const md = ["# 每晚浏览器审计", "", "| 审计 | 脚本 | 结果 | 耗时 | 证据 |", "|---|---|---|---|---|"];
  for (const row of rows) {
    md.push("| " + row.id + " | " + row.script + " | " + row.status + " | " + Math.round(row.ms / 1000) + "s | " + row.evidence + " |");
  }
  fs.writeFileSync(path.join(OUT, "summary.md"), md.join("\n") + "\n");
  console.log(md.join("\n"));

  const failed = rows.filter((row) => row.exitCode !== 0);
  if (failed.length) {
    console.error("失败的浏览器审计：" + failed.map((row) => row.id).join(", "));
    return 1;
  }
  return 0;
}

process.exitCode = await main().catch((error) => {
  console.error(String((error && error.stack) || error));
  return 1;
});
