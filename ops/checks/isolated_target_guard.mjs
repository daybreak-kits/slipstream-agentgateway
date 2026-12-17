#!/usr/bin/env node
/**
 * 隔离目标守卫：探针不许把「固定端口」写成默认测试目标。
 *
 * 背景（2026-12-18）：验收脚本默认打 http://localhost:3700，而那台是维护者正在用的
 * 平台；登录会吊销该账号其他会话，把人踢下线。第一版守卫写成「禁止 3700/3600」——
 * 那是错的：端口会换、测试环境也会换，规则不该依赖具体端口号。
 *
 * 现在的规则是结构性的：默认目标必须为空（由脚本自起隔离站点，见 lib/isolated_site.mjs），
 * 只有调用者显式传 --base-url / --base 时才指向外部实例。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["lib", ".logs", "node_modules"].includes(entry.name)) continue;
      walk(full, out);
    } else if (entry.name.endsWith(".mjs") && entry.name !== "isolated_target_guard.mjs") {
      out.push(full);
    }
  }
  return out;
}

// 只盯本机固定端口：外网数据常量（如 https://open.bigmodel.cn/...）不是测试目标。
const LOCAL = "http:\\/\\/(?:127\\.0\\.0\\.1|localhost):\\d{2,5}";
const HARDCODED_DEFAULT = new RegExp(
  "(?:\\|\\|\\s*[\"']" + LOCAL + "[\"'])|(?:(?:const|let)\\s+\\w*(?:BASE|API|URL)\\w*\\s*=\\s*[\"']" + LOCAL + "[\"'])",
);

const violations = [];
for (const file of walk(HERE, [])) {
  const text = fs.readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  const hits = [];
  lines.forEach((line, index) => {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
    if (!HARDCODED_DEFAULT.test(line)) return;
    // 显式豁免：同一行或上一行写 isolated-target: allow <理由>，理由必须写清楚为什么只能固定端口。
    const marker = [line, lines[index - 1] || "", lines[index - 2] || ""].join("\n");
    const allowed = /isolated-target:\s*allow\s+(.{6,})/.exec(marker);
    if (allowed) return;
    hits.push(index + 1);
  });
  if (hits.length > 0) violations.push({ file: path.relative(ROOT, file).replace(/\\/g, "/"), lines: hits });
}

if (violations.length > 0) {
  for (const v of violations) console.error("FAIL " + v.file + ":" + v.lines.join(",") + " 把固定端口写成了默认测试目标");
  console.error(
    "修法：默认目标留空（flags.get(\"base-url\") || \"\"），在 main() 里用 ops/checks/lib/isolated_site.mjs 的 " +
      "startIsolatedSite() 自起临时站点（临时 SQLite + 空闲端口）；只有调用者显式传 --base-url 时才指向外部实例。" +
      "固定端口会随环境变，而且可能正是别人正在使用的实例。",
  );
  process.exit(1);
}

console.log("隔离目标守卫通过：探针没有把固定端口写成默认测试目标");
