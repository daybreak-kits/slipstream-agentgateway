import { describe, expect, it } from "vitest";

import {
  EMPTY_PUBLIC_MODEL_FORM,
  patchPayloadOf,
  permissionSaveBlockers,
  publicModelPermissions,
  validateForm,
  type PublicModelForm,
} from "./public-model-form";

const allow =
  (...granted: string[]) =>
  (permission: string) =>
    granted.includes(permission);

const BASELINE: PublicModelForm = {
  name: "glm-5.3",
  routing_mode: "failover",
  note: "主力对话模型",
  enabled: true,
  members: [{ upstream_model_id: "um_01", priority: "1", weight: "", when: "" }],
};

const changedMembers: PublicModelForm = {
  ...BASELINE,
  members: [{ upstream_model_id: "um_01", priority: "3", weight: "", when: "" }],
};

describe("F31：公开模型权限按真实 payload 与动作细分", () => {
  it("单权（只有 public_models:write）可改基础字段，保存载荷不带 targets", () => {
    const permissions = publicModelPermissions(allow("public_models:write"));
    expect(permissions).toMatchObject({ canWriteBasics: true, canWriteTargets: false });
    expect(permissions.missing).toEqual(["model_targets:write"]);
    const form = { ...BASELINE, name: "glm-renamed", note: "仅基础字段" };
    const payload = patchPayloadOf(form, BASELINE);
    expect(payload.name).toBe("glm-renamed");
    expect("targets" in payload).toBe(false);
    expect(permissionSaveBlockers(permissions, new Set(["name", "note"]))).toEqual([]);
  });

  it("单权无 targets 创建可保存，不要求至少一个成员，载荷也不带 targets", () => {
    const permissions = publicModelPermissions(allow("public_models:write"));
    const form = { ...EMPTY_PUBLIC_MODEL_FORM, name: "base-only-model" };
    expect(validateForm(form, { allowEmptyMembers: true })).toEqual([]);
    const payload = patchPayloadOf(form, null);
    expect(payload).toEqual({
      name: "base-only-model",
      routing_mode: "failover",
      note: "",
      enabled: true,
    });
    expect(permissionSaveBlockers(permissions, new Set(["name"]))).toEqual([]);
  });

  it("单权尝试改成员被阻断并精确说明缺 model_targets:write", () => {
    const permissions = publicModelPermissions(allow("public_models:write"));
    const blockers = permissionSaveBlockers(permissions, new Set(["members"]));
    expect(blockers).toHaveLength(1);
    expect(blockers[0]).toContain("model_targets:write");
    expect(blockers[0]).toContain("成员");
    // 校验层也会把真脏的 targets 放进载荷；权限阻断必须在使用它之前拦住。
    expect(patchPayloadOf(changedMembers, BASELINE).targets).toHaveLength(1);
  });

  it("双权可改基础与成员，权限齐全不阻断", () => {
    const permissions = publicModelPermissions(allow("public_models:write", "model_targets:write"));
    expect(permissions).toMatchObject({ canWriteBasics: true, canWriteTargets: true });
    expect(permissions.missing).toEqual([]);
    expect(permissionSaveBlockers(permissions, new Set(["name", "members"]))).toEqual([]);
    expect(patchPayloadOf(changedMembers, BASELINE).targets?.[0]?.priority).toBe(3);
  });

  it("缺 public_models:write 时整页不可保存；即便有 model_targets:write 也不能写", () => {
    const none = publicModelPermissions(() => false);
    expect(none).toMatchObject({ canWriteBasics: false, canWriteTargets: false });
    expect(none.missing).toEqual(["public_models:write", "model_targets:write"]);
    const targetsOnly = publicModelPermissions(allow("model_targets:write"));
    expect(targetsOnly).toMatchObject({ canWriteBasics: false, canWriteTargets: true });
    expect(targetsOnly.missing).toEqual(["public_models:write"]);
    for (const permissions of [none, targetsOnly]) {
      const blockers = permissionSaveBlockers(permissions, new Set());
      expect(blockers).toHaveLength(1);
      expect(blockers[0]).toContain("public_models:write");
    }
  });

  it("缺 targets 权的单权角色只改策略/启用也无需成员权限", () => {
    const permissions = publicModelPermissions(allow("public_models:write"));
    const form: PublicModelForm = { ...BASELINE, routing_mode: "weighted", enabled: false };
    const payload = patchPayloadOf(form, BASELINE);
    expect(payload.routing_mode).toBe("weighted");
    expect(payload.enabled).toBe(false);
    expect("targets" in payload).toBe(false);
    expect(permissionSaveBlockers(permissions, new Set(["routing_mode", "enabled"]))).toEqual([]);
  });
});
