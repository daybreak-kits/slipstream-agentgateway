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
 *
 * 票 222 起：
 *   - 扫描包含 lib/（原来跳过 lib/，session.mjs 的 3700 字面量从未被扫到）；
 *   - 三条常驻断言钉住缺口：会话库缺目标必须抛错且不建会话、lib/ 下的目标字面量必须被扫红、
 *     调用方在目标为空时必须停跑且不建会话。缺陷形态下这三条先红（见回执第 5 项）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { openSession, openTargetedSession, SessionError } from "./lib/session.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      // 只跳过产物/依赖目录；lib/ 是共享代码，必须被扫（票 222）。
      if ([".logs", "node_modules"].includes(entry.name)) continue;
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

/** 扫一个根目录下的 .mjs（含 lib/），返回 { file, lines } 违规列表。 */
export function collectViolations(root = HERE) {
  const violations = [];
  for (const file of walk(root, [])) {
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
    if (hits.length > 0) {
      violations.push({ file: path.relative(root, file).replace(/\\/g, "/"), lines: hits });
    }
  }
  return violations;
}

/** 只记录 newContext 的假浏览器：证明「没开任何会话」而不是只证明抛了错。 */
function fakeBrowser() {
  const contextCalls = [];
  return {
    contextCalls,
    async newContext(options) {
      contextCalls.push(options || {});
      const page = {
        setDefaultTimeout() {},
        on() {},
        url: () => ((options && options.baseURL) || "") + "/",
      };
      return {
        async newPage() {
          return page;
        },
        async close() {},
      };
    },
  };
}

/** 临时清掉目标环境变量，确保「没给目标」考的是空目标本身。 */
function withoutTargetEnv(fn) {
  const saved = {
    ACCEPTANCE_BASE_URL: process.env.ACCEPTANCE_BASE_URL,
    ACCEPTANCE_API_URL: process.env.ACCEPTANCE_API_URL,
  };
  delete process.env.ACCEPTANCE_BASE_URL;
  delete process.env.ACCEPTANCE_API_URL;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

function selfTestFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isolated-target-guard-"));
  fs.mkdirSync(path.join(dir, "lib"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "lib", "bad_target.mjs"),
    [
      'const DEFAULT_BASE = "http://localhost:3700";',
      'const fallback = flags.get("base-url") || "http://127.0.0.1:3600";',
      "export const harmless = 1;",
      "",
    ].join("\n"),
  );
  return dir;
}

const checks = [
  {
    name: "目标守卫扫描：当前 ops/checks（含 lib/）没有把固定端口写成默认目标",
    async run() {
      const violations = collectViolations(HERE);
      if (violations.length > 0) {
        throw new Error(
          violations
            .map((v) => "  违规 ops/checks/" + v.file + ":" + v.lines.join(","))
            .join("\n"),
        );
      }
      const scanned = walk(HERE, []).map((file) => path.relative(HERE, file).replace(/\\/g, "/"));
      if (!scanned.includes("lib/session.mjs")) {
        throw new Error("扫描范围没有包含 lib/session.mjs（lib/ 被跳过了）");
      }
      return "已扫 " + scanned.length + " 个 .mjs（含 lib/）";
    },
  },
  {
    name: "目标守卫自证：lib/ 下指向 3700 / 3600 的目标字面量会红",
    async run() {
      const fixture = selfTestFixture();
      try {
        const violations = collectViolations(fixture);
        const hit = violations.find((v) => v.file === "lib/bad_target.mjs");
        if (!hit) throw new Error("lib/bad_target.mjs 没有被扫出来（lib/ 被跳过或规则失效）");
        if (hit.lines.join(",") !== "1,2") {
          throw new Error("期望命中第 1、2 行（3700 与 3600），实际命中 " + hit.lines.join(","));
        }
        return "lib/bad_target.mjs 命中第 " + hit.lines.join(",") + " 行";
      } finally {
        fs.rmSync(fixture, { recursive: true, force: true });
      }
    },
  },
  {
    name: "会话库自证：openSession 没给目标必须抛错，且不创建任何浏览器会话",
    async run() {
      const browser = fakeBrowser();
      return await withoutTargetEnv(async () => {
        let error = null;
        try {
          await openSession(browser, { role: "admin" });
        } catch (caught) {
          error = caught;
        }
        if (!error) throw new Error("openSession 在空目标下没有抛错（可能又回落到默认地址）");
        if (!(error instanceof SessionError)) throw new Error("openSession 抛的不是 SessionError：" + String(error));
        if (/localhost:3700|127\.0\.0\.1:3700/.test(error.message)) {
          throw new Error("openSession 的错误里出现了 3700 回落目标：" + error.message);
        }
        if (browser.contextCalls.length !== 0) {
          throw new Error("openSession 空目标时仍创建了浏览器会话上下文：" + JSON.stringify(browser.contextCalls));
        }
        return error.message;
      });
    },
  },
  {
    name: "会话库自证：显式目标照常解析（--base-url 用法不回归）",
    async run() {
      const browser = fakeBrowser();
      const session = await openSession(browser, { role: "admin", base: "http://127.0.0.1:3999/" });
      try {
        if (browser.contextCalls.length !== 1) {
          throw new Error("显式目标没有创建会话上下文");
        }
        if (browser.contextCalls[0].baseURL !== "http://127.0.0.1:3999") {
          throw new Error("context.baseURL 应为 http://127.0.0.1:3999，实际 " + browser.contextCalls[0].baseURL);
        }
        if (session.base !== "http://127.0.0.1:3999" || session.apiBase !== "http://127.0.0.1:3999") {
          throw new Error(
            "session 目标应为 http://127.0.0.1:3999，实际 base=" + session.base + " apiBase=" + session.apiBase,
          );
        }
        return "base=" + session.base + " apiBase=" + session.apiBase;
      } finally {
        await session.close();
      }
    },
  },
  {
    name: "调用方自证：验收探针在目标为空时停跑，不开任何会话",
    async run() {
      const browser = fakeBrowser();
      let openerCalls = 0;
      const fakeOpener = async () => {
        openerCalls += 1;
        return { base: "http://127.0.0.1:3999", apiBase: "http://127.0.0.1:3999", close: async () => {} };
      };
      return await withoutTargetEnv(async () => {
        let error = null;
        try {
          await openTargetedSession(browser, { role: "admin", base: "", apiBase: "" }, fakeOpener);
        } catch (caught) {
          error = caught;
        }
        if (!error) throw new Error("openTargetedSession 在空目标下没有停跑");
        if (!/没有可测目标/.test(String(error.message || error))) {
          throw new Error("空目标停跑的报错不对：" + String(error.message || error));
        }
        if (openerCalls !== 0) throw new Error("目标为空时仍调用了 openSession（调用次数 " + openerCalls + "）");
        if (browser.contextCalls.length !== 0) {
          throw new Error("目标为空时仍创建了浏览器会话上下文：" + JSON.stringify(browser.contextCalls));
        }
        return String(error.message || error);
      });
    },
  },
  {
    name: "调用方自证：会话目标与本次目标不一致就停跑并关闭会话",
    async run() {
      const browser = fakeBrowser();
      let closed = false;
      let error = null;
      try {
        await openTargetedSession(
          browser,
          { role: "admin", base: "http://127.0.0.1:3999" },
          async () => ({
            base: "http://localhost:3700",
            apiBase: "http://localhost:3700",
            close: async () => {
              closed = true;
            },
          }),
        );
      } catch (caught) {
        error = caught;
      }
      if (!error) throw new Error("实际目标与本次目标不一致时没有停跑");
      if (!/会话目标与本次目标不一致/.test(String(error.message || error))) {
        throw new Error("目标不一致的报错不对：" + String(error.message || error));
      }
      if (!closed) throw new Error("目标不一致时没有关闭已经打开的会话");
      return String(error.message || error);
    },
  },
];

async function main() {
  const failures = [];
  for (const check of checks) {
    try {
      const detail = await check.run();
      console.log("ok   - " + check.name + (detail ? "（" + detail + "）" : ""));
    } catch (error) {
      failures.push({ name: check.name, message: String((error && error.message) || error) });
      console.log("FAIL - " + check.name + "\n       " + String((error && error.stack) || error));
    }
  }
  console.log("");
  console.log((checks.length - failures.length) + "/" + checks.length + " checks passed");
  if (failures.length > 0) {
    console.error("");
    console.error("未通过的检查：");
    for (const failure of failures) console.error("- " + failure.name + "：" + failure.message);
    console.error(
      "修法：默认目标留空（flags.get(\"base-url\") || \"\"），在 main() 里用 ops/checks/lib/isolated_site.mjs 的 " +
        "startIsolatedSite() 自起临时站点（临时 SQLite + 空闲端口）；只有调用者显式传 --base-url 时才指向外部实例。" +
        "固定端口会随环境变，而且可能正是别人正在使用的实例。",
    );
    process.exit(1);
  }
  console.log("隔离目标守卫通过：探针没有把固定端口写成默认测试目标，且会话目标缺口的三条断言成立");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
