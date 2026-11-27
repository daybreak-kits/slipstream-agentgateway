import { Suspense } from "react";
import { Route, Routes } from "react-router-dom";

import { ProtectedRoute } from "./components/auth/protected-route";
import { RequirePermission } from "./components/auth/require-permission";
import { ErrorBoundary } from "./components/error-boundary";
import { AppShell } from "./components/layout/app-shell";
import { RouteFallback } from "./components/route-fallback";
import { PAGE_MODULES } from "./lib/page-modules";
import { ROUTES, type RouteDef } from "./routes";

/**
 * 路径 / 权限 / 标题 / 侧栏全部来自 web/src/routes.ts（唯一页面清单）；
 * 页面模块的懒加载表在 web/src/lib/page-modules.ts（同一张表也给启动预取用）。
 *
 * 票 66 丙-4：错误边界改成每条路由各自一个——某一页渲染出错只坏这一页，
 * 侧栏与顶栏还在（它们在 AppShell 里，位于路由之外）。
 */
function renderRoute(route: RouteDef) {
  const Page = PAGE_MODULES[route.page];
  const element = <Page {...route.props} />;
  const guarded = route.permission ? (
    <RequirePermission permission={route.permission}>{element}</RequirePermission>
  ) : (
    element
  );
  return (
    <ErrorBoundary key={route.path} page={route.title}>
      {guarded}
    </ErrorBoundary>
  );
}

export function App() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        {ROUTES.filter((route) => route.layout === "public").map((route) => (
          <Route key={route.path} path={route.path} element={renderRoute(route)} />
        ))}
        <Route element={<ProtectedRoute />}>
          <Route element={<AppShell />}>
            {ROUTES.filter((route) => route.layout === "app").map((route) => (
              <Route key={route.path} path={route.path} element={renderRoute(route)} />
            ))}
          </Route>
        </Route>
      </Routes>
    </Suspense>
  );
}
