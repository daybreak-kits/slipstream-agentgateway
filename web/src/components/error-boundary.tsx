import { Component, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";

interface ErrorBoundaryProps {
  children: ReactNode;
  /** 出错的是哪一页（写进提示里，用户知道没坏的是全站）。 */
  page?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * 页面级兜底（W10 票 66 丙-4）：每个路由各自一个，页面渲染异常只坏这一页。
 *
 * 侧栏与顶栏在路由之外（AppShell），不跟着倒；出错处给两个出口：
 * 「重新加载」整页重取（脚本与数据都回到干净状态），「回到首页」回启动页。
 * 改前全站只有一个兜底且包在 Outlet 外层，一次异常就把壳层一起盖住。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return <PageErrorFallback error={this.state.error} page={this.props.page} />;
    }
    return this.props.children;
  }
}

/** 兜底界面单独成函数组件，才能用路由的跳转（类组件里不能用 hook）。 */
export function PageErrorFallback({ error, page }: { error: unknown; page?: string }) {
  const navigate = useNavigate();
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
  return (
    <div
      role="alert"
      data-slot="page-error-boundary"
      className="rounded-lg border border-danger bg-surface p-6"
    >
      <h2 className="text-h1 font-semibold text-danger-text">
        {page ? "「" + page + "」渲染失败" : "页面渲染失败"}
      </h2>
      <p className="mt-2 text-2sm text-body">这一页出错了，侧栏与其它页面还能用。</p>
      <p className="mt-2 break-words font-mono text-2xs text-muted-foreground">{message}</p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" onClick={() => window.location.reload()}>
          重新加载
        </Button>
        <Button variant="secondary" size="sm" onClick={() => navigate("/")}>
          回到首页
        </Button>
      </div>
    </div>
  );
}
