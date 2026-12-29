import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { McpApprovedSourceOut } from "@/generated/contract";
import { ApiError } from "@/lib/control-plane/errors";

import { buildDraftPayload, initialDraftFormValues, sourceKeyOf } from "./draft-form-values";
import { McpDraftForm } from "./mcp-draft-form";

const SOURCE: McpApprovedSourceOut = {
  source_id: "official-docs",
  version: "1.2.0",
  kind: "managed_package",
  publisher: "Slipstream 官方",
  digest: "sha256:" + "a".repeat(64),
  protection_level: "container",
  availability: "available",
  unavailable_reason: "",
  param_schema: [
    {
      key: "collection",
      label: "知识库集合",
      kind: "string",
      required: true,
      description: "要检索的集合名称",
      default: null,
      choices: [],
      min_length: 2,
      max_length: 64,
      minimum: null,
      maximum: null,
    },
    {
      key: "max_results",
      label: "最大结果数",
      kind: "integer",
      required: false,
      description: "",
      default: 5,
      choices: [],
      min_length: null,
      max_length: null,
      minimum: 1,
      maximum: 50,
    },
    {
      key: "read_only",
      label: "只读访问",
      kind: "boolean",
      required: false,
      description: "",
      default: true,
      choices: [],
      min_length: null,
      max_length: null,
      minimum: null,
      maximum: null,
    },
    {
      key: "scope",
      label: "检索范围",
      kind: "enum",
      required: false,
      description: "",
      default: "public",
      choices: ["public", "team"],
      min_length: null,
      max_length: null,
      minimum: null,
      maximum: null,
    },
  ],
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

function renderForm(overrides: Partial<Parameters<typeof McpDraftForm>[0]> = {}): string {
  const initial = initialDraftFormValues(SOURCE);
  return renderToStaticMarkup(
    createElement(McpDraftForm, {
      mode: "create",
      sources: [SOURCE],
      initialValues: initial,
      editingDraft: null,
      saving: false,
      error: null,
      onReload: () => {},
      onSubmit: () => {},
      onCancel: () => {},
      ...overrides,
    }),
  );
}

describe("ticket 03：MCP 服务草稿表单只编辑模板声明的非敏感参数", () => {
  it("按来源模板生成普通参数控件与秘密槽位声明，不出现自由命令/环境变量/秘密输入框", () => {
    const html = renderForm({ initialValues: { ...initialDraftFormValues(SOURCE), name: "文档检索" } });
    expect(html).toContain("登记服务草稿");
    expect(html).toContain("知识库集合");
    expect(html).toContain("最大结果数");
    expect(html).toContain("只读访问");
    expect(html).toContain("检索范围");
    expect(html).toContain("访问令牌");
    expect(html).toContain("秘密槽位");
    expect(html).not.toContain("启动命令");
    expect(html).not.toContain("环境变量");
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain("name=\"access_token\"");
    expect(html).not.toContain("启用服务");
  });

  it("初始值/提交载荷只保留模板键并把整数与布尔值转成 JSON 类型，非法整数原样交后端拒绝", () => {
    const initial = initialDraftFormValues(SOURCE);
    expect(initial.name).toBe("");
    expect(initial.sourceKey).toBe(sourceKeyOf(SOURCE));
    expect(initial.params).toEqual({ collection: "", max_results: "5", read_only: true, scope: "public" });
    const payload = buildDraftPayload(
      { ...initial, name: " 文档检索 ", description: " 说明 ", params: { ...initial.params, collection: "handbook", max_results: "8" } },
      SOURCE,
    );
    expect(payload).toEqual({
      name: "文档检索",
      description: "说明",
      source_id: "official-docs",
      source_version: "1.2.0",
      params: { collection: "handbook", max_results: 8, read_only: true, scope: "public" },
    });
    const bad = buildDraftPayload(
      { ...initial, name: "文档检索", params: { ...initial.params, collection: "handbook", max_results: "evil-not-integer" } },
      SOURCE,
    );
    expect(bad.params).toMatchObject({ max_results: "evil-not-integer" });
  });

  it("非法参数的字段级错误显示在对应控件下，且保留用户已填内容", () => {
    const error = new ApiError(
      422,
      "VALIDATION_ERROR",
      "MCP 服务草稿校验失败：请修正标记的字段后重试",
      "",
      {
        errors: ["params.max_results：必须是整数"],
        field_errors: { "params.max_results": "必须是整数" },
      },
    );
    const initial = initialDraftFormValues(SOURCE);
    const html = renderForm({
      initialValues: {
        ...initial,
        name: "保留中的服务名",
        description: "保留中的说明",
        params: { ...initial.params, collection: "handbook", max_results: "evil-not-integer" },
      },
      error,
    });
    expect(html).toContain('value="保留中的服务名"');
    expect(html).toContain("保留中的说明");
    expect(html).toContain('value="evil-not-integer"');
    expect(html).toContain("必须是整数");
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain("mcp-param-max_results-error");
    expect(html).toContain("evil-not-integer");
  });

  it("版本冲突提示别人已改过并提供重新加载，当前输入完整保留", () => {
    const conflict = new ApiError(
      409,
      "CONFLICT",
      "别人已经改过，这次没有生效",
      "",
      { latest_version: 2, updated_at_ms: 1_767_000_000_000, your_version: 1 },
    );
    const initial = initialDraftFormValues(SOURCE);
    const html = renderForm({
      mode: "edit",
      editingDraft: {
        id: "mcp_1",
        name: "文档检索",
        description: "",
        source_id: "official-docs",
        source_version: "1.2.0",
        source_kind: "managed_package",
        source_publisher: "Slipstream 官方",
        source_digest: SOURCE.digest,
        source_protection_level: "container",
        source_state: "available",
        source_state_reason: "",
        params: { collection: "handbook", max_results: 5, read_only: true, scope: "public" },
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
          observed_at_ms: 1,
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
        runtime_config_revision: 1,
        version: 1,
        created_by: "admin",
        updated_by: "admin",
        created_at_ms: 1,
        updated_at_ms: 1,
        secret_bindings: [],
      },
      initialValues: {
        ...initial,
        name: "我改到一半的名字",
        description: "我填写的新说明",
        params: { ...initial.params, collection: "handbook", max_results: "7" },
      },
      error: conflict,
    });
    expect(html).toContain('value="我改到一半的名字"');
    expect(html).toContain("我填写的新说明");
    expect(html).toContain('value="handbook"');
    expect(html).toContain('value="7"');
    expect(html).toContain("别人已经改过，这次没有生效");
    expect(html).toContain("加载最新内容");
    expect(html).toContain("你填写的内容还在");
  });
});
