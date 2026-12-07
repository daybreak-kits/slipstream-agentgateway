import { Suspense, useEffect, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";

import { RouteFallback } from "@/components/route-fallback";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";
import { NAV_LEAVES } from "./nav-items";

const COLLAPSE_KEY = "slipstream.sidebar_collapsed";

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
      {/* ≥lg：常驻侧栏（240/64 两档可折叠）；<lg 不占布局宽度。 */}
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
        {/* 票 80：内边距放在滚动容器 main 上——长表单滚到底时底部留白仍属于 main 的滚动区，
            正文内容列本身固定 h-full 撑满可视高度。 */}
        <main className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {/* 票 80：内容列撑满可视高度，页面可以选择「填满 + 内部滚动」而不是让整页滚动。
              容器固定 h-full、路由层 flex-1 min-h-0：页面根节点写 flex h-full min-h-0 flex-col
              就能贴住视口；普通表单页内容超出时仍由 main 滚动（overflow 计入祖先滚动区）。 */}
          {/* 超宽屏（W14 票 110/112，规范 14.4）：2xl(96rem) 起封顶，避免 1536 以上把控件拉宽；
              到了项目档位 xxl(120rem=1920) 再放弃封顶，铺满侧栏与内边距之外的全部宽度。 */}
          <div className="mx-auto flex h-full w-full max-w-(--breakpoint-2xl) flex-col xxl:max-w-none">
            {/* 票 66 丙-4：错误边界下放到每条路由（app.tsx），这里只留懒加载兜底。 */}
            <Suspense fallback={<RouteFallback />}>
              <div key={location.pathname} className="min-h-0 flex-1 animate-fade-up">
                <Outlet />
              </div>
            </Suspense>
          </div>
        </main>
      </div>
    </div>
  );
}
