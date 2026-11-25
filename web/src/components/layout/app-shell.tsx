import { Suspense, useEffect, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";

import { ErrorBoundary } from "@/components/error-boundary";
import { RouteFallback } from "@/components/route-fallback";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { pollSystemStatus } from "@/lib/status-notice";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";
import { NAV_LEAVES } from "./nav-items";

const COLLAPSE_KEY = "slipstream.sidebar_collapsed";

/** 每日状态提醒轮询间隔：后端一天才跑一次检查，页面侧 10 分钟跟一次足够。 */
const STATUS_POLL_MS = 10 * 60 * 1000;

export function AppShell() {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === "1");
  // <lg 的 off-canvas 导航与桌面折叠是两套状态：折叠记忆只服务桌面，
  // 移动端每次进入默认关闭，不读取桌面 localStorage。
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
  }, [collapsed]);

  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);

  // W6 票08：进壳后拉一次每日状态检查结果，之后低频轮询；新提醒进通知中心
  //（同一条只推一次，见 lib/status-notice），拉取失败静默（票07 去重上报兜底）。
  useEffect(() => {
    const tick = () => {
      void pollSystemStatus().catch(() => {});
    };
    tick();
    const timer = window.setInterval(tick, STATUS_POLL_MS);
    return () => window.clearInterval(timer);
  }, []);

  // 前缀匹配：/upstreams/:id 等动态路由也能命中标题与分组（最长前缀优先）。
  // 二级导航项的面包屑上级用父项名（运营设置 / 连接地址），一级项用导航分组。
  const match = NAV_LEAVES.map(({ item, section, parent }) => ({
    ...item,
    group: parent ?? section,
  }))
    .filter(
      (item) => location.pathname === item.path || location.pathname.startsWith(item.path + "/"),
    )
    .sort((a, b) => b.path.length - a.path.length)[0];

  return (
    <div className="flex h-dvh overflow-hidden bg-bg">
      {/* ≥lg：常驻侧栏（248/72 可折叠）；<lg 不占布局宽度。 */}
      <div className="hidden shrink-0 lg:block">
        <Sidebar collapsed={collapsed} />
      </div>
      {/* <lg：off-canvas 抽屉，遮罩 + Esc + 焦点圈由 Radix Sheet 负责。 */}
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent
          side="left"
          className="gap-0 border-r p-0"
          style={{ width: "min(var(--width-sidebar), 85vw)" }}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>主导航</SheetTitle>
            <SheetDescription>全站页面导航；选择页面后自动关闭。</SheetDescription>
          </SheetHeader>
          <Sidebar
            collapsed={false}
            className="w-full border-r-0"
            onNavigate={() => setMobileNavOpen(false)}
          />
        </SheetContent>
      </Sheet>
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          title={match?.label ?? "页面不存在"}
          group={match?.group ?? ""}
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed((value) => !value)}
          onOpenMobileNav={() => setMobileNavOpen(true)}
        />
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-480 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
            <ErrorBoundary>
              <Suspense fallback={<RouteFallback />}>
                <div key={location.pathname} className="animate-fade-up">
                  <Outlet />
                </div>
              </Suspense>
            </ErrorBoundary>
          </div>
        </main>
      </div>
    </div>
  );
}
