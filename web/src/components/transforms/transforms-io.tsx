import { useEffect, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/lib/notify";
import { formatDateTime, useTimezone } from "@/lib/time";
import {
  TRANSFORM_SECTIONS,
  formatTransformsExport,
  parseTransformsImport,
  rawPassthroughText,
  transformsExportFileName,
  type TransformImportIssue,
} from "@/lib/transforms/document";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";
import type { UpstreamTransforms } from "@/types";

/**
 * 改写规则导入导出（票 218）：纯前端，不新增后端端点与权限位。
 *
 * - 导出取当前编辑器里的整份规则文档，形状为包装式：外层 schema_version /
 *   exported_at_ms，内层 transforms 是规则文档（不往规则文档本身加版本键）。
 * - 导入只读进编辑器草稿，由用户再点保存；保存仍走既有端点与预检、原子写、回滚。
 * - 导入只做 JSON 结构与键形状校验：原始改写直通文本是网关表达式，平台没有表达式
 *   解析器，表达式错误在导入阶段不可检出，要到基座网关预检与运行时才暴露。
 * - 关闭导入弹窗的脏守卫复用共享钩子 useDialogDraftGuard；覆盖草稿前二次确认。
 */

interface ParsedImportFile {
  document: UpstreamTransforms;
  schemaVersion: number | null;
  exportedAtMs: number | null;
}

function documentSummary(document: UpstreamTransforms): string {
  const parts = TRANSFORM_SECTIONS.map(
    (meta) => meta.title + " " + String(document[meta.section].length) + " 行",
  );
  const params = document.request_params?.length ?? 0;
  if (params > 0) parts.push("参数表达式 " + String(params) + " 行");
  if (rawPassthroughText(document, "request_body")) parts.push("请求体原始改写直通");
  if (rawPassthroughText(document, "response_body")) parts.push("响应体原始改写直通");
  return parts.join(" · ");
}

const IMPORT_RAW_NOTE =
  "导入只做 JSON 结构与键形状校验：原始改写直通（请求体段与响应体段）里的表达式语法与语义用户平台不解析，" +
  "表达式错误在导入阶段不可检出，要到基座网关预检与运行时才暴露；导入通过不等于能跑。";

export function TransformsIoActions({
  value,
  disabled = false,
  level,
  onImport,
}: {
  value: UpstreamTransforms;
  disabled?: boolean;
  level: "upstream" | "global";
  /** 导入通过后写进编辑器草稿（由编辑器同步 JSON 视图与草稿）。 */
  onImport: (next: UpstreamTransforms) => void;
}) {
  const [importOpen, setImportOpen] = useState(false);

  const handleExport = () => {
    if (disabled) return;
    const exportedAtMs = Date.now();
    const fileName = transformsExportFileName(level, exportedAtMs);
    const text = formatTransformsExport(value, exportedAtMs);
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    toast.success("改写规则已导出", {
      description: fileName + "：整份规则文档（四段规则、参数表达式与原始改写直通）",
    });
  };

  return (
    <div className="ml-auto flex flex-wrap items-center gap-1.5" data-slot="transforms-io-actions">
      <Button
        variant="secondary"
        size="sm"
        disabled={disabled}
        title={disabled ? "当前规则文档为只读，不能导入或导出" : "导出整份规则文档（包装式 JSON）"}
        onClick={handleExport}
      >
        <Download className="h-3.5 w-3.5" /> 导出 JSON
      </Button>
      <Button
        variant="secondary"
        size="sm"
        disabled={disabled}
        title={disabled ? "当前规则文档为只读，不能导入或导出" : "选择改写规则 JSON 文件读进编辑器草稿"}
        onClick={() => setImportOpen(true)}
      >
        <Upload className="h-3.5 w-3.5" /> 导入 JSON
      </Button>
      {disabled ? <span className="text-2xs text-faint">只读状态，导入与导出不可用</span> : null}
      {importOpen ? (
        <TransformsImportDialog
          onClose={() => setImportOpen(false)}
          onImported={(next) => {
            onImport(next);
            setImportOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}

function TransformsImportDialog({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (next: UpstreamTransforms) => void;
}) {
  const { mode } = useTimezone();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const readSeq = useRef(0);
  const alive = useRef(true);
  const [fileName, setFileName] = useState("");
  const [reading, setReading] = useState(false);
  const [parsed, setParsed] = useState<ParsedImportFile | null>(null);
  const [issues, setIssues] = useState<TransformImportIssue[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  function chooseFile(file: File) {
    const seq = readSeq.current + 1;
    readSeq.current = seq;
    setFileName(file.name);
    setReading(true);
    setParsed(null);
    setIssues(null);
    setReadError(null);
    void file.text().then(
      (text) => {
        if (!alive.current || readSeq.current !== seq) return;
        setReading(false);
        if (!text.trim()) {
          setIssues([
            {
              coordinate: "文件",
              message: "文件是空的（0 字节）：请选择改写规则导出的 JSON 文件",
              label: "文件：文件是空的（0 字节）：请选择改写规则导出的 JSON 文件",
            },
          ]);
          return;
        }
        const result = parseTransformsImport(text);
        if (result.document) {
          setParsed({
            document: result.document,
            schemaVersion: result.schemaVersion,
            exportedAtMs: result.exportedAtMs,
          });
          setIssues(null);
        } else {
          setParsed(null);
          setIssues(result.issues);
        }
      },
      (error: unknown) => {
        if (!alive.current || readSeq.current !== seq) return;
        setReading(false);
        setParsed(null);
        setReadError(error instanceof Error ? error.message : String(error));
      },
    );
  }

  // 票 218：脏守卫复用共享钩子；已选文件但还没导入草稿时关闭弹窗先问「放弃修改？」。
  const guard = useDialogDraftGuard({
    dirty: parsed !== null,
    onClose,
    description: "已选文件还没导入草稿，关闭后将丢失，需要重新选择。",
  });

  function requestImport() {
    if (!parsed || reading) return;
    setConfirmOpen(true);
  }

  const disabledReason = reading
    ? "正在读取文件，读完后再导入"
    : !parsed
      ? "先选择一份通过形状校验的改写规则 JSON 文件，才能导入草稿"
      : "打开二次确认，把文件里的规则写进编辑器草稿";

  const hasError = readError !== null || (issues !== null && issues.length > 0);
  const fileState = reading ? "loading" : hasError ? "error" : parsed ? "normal" : "empty";
  const visibleIssues = (issues ?? []).slice(0, 8);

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
          submitDisabled={!parsed || reading}
        >
          {/* 吸顶标题栏默认负上边距会被滚动容器内容盒顶住、压住下面的说明，这里收回上边距。 */}
          <DialogHeader className="mt-0">
            <DialogTitle>导入改写规则 JSON</DialogTitle>
          </DialogHeader>
          <p className="text-2xs text-faint" data-slot="transforms-import-description">
            与「导出 JSON」同形状：外层放版本号与导出时间（schema_version、exported_at_ms），内层
            transforms 是整份规则文档。导入只写入编辑器草稿，不会直接保存或下发，导入后还要点击保存。
            JSON 视图里未应用的手改按既有语义保留（不会写进文档，可点「重新载入」丢弃）。
          </p>
          <p className="text-2xs text-faint" data-slot="transforms-import-raw-note">
            {IMPORT_RAW_NOTE}
          </p>

          {/* 红线 2 例外（DESIGN.md 第 19 节 E-01：隐藏的 <input type="file">，原语没有对应件）。 */}
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            aria-label="选择改写规则 JSON 文件"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) chooseFile(file);
              event.target.value = "";
            }}
          />

          <div data-slot={"transforms-import-" + fileState} aria-busy={reading || undefined}>
            {fileState === "loading" ? (
              <div
                role="status"
                className="flex flex-col items-center justify-center gap-2 rounded-lg border border-border px-4 py-8"
              >
                <div className="flex items-center gap-2 text-2sm text-body">
                  <Spinner size="sm" label="正在读取文件" /> 正在读取文件…
                </div>
                <span className="max-w-full truncate text-2xs text-faint">{fileName}</span>
              </div>
            ) : null}

            {fileState === "empty" ? (
              <Empty
                icon={Upload}
                title="还没有选择文件"
                description="选择一份从改写规则导出的包装式 JSON 文件（外层是版本号与导出时间，内层是整份规则文档）。"
                action={
                  <Button variant="secondary" onClick={() => fileInputRef.current?.click()}>
                    选择文件
                  </Button>
                }
                className="rounded-lg border border-dashed border-border py-6"
              />
            ) : null}

            {fileState === "error" ? (
              <Alert variant="danger" data-slot="transforms-import-error">
                <AlertDescription>
                  {readError !== null ? (
                    <p>
                      这一步：读取文件；为什么：{readError}；怎么办：确认文件存在且可读取后点「重新选择文件」。
                    </p>
                  ) : (
                    <>
                      <p className="font-medium">
                        这一步：文件读取后的 JSON 结构与键形状校验；为什么：
                        {issues?.length ?? 0} 处问题，草稿未被改动；怎么办：按下面「段名 + 行号」坐标修正文件，或重新选择从改写规则导出的包装式 JSON。原始改写直通的表达式错误在导入阶段不可检出，导入通过不等于能跑。
                      </p>
                      <ul className="mt-1 space-y-0.5 text-2xs">
                        {visibleIssues.map((issue, index) => (
                          <li key={index} className="break-all">
                            {issue.label}
                          </li>
                        ))}
                      </ul>
                      {(issues?.length ?? 0) > visibleIssues.length ? (
                        <p className="text-2xs">
                          …另有 {(issues?.length ?? 0) - visibleIssues.length} 处，修正后重新选择文件。
                        </p>
                      ) : null}
                    </>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      重新选择文件
                    </Button>
                    {fileName ? (
                      <span className="text-2xs text-faint">当前文件：{fileName}</span>
                    ) : null}
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            {fileState === "normal" && parsed ? (
              <div className="space-y-2 rounded-lg border border-border bg-surface-2/40 px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-faint">
                  <span className="font-medium text-body" data-slot="transforms-import-file-name">
                    {fileName}
                  </span>
                  {parsed.schemaVersion !== null ? (
                    <span>schema v{parsed.schemaVersion}</span>
                  ) : null}
                  {parsed.exportedAtMs !== null && parsed.exportedAtMs > 0 ? (
                    <span>导出于 {formatDateTime(parsed.exportedAtMs, mode)}</span>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    重新选择
                  </Button>
                </div>
                <div className="text-2xs text-body" data-slot="transforms-import-summary">
                  {documentSummary(parsed.document)}
                </div>
                {rawPassthroughText(parsed.document, "request_body") ||
                rawPassthroughText(parsed.document, "response_body") ? (
                  <p className="text-2xs text-warning-text" data-slot="transforms-import-raw-warning">
                    文件含原始改写直通：表达式只校验为字符串，语法与语义未校验，要到基座网关预检与运行时才暴露。
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>

          {disabledReason && !parsed ? (
            <p className="text-2xs text-faint">「导入草稿」暂不可用：{disabledReason}。</p>
          ) : null}

          {/* 吸底底栏默认 -mb-6/pb-6 会被滚动容器内容盒顶住而向上压住上方内容；收回下边距与下内边距，留白交给弹窗 p-6。 */}
          <DialogFooter className="mb-0 pb-0">
            <Button variant="secondary" onClick={guard.requestClose}>
              取消
            </Button>
            <Button
              onClick={requestImport}
              disabled={!parsed || reading}
              title={disabledReason}
            >
              导入草稿
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="覆盖当前草稿并导入？"
        description={
          parsed
            ? "将用文件「" +
              fileName +
              "」里的规则覆盖当前编辑器草稿（" +
              documentSummary(parsed.document) +
              "）。导入只写进草稿，不会直接保存或下发，还需要点击保存才生效；当前草稿里未保存的修改会被覆盖且无法恢复。导入只做 JSON 结构与键形状校验，原始改写直通表达式错误在导入阶段不可检出。"
            : ""
        }
        confirmLabel="覆盖草稿"
        destructive
        onConfirm={() => {
          if (!parsed) return;
          onImported(parsed.document);
          toast.success("已导入到编辑器草稿", {
            description: "还没有保存；检查后点击保存才会落库并下发。",
          });
        }}
      />
      {guard.confirmNode}
    </>
  );
}
