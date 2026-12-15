/**
 * 票 134：上游详情「路由与模型」面板的批量能力（与模型管理页上游模型页签同一口径）。
 *
 * 勾选列同时服务两类批量：上游模型的启用/关闭/删除走上游模型批量端点，
 * 公开状态批量走公开模型批量端点。两类的权限键互相独立，所以勾选列的显形是
 * 「任一为真」，批量条里的按钮各自按自己的键显形——只按上游模型写权限显形，
 * 会让只有公开模型写权限的角色连公开状态批量一起失去。
 */
export interface ModelsPanelBatch {
  /** 勾选列是否显形。 */
  showSelection: boolean;
  /** 批量启用 / 批量关闭 / 批量删除（upstream_models:write）。 */
  upstreamActions: boolean;
  /** 公开状态批量：设为公开 / 设为隐藏（public_models:write）。 */
  publicState: boolean;
}

export function modelsPanelBatch(canWrite: boolean, canPublicState: boolean): ModelsPanelBatch {
  return {
    showSelection: canWrite || canPublicState,
    upstreamActions: canWrite,
    publicState: canPublicState,
  };
}

/** 批量删除确认标题（规范 10.3 普通确认：标题写「删除选中的 N 个 …？」）。 */
export function batchDeleteTitle(count: number): string {
  return "删除选中的 " + count + " 个上游模型？";
}

/** 批量删除确认说明：写明条数、后果与「任一条不可删则整批不删」（后端整批 409）。 */
export function batchDeleteDescription(count: number): string {
  return (
    "将删除这 " +
    count +
    " 个上游模型：自动生成的直连成员随之清理；仍被公开模型引用的会删不掉，" +
    "任一条不可删则整批都不会删除。此操作不可逆。"
  );
}
