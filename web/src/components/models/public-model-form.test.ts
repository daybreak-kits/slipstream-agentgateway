import { describe, expect, it } from "vitest";

import { patchPayloadOf, type PublicModelForm } from "./public-model-form";

/**
 * W11 票 85：整页公开模型 PATCH 的 enabled 只在真脏时携带。
 *
 * 后端只要请求体里出现 enabled 就会把 disabled_by_upstream 清零；被上游连带关闭的
 * 自动注册公开模型，任何一次「只改备注」的整页保存都会让它永久恢复对外可调用。
 */
const BASELINE: PublicModelForm = {
  name: "glm-5.3",
  routing_mode: "failover",
  note: "主力对话模型",
  enabled: false,
  members: [{ upstream_model_id: "um_01", priority: "1", weight: "", when: "" }],
};

describe("patchPayloadOf enabled 脏判定", () => {
  it("baseline 与草稿只差备注：载荷不带 enabled 键", () => {
    const payload = patchPayloadOf({ ...BASELINE, note: " 改过的备注 " }, BASELINE);
    expect("enabled" in payload).toBe(false);
    expect(payload.note).toBe("改过的备注");
    expect(payload.name).toBe("glm-5.3");
    expect(payload.targets).toHaveLength(1);
    expect(payload.targets[0]?.upstream_model_id).toBe("um_01");
  });

  it("baseline 关闭、草稿启用：载荷带 enabled: true", () => {
    const payload = patchPayloadOf({ ...BASELINE, enabled: true }, BASELINE);
    expect(payload.enabled).toBe(true);
    expect("enabled" in payload).toBe(true);
  });

  it("baseline 启用、草稿关闭：载荷带 enabled: false", () => {
    const payload = patchPayloadOf(
      { ...BASELINE, enabled: false },
      { ...BASELINE, enabled: true },
    );
    expect(payload.enabled).toBe(false);
  });

  it("新建（baseline 为空）：载荷必带 enabled", () => {
    const enabledPayload = patchPayloadOf({ ...BASELINE, enabled: true }, null);
    expect(enabledPayload.enabled).toBe(true);
    const omittedBaseline = patchPayloadOf({ ...BASELINE, enabled: false });
    expect(omittedBaseline.enabled).toBe(false);
  });
});
