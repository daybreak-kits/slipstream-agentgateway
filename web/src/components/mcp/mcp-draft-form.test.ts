import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { McpApprovedSourceOut } from "@/generated/contract";
import { ApiError } from "@/lib/control-plane/errors";

import {
  buildDraftPayload,
  draftSnapshotDiffFields,
  initialDraftFormValues,
  sourceKeyOf,
  uncertainDraftVerifyOutcome,
} from "./draft-form-values";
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
    const html = renderForm({
      initialValues: { ...initialDraftFormValues(SOURCE), name: "文档检索" },
    });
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
    expect(html).not.toContain('name="access_token"');
    expect(html).not.toContain("启用服务");
  });

  it("初始值/提交载荷只保留模板键并把整数与布尔值转成 JSON 类型，非法整数原样交后端拒绝", () => {
    const initial = initialDraftFormValues(SOURCE);
    expect(initial.name).toBe("");
    expect(initial.sourceKey).toBe(sourceKeyOf(SOURCE));
    expect(initial.params).toEqual({
      collection: "",
      max_results: "5",
      read_only: true,
      scope: "public",
    });
    const payload = buildDraftPayload(
      {
        ...initial,
        name: " 文档检索 ",
        description: " 说明 ",
        params: { ...initial.params, collection: "handbook", max_results: "8" },
      },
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
      {
        ...initial,
        name: "文档检索",
        params: { ...initial.params, collection: "handbook", max_results: "evil-not-integer" },
      },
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
    const conflict = new ApiError(409, "CONFLICT", "别人已经改过，这次没有生效", "", {
      latest_version: 2,
      updated_at_ms: 1_767_000_000_000,
      your_version: 1,
    });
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

describe("final review F2/F03：离线元数据编辑与不确定写入", () => {
  const offlineDraft = {
    id: "mcp_doc",
    name: "文档检索",
    description: "搜索团队知识库",
    source_id: "official-docs",
    source_version: "1.2.0",
    source_state: "unavailable",
    params: { collection: "handbook", max_results: 5, read_only: true },
    version: 4,
  } as unknown as import("@/generated/contract").McpServiceDraftOut;

  it("来源不可验证时仅保留原来源、版本与存储参数，名称和说明可修改后作为元数据保存载荷", () => {
    const initial = initialDraftFormValues(null, offlineDraft);
    expect(initial.sourceKey).toBe("official-docs@1.2.0");
    expect(initial.params).toEqual({});
    expect(initial.preservedDraft).toEqual({
      source_id: "official-docs",
      source_version: "1.2.0",
      params: { collection: "handbook", max_results: 5, read_only: true },
    });
    const payload = buildDraftPayload(
      { ...initial, name: " 新名称 ", description: " 新说明 " },
      null,
    );
    expect(payload).toEqual({
      name: "新名称",
      description: "新说明",
      source_id: "official-docs",
      source_version: "1.2.0",
      params: { collection: "handbook", max_results: 5, read_only: true },
    });
    expect(payload.params.max_results).toBe(5);
    expect(payload.params.read_only).toBe(true);
  });

  it("离线编辑真实 SSR 只读展示已保存来源和参数，名称说明仍可编辑且不显示可改参数控件", () => {
    const initial = initialDraftFormValues(null, offlineDraft);
    const offlineHtml = renderForm({
      mode: "edit",
      sources: [],
      initialValues: initial,
      editingDraft: offlineDraft,
    });
    expect(offlineHtml).toContain("当前草稿的来源版本暂不可验证");
    expect(offlineHtml).toContain("已保存的来源与参数（只读保留）");
    expect(offlineHtml).toContain("official-docs");
    expect(offlineHtml).toContain("1.2.0");
    expect(offlineHtml).toContain("handbook");
    expect(offlineHtml).toContain(">5</dd>");
    expect(offlineHtml).not.toContain('id="mcp-param-collection"');
    expect(offlineHtml).not.toContain('id="mcp-param-max_results"');
    expect(offlineHtml).toMatch(/<input[^>]*id="mcp-service-name"(?![^>]*disabled="")[^>]*>/);
    expect(offlineHtml).toMatch(
      /<textarea[^>]*id="mcp-service-description"(?![^>]*disabled="")[^>]*>/,
    );
    expect(offlineHtml).toMatch(
      /<button[^>]*type="submit"(?![^>]*disabled="")[^>]*>保存草稿<\/button>/,
    );
    expect(offlineHtml).not.toContain("来源模板外的参数不会被沿用");

    // Catalog recovery alone must not silently swap the preserved raw params for defaults.
    const restoredHtml = renderForm({
      mode: "edit",
      sources: [SOURCE],
      initialValues: initial,
      editingDraft: offlineDraft,
    });
    expect(restoredHtml).toContain("来源目录已恢复");
    expect(restoredHtml).toContain("已保存的来源与参数（只读保留）");
    expect(restoredHtml).not.toContain('id="mcp-param-collection"');
  });

  it.each([
    ["timeout", "请求超时"],
    ["network_error", "连接中断，结果不确定"],
    ["response_lost", "响应丢失，结果不确定"],
  ])("ApiError(0,%s) 明确结果不确定、锁定保存并保留输入（%s）", (code, title) => {
    const initial = initialDraftFormValues(SOURCE);
    const html = renderForm({
      mode: "create",
      initialValues: { ...initial, name: "保留的名称", description: "保留的说明" },
      error: new ApiError(0, code, "transport failed"),
      onReload: () => {},
    });
    expect(html).toContain('data-mcp-draft-uncertain=""');
    expect(html).toContain(title);
    expect(html).toContain("服务端可能已生效；请先刷新核对再决定是否重试。");
    expect(html).toContain("当前填写的名称、说明与参数仍保留");
    expect(html).toContain("刷新核对");
    expect(html).toContain('value="保留的名称"');
    expect(html).not.toContain("保存失败");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*\sdisabled=""[^>]*>/);
    expect(html).toMatch(/<input[^>]*id="mcp-service-name"[^>]*\sdisabled=""[^>]*>/);
  });

  it("422 仍是可修正的普通保存失败，不进入结果不确定锁", () => {
    const initial = initialDraftFormValues(SOURCE);
    const html = renderForm({
      mode: "create",
      initialValues: {
        ...initial,
        name: "待校验草稿",
        params: { ...initial.params, collection: "x" },
      },
      error: new ApiError(422, "VALIDATION_ERROR", "校验失败", "", {
        field_errors: { collection: "至少 2 个字符" },
      }),
    });
    expect(html).not.toContain('data-mcp-draft-uncertain=""');
    expect(html).toContain("保存失败");
    expect(html).toMatch(/<input[^>]*id="mcp-service-name"(?![^>]*disabled="")[^>]*>/);
    expect(html).toMatch(/<button[^>]*type="submit"(?![^>]*disabled="")[^>]*>保存草稿<\/button>/);
  });
});

describe("P-02：结果不确定的编辑保存，核对不能用旧值冒充已保存", () => {
  it("任何不确定写核对都保留本地表单；仅版本号相等时判定仍是旧版本，前进不推定本次成功", () => {
    expect(uncertainDraftVerifyOutcome(true, 3, 3)).toBe("preserve-server-current");
    expect(uncertainDraftVerifyOutcome(false, 3, 3)).toBe("not-uncertain");
    expect(uncertainDraftVerifyOutcome(true, 3, 4)).toBe("preserve-server-advanced");
    expect(uncertainDraftVerifyOutcome(false, 3, 4)).toBe("not-uncertain");
    expect(uncertainDraftVerifyOutcome(true, 3, null)).toBe("preserve-server-missing");
    expect(uncertainDraftVerifyOutcome(true, undefined, 3)).toBe("preserve-server-advanced");
  });

  it("核对后明确告知服务器仍是旧版本且草稿保留、未重放；notice 不写成成功保存", () => {
    const html = renderForm({
      mode: "edit",
      verificationNotice: {
        title: "核对完成：服务器仍是旧版本",
        detail:
          "服务器草稿仍为版本 v3，未写入本次保存。你的未保存草稿已保留，锁定已解除且不会自动重放请求。",
      },
    });
    expect(html).toContain('data-mcp-verify-notice=""');
    expect(html).toContain("核对完成：服务器仍是旧版本");
    expect(html).toContain("未写入本次保存");
    expect(html).toContain("不会自动重放请求");
    expect(html).not.toContain("已保存并立即生效");
    expect(html).not.toContain("保存成功");
  });

  it("服务器已前进时并排给出服务器快照与实时字段差异，两个决定都需用户显式点击", () => {
    const initial = initialDraftFormValues(SOURCE);
    const local = {
      ...initial,
      name: "我本地未保存的名称",
      description: "本地说明",
      params: { ...initial.params, collection: "local-collection", max_results: "7" },
    };
    const server = {
      ...initial,
      name: "管理员 B 已保存的名称",
      description: "服务器上已落库的说明",
      params: { ...initial.params, collection: "server-collection", max_results: "11" },
    };
    const html = renderForm({
      mode: "edit",
      initialValues: local,
      verificationNotice: {
        title: "核对完成：服务器已有较新版本，本地草稿仍保留",
        detail: "不能据此推定本次写入已落库；请对照后显式选择。",
        server: { version: 4, values: server },
      },
      onAdoptLatest: () => undefined,
      onKeepLocal: () => undefined,
    });
    expect(html).toContain('data-mcp-verify-notice=""');
    expect(html).toContain("本地草稿仍保留");
    expect(html).not.toContain("保存成功");
    expect(html).not.toContain("已保存并立即生效");
    expect(html).toContain('value="我本地未保存的名称"');
    expect(html).toContain("本地说明");
    expect(html).toContain('value="local-collection"');
    expect(html).toContain('data-mcp-server-snapshot=""');
    expect(html).toContain('data-mcp-server-version="v4"');
    expect(html).toContain("管理员 B 已保存的名称");
    expect(html).toContain("服务器上已落库的说明");
    expect(html).toContain("server-collection");
    expect(html).toContain(">11<");
    expect(html).toContain("服务名称、说明、已声明参数");
    expect(html).toMatch(
      /<button[^>]*data-mcp-adopt-latest=""[^>]*>放弃本地草稿并采用服务器最新<\/button>/,
    );
    expect(html).toMatch(/<button[^>]*data-mcp-keep-local=""[^>]*>保留本地草稿继续编辑<\/button>/);
  });

  it("服务器快照与本地值一致时明确显示未发现字段差异，但仍不自动替换", () => {
    const initial = initialDraftFormValues(SOURCE);
    expect(draftSnapshotDiffFields(initial, structuredClone(initial))).toEqual([]);
    expect(
      draftSnapshotDiffFields(
        {
          ...initial,
          name: "本地名",
          description: "本地说明",
          params: { ...initial.params, max_results: "7" },
        },
        {
          ...initial,
          name: "服务器名",
          description: "服务器说明",
          params: { ...initial.params, max_results: "9" },
        },
      ),
    ).toEqual(["服务名称", "说明", "已声明参数"]);
  });
});
