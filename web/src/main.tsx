import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";

import { App } from "./app";
import { Toaster } from "./components/ui/sonner";
import { preloadInitialRoute } from "./lib/route-preload";
import { PermissionsProvider } from "./lib/permissions";
import { QUERY_DEFAULTS } from "./lib/query-options";
import "./index.css";

// 票 66 丙-3：缓存口径与重试策略都收在 lib/query-options（list 档 + 4xx 不重试），
// 页面只挑档位，不在这里也不在页面里写时间。
const queryClient = new QueryClient({
  defaultOptions: { queries: { ...QUERY_DEFAULTS } },
});

// 票 66 丙-3：页面模块与启动请求同时开始下载，不等启动接口回来才触发路由的 lazy()。
// 动态 import 自身会缓存，路由真正渲染时直接命中，不会下载两次。
preloadInitialRoute(window.location.pathname);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <PermissionsProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </PermissionsProvider>
      <Toaster />
    </QueryClientProvider>
  </StrictMode>,
);
