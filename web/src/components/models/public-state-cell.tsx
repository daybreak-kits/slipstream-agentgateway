import { ActionButton } from "@/components/ui/action-button";
import { Button } from "@/components/ui/button";
import { HoverInfo } from "@/components/ui/hover-info";
import { cn } from "@/lib/utils";

import {
  publicStateBatch,
  publicStateControl,
  publicStateRowRequest,
  type PublicStateBatch,
  type PublicStateContext,
  type PublicStateMutation,
  type PublicStateRequest,
  type PublicStateRow,
} from "./public-state";

/**
 * 「公开状态」列的单元格（W11 票 83）：彩点 + 状态文案，点一下切换公开/隐藏。
 *
 * 不可切换的四种情形（没有写权限、直连别名已被改造成组合、上游模型未启用、
 * 上游渠道未启用）按钮置灰，原因放在悬浮提示里；置灰时点击不发请求。
 */
export function PublicStateCell({
  row,
  context,
  pending,
  onToggle,
}: {
  row: PublicStateRow;
  context: PublicStateContext;
  pending: boolean;
  onToggle: (request: PublicStateRequest) => void;
}) {
  const control = publicStateControl(row, context);
  return (
    <HoverInfo side="top" align="start" label={control.detail} content={control.detail}>
      {/* 置灰的 button 不产生 pointer 事件，悬浮提示要挂在包一层的 span 上。 */}
      <span className="inline-flex">
        <Button
          variant="ghost"
          size="dense"
          className="gap-1.5 px-1.5 text-2sm"
          disabled={control.disabled || pending}
          onClick={() => {
            const request = publicStateRowRequest(row, context);
            if (request !== null) onToggle(request);
          }}
        >
          <span
            aria-hidden
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              control.publiclyCallable ? "bg-success" : "bg-faint",
            )}
          />
          {control.label}
        </Button>
      </span>
    </HoverInfo>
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
  onDone: () => void;
}) {
  const toPublic = publicStateBatch(rows, context, "enable");
  const toInternal = publicStateBatch(rows, context, "disable");
  const hint = (batch: PublicStateBatch, verb: string) =>
    batch.ids.length === 0
      ? "选中行里没有可" + verb + "的直连别名（或已经是该状态）"
      : "一次请求下发 " +
        batch.ids.length +
        " 条直连别名" +
        (batch.skipped > 0 ? "；跳过 " + batch.skipped + " 条不可切换或已在目标状态的行" : "");
  const run = (batch: PublicStateBatch) => {
    mutation.mutate({ ids: batch.ids, action: batch.action }, { onSuccess: () => onDone() });
  };
  return (
    <>
      <ActionButton
        action="enable"
        variant="outline"
        size="sm"
        disabled={disabled || mutation.isPending || toPublic.ids.length === 0}
        title={hint(toPublic, "设为公开")}
        onClick={() => run(toPublic)}
      >
        设为公开
      </ActionButton>
      <ActionButton
        action="disable"
        variant="outline"
        size="sm"
        disabled={disabled || mutation.isPending || toInternal.ids.length === 0}
        title={hint(toInternal, "设为隐藏")}
        onClick={() => run(toInternal)}
      >
        设为隐藏
      </ActionButton>
    </>
  );
}
