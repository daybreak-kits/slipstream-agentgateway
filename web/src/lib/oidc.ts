import type { OidcSettingsIn, OidcSettingsOut, OidcTestIn } from "@/generated/contract";

/** OIDC 查询键：设置页、登录页与个人绑定页各自读写自己的那一份缓存。 */
export const OIDC_STATUS_QUERY_KEY = ["auth", "oidc", "status"] as const;
export const OIDC_SETTINGS_QUERY_KEY = ["settings", "oidc"] as const;
export const OIDC_BINDINGS_QUERY_KEY = ["auth", "oidc", "bindings"] as const;

/** 登录入口是浏览器顶层导航，必须走与普通 API 请求相同的 base URL 约定。 */
export const OIDC_LOGIN_PATH = "/api/v1/auth/oidc/login";

export function oidcLoginUrl(baseUrl: string): string {
  return baseUrl + OIDC_LOGIN_PATH;
}

export type OidcFlowMode = "login" | "bind";

/** 后端回调可能带回的全部错误码（只用于前端中文映射，不作为安全校验）。 */
export const OIDC_CALLBACK_ERROR_CODES = [
  "not_bound",
  "access_denied",
  "state_mismatch",
  "state_invalid",
  "state_used",
  "state_expired",
  "disabled",
  "config_changed",
  "issuer_mismatch",
  "not_configured",
  "provider_unreachable",
  "provider_error",
  "token_exchange_failed",
  "invalid_id_token",
  "account_unavailable",
  "oidc_failed",
  "missing_code",
  "session_mismatch",
  "already_bound",
] as const;

export type OidcCallbackErrorCode = (typeof OIDC_CALLBACK_ERROR_CODES)[number];

const OIDC_UNKNOWN_ERROR_MESSAGES: Record<OidcFlowMode, string> = {
  login:
    "Casdoor 登录未完成：单点登录返回了未知错误。请重新发起；若仍失败，请联系管理员查看服务端日志。",
  bind: "Casdoor 绑定未完成：单点登录返回了未知错误。请重新发起；若仍失败，请联系管理员查看服务端日志。",
};

const OIDC_ERROR_MESSAGES: Record<
  OidcCallbackErrorCode,
  Record<OidcFlowMode, string>
> = {
  not_bound: {
    login:
      "Casdoor 登录未完成：这个 Casdoor 账号还没有绑定驭流用户。请先用本地账号和密码登录，再到「用户设置 → 个人资料」绑定 Casdoor 账号。",
    bind: "Casdoor 绑定未完成：没有找到可绑定的驭流账号。请确认当前登录账号有效后重新发起绑定；若仍失败请联系管理员。",
  },
  access_denied: {
    login:
      "Casdoor 登录未完成：你在 Casdoor 取消了授权或拒绝访问。需要登录时请重新发起，并在 Casdoor 页面同意授权。",
    bind: "Casdoor 绑定未完成：你在 Casdoor 取消了授权或拒绝访问。需要绑定时请重新发起，并在 Casdoor 页面同意授权。",
  },
  state_mismatch: {
    login:
      "Casdoor 登录未完成：本次回调与当前浏览器发起的登录请求不匹配，常见原因是换了窗口或浏览器拦截了 Cookie。请在本页重新发起登录，并确认允许本站 Cookie。",
    bind: "Casdoor 绑定未完成：本次回调与当前浏览器发起的绑定请求不匹配，常见原因是换了窗口或浏览器拦截了 Cookie。请回到个人资料重新发起绑定，并确认允许本站 Cookie。",
  },
  state_invalid: {
    login:
      "Casdoor 登录未完成：登录请求不存在或已失效。请重新发起 Casdoor 登录；若仍失败请联系管理员检查回调地址配置。",
    bind: "Casdoor 绑定未完成：绑定请求不存在或已失效。请重新发起绑定；若仍失败请联系管理员检查回调地址配置。",
  },
  state_used: {
    login:
      "Casdoor 登录未完成：这次回调已经处理过，不能重复使用。请重新发起 Casdoor 登录。",
    bind: "Casdoor 绑定未完成：这次回调已经处理过，不能重复使用。请重新发起绑定。",
  },
  state_expired: {
    login: "Casdoor 登录未完成：本次登录请求已过期。请重新发起 Casdoor 登录。",
    bind: "Casdoor 绑定未完成：本次绑定请求已过期。请重新发起绑定。",
  },
  disabled: {
    login:
      "Casdoor 登录未完成：管理员尚未启用单点登录。请使用本地账号和密码登录，或联系管理员在运营设置中启用。",
    bind: "Casdoor 绑定未完成：管理员尚未启用单点登录。请联系管理员在运营设置中启用后，再回到个人资料发起绑定。",
  },
  config_changed: {
    login:
      "Casdoor 登录未完成：管理员刚刚修改了单点登录配置，本次请求已失效。请重新发起 Casdoor 登录。",
    bind: "Casdoor 绑定未完成：管理员刚刚修改了单点登录配置，本次请求已失效。请回到个人资料重新发起绑定。",
  },
  issuer_mismatch: {
    login:
      "Casdoor 登录未完成：身份提供方的 Issuer 与已保存配置不一致。请联系管理员在运营设置重新执行「拉取信息并测试」并保存配置后再试。",
    bind: "Casdoor 绑定未完成：身份提供方的 Issuer 与已保存配置不一致。请联系管理员在运营设置重新执行「拉取信息并测试」并保存配置后再试。",
  },
  not_configured: {
    login:
      "Casdoor 登录未完成：单点登录配置不完整。请联系管理员在运营设置补全 Issuer URL、Client ID 与 Client Secret，测试通过并保存后再试。",
    bind: "Casdoor 绑定未完成：单点登录配置不完整。请联系管理员在运营设置补全 Issuer URL、Client ID 与 Client Secret，测试通过并保存后再试。",
  },
  provider_unreachable: {
    login:
      "Casdoor 登录未完成：无法连接 Casdoor 服务。请稍后重新发起；若一直失败，请联系管理员检查身份提供方地址与网络。",
    bind: "Casdoor 绑定未完成：无法连接 Casdoor 服务。请稍后重新发起；若一直失败，请联系管理员检查身份提供方地址与网络。",
  },
  provider_error: {
    login:
      "Casdoor 登录未完成：Casdoor 返回了错误响应。请稍后重新发起；若一直失败，请联系管理员查看身份提供方日志与 OIDC 配置。",
    bind: "Casdoor 绑定未完成：Casdoor 返回了错误响应。请稍后重新发起；若一直失败，请联系管理员查看身份提供方日志与 OIDC 配置。",
  },
  token_exchange_failed: {
    login:
      "Casdoor 登录未完成：驭流未能用授权码换取登录凭证。请重新发起；若仍失败，请联系管理员核对 Client ID、Client Secret 与回调地址。",
    bind: "Casdoor 绑定未完成：驭流未能用授权码换取登录凭证。请重新发起；若仍失败，请联系管理员核对 Client ID、Client Secret 与回调地址。",
  },
  invalid_id_token: {
    login:
      "Casdoor 登录未完成：Casdoor 返回的身份凭证未通过校验。请联系管理员核对 Client ID、Issuer 与 Casdoor 的签名配置。",
    bind: "Casdoor 绑定未完成：Casdoor 返回的身份凭证未通过校验。请联系管理员核对 Client ID、Issuer 与 Casdoor 的签名配置。",
  },
  account_unavailable: {
    login:
      "Casdoor 登录未完成：绑定的驭流账号不存在或已停用。请联系管理员确认账号状态。",
    bind: "Casdoor 绑定未完成：当前驭流账号不可用。请联系管理员确认账号状态后再试。",
  },
  oidc_failed: {
    login:
      "Casdoor 登录未完成：单点登录流程出现未知错误。请重新发起；若仍失败，请联系管理员查看服务端日志。",
    bind: "Casdoor 绑定未完成：单点登录流程出现未知错误。请重新发起；若仍失败，请联系管理员查看服务端日志。",
  },
  missing_code: {
    login:
      "Casdoor 登录未完成：Casdoor 回调缺少授权码。请重新发起 Casdoor 登录；若仍失败请联系管理员检查 Casdoor 应用的回调地址。",
    bind: "Casdoor 绑定未完成：Casdoor 回调缺少授权码。请重新发起绑定；若仍失败请联系管理员检查 Casdoor 应用的回调地址。",
  },
  session_mismatch: {
    login:
      "Casdoor 登录未完成：回调时的登录会话与发起时不一致。请重新登录后再试；若浏览器禁用了 Cookie，请允许本站 Cookie 后重试。",
    bind: "Casdoor 绑定未完成：绑定请求与当前登录会话不一致。请重新登录后再试；登录后请回到个人资料重新发起绑定。",
  },
  already_bound: {
    login:
      "Casdoor 登录未完成：该 Casdoor 账号已绑定其他驭流用户，请联系管理员核对归属后再试。",
    bind: "该 Casdoor 账号已绑定其他驭流用户，请联系管理员核对归属，不要重复绑定该账号。",
  },
};

/** 回调错误码 → 中文可操作说明；空值返回 null，未知码使用通用兜底，绝不把原始码展示给用户。 */
export function oidcErrorMessage(
  code: string | null | undefined,
  mode: OidcFlowMode = "login",
): string | null {
  if (code === null || code === undefined) return null;
  const normalized = code.trim();
  if (normalized === "") return null;
  if ((OIDC_CALLBACK_ERROR_CODES as readonly string[]).includes(normalized)) {
    return OIDC_ERROR_MESSAGES[normalized as OidcCallbackErrorCode][mode];
  }
  return OIDC_UNKNOWN_ERROR_MESSAGES[mode];
}

export interface OidcBindCallbackNoticeData {
  tone: "success" | "danger";
  title: string;
  description: string;
}

/** 个人设置读取绑定回调参数：错误优先于成功；没有回调参数时返回 null。 */
export function oidcBindCallbackNotice(search: string): OidcBindCallbackNoticeData | null {
  const params = new URLSearchParams(search);
  const errorText = oidcErrorMessage(params.get("oidc_error"), "bind");
  if (errorText !== null) {
    return { tone: "danger", title: "Casdoor 绑定没有完成", description: errorText };
  }
  if (params.get("oidc") === "bound") {
    return {
      tone: "success",
      title: "Casdoor 账号已绑定",
      description:
        "当前驭流账号已绑定 Casdoor；以后可在登录页点「使用 Casdoor 登录」。下方列表已更新。",
    };
  }
  return null;
}

/** OIDC 运营设置草稿；clientSecret 永远是本地输入，不从 GET 回填。 */
export interface OidcDraft {
  enabled: boolean;
  issuer: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
}

export function oidcDraftFromSettings(settings: OidcSettingsOut): OidcDraft {
  return {
    enabled: settings.enabled,
    issuer: settings.issuer,
    clientId: settings.client_id,
    clientSecret: "",
    scopes: settings.scopes,
  };
}

/**
 * 测试指纹只覆盖影响 OIDC 配置的四个字段：开关本身不需要重新测试。
 * 空白 Client Secret 表示沿用已保存密钥，和填写了新密钥是两种不同草稿。
 */
export function oidcDraftSignature(draft: OidcDraft): string {
  const secret = draft.clientSecret.trim() === "" ? "" : draft.clientSecret;
  return JSON.stringify([draft.issuer, draft.clientId, draft.scopes, secret]);
}

export function oidcTestBodyFromDraft(draft: OidcDraft): OidcTestIn {
  const body: OidcTestIn = {
    issuer: draft.issuer.trim(),
    client_id: draft.clientId.trim(),
    scopes: draft.scopes.trim(),
  };
  if (draft.clientSecret.trim() !== "") body.client_secret = draft.clientSecret;
  return body;
}

export function oidcSaveBodyFromDraft(draft: OidcDraft): OidcSettingsIn {
  return { ...oidcTestBodyFromDraft(draft), enabled: draft.enabled };
}

/** 运行配置是否仍为空白：保留表单，让运营可以直接开始第一次配置。 */
export function oidcIsUnconfigured(settings: OidcSettingsOut): boolean {
  return (
    settings.issuer.trim() === "" &&
    settings.client_id.trim() === "" &&
    !settings.has_client_secret &&
    !settings.enabled
  );
}

export interface OidcSaveGateInput {
  canWrite: boolean;
  dirty: boolean;
  draftEnabled: boolean;
  testedMatches: boolean;
  busy?: boolean;
}

/** 保存被拦下的原因；返回 null 表示权限与启用门禁均通过（仍需 dirty 才真正提交）。 */
export function oidcSaveBlockReason(input: OidcSaveGateInput): string | null {
  if (!input.canWrite) {
    return "只读账号（缺少 settings:write）：可以查看单点登录配置，但不能修改、测试或保存；需要变更请联系管理员开通权限。";
  }
  if (input.busy) return "正在处理当前操作，请等待完成后再保存。";
  if (input.draftEnabled && !input.testedMatches) {
    return "当前草稿已打开启用，但还没有通过测试。请先点「拉取信息并测试」，或关闭启用开关后再保存。";
  }
  return null;
}

export interface OidcSwitchState {
  disabled: boolean;
  reason: string;
}

export function oidcSwitchState(input: {
  canWrite: boolean;
  draftEnabled: boolean;
  testedMatches: boolean;
  busy?: boolean;
}): OidcSwitchState {
  if (!input.canWrite) {
    return {
      disabled: true,
      reason: "只读账号（缺少 settings:write）：不能修改单点登录启用状态。",
    };
  }
  if (input.busy) {
    return { disabled: true, reason: "正在处理当前操作，请等待完成后再切换启用状态。" };
  }
  if (!input.testedMatches) {
    if (input.draftEnabled) {
      return {
        disabled: false,
        reason:
          "当前草稿尚未通过测试，不能保存为启用状态；请重新点「拉取信息并测试」，或关闭开关后保存为停用状态。",
      };
    }
    return {
      disabled: true,
      reason: "启用前必须先用当前草稿通过「拉取信息并测试」，通过后才能打开启用开关。",
    };
  }
  return {
    disabled: false,
    reason: input.draftEnabled
      ? "当前草稿已通过测试；保存后单点登录保持启用，登录页会显示 Casdoor 登录入口。"
      : "当前草稿已通过测试；可以打开启用开关，保存后登录页会显示 Casdoor 登录入口。",
  };
}

export interface OidcBindActionState {
  label: string;
  loadingLabel: string;
  disabled: boolean;
  disabledReason: string | null;
}

export function oidcBindActionState(input: {
  providerEnabled: boolean;
  hasBindings: boolean;
  pending: boolean;
}): OidcBindActionState {
  const label = input.hasBindings ? "绑定其他账号" : "绑定 Casdoor 账号";
  if (!input.providerEnabled) {
    return {
      label,
      loadingLabel: "正在跳转…",
      disabled: true,
      disabledReason:
        "管理员尚未启用单点登录（Casdoor / OIDC），暂时不能发起绑定；已有绑定会保留，请联系管理员在运营设置中启用。",
    };
  }
  return {
    label,
    loadingLabel: "正在跳转…",
    disabled: input.pending,
    disabledReason: null,
  };
}
