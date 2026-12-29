import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";

import { App } from "./app";
import { DirtyNavigationGuard } from "./components/layout/dirty-navigation-guard";
import { SessionExpiryGuard } from "./components/layout/session-expiry-guard";
import { Toaster } from "./components/ui/sonner";
import { PermissionsProvider } from "./lib/permissions";
import { queryClient } from "./lib/query-client";
import { preloadInitialRoute } from "./route-preload";
import "./index.css";

// 票 66 丙-3：页面模块与启动请求同时开始下载，不等启动接口回来才触发路由的 lazy()。
// 动态 import 自身会缓存，路由真正渲染时直接命中，不会下载两次。
preloadInitialRoute(window.location.pathname);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <PermissionsProvider>
        <BrowserRouter>
          {/* 票 143：全站离页守卫（链接、刷新、后退/前进、程序化跳转与顶栏菜单）。 */}
          <DirtyNavigationGuard>
            <App />
            {/* 票 145：401 不再整页跳转，会话失效在这里统一处理（有无未保存内容走不同路径）。 */}
            <SessionExpiryGuard />
          </DirtyNavigationGuard>
        </BrowserRouter>
      </PermissionsProvider>
      <Toaster />
    </QueryClientProvider>
  </StrictMode>,
);
