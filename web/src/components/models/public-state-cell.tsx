import { ActionButton } from "@/components/ui/action-button";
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
  onToggle,
}: {
  row: PublicStateRow;
  context: PublicStateContext;
  pending: boolean;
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
          disabled={control.disabled || pending}
          title={control.disabled ? control.reason : undefined}
          onClick={() => {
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
        variant="secondary"
        size="sm"
        disabled={disabled || mutation.isPending || toPublic.ids.length === 0}
        title={hint(toPublic, "设为公开")}
        onClick={() => run(toPublic)}
      >
        设为公开
      </ActionButton>
      <ActionButton
        action="disable"
        variant="secondary"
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
