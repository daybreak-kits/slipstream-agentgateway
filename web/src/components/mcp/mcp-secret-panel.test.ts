import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  McpApprovedSourceOut,
  McpSecretBindingOut,
  McpServiceDraftOut,
} from "@/generated/contract";
import { ApiError } from "@/lib/control-plane/errors";
import { fmtMs } from "@/lib/format";

import { McpSecretPanelView, type McpSecretPanelViewProps } from "./mcp-secret-panel";
import {
  buildReplaceChange,
  buildRevokeChange,
  buildSetChange,
  isBlankSecretInput,
  secretFieldErrors,
  secretSlotError,
  secretSlotViews,
  singleChangeBody,
} from "./secret-binding-values";

const FULL_TAG = "v1_" + "ab".repeat(32);
const UPDATED_AT = 1_767_000_000_000;

const SOURCE: McpApprovedSourceOut = {
  source_id: "official-docs",
  version: "1.2.0",
  kind: "managed_package",
  publisher: "Slipstream 官方",
  digest: "sha256:" + "a".repeat(64),
  protection_level: "container",
  availability: "available",
  unavailable_reason: "",
  param_schema: [],
  secret_slots: [
    {
      key: "access_token",
      label: "访问令牌",
      description: "只读访问令牌",
      required: true,
      format: "token",
      min_length: 16,
      max_length: 128,
    },
  ],
};

const BINDING: McpSecretBindingOut = {
  slot_key: "access_token",
  binding_version: 2,
  version_id: FULL_TAG,
  updated_at_ms: UPDATED_AT,
};

function draft(bindings: McpSecretBindingOut[] = []): McpServiceDraftOut {
  return {
    id: "mcp_doc",
    name: "文档检索",
    description: "搜索团队知识库",
    source_id: "official-docs",
    source_version: "1.2.0",
    source_kind: "managed_package",
    source_publisher: "Slipstream 官方",
    source_digest: SOURCE.digest,
    source_protection_level: "container",
    source_state: "available",
    source_state_reason: "",
    params: { collection: "handbook" },
    desired_state: "disabled",
    cleanup_state: "none",
    cleanup_complete: true,
    effective_state: "disabled",
    usable: false,
    observation: {
      phase: "not_provisioned",
      instance_id: "",
      config_revision: null,
      fresh: true,
      ready: false,
      tools: [],
      definition_fingerprint: "",
      observed_at_ms: UPDATED_AT,
      reason: "尚未为该服务准备目标实例。",
    },
    audience_mode: "all_active_users",
    audience_roles: [],
    audience_users: [],
    audience_diagnostics: {
      unknown_roles: [],
      roles_without_use_permission: [],
      missing_users: [],
      inactive_users: [],
      users_without_use_permission: [],
    },
    runtime_config_revision: 3,
    version: 3,
    created_by: "admin",
    updated_by: "admin",
    created_at_ms: UPDATED_AT,
    updated_at_ms: UPDATED_AT,
    secret_bindings: bindings,
  };
}

function render(props: Partial<McpSecretPanelViewProps> = {}): string {
  return renderToStaticMarkup(
    createElement(McpSecretPanelView, {
      draft: draft(),
      source: SOURCE,
      ...props,
    }),
  );
}

function inputTag(html: string, slotKey: string): string {
  const match = html.match(new RegExp('<input[^>]*data-mcp-secret-input="' + slotKey + '"[^>]*>'));
  expect(match).not.toBeNull();
  return match?.[0] ?? "";
}

function slotSegment(html: string, slotKey: string): string {
  const marked = html.split('data-mcp-secret-slot="' + slotKey + '"')[1];
  expect(marked).toBeDefined();
  return marked ?? "";
}

describe("ticket 04：秘密绑定纯函数", () => {
  it("空白输入永不提交：set/replace 返回 null，不会变成清空或撤销", () => {
    for (const blank of [undefined, "", "   ", "\t\n "]) {
      expect(isBlankSecretInput(blank)).toBe(true);
      expect(buildSetChange("access_token", blank)).toBeNull();
      expect(buildReplaceChange("access_token", blank, 2)).toBeNull();
    }
    expect(isBlankSecretInput(" synthetic-new ")).toBe(false);
  });

  it("set/replace 保留原始输入并携带显式版本，revoke 只带版本不带 value", () => {
    expect(buildSetChange("access_token", " synthetic-new ")).toEqual({
      slot_key: "access_token",
      action: "set",
      value: " synthetic-new ",
    });
    expect(buildReplaceChange("access_token", "synthetic-new", 2)).toEqual({
      slot_key: "access_token",
      action: "replace",
      value: "synthetic-new",
      expected_binding_version: 2,
    });
    expect(buildRevokeChange("access_token", 2)).toEqual({
      slot_key: "access_token",
      action: "revoke",
      expected_binding_version: 2,
    });
    expect("value" in (buildRevokeChange("access_token", 2) ?? {})).toBe(false);
    expect(buildReplaceChange("access_token", "new", 0)).toBeNull();
    expect(buildRevokeChange("access_token", 1.5)).toBeNull();
    expect(singleChangeBody(7, buildRevokeChange("access_token", 2)!)).toEqual({
      version: 7,
      changes: [{ slot_key: "access_token", action: "revoke", expected_binding_version: 2 }],
    });
  });

  it("槽位视图按模板顺序合并脱敏元数据，并追加未声明的已存绑定，不凭空产生槽位", () => {
    const views = secretSlotViews(
      draft([
        { slot_key: "z_legacy", binding_version: 1, version_id: FULL_TAG, updated_at_ms: 1 },
        BINDING,
      ]),
      SOURCE,
    );
    expect(
      views.map((item) => [item.key, item.declared, item.binding?.binding_version ?? null]),
    ).toEqual([
      ["access_token", true, 2],
      ["z_legacy", false, 1],
    ]);
    expect(views[0]?.label).toBe("访问令牌");
    expect(views[1]?.label).toBe("z_legacy");
    expect(secretSlotViews(draft([]), { ...SOURCE, secret_slots: [] })).toEqual([]);
    const withoutTemplate = secretSlotViews(draft([BINDING]), null);
    expect(withoutTemplate).toHaveLength(1);
    expect(withoutTemplate[0]?.declared).toBe(false);
    expect(withoutTemplate[0]?.binding?.version_id).toBe(FULL_TAG);
  });

  it("解析后端字段错误并把未映射的校验行留给通用告警", () => {
    const error = new ApiError(422, "VALIDATION_ERROR", "校验失败", "", {
      field_errors: {
        "secret_bindings.access_token.value": "秘密值长度不能超过 128 个字符",
        "secret_bindings[1].slot_key": "当前批准来源模板未声明该秘密槽位",
      },
    });
    const fieldErrors = secretFieldErrors(error);
    expect(secretSlotError(fieldErrors, "access_token")).toContain("128");
    expect(secretSlotError(fieldErrors, "other")).toBeUndefined();
  });
});

describe("ticket 04：秘密绑定面板真实 SSR", () => {
  it("未设置槽位：显示未设置与格式约束，密码输入始终为空，空白时设置按钮禁用", () => {
    const html = render();
    const segment = slotSegment(html, "access_token");
    expect(segment).toContain("访问令牌");
    expect(segment).toContain("未设置");
    expect(segment).not.toContain("已设置");
    expect(segment).toContain("必填 · 格式 token · 长度 16 至 128");
    const input = inputTag(html, "access_token");
    expect(input).toContain('type="password"');
    expect(input).toContain('value=""');
    expect(input).toContain('autoComplete="new-password"');
    expect(input).toContain('spellCheck="false"');
    expect(input).not.toMatch(/\sdisabled(?:="[^"]*")?[\s/>]/);
    expect(segment).not.toContain("替换绑定");
    expect(segment).not.toContain("撤销绑定");
    expect(segment).toMatch(/<button[^>]*disabled=""[^>]*>设置绑定<\/button>/);
    expect(html).toContain("凭据只写不读");
    expect(html).toContain("空白输入不会清空或覆盖已有绑定");
  });

  it("已设置槽位：只显示完整版本标识与时间，不把任何旧值回填到空密码框；空白不能替换但可撤销", () => {
    const oldStoredMarker = "OLD_STORED_SECRET_MARKER_7f31";
    const html = render({ draft: draft([BINDING]) });
    const segment = slotSegment(html, "access_token");
    expect(segment).toContain("已设置");
    expect(segment).not.toContain("未设置");
    expect(segment).toContain("绑定版本");
    expect(segment).toContain("v2");
    expect(segment).toContain(FULL_TAG);
    expect(segment).toContain(fmtMs(UPDATED_AT));
    expect(inputTag(html, "access_token")).toContain('value=""');
    expect(html).not.toContain(oldStoredMarker);
    expect(html).not.toContain("设置绑定");
    expect(segment).toMatch(/<button[^>]*disabled=""[^>]*>替换绑定<\/button>/);
    expect(segment).toMatch(/<button(?![^>]*disabled="")[^>]*>撤销绑定<\/button>/);
  });

  it("已输入新值时替换按钮可用，但仍不会把元数据版本标识或旧值填进输入框", () => {
    const typed = "synthetic-new-typed-value";
    const html = render({
      draft: draft([BINDING]),
      inputs: { access_token: typed },
    });
    const input = inputTag(html, "access_token");
    expect(input).toContain('value="' + typed + '"');
    const segment = slotSegment(html, "access_token");
    expect(segment).toMatch(/<button(?![^>]*disabled="")[^>]*>替换绑定<\/button>/);
    expect(segment).toContain("已设置");
  });

  it("冲突错误保留管理员刚输入的新值并显示明确告警、槽位字段错误与重新加载入口", () => {
    const typed = "synthetic-new-after-edit";
    const conflict = new ApiError(
      409,
      "CONFLICT",
      "秘密绑定已被他人更新，这次没有生效；请重新加载最新内容后重试",
      "",
      {
        entity: "MCP 服务秘密绑定",
        reason: "version_mismatch",
        latest_binding_version: 3,
      },
    );
    const html = render({
      draft: draft([BINDING]),
      inputs: { access_token: typed },
      error: conflict,
      onReload: () => {},
    });
    expect(inputTag(html, "access_token")).toContain('value="' + typed + '"');
    expect(html).toContain("秘密绑定状态已变化，这次没有生效");
    expect(html).toContain("秘密绑定已被他人更新");
    expect(html).toContain("重新加载最新内容");
    expect(html).toContain("已设置");

    const validation = new ApiError(422, "VALIDATION_ERROR", "校验失败", "", {
      field_errors: { "secret_bindings.access_token.value": "秘密值格式不符合模板要求" },
    });
    const invalidHtml = render({
      draft: draft([BINDING]),
      inputs: { access_token: typed },
      error: validation,
    });
    expect(inputTag(invalidHtml, "access_token")).toContain('value="' + typed + '"');
    expect(invalidHtml).toContain("秘密绑定保存失败");
    expect(invalidHtml).toContain("秘密值格式不符合模板要求");
    expect(invalidHtml).toContain("校验失败");
    expect(invalidHtml).not.toContain("重新加载最新内容");
  });

  it("来源未声明但已保存的槽位仍显示元数据并可撤销，不能替换或输入", () => {
    const legacy: McpSecretBindingOut = {
      slot_key: "legacy_header",
      binding_version: 1,
      version_id: "v1_" + "cd".repeat(32),
      updated_at_ms: UPDATED_AT - 1000,
    };
    const html = render({ draft: draft([BINDING, legacy]) });
    const legacySegment = slotSegment(html, "legacy_header");
    expect(legacySegment).toContain("已设置");
    expect(legacySegment).toContain(legacy.version_id);
    expect(legacySegment).toContain("当前来源模板未声明该槽位，不能替换；仍可显式撤销。");
    expect(legacySegment).not.toContain("替换绑定");
    expect(legacySegment).toContain("撤销绑定");
    const legacyInput = inputTag(html, "legacy_header");
    expect(legacyInput).toMatch(/\sdisabled(?:="[^"]*")?[\s/>]/);
    expect(legacyInput).toContain('value=""');

    const offlineHtml = render({ draft: draft([legacy]), source: null });
    expect(offlineHtml).toContain("当前来源模板暂不可观测");
    expect(offlineHtml).toContain(legacy.version_id);
    expect(slotSegment(offlineHtml, "legacy_header")).toContain("撤销绑定");
    expect(slotSegment(offlineHtml, "legacy_header")).not.toContain("替换绑定");
  });

  it("模板没有声明槽位时不提供任何秘密输入或设置入口，不能自行添加环境变量", () => {
    const html = render({ source: { ...SOURCE, secret_slots: [] } });
    expect(html).toContain("该来源模板未声明秘密槽位，不能添加任何秘密绑定。");
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain("设置绑定");
    const offline = render({ source: null });
    expect(offline).toContain("当前来源模板暂不可观测");
    expect(offline).toContain("没有已保存的秘密绑定");
    expect(offline).not.toContain('type="password"');
  });

  it("批量保存期间禁用该面板的输入与按钮并显示对应进行时文案", () => {
    const html = render({
      draft: draft([BINDING]),
      inputs: { access_token: "synthetic-new-typed-value" },
      savingSlot: "access_token",
      savingAction: "replace",
    });
    expect(inputTag(html, "access_token")).toMatch(/\sdisabled(?:="[^"]*")?[\s/>]/);
    expect(html).toContain("替换中…");
    expect(html).toContain("disabled");
  });

  it("服务已启用或等待删除清理时锁定秘密绑定面板并说明先停用/等待清理，不提交任何变更", () => {
    const enabled = {
      ...draft([BINDING]),
      desired_state: "enabled" as const,
      effective_state: "enabled_ready" as const,
      usable: true,
    };
    const html = render({ draft: enabled });
    expect(html).toContain("服务已启用，请先停用并等待运行时确认清理后再修改秘密绑定。");
    expect(html).toMatch(
      /<input(?=[^>]*data-mcp-secret-input="access_token")(?=[^>]*\sdisabled="")[^>]*>/,
    );
    expect(html).not.toMatch(/<input[^>]*data-mcp-secret-input="access_token"[^>]*value="[^"]+"/);
    expect(html).toContain("替换绑定");
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>替换绑定<\/button>/);
    const pendingDelete = {
      ...draft([BINDING]),
      cleanup_state: "pending_delete" as const,
      cleanup_complete: false,
      effective_state: "pending_delete" as const,
    };
    const pendingHtml = render({ draft: pendingDelete });
    expect(pendingHtml).toContain("服务正在等待删除清理，不能再修改秘密绑定。");
    expect(pendingHtml).toMatch(/<button[^>]*\sdisabled=""[^>]*>撤销绑定<\/button>/);
  });
});

describe("final review F03：秘密写入结果不确定时锁定并保留只写输入", () => {
  it.each([
    ["timeout", "请求超时"],
    ["network_error", "连接中断，结果不确定"],
    ["response_lost", "响应丢失，结果不确定"],
  ])("ApiError(0,%s) 明确结果不确定、保留已输入秘密并禁用设置/替换/撤销（%s）", (code, title) => {
    const html = render({
      draft: draft([BINDING]),
      inputs: { access_token: "synthetic-pending-secret-value" },
      error: new ApiError(0, code, "transport failed"),
      onReload: () => {},
    });
    expect(html).toContain('data-secret-uncertain=""');
    expect(html).toContain(title);
    expect(html).toContain("服务端可能已生效；请先刷新核对再决定是否重试。");
    expect(html).toContain("已锁定重复提交及设置、替换、撤销等相互冲突动作");
    expect(html).toContain("已输入的内容仍保留但暂时不可编辑或提交");
    expect(html).toContain("刷新核对");
    expect(html).not.toContain("秘密绑定保存失败");
    const retainedInput = inputTag(html, "access_token");
    expect(retainedInput).toContain('value="synthetic-pending-secret-value"');
    expect(retainedInput).toContain('disabled=""');
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>替换绑定<\/button>/);
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>撤销绑定<\/button>/);
  });

  it("未绑定槽位的不确定写入同样保留输入并锁定设置绑定；422 普通校验失败仍可修改重试", () => {
    const uncertain = render({
      draft: draft(),
      inputs: { access_token: "synthetic-unbound-secret" },
      error: new ApiError(0, "timeout", "timeout"),
      onReload: () => {},
    });
    expect(inputTag(uncertain, "access_token")).toContain('value="synthetic-unbound-secret"');
    expect(inputTag(uncertain, "access_token")).toContain('disabled=""');
    expect(uncertain).toMatch(/<button[^>]*\sdisabled=""[^>]*>设置绑定<\/button>/);

    const invalid = render({
      draft: draft(),
      inputs: { access_token: "synthetic-invalid-but-retryable-secret" },
      error: new ApiError(422, "VALIDATION_ERROR", "秘密值格式不合格", "", {
        field_errors: { "secret_bindings.access_token.value": "格式不正确" },
      }),
      onReload: () => {},
    });
    expect(invalid).not.toContain('data-secret-uncertain=""');
    expect(invalid).toContain("秘密绑定保存失败");
    expect(invalid).toContain("格式不正确");
    expect(inputTag(invalid, "access_token")).toContain(
      'value="synthetic-invalid-but-retryable-secret"',
    );
    expect(inputTag(invalid, "access_token")).not.toContain('disabled=""');
    expect(invalid).toMatch(/<button(?![^>]*\sdisabled="")[^>]*>设置绑定<\/button>/);
  });
});
