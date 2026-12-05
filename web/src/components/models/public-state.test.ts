import { describe, expect, it } from "vitest";

import { ACTION_ICONS, ACTION_TONES } from "@/lib/icons";

import {
  PUBLIC_STATE_LABELS,
  publicStateBatch,
  publicStateControl,
  publicStateRowRequest,
  type PublicStateContext,
  type PublicStateRow,
} from "./public-state";

/**
 * W11 票 83：上游模型的「公开状态」列与批量切换。
 *
 * 公开状态由后端派生（auto_public.py 的判定），前端只按 public_state /
 * direct_public_model_id 渲染与下发，不按名字自行判断。
 */
const WRITABLE: PublicStateContext = { canWrite: true, upstreamEnabled: () => true };

function rowOf(partial: Partial<PublicStateRow> = {}): PublicStateRow {
  return {
    public_state: "public",
    direct_public_model_id: "pmdl_direct",
    enabled: true,
    upstream_id: "ups_test",
    ...partial,
  };
}

function contextOf(partial: Partial<PublicStateContext> = {}): PublicStateContext {
  return { ...WRITABLE, ...partial };
}

describe("publicStateControl", () => {
  it("三种状态：公开=可直调（绿点），仅内部与自定义=不可直调（灰点）", () => {
    expect(PUBLIC_STATE_LABELS).toEqual({ public: "公开", internal: "仅内部", custom: "自定义" });
    expect(publicStateControl(rowOf(), WRITABLE).publiclyCallable).toBe(true);
    expect(publicStateControl(rowOf({ public_state: "internal" }), WRITABLE).publiclyCallable).toBe(
      false,
    );
    expect(
      publicStateControl(rowOf({ public_state: "custom", direct_public_model_id: null }), WRITABLE)
        .publiclyCallable,
    ).toBe(false);
  });

  it("公开行点一下是设为隐藏；仅内部行点一下是设为公开", () => {
    const open = publicStateControl(rowOf(), WRITABLE);
    expect(open.disabled).toBe(false);
    expect(open.reason).toBe("");
    expect(open.action).toBe("disable");
    expect(open.detail).toContain("设为隐藏");

    const internal = publicStateControl(rowOf({ public_state: "internal" }), WRITABLE);
    expect(internal.disabled).toBe(false);
    expect(internal.action).toBe("enable");
    expect(internal.detail).toContain("设为公开");
  });

  it("单条切换只带这条直连别名（ids 一条 + action）", () => {
    expect(publicStateRowRequest(rowOf(), WRITABLE)).toEqual({
      ids: ["pmdl_direct"],
      action: "disable",
    });
    expect(publicStateRowRequest(rowOf({ public_state: "internal" }), WRITABLE)).toEqual({
      ids: ["pmdl_direct"],
      action: "enable",
    });
  });

  it("置灰一：直连别名已被改造成组合（没有可切换对象）", () => {
    const control = publicStateControl(
      rowOf({ public_state: "custom", direct_public_model_id: null }),
      WRITABLE,
    );
    expect(control.disabled).toBe(true);
    expect(control.action).toBeNull();
    expect(control.detail).toBe("自定义：" + control.reason);
    expect(control.reason).toContain("直连别名");
    expect(control.reason).toContain("公开模型");
    expect(publicStateRowRequest(rowOf({ direct_public_model_id: null }), WRITABLE)).toBeNull();
  });

  it("置灰二：上游模型未启用", () => {
    const control = publicStateControl(rowOf({ enabled: false }), WRITABLE);
    expect(control.disabled).toBe(true);
    expect(control.reason).toContain("上游模型未启用");
    expect(control.detail).toContain("上游模型未启用");
    expect(publicStateRowRequest(rowOf({ enabled: false }), WRITABLE)).toBeNull();
  });

  it("置灰三：上游渠道未启用", () => {
    const context = contextOf({ upstreamEnabled: (upstreamId) => upstreamId !== "ups_test" });
    const control = publicStateControl(rowOf(), context);
    expect(control.disabled).toBe(true);
    expect(control.reason).toContain("上游渠道未启用");
    expect(publicStateRowRequest(rowOf(), context)).toBeNull();
    // 其它渠道的行不受影响。
    expect(publicStateControl(rowOf({ upstream_id: "ups_other" }), context).disabled).toBe(false);
  });

  it("置灰四：没有公开模型写权限", () => {
    const context = contextOf({ canWrite: false });
    const control = publicStateControl(rowOf(), context);
    expect(control.disabled).toBe(true);
    expect(control.reason).toContain("public_models:write");
    expect(publicStateRowRequest(rowOf(), context)).toBeNull();
  });

  it("置灰优先级：无权限 > 没有可切换对象 > 上游模型未启用 > 上游渠道未启用", () => {
    const noAlias = { public_state: "custom" as const, direct_public_model_id: null };
    const allOff = contextOf({ canWrite: false, upstreamEnabled: () => false });
    expect(publicStateControl(rowOf({ ...noAlias, enabled: false }), allOff).reason).toContain(
      "public_models:write",
    );
    expect(
      publicStateControl(
        rowOf({ ...noAlias, enabled: false }),
        contextOf({
          upstreamEnabled: () => false,
        }),
      ).reason,
    ).toContain("直连别名");
    expect(
      publicStateControl(
        rowOf({ enabled: false }),
        contextOf({
          upstreamEnabled: () => false,
        }),
      ).reason,
    ).toContain("上游模型未启用");
  });
});

describe("publicStateBatch", () => {
  const rows: PublicStateRow[] = [
    rowOf({ public_state: "public", direct_public_model_id: "pmdl_public" }),
    rowOf({ public_state: "internal", direct_public_model_id: "pmdl_internal" }),
    rowOf({ public_state: "custom", direct_public_model_id: null }),
    rowOf({ public_state: "internal", direct_public_model_id: "pmdl_off", enabled: false }),
    rowOf({ public_state: "public", direct_public_model_id: "pmdl_upstream_off" }),
  ];
  const context = contextOf({
    upstreamEnabled: (upstreamId) => upstreamId !== "ups_off",
  });

  it("设为公开：一次请求下发所有可切换的隐藏行，跳过置灰与已在目标状态的行", () => {
    const batch = publicStateBatch(rows, context, "enable");
    expect(batch).toEqual({ ids: ["pmdl_internal"], action: "enable", skipped: 4 });
  });

  it("设为隐藏：只带当前公开的直连别名", () => {
    const batch = publicStateBatch(
      rows.map((row, index) => (index === 4 ? { ...row, upstream_id: "ups_off" } : row)),
      context,
      "disable",
    );
    expect(batch).toEqual({ ids: ["pmdl_public"], action: "disable", skipped: 4 });
  });

  it("没有写权限时不选任何行（不发请求）", () => {
    const batch = publicStateBatch(rows, contextOf({ canWrite: false }), "disable");
    expect(batch.ids).toEqual([]);
    expect(batch.skipped).toBe(rows.length);
  });

  it("没有可切换行时 ids 为空、skipped 为全量", () => {
    const onlyCustom = [rowOf({ public_state: "custom", direct_public_model_id: null })];
    expect(publicStateBatch(onlyCustom, context, "enable").ids).toEqual([]);
    expect(publicStateBatch([], context, "enable")).toEqual({
      ids: [],
      action: "enable",
      skipped: 0,
    });
  });
});

describe("公开状态动作按钮的图标与语义色（W11 票 85）", () => {
  it("公开=Globe/success，隐藏=EyeOff/warning：与 enable/disable 语义一致", () => {
    expect(ACTION_ICONS.publish).toBeDefined();
    expect(ACTION_ICONS.unpublish).toBeDefined();
    // 详情/查看已占用 Eye，隐藏必须另选图标（EyeOff），不能与「查看」同形。
    expect(ACTION_ICONS.unpublish).not.toBe(ACTION_ICONS.view);
    expect(ACTION_ICONS.publish).not.toBe(ACTION_ICONS.view);
    expect(ACTION_TONES.publish).toBe("success");
    expect(ACTION_TONES.unpublish).toBe("warning");
  });
});
