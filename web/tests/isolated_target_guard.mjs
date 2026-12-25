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
 *
 * 票 225 起：
 *   - 扫描同时覆盖 .py（web/tests 下的 Python 探针，同样跳过 .logs / node_modules）；
 *   - 冒烟脚本不传 --base 必须非零退出、提示如何指向自己的实例且不发任何请求（自检拦截 socket 连接）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { isolatedChildEnv } from "./lib/isolated_common.mjs";
import { pythonExecutable as pythonExecutableW7 } from "./lib/isolated-site.mjs";
import { pythonExecutable } from "./lib/isolated_site.mjs";
import { openSession, openTargetedSession, SessionError } from "./lib/session.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 后端门禁里的探针脚本（smoke_api.py 等）与 pytest 用例同在 api/tests；只有顶层那几个 .py 是门禁/探针，
// 子目录是用例。这里只扫 api/tests 顶层，不递归到用例，避免把测试夹具里的本地地址当成探针默认目标。
const API_TESTS = path.resolve(HERE, "..", "..", "api", "tests");
const SCANNED_EXTENSIONS = [".mjs", ".py"];

function walk(dir, out, shallow = false) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (shallow) continue;
      // 只跳过产物/依赖目录；lib/ 是共享代码，必须被扫（票 222）。
      if ([".logs", "node_modules"].includes(entry.name)) continue;
      walk(full, out);
    } else if (
      SCANNED_EXTENSIONS.some((ext) => entry.name.endsWith(ext)) &&
      entry.name !== "isolated_target_guard.mjs"
    ) {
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
// Python 默认目标形态：argparse default=、or 回退、模块级赋值（如 BASE_URL = "..."）。
const PYTHON_HARDCODED_DEFAULT = new RegExp(
  "(?:default\\s*=\\s*[\"']" + LOCAL + "[\"'])" +
    "|(?:\\bor\\s+[\"']" + LOCAL + "[\"'])" +
    "|(?:^\\s*[A-Za-z_]\\w*\\s*(?::[^=\\n]+)?=\\s*[\"']" + LOCAL + "[\"'])",
);

/** 扫一个根目录下的 .mjs 与 .py（含 lib/），返回 { file, lines } 违规列表。 */
export function collectViolations(root = HERE, { shallow = false } = {}) {
  const violations = [];
  for (const file of walk(root, [], shallow)) {
    const isPython = file.endsWith(".py");
    const matcher = isPython ? PYTHON_HARDCODED_DEFAULT : HARDCODED_DEFAULT;
    const text = fs.readFileSync(file, "utf8");
    const lines = text.split(/\r?\n/);
    const hits = [];
    lines.forEach((line, index) => {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("#")) return;
      if (!matcher.test(line)) return;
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
  fs.writeFileSync(
    path.join(dir, "lib", "bad_default.py"),
    [
      'parser.add_argument("--base", default="http://127.0.0.1:3700")',
      'BASE_URL = "http://localhost:3600"',
      '# default="http://127.0.0.1:3700" 注释不算',
      "example = 1",
      "",
    ].join("\n"),
  );
  fs.mkdirSync(path.join(dir, ".logs"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".logs", "skipped.py"),
    'parser.add_argument("--base", default="http://127.0.0.1:3700")\n',
  );
  return dir;
}

/** 在拦截 socket 连接的 Python 启动器里跑 smoke_api.py（不传 --base），证明它既不退出 0 也不发请求。 */
function runSmokeWithoutBase() {
  const repoRoot = path.resolve(HERE, "..", "..");
  const apiRoot = path.join(repoRoot, "api");
  const script = path.join(apiRoot, "tests", "smoke_api.py");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-api-guard-"));
  const marker = path.join(dir, "network-attempts.log");
  const launcher = path.join(dir, "run_smoke.py");
  fs.writeFileSync(
    launcher,
    [
      "import runpy",
      "import socket",
      "import sys",
      "",
      "marker = " + JSON.stringify(marker),
      "",
      "def _blocked(*args, **kwargs):",
      "    with open(marker, 'a', encoding='utf-8') as fh:",
      "        fh.write('connect attempt\\n')",
      "    raise RuntimeError('network blocked by isolated_target_guard self-test')",
      "",
      "socket.socket.connect = _blocked",
      "socket.socket.connect_ex = _blocked",
      "socket.create_connection = _blocked",
      "",
      "sys.argv = [" + JSON.stringify(script) + "]",
      "try:",
      "    runpy.run_path(" + JSON.stringify(script) + ", run_name='__main__')",
      "except SystemExit as exc:",
      "    code = exc.code",
      "    if code is None:",
      "        code = 0",
      "    elif not isinstance(code, int):",
      "        print(code, file=sys.stderr)",
      "        code = 1",
      "    raise SystemExit(code)",
      "",
    ].join("\n"),
  );
  try {
    const result = spawnSync(pythonExecutable(apiRoot), [launcher], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    });
    if (result.error) throw new Error("无法启动 Python 自检：" + String(result.error.message || result.error));
    const output = String(result.stdout || "") + String(result.stderr || "");
    if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8").trim()) {
      throw new Error("smoke_api.py 不传 --base 仍发起了网络连接：" + fs.readFileSync(marker, "utf8").trim());
    }
    if (result.status === 0) throw new Error("smoke_api.py 不传 --base 仍以 0 退出");
    if (!/--base/.test(output)) {
      throw new Error("smoke_api.py 不传 --base 的报错没有提示 --base：" + output.trim().slice(0, 300));
    }
    return "退出码 " + result.status + "，未发起网络连接，提示含 --base";
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const checks = [
  {
    name: "目标守卫扫描：当前 web/tests 与 api/tests 顶层门禁脚本没有把固定端口写成默认目标",
    async run() {
      const webViolations = collectViolations(HERE).map((v) => ({ ...v, where: "web/tests/" + v.file }));
      const apiViolations = collectViolations(API_TESTS, { shallow: true }).map((v) => ({
        ...v,
        where: "api/tests/" + v.file,
      }));
      const violations = [...webViolations, ...apiViolations];
      if (violations.length > 0) {
        throw new Error(
          violations.map((v) => "  违规 " + v.where + ":" + v.lines.join(",")).join("\n"),
        );
      }
      const scanned = walk(HERE, []).map((file) => path.relative(HERE, file).replace(/\\/g, "/"));
      if (!scanned.includes("lib/session.mjs")) {
        throw new Error("扫描范围没有包含 lib/session.mjs（lib/ 被跳过了）");
      }
      const scannedApi = walk(API_TESTS, [], true).map((file) => path.relative(API_TESTS, file).replace(/\\/g, "/"));
      if (!scannedApi.includes("smoke_api.py")) {
        throw new Error("扫描范围没有包含 api/tests/smoke_api.py（.py 未被纳入扫描）");
      }
      const mjsCount = scanned.filter((file) => file.endsWith(".mjs")).length;
      const pyCount = scanned.filter((file) => file.endsWith(".py")).length + scannedApi.filter((file) => file.endsWith(".py")).length;
      return "已扫 " + mjsCount + " 个 .mjs + " + pyCount + " 个 .py（含 lib/ 与 api/tests 顶层）";
    },
  },
  {
    name: "目标守卫自证：lib/ 与 .py 下指向 3700 / 3600 的目标字面量会红",
    async run() {
      const fixture = selfTestFixture();
      try {
        const violations = collectViolations(fixture);
        const hit = violations.find((v) => v.file === "lib/bad_target.mjs");
        if (!hit) throw new Error("lib/bad_target.mjs 没有被扫出来（lib/ 被跳过或规则失效）");
        if (hit.lines.join(",") !== "1,2") {
          throw new Error("期望命中第 1、2 行（3700 与 3600），实际命中 " + hit.lines.join(","));
        }
        const pyHit = violations.find((v) => v.file === "lib/bad_default.py");
        if (!pyHit) throw new Error("lib/bad_default.py 没有被扫出来（.py 未被纳入扫描或规则失效）");
        if (pyHit.lines.join(",") !== "1,2") {
          throw new Error("期望 lib/bad_default.py 命中第 1、2 行（3700 与 3600），实际命中 " + pyHit.lines.join(","));
        }
        if (violations.some((v) => v.file === ".logs/skipped.py")) {
          throw new Error(".logs/ 下的 .py 不应被扫描");
        }
        return "lib/bad_target.mjs 与 lib/bad_default.py 均命中第 " + hit.lines.join(",") + " 行，.logs/ 仍跳过";
      } finally {
        fs.rmSync(fixture, { recursive: true, force: true });
      }
    },
  },
  {
    name: "冒烟脚本自证：不传 --base 以非零码退出、提示如何指向自己的实例，且不发任何请求",
    async run() {
      return runSmokeWithoutBase();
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
  {
    name: "共享函数自证：父进程 TEMP/TMP/TMPDIR 指向不存在目录时，子进程环境仍覆写到站点 server/tmp",
    async run() {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isolated-child-env-"));
      const saved = {
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        TMPDIR: process.env.TMPDIR,
      };
      const missing = path.join(dir, "missing-parent-temp");
      try {
        process.env.TEMP = missing;
        process.env.TMP = missing;
        process.env.TMPDIR = missing;
        const serverDir = path.join(dir, "server");
        const env = isolatedChildEnv(serverDir, { ISOLATED_GUARD_PROBE: "1" });
        const expected = path.join(serverDir, "tmp");
        for (const key of ["TEMP", "TMP", "TMPDIR"]) {
          if (env[key] !== expected) {
            throw new Error(key + " 应覆写为 " + expected + "，实际 " + env[key]);
          }
        }
        if (!fs.existsSync(expected) || !fs.statSync(expected).isDirectory()) {
          throw new Error("共享函数没有建出子进程临时目录：" + expected);
        }
        if (env.ISOLATED_GUARD_PROBE !== "1") throw new Error("调用方覆盖项丢失");
        const apiRoot = path.join(HERE, "..", "..", "api");
        const probe = spawnSync(
          pythonExecutable(apiRoot),
          [
            "-c",
            "import os, tempfile; p = os.path.join(tempfile.gettempdir(), 'guard-temp-probe.txt'); open(p, 'w', encoding='utf-8').write('ok'); print(p)",
          ],
          { env, encoding: "utf8", timeout: 30_000 },
        );
        if (probe.error) throw new Error("子进程启动失败：" + String(probe.error.message || probe.error));
        if (probe.status !== 0) {
          throw new Error("父 TEMP 缺失时子进程仍无法使用临时目录：" + String(probe.stderr || probe.stdout).slice(-400));
        }
        if (!fs.existsSync(path.join(expected, "guard-temp-probe.txt"))) {
          throw new Error("子进程没有把临时文件写进 " + expected);
        }
        for (const entry of [
          "lib/isolated_site.mjs",
          "lib/isolated-site.mjs",
          "responsive_matrix.mjs",
          "dashboard_date_guard.mjs",
          "acceptance/m4_retry_flow.mjs",
        ]) {
          const source = fs.readFileSync(path.join(HERE, entry), "utf8");
          if (!source.includes("isolated_common.mjs") || !source.includes("isolatedChildEnv(")) {
            throw new Error(entry + " 没有走 lib/isolated_common.mjs 的共享子进程环境");
          }
        }
        return "TEMP/TMP/TMPDIR → server/tmp，子进程已写入探针文件";
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: "共享函数自证：单端口认 W6_PYTHON、W7 双端口认 W7_PYTHON（同时设置时各取各的）",
    async run() {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isolated-python-choice-"));
      const saved = { W6_PYTHON: process.env.W6_PYTHON, W7_PYTHON: process.env.W7_PYTHON };
      try {
        const w6 = path.join(dir, "w6-python");
        const w7 = path.join(dir, "w7-python");
        fs.writeFileSync(w6, "");
        fs.writeFileSync(w7, "");
        const apiRoot = path.join(dir, "api");
        fs.mkdirSync(apiRoot, { recursive: true });
        process.env.W6_PYTHON = w6;
        process.env.W7_PYTHON = w7;
        const single = pythonExecutable(apiRoot);
        if (single !== w6) throw new Error("单端口入口应选 W6_PYTHON，实际 " + single);
        const dual = pythonExecutableW7(apiRoot);
        if (dual !== w7) throw new Error("W7 双端口入口应选 W7_PYTHON，实际 " + dual);
        delete process.env.W6_PYTHON;
        if (pythonExecutableW7(apiRoot) !== w7) {
          throw new Error("只设 W7_PYTHON 时双端口入口应选 W7_PYTHON");
        }
        delete process.env.W7_PYTHON;
        if (pythonExecutable(apiRoot) !== "python") {
          throw new Error("两个环境变量都未设置且没有 api/.venv 时应退回 PATH 上的 python");
        }
        return "同时设置时单端口→W6_PYTHON、双端口→W7_PYTHON";
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        fs.rmSync(dir, { recursive: true, force: true });
      }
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
      "修法：默认目标留空（flags.get(\"base-url\") || \"\"），在 main() 里用 web/tests/lib/isolated_site.mjs 的 " +
        "startIsolatedSite() 自起临时站点（临时 SQLite + 空闲端口）；只有调用者显式传 --base-url 时才指向外部实例。" +
        "固定端口会随环境变，而且可能正是别人正在使用的实例。",
    );
    process.exit(1);
  }
  console.log("隔离目标守卫通过：探针（.mjs 与 .py）没有把固定端口写成默认测试目标，冒烟脚本缺 --base 停跑且不发请求");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
