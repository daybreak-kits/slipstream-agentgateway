import { Navigate, Outlet, useLocation } from "react-router-dom";

import { BootstrapError } from "@/components/auth/bootstrap-error";
import { usePermissions } from "@/lib/permissions";

/**
 * 路由守卫：会话有效才渲染子路由。
 *
 * 三种情况分开（W15 票 145）：启动接口没回来时先等；启动接口失败是后端故障，
 * 就地渲染错误态与重试，不跳登录页（一次抖动不该把已登录管理员弹回登录页）；
 * 只有确认未登录（启动接口返回 null）才跳 /login 并带上回跳地址。
 */
export function ProtectedRoute() {
  const location = useLocation();
  // 身份来自启动接口（票 66）：守卫与页面共用同一次读取，不再自己发 auth/me。
  const { me, isPending, isError, isRetrying, retry } = usePermissions();

  if (isPending) {
    return (
      <div className="grid min-h-full place-items-center bg-surface-2 text-sm text-faint">
        正在验证登录状态…
      </div>
    );
  }
  if (isError) {
    return (
      <div className="grid min-h-full place-items-center bg-surface-2 px-6 py-10">
        <div className="w-full max-w-md">
          <BootstrapError
            title="无法确认登录状态"
            description="启动接口没有响应，可能是后端暂时不可用。这不代表登录已失效；恢复后点重试即可继续。"
            onRetry={retry}
            retrying={isRetrying}
          />
        </div>
      </div>
    );
  }
  if (!me) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={"/login?next=" + next} replace />;
  }
  return <Outlet />;
}
