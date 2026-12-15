import { Alert } from "@/components/ui/alert";

/**
 * 登录页的默认口令提示（W16 票 150，规范 10.1 与 UI-DESIGN-SPEC 20.5）。
 *
 * 这一句出现在还没登录的页面上，所以只说事实与下一步，不写口令值：写出来
 * 等于把登录方式交给任何打开页面的人。判定来自 GET /api/v1/auth/login-notice。
 *
 * 矮视口（≤480px 高）隐藏：登录页横屏下提交按钮必须免滚可见可点（user story 33），
 * 这块提示会把按钮顶出视口。隐藏的是提示，不是判定——登录后仍在个人资料里提醒。
 */
export const DEFAULT_PASSWORD_NOTICE =
  "管理员账号仍在使用默认口令，任何能打开这个页面的人都能直接登录。请登录后在「用户设置 › 个人资料」里改掉。";

export function LoginNotice({ defaultPassword }: { defaultPassword: boolean | null }) {
  if (defaultPassword !== true) return null;
  return (
    // login-landscape-hide：667×375 横屏下这块提示会把提交按钮顶出视口（票 150 的
    // 增量），与页头装饰行同一档处理——矮视口隐藏，默认口令在登录后仍会提醒。
    <Alert variant="warning" className="login-landscape-hide mb-4" data-slot="login-default-password">
      <span className="block text-sm leading-6">{DEFAULT_PASSWORD_NOTICE}</span>
    </Alert>
  );
}
