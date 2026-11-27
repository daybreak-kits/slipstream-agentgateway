import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "node_modules"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: { ecmaVersion: 2022, globals: globals.browser },
    plugins: { "react-hooks": reactHooks, "react-refresh": reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  {
    // vendored：旧仓整体移植的 UI 与时间库，允许组件+工具混合导出
    files: ["src/components/ui/**", "src/lib/time.tsx", "src/lib/dialog-opener-focus.tsx"],
    rules: { "react-refresh/only-export-components": "off" },
  },
  {
    // 票 66 丙-3：缓存与轮询口径只在 lib/query-options.ts 定义。页面里裸写
    // staleTime/gcTime/refetchInterval 会让同一个「列表」在各页各有一套时间，
    // 改口径就得全仓找——要调缓存请加档位，不要就地报数。
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/query-options.ts", "src/lib/query-options.test.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "Property[key.name=/^(staleTime|gcTime|refetchInterval|refetchOnMount|refetchOnWindowFocus)$/]",
          message:
            "缓存/轮询口径统一走 lib/query-options.ts 的档位（...queryOptions.list() 等），不要在页面里裸写时间（W10 票 66）。",
        },
      ],
    },
  },
);
