import { Navigate, Outlet, useLocation } from "react-router-dom";

import { usePermissions } from "@/lib/permissions";

/** 路由守卫：会话有效才渲染子路由；未登录跳 /login 并带上回跳地址。 */
export function ProtectedRoute() {
  const location = useLocation();
  // 身份来自启动接口（票 66）：守卫与页面共用同一次读取，不再自己发 auth/me。
  const { me, isPending } = usePermissions();

  if (isPending) {
    return (
      <div className="grid min-h-full place-items-center bg-surface-2 text-sm text-faint">
        正在验证登录状态…
      </div>
    );
  }
  if (!me) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={"/login?next=" + next} replace />;
  }
  return <Outlet />;
}
