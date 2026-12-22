/**
 * ops/checks 共享：两套隔离站点入口的公共片段（Python 解释器选择与子进程环境）。
 *
 * 单端口形态（lib/isolated_site.mjs 的 startIsolatedSite）与 W7 双端口形态
 * （lib/isolated-site.mjs 的 createIsolatedSite）都调这里，避免各写一份后漂移（票 225）。
 */
import fs from "node:fs";
import path from "node:path";

/**
 * 选 Python：优先调用方指定的环境变量（单端口入口 W6_PYTHON、W7 双端口入口 W7_PYTHON），
 * 其次 api/.venv，再退到 PATH 上的 python。两个入口的环境变量优先级各自保持不变（票 225）。
 */
export function pythonExecutable(apiRoot, envVar = "W6_PYTHON") {
  const candidates = [
    process.env[envVar] || "",
    process.platform === "win32"
      ? path.join(apiRoot, ".venv", "Scripts", "python.exe")
      : path.join(apiRoot, ".venv", "bin", "python"),
    "python",
  ].filter(Boolean);
  return candidates.find((candidate) => candidate === "python" || fs.existsSync(candidate)) || "python";
}

/**
 * 种子与服务的子进程环境：先展开 process.env，再把 TMP / TEMP / TMPDIR 覆写到
 * outDir/server/tmp（目录先建好），最后叠加调用方给的覆盖项。
 *
 * 沿用系统临时目录在受限沙箱里写不了，子进程会因此起不来（票 197、225）。
 */
export function isolatedChildEnv(serverDir, overrides = {}) {
  const tmpDir = path.join(serverDir, "tmp");
  fs.mkdirSync(tmpDir, { recursive: true });
  return {
    ...process.env,
    TMP: tmpDir,
    TEMP: tmpDir,
    TMPDIR: tmpDir,
    ...overrides,
  };
}
