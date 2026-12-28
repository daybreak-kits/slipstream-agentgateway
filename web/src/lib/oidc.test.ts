import { describe, expect, it } from "vitest";

import type { OidcSettingsOut } from "@/generated/contract";

import {
  OIDC_CALLBACK_ERROR_CODES,
  oidcBindActionState,
  oidcBindCallbackNotice,
  oidcDraftFromSettings,
  oidcDraftSignature,
  oidcErrorMessage,
  oidcIsUnconfigured,
  oidcLoginUrl,
  oidcSaveBlockReason,
  oidcSaveBodyFromDraft,
  oidcSwitchState,
  oidcTestBodyFromDraft,
  type OidcDraft,
} from "./oidc";

const SETTINGS: OidcSettingsOut = {
  enabled: false,
  issuer: "https://idp.example.com",
  client_id: "slipstream-console",
  has_client_secret: true,
  scopes: "openid profile email",
  redirect_uri: "https://console.example.com/api/v1/auth/oidc/callback",
  tested: false,
  test_ok: false,
  tested_at_ms: null,
  test_error: "",
  metadata: null,
  updated_at_ms: null,
};

const DRAFT: OidcDraft = {
  enabled: false,
  issuer: "https://idp.example.com",
  clientId: "slipstream-console",
  clientSecret: "",
  scopes: "openid profile email",
};

describe("OIDC 回调错误映射", () => {
  it("覆盖后端全部错误码，两种流程都给出中文说明且不回显原始错误码", () => {
    for (const code of OIDC_CALLBACK_ERROR_CODES) {
      for (const mode of ["login", "bind"] as const) {
        const message = oidcErrorMessage(code, mode);
        expect(message, code + "/" + mode).not.toBeNull();
        expect(message, code + "/" + mode).toMatch(/[\u4e00-\u9fff]/);
        expect(message, code + "/" + mode).not.toContain(code);
      }
    }
  });

  it("空值不显示提示，未知错误码用中文兜底", () => {
    expect(oidcErrorMessage(null)).toBeNull();
    expect(oidcErrorMessage(undefined, "bind")).toBeNull();
    expect(oidcErrorMessage("   ")).toBeNull();
    expect(oidcErrorMessage("something_new", "login")).toContain("未知错误");
    expect(oidcErrorMessage("something_new", "bind")).toContain("绑定未完成");
  });

  it("按任务约定给出可操作的特定文案", () => {
    expect(oidcErrorMessage("already_bound", "bind")).toContain(
      "该身份提供方账号已绑定其他驭流用户，请联系管理员",
    );
    expect(oidcErrorMessage("already_bound", "bind")).not.toContain("解除");
    expect(oidcErrorMessage("already_bound", "bind")).toContain("核对归属");
    expect(oidcErrorMessage("session_mismatch", "bind")).toContain("请重新登录后再试");
    expect(oidcErrorMessage("not_bound", "login")).toContain("本地账号和密码登录");
    expect(oidcErrorMessage("not_bound", "login")).toContain("个人资料");
    expect(oidcErrorMessage("not_bound", "login")).toContain(
      "这个身份提供方账号还没有绑定驭流用户",
    );
    expect(oidcErrorMessage("access_denied", "login")).toContain("取消");
    expect(oidcErrorMessage("state_expired", "bind")).toContain("重新发起绑定");
  });

  it("两个流程的兜底与校验错误都使用提供方中立的单点登录表述", () => {
    expect(oidcErrorMessage("something_new", "login")).toMatch(/^单点登录未完成：/);
    expect(oidcErrorMessage("something_new", "bind")).toMatch(/^单点登录绑定未完成：/);
    expect(oidcErrorMessage("provider_unreachable", "login")).toContain("身份提供方服务");
    expect(oidcErrorMessage("provider_error", "bind")).toContain("身份提供方返回了错误响应");
    expect(oidcErrorMessage("invalid_id_token", "login")).toContain("身份提供方的签名配置");
    expect(oidcErrorMessage("missing_code", "bind")).toContain("身份提供方应用的回调地址");
  });
});

describe("个人设置绑定回调参数", () => {
  it("?oidc=bound 给出成功提示", () => {
    expect(oidcBindCallbackNotice("?oidc=bound")).toMatchObject({
      tone: "success",
      title: "身份提供方账号已绑定",
    });
    expect(oidcBindCallbackNotice("?oidc=bound")?.description).toContain("使用单点登录");
  });

  it("?oidc_error=<code> 用绑定流程的中文说明，且错误优先于 bound", () => {
    const error = oidcBindCallbackNotice("?oidc_error=already_bound&oidc=bound");
    expect(error?.tone).toBe("danger");
    expect(error?.description).toContain("该身份提供方账号已绑定其他驭流用户，请联系管理员");
    expect(oidcBindCallbackNotice("?oidc_error=session_mismatch")?.description).toContain(
      "请重新登录后再试",
    );
  });

  it("普通个人设置地址没有回调提示", () => {
    expect(oidcBindCallbackNotice("")).toBeNull();
    expect(oidcBindCallbackNotice("?oidc_error=")).toBeNull();
    expect(oidcBindCallbackNotice("?oidc=other")).toBeNull();
  });
});

describe("OIDC 登录地址与草稿模型", () => {
  it("同源与 VITE_API_BASE 绝对地址都拼同一个顶层入口", () => {
    expect(oidcLoginUrl("")).toBe("/api/v1/auth/oidc/login");
    expect(oidcLoginUrl("http://127.0.0.1:3700")).toBe(
      "http://127.0.0.1:3700/api/v1/auth/oidc/login",
    );
  });

  it("GET 响应只回填非敏感字段，clientSecret 永远从空开始", () => {
    const draft = oidcDraftFromSettings(SETTINGS);
    expect(draft).toEqual({
      enabled: false,
      issuer: SETTINGS.issuer,
      clientId: SETTINGS.client_id,
      clientSecret: "",
      scopes: SETTINGS.scopes,
    });
  });

  it("测试指纹覆盖配置字段但不包含启用开关，空白 secret 视为沿用已保存密钥", () => {
    const base = oidcDraftSignature(DRAFT);
    expect(oidcDraftSignature({ ...DRAFT, enabled: true })).toBe(base);
    expect(oidcDraftSignature({ ...DRAFT, clientSecret: "   " })).toBe(base);
    expect(oidcDraftSignature({ ...DRAFT, issuer: DRAFT.issuer + "/" })).not.toBe(base);
    expect(oidcDraftSignature({ ...DRAFT, clientId: "other" })).not.toBe(base);
    expect(oidcDraftSignature({ ...DRAFT, scopes: "openid email" })).not.toBe(base);
    expect(oidcDraftSignature({ ...DRAFT, clientSecret: "new-secret" })).not.toBe(base);
  });

  it("测试与保存请求省略留空的 client_secret，填写时原样提交", () => {
    const blank = oidcDraftFromSettings(SETTINGS);
    expect(oidcTestBodyFromDraft(blank)).toEqual({
      issuer: SETTINGS.issuer,
      client_id: SETTINGS.client_id,
      scopes: SETTINGS.scopes,
    });
    expect(oidcSaveBodyFromDraft({ ...blank, enabled: true })).toEqual({
      issuer: SETTINGS.issuer,
      client_id: SETTINGS.client_id,
      scopes: SETTINGS.scopes,
      enabled: true,
    });
    const withSecret = { ...blank, clientSecret: "  s3cret  " };
    expect(oidcTestBodyFromDraft(withSecret).client_secret).toBe("  s3cret  ");
    expect(oidcSaveBodyFromDraft(withSecret).client_secret).toBe("  s3cret  ");
  });

  it("只有完全空白且未启用时才算未配置空态", () => {
    const empty: OidcSettingsOut = {
      ...SETTINGS,
      issuer: "",
      client_id: "",
      has_client_secret: false,
      enabled: false,
    };
    expect(oidcIsUnconfigured(empty)).toBe(true);
    expect(oidcIsUnconfigured(SETTINGS)).toBe(false);
    expect(oidcIsUnconfigured({ ...empty, has_client_secret: true })).toBe(false);
    expect(oidcIsUnconfigured({ ...empty, enabled: true })).toBe(false);
  });
});

describe("OIDC 运营设置按钮与开关门禁", () => {
  it("只读账号被禁止测试/保存并说明缺少 settings:write", () => {
    const reason = oidcSaveBlockReason({
      canWrite: false,
      dirty: true,
      draftEnabled: false,
      testedMatches: true,
    });
    expect(reason).toContain("settings:write");
    expect(reason).toContain("不能");
    const switchState = oidcSwitchState({
      canWrite: false,
      draftEnabled: false,
      testedMatches: true,
    });
    expect(switchState.disabled).toBe(true);
    expect(switchState.reason).toContain("settings:write");
  });

  it("未测试的关闭草稿不能打开开关；已打开的启用草稿允许关闭但不能保存", () => {
    const off = oidcSwitchState({ canWrite: true, draftEnabled: false, testedMatches: false });
    expect(off.disabled).toBe(true);
    expect(off.reason).toContain("测试");

    const on = oidcSwitchState({ canWrite: true, draftEnabled: true, testedMatches: false });
    expect(on.disabled).toBe(false);
    expect(on.reason).toContain("关闭开关");

    const saveReason = oidcSaveBlockReason({
      canWrite: true,
      dirty: true,
      draftEnabled: true,
      testedMatches: false,
    });
    expect(saveReason).toContain("拉取信息并测试");
  });

  it("当前草稿测试通过后可打开开关并保存为启用", () => {
    const switchState = oidcSwitchState({
      canWrite: true,
      draftEnabled: false,
      testedMatches: true,
    });
    expect(switchState.disabled).toBe(false);
    expect(switchState.reason).toContain("打开启用开关");
    expect(
      oidcSaveBlockReason({
        canWrite: true,
        dirty: true,
        draftEnabled: true,
        testedMatches: true,
      }),
    ).toBeNull();
  });

  it("请求进行中时开关与保存暂时禁用并写明等待原因", () => {
    expect(
      oidcSwitchState({ canWrite: true, draftEnabled: false, testedMatches: true, busy: true })
        .disabled,
    ).toBe(true);
    expect(
      oidcSaveBlockReason({
        canWrite: true,
        dirty: true,
        draftEnabled: false,
        testedMatches: true,
        busy: true,
      }),
    ).toContain("等待");
  });
});

describe("OIDC 绑定按钮门禁", () => {
  it("单点登录未启用时禁用绑定并写明原因，已有绑定时改叫绑定其他账号", () => {
    const state = oidcBindActionState({
      providerEnabled: false,
      hasBindings: true,
      pending: false,
    });
    expect(state.disabled).toBe(true);
    expect(state.label).toBe("绑定其他账号");
    expect(state.disabledReason).toContain("管理员尚未启用单点登录");
    expect(state.disabledReason).toContain("单点登录（OIDC）");
  });

  it("启用后按是否已有绑定切换按钮文案，pending 时禁止重复点击", () => {
    expect(
      oidcBindActionState({ providerEnabled: true, hasBindings: false, pending: false }),
    ).toEqual({
      label: "绑定身份提供方账号",
      loadingLabel: "正在跳转…",
      disabled: false,
      disabledReason: null,
    });
    const pending = oidcBindActionState({
      providerEnabled: true,
      hasBindings: false,
      pending: true,
    });
    expect(pending.disabled).toBe(true);
    expect(pending.disabledReason).toBeNull();
  });
});
