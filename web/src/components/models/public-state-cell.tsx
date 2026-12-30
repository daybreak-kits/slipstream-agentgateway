import { useState } from "react";

import { ActionButton } from "@/components/ui/action-button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { HoverInfo } from "@/components/ui/hover-info";
import { cn } from "@/lib/utils";
import type { ModelBatchResult } from "@/types";

import {
  publicStateBatch,
  publicStateBatchButtonPending,
  publicStateControl,
  publicStateRowRequest,
  type PublicStateBatch,
  type PublicStateContext,
  type PublicStateMutation,
  type PublicStateRequest,
  type PublicStateRow,
} from "./public-state";

/**
 * 「公开状态」列的单元格（W11 票 83；票 85 拆成「只读徽标 + 显式动作按钮」）。
 *
 * 徽标只表达状态（公开 / 仅内部 / 自定义：彩点 + 文案 + 原有悬浮说明），不再承担点击；
 * 切换入口是旁边的「隐藏 / 公开」按钮（公开 → 隐藏，仅内部 → 公开），动作文案与图标一一对应。
 *
 * 不可切换的情形：没有可切换的直连别名（state=custom）时不渲染动作按钮，只留徽标；
 * 有别名但没有写权限 / 上游模型未启用 / 上游渠道未启用时按钮置灰，原因放在 title 与
 * 徽标悬浮提示里；置灰或 pending 时点击不发请求。
 */
export function PublicStateCell({
  row,
  context,
  pending,
  busy = false,
  onToggle,
}: {
  row: PublicStateRow;
  context: PublicStateContext;
  /** 此按钮确实是本次 mutation 的目标（仅目标行、且动作方向一致）才为 true。 */
  pending: boolean;
  /** 任一公开状态切换在途：非目标行只置灰并说明原因，不伪装成自己的 loading。 */
  busy?: boolean;
  onToggle: (request: PublicStateRequest) => void;
}) {
  const control = publicStateControl(row, context);
  return (
    <span className="inline-flex items-center gap-1.5">
      <HoverInfo side="top" align="start" label={control.detail} content={control.detail}>
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              control.publiclyCallable ? "bg-success" : "bg-faint",
            )}
          />
          <span className="text-2sm text-body">{control.label}</span>
        </span>
      </HoverInfo>
      {/* 没有可切换的直连别名（state=custom）时只留徽标：动作按钮没有可下发的对象。 */}
      {control.state !== "custom" && control.publicModelId !== null ? (
        <ActionButton
          action={control.publiclyCallable ? "unpublish" : "publish"}
          size="sm"
          disabled={control.disabled || pending || busy}
          loading={pending}
          loadingLabel={control.publiclyCallable ? "隐藏中…" : "公开中…"}
          aria-label={pending ? (control.publiclyCallable ? "隐藏中…" : "公开中…") : undefined}
          title={
            control.disabled
              ? control.reason
              : pending
                ? control.publiclyCallable
                  ? "正在提交隐藏，请稍候"
                  : "正在提交公开，请稍候"
                : busy
                  ? "另一项公开状态切换正在提交，请稍候"
                  : undefined
          }
          onClick={() => {
            if (pending || busy) return;
            const request = publicStateRowRequest(row, context);
            if (request !== null) onToggle(request);
          }}
        >
          {control.publiclyCallable ? "隐藏" : "公开"}
        </ActionButton>
      ) : null}
    </span>
  );
}

/**
 * 批量「设为公开 / 设为隐藏」：一次请求把所有可切换的直连别名一起下发。
 *
 * 不可切换的行（置灰、已是目标状态）跳过并计入 skipped，不假造 id。
 */
export function PublicStateBatchButtons({
  rows,
  context,
  mutation,
  disabled,
  onDone,
}: {
  rows: PublicStateRow[];
  context: PublicStateContext;
  /** 与行内切换共用同一个 mutation 实例：一次请求、一次刷新、同一份 pending 状态。 */
  mutation: PublicStateMutation;
  disabled: boolean;
  onDone: (result: ModelBatchResult) => void;
}) {
  // ERR-01 L2：批量公开/隐藏会同时改变多条对外直连别名，先确认数量、对象与后果。
  const [pending, setPending] = useState<PublicStateBatch | null>(null);
  const toPublic = publicStateBatch(rows, context, "enable");
  const toInternal = publicStateBatch(rows, context, "disable");
  const hint = (batch: PublicStateBatch, verb: string) =>
    batch.ids.length === 0
      ? "选中行里没有可" + verb + "的直连别名（或已经是该状态）"
      : "一次请求下发 " +
        batch.ids.length +
        " 条直连别名" +
        (batch.skipped > 0 ? "；跳过 " + batch.skipped + " 条不可切换或已在目标状态的行" : "");
  const submit = () => {
    if (pending === null || pending.ids.length === 0) return;
    const batch = pending;
    setPending(null);
    mutation.mutate(
      { ids: batch.ids, action: batch.action, scope: "batch" },
      { onSuccess: (result) => onDone(result) },
    );
  };
  const pendingVerb = pending?.action === "enable" ? "设为公开" : "设为隐藏";
  return (
    <>
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={pending ? "批量" + pendingVerb + " " + pending.ids.length + " 条直连别名？" : ""}
        description={
          pending
            ? "将立即把 " +
              pending.ids.length +
              " 条直连别名" +
              (pending.action === "enable" ? "设为公开" : "设为隐藏") +
              "：" +
              (pending.action === "enable"
                ? "外部调用方将能直接调用这些别名。"
                : "外部调用方将无法直接调用这些别名，自家公开模型的路由组合不受影响。") +
              (pending.skipped > 0 ? "另有 " + pending.skipped + " 条不可切换或已在目标状态，不会下发。" : "") +
              "批量修改立即生效。"
            : undefined
        }
        confirmLabel={pending?.action === "enable" ? "设为公开" : "设为隐藏"}
        destructive={pending?.action === "disable"}
        initialFocus="cancel"
        onConfirm={submit}
      />
      <ActionButton
        action="enable"
        variant="secondary"
        size="md"
        disabled={disabled || mutation.isPending || toPublic.ids.length === 0}
        loading={publicStateBatchButtonPending("enable", mutation)}
        loadingLabel="设为公开中…"
        aria-label={publicStateBatchButtonPending("enable", mutation) ? "设为公开中…" : undefined}
        title={hint(toPublic, "设为公开")}
        onClick={() => {
          if (toPublic.ids.length > 0) setPending(toPublic);
        }}
      >
        设为公开
      </ActionButton>
      <ActionButton
        action="disable"
        variant="secondary"
        size="md"
        disabled={disabled || mutation.isPending || toInternal.ids.length === 0}
        loading={publicStateBatchButtonPending("disable", mutation)}
        loadingLabel="设为隐藏中…"
        aria-label={publicStateBatchButtonPending("disable", mutation) ? "设为隐藏中…" : undefined}
        title={hint(toInternal, "设为隐藏")}
        onClick={() => {
          if (toInternal.ids.length > 0) setPending(toInternal);
        }}
      >
        设为隐藏
      </ActionButton>
    </>
  );
}
