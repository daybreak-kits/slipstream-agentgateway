"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { UNIT_HINT } from "@/components/pricing/money";
import { invalidatePricing, pricingKeys } from "@/components/pricing/queries";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { controlPlane } from "@/lib/control-plane";
import { ApiError } from "@/lib/control-plane/errors";
import type { PriceImportRow } from "@/lib/control-plane/operations/prices";
import {
  PRICE_DOCUMENT_SCHEMA_VERSION,
  normalizePriceImportErrors,
  pricingWriteErrorKind,
} from "@/lib/pricing/document";
import { validateCostField, validateMarkupField } from "@/lib/pricing/rules";
import { isPlainObject } from "@/lib/plain-object";
import { repriceNote } from "@/lib/reprice";
import {
  SAVE_PENDING_LABEL,
  SaveFeedback,
  SaveSlowHint,
  announceSaveApplied,
  refreshActiveQueriesOrThrow,
  saveFailureReason,
  useSaveFeedback,
} from "@/lib/save-feedback";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";

export interface BatchPriceDialogProps {
  /** 勾选的上游模型 id（可跨页）。 */
  ids: string[];
  /**
   * 当前页行版本。跨页勾选的历史行不在里面——**这些行不带版本号**，只保证当前页内
   * 勾选行的版本冲突保护（2026-11-28 用户明确接受的缺口，见 ADR-020 修订注记）。
   */
  versions: ReadonlyMap<string, number>;
  /** 成功后的收尾（页面清勾选）；弹窗自己已经刷新了列表。 */
  onDone: () => void;
  onClose: () => void;
}

/**
 * 批量改价（ADR-020 修订注记：要么都成功、要么都不算）。
 *
 * 一次请求走价目导入 `POST /api/v1/prices/import`：后端整批校验后单事务写库，
 * 任一行失败整批不生效。因此这里没有「部分完成」——失败时弹窗不关、填的值保留，
 * 按 422（逐行原因）/ 409（版本冲突）/ 其它（下发失败等）分别给出可读反馈。
 *
 * 模型管理页与价目页共用这一个弹窗（原来两处各抄了一份逐条 PATCH 的实现）。
 */
export function BatchPriceDialog({ ids, versions, onDone, onClose }: BatchPriceDialogProps) {
  const queryClient = useQueryClient();
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [markup, setMarkup] = useState("");
  const [reloading, setReloading] = useState(false);
  const inputCheck = validateCostField(input, "入价");
  const outputCheck = validateCostField(output, "出价");
  const markupCheck = validateMarkupField(markup);
  const invalidReasons = [inputCheck.error, outputCheck.error, markupCheck.error].filter(
    (reason): reason is string => reason !== null,
  );
  const invalid = invalidReasons.length > 0;
  const nothingFilled = input.trim() === "" && output.trim() === "" && markup.trim() === "";

  // W4-G 弹窗草稿守卫（D11 统一实现）：填了内容后 Esc/遮罩/取消先确认「放弃修改？」。
  const guard = useDialogDraftGuard({
    dirty: !nothingFilled,
    onClose,
    description: "弹窗内已填的批量价目不会写入任何模型，关闭后将丢失。",
  });

  /** 每个勾选的模型一行；留空的字段不带，没有版本的行也不带版本。 */
  const rowsOf = (): PriceImportRow[] =>
    ids.map((id) => {
      const row: PriceImportRow = { id };
      const version = versions.get(id);
      if (version !== undefined) row.version = version;
      if (input.trim() !== "") row.cost_input_per_1m = input.trim();
      if (output.trim() !== "") row.cost_output_per_1m = output.trim();
      if (markup.trim() !== "") row.markup = markup.trim();
      return row;
    });

  const apply = useMutation({
    mutationFn: () =>
      controlPlane.prices.importPrices({
        schema_version: PRICE_DOCUMENT_SCHEMA_VERSION,
        upstream_models: rowsOf(),
      }),
    onSuccess: async (result) => {
      const note = repriceNote(result.reprice);
      announceSaveApplied(
        "批量改价完成，已变更 " + result.changed + " 个" + (note === null ? "" : "；" + note),
      );
      await invalidatePricing(queryClient);
      onDone();
      onClose();
    },
  });

  const feedback = useSaveFeedback(apply);

  const error = apply.error;
  const writeKind = pricingWriteErrorKind(error);
  const conflict = error !== null && error instanceof ApiError && error.status === 409;
  const rowErrors =
    error instanceof ApiError && error.status === 422 ? normalizePriceImportErrors(error) : [];
  const conflictText = conflict ? conflictDescription(error) : null;

  /** 「加载最新内容」：刷新列表并清掉这次失败；弹窗里的版本号随页面重算，再提交一次即可。 */
  const reloadLatest = async () => {
    setReloading(true);
    try {
      await invalidatePricing(queryClient);
      apply.reset();
    } finally {
      setReloading(false);
    }
  };

  /** 不确定结果先刷新相关价目查询；读取失败会抛出，由 SaveFeedback 保留锁定并就地报错。 */
  const verifyUncertain = async () => {
    await refreshActiveQueriesOrThrow(queryClient, Object.values(pricingKeys));
    apply.reset();
  };

  const submit = () => {
    if (invalid || nothingFilled || apply.isPending || feedback.locked) return;
    apply.mutate();
  };

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) guard.requestClose();
        }}
      >
        <DialogContent
          className="max-w-md"
          onSubmit={submit}
          submitDisabled={invalid || nothingFilled || apply.isPending || feedback.locked}
        >
          <DialogHeader>
            <DialogTitle>批量改价 · {ids.length} 个上游模型</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <p className="text-2xs text-faint">
              整批一次提交（ADR-020）：任一行失败则整批不生效；留空的字段保持每行原值不变。
              本弹窗只改输入/输出成本与倍率；缓存读取/写入成本在「上游模型」抽屉的「价格」区或「模型管理
              › 价目」页签维护。
            </p>
            <div className="grid grid-cols-3 gap-2">
              <label className="space-y-1">
                <span className="text-2xs text-faint">入价 {UNIT_HINT}</span>
                <Input
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  placeholder="留空不动"
                  inputMode="decimal"
                  aria-label="批量入价"
                  aria-invalid={inputCheck.error !== null || undefined}
                  aria-describedby={
                    inputCheck.error !== null ? "batch-price-input-error" : undefined
                  }
                  className="tabular-nums"
                />
                {inputCheck.error !== null ? (
                  <span
                    id="batch-price-input-error"
                    role="alert"
                    className="text-2xs text-danger-text"
                  >
                    {inputCheck.error}
                  </span>
                ) : null}
              </label>
              <label className="space-y-1">
                <span className="text-2xs text-faint">出价 {UNIT_HINT}</span>
                <Input
                  value={output}
                  onChange={(event) => setOutput(event.target.value)}
                  placeholder="留空不动"
                  inputMode="decimal"
                  aria-label="批量出价"
                  aria-invalid={outputCheck.error !== null || undefined}
                  aria-describedby={
                    outputCheck.error !== null ? "batch-price-output-error" : undefined
                  }
                  className="tabular-nums"
                />
                {outputCheck.error !== null ? (
                  <span
                    id="batch-price-output-error"
                    role="alert"
                    className="text-2xs text-danger-text"
                  >
                    {outputCheck.error}
                  </span>
                ) : null}
              </label>
              <label className="space-y-1">
                <span className="text-2xs text-faint">倍率</span>
                <Input
                  value={markup}
                  onChange={(event) => setMarkup(event.target.value)}
                  placeholder="留空不动"
                  inputMode="decimal"
                  aria-label="批量倍率"
                  aria-invalid={markupCheck.error !== null || undefined}
                  aria-describedby={
                    markupCheck.error !== null ? "batch-price-markup-error" : undefined
                  }
                  className="tabular-nums"
                />
                {markupCheck.error !== null ? (
                  <span
                    id="batch-price-markup-error"
                    role="alert"
                    className="text-2xs text-danger-text"
                  >
                    {markupCheck.error}
                  </span>
                ) : null}
              </label>
            </div>
            {nothingFilled ? (
              <p className="text-2xs text-faint">先填写至少一项成本或倍率，按钮才可用。</p>
            ) : null}

            {rowErrors.length > 0 ? (
              <Alert variant="danger" data-slot="batch-price-row-errors">
                <AlertTitle>整批没有生效，请按行修正</AlertTitle>
                <AlertDescription>
                  <ul className="space-y-0.5">
                    {rowErrors.slice(0, 8).map((row) => (
                      <li key={row.index + "-" + (row.id ?? row.name ?? "")}>
                        第 {row.index + 1} 行
                        {row.name !== null
                          ? "（" + row.name + "）"
                          : row.id !== null
                            ? "（" + row.id + "）"
                            : ""}
                        ：{row.message}
                      </li>
                    ))}
                    {rowErrors.length > 8 ? <li>另有 {rowErrors.length - 8} 行有问题。</li> : null}
                  </ul>
                </AlertDescription>
              </Alert>
            ) : conflict && conflictText !== null ? (
              <ConflictNotice
                error={error}
                description={conflictText}
                onReload={reloadLatest}
                reloading={reloading}
              />
            ) : writeKind === "uncertain" ? (
              <SaveFeedback feedback={feedback} onReload={verifyUncertain} />
            ) : error !== null ? (
              <Alert variant="danger" data-slot="batch-price-error">
                <AlertTitle>这次没有生效</AlertTitle>
                <AlertDescription>{saveFailureReason(error)}</AlertDescription>
              </Alert>
            ) : null}

            <SaveSlowHint pending={apply.isPending} />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={guard.requestClose}>
              取消
            </Button>
            <Button
              onClick={submit}
              disabled={invalid || nothingFilled || apply.isPending || feedback.locked}
              title={invalid ? invalidReasons.join("；") : undefined}
            >
              {apply.isPending ? SAVE_PENDING_LABEL : "应用到所选 " + ids.length + " 个"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}

/**
 * 409 的说明：「打开弹窗后被改过」的模型有几个、是哪几个。
 *
 * 后端把被改过的行放在 `details.conflicts`（元素可能是 id 字符串，也可能带 name）；
 * 只有后端没给这一项时才回落到它自己的中文说明。
 */
function conflictDescription(error: ApiError): string | null {
  // 单行版本冲突（details.latest_version）走 ConflictNotice 自带的文案，这里不覆盖。
  if (typeof error.details.latest_version === "number") return null;
  const names = conflictNamesFrom(error.details.conflicts);
  if (names.length === 0) return error.message;
  return (
    "打开弹窗后有 " +
    names.length +
    " 个模型的价格被改过：" +
    names.join("、") +
    "。可以先复制已填的值，再点「加载最新内容」核对后重新提交。"
  );
}

/** details.conflicts 归一成可读名称：字符串原样用，对象优先 name、其次 id。 */
function conflictNamesFrom(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item !== "") {
      names.push(item);
      continue;
    }
    if (!isPlainObject(item)) continue;
    const name = typeof item.name === "string" && item.name !== "" ? item.name : null;
    const id = typeof item.id === "string" && item.id !== "" ? item.id : null;
    if (name !== null) names.push(name);
    else if (id !== null) names.push(id);
  }
  return names;
}
