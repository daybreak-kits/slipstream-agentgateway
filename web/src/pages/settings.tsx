import { useQuery } from "@tanstack/react-query";
import { Check, KeyRound, Monitor, Moon, Save, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "@/lib/notify";

import { roleHint, roleLabel } from "@/components/governance/roles";
import { OidcBindingsSection } from "@/components/settings/oidc-bindings";
import { StaleDataNotice } from "@/components/admin/stale-data-notice";
import { ChangePasswordDialog } from "@/components/users/change-password-dialog";
import { fmtInt, fmtMoney, fmtMs } from "@/lib/format";
import { SettingsGrid, SettingsTile } from "@/components/settings/tile";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TabBar } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { queryOptions } from "@/lib/query-options";
import { usePermissions } from "@/lib/permissions";
import {
  settingsSectionPath,
  usePreferencesSync,
  useSavePreferences,
  useSaveProfile,
} from "@/lib/settings-ia";
import { useTheme, type Theme } from "@/lib/theme";
import { oidcBindCallbackNotice } from "@/lib/oidc";
import { useDirtyGuard } from "@/lib/use-dirty-guard";
import { cn } from "@/lib/utils";
import { controlPlane } from "@/lib/control-plane";
import { PageHeader } from "@/components/layout/page-header";

type SectionKey = "profile" | "theme" | "spend";

const SECTIONS: Array<{ key: SectionKey; label: string }> = [
  { key: "profile", label: "个人资料" },
  { key: "theme", label: "主题" },
  { key: "spend", label: "我的花费" },
];

const THEME_OPTIONS: Array<{ value: Theme; label: string; hint: string; icon: typeof Sun }> = [
  { value: "light", label: "浅色", hint: "始终使用浅色主题", icon: Sun },
  { value: "dark", label: "深色", hint: "始终使用深色主题", icon: Moon },
  { value: "system", label: "跟随系统", hint: "随操作系统浅色/深色切换", icon: Monitor },
];

function TileSkeleton() {
  return <Skeleton className="h-28 w-full" />;
}

/** 个人设置只看自己的 OIDC 回调结果：?oidc=bound 成功，?oidc_error=<code> 失败。 */
function OidcCallbackNotice() {
  const location = useLocation();
  const notice = oidcBindCallbackNotice(location.search);
  if (notice === null) return null;
  return (
    <Alert
      variant={notice.tone}
      data-slot={notice.tone === "success" ? "oidc-callback-success" : "oidc-callback-error"}
    >
      <AlertTitle>{notice.title}</AlertTitle>
      <AlertDescription>{notice.description}</AlertDescription>
    </Alert>
  );
}

/** 用户设置·个人资料：显示名可改，用户名/角色只读。 */
function ProfileSection() {
  // 票 66：身份来自启动接口（Providers 已经取过），设置页不再单独发 auth/me。
  const { me, isPending } = usePermissions();
  const saveProfile = useSaveProfile();
  const [name, setName] = useState("");
  const [passwordOpen, setPasswordOpen] = useState(false);

  useEffect(() => {
    if (me?.name) setName(me.name);
  }, [me?.name]);

  const current = me;
  const trimmed = name.trim();
  // 票 144：脏标记挂在本分区上，改的是显示名；只拦离开用户设置，同页其它页签照常切换。
  const dirty = current != null && trimmed.length > 0 && trimmed !== current.name;
  useDirtyGuard(dirty, "显示名改动还没保存，离开后将丢失。", "/settings");

  if (isPending)
    return (
      <div className="space-y-3">
        <OidcCallbackNotice />
        <SettingsGrid>
          {Array.from({ length: 3 }, (_, i) => (
            <TileSkeleton key={i} />
          ))}
        </SettingsGrid>
      </div>
    );

  if (!current) {
    return (
      <div className="space-y-3">
        <OidcCallbackNotice />
        <SettingsGrid>
          <SettingsTile
            title="个人资料"
            hint="未取得登录身份"
            className="md:col-span-3 xl:col-span-6"
          >
            <Button variant="secondary" size="sm" onClick={() => window.location.reload()}>
              重试
            </Button>
          </SettingsTile>
        </SettingsGrid>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <OidcCallbackNotice />
      <SettingsGrid>
      <SettingsTile title="显示名" hint="用于顶栏与操作记录，保存后立即生效。">
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={255}
          aria-label="显示名"
        />
        <Button
          size="md"
          variant="primary"
          disabled={!dirty}
          loading={saveProfile.isPending}
          loadingLabel="保存中…"
          onClick={() =>
            saveProfile.mutate(trimmed, {
              onSuccess: () =>
                toast.success("个人资料已保存", { description: "新的显示名已同步到顶栏" }),
              onError: (error) =>
                toast.error("保存失败", {
                  description: error.message,
                  action: { label: "重试", onClick: () => saveProfile.mutate(trimmed) },
                }),
            })
          }
        >
          <Save className="h-3.5 w-3.5" />
          保存
        </Button>
        {!dirty && (
          <p className="text-2xs text-faint">
            {trimmed === ""
              ? "显示名不能为空，填写后才能保存。"
              : "显示名没有变化，无需保存；改过后按钮才可用。"}
          </p>
        )}
      </SettingsTile>
      <SettingsTile title="账号" hint="用户名与角色由管理用户维护。">
        <p className="font-mono text-2sm text-title">{current.username}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="primary">{roleLabel(current.role)}</Badge>
          <span className="text-2xs text-faint">{roleHint(current.role)}</span>
        </div>
      </SettingsTile>
      <SettingsTile
        title="修改密码"
        hint="验证当前口令后设置新口令；保存后其他设备的会话全部吊销，当前会话保留。"
      >
        <p className="text-2xs text-faint">口令不会回显；改密与顶栏用户菜单是同一对话框。</p>
        <Button size="sm" variant="secondary" onClick={() => setPasswordOpen(true)}>
          <KeyRound className="h-3.5 w-3.5" />
          修改密码
        </Button>
        <ChangePasswordDialog
          open={passwordOpen}
          mode="self"
          userName={current.name || current.username}
          onClose={() => setPasswordOpen(false)}
        />
      </SettingsTile>
      <SettingsTile title="会话" hint="httpOnly 会话，退出登录即撤销。">
        <p className="text-2xs text-faint">当前身份</p>
        <p className="text-2sm text-title">{current.name || current.username}</p>
        <p className="text-2xs text-faint">
          {current.expires_at
            ? "有效期至 " + fmtMs(Date.parse(current.expires_at))
            : "有效期由用户平台会话策略决定"}
        </p>
      </SettingsTile>
      <SettingsTile
        title="权限"
        hint="来自启动接口的 user.permissions，前端只用于显隐，后端仍强制校验。"
        className="md:col-span-3 xl:col-span-3"
      >
        <div className="flex flex-wrap gap-1">
          {current.permissions.length === 0 ? (
            <span className="text-2xs text-faint">没有额外权限</span>
          ) : (
            current.permissions.map((permission) => (
              <Badge key={permission} tone="neutral" className="font-mono text-2xs">
                {permission}
              </Badge>
            ))
          )}
        </div>
      </SettingsTile>
      </SettingsGrid>
      <OidcBindingsSection />
    </div>
  );
}

/** 用户设置·主题：三个选项，写服务端偏好并同步本机 localStorage。 */
function ThemeSection() {
  const { theme, setTheme } = useTheme();
  const prefs = usePreferencesSync();
  const save = useSavePreferences();

  const choose = (next: Theme) => {
    setTheme(next);
    save.mutate(
      { ...prefs.preferences, theme: next },
      {
        onSuccess: () =>
          toast.success("主题已保存", { description: "已写入用户设置，换浏览器登录仍生效" }),
      },
    );
  };

  return (
    <SettingsGrid>
      <ToggleGroup
        type="single"
        value={theme}
        onValueChange={(next) => {
          if (next) choose(next as Theme);
        }}
        aria-label="主题"
        disabled={save.isPending}
        className="contents"
      >
        {THEME_OPTIONS.map((option) => (
          <ToggleGroupItem
            key={option.value}
            value={option.value}
            className={cn(
              "flex h-auto min-w-0 flex-col items-start gap-2 rounded-lg border border-control-border bg-surface p-3 text-left transition-colors hover:bg-surface-2",
              "data-[state=on]:border-primary data-[state=on]:bg-primary-soft",
            )}
          >
            <span className="flex w-full items-center gap-1.5">
              <option.icon className="h-4 w-4 text-muted-foreground" />
              <span className="flex-1 text-2sm font-medium text-title">{option.label}</span>
              {theme === option.value && <Check className="h-3.5 w-3.5 text-primary" />}
            </span>
            <span className="text-2xs text-faint">{option.hint}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <SettingsTile title="当前生效" hint="跟随系统时按操作系统实时切换。">
        <p className="text-2sm text-title">
          {theme === "light" ? "浅色" : theme === "dark" ? "深色" : "跟随系统"}
        </p>
        {save.isPending ? (
          <p className="text-2xs text-faint" role="status">
            已在本机生效，正在保存到用户设置…
          </p>
        ) : save.isError ? (
          <div className="space-y-1.5" role="alert">
            <p className="text-2xs text-danger-text">
              已在本机生效，但保存到用户设置失败：
              {save.error instanceof Error ? save.error.message : "未知错误"}
            </p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                if (save.variables) save.mutate(save.variables);
              }}
            >
              重试保存
            </Button>
          </div>
        ) : prefs.isLoading ? (
          <p className="text-2xs text-faint">正在同步用户设置…</p>
        ) : (
          <p className="text-2xs text-faint">已同步到用户设置</p>
        )}
      </SettingsTile>
    </SettingsGrid>
  );
}

/** 用户设置·我的花费：ticket 17 直接复用 /api/v1/bills/my-spend，和账单页同一口径。 */
function SpendSection() {
  const { can } = usePermissions();
  const spend = useQuery({
    queryKey: ["bills", "my-spend", "30d", "self"],
    queryFn: () => controlPlane.settings.mySpend({ range: "30d", scope: "self" }),
    ...queryOptions.list(),
  });
  const stats = spend.data?.summary;
  const canSeeBills = can("users:read");
  const showCost = can("billing:cost") && stats?.cost_micro !== undefined;
  const showMargin = can("billing:cost") && stats?.margin_micro !== undefined;

  if (spend.isPending) {
    return (
      <SettingsGrid>
        {Array.from({ length: 4 }, (_, i) => (
          <TileSkeleton key={i} />
        ))}
      </SettingsGrid>
    );
  }
  if ((spend.isError && spend.data === undefined) || !stats) {
    return (
      <SettingsGrid>
        <SettingsTile
          title="我的花费"
          hint="近 30 天；数据来自用户层级账单接口。"
          className="md:col-span-3 xl:col-span-6"
        >
          <p className="text-2xs text-danger-text">
            花费加载失败：{spend.error?.message ?? "没有账单权限"}
          </p>
          <Button variant="secondary" size="sm" onClick={() => void spend.refetch()}>
            重试
          </Button>
        </SettingsTile>
      </SettingsGrid>
    );
  }

  return (
    <div className="space-y-3">
      {spend.isError ? (
        <StaleDataNotice
          what="花费汇总"
          onRetry={() => void spend.refetch()}
          retrying={spend.isFetching}
        />
      ) : null}
      <SettingsGrid>
      <SettingsTile title="请求数" hint="近 30 天">
        <p className="tnum text-metric font-semibold text-title">{fmtInt(stats.requests)}</p>
      </SettingsTile>
      <SettingsTile title="词元合计" hint="近 30 天">
        <p className="tnum text-metric font-semibold text-title">
          {fmtInt(stats.input_tokens + stats.output_tokens)}
        </p>
        <p className="text-2xs text-faint">
          输入 {fmtInt(stats.input_tokens)} · 输出 {fmtInt(stats.output_tokens)}
        </p>
      </SettingsTile>
      <SettingsTile title="我的花费" hint="近 30 天 · 营收口径">
        <p className="tnum text-metric font-semibold text-title">
          {stats.charge_micro === null ? "-" : fmtMoney(stats.charge_micro)}
        </p>
      </SettingsTile>
      {showCost && (
        <SettingsTile title="成本" hint="近 30 天 · 上游成本（需成本查看权限）">
          <p className="tnum text-metric font-semibold text-title">
            {stats.cost_micro === null || stats.cost_micro === undefined
              ? "-"
              : fmtMoney(stats.cost_micro)}
          </p>
        </SettingsTile>
      )}
      {showMargin && (
        <SettingsTile title="毛利" hint="近 30 天 · 花费 − 成本">
          <p className="tnum text-metric font-semibold text-title">
            {stats.margin_micro === null || stats.margin_micro === undefined
              ? "-"
              : fmtMoney(stats.margin_micro)}
          </p>
        </SettingsTile>
      )}
      <SettingsTile
        title="完整账单"
        hint={
          canSeeBills
            ? "按时间范围与子树切换查看。"
            : "流水在用户管理里，只对具备 users:read 的账号开放。"
        }
      >
        {canSeeBills ? (
          <Link to="/users" className="text-2sm text-primary hover:underline">
            去用户管理查看流水 →
          </Link>
        ) : (
          <p className="text-2xs text-faint">
            当前账号没有查看账单流水的权限；上面三项近 30 天汇总就是你的花费口径。
          </p>
        )}
      </SettingsTile>
      <SettingsTile
        title="口径说明"
        hint="只读聚合字段，不在此处改价。"
        className="md:col-span-3 xl:col-span-6"
      >
        <p className="text-2xs text-faint">
          金额按整数最小单位记账（1 个货币单位 = 1,000,000 最小单位），界面按报表币种保留两位小数。
          成本与毛利只对有成本查看权限的账号返回；无权限时接口里没有这两个字段。
        </p>
      </SettingsTile>
      </SettingsGrid>
    </div>
  );
}

/**
 * 用户设置子导航（规范 8.2）：统一页签条，固定一行、不换行不横向滚动。
 */
export function SettingsTabs({ activeKey }: { activeKey: SectionKey }) {
  const navigate = useNavigate();
  return (
    <TabBar
      ariaLabel="用户设置子导航"
      items={SECTIONS.map(({ key, label }) => ({ key, label }))}
      value={activeKey}
      onValueChange={(key) => navigate(settingsSectionPath(key))}
    />
  );
}

/** 用户设置：个人资料 / 主题 / 我的花费（票 63：连接密钥归连接密钥页，通知/简介删除）。 */
export function SettingsPage() {
  const { section } = useParams<{ section?: string }>();
  const active = SECTIONS.find((item) => item.key === section) ?? SECTIONS[0]!;

  return (
    <div className="space-y-4">
      <PageHeader title="用户设置" />

      <SettingsTabs activeKey={active.key} />

      {active.key === "profile" && <ProfileSection />}
      {active.key === "theme" && <ThemeSection />}
      {active.key === "spend" && <SpendSection />}
    </div>
  );
}
