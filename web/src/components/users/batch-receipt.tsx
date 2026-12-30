import type { ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export interface BatchReceiptOutcome {
  changed: string[];
  missing: string[];
  failed: Array<{ id: string; message: string }>;
}

export interface BatchReceipt {
  /** 例如「批量关闭」「批量充值」。 */
  title: string;
  outcome: BatchReceiptOutcome;
  /** 提交时捕获的 id → 用户显示名；结果返回后即使行已刷新/删除也能写清对象。 */
  names: Readonly<Record<string, string>>;
}

export interface BatchFailure {
  title: string;
  message: string;
}

function displayName(names: Readonly<Record<string, string>>, id: string): string {
  return names[id] ?? id;
}

function NameList({ names, ids }: { names: Readonly<Record<string, string>>; ids: readonly string[] }) {
  return (
    <>
      {ids.map((id, index) => (
        <span key={id}>
          {index > 0 ? "、" : ""}
          {displayName(names, id)}
        </span>
      ))}
    </>
  );
}

function DismissButton({ onDismiss }: { onDismiss: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="h-6 px-1.5 text-2xs" onClick={onDismiss}>
      关闭回执
    </Button>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <p className="text-2xs text-body">
      <span className="font-medium text-title">{label}</span>
      {children}
    </p>
  );
}

/**
 * v4.3 FB-05：批量操作回执留在页内直到用户关闭；部分失败时逐项列出已生效、已不存在与
 * 没有生效的对象和原因，不再只在几秒后消失的 toast 里报数量。
 */
export function BatchReceiptAlert({
  receipt,
  onDismiss,
}: {
  receipt: BatchReceipt;
  onDismiss: () => void;
}) {
  const { title, outcome, names } = receipt;
  const partial = outcome.missing.length > 0 || outcome.failed.length > 0;
  return (
    <Alert
      variant={partial ? "warning" : "success"}
      className="shrink-0"
      data-slot="batch-receipt"
      data-batch-state={partial ? "partial" : "success"}
    >
      <AlertTitle>
        {title}
        {partial ? "：部分没有生效" : "：已生效"}
      </AlertTitle>
      <AlertDescription className="w-full gap-1.5">
        <Detail label={`已生效（${outcome.changed.length}）：`}>
          {outcome.changed.length > 0 ? (
            <NameList names={names} ids={outcome.changed} />
          ) : (
            "无"
          )}
        </Detail>
        {outcome.missing.length > 0 ? (
          <Detail label={`已不存在（${outcome.missing.length}）：`}>
            <NameList names={names} ids={outcome.missing} />
          </Detail>
        ) : null}
        {outcome.failed.length > 0 ? (
          <div className="space-y-1">
            <p className="text-2xs font-medium text-title">
              没有生效（{outcome.failed.length}）：
            </p>
            <ul className="list-disc space-y-0.5 pl-4 text-2xs text-body">
              {outcome.failed.map((item) => (
                <li key={item.id}>
                  {displayName(names, item.id)}：{item.message}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <DismissButton onDismiss={onDismiss} />
      </AlertDescription>
    </Alert>
  );
}

/** 整批提交被拒（如 409 预检失败）：同样留在页内，不依赖短暂 toast。 */
export function BatchFailureAlert({
  failure,
  onDismiss,
}: {
  failure: BatchFailure;
  onDismiss: () => void;
}) {
  return (
    <Alert variant="danger" className="shrink-0" data-slot="batch-failure">
      <AlertTitle>{failure.title}没有执行</AlertTitle>
      <AlertDescription className="w-full gap-1.5">
        <p className="text-2xs">{failure.message}</p>
        <DismissButton onDismiss={onDismiss} />
      </AlertDescription>
    </Alert>
  );
}
