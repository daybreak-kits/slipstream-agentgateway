import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/notify";
import { Download, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Table, TableWrap, TD, TH, THead, TR } from "@/components/ui/table";
import { invalidatePricing, pricingKeys } from "@/components/pricing/queries";
import type { PriceImportFile } from "@/lib/control-plane/operations/prices";
import { controlPlane } from "@/lib/control-plane";
import { ApiError, errorMessage } from "@/lib/control-plane/errors";
import { repriceNote } from "@/lib/reprice";
import {
  isPriceImportFile,
  normalizePriceImportErrors,
  parsePriceDocumentJson,
  pricingWriteErrorKind,
  type PriceImportErrorRow,
} from "@/lib/pricing/document";
import { SaveFeedback, refreshActiveQueriesOrThrow, useSaveFeedback } from "@/lib/save-feedback";
import { formatDateTime, useTimezone } from "@/lib/time";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";

/**
 * ADR-020 价目 JSON 导入导出端点（l06_api/routers_pricing_io.py），路径见 lib/api.ts
 * ENDPOINTS.pricesExport/pricesImport。形状与后端对齐：导出 {schema_version,
 * exported_at_ms, meta, upstream_models[]}，导入成功 {changed, skipped}，失败 422
 * details.errors 逐行 {index, id, name, message}。
 */

export function PriceIoActions({
  canExport,
  canImport,
}: {
  canExport: boolean;
  canImport: boolean;
}) {
  const queryClient = useQueryClient();
  const [importOpen, setImportOpen] = useState(false);

  const exportMutation = useMutation({
    mutationFn: async () => {
      const file = await controlPlane.prices.exportPrices();
      const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "slipstream-prices-" + new Date().toISOString().slice(0, 10) + ".json";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      return file;
    },
    onSuccess: (file) => {
      toast.success("价目已导出", {
        description: "共 " + file.upstream_models.length + " 个上游模型（含缓存价）",
      });
    },
  });

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="secondary"
        disabled={!canExport || exportMutation.isPending}
        onClick={() => exportMutation.mutate()}
      >
        <Download className="h-4 w-4" /> {exportMutation.isPending ? "导出中…" : "导出 JSON"}
      </Button>
      <Button variant="secondary" disabled={!canImport} onClick={() => setImportOpen(true)}>
        <Upload className="h-4 w-4" /> 导入 JSON
      </Button>
      {(!canExport || !canImport) && (
        <p className="basis-full text-2xs text-faint">
          导出需要上游模型读权限，导入需要成本权限与上游模型写权限；当前账号缺少对应权限，按钮保持禁用。
        </p>
      )}
      {importOpen ? (
        <ImportDialog onClose={() => setImportOpen(false)} queryClient={queryClient} />
      ) : null}
    </div>
  );
}

function ImportDialog({
  onClose,
  queryClient,
}: {
  onClose: () => void;
  queryClient: ReturnType<typeof useQueryClient>;
}) {
  const { mode } = useTimezone();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [rawText, setRawText] = useState("");
  const [parsed, setParsed] = useState<PriceImportFile | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<PriceImportErrorRow[] | null>(null);
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  // 票 140：导入会覆盖全量价目并触发补算补扣，Enter 直达与「开始导入」按钮都先过这处确认。
  const [confirmOpen, setConfirmOpen] = useState(false);

  function chooseFile(file: File) {
    setRowErrors(null);
    setServerMessage(null);
    setParseError(null);
    setParsed(null);
    setFileName(file.name);
    void file.text().then((text) => {
      setRawText(text);
      try {
        const body: unknown = JSON.parse(text);
        if (!isPriceImportFile(body)) {
          setParseError("文件缺少 upstream_models 数组，不是价目导出文件的形状");
          return;
        }
        if (body.upstream_models.length === 0) {
          setParseError("文件里没有价目条目（upstream_models 为空）");
          return;
        }
        // 本地先按 R10 / ADR-086 逐行校验，别把明显非法价目送到后端 422。
        const local = parsePriceDocumentJson(text);
        if (local.issues.length > 0) {
          setParseError("文件校验未通过：请按下方原因修正后重新选择，本次不会提交。");
          setRowErrors(
            local.issues.map((issue, position) => ({
              index: issue.index ?? position,
              id: issue.id ?? null,
              name: issue.name ?? null,
              message: issue.message,
            })),
          );
          return;
        }
        setParsed(body);
      } catch {
        setParseError("不是合法的 JSON 文件");
      }
    });
  }

  const importMutation = useMutation({
    mutationFn: (body: PriceImportFile) => controlPlane.prices.importPrices(body),
    onSuccess: async (result) => {
      // W10 票62：导入写价同样会触发待补价补算，条数与补扣金额写进成功提示。
      const note = repriceNote(result.reprice);
      toast.success("价目导入成功", {
        description:
          "已更新 " +
          result.changed +
          " 项" +
          (result.skipped ? "；跳过 " + result.skipped + " 项（无字段变更）" : "") +
          (note === null ? "" : "；" + note),
      });
      await invalidatePricing(queryClient);
      onClose();
    },
    onError: (error) => {
      if (pricingWriteErrorKind(error) === "uncertain") {
        // 结果不确定交给 SaveFeedback 保留提示、核对入口与锁定；不能同时显示成校验/失败。
        setRowErrors(null);
        setServerMessage(null);
        return;
      }
      // 后端逐行校验全批拒绝（422）：不落库已由后端保证，这里展示逐行错误
      if (error instanceof ApiError) {
        setRowErrors(normalizePriceImportErrors(error));
        setServerMessage(error.message);
      } else {
        setRowErrors([]);
        setServerMessage(errorMessage(error));
      }
    },
  });

  const feedback = useSaveFeedback(importMutation);
  const writeKind = pricingWriteErrorKind(importMutation.error);
  const hasRowErrors = rowErrors !== null && rowErrors.length > 0;
  const showFeedback =
    feedback.phase !== "idle" &&
    feedback.phase !== "pending" &&
    feedback.phase !== "applied" &&
    !hasRowErrors;

  /** 核对只重读服务端现行价目；原文件、解析结果与输入原样保留，读取失败则继续保持锁定。 */
  const verifyImport = async () => {
    await refreshActiveQueriesOrThrow(queryClient, Object.values(pricingKeys));
  };

  // 票 144：「脏」是「已选文件且解析成功」。解析失败的文件关掉也不用重选，所以不拦。
  const guard = useDialogDraftGuard({
    dirty: parsed !== null,
    onClose,
    description: "已选文件还没导入，关闭后将丢失，需要重新选择。",
  });

  // 两条提交路径（Enter 与按钮）共用这一处，确认只有一道。
  function requestImport() {
    if (!parsed || importMutation.isPending || feedback.locked) return;
    setConfirmOpen(true);
  }

  const priceCount = parsed === null ? 0 : parsed.upstream_models.length;

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) guard.requestClose();
        }}
      >
        <DialogContent
          className="max-w-2xl"
          onSubmit={requestImport}
          submitDisabled={!parsed || importMutation.isPending || feedback.locked}
        >
          <DialogHeader>
            <DialogTitle>导入价目 JSON</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <p className="text-2xs text-faint">
              与导出文件同形状：逐行校验、全部通过才落库（任一行失败整批不生效）。缓存价
              也在行内（cache_read_per_1m / cache_write_per_1m）。
            </p>

            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              aria-label="选择价目 JSON 文件"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file && !feedback.locked) {
                  feedback.reset();
                  chooseFile(file);
                }
                event.target.value = "";
              }}
            />

            {!rawText ? (
              <div className="flex items-center justify-center rounded-lg border border-dashed border-border px-4 py-8">
                <Button variant="secondary" onClick={() => fileInputRef.current?.click()}>
                  选择文件
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-faint">
                  <span className="text-body">{fileName}</span>
                  {parsed ? (
                    <>
                      <span>
                        条数：
                        <span className="tnum text-body">{parsed.upstream_models.length}</span>
                      </span>
                      {typeof parsed.schema_version === "number" ? (
                        <span>schema v{parsed.schema_version}</span>
                      ) : null}
                      {parsed.exported_at_ms ? (
                        <span>导出于 {formatDateTime(parsed.exported_at_ms, mode)}</span>
                      ) : null}
                    </>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={feedback.locked || importMutation.isPending}
                    title={feedback.locked ? "先刷新核对上次导入结果，再选择其他文件" : undefined}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    重新选择
                  </Button>
                </div>
                <pre className="overflow-x-auto rounded-lg border border-border bg-surface-2 px-3 py-2 font-mono text-2xs leading-5 text-body">
                  {rawText.length > 4000 ? rawText.slice(0, 4000) + "\n…" : rawText}
                </pre>
                {parseError ? <p className="text-2xs text-danger-text">{parseError}</p> : null}
              </div>
            )}

            {showFeedback ? (
              <div className="space-y-1.5" data-slot="price-import-save-feedback">
                {writeKind === "uncertain" ? (
                  <p className="text-2sm text-warning-text">
                    这次导入可能已覆盖服务端价目并触发补算/补扣；所选文件与解析结果仍保留。请先刷新核对服务端现行价目，完成前不能再次导入。
                  </p>
                ) : null}
                <SaveFeedback feedback={feedback} onReload={verifyImport} />
              </div>
            ) : null}

            {hasRowErrors ? (
              <div className="space-y-1">
                <p className="text-2xs text-danger-text">
                  {serverMessage ? serverMessage : "价目导入校验失败"}（{rowErrors.length}{" "}
                  行有误，全部未生效）
                </p>
                <TableWrap className="rounded-lg border border-border">
                  <Table>
                    <THead>
                      <tr>
                        <TH className="w-12">行</TH>
                        <TH>模型 id</TH>
                        <TH>模型名</TH>
                        <TH>原因</TH>
                      </tr>
                    </THead>
                    <tbody>
                      {rowErrors.map((row) => (
                        <TR key={row.index}>
                          <TD className="py-1.5 tnum">{row.index + 1}</TD>
                          <TD className="py-1.5 font-mono text-2xs">{row.id ?? "-"}</TD>
                          <TD className="py-1.5">{row.name ?? "-"}</TD>
                          <TD className="py-1.5 text-danger-text">{row.message}</TD>
                        </TR>
                      ))}
                    </tbody>
                  </Table>
                </TableWrap>
              </div>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={guard.requestClose}>
              取消
            </Button>
            <Button
              onClick={requestImport}
              disabled={!parsed || importMutation.isPending || feedback.locked}
            >
              {importMutation.isPending ? "导入中…" : "开始导入"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={"覆盖导入 " + priceCount + " 条价目？"}
        description={
          "将覆盖 " +
          priceCount +
          " 条价目并触发补算与补扣。补扣的笔数与金额取决于导入后的重算结果，确认框里不预先给出，导入完成后在成功提示里显示。"
        }
        confirmLabel="覆盖导入"
        destructive
        onConfirm={() => {
          if (parsed && !feedback.locked) {
            setRowErrors(null);
            setServerMessage(null);
            importMutation.mutate(parsed);
          }
        }}
      />
      {guard.confirmNode}
    </>
  );
}
