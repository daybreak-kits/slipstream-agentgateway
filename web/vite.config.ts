import { fileURLToPath, URL } from "node:url";

import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";

import pkg from "./package.json" with { type: "json" };

function appVersionMeta(): Plugin {
  const tag = `<meta name="app-version" content="${pkg.version}">`;
  return {
    name: "inject-app-version-meta",
    transformIndexHtml(html) {
      return html.replace("</head>", `  ${tag}\n  </head>`);
    },
  };
}

function inPackage(id: string, ...names: string[]): boolean {
  return names.some((name) => id.includes("/node_modules/" + name + "/"));
}

/** 第三方依赖固定分桶：echarts 单独按需、其余三个进首包。 */
function vendorChunk(id: string): string | undefined {
  if (inPackage(id, "echarts", "zrender")) return "echarts";
  if (inPackage(id, "react", "react-dom", "scheduler", "react-router", "react-router-dom"))
    return "react-vendor";
  if (inPackage(id, "@radix-ui")) return "radix";
  if (inPackage(id, "clsx", "tailwind-merge", "class-variance-authority")) return "ui-vendor";
  return undefined;
}

/**
 * 脚本分片合并（W10 票 66 丙-4）。
 *
 * 不合并时 Rollup 会把「被两个以上页面同时引用」的模块各自拆成 chunk，
 * 结果是几十个几百字节的小脚本：模型页一次要发四十多个请求。
 *
 * 这里在 outputOptions（模块图已完整）里算出「从 src/main.tsx 静态可达」的模块集合，
 * 然后按下面的规则分桶：
 *   - 路由入口 src/pages/* 保持独立，路由级 lazy 与分包不变；
 *   - main.tsx / app.tsx / routes.ts / lib/page-modules.ts（页面懒加载表）与
 *     lib/route-preload.ts 留在入口 chunk 里：懒加载路由表必须留在入口，
 *     scripts/bundle-budget.mjs 靠入口里的 import("./dashboard-*.js") 认路由级分包；
 *   - 入口已经静态可达的首屏模块 → app-shell（无论如何都在首包，合并进一个文件不增加首包体积）；
 *   - 页面侧共享的 UI 组件与 lib/generated 合成 app-core：两者互相引用，
 *     再拆成两个 chunk 会形成 app-core ↔ ui-kit 的循环，生产构建下触发 TDZ
 *     （票 69 整波验收发现使用日志页 Cannot access 'fr' before initialization）；
 *   - 其余模块交给 Rollup 默认算法（页面私有代码仍按路由分包）。
 *
 * 这样首包体积不变（check-bundle 首包阈值 220KB 仍然卡着），
 * 而每页脚本请求从几十个降到十来个。
 */
function chunkStrategy(): Plugin {
  let classify: (id: string) => string | undefined = () => undefined;
  return {
    name: "chunk-strategy",
    outputOptions(output) {
      const moduleIds = [...this.getModuleIds()];
      const entryModule = moduleIds.find((id) => /[\\/]src[\\/]main\.tsx$/.test(id));
      const entryReachable = new Set<string>();
      const stack = entryModule ? [entryModule] : [];
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (entryReachable.has(id)) continue;
        entryReachable.add(id);
        for (const dependency of this.getModuleInfo(id)?.importedIds ?? []) stack.push(dependency);
      }
      classify = (id) => {
        const normalized = id.replace(/\\/g, "/");
        if (normalized.includes("/node_modules/")) return vendorChunk(normalized);
        const sourcePath = normalized.match(/\/web\/src\/(.*)$/)?.[1];
        if (!sourcePath) return undefined;
        if (sourcePath.startsWith("pages/")) return undefined;
        if (
          sourcePath === "main.tsx" ||
          sourcePath === "app.tsx" ||
          sourcePath === "routes.ts" ||
          sourcePath === "lib/page-modules.ts" ||
          sourcePath === "lib/route-preload.ts"
        )
          return undefined;
        if (entryReachable.has(id)) return "app-shell";
        if (
          sourcePath.startsWith("components/ui/") ||
          sourcePath.startsWith("lib/") ||
          sourcePath.startsWith("generated/") ||
          sourcePath === "types.ts"
        )
          return "app-core";
        return undefined;
      };
      output.manualChunks = classify;
      return output;
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), appVersionMeta(), chunkStrategy()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: "http://localhost:3700", changeOrigin: false },
    },
  },
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
});
