import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/control-plane/errors";
import { saveButtonLabel, saveFeedbackSnapshot } from "@/lib/save-feedback/state";
import type { SaveFeedbackController } from "@/lib/save-feedback";
import type { DirtyFieldsState } from "@/lib/use-dirty-fields";
import type { PublicModel } from "@/types";

import {
  initialPublicModelSession,
  publicModelRebaseNotice,
  publicModelSessionReducer,
} from "./public-model-edit-session";
import {
  publicModelPermissions,
  type PublicModelForm,
  type PublicModelPermissions,
} from "./public-model-form";
import { PublicModelPageView, type PublicModelPageViewProps } from "./public-model-page";

const allow =
  (...granted: string[]) =>
  (permission: string) =>
    granted.includes(permission);

const FULL = publicModelPermissions(allow("public_models:write", "model_targets:write"));
const BASIC_ONLY = publicModelPermissions(allow("public_models:write"));
const TARGETS_ONLY = publicModelPermissions(allow("model_targets:write"));

function fixtureModel(patch: Partial<PublicModel> = {}): PublicModel {
  return {
    id: "pm_01",
    name: "glm-5.3",
    routing_mode: "failover",
    note: "主力对话模型",
    enabled: true,
    auto_generated: false,
    disabled_by_upstream: false,
    cooldown_until_ms: 0,
    availability: { state: "normal", cooldown_until_ms: 0, window_skip_until_ms: 0 },
    target_count: 1,
    targets: [
      {
        id: "mt_01",
        public_model_id: "pm_01",
        upstream_model_id: "um_01",
        upstream_model_name: "glm-5.3",
        upstream_name: "zai-01",
        priority: 1,
        weight: 1,
        when: "",
        enabled: true,
        upstream_model_enabled: true,
        version: 1,
      },
    ],
    created_at_ms: 1_000,
    version: 1,
    updated_at_ms: 1_000,
    window_skip: null,
    ...patch,
  };
}

function form(patch: Partial<PublicModelForm> = {}): PublicModelForm {
  return {
    name: "glm-5.3",
    routing_mode: "failover",
    note: "主力对话模型",
    enabled: true,
    members: [{ upstream_model_id: "um_01", priority: "1", weight: "", when: "" }],
    ...patch,
  };
}

function dirtyOf(...fields: (keyof PublicModelForm)[]): DirtyFieldsState<PublicModelForm> {
  const dirtyFields = new Set(fields);
  return {
    dirtyFields,
    dirtyCount: dirtyFields.size,
    isDirty: dirtyFields.size > 0,
    isDirtyField: (field) => dirtyFields.has(field),
  };
}

function feedbackOf(error?: unknown): SaveFeedbackController {
  const snapshot = saveFeedbackSnapshot({
    status: error === undefined ? "idle" : "error",
    slow: false,
    ...(error === undefined ? {} : { error }),
  });
  return {
    ...snapshot,
    pending: false,
    slow: false,
    buttonLabel: saveButtonLabel(false),
    error: error ?? null,
    verifying: false,
    reloadError: null,
    verify: async () => false,
    reset: () => {},
  };
}

function props(patch: Partial<PublicModelPageViewProps> = {}): PublicModelPageViewProps {
  return {
    model: fixtureModel(),
    form: form(),
    loadCandidates: async () => ({ items: [], total: 0, total_capped: false, next_offset: null }),
    fallbackNames: new Map([["um_01", "zai-01/glm-5.3"]]),
    dirty: dirtyOf(),
    memberDiffCount: 0,
    saving: false,
    feedback: feedbackOf(),
    reloadingLatest: false,
    onReloadLatest: () => {},
    permissions: FULL,
    closedMembers: new Set(),
    onFormChange: () => {},
    onMembersChange: () => {},
    onResetField: () => {},
    onResetAll: () => {},
    onSave: () => {},
    ...patch,
  };
}

function render(overrides: Partial<PublicModelPageViewProps>): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(MemoryRouter, null, createElement(PublicModelPageView, props(overrides))),
    ),
  );
}

function renderWithUpstreams(
  overrides: Partial<PublicModelPageViewProps>,
  upstreams: Array<{ id: string; name: string; key_count?: number }>,
): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["upstreams"], upstreams);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(MemoryRouter, null, createElement(PublicModelPageView, props(overrides))),
    ),
  );
}

function fieldsets(html: string): string[] {
  return [...html.matchAll(/<fieldset([^>]*)>/g)].map((match) => match[0]);
}

function saveButton(html: string): string {
  const matches = [...html.matchAll(/<button\b[\s\S]*?<\/button>/g)]
    .map((match) => match[0])
    .filter((button) => button.includes("保存"));
  expect(matches).toHaveLength(1);
  const button = matches[0];
  if (!button) throw new Error("没有找到保存按钮");
  return button;
}

function hasDisabledAttribute(button: string): boolean {
  return /\sdisabled(?:=""|(?=[\s>]))/.test(button);
}

describe("F31：公开模型页面按动作分权，不再整页一刀切", () => {
  it("单权无 targets 新建：允许成员为空，基本信息填好后保存可用", () => {
    const html = render({
      model: fixtureModel({ id: "new", name: "", targets: [], target_count: 0, version: 0 }),
      form: form({ name: "全新基础模型", members: [] }),
      permissions: BASIC_ONLY,
      dirty: dirtyOf("name"),
    });
    expect(fieldsets(html)[0]).not.toContain("disabled");
    expect(fieldsets(html)[2]).toContain("disabled");
    expect(html).toContain("创建时可先不添加成员");
    expect(html).toContain("model_targets:write");
    expect(hasDisabledAttribute(saveButton(html))).toBe(false);
  });

  it("单权基础角色：基本信息可编辑、保存可用，成员区禁用并写明缺 model_targets:write", () => {
    const html = render({
      permissions: BASIC_ONLY,
      form: form({ name: "glm-5.3-renamed" }),
      dirty: dirtyOf("name"),
    });
    const sets = fieldsets(html);
    expect(sets).toHaveLength(3);
    expect(sets[0]).not.toContain("disabled");
    expect(sets[1]).not.toContain("disabled");
    expect(sets[2]).toContain("disabled");
    expect(html).toContain('data-slot="targets-permission-alert"');
    expect(html).toContain("成员编排只读");
    expect(html).toContain("model_targets:write");
    expect(html).not.toContain("缺少权限，页面只读");
    expect(hasDisabledAttribute(saveButton(html))).toBe(false);
  });

  it("单权基础角色若草稿动了成员：禁止提交，按钮与保存栏点明缺哪个权限", () => {
    const html = render({
      permissions: BASIC_ONLY,
      form: form({
        members: [{ upstream_model_id: "um_01", priority: "3", weight: "", when: "" }],
      }),
      dirty: dirtyOf("members"),
    });
    expect(fieldsets(html)[2]).toContain("disabled");
    const save = saveButton(html);
    expect(hasDisabledAttribute(save)).toBe(true);
    expect(save).toContain("model_targets:write");
    expect(html).toMatch(/data-slot="save-blocked"[^>]*title="[^"]*model_targets:write/);
    expect(html).toContain("不能提交成员编排改动");
  });

  it("双权角色：基础与成员都可改，保存可用，不出现权限警告", () => {
    const html = render({
      permissions: FULL,
      form: form({
        name: "glm-5.3-dual",
        members: [{ upstream_model_id: "um_01", priority: "2", weight: "", when: "" }],
      }),
      dirty: dirtyOf("name", "members"),
    });
    for (const set of fieldsets(html)) expect(set).not.toContain("disabled");
    expect(html).not.toContain('data-slot="permission-alert"');
    expect(html).not.toContain('data-slot="targets-permission-alert"');
    expect(hasDisabledAttribute(saveButton(html))).toBe(false);
  });

  it("无 public_models:write 即便有 model_targets:write 也整页只读，按钮禁用并说明", () => {
    const html = render({
      permissions: TARGETS_ONLY,
      form: form({ name: "glm-5.3-readonly" }),
      dirty: dirtyOf("name"),
    });
    for (const set of fieldsets(html)) expect(set).toContain("disabled");
    expect(html).toContain('data-slot="permission-alert"');
    expect(html).toContain("缺少权限，页面只读");
    expect(html).toContain("public_models:write");
    expect(html).not.toContain("model_targets:write");
    const save = saveButton(html);
    expect(hasDisabledAttribute(save)).toBe(true);
    expect(save).toContain("public_models:write");
    expect(html).toContain("缺少权限 public_models:write，无法保存");
  });
});

describe("F35：公开模型页把已保存成员交给 E20 告警判定", () => {
  it("打开已有 conditional 模型，无需点选候选就按已保存 targets 显示多密钥告警", () => {
    const model = fixtureModel({
      routing_mode: "conditional",
      targets: [
        {
          ...fixtureModel().targets[0]!,
          upstream_model_id: "um_saved",
          upstream_name: "multi-upstream",
          upstream_model_name: "glm-5.3",
          when: 'request.tier == "pro"',
        },
        {
          ...fixtureModel().targets[0]!,
          id: "mt_02",
          upstream_model_id: "um_fallback",
          upstream_name: "multi-upstream",
          upstream_model_name: "glm-5.3-flash",
          priority: 2,
          when: "",
        },
      ],
      target_count: 2,
    });
    const html = renderWithUpstreams(
      {
        model,
        form: form({
          routing_mode: "conditional",
          members: [
            {
              upstream_model_id: "um_saved",
              priority: "1",
              weight: "",
              when: 'request.tier == "pro"',
            },
            { upstream_model_id: "um_fallback", priority: "2", weight: "", when: "" },
          ],
        }),
        fallbackNames: new Map([
          ["um_saved", "multi-upstream/glm-5.3"],
          ["um_fallback", "multi-upstream/glm-5.3-flash"],
        ]),
      },
      [{ id: "up_multi", name: "multi-upstream", key_count: 2 }],
    );
    expect(html).toContain('data-slot="e20-hint"');
    expect(html).toContain("每目标仅使用第一把密钥");
  });

  it("已保存上游都是单密钥时不出现告警", () => {
    const model = fixtureModel({
      routing_mode: "conditional",
      targets: [
        {
          ...fixtureModel().targets[0]!,
          upstream_model_id: "um_saved",
          upstream_name: "single-upstream",
          when: "",
        },
      ],
    });
    const html = renderWithUpstreams(
      {
        model,
        form: form({
          routing_mode: "conditional",
          members: [{ upstream_model_id: "um_saved", priority: "1", weight: "", when: "" }],
        }),
        fallbackNames: new Map([["um_saved", "single-upstream/glm-5.3"]]),
      },
      [{ id: "up_single", name: "single-upstream", key_count: 1 }],
    );
    expect(html).not.toContain('data-slot="e20-hint"');
  });
});

describe("F07：409 与加载最新后的核对提示保留本地草稿", () => {
  it("版本冲突明确提示并给加载最新入口，输入框仍是本地草稿", () => {
    const conflict = new ApiError(409, "CONFLICT", "公开模型已被其他人更新", "req_1", {
      latest_version: 2,
      updated_at_ms: 2_000,
    });
    const html = render({
      form: form({ note: "我的本地备注" }),
      dirty: dirtyOf("note"),
      feedback: feedbackOf(conflict),
    });
    expect(html).toContain("别人已经改过，这次没有生效");
    expect(html).toContain("版本 2");
    expect(html).toContain("加载最新内容");
    expect(html).toContain('value="我的本地备注"');
    expect(html).toContain("本地修改不会被清掉");
  });

  it("加载最新并重定基线后显示核对提示，继续编辑草稿且保存恢复可用", () => {
    let session = publicModelSessionReducer(initialPublicModelSession(), {
      type: "hydrate",
      key: "pm_01",
      model: fixtureModel(),
    });
    session = publicModelSessionReducer(session, {
      type: "patch",
      patch: { note: "我的本地备注" },
    });
    const latest = fixtureModel({
      version: 2,
      updated_at_ms: 2_000,
      name: "glm-5.3-server-renamed",
      note: "对方改过的备注",
    });
    session = publicModelSessionReducer(session, { type: "rebased", latest });
    const notice = publicModelRebaseNotice(session.recovery);
    expect(notice).not.toBeNull();
    const html = render({
      model: latest,
      form: session.draft,
      dirty: dirtyOf("note"),
      recoveryNotice: notice,
    });
    expect(html).toContain('data-slot="rebase-notice"');
    expect(html).toContain("我的本地备注");
    expect(html).toContain("glm-5.3-server-renamed");
    expect(html).not.toContain("别人已经改过，这次没有生效");
    expect(hasDisabledAttribute(saveButton(html))).toBe(false);
  });
});

// 编译期守卫：默认 props 的权限形状与 helper 对齐，避免以后退回整页双权。
const _permissionsType: PublicModelPermissions = FULL;
void _permissionsType;
