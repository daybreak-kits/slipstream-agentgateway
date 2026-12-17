#!/usr/bin/env node
/**
 * 共享实例端口守卫：探针不许默认打 3700/3600/8000。
 *
 * 背景（2026-12-18 实测）：3700 是别人正在看的用户平台，登录会调用
 * auth.revoke_other_sessions 把该管理员的其他会话全部吊销，等于把人踢下线。
 * 当天 ops/checks/acceptance_browser.mjs 默认就指向 3700，一次运行在 admin_sessions
 * 里留下连续互相吊销的会话，把人反复踢出。同一天 m4_retry_flow.mjs 还会 killPort(3600)
 * 抢部门共享网关的端口。
 *
 * 规则：任何 ops/checks 下的脚本只要出现共享端口，就必须调用 lib/cli.mjs 的
 * assertIsolatedTarget 做显式放行判断（--allow-shared / W6_ALLOW_SHARED=1）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHARED = [3700, 3600, 8000];
const URL_HIT = new RegExp("https?://(?:localhost|127\\.0\\.0\\.1):(?:3700|3600|8000)");
const KILL_HIT = new RegExp("killPort\\((?:3700|3600|8000)\\)");

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "lib" || entry.name === ".logs" || entry.name === "node_modules") continue;
      walk(full, out);
    } else if (entry.name.endsWith(".mjs") && entry.name !== "shared_port_guard.mjs") {
      out.push(full);
    }
  }
  return out;
}

const files = walk(HERE, []);
const violations = [];
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  const hits = [];
  lines.forEach((line, index) => {
    if (line.trimStart().startsWith("//") || line.trimStart().startsWith("*")) return;
    if (URL_HIT.test(line) || KILL_HIT.test(line)) hits.push(index + 1);
  });
  if (hits.length === 0) continue;
  if (text.includes("assertIsolatedTarget")) continue;
  violations.push({
    file: path.relative(path.resolve(HERE, "..", ".."), file).replace(/\\/g, "/"),
    lines: hits,
  });
}

if (violations.length > 0) {
  for (const v of violations) {
    console.error("FAIL " + v.file + ":" + v.lines.join(",") + " 直接引用共享端口（3700/3600/8000）");
  }
  console.error(
    "修法：import { assertIsolatedTarget } from \"./lib/cli.mjs\"（acceptance 子目录用 \"../lib/cli.mjs\"），" +
      "在解析出目标 URL 后调用 assertIsolatedTarget(url, { allow: flags.has(\"allow-shared\"), label: \"…\" })。" +
      "共享实例上登录会吊销该账号其他会话，把正在使用的人踢下线；确需打共享实例时必须显式 --allow-shared。",
  );
  process.exit(1);
}

console.log("共享端口守卫通过：" + files.length + " 个脚本要么不碰共享端口，要么走 assertIsolatedTarget 显式放行");
