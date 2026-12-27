import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { AlertCircle, ArrowRight, Eye, EyeOff, Monitor, Moon, Sun, TriangleAlert } from "lucide-react";
import { toast } from "@/lib/notify";
import { pushErrorNotificationOnce } from "@/lib/notification-store";
import {
  clearPendingTheme,
  markPendingTheme,
  publishTheme,
  readPendingTheme,
  useTheme,
  type Theme,
} from "@/lib/theme";

import { BootstrapError } from "@/components/auth/bootstrap-error";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { loginAdmin } from "@/lib/auth";
import { BOOTSTRAP_QUERY_KEY, useBootstrap } from "@/lib/bootstrap";
import { API_BASE, controlPlane } from "@/lib/control-plane";
import { errorMessage } from "@/lib/control-plane/errors";
import { OIDC_STATUS_QUERY_KEY, oidcErrorMessage, oidcLoginUrl } from "@/lib/oidc";
import { queryOptions } from "@/lib/query-options";
import { savePreferences } from "@/lib/settings-ia";
import { TONE_ALERT } from "@/lib/semantic-tone";
import { SINGLE_SESSION_POLICY, sessionEndedMessage } from "@/lib/session-expired";
import { cn } from "@/lib/utils";

/** 只接受站内绝对路径，避免 ?next=//evil 造成开放重定向。 */
function safeNext(search: string): string {
  const raw = new URLSearchParams(search).get("next") ?? "/";
  return raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";
}

/** 矮视口判定与 index.css 的 max-height:480px 压缩规则同源（667×375 横屏）。 */
const SHORT_VIEWPORT_QUERY = "(max-height: 480px)";

/** 是否处于矮视口（高度 ≤ 480，横屏压缩档）；只在提示槽位定位时使用，不参与表单布局。 */
function useShortViewport(): boolean {
  const [short, setShort] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(SHORT_VIEWPORT_QUERY).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(SHORT_VIEWPORT_QUERY);
    const sync = () => setShort(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  return short;
}

/** 底部提示固定文案：预留固定高度单行省略，hover 用 title 看全文（user story 53）。 */
const LOGIN_HINT =
  "会话有效期 7 天（固定，不随操作续期），退出登录后立即失效。遇到问题请联系管理员或查阅部署文档。";

/**
 * 登录页三态主题：与顶栏 / 用户设置共用同一份 useTheme 状态与持久化
 * （全站主题 key，反闪烁脚本同源），不另起存储（user story 51）。
 * 登录页的显式选择先记 pending 标记，登录成功后写入服务端用户偏好。
 */
const THEME_OPTIONS: Array<{ value: Theme; label: string; icon: typeof Sun }> = [
  { value: "light", label: "浅色", icon: Sun },
  { value: "dark", label: "深色", icon: Moon },
  { value: "system", label: "跟随系统", icon: Monitor },
];

function ThemeSwitcher() {
  const { theme, setTheme } = useTheme();
  return (
    <div
      data-slot="login-theme"
      role="group"
      aria-label="主题"
      className="absolute right-4 top-4 z-[var(--z-topbar)] flex items-center gap-1 rounded-control border border-border bg-surface/85 p-1 sm:right-6 sm:top-6"
    >
      {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
        <IconButton
          key={value}
          variant="ghost"
          size="sm"
          aria-label={label}
          aria-pressed={theme === value}
          title={label}
          onClick={() => {
            setTheme(value);
            markPendingTheme(value);
          }}
          className={
            theme === value
              ? "bg-primary-soft text-primary hover:bg-primary-soft hover:text-primary active:bg-primary-soft"
              : "text-muted-foreground"
          }
        >
          <Icon aria-hidden="true"  />
        </IconButton>
      ))}
    </div>
  );
}

const CAPABILITIES = [
  ["01", "多上游路由", "优先级、权重与故障转移，按健康状态选择下一跳。"],
  ["02", "请求级可观测", "每次尝试都有日志、用量与延迟，问题不再靠猜。"],
  ["03", "双账本计费", "成本与售价分开记账，余额、毛利和账单对得上。"],
] as const;

/**
 * 左侧品牌面板的自绘链路图：结构比插画重要——调用入口、路由层、
 * 多条上游通道和底部计费信号，让登录页第一眼就说清产品在做什么。
 * 票 200：取色全部走语义 token（面板线色/盒底随主题，状态点用品牌主色与面板青点），
 * 构图与文字内容不变。
 */
function RouteSignal() {
  const upstreams = ["OpenAI", "Anthropic", "自建通道"];
  return (
    <div
      aria-hidden="true"
      className="mt-9 max-w-[30rem] rounded-xl border border-login-aside-line bg-login-aside-chip p-4"
    >
      <div className="flex items-center justify-between text-2xs font-medium uppercase tracking-[0.16em] text-login-aside-faint">
        <span>Request in</span>
        <span>Route · retry · meter</span>
        <span>Upstreams</span>
      </div>
      <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
        <div className="rounded-lg border border-login-aside-line bg-login-aside-chip px-3 py-2.5">
          <p className="text-2xs text-login-aside-faint">调用入口</p>
          <p className="mt-1 text-sm font-medium text-login-aside-title">公开模型</p>
        </div>
        <div className="flex flex-col items-center gap-1 text-login-aside-faint">
          <ArrowRight className="size-3.5" />
          <ArrowRight className="size-3.5" />
        </div>
        <div className="space-y-1.5">
          {upstreams.map((name, index) => (
            <div
              key={name}
              className="flex items-center gap-2 rounded-lg border border-login-aside-line bg-login-aside-chip px-3 py-1.5"
            >
              <span className="size-1.5 rounded-full bg-primary" />
              <span className="flex-1 text-2xs text-login-aside-muted">{name}</span>
              <span className="font-mono text-2xs text-login-aside-faint">0{index + 1}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="mt-4 flex items-center gap-3 border-t border-login-aside-line pt-3">
        <span className="size-1.5 rounded-full bg-login-aside-accent-2" />
        <span className="text-2xs text-login-aside-muted">故障转移</span>
        <span className="size-1 rounded-full bg-login-aside-dim" />
        <span className="text-2xs text-login-aside-muted">健康驱逐</span>
        <span className="size-1 rounded-full bg-login-aside-dim" />
        <span className="text-2xs text-login-aside-muted">用量入账</span>
      </div>
    </div>
  );
}

/**
 * Casdoor 登录入口：只读公开的启用状态，不影响本地账号密码表单。
 * 登录入口是浏览器顶层导航，不能用 fetch；禁用时不渲染入口，把登录页留给本地表单。
 */
function OidcLoginEntry() {
  const status = useQuery({
    queryKey: OIDC_STATUS_QUERY_KEY,
    queryFn: () => controlPlane.oidc.status(),
    ...queryOptions.live(),
    retry: false,
  });
  if (status.isPending) {
    return (
      <div
        data-slot="login-oidc"
        data-oidc-state="loading"
        role="status"
        className="mt-3"
      >
        <span className="sr-only">正在检查单点登录是否启用…</span>
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  if (status.isError) {
    return (
      <div data-slot="login-oidc" data-oidc-state="error" className="mt-3">
        <Alert variant="warning">
          <AlertTitle>无法确认 Casdoor 登录是否可用</AlertTitle>
          <AlertDescription>
            单点登录状态读取失败：{errorMessage(status.error)}。仍可使用账号密码登录。
            <Button
              variant="link"
              size="sm"
              className="h-auto px-0 text-2xs"
              loading={status.isFetching}
              loadingLabel="重试中…"
              onClick={() => void status.refetch()}
            >
              重试
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  if (!status.data.enabled) return null;
  return (
    <div data-slot="login-oidc" data-oidc-state="enabled" className="mt-3 space-y-2">
      <div className="flex items-center gap-2 text-2xs text-faint" aria-hidden="true">
        <Separator className="flex-1" />
        <span>或</span>
        <Separator className="flex-1" />
      </div>
      <Button asChild variant="secondary" className="w-full">
        <a href={oidcLoginUrl(API_BASE)}>使用 Casdoor 登录</a>
      </Button>
    </div>
  );
}

/**
 * 登录页（review-9）：全屏左右分栏，左侧品牌色面垂直分栏，右侧登录表单
 * 直接落在页面背景上，不使用卡片容器。左栏承担品牌与产品解释，右栏只做登录。
 *
 * 保留 W6/W7 契约：三态主题、密码显隐、底部提示固定槽、登录框三档宽度
 * 360/400/420、矮视口压缩，以及 data-slot 验收槽位。
 * 票 198：提示收敛为顶部单槽位（绝对定位叠在登录卡片上方、不占布局流，
 * 任何时刻最多一条，优先级：登录错误 > 会话失效），默认口令提示与它的
 * 前端调用层一并移除（后端接口保留）。
 * 票 200：介绍面跟随主题——取色走面板语义 token（index.css 的 --login-aside-*，
 * 浅色与深色各自成面；文字用面板专属前景三档 text-login-aside-*，不套全站 --text-*），
 * 本文件不再有固定色值、字号与阴影裸值（宽度类按票面保留）。
 */
export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const next = safeNext(location.search);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const shortViewport = useShortViewport();

  // 票 66：登录状态来自启动接口（未登录返回 null），登录页不再单独探测 auth/me。
  const bootstrap = useBootstrap();
  const searchParams = new URLSearchParams(location.search);
  // 票 145：会话失效被壳层送回来时带 session=expired，登录页说清原因（票 150 接手细化文案）。
  const sessionExpired = searchParams.get("session") === "expired";
  const oidcError = oidcErrorMessage(searchParams.get("oidc_error"));
  // 票 198：单槽位优先级——登录错误压过 OIDC 回调错误，再压过会话失效；无提示时槽位不渲染（零占位）。
  const noticeText = error ?? oidcError ?? (sessionExpired ? sessionEndedMessage() : null);
  const noticeTone: "danger" | "warning" | null =
    error !== null || oidcError !== null ? "danger" : sessionExpired ? "warning" : null;

  if (bootstrap.data) return <Navigate to={next} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (username.trim() === "" || password === "") {
      setError("请输入用户名和密码。");
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await loginAdmin(username.trim(), password);
    if (outcome.kind === "error") {
      setBusy(false);
      setError(outcome.message);
      // 错误文案由顶部单槽位承载（票 198，不推动表单布局）；详情仍进通知中心去重。
      pushErrorNotificationOnce({
        title: "登录失败",
        description: outcome.message,
        dedupeKey: "login|" + outcome.message,
      });
      return;
    }
    // 登录页显式选择过主题：先写入服务端用户偏好，再让启动接口重取，
    // 否则服务端的旧主题（如 system 在 OS 深色下解析成深色）会覆盖刚选的浅色。
    const pendingTheme = readPendingTheme();
    if (pendingTheme !== null) {
      try {
        const saved = await savePreferences({ theme: pendingTheme });
        if (saved.theme !== pendingTheme) publishTheme(saved.theme);
        clearPendingTheme();
      } catch (error) {
        // 登录不因偏好保存失败而失败：本机主题已生效，保留 pending 标记供下次登录重试。
        toast.error("主题已在本机生效，但保存到用户设置失败", {
          description: error instanceof Error ? error.message : String(error),
        });
      }
    }
    setBusy(false);
    // 会话已建立：让启动接口重取（身份/权限/主题/运行态一次到位），守卫再放行。
    void queryClient.invalidateQueries({ queryKey: BOOTSTRAP_QUERY_KEY });
    toast.success("登录成功", { description: "已进入控制台，正在打开首页" });
    navigate(next, { replace: true });
  }

  return (
    <div
      data-slot="login-root"
      className="login-gradient relative flex min-h-full flex-col overflow-hidden"
    >
      <ThemeSwitcher />
      <div className="relative flex min-h-full w-full flex-1">
        {/* 票 200：介绍面跟随主题——login-aside-face 的面板 token 浅色与深色各自成面，
            文字用面板专属前景三档（title / muted / faint，按最坏叠加底色校过对比度），
            构图与文字内容不变。 */}
        <aside
          data-slot="login-aside"
          className="login-aside-face relative hidden min-h-full w-[56%] shrink-0 flex-col justify-between overflow-hidden px-12 py-10 text-login-aside-title lg:flex xl:px-16"
        >
          <div
            aria-hidden="true"
            className="login-aside-grid pointer-events-none absolute inset-0"
          />
          <div className="relative z-[var(--z-sticky)] flex h-full flex-col justify-between pr-8">
            <div className="flex items-center gap-3">
              <img
                src="/logo-v10-contrast.svg"
                alt=""
                aria-hidden="true"
                className="h-10 w-10 shrink-0 opacity-90 dark:brightness-0 dark:invert"
              />
              <div className="leading-tight">
                <p className="text-sm font-semibold tracking-tight text-login-aside-title">驭流</p>
                <p className="text-2xs font-medium uppercase tracking-[0.12em] text-login-aside-muted">
                  Slipstream
                </p>
              </div>
            </div>

            <div className="my-10">
              <p className="text-2xs font-medium uppercase tracking-[0.16em] text-login-aside-faint">
                模型接口网关
              </p>
              <h1 className="mt-3 max-w-lg text-3xl font-semibold tracking-tight text-login-aside-title xl:text-4xl">
                把每一次调用，
                <br />
                送进正确的通道。
              </h1>
              <p className="mt-4 max-w-md text-sm leading-6 text-login-aside-muted">
                从公开模型到上游渠道，再到真实后端模型：路由、重试、观测和计费，在同一条链路里完成。
              </p>

              <ul className="mt-8 space-y-4">
                {CAPABILITIES.map(([number, title, description]) => (
                  <li key={number} className="flex gap-3">
                    <span className="mt-0.5 font-mono text-2xs text-login-aside-faint">{number}</span>
                    <div>
                      <p className="text-sm font-medium text-login-aside-title">{title}</p>
                      <p className="mt-0.5 text-2xs leading-5 text-login-aside-muted">{description}</p>
                    </div>
                  </li>
                ))}
              </ul>

              <RouteSignal />
            </div>

            <p className="font-mono text-2xs text-login-aside-faint">SLIPSTREAM · ROUTE CONTROL</p>
          </div>
        </aside>

        <main className="relative flex min-h-full min-w-0 flex-1 items-center justify-center bg-transparent px-5 py-10 sm:px-8 lg:border-l lg:border-border lg:bg-bg lg:px-12">
          {/* 票 198：顶部单槽位。绝对定位叠在登录卡片上方，不占布局流；定位祖先是
              main（登录页已有的相对定位容器）。出现与消失不做动画（规范 16.2 不动画
              top/left；登录页按设计登记是静态页，界面门禁禁止动效类）。
              不挂 login-landscape-hide——横屏矮视口下登录错误必须可见。 */}
          {noticeTone ? (
            <div
              data-slot="login-notice"
              data-tone={noticeTone}
              aria-live="polite"
              className={cn(
                "absolute inset-x-0 z-[var(--z-topbar)] flex justify-center",
                // 矮视口里表单上移到标题 y=60：提示收到顶部左侧（避开右上主题切换器），
                // 紧凑排版压到标题上方；仍绝对定位，出现前后表单零位移（票 198）。
                shortViewport
                  ? "top-0 pl-5 pr-32 sm:pl-8 lg:pl-12 lg:pr-36"
                  : "top-16 px-5 sm:px-8 lg:px-12",
              )}
            >
              <div
                data-slot={noticeTone === "warning" ? "login-session-ended" : undefined}
                className={cn(
                  "flex items-start rounded-control border sm:max-w-md",
                  shortViewport
                    ? "mr-1.5 min-w-0 flex-1 gap-2 px-2 py-1"
                    : "w-full gap-2.5 px-3.5 py-2.5",
                  TONE_ALERT[noticeTone],
                )}
              >
                {noticeTone === "danger" ? (
                  <AlertCircle
                    aria-hidden="true"
                    className={cn("shrink-0", shortViewport ? "mt-0.5 size-3.5" : "mt-1 size-4")}
                  />
                ) : (
                  <TriangleAlert
                    aria-hidden="true"
                    className={cn("shrink-0", shortViewport ? "mt-0.5 size-3.5" : "mt-1 size-4")}
                  />
                )}
                <p
                  className={
                    shortViewport
                      ? "min-w-0 break-words text-2xs leading-tight"
                      : "text-sm leading-6"
                  }
                >
                  {noticeText}
                </p>
              </div>
            </div>
          ) : null}
          <section className="mx-auto w-full min-w-0 max-w-[360px] md:max-w-[400px] 2xl:max-w-[420px]">
            <div className="login-landscape-hide mb-6 flex items-center gap-3 lg:hidden">
              <img
                src="/logo-v10-contrast.svg"
                alt=""
                aria-hidden="true"
                className="h-10 w-10 shrink-0"
              />
              <div className="leading-tight">
                <p className="text-sm font-semibold tracking-tight text-title">驭流</p>
                <p className="text-2xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                  Slipstream
                </p>
              </div>
            </div>
            <p className="login-landscape-hide mb-3 text-2xs text-faint lg:hidden">
              大模型请求路由控制台
            </p>
            {bootstrap.isError ? (
              <div data-slot="login-bootstrap-error" className="mt-2">
                <BootstrapError
                  title="后端暂时不可用"
                  description="启动接口没有响应，无法确认你的登录状态。后端恢复后点重试即可继续，不需要重新输入密码。"
                  onRetry={() => {
                    void bootstrap.refetch();
                  }}
                  retrying={bootstrap.isFetching}
                />
              </div>
            ) : (
              <>
            <form onSubmit={submit}>
              <div data-slot="login-card">
                <h1 className="text-h1 font-semibold tracking-tight text-title">登录</h1>
                <p className="mt-1 text-sm text-faint">使用管理用户账号进入控制台。</p>
                <div className="mt-5 space-y-3">
                  {/* 票 201：字段标签与控件走表单原语（规范 4.1 / 12 / 7.9），间距归 Field
                      的档位，调用点不拼类名覆盖。两个字段的 id 被 10 个验收与门禁脚本当作
                      选择器，必须原样保留；显式 htmlFor 让标签指向输入框本身——密码框的
                      唯一子元素是显隐按钮的外层包裹元素，不指定会被原语指到包裹上。
                      登录错误仍由顶部单槽位承载（票 198），不用原语的字段级错误。 */}
                  <Field label="用户名" htmlFor="login-username">
                    <Input
                      id="login-username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      autoComplete="username"
                      autoFocus
                      aria-invalid={Boolean(error)}
                      className={error ? "border-danger focus-visible:border-danger" : undefined}
                    />
                  </Field>
                  <Field label="密码" htmlFor="login-password">
                    <div className="relative">
                      <Input
                        id="login-password"
                        type={showPassword ? "text" : "password"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        autoComplete="current-password"
                        aria-invalid={Boolean(error)}
                        className={cn(
                          "pr-11",
                          error && "border-danger focus-visible:border-danger",
                        )}
                      />
                      <IconButton
                        data-slot="login-password-toggle"
                        aria-label={showPassword ? "隐藏密码" : "显示密码"}
                        aria-pressed={showPassword}
                        title={showPassword ? "隐藏密码" : "显示密码"}
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute inset-y-0 right-0 h-auto w-11 text-muted-foreground hover:bg-transparent active:bg-transparent"
                      >
                        {showPassword ? (
                          <EyeOff aria-hidden="true"  />
                        ) : (
                          <Eye aria-hidden="true"  />
                        )}
                      </IconButton>
                    </div>
                  </Field>
                  {/* 票 198：表单内不再有错误容器——错误文字由顶部单槽位承载，无提示零占位。
                      票 200：主按钮的承托阴影收进三档（规范 5.3，原任意值阴影随本票移除）。 */}
                  <div className="rounded-control shadow-lg">
                    <Button type="submit" className="w-full" disabled={busy}>
                      {busy ? "登录中…" : "登录"}
                    </Button>
                  </div>
                </div>
              </div>
            </form>
            <OidcLoginEntry />
            <p
              data-slot="login-session-policy"
              className="mt-3 text-center text-2xs leading-5 text-faint"
            >
              {SINGLE_SESSION_POLICY}
            </p>
            <p
              data-slot="login-hint"
              title={LOGIN_HINT}
              className="mt-4 h-5 truncate text-center text-2xs text-faint"
            >
              {LOGIN_HINT}
            </p>
              </>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}
