import { useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { reportBatchResult } from "@/lib/save-feedback/batch";
import { controlPlane } from "@/lib/control-plane";
import { announceSaveFailed } from "@/lib/save-feedback";
import type { UpstreamModel } from "@/types";

/**
 * 上游模型的「公开状态」（W11 票 83）。
 *
 * 公开状态不是持久字段，而是「这条上游模型有没有一条启用的直连别名」：直连别名
 * 就是自动注册的公开模型（auto_generated、名字 <上游>/<模型>、单成员恰好指向它）。
 * 判定只在后端 api/src/l05_service/auto_public.py，行上给 direct_public_model_id 与
 * public_state；前端不按名字拼，也不自己算状态。
 *
 * 切换复用公开模型的批量接口（PATCH /api/v1/public-models/batch，ids + action）：
 * 单条切换也走它（ids 只传一条），保存即下发沿用该端点既有路径。
 */

/** 行上的公开状态：公开 / 仅内部（有直连别名但关闭）/ 自定义（没有可切换的别名）。 */
export type PublicState = UpstreamModel["public_state"];

/** 判定与切换只需要行上这几列，列表行与测试夹具都能传。 */
export type PublicStateRow = Pick<
  UpstreamModel,
  "public_state" | "direct_public_model_id" | "enabled" | "upstream_id"
>;

export const PUBLIC_STATE_LABELS: Record<PublicState, string> = {
  public: "公开",
  internal: "仅内部",
  custom: "自定义",
};

/** 切换公开状态要下发的请求体：与公开模型批量接口的 ModelBulk 同形。 */
export interface PublicStateRequest {
  ids: string[];
  action: "enable" | "disable";
}

/** 请求由哪个控件发起：单行按钮与批量条共用一个 mutation，pending 文案必须只归因到实际发起者/目标。 */
export type PublicStateScope = "row" | "batch";

/** mutation 变量 = 下发请求体 + 发起来源。来源只用于 UI 归因，不发送给后端。 */
export interface PublicStateMutationVariables extends PublicStateRequest {
  scope: PublicStateScope;
}

/** TanStack mutation 在途时的最小状态形状（真实 MutationObserver 结果满足）。 */
export interface PublicStatePendingState {
  isPending: boolean;
  variables: PublicStateMutationVariables | undefined;
}

/** 单行按钮应执行的动作；custom 没有可切换的直连别名，不参与 pending。 */
export function publicStateRowAction(row: PublicStateRow): "enable" | "disable" | null {
  if (row.public_state === "custom" || !row.direct_public_model_id) return null;
  return row.public_state === "public" ? "disable" : "enable";
}

/**
 * 这个行按钮是否正在执行本次 mutation：
 * - 必须确有在途请求，且 variables.action 等于该行应有的动作（方向不能张冠李戴）；
 * - 目标必须是本行的直连别名 id；单行来源还必须是恰好一个 id；
 * - 其它行即使同为公开/隐藏也绝不显示进行中（可单独置灰防连点，但不是 loading）。
 */
export function publicStateRowPending(row: PublicStateRow, state: PublicStatePendingState): boolean {
  const action = publicStateRowAction(row);
  const variables = state.variables;
  const id = row.direct_public_model_id;
  if (!state.isPending || !variables || action === null || id === null || id === undefined) return false;
  if (variables.action !== action) return false;
  if (variables.scope === "row" && (variables.ids.length !== 1 || variables.ids[0] !== id)) return false;
  return variables.ids.includes(id);
}

/** 批量条上的动作按钮只在「批量来源 + 同方向」时转圈；单行请求不能让任何批量按钮假 loading。 */
export function publicStateBatchButtonPending(
  action: "enable" | "disable",
  state: PublicStatePendingState,
): boolean {
  const variables = state.variables;
  return state.isPending && variables?.scope === "batch" && variables.action === action;
}

/** 控件可用性依赖：公开模型写权限 + 所属上游渠道是否启用。 */
export interface PublicStateContext {
  canWrite: boolean;
  /** 所属上游渠道是否启用；实现必须真的按传入的上游 id 判断，不能忽略入参。 */
  upstreamEnabled: (upstreamId: string) => boolean;
}

export interface PublicStateControl {
  state: PublicState;
  /** 状态文案：公开 / 仅内部 / 自定义 */
  label: string;
  /** 对外可直接调用（绿点）；其余灰点 */
  publiclyCallable: boolean;
  /** 可切换的直连别名公开模型 id；没有可切换对象时为 null */
  publicModelId: string | null;
  /** 点击后下发的动作；null = 没有可切换对象 */
  action: "enable" | "disable" | null;
  disabled: boolean;
  /** 不可用原因（可用时为空串） */
  reason: string;
  /** 悬浮详情：当前语义 + 可执行动作 / 不可用原因 */
  detail: string;
}

const NO_PERMISSION = "需要公开模型写权限（public_models:write）才能切换公开状态";
const CUSTOM_REASON = "直连别名已被删除或改造成多成员组合，没有可切换对象；可在「模型管理 › 公开模型」页签管理";
const MODEL_OFF_REASON = "上游模型未启用，先启用它再切换公开状态";
const UPSTREAM_OFF_REASON = "上游渠道未启用，先启用所属上游渠道再切换公开状态";

/**
 * 一行的公开状态控件：颜色、动作与不可用原因（置灰四种情形）。
 *
 * 置灰优先级：没有写权限 → 没有可切换的直连别名（custom）→ 上游模型未启用 →
 * 上游渠道未启用。四种都不发出请求。
 */
export function publicStateControl(
  row: PublicStateRow,
  context: PublicStateContext,
): PublicStateControl {
  const state = row.public_state;
  const label = PUBLIC_STATE_LABELS[state];
  const publiclyCallable = state === "public";
  const publicModelId = row.direct_public_model_id ?? null;
  const reason = !context.canWrite
    ? NO_PERMISSION
    : publicModelId === null
      ? CUSTOM_REASON
      : !row.enabled
        ? MODEL_OFF_REASON
        : !context.upstreamEnabled(row.upstream_id)
          ? UPSTREAM_OFF_REASON
          : "";
  const disabled = reason !== "";
  const detail =
    reason !== ""
      ? label + "：" + reason
      : publiclyCallable
        ? "公开：外部可直接调用它的直连别名。点击设为隐藏：外部调不到该别名，自家公开模型的路由组合不受影响。"
        : "仅内部：外部调不到它的直连别名，自家公开模型的路由组合照常可用。点击设为公开，恢复对外直调。";
  return {
    state,
    label,
    publiclyCallable,
    publicModelId,
    action: disabled ? null : publiclyCallable ? "disable" : "enable",
    disabled,
    reason,
    detail,
  };
}

/** 单条切换的请求体：ids 只带这条直连别名；不可切换时返回 null（不发请求）。 */
export function publicStateRowRequest(
  row: PublicStateRow,
  context: PublicStateContext,
): PublicStateRequest | null {
  const control = publicStateControl(row, context);
  if (control.disabled || control.publicModelId === null || control.action === null) return null;
  return { ids: [control.publicModelId], action: control.action };
}

export interface PublicStateBatch extends PublicStateRequest {
  /** 选中但没有参与本次下发的行数（已置灰、没有别名、或已经是目标状态） */
  skipped: number;
}

/**
 * 批量「设为公开 / 设为隐藏」要下发的请求体：一次请求带所有可切换的直连别名 id。
 *
 * 只收还有可切换对象、且当前不是目标状态的行；其余计入 skipped，不假造 id。
 */
export function publicStateBatch(
  rows: PublicStateRow[],
  context: PublicStateContext,
  action: "enable" | "disable",
): PublicStateBatch {
  const ids = rows.flatMap((row) => {
    const request = publicStateRowRequest(row, context);
    if (request === null || request.action !== action) return [];
    return request.ids;
  });
  return { ids, action, skipped: rows.length - ids.length };
}

/**
 * 切换公开状态：复用公开模型批量接口，成功后报告结果并刷新两处列表。
 * 行内切换与批量切换共用同一个实例（pending 状态与刷新一次到位）。
 */
export function usePublicStateMutation() {
  const queryClient = useQueryClient();
  const inFlightRef = useRef(false);
  const mutation = useMutation({
    // scope 是前端 UI 归因；实际下发只保留接口约定的 ids + action。
    mutationFn: ({ ids, action }: PublicStateMutationVariables) =>
      controlPlane.models.bulkPublicModels({ ids, action }),
    onSuccess: (result) => {
      reportBatchResult(result);
      // 公开状态跟着直连别名走：上游模型行与公开模型行（含公开模型页）一起刷新。
      void queryClient.invalidateQueries({ queryKey: ["upstream-models"] });
      void queryClient.invalidateQueries({ queryKey: ["public-models"] });
    },
    onError: (error: Error) => announceSaveFailed(error),
  });
  // INT-02 / ERR-03：行内/批量共用一个 mutation；同步单飞锁防连点重复下发。
  const guardedMutate: typeof mutation.mutate = (request, options) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    mutation.mutate(request, {
      ...options,
      onSettled: () => {
        inFlightRef.current = false;
      },
    });
  };
  return { ...mutation, mutate: guardedMutate };
}

/** usePublicStateMutation 的返回类型：行内切换与批量按钮共用一个实例。 */
export type PublicStateMutation = ReturnType<typeof usePublicStateMutation>;
