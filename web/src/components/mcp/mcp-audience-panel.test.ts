import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  McpAudienceDiagnosticsOut,
  McpAudienceOptionsOut,
  McpServiceDraftOut,
} from "@/generated/contract";
import { ApiError } from "@/lib/control-plane/errors";

import {
  audienceDraftEquals,
  audienceDraftFrom,
  audienceErrorInfo,
  audienceSavedResult,
  audienceSelectionWarnings,
  audienceSummary,
  buildAudiencePayload,
  savedAudienceDiagnosticLines,
  toggleAudienceKey,
  type McpAudienceDraftValue,
} from "./audience-values";
import { McpAudiencePanelView, type McpAudiencePanelViewProps } from "./mcp-audience-panel";

const EMPTY_DIAG: McpAudienceDiagnosticsOut = {
  unknown_roles: [],
  roles_without_use_permission: [],
  missing_users: [],
  inactive_users: [],
  users_without_use_permission: [],
};

const OPTIONS: McpAudienceOptionsOut = {
  roles: [
    { key: "admin", name: "管理用户", builtin: true, has_use_permission: true },
    { key: "reseller", name: "分销商", builtin: true, has_use_permission: true },
    { key: "customer", name: "客户", builtin: true, has_use_permission: true },
    { key: "custom_support", name: "支持值班", builtin: false, has_use_permission: true },
    { key: "custom_manage", name: "仅管理", builtin: false, has_use_permission: false },
  ],
  users: [
    {
      id: "user_customer_a",
      name: "王客户",
      username: "customer-a",
      role: "customer",
      status: "active",
      has_use_permission: true,
    },
    {
      id: "user_reseller_a",
      name: "李分销",
      username: "reseller-a",
      role: "reseller",
      status: "active",
      has_use_permission: true,
    },
    {
      id: "user_inactive",
      name: "停用账号",
      username: "inactive",
      role: "customer",
      status: "disabled",
      has_use_permission: true,
    },
    {
      id: "user_manage_only",
      name: "仅管理员",
      username: "manage-only",
      role: "custom_manage",
      status: "active",
      has_use_permission: false,
    },
  ],
};

function draft(overrides: Partial<McpServiceDraftOut> = {}): McpServiceDraftOut {
  return {
    id: "mcp_doc",
    name: "文档检索",
    description: "搜索团队知识库",
    source_id: "official-docs",
    source_version: "1.2.0",
    source_kind: "managed_package",
    source_publisher: "Slipstream 官方",
    source_digest: "sha256:" + "a".repeat(64),
    source_protection_level: "container",
    source_state: "available",
    source_state_reason: "",
    params: { collection: "handbook" },
    desired_state: "enabled",
    cleanup_state: "none",
    cleanup_complete: true,
    effective_state: "enabled_ready",
    usable: true,
    observation: {
      phase: "ready",
      instance_id: "fake-inst:mcp_doc",
      config_revision: 2,
      fresh: true,
      ready: true,
      tools: [],
      definition_fingerprint: "sha256:" + "ab".repeat(32),
      observed_at_ms: 1_767_000_000_000,
      reason: "",
    },
    audience_mode: "all_active_users",
    audience_roles: [],
    audience_users: [],
    audience_diagnostics: { ...EMPTY_DIAG },
    runtime_config_revision: 2,
    version: 2,
    created_by: "admin",
    updated_by: "admin",
    created_at_ms: 1_767_000_000_000,
    updated_at_ms: 1_767_000_000_000,
    secret_bindings: [],
    ...overrides,
  };
}

function restrictedDraft(
  roleKeys: string[],
  userIds: string[],
  overrides: Partial<McpServiceDraftOut> = {},
) {
  return draft({
    audience_mode: "restricted",
    audience_roles: roleKeys,
    audience_users: userIds,
    ...overrides,
  });
}

function renderView(props: Partial<McpAudiencePanelViewProps> = {}): string {
  const baseDraft = props.draft ?? draft();
  return renderToStaticMarkup(
    createElement(McpAudiencePanelView, {
      draft: baseDraft,
      roles: OPTIONS.roles,
      users: OPTIONS.users,
      value: audienceDraftFrom(baseDraft),
      ...props,
    }),
  );
}

function audienceButtonTag(html: string, marker: string): string {
  const match = html.match(new RegExp("<button[^>]*" + marker + "[^>]*>"));
  if (!match) throw new Error("button not found: " + marker);
  return match[0];
}

describe("ticket 07：受众纯函数（默认口径、规范化、并集草稿与错误模型）", () => {
  it("默认受众文案明确所有活跃登录账号并包含内置客户、分销商、管理员", () => {
    const summary = audienceSummary(draft());
    expect(summary.label).toContain("所有活跃登录账号");
    expect(summary.detail).toContain("所有活跃登录账号");
    for (const role of ["内置客户", "分销商", "管理员"]) {
      expect(summary.detail).toContain(role);
    }
    expect(summary.detail).toContain("mcp:use");
    expect(summary.emptyRestricted).toBe(false);
    expect(summary.invalidMode).toBe(false);
    expect(summary.tone).toBe("success");
  });

  it("受限空清单无人获准、未知模式失败关闭、角色与用户并集摘要带名称", () => {
    const empty = audienceSummary(restrictedDraft([], []), OPTIONS);
    expect(empty.label).toBe("受限 · 空清单（无人获准）");
    expect(empty.detail).toContain("没有任何人因此获准");
    expect(empty.detail).toContain("管理员");
    expect(empty.emptyRestricted).toBe(true);
    expect(empty.tone).toBe("warning");

    const invalid = audienceSummary(
      restrictedDraft(["customer"], ["user_customer_a"], { audience_mode: "who_knows" }),
      OPTIONS,
    );
    expect(invalid.label).toContain("未知受众模式");
    expect(invalid.label).toContain("无人获准");
    expect(invalid.invalidMode).toBe(true);
    expect(invalid.emptyRestricted).toBe(false);
    expect(effectiveMode("who_knows")).toBe("restricted");

    const mixed = audienceSummary(
      restrictedDraft(["customer", "reseller"], ["user_customer_a"]),
      OPTIONS,
    );
    expect(mixed.label).toBe("受限 · 角色 2 个、用户 1 个（并集）");
    expect(mixed.detail).toContain("客户（customer）");
    expect(mixed.detail).toContain("分销商（reseller）");
    expect(mixed.detail).toContain("王客户（customer-a）");
    expect(mixed.detail).toContain("并集");
    expect(mixed.roleCount).toBe(2);
    expect(mixed.userCount).toBe(1);
  });

  it("草稿规范化去重排序，禁用项仍可保留选择但给出不会获准警告", () => {
    const loaded = audienceDraftFrom(
      restrictedDraft(["reseller", "customer", "reseller"], ["user_b", "user_a", "user_a"]),
    );
    expect(loaded).toEqual({
      mode: "restricted",
      roleKeys: ["customer", "reseller"],
      userIds: ["user_a", "user_b"],
    });
    expect(audienceDraftFrom(draft({ audience_mode: "legacy_unknown" })).mode).toBe("restricted");

    expect(toggleAudienceKey(["customer"], "reseller")).toEqual(["customer", "reseller"]);
    expect(toggleAudienceKey(["customer", "reseller"], "customer")).toEqual(["reseller"]);
    expect(toggleAudienceKey([], "customer")).toEqual(["customer"]);

    const warnings = audienceSelectionWarnings(
      {
        mode: "restricted",
        roleKeys: ["custom_manage", "ghost"],
        userIds: ["user_inactive", "user_manage_only", "user_customer_a"],
      },
      OPTIONS,
    );
    expect(warnings.join(" / ")).toContain("缺少 mcp:use");
    expect(warnings.join(" / ")).toContain("仅管理");
    expect(warnings.some((line) => line.includes("仅管理") && line.includes("不会获准"))).toBe(
      true,
    );
    expect(
      warnings.some((line) => line.includes("停用账号") && line.includes("不是活跃账号")),
    ).toBe(true);
    expect(
      warnings.some((line) => line.includes("仅管理员") && line.includes("缺少 mcp:use")),
    ).toBe(true);
    expect(
      warnings.some((line) => line.includes("ghost") && line.includes("不在当前可选列表")),
    ).toBe(true);
    expect(warnings.some((line) => line.includes("王客户"))).toBe(false);
    expect(
      audienceSelectionWarnings({ mode: "restricted", roleKeys: [], userIds: [] }, OPTIONS).join(
        "",
      ),
    ).toContain("保存后没有任何人获准");
    expect(
      audienceSelectionWarnings({ mode: "all_active_users", roleKeys: [], userIds: [] }, OPTIONS),
    ).toEqual([]);

    const diagLines = savedAudienceDiagnosticLines(
      restrictedDraft([], [], {
        audience_diagnostics: {
          unknown_roles: ["ghost_role"],
          roles_without_use_permission: ["custom_manage"],
          missing_users: ["user_ghost"],
          inactive_users: ["user_inactive"],
          users_without_use_permission: ["user_manage_only"],
        },
      }),
    );
    expect(diagLines).toHaveLength(5);
    expect(diagLines.join(" / ")).toContain("custom_manage");
    expect(diagLines.join(" / ")).toContain("user_inactive");
  });

  it("显式保存载荷：受限携带规范化清单，恢复默认清空两类清单；脏判断按模式与规范化清单", () => {
    const restricted: McpAudienceDraftValue = {
      mode: "restricted",
      roleKeys: ["reseller", "customer", "customer"],
      userIds: ["user_b", "user_a", "user_a"],
    };
    expect(buildAudiencePayload(restricted, 9)).toEqual({
      version: 9,
      mode: "restricted",
      role_keys: ["customer", "reseller"],
      user_ids: ["user_a", "user_b"],
    });
    expect(
      buildAudiencePayload(
        { mode: "all_active_users", roleKeys: ["customer"], userIds: ["user_a"] },
        9,
      ),
    ).toEqual({ version: 9, mode: "all_active_users", role_keys: [], user_ids: [] });
    expect(
      audienceDraftEquals(
        { mode: "restricted", roleKeys: ["b", "a"], userIds: [] },
        { mode: "restricted", roleKeys: ["a", "b", "a"], userIds: [] },
      ),
    ).toBe(true);
    expect(
      audienceDraftEquals(
        { mode: "restricted", roleKeys: ["a"], userIds: [] },
        { mode: "restricted", roleKeys: ["a"], userIds: ["u"] },
      ),
    ).toBe(false);
    expect(
      audienceDraftEquals(
        { mode: "all_active_users", roleKeys: ["a"], userIds: [] },
        { mode: "all_active_users", roleKeys: [], userIds: [] },
      ),
    ).toBe(true);

    const saved = audienceSavedResult(
      restrictedDraft(["customer"], ["user_customer_a"], { version: 8 }),
    );
    expect(saved?.version).toBe(8);
    expect(saved?.text).toContain("已保存并立即生效");
    expect(saved?.text).toContain("版本 v8");
    expect(saved?.text).toContain("未重启运行时、未重新注入秘密");
  });

  it("错误模型区分 409 冲突/待删除、422 字段错误、403 无权与网络未知结果", () => {
    const conflict = audienceErrorInfo(
      new ApiError(409, "CONFLICT", "别人已经改过，这次没有生效", "r1", {
        latest_version: 7,
        updated_at_ms: 123,
        entity: "MCP 服务草稿",
      }),
    );
    expect(conflict.conflict).toBe(true);
    expect(conflict.title).toContain("受众已被别人修改");
    expect(conflict.latestVersion).toBe(7);
    expect(conflict.reloadSuggested).toBe(true);

    const pendingDelete = audienceErrorInfo(
      new ApiError(409, "CONFLICT", "服务正在等待删除清理，不能修改受众。", "r2", {
        latest_version: 4,
        reason: "pending_delete",
      }),
    );
    expect(pendingDelete.title).toContain("等待删除清理");
    expect(pendingDelete.conflict).toBe(true);

    const invalid = audienceErrorInfo(
      new ApiError(422, "VALIDATION_ERROR", "MCP 服务受众校验失败", "r3", {
        field_errors: { role_keys: "角色不存在或已删除：ghost", user_ids: "用户不存在或已删除：x" },
      }),
    );
    expect(invalid.title).toContain("未通过校验");
    expect(invalid.lines).toContain("角色清单：角色不存在或已删除：ghost");
    expect(invalid.lines).toContain("用户清单：用户不存在或已删除：x");

    const forbidden = audienceErrorInfo(new ApiError(403, "FORBIDDEN", "缺少权限 mcp:manage"));
    expect(forbidden.forbidden).toBe(true);
    expect(forbidden.title).toBe("没有权限修改受众");

    const network = audienceErrorInfo(new ApiError(0, "timeout", "timeout"));
    expect(network.title).toContain("保存结果未知");
  });
});

function effectiveMode(raw: string): string {
  return audienceDraftFrom(draft({ audience_mode: raw })).mode;
}

describe("ticket 07：McpAudiencePanelView 真实 SSR", () => {
  it("初始默认显示所有活跃登录账号并明确包含内置客户、分销商、管理员；受限编辑器默认隐藏", () => {
    const html = renderView();
    expect(html).toContain("受众与开放范围");
    expect(html).toContain("当前实际受众（已保存）");
    expect(html).toContain("默认开放 · 所有活跃登录账号");
    expect(html).toContain("明确包含内置客户、分销商和管理员");
    expect(html).toContain("发现当前已开放且就绪的该服务，并进入实时使用授权判定");
    expect(html).toContain("真实工具调用转发与执行器尚未交付");
    expect(html).not.toContain("都能发现并使用");
    expect(html).not.toContain("在这里发现并使用该服务");
    expect(html).toContain("保存为默认开放会清除该服务的受限角色/用户清单");
    expect(html).toContain('data-audience-mode="all_active_users"');
    expect(html).toContain('data-audience-option="all_active_users"');
    expect(html).toContain('data-audience-option="restricted"');
    expect(html).not.toContain('data-audience-restricted-editor=""');
    expect(html).toContain("已与保存值一致");
    expect(audienceButtonTag(html, 'data-audience-save=""')).toContain('disabled=""');
    expect(html).toContain("mcp:use");
  });

  it("受限模式渲染角色与用户多选（角色、用户、混合），保留草稿并标记未保存修改", () => {
    const saved = restrictedDraft(["customer"], []);
    const value: McpAudienceDraftValue = {
      mode: "restricted",
      roleKeys: ["customer", "custom_support"],
      userIds: ["user_reseller_a"],
    };
    const html = renderView({ draft: saved, value });
    expect(html).toContain('data-audience-mode="restricted"');
    expect(html).toContain('data-audience-dirty="true"');
    expect(html).toContain("有未保存修改");
    expect(html).toContain('data-audience-restricted-editor=""');
    expect(html).toContain('data-audience-role-list=""');
    expect(html).toContain('data-audience-user-list=""');
    for (const role of ["管理用户", "分销商", "客户", "支持值班", "仅管理"]) {
      expect(html).toContain(role);
    }
    for (const user of ["王客户", "李分销", "停用账号", "仅管理员"]) {
      expect(html).toContain(user);
    }
    expect(html).toContain('data-audience-role="customer"');
    expect(html).toContain('data-audience-role="custom_support"');
    expect(html).toContain('data-audience-user="user_reseller_a"');
    expect(html).toContain("按角色和按用户取并集");
    expect(html).toContain("当前实际受众（已保存）");
    expect(html).toContain("受限 · 角色 1 个、用户 0 个（并集）");
    expect(html).toContain("客户（customer）");
    expect(audienceButtonTag(html, 'data-audience-save=""')).not.toContain('disabled=""');
    expect(html).toContain("保存后下一次目录查询与实时授权立即按新受众判断");
  });

  it("受限空清单醒目标明无人获准（编辑态与已保存态），不会写成全部开放", () => {
    const editingEmpty = renderView({
      draft: draft(),
      value: { mode: "restricted", roleKeys: [], userIds: [] },
    });
    expect(editingEmpty).toContain('data-audience-empty-warning=""');
    expect(editingEmpty).toContain("受限清单为空：保存后无人获准");
    expect(editingEmpty).toContain("空清单不会解释为全部开放");
    expect(editingEmpty).toContain("包括管理员在内的所有最终用户都会被拒绝");
    expect(audienceButtonTag(editingEmpty, 'data-audience-save=""')).not.toContain('disabled=""');

    const savedEmpty = renderView({ draft: restrictedDraft([], []) });
    expect(savedEmpty).toContain('data-audience-empty-saved=""');
    expect(savedEmpty).toContain("受限清单为空：当前没有人获准");
    expect(savedEmpty).toContain("受限 · 空清单（无人获准）");
    expect(savedEmpty).toContain('data-audience-empty-warning=""');
    expect(audienceButtonTag(savedEmpty, 'data-audience-save=""')).toContain('disabled=""');
  });

  it("已列入但缺 mcp:use、角色缺权限、账号停用给出不会获准的清楚诊断", () => {
    const html = renderView({
      draft: restrictedDraft(["custom_manage"], ["user_inactive", "user_manage_only"], {
        audience_diagnostics: {
          unknown_roles: [],
          roles_without_use_permission: ["custom_manage"],
          missing_users: [],
          inactive_users: ["user_inactive"],
          users_without_use_permission: ["user_manage_only"],
        },
      }),
      value: {
        mode: "restricted",
        roleKeys: ["custom_manage"],
        userIds: ["user_inactive", "user_manage_only"],
      },
    });
    expect(html).toContain('data-audience-selection-warnings=""');
    expect(html).toContain('data-audience-saved-diagnostics=""');
    expect(html).toContain("缺少 mcp:use（不会获准）");
    expect(html).toContain("账号不是活跃状态（不会获准）");
    expect(html).toContain("已保存清单中的对象当前不会获准");
    expect(html).toContain("已保存角色 custom_manage 当前缺少 mcp:use");
    expect(html).toContain("已保存用户 user_inactive 当前不是活跃账号");
    expect(html).toContain("已保存用户 user_manage_only 当前缺少 mcp:use");
    expect(html).toContain("仅管理（custom_manage）");
  });

  it("未知持久受众模式失败关闭显示，不冒充默认开放", () => {
    const html = renderView({
      draft: draft({ audience_mode: "broken_mode", audience_roles: ["customer"] }),
    });
    expect(html).toContain('data-audience-invalid-mode=""');
    expect(html).toContain("未知受众模式：已失败关闭");
    expect(html).toContain("实时目录与授权都会拒绝所有人");
    expect(html).toContain('data-audience-mode="restricted"');
    expect(html).not.toContain("默认开放 · 所有活跃登录账号");
  });

  it("409 冲突保留并在界面显示已选输入，提供加载最新；422/403/锁定状态清楚", () => {
    const conflict = new ApiError(409, "CONFLICT", "别人已经改过，这次没有生效", "req-1", {
      latest_version: 7,
      updated_at_ms: 1_767_000_000_000,
      entity: "MCP 服务草稿",
    });
    const value: McpAudienceDraftValue = {
      mode: "restricted",
      roleKeys: ["customer"],
      userIds: ["user_reseller_a"],
    };
    const html = renderView({ draft: draft(), value, error: conflict, onReload: () => {} });
    expect(html).toContain('data-audience-error=""');
    expect(html).toContain("受众已被别人修改，这次没有生效");
    expect(html).toContain("别人已经改过，这次没有生效");
    expect(html).toContain("服务已被更新到 v7");
    expect(html).toContain("你尚未提交的输入仍保留在下方，不会被自动覆盖");
    expect(html).toContain('data-audience-reload=""');
    expect(html).toContain("加载最新受众");
    // The controlled draft selection is still rendered in the restricted editor.
    expect(html).toContain('data-audience-mode="restricted"');
    expect(html).toContain('data-audience-role="customer"');
    expect(html).toContain('data-audience-user="user_reseller_a"');

    const invalidHtml = renderView({
      draft: draft(),
      value,
      error: new ApiError(422, "VALIDATION_ERROR", "MCP 服务受众校验失败", "req-2", {
        field_errors: { user_ids: "用户不存在或已删除：user_ghost" },
      }),
    });
    expect(invalidHtml).toContain("受众输入未通过校验，这次没有保存");
    expect(invalidHtml).toContain("用户清单：用户不存在或已删除：user_ghost");

    const forbiddenHtml = renderView({
      draft: draft(),
      value,
      error: new ApiError(403, "FORBIDDEN", "缺少权限 mcp:manage"),
    });
    expect(forbiddenHtml).toContain("没有权限修改受众");

    const lockedHtml = renderView({
      draft: restrictedDraft(["customer"], [], {
        cleanup_state: "pending_delete",
        effective_state: "pending_delete",
        usable: false,
        desired_state: "disabled",
      }),
      value: { mode: "all_active_users", roleKeys: [], userIds: [] },
    });
    expect(lockedHtml).toContain('data-audience-locked=""');
    expect(lockedHtml).toContain("服务正在等待删除清理，不能修改受众");
    expect(audienceButtonTag(lockedHtml, 'data-audience-save=""')).toContain('disabled=""');
    expect(audienceButtonTag(lockedHtml, 'data-audience-reset-default=""')).toContain(
      'disabled=""',
    );
  });

  it("保存结果与当前实际受众清楚可见；选项加载失败时保留已选清单并可重试", () => {
    const saved = restrictedDraft(["customer"], ["user_reseller_a"], { version: 8 });
    const result = audienceSavedResult(saved);
    const html = renderView({ draft: saved, savedResult: result });
    expect(html).toContain('data-audience-saved-result=""');
    expect(html).toContain("受众已保存");
    expect(html).toContain("已保存并立即生效：版本 v8");
    expect(html).toContain("未重启运行时、未重新注入秘密");
    expect(html).toContain("当前实际受众（已保存）");
    expect(html).toContain("受限 · 角色 1 个、用户 1 个（并集）");
    expect(html).toContain("客户（customer）");
    expect(html).toContain("李分销（reseller-a）");

    const optionsErrorHtml = renderView({
      draft: saved,
      roles: [],
      users: [],
      optionsError: new ApiError(500, "INTERNAL", "服务端异常"),
      onReloadOptions: () => {},
    });
    expect(optionsErrorHtml).toContain('data-audience-options-error=""');
    expect(optionsErrorHtml).toContain("暂不能加载可选角色和用户");
    expect(optionsErrorHtml).toContain("重试加载可选角色和用户");
    // Selected role/user are retained even when options failed to load.
    expect(optionsErrorHtml).toContain('data-audience-role="customer"');
    expect(optionsErrorHtml).toContain('data-audience-user="user_reseller_a"');
    // Failure without options is unknown membership, not proof of deletion.
    expect(optionsErrorHtml).toContain("暂不可核对（可选列表未加载）");
    expect(optionsErrorHtml).not.toContain("未在当前可选列表中找到");
    expect(optionsErrorHtml).not.toContain("可能已删除");
    expect(optionsErrorHtml).toContain("恢复默认（清空受限清单）");
  });

  it("F05：仅在可选列表成功加载后才把缺失的已选对象标为可能已删除，成功缓存分支保持有效", () => {
    const saved = restrictedDraft(["customer", "ghost_role"], ["user_customer_a", "ghost_user"]);
    const loaded = renderView({ draft: saved });
    expect(loaded).toContain('data-audience-role="ghost_role"');
    expect(loaded).toContain('data-audience-user="ghost_user"');
    expect(loaded.match(/未在当前可选列表中找到（可能已删除）/g)?.length).toBe(2);
    expect(loaded).not.toContain("暂不可核对（可选列表未加载）");
    expect(loaded).toContain("客户（customer）");
    expect(loaded).toContain("王客户（customer-a）");
    expect(loaded).toContain("角色 ghost_role 不在当前可选列表中，可能已被删除。");
    expect(loaded).toContain("用户 ghost_user 不在当前可选列表中，可能已被删除。");

    const pending = renderView({ draft: saved, roles: [], users: [], optionsPending: true });
    expect(pending).toContain("暂不可核对（可选列表未加载）");
    expect(pending).not.toContain("未在当前可选列表中找到");
    expect(pending).not.toContain("可能已删除");
    expect(pending).not.toContain("当前没有可选角色");
  });
});

describe("final review F03/F05：受众写入锁与按钮 loading 原语", () => {
  const dirtyValue: McpAudienceDraftValue = {
    mode: "restricted",
    roleKeys: ["customer"],
    userIds: ["user_reseller_a"],
  };

  it.each([
    ["timeout", "请求超时"],
    ["network_error", "连接中断，结果不确定"],
    ["response_lost", "响应丢失，结果不确定"],
  ])(
    "ApiError(0,%s) 保留受众草稿、锁定保存/模式/勾选/恢复默认，并允许显式刷新核对（%s）",
    (code, title) => {
      const html = renderView({
        draft: draft(),
        value: dirtyValue,
        error: new ApiError(0, code, "transport failed"),
        onReload: () => {},
      });
      expect(html).toContain('data-audience-uncertain=""');
      expect(html).toContain(title);
      expect(html).toContain("服务端可能已生效；请先刷新核对再决定是否重试。");
      expect(html).toContain("已锁定再次保存及切换受众模式、角色、用户或恢复默认等相互冲突操作");
      expect(html).toContain("刷新核对");
      expect(html).not.toContain("受众已被别人修改，这次没有生效");
      expect(html).toContain('data-audience-dirty="true"');
      expect(html).toContain('data-audience-role="customer"');
      expect(html).toContain('data-audience-user="user_reseller_a"');
      expect(audienceButtonTag(html, 'data-audience-save=""')).toContain('disabled=""');
      expect(audienceButtonTag(html, 'data-audience-reset-default=""')).toContain('disabled=""');
      // Explicit reload/verify is the only way out of the lock; it stays clickable.
      expect(audienceButtonTag(html, 'data-audience-refresh=""')).not.toContain('disabled=""');
      expect(audienceButtonTag(html, 'data-audience-reload=""')).not.toContain('disabled=""');
      expect(html.match(/<button[^>]*data-audience-role="customer"[^>]*>/)?.[0]).toContain(
        'disabled=""',
      );
      expect(html.match(/<button[^>]*data-audience-user="user_reseller_a"[^>]*>/)?.[0]).toContain(
        'disabled=""',
      );
    },
  );

  it("409/422 清楚失败不带结果不确定锁；失败或冲突后保存与恢复默认仍可操作", () => {
    const conflictHtml = renderView({
      draft: draft(),
      value: dirtyValue,
      error: new ApiError(409, "CONFLICT", "别人已经改过，这次没有生效", "", {
        latest_version: 9,
        updated_at_ms: 1_767_000_000_000,
        entity: "MCP 服务草稿",
      }),
      onReload: () => {},
    });
    expect(conflictHtml).not.toContain('data-audience-uncertain=""');
    expect(conflictHtml).toContain("受众已被别人修改，这次没有生效");
    expect(audienceButtonTag(conflictHtml, 'data-audience-save=""')).not.toContain('disabled=""');
    expect(conflictHtml).toContain('data-audience-role="customer"');
    const invalidHtml = renderView({
      draft: draft(),
      value: dirtyValue,
      error: new ApiError(422, "VALIDATION_ERROR", "MCP 服务受众校验失败", "", {
        field_errors: { user_ids: "用户不存在或已删除：user_ghost" },
      }),
    });
    expect(invalidHtml).not.toContain('data-audience-uncertain=""');
    expect(invalidHtml).toContain("受众输入未通过校验，这次没有保存");
    expect(audienceButtonTag(invalidHtml, 'data-audience-save=""')).not.toContain('disabled=""');
  });

  it("保存受众按钮用 Button loading/loadingLabel 保持原标签与宽度，并暴露 aria-busy/data-loading/disabled 防重复提交", () => {
    const html = renderView({ draft: draft(), value: dirtyValue, saving: true });
    const tag = audienceButtonTag(html, 'data-audience-save=""');
    expect(tag).toContain('type="submit"');
    expect(tag).toContain('aria-busy="true"');
    expect(tag).toContain('data-loading="true"');
    expect(tag).toContain('disabled=""');
    expect(html).toContain(
      'class="invisible inline-flex items-center gap-2" aria-hidden="true">保存受众</span>',
    );
    expect(html).toContain("保存受众中…");
    expect(html).not.toContain(">保存受众中…</button>");
  });

  it("保存结果说明与页面口径一致：恢复默认只改草稿，显式保存受众后才生效", () => {
    const html = renderView({ draft: restrictedDraft(["customer"], []) });
    expect(html).toContain(
      "“恢复默认”只把表单切换为默认开放并清空受限清单草稿，仍需点击“保存受众”才提交。",
    );
  });
});

describe("v4.3 S-06 / S-08：受众取消与字段错误关联", () => {
  it("422 field_errors 保留原始字段并可关联到模式、角色、用户控件", () => {
    const error = new ApiError(422, "VALIDATION_ERROR", "受众校验失败", "r-422", {
      field_errors: {
        mode: "受限模式不可用",
        role_keys: "角色不存在：ghost",
        user_ids: "用户不存在：ghost",
      },
    });
    const info = audienceErrorInfo(error);
    expect(info.fields).toEqual({
      mode: "受限模式不可用",
      role_keys: "角色不存在：ghost",
      user_ids: "用户不存在：ghost",
    });
    const html = renderView({
      value: { mode: "restricted", roleKeys: ["customer"], userIds: ["user_customer_a"] },
      error,
    });
    expect(html).toMatch(
      /role="radiogroup"[^>]*aria-invalid="true"[^>]*aria-describedby="[^"]+-mode-error"/,
    );
    expect(html).toMatch(/id="[^"]+-mode-error"[^>]*>受众模式：受限模式不可用/);
    const role = html.match(/<button[^>]*data-audience-role="customer"[^>]*>/)?.[0] ?? "";
    expect(role).toContain('aria-invalid="true"');
    expect(role).toContain('aria-describedby="');
    expect(html).toContain("角色清单：角色不存在：ghost");
    const user = html.match(/<button[^>]*data-audience-user="user_customer_a"[^>]*>/)?.[0] ?? "";
    expect(user).toContain('aria-invalid="true"');
    expect(user).toContain("-users-error");
    expect(html).toContain("用户清单：用户不存在：ghost");
  });

  it("普通脏草稿取消加载走 resolve 不报错；待核对锁定时取消仍保留核对失败与锁", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./mcp-audience-panel.tsx", import.meta.url)),
      "utf8",
    );
    expect(source).not.toContain("已取消加载最新；未保存的受众修改仍保留");
    expect(source).toContain("if (pending?.lockedBeforeVerify) {");
    expect(source).toContain("lockedBeforeVerify: feedback.locked");
    expect(source).toContain("pending?.resolve();");
    expect(source).toContain("已取消核对；保存结果仍待核对，当前输入保留，锁定未解除。");
  });
});
