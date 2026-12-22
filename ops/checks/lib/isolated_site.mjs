/**
 * 自起隔离站点：探针只测它自己起的那个实例。
 *
 * 为什么要有这个模块：ops/checks 下的浏览器验收脚本曾经把目标写死成
 * http://localhost:3700（验收站、交互审计都是），而那台是维护者正在用的平台；
 * 登录会调用 auth.revoke_other_sessions 吊销该账号的其他会话，等于把人踢下线。
 * 「哪个端口是共享的」不能写死——端口会变、测试环境也会换——所以规则改成：
 * 默认由脚本自己起站点（临时 SQLite + 空闲端口），只有显式 --base-url 才指向外部实例。
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function pythonExecutable(apiRoot) {
  const candidates = [
    process.env.W6_PYTHON || "",
    process.platform === "win32"
      ? path.join(apiRoot, ".venv", "Scripts", "python.exe")
      : path.join(apiRoot, ".venv", "bin", "python"),
    "python",
  ].filter(Boolean);
  return candidates.find((candidate) => candidate === "python" || fs.existsSync(candidate)) || "python";
}

/** 在 [start, end) 里找一个真正空闲的端口；找不到就抛错，绝不猜。 */
export async function freePort(start = 3780, end = 3899) {
  for (let port = start; port < end; port += 1) {
    const free = await new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.once("listening", () => server.close(() => resolve(true)));
      server.listen(port, "127.0.0.1");
    });
    if (free) return port;
  }
  throw new Error("在 " + start + "-" + (end - 1) + " 之间找不到空闲端口");
}

async function waitForHealth(base, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(base + "/api/v1/health", { signal: AbortSignal.timeout(1500) });
      if (response.ok) return true;
      lastError = "HTTP " + response.status;
    } catch (error) {
      lastError = String((error && error.message) || error);
    }
    await sleep(400);
  }
  throw new Error("隔离站点 " + base + " 在 " + timeoutMs + "ms 内没有起来（最后错误：" + lastError + "）");
}

/**
 * 起一个隔离站点：临时目录 + 临时 SQLite + 临时 ag-config + 空闲端口。
 *
 * 返回 { baseUrl, port, stop, logPath }；调用方在 finally 里 stop()。
 */
export async function startIsolatedSite({
  apiRoot,
  distDir,
  outDir,
  port,
  admin = { user: "admin", pass: "admin" },
  seedDemo = false,
  env = {},
  healthTimeoutMs = 60_000,
  label = "isolated",
}) {
  if (!fs.existsSync(path.join(distDir, "index.html"))) {
    throw new Error("web/dist 不存在：先 cd web && npx vite build，或用 --base-url 指向已构建站点");
  }
  const chosen = port || (await freePort());
  const base = "http://127.0.0.1:" + chosen;
  const serverDir = path.join(outDir, "server");
  fs.mkdirSync(path.join(serverDir, "ag-config"), { recursive: true });
  fs.mkdirSync(path.join(serverDir, "tmp"), { recursive: true });
  const logPath = path.join(serverDir, label + ".log");
  const databaseFile = path.join(serverDir, "site.db").replace(/\\/g, "/");
  const serverEnv = {
    ...process.env,
    PYTHONPATH: path.join(apiRoot, "src"),
    SLIPSTREAM_DATABASE_URL: "sqlite:///" + databaseFile,
    SLIPSTREAM_AG_CONFIG_DIR: path.join(serverDir, "ag-config"),
    SLIPSTREAM_AG_DB_PATH: path.join(serverDir, "ag-config", "ag-data.db"),
    SLIPSTREAM_WEB_DIST_DIR: distDir,
    SLIPSTREAM_JOBS_ENABLED: "0",
    SLIPSTREAM_ADMIN_USERNAME: admin.user,
    SLIPSTREAM_ADMIN_PASSWORD: admin.pass,
    SLIPSTREAM_SECRET_KEY: "isolated-site-only",
    SLIPSTREAM_COOKIE_SECURE: "0",
    SLIPSTREAM_AG_BINARY: "",
    // 隔离栈没有数据面：管理接口如实声明为关闭，避免去拨 15000 等满 30 秒。
    SLIPSTREAM_AG_ADMIN_ADDR: "off",
    SLIPSTREAM_AG_LLM_PORT: "0",
    // 种子与服务的子进程临时目录指到站点自己的输出目录（票 197）：
    // 沿用系统临时目录在受限沙箱里写不了，子进程会因此起不来；写在展开 process.env 之后，保证不回落到系统临时目录。
    TMP: path.join(serverDir, "tmp"),
    TEMP: path.join(serverDir, "tmp"),
    TMPDIR: path.join(serverDir, "tmp"),
    ...env,
  };
  const python = pythonExecutable(apiRoot);
  // 种子必须在起服务之前：seed_demo.py 会重置 schema（删库文件），Windows 上服务占着文件就删不掉。
  if (seedDemo) {
    const seeded = spawnSync(python, ["scripts/seed_demo.py"], {
      cwd: apiRoot,
      env: serverEnv,
      encoding: "utf8",
      timeout: 240_000,
    });
    if (seeded.status !== 0) {
      throw new Error("seed_demo.py 失败：" + String(seeded.stderr || seeded.stdout || "").slice(-800));
    }
  }
  const logFd = fs.openSync(logPath, "a");
  const proc = spawn(
    python,
    ["-m", "uvicorn", "l06_api.app:create_app", "--factory", "--host", "127.0.0.1", "--port", String(chosen)],
    { cwd: apiRoot, env: serverEnv, stdio: ["ignore", logFd, logFd], windowsHide: true },
  );
  const stop = () => {
    if (!proc.pid || proc.exitCode !== null) return;
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } else {
      try {
        process.kill(-proc.pid, "SIGTERM");
      } catch {
        try {
          process.kill(proc.pid, "SIGTERM");
        } catch {
          // 已退出
        }
      }
    }
  };
  try {
    await waitForHealth(base, healthTimeoutMs);
  } catch (error) {
    stop();
    const tail = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8").split(/\r?\n/).slice(-12).join("\n") : "";
    throw new Error(error.message + "\n" + tail);
  }
  return { baseUrl: base, port: chosen, stop, logPath };
}
