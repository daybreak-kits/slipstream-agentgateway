import { useQueryClient } from "@tanstack/react-query";
import {
  KeyRound,
  LogOut,
  Menu,
  Monitor,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Sun,
  UserRound,
} from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "@/lib/notify";

import { GlobalSearch } from "@/components/global-search";
import { ConfigRevisionLink } from "@/components/layout/config-revision-link";
import { roleLabel } from "@/components/governance/roles";
import { ChangePasswordDialog } from "@/components/users/change-password-dialog";
import { NotificationCenter } from "@/components/layout/notification-center";
import { TopbarRuntimeStatus } from "@/components/layout/runtime-status-links";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { useBootstrap } from "@/lib/bootstrap";
import { useLogout } from "@/lib/logout";
import { API_BASE_LABEL } from "@/lib/control-plane";
import { useRequestLeave } from "@/lib/leave-request";
import { SINGLE_SESSION_POLICY } from "@/lib/session-expired";
import { usePermissions } from "@/lib/permissions";
import { usePreferencesSync, useSavePreferences } from "@/lib/settings-ia";
import { useTheme, type Theme } from "@/lib/theme";
import { refreshActiveQueries, refreshFeedback } from "@/lib/refresh-active";

/** 顶栏主题三选一：与用户设置页 /settings/theme 同一份选项与同一个服务端端点。 */
const THEME_OPTIONS: Array<{ value: Theme; label: string; icon: typeof Sun }> = [
  { value: "light", label: "浅色", icon: Sun },
  { value: "dark", label: "深色", icon: Moon },
  { value: "system", label: "跟随系统", icon: Monitor },
];

interface TopbarProps {
  title: string;
  group: string;
  collapsed: boolean;
  onToggleCollapse: () => void;
  /** <lg 打开 off-canvas 导航。 */
  onOpenMobileNav: () => void;
}

export function Topbar({
  title,
  group,
  collapsed,
  onToggleCollapse,
  onOpenMobileNav,
}: TopbarProps) {
  const { theme, setTheme } = useTheme();
  const prefs = usePreferencesSync();
  const savePrefs = useSavePreferences();
  // 身份与权限、最新配置版本都来自启动接口（票 66）：顶栏不再各自发请求。
  const { me, can } = usePermissions();
  const bootstrap = useBootstrap();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // 同步防重入：state 更新前的第二次点击也必须忽略，finally 释放后才允许重试。
  const refreshInFlight = useRef(false);

  // 顶栏是程序化跳转：用户设置与退出登录都过共享脏状态通道（票 143），
  // 有未保存改动时先问「放弃修改？」，确认后才离开或登出。
  const requestLeave = useRequestLeave();

  // F05：退出失败/断网保持当前登录态与缓存，绝不宣称已撤销；成功才清缓存、跳登录并提示。
  const logout = useLogout();
  const performLogout = () => {
    void logout.logout();
  };

  const onLogout = () => requestLeave(performLogout);

  /** 选中即写服务端偏好（与 settings.tsx 同端点）；写失败时本机 localStorage 已生效，仅提示。 */
  const onThemeChange = (next: string) => {
    const nextTheme = next as Theme;
    setTheme(nextTheme);
    savePrefs.mutate(
      { ...prefs.preferences, theme: nextTheme },
      {
        onError: (error) =>
          toast.error("主题已在本机生效，但保存到用户设置失败", { description: error.message }),
      },
    );
  };

  const latest = bootstrap.data?.config.latest_revision ?? null;

  const onRefresh = async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    try {
      const result = await refreshActiveQueries(queryClient);
      const feedback = refreshFeedback(result);
      if (feedback.tone === "error") {
        toast.error(feedback.title, {
          description: feedback.description,
          action: { label: "重试", onClick: () => void onRefresh() },
        });
      } else if (feedback.tone === "info") {
        toast.info(feedback.title, { description: feedback.description });
      } else {
        toast.success(feedback.title, { description: feedback.description });
      }
    } catch {
      toast.error("刷新失败", {
        description: "数据刷新未能完成，请检查连接后重试。",
        action: { label: "重试", onClick: () => void onRefresh() },
      });
    } finally {
      refreshInFlight.current = false;
      setRefreshing(false);
    }
  };

  const displayName = me?.name || me?.username || "";

  return (
    <header className="relative z-[var(--z-topbar)] flex h-14 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 sm:h-16 sm:gap-3 sm:px-4 lg:px-6">
      <IconButton
        variant="ghost"
        className="lg:hidden"
        title="打开导航"
        aria-label="打开导航"
        onClick={onOpenMobileNav}
      >
        <Menu />
      </IconButton>
      <IconButton
        variant="ghost"
        className="hidden lg:inline-flex"
        title={collapsed ? "展开侧栏" : "收起侧栏"}
        aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
        onClick={onToggleCollapse}
      >
        {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
      </IconButton>
      <nav aria-label="面包屑" className="flex min-w-0 items-center gap-1.5 text-2sm">
        {group ? (
          <>
            <span className="hidden text-muted-foreground sm:inline">{group}</span>
            <span aria-hidden="true" className="hidden text-faint sm:inline">
              /
            </span>
          </>
        ) : null}
        <span className="truncate font-medium text-title">{title}</span>
      </nav>
      <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
        <span className="hidden text-2xs text-faint xl:inline">
          {API_BASE_LABEL.replace("https://", "").replace("http://", "")}
        </span>
        {can("config:read") ? (
          <ConfigRevisionLink
            latest={latest}
            pending={bootstrap.isPending}
            className="hidden xl:inline-flex"
          />
        ) : null}
        {can("settings:read") ? <TopbarRuntimeStatus /> : null}
        <GlobalSearch />
        {/* ≥md 直接显示主题与刷新；<md 收进右侧「更多操作」，375 也保证可见可点。 */}
        <div className="hidden md:block">
          <ThemeMenu theme={theme} onChange={onThemeChange} />
        </div>
        <NotificationCenter />
        <IconButton
          variant="ghost"
          className="hidden md:inline-flex"
          title={refreshing ? "正在刷新全部数据" : "刷新全部数据"}
          aria-label={refreshing ? "正在刷新全部数据" : "刷新全部数据"}
          aria-busy={refreshing || undefined}
          disabled={refreshing}
          onClick={() => void onRefresh()}
        >
          <RefreshCw
            className={refreshing ? "animate-spin motion-reduce:animate-none" : undefined}
          />
        </IconButton>
        {me ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="gap-1.5 px-1.5"
                title="用户菜单"
                aria-label="用户菜单"
              >
                <span
                  aria-hidden="true"
                  className="grid size-7 shrink-0 place-items-center rounded-full bg-primary-soft text-2xs font-semibold text-primary"
                >
                  {(displayName || "?").charAt(0).toUpperCase()}
                </span>
                <span
                  className="hidden max-w-32 truncate text-2sm text-title lg:inline"
                  title={displayName}
                >
                  {displayName}
                </span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuLabel className="font-normal">
                <span
                  className="block truncate text-2sm font-medium text-title"
                  title={displayName}
                >
                  {displayName}
                </span>
                <Badge tone="neutral" className="mt-1">
                  {roleLabel(me.role)}
                </Badge>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => requestLeave(() => navigate("/settings"))}>
                <UserRound />
                用户设置
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setPasswordOpen(true)}>
                <KeyRound />
                修改密码
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {/* 票 150：单会话策略得在账号自己看得见的地方说一次。 */}
              <DropdownMenuLabel
                className="font-normal"
                data-slot="topbar-session-policy"
              >
                <span className="block whitespace-normal text-2xs leading-5 text-faint">
                  {SINGLE_SESSION_POLICY}
                </span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-danger-text"
                disabled={logout.pending}
                title={
                  logout.pending
                    ? "正在等待服务端确认撤销会话，请稍候…"
                    : "退出登录并撤销服务端会话"
                }
                onClick={onLogout}
              >
                <LogOut />
                {logout.pending ? "正在退出…" : "退出登录"}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <TopbarOverflowMenu
          theme={theme}
          onChange={onThemeChange}
          onRefresh={() => void onRefresh()}
          refreshing={refreshing}
        />
      </div>

      {/* 改密统一为用户管理里的同一套语义；顶栏入口保证没有 users:read 的角色也能自助改密。 */}
      <ChangePasswordDialog
        open={passwordOpen}
        mode="self"
        userName={displayName}
        onClose={() => setPasswordOpen(false)}
      />
    </header>
  );
}

/**
 * <md 的顶栏溢出菜单：主题与刷新在手机上仍有唯一入口。
 * 桌面隐藏；菜单项保留键盘与读屏语义（RadioGroup 选主题、Item 触发刷新）。
 */
function TopbarOverflowMenu({
  theme,
  onChange,
  onRefresh,
  refreshing,
}: {
  theme: Theme;
  onChange: (next: string) => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton variant="ghost" className="md:hidden" title="更多操作" aria-label="更多操作">
          <MoreHorizontal />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel>更多操作</DropdownMenuLabel>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Sun className="size-4" />
            主题
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-40">
            <DropdownMenuLabel>主题</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={theme} onValueChange={onChange}>
              {THEME_OPTIONS.map((option) => (
                <DropdownMenuRadioItem key={option.value} value={option.value}>
                  <option.icon className="size-4" />
                  {option.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem disabled={refreshing} onClick={() => void onRefresh()}>
          <RefreshCw
            className={refreshing ? "size-4 animate-spin motion-reduce:animate-none" : "size-4"}
          />
          {refreshing ? "正在刷新全部数据" : "刷新全部数据"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel
          className="max-w-44 truncate font-normal text-2xs text-faint"
          title={API_BASE_LABEL}
        >
          {API_BASE_LABEL.replace("https://", "").replace("http://", "")}
        </DropdownMenuLabel>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 主题三选一：放在全局搜索旁（用户菜单里只留账号动作，不再重复主题入口）。 */
function ThemeMenu({ theme, onChange }: { theme: Theme; onChange: (next: string) => void }) {
  const current = THEME_OPTIONS.find((option) => option.value === theme) ?? THEME_OPTIONS[2]!;
  const CurrentIcon = current.icon;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton variant="ghost" title={"主题：" + current.label} aria-label="切换主题">
          <CurrentIcon />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-36">
        <DropdownMenuLabel>主题</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={onChange}>
          {THEME_OPTIONS.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              <option.icon className="size-4" />
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
