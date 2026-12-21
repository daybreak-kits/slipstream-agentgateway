import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { AlertCircle, ArrowRight, Eye, EyeOff, Monitor, Moon, Sun, TriangleAlert } from "lucide-react";
import { toast } from "@/lib/notify";
import { pushErrorNotificationOnce } from "@/lib/notification-store";
import { useTheme, type Theme } from "@/lib/theme";

import { BootstrapError } from "@/components/auth/bootstrap-error";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { loginAdmin } from "@/lib/auth";
import { BOOTSTRAP_QUERY_KEY, useBootstrap } from "@/lib/bootstrap";
import { TONE_ALERT } from "@/lib/semantic-tone";
import { SINGLE_SESSION_POLICY, sessionEndedMessage } from "@/lib/session-expired";
import { cn } from "@/lib/utils";

/** 只接受站内绝对路径，避免 ?next=//evil 造成开放重定向。 */
function safeNext(search: string): string {
  const raw = new URLSearchParams(search).get("next") ?? "/";
  return raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";
}

/** 底部提示固定文案：预留固定高度单行省略，hover 用 title 看全文（user story 53）。 */
const LOGIN_HINT =
  "会话有效期 7 天（固定，不随操作续期），退出登录后立即失效。遇到问题请联系管理员或查阅部署文档。";

/**
 * 登录页三态主题：与顶栏 / 用户设置共用同一份 useTheme 状态与持久化
 * （全站主题 key，反闪烁脚本同源），不另起存储（user story 51）。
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
      className="absolute right-4 top-4 z-20 flex items-center gap-1 rounded-control border border-border bg-surface/85 p-1 backdrop-blur-sm sm:right-6 sm:top-6"
    >
      {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
        <IconButton
          key={value}
          variant="ghost"
          size="sm"
          aria-label={label}
          aria-pressed={theme === value}
          title={label}
          onClick={() => setTheme(value)}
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
 */
function RouteSignal() {
  const upstreams = ["OpenAI", "Anthropic", "自建通道"];
  return (
    <div
      aria-hidden="true"
      className="mt-9 max-w-[30rem] rounded-xl border border-white/10 bg-white/[0.045] p-4"
    >
      <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-[0.16em] text-white/45">
        <span>Request in</span>
        <span>Route · retry · meter</span>
        <span>Upstreams</span>
      </div>
      <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
        <div className="rounded-lg border border-white/15 bg-white/[0.06] px-3 py-2.5">
          <p className="text-2xs text-white/50">调用入口</p>
          <p className="mt-1 text-sm font-medium text-white">公开模型</p>
        </div>
        <div className="flex flex-col items-center gap-1 text-white/35">
          <ArrowRight className="size-3.5" />
          <ArrowRight className="size-3.5" />
        </div>
        <div className="space-y-1.5">
          {upstreams.map((name, index) => (
            <div
              key={name}
              className="flex items-center gap-2 rounded-lg border border-white/15 bg-white/[0.06] px-3 py-1.5"
            >
              <span className="size-1.5 rounded-full bg-[#a5b4fc]" />
              <span className="flex-1 text-2xs text-white/75">{name}</span>
              <span className="font-mono text-[10px] text-white/35">0{index + 1}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="mt-4 flex items-center gap-3 border-t border-white/10 pt-3">
        <span className="size-1.5 rounded-full bg-[#5eead4]" />
        <span className="text-2xs text-white/55">故障转移</span>
        <span className="size-1 rounded-full bg-white/25" />
        <span className="text-2xs text-white/55">健康驱逐</span>
        <span className="size-1 rounded-full bg-white/25" />
        <span className="text-2xs text-white/55">用量入账</span>
      </div>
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

  // 票 66：登录状态来自启动接口（未登录返回 null），登录页不再单独探测 auth/me。
  const bootstrap = useBootstrap();
  // 票 145：会话失效被壳层送回来时带 session=expired，登录页说清原因（票 150 接手细化文案）。
  const sessionExpired = new URLSearchParams(location.search).get("session") === "expired";
  // 票 198：单槽位优先级——登录错误压过会话失效，无提示时槽位不渲染（零占位）。
  const noticeTone: "danger" | "warning" | null =
    error !== null ? "danger" : sessionExpired ? "warning" : null;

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
    setBusy(false);
    if (outcome.kind === "error") {
      setError(outcome.message);
      // 错误文案由顶部单槽位承载（票 198，不推动表单布局）；详情仍进通知中心去重。
      pushErrorNotificationOnce({
        title: "登录失败",
        description: outcome.message,
        dedupeKey: "login|" + outcome.message,
      });
      return;
    }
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
        <aside
          className="relative hidden min-h-full w-[56%] shrink-0 flex-col justify-between overflow-hidden px-12 py-10 text-white lg:flex xl:px-16"
          style={{
            background:
              "radial-gradient(60% 55% at 20% 18%, rgba(255,255,255,.16), transparent 70%), radial-gradient(45% 60% at 85% 80%, rgba(129,140,248,.25), transparent 70%), linear-gradient(155deg, #4f46e5 0%, #3730a3 55%, #1e1b4b 100%)",
          }}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-[0.12]"
            style={{
              backgroundImage:
                "linear-gradient(rgba(255,255,255,.45) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.45) 1px, transparent 1px)",
              backgroundSize: "32px 32px",
            }}
          />
          <div className="relative z-10 flex h-full flex-col justify-between pr-8">
            <div className="flex items-center gap-3">
              <img
                src="/logo-v10-contrast.svg"
                alt=""
                aria-hidden="true"
                className="h-10 w-10 shrink-0 opacity-90 brightness-0 invert"
              />
              <div className="leading-tight">
                <p className="text-sm font-semibold tracking-tight text-white">驭流</p>
                <p className="text-2xs font-medium uppercase tracking-[0.12em] text-white/70">
                  Slipstream
                </p>
              </div>
            </div>

            <div className="my-10">
              <p className="text-2xs font-medium uppercase tracking-[0.16em] text-white/65">
                模型接口网关
              </p>
              <h1 className="mt-3 max-w-lg text-3xl font-semibold tracking-tight text-white xl:text-4xl">
                把每一次调用，
                <br />
                送进正确的通道。
              </h1>
              <p className="mt-4 max-w-md text-sm leading-6 text-white/75">
                从公开模型到上游渠道，再到真实后端模型：路由、重试、观测和计费，在同一条链路里完成。
              </p>

              <ul className="mt-8 space-y-4">
                {CAPABILITIES.map(([number, title, description]) => (
                  <li key={number} className="flex gap-3">
                    <span className="mt-0.5 font-mono text-2xs text-white/60">{number}</span>
                    <div>
                      <p className="text-sm font-medium text-white">{title}</p>
                      <p className="mt-0.5 text-2xs leading-5 text-white/70">{description}</p>
                    </div>
                  </li>
                ))}
              </ul>

              <RouteSignal />
            </div>

            <p className="font-mono text-2xs text-white/50">SLIPSTREAM · ROUTE CONTROL</p>
          </div>
        </aside>

        <main
          className="relative flex min-h-full min-w-0 flex-1 items-center justify-center bg-transparent px-5 py-10 sm:px-8 lg:bg-bg lg:px-12"
          style={{ boxShadow: "-30px 0 60px -36px rgba(0,0,0,.65)" }}
        >
          {/* 票 198：顶部单槽位。绝对定位叠在登录卡片上方，不占布局流；定位祖先是
              main（登录页已有的相对定位容器）。出现与消失不做动画（规范 16.2 不动画
              top/left；登录页按设计登记是静态页，界面门禁禁止动效类）。
              不挂 login-landscape-hide——横屏矮视口下登录错误必须可见。 */}
          {noticeTone ? (
            <div
              data-slot="login-notice"
              aria-live="polite"
              className="absolute inset-x-0 top-16 z-30 flex justify-center px-5 sm:px-8 lg:px-12"
            >
              <div
                data-slot={noticeTone === "warning" ? "login-session-ended" : undefined}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-control border px-3.5 py-2.5 sm:max-w-md",
                  TONE_ALERT[noticeTone],
                )}
              >
                {noticeTone === "danger" ? (
                  <AlertCircle aria-hidden="true" className="mt-1 size-4 shrink-0" />
                ) : (
                  <TriangleAlert aria-hidden="true" className="mt-1 size-4 shrink-0" />
                )}
                <p className="text-sm leading-6">
                  {noticeTone === "danger" ? error : sessionEndedMessage()}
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
                  <div className="space-y-1">
                    <Label htmlFor="login-username">用户名</Label>
                    <Input
                      id="login-username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      autoComplete="username"
                      autoFocus
                      aria-invalid={Boolean(error)}
                      className={error ? "border-danger focus-visible:border-danger" : undefined}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="login-password">密码</Label>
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
                  </div>
                  {/* 票 198：表单内不再有错误容器——错误文字由顶部单槽位承载，无提示零占位。 */}
                  <div className="rounded-control shadow-[0_20px_40px_-8px_rgba(15,23,42,.38)]">
                    <Button type="submit" className="w-full" disabled={busy}>
                      {busy ? "登录中…" : "登录"}
                    </Button>
                  </div>
                </div>
              </div>
            </form>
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
