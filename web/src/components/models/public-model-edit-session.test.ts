import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/control-plane/errors";
import type { PublicModel } from "@/types";

import {
  initialPublicModelSession,
  publicModelRebaseNotice,
  publicModelSaveRequest,
  publicModelSessionReducer,
  type PublicModelSaveRequest,
} from "./public-model-edit-session";

function updateRequestOf(request: PublicModelSaveRequest) {
  if (request.kind !== "update") throw new Error("预期是更新请求");
  return request;
}

function model(version: number, patch: Partial<PublicModel> = {}): PublicModel {
  return {
    id: "pm_01",
    name: "glm-5.3",
    routing_mode: "failover",
    note: "已保存的旧备注",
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
    version,
    updated_at_ms: version * 1_000,
    window_skip: null,
    ...patch,
  };
}

const target = (
  id: string,
  upstream_model_id: string,
  priority: number,
): PublicModel["targets"][number] => ({
  id,
  public_model_id: "pm_01",
  upstream_model_id,
  upstream_model_name: id === "mt_02" ? "glm-5.3-flash" : "glm-5.3",
  upstream_name: "zai-01",
  priority,
  weight: 1,
  when: "",
  enabled: true,
  upstream_model_enabled: true,
  version: 1,
});

describe("F07：公开模型编辑会话锁定草稿基线版本", () => {
  it("轮询拿到服务器 v2 时，基于 v1 的旧草稿仍只提交 version:v1，不静默绑定 v2", () => {
    let session = publicModelSessionReducer(initialPublicModelSession(), {
      type: "hydrate",
      key: "pm_01",
      model: model(1),
    });
    expect(session.baseVersion).toBe(1);
    expect(session.hydratedKey).toBe("pm_01");

    session = publicModelSessionReducer(session, {
      type: "patch",
      patch: { note: "基于 v1 的本地草稿" },
    });
    // 单条详情轮询送回 v2：同一编辑会话不得因此改绑版本或回灌覆盖草稿。
    const polled = publicModelSessionReducer(session, {
      type: "hydrate",
      key: "pm_01",
      model: model(2, { note: "轮询带回的新备注" }),
    });
    expect(polled).toBe(session);
    expect(polled.baseVersion).toBe(1);
    expect(polled.baseline?.note).toBe("已保存的旧备注");
    expect(polled.draft.note).toBe("基于 v1 的本地草稿");

    const request = publicModelSaveRequest(polled, false);
    expect(request.kind).toBe("update");
    const update = updateRequestOf(request).body;
    expect(update.version).toBe(1);
    expect(update.note).toBe("基于 v1 的本地草稿");
    // 成员没有改动，旧草稿的 PATCH 不应携带 targets 触发额外权限。
    expect("targets" in update).toBe(false);

    // 服务端按 version:v1 拒绝：409 带最新版本信息，本地草稿仍在会话里。
    const conflict = new ApiError(409, "CONFLICT", "公开模型已被其他人更新", "req_1", {
      latest_version: 2,
      updated_at_ms: 2_000,
    });
    expect(conflict.conflict()).toEqual({ latestVersion: 2, updatedAtMs: 2_000 });
    expect(polled.draft.note).toBe("基于 v1 的本地草稿");
  });

  it("非冲突正常保存成功后推进基线版本，下一次保存才带新版本", () => {
    let session = publicModelSessionReducer(initialPublicModelSession(), {
      type: "hydrate",
      key: "pm_01",
      model: model(1),
    });
    session = publicModelSessionReducer(session, {
      type: "patch",
      patch: { note: "本地正常保存" },
    });
    const first = updateRequestOf(publicModelSaveRequest(session, false));
    expect(first.body.version).toBe(1);

    const savedV2 = model(2, { note: "本地正常保存" });
    session = publicModelSessionReducer(session, { type: "saved", saved: savedV2 });
    expect(session.baseVersion).toBe(2);
    expect(session.baseline?.note).toBe("本地正常保存");
    expect(session.draft.note).toBe("本地正常保存");
    expect(session.recovery).toBeNull();

    session = publicModelSessionReducer(session, {
      type: "patch",
      patch: { name: "glm-5.3-next" },
    });
    const second = updateRequestOf(publicModelSaveRequest(session, false));
    expect(second.body.version).toBe(2);
    expect(second.body.name).toBe("glm-5.3-next");
  });

  it("409 后显式加载最新 v2：采纳未改字段、保留本地编辑为新基线脏项，不丢草稿", () => {
    let session = publicModelSessionReducer(initialPublicModelSession(), {
      type: "hydrate",
      key: "pm_01",
      model: model(1),
    });
    session = publicModelSessionReducer(session, {
      type: "patch",
      patch: { note: "我的本地备注" },
    });
    const latestV2 = model(2, {
      name: "glm-5.3-server-renamed",
      note: "对方改过的备注",
      targets: [target("mt_01", "um_01", 1), target("mt_02", "um_02", 2)],
      target_count: 2,
    });

    session = publicModelSessionReducer(session, { type: "rebased", latest: latestV2 });
    expect(session.baseVersion).toBe(2);
    // 新基线来自服务器 v2（含它新增的成员），未改字段全部采纳最新。
    expect(session.baseline?.name).toBe("glm-5.3-server-renamed");
    expect(session.baseline?.note).toBe("对方改过的备注");
    expect(session.draft.name).toBe("glm-5.3-server-renamed");
    expect(session.draft.members).toHaveLength(2);
    // 本地改过的备注原样保留，并相对新基线仍为未保存改动。
    expect(session.draft.note).toBe("我的本地备注");
    expect(session.recovery).not.toBeNull();
    expect(session.recovery?.latestVersion).toBe(2);
    expect(session.recovery?.overlappingFields).toEqual(["note"]);
    expect(session.recovery?.updatedFields).toContain("name");
    expect(session.recovery?.updatedFields).toContain("members");
    const notice = publicModelRebaseNotice(session.recovery);
    expect(notice).not.toBeNull();
    expect(notice).toContain("最新");
    expect(notice).toContain("本地修改");
    expect(notice).toContain("备注");

    const retry = updateRequestOf(publicModelSaveRequest(session, false)).body;
    expect(retry.version).toBe(2);
    expect(retry.name).toBe("glm-5.3-server-renamed");
    expect(retry.note).toBe("我的本地备注");
    // 成员在合并后与 v2 基线一致，不重发 targets，不会盖掉对方的成员改动。
    expect("targets" in retry).toBe(false);

    // 显式撤销全部才回到新基线，且不是自动覆盖草稿。
    session = publicModelSessionReducer(session, { type: "reset-all" });
    expect(session.draft.note).toBe("对方改过的备注");
  });

  it("新建会话以空表单和空版本启动，创建请求不带 version/targets", () => {
    let session = publicModelSessionReducer(initialPublicModelSession(), {
      type: "hydrate",
      key: "new",
      model: null,
    });
    session = publicModelSessionReducer(session, {
      type: "patch",
      patch: { name: "全新基础模型" },
    });
    expect(publicModelSaveRequest(session, true)).toEqual({
      kind: "create",
      body: {
        name: "全新基础模型",
        routing_mode: "failover",
        note: "",
        enabled: true,
      },
    });
  });
});
