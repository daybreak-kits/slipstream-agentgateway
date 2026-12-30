import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/notify";

import { ActionButton } from "@/components/ui/action-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, RequiredFieldsNote } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { ResultCell, Table, TableWrap, TD, TH, THead, TR } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { controlPlane } from "@/lib/control-plane";
import { ACTION_ICONS } from "@/lib/icons";
import { pendingLabel, pendingTitle } from "@/lib/pending-action";
import {
  SAVE_PENDING_LABEL,
  SAVE_UNCERTAIN_TEXT,
  SAVE_UNCERTAIN_TITLE,
  SaveSlowHint,
  announceSaveApplied,
  announceSaveFailed,
  announceSavePartial,
  saveFailureReason,
} from "@/lib/save-feedback";
import { isUncertainWriteError } from "@/lib/control-plane/errors";
import { usePermissions } from "@/lib/permissions";
import {
  ACTION_COLUMN_SIZING_CLASS,
  FROZEN_COLUMN_CELL_CLASS,
  FROZEN_COLUMN_HEADER_CLASS,
  STABLE_ACTION_CELL_WRAPPER_CLASS,
  TWO_LINE_ROW_CLASS,
} from "@/lib/table-columns";
import { formatDateTime, useTimezone } from "@/lib/time";
import {
  batchTestLabel,
  batchTestTarget,
  isKeyTestTarget,
  keyTestInput,
  keyTestNotice,
  rowTestLabel,
  type KeyTestTarget,
} from "./key-test";
import { classifyKeyAddError, parseKeyLines, type PendingKey } from "./shared";
import type { UpstreamKey } from "@/types";

/** 后端 l05_service/upstream_ops.MAX_UPSTREAM_KEYS；列表响应也会带 limit。 */
const KEY_LIMIT = 20;

function maskPreview(apiKey: string): string {
  const trimmed = apiKey.trim();
  return trimmed.length > 4 ? "…" + trimmed.slice(-4) : trimmed;
}

/** 批量粘贴弹窗（两态共用）：一行一把 → 粘贴内去重提示 → 确认后逐条提交。 */
export interface BatchEntryFailure {
  entry: { label: string; apiKey: string };
  reason: string;
  uncertain: boolean;
}
export interface BatchAddReport {
  ok: number;
  duplicate: number;
  failed: BatchEntryFailure[];
}

function BatchPasteDialog({
  existingPlain,
  busy,
  report = null,
  onConfirm,
  onClose,
}: {
  /** 已有明文（草稿态可比较；已存态只有掩码，传空数组，重复交给后端 409 计数） */
  existingPlain: string[];
  busy: boolean;
  /** 上一轮批量结果；部分失败时保留弹窗并展示逐条原因与不确定锁。 */
  report?: BatchAddReport | null;
  onConfirm: (entries: Array<{ label: string; apiKey: string }>, duplicates: number) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const parsed = useMemo(() => parseKeyLines(text, existingPlain), [text, existingPlain]);
  const ready = parsed.entries.length > 0;
  const locked = report?.failed.some((item) => item.uncertain) === true;
  // 部分失败后只保留失败条目继续编辑/重试；已成功的明文不再留在输入框里。
  useEffect(() => {
    if (report && report.failed.length > 0) {
      setText(report.failed.map((item) => item.entry.apiKey).join("\n"));
    }
  }, [report]);
  // W4-A2 弹窗草稿守卫（D11 统一实现）：粘贴了内容后 Esc/遮罩/取消先确认「放弃修改？」。
  const guard = useDialogDraftGuard({
    dirty: text.trim() !== "",
    onClose,
    description: "弹窗内粘贴的密钥明文不会写入任何上游，关闭后将丢失。",
  });
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) guard.requestClose();
        }}
      >
        <DialogContent
          className="max-w-lg"
          onSubmit={() => {
            if (ready && !busy && !locked) onConfirm(parsed.entries, parsed.duplicates);
          }}
          submitDisabled={!ready || busy || locked}
        >
          <DialogHeader>
            <DialogTitle>批量粘贴密钥</DialogTitle>
            <DialogDescription>
              一行一把密钥；以 # 开头的行视为注释跳过，本次粘贴内重复的行自动去重。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            {/* 表单顶部必填说明（规范 12）：必须解析出至少一把密钥才能提交。 */}
            <RequiredFieldsNote />
            <div className="space-y-1">
              <Label htmlFor="batch-paste-keys">密钥列表（每行一把）</Label>
            <Textarea
              id="batch-paste-keys"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={6}
              placeholder={"sk-...\nsk-...\n# 备注行会被跳过"}
              className="font-mono text-2xs"
            />
            </div>
            <p className="text-2xs text-faint">
              解析到 <span className="tnum">{parsed.entries.length}</span> 把
              {parsed.duplicates > 0 ? "；重复跳过 " + parsed.duplicates + " 把" : ""}
              。确认后逐条提交，结果以汇总提示为准。
            </p>
            {report && report.failed.length > 0 ? (
              <Alert variant={locked ? "warning" : "danger"}>
                <AlertTitle>
                  新增 {report.ok} 把
                  {report.duplicate > 0 ? " · 重复跳过 " + report.duplicate + " 把" : ""}
                  {" · 未成功 " + report.failed.length + " 把"}
                </AlertTitle>
                <AlertDescription>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {report.failed.map((item, index) => (
                      <li key={item.entry.apiKey + "-" + index}>
                        第 {index + 1} 条{item.entry.label ? "（" + item.entry.label + "）" : ""}：
                        {item.uncertain ? "结果不确定，可能已创建" : "未生效"} — {item.reason}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1">
                    未成功的条目已保留在输入框，可直接修改后重试；已成功的不再重复写入。
                  </p>
                  {locked ? (
                    <p role="alert" className="mt-1 font-medium">
                      存在结果不确定的条目：请先关闭窗口刷新密钥列表核对，完成前不能再次提交。
                    </p>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}
            <SaveSlowHint pending={busy} />
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={guard.requestClose}>
              取消
            </Button>
            <Button
              loading={busy}
              loadingLabel={SAVE_PENDING_LABEL}
              disabled={!ready || locked}
              title={locked ? "存在结果不确定的条目：先关闭窗口刷新核对" : ready ? undefined : "先粘贴至少一把密钥"}
              onClick={() => {
                if (!locked && !busy && ready) onConfirm(parsed.entries, parsed.duplicates);
              }}
            >
              逐条添加 {parsed.entries.length} 把
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}

/** 单条添加弹窗（两态共用）：密钥 + 备注；密钥平权，无主备概念（ADR-026）。 */
function AddKeyDialog({
  busy,
  locked = false,
  onConfirm,
  onClose,
}: {
  busy: boolean;
  /** 上一次提交超时：结果不确定，锁定提交直到用户刷新核对（票 141）。 */
  locked?: boolean;
  onConfirm: (label: string, apiKey: string) => void;
  onClose: () => void;
}) {
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const ready = apiKey.trim() !== "";
  // W4-A2 弹窗草稿守卫（D11 统一实现）：填了备注或密钥后 Esc/遮罩/取消先确认「放弃修改？」。
  const guard = useDialogDraftGuard({
    dirty: label.trim() !== "" || apiKey.trim() !== "",
    onClose,
    description: "弹窗内已填的密钥明文不会写入任何上游，关闭后将丢失。",
  });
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
          onSubmit={() => {
            if (ready && !locked) onConfirm(label.trim(), apiKey.trim());
          }}
          submitDisabled={!ready || busy || locked}
        >
          <DialogHeader>
            <DialogTitle>添加密钥</DialogTitle>
            <DialogDescription>
              密钥以密文落库，列表只显示尾 4 位；明文只在提交时传输，控制台不回显。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div className="space-y-3">
              {/* 表单顶部必填说明（规范 12）：API Key 必填，备注可选。 */}
              <RequiredFieldsNote />
              {/* 票 201：字段标签与控件走表单原语（规范 4.1 / 12 / 7.9），间距归 Field 档位；
                必填星号由 required 自动补。密钥的 id 被 w7_upstream_identity 等验收脚本
                当选择器，原样保留。 */}
              <Field required label="API Key">
                <PasswordInput
                  id="up-key-secret"
                  autoFocus
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="仅提交后保存为密文"
                />
              </Field>
              <Field label="备注（选填）">
                <Input
                  id="up-key-label"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="如 主账号 / 备用账号"
                />
              </Field>
            </div>
            {locked ? (
              <p role="alert" className="text-2xs leading-snug text-warning-text">
                {SAVE_UNCERTAIN_TITLE}，{SAVE_UNCERTAIN_TEXT}
              </p>
            ) : null}
            <SaveSlowHint pending={busy} />
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={guard.requestClose}>
              取消
            </Button>
            <Button
              loading={busy}
              loadingLabel={SAVE_PENDING_LABEL}
              disabled={!ready || locked}
              title={
                locked
                  ? "上次提交超时：先关闭窗口刷新密钥列表，核对后再决定是否重试"
                  : ready
                    ? undefined
                    : "先填写 API Key"
              }
              onClick={() => onConfirm(label.trim(), apiKey.trim())}
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}

/** 替换密钥弹窗：原子替换，旧值立即失效；列表位置/备注保持不变。 */
function ReplaceKeyDialog({
  row,
  busy,
  locked = false,
  onConfirm,
  onClose,
}: {
  row: UpstreamKey;
  busy: boolean;
  /** 上一次提交超时：结果不确定，锁定提交直到用户刷新核对（票 141）。 */
  locked?: boolean;
  onConfirm: (label: string, apiKey: string) => void;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(row.label);
  const [apiKey, setApiKey] = useState("");
  const ready = apiKey.trim() !== "";
  const guard = useDialogDraftGuard({
    dirty: apiKey.trim() !== "" || label.trim() !== row.label,
    onClose,
    description: "弹窗内已填的新密钥明文不会写入任何上游，关闭后将丢失。",
  });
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
          onSubmit={() => {
            if (ready && !locked) onConfirm(label.trim(), apiKey.trim());
          }}
          submitDisabled={!ready || busy || locked}
        >
          <DialogHeader>
            <DialogTitle>替换密钥</DialogTitle>
            <DialogDescription>
              保存后旧密钥立即失效，新密钥从当前位置接管；只会下发一次配置。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div className="space-y-3">
              {/* 表单顶部必填说明（规范 12）：新 API Key 必填，备注可选。 */}
              <RequiredFieldsNote />
              <Field required label="新 API Key">
                <PasswordInput
                  id="up-key-replace-secret"
                  autoFocus
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="仅提交后保存为密文"
                />
              </Field>
              <Field label="备注">
                <Input
                  id="up-key-replace-label"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="留空沿用原备注"
                />
              </Field>
              <p className="text-2xs text-faint">
                旧密钥明文不可恢复；如果新密钥还未在上游开通，请先取消。
              </p>
            </div>
            {locked ? (
              <p role="alert" className="text-2xs leading-snug text-warning-text">
                {SAVE_UNCERTAIN_TITLE}，{SAVE_UNCERTAIN_TEXT}
              </p>
            ) : null}
            <SaveSlowHint pending={busy} />
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={guard.requestClose}>
              取消
            </Button>
            <Button
              loading={busy}
              loadingLabel={SAVE_PENDING_LABEL}
              disabled={!ready || locked}
              title={
                locked
                  ? "上次提交超时：先关闭窗口刷新密钥列表，核对后再决定是否重试"
                  : ready
                    ? undefined
                    : "先填写新 API Key"
              }
              onClick={() => onConfirm(label.trim(), apiKey.trim())}
            >
              确认替换
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}

interface KeyRowModel {
  id: string;
  /** 1-based ordinal in the same (created_at_ms, id) order AG uses for provider #N. */
  seq: number;
  label: string;
  masked: string;
  createdText: string;
  /** 已存行才有：最近一次逐把测试；pending 草稿行恒为 null */
  lastTest: UpstreamKey["last_test"];
  lastTestAtMs: number;
  pending?: boolean;
}

/** 逐把测试结果（ADR-026 ③）：失效标红 danger、成功标绿、未测中性，含测试时间。
 * W8 t03：统一走 ResultCell 固定两行槽位（第一行徽章、第二行时间，空槽也占位）——
 * 结果从无到有只填充槽位，行高与列宽不变；ticket 04 的行内单把测试直接复用该槽位。 */
function KeyTestCell({ row }: { row: KeyRowModel }) {
  const { mode: timezone } = useTimezone();
  if (row.pending || row.lastTest === null || row.lastTest === undefined) {
    return <ResultCell primary={<StatusBadge tone="neutral">未测试</StatusBadge>} />;
  }
  const testedAt = row.lastTestAtMs > 0 ? formatDateTime(row.lastTestAtMs, timezone) : "";
  if (row.lastTest.ok) {
    return (
      <ResultCell
        primary={
          <StatusBadge tone="success">
            HTTP {row.lastTest.status_code} · {row.lastTest.latency_ms} ms
          </StatusBadge>
        }
        secondary={testedAt}
        secondaryClassName="tnum text-faint"
      />
    );
  }
  const reason =
    row.lastTest.error ||
    (row.lastTest.status_code > 0 ? "HTTP " + row.lastTest.status_code : "连接失败");
  return (
    <ResultCell
      primary={
        <StatusBadge tone="danger" title={reason}>
          {reason}
        </StatusBadge>
      }
      secondary={testedAt}
      secondaryClassName="tnum text-danger-text"
    />
  );
}

/** 密钥裸表（W9：auto 列宽）：各列随内容自适应，备注列吸收剩余宽度；操作列始终最后一列 +
 * sticky right 且按内容 max-content 收缩；结果列固定两行槽位——测试结果出现时行高不跳。 */
export function KeysTable({
  rows,
  selected,
  onToggle,
  onToggleAll,
  selectable,
  actions,
}: {
  rows: KeyRowModel[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  onToggleAll: (checked: boolean) => void;
  selectable: boolean;
  actions: (row: KeyRowModel) => ReactNode;
}) {
  const allSelected = selectable && rows.length > 0 && rows.every((row) => selected.has(row.id));
  return (
    <TableWrap>
      <Table>
        <THead>
          <tr>
            {selectable ? (
              <TH className="w-[1%] whitespace-nowrap">
                <Checkbox
                  checked={allSelected}
                  onCheckedChange={(checked) => onToggleAll(checked === true)}
                  aria-label="全选密钥"
                />
              </TH>
            ) : null}
            {/* 编号列：右对齐 + 等宽数字，#1/#10 的 # 与数字逐位对齐。 */}
            <TH
              className="w-[1%] whitespace-nowrap text-right"
              title="密钥编号（与基座网关 provider #N 同序）"
            >
              编号
            </TH>
            {/* 备注列（W9）：它是唯一的可伸缩文本列——w-full 让它吸收表格剩余宽度，单元格内单行
                截断（auto 布局下若不给宽度，会被挤成逐字换行）。 */}
            <TH className="w-full whitespace-nowrap">备注</TH>
            <TH className="whitespace-nowrap">密钥</TH>
            <TH className="whitespace-nowrap">测试结果</TH>
            <TH className="whitespace-nowrap">创建时间</TH>
            {/* 操作列 = 最后一列 + 尾部冻结（W5 D1）：裸表也复用 lib/table-columns 的冻结列类；
                W6 ticket 11：表头与内容同右对齐（贴边规则与三套表格组件一致）；
                W9：auto 布局下按内容 max-content 收缩，不再按按钮数估算固定宽度。 */}
            <TH
              className={FROZEN_COLUMN_HEADER_CLASS + " text-right " + ACTION_COLUMN_SIZING_CLASS}
            >
              操作
            </TH>
          </tr>
        </THead>
        <tbody>
          {rows.map((row) => (
            <TR key={row.id} className={TWO_LINE_ROW_CLASS}>
              {selectable ? (
                <TD>
                  <Checkbox
                    checked={selected.has(row.id)}
                    onCheckedChange={() => onToggle(row.id)}
                    aria-label={"选择密钥 " + (row.label || row.masked)}
                  />
                </TD>
              ) : null}
              <TD className="text-right">
                <span className="tnum text-2xs text-faint">#{row.seq}</span>
              </TD>
              <TD className="w-full">
                <span
                  className="flex items-center gap-1.5 truncate font-medium text-title"
                  title={row.label || undefined}
                >
                  <span className="truncate">{row.label || "未命名"}</span>
                  {row.pending ? <StatusBadge tone="warning">待保存</StatusBadge> : null}
                </span>
              </TD>
              <TD className="whitespace-nowrap">
                <span className="tnum font-mono text-2xs">{row.masked}</span>
              </TD>
              <TD>
                <KeyTestCell row={row} />
              </TD>
              <TD className="whitespace-nowrap">
                <span className="tnum text-2xs text-body">{row.createdText}</span>
              </TD>
              {/* W6 ticket 11：操作单元格内容统一由 KeysTable 套 justify-end 包装（user story 38），
                  两个调用点不再各自手写对齐。W9：操作列按内容 max-content 收缩。 */}
              <TD className={FROZEN_COLUMN_CELL_CLASS + " " + ACTION_COLUMN_SIZING_CLASS}>
                {/* W8 t03：固定最小按钮宽度（min-w-14），「测试/测试中」文案切换不改变操作列。 */}
                <div className={STABLE_ACTION_CELL_WRAPPER_CLASS}>{actions(row)}</div>
              </TD>
            </TR>
          ))}
        </tbody>
      </Table>
    </TableWrap>
  );
}

function PanelHeader({
  count,
  limit,
  hint,
  onAdd,
  onBatch,
  addDisabled,
  batchActions,
}: {
  count: number;
  limit: number;
  hint: string;
  onAdd: () => void;
  onBatch: () => void;
  addDisabled: boolean;
  /** 已存面板才有：勾选后出现的批量测试 + 批量删除（同排并列） */
  batchActions?: ReactNode;
}) {
  const AddIcon = ACTION_ICONS.add;
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <p className="text-2xs text-faint">{hint}</p>
      <div className="flex items-center gap-2">
        {batchActions}
        <span className="text-2xs text-faint tnum">
          {count} / {limit} 把
        </span>
        <Button variant="secondary" size="sm" disabled={addDisabled} onClick={onBatch}>
          批量粘贴
        </Button>
        <Button size="sm" disabled={addDisabled} onClick={onAdd}>
          <AddIcon className="h-3.5 w-3.5" /> 添加密钥
        </Button>
      </div>
      {addDisabled && (
        <p className="basis-full text-2xs text-faint">
          密钥数量已达 {limit} 把上限：先删除不用的密钥，才能继续添加或批量粘贴。
        </p>
      )}
    </div>
  );
}

/** 已保存上游的源密钥面板：密钥平权（ADR-026）——改名/替换/删除/逐把测试/勾选批量删除。 */
export function UpstreamKeysPanel({ upstreamId }: { upstreamId: string }) {
  const qc = useQueryClient();
  const { can } = usePermissions();
  // 测试会真实请求上游（写操作）：没有 upstreams:write 时按钮不出现，与规范 7.10 一致。
  const canTest = can("upstreams:write");
  const { mode: timezone } = useTimezone();
  const q = useQuery({
    queryKey: ["upstream-keys", upstreamId],
    queryFn: () => controlPlane.upstreams.listKeys(upstreamId),
  });
  const keys = q.data?.items ?? [];
  const limit = q.data?.limit ?? KEY_LIMIT;

  const [adding, setAdding] = useState(false);
  const [batching, setBatching] = useState(false);
  const [batchReport, setBatchReport] = useState<BatchAddReport | null>(null);
  const [deletingKey, setDeletingKey] = useState<UpstreamKey | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // 批量删除密钥不可逆（ADR-053 / 规范 10.3）：先确认并写明影响把数。
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [replacing, setReplacing] = useState<UpstreamKey | null>(null);
  const [renaming, setRenaming] = useState<UpstreamKey | null>(null);
  const [renameLabel, setRenameLabel] = useState("");
  const [renameVerifying, setRenameVerifying] = useState(false);
  const [renameVerifyError, setRenameVerifyError] = useState<string | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["upstream-keys", upstreamId] });
    void qc.invalidateQueries({ queryKey: ["upstream", upstreamId] });
    void qc.invalidateQueries({ queryKey: ["upstreams"] });
  };

  const add = useMutation({
    mutationFn: (vars: { label: string; apiKey: string }) =>
      controlPlane.upstreams.createKey(upstreamId, {
        label: vars.label,
        api_key: vars.apiKey,
      }),
    onSuccess: () => {
      announceSaveApplied("密钥已添加");
      setAdding(false);
      refresh();
    },
    onError: (error) => announceSaveFailed(error),
  });

  const batchNextNo = useMemo(() => {
    const maxNo = keys.reduce(
      (max, key) => Math.max(max, Number(/^批次 (\d+)$/.exec(key.label)?.[1] ?? 0)),
      0,
    );
    return maxNo + 1;
  }, [keys]);

  const batchAdd = useMutation({
    mutationFn: async (entries: Array<{ label: string; apiKey: string }>) => {
      const report: BatchAddReport = { ok: 0, duplicate: 0, failed: [] };
      for (const entry of entries) {
        try {
          await controlPlane.upstreams.createKey(upstreamId, {
            label: "批次 " + batchNextNo,
            api_key: entry.apiKey,
          });
          report.ok += 1;
        } catch (error) {
          const kind = classifyKeyAddError(error);
          if (kind === "duplicate") {
            report.duplicate += 1;
            continue;
          }
          report.failed.push({
            entry,
            uncertain: kind === "uncertain",
            reason: saveFailureReason(error),
          });
        }
      }
      return report;
    },
    onSuccess: (report) => {
      const parts = ["新增 " + report.ok + " 把"];
      if (report.duplicate > 0) parts.push("重复跳过 " + report.duplicate + " 把");
      if (report.failed.length > 0) parts.push("未成功 " + report.failed.length + " 把");
      if (report.failed.length > 0) {
        announceSavePartial(parts.join(" · "));
        // FB-05 / RED-05：部分失败保留弹窗、逐条原因与未成功明文，已成功的不再重复写入。
        setBatchReport(report);
      } else {
        announceSaveApplied(parts.join(" · "));
        setBatchReport(null);
        setBatching(false);
      }
      refresh();
    },
    onError: (error) => announceSaveFailed(error),
  });

  const replace = useMutation({
    mutationFn: (vars: { row: UpstreamKey; label: string; apiKey: string }) =>
      controlPlane.upstreams.replaceKey(upstreamId, vars.row.id, {
        label: vars.label,
        api_key: vars.apiKey,
      }),
    onSuccess: () => {
      announceSaveApplied("密钥已替换，旧密钥已失效");
      setReplacing(null);
      refresh();
    },
    onError: (error) => announceSaveFailed(error),
  });

  const rename = useMutation({
    mutationFn: () => {
      if (!renaming) throw new Error("未选中密钥行");
      return controlPlane.upstreams.updateKey(upstreamId, renaming.id, {
        label: renameLabel.trim(),
      });
    },
    onSuccess: () => {
      announceSaveApplied("备注已更新");
      setRenameVerifyError(null);
      setRenaming(null);
      refresh();
    },
    onError: (error) => announceSaveFailed(error),
  });

  const renameLocked = isUncertainWriteError(rename.error);

  // 结果不确定的改名：输入与提交锁定，必须真正等密钥列表 refetch 成功后才清错误、关闭并解锁；
  // 核对失败保持弹窗、当前备注草稿与锁定，可原地重试；不再 fire-and-forget invalidate 后立刻可重开。
  const verifyRenameAndClose = async (): Promise<void> => {
    if (renameVerifying || rename.isPending) return;
    setRenameVerifying(true);
    setRenameVerifyError(null);
    try {
      const result = await q.refetch();
      if (result.isError) throw result.error ?? new Error("刷新密钥列表失败");
      rename.reset();
      setRenameVerifyError(null);
      setRenaming(null);
      // 列表已实际回读成功；只刷新依赖它的摘要查询。
      void qc.invalidateQueries({ queryKey: ["upstream", upstreamId] });
      void qc.invalidateQueries({ queryKey: ["upstreams"] });
    } catch (error) {
      setRenameVerifyError(saveFailureReason(error));
    } finally {
      setRenameVerifying(false);
    }
  };

  // W4-A2 弹窗草稿守卫（D11 统一实现）：备注改了之后 Esc/遮罩/取消先确认「放弃修改？」。
  const renameGuard = useDialogDraftGuard({
    dirty: renaming !== null && renameLabel !== renaming.label,
    onClose: () => {
      // 在途提交/核对期间不允许关闭或解锁。
      if (rename.isPending || renameVerifying) return;
      if (rename.error) {
        rename.reset();
        refresh();
      }
      setRenameVerifyError(null);
      setRenaming(null);
    },
    description: "已改的备注不会写入，关闭后将丢失。",
  });
  const requestRenameClose = () => {
    if (rename.isPending || renameVerifying) return;
    // 不确定结果先走真实列表核对；成功才关闭并解锁，不把「关闭弹窗」当作核对成功。
    if (renameLocked) {
      void verifyRenameAndClose();
      return;
    }
    renameGuard.requestClose();
  };

  const del = useMutation({
    mutationFn: (key: UpstreamKey) => controlPlane.upstreams.removeKey(upstreamId, key.id),
    onSuccess: () => {
      announceSaveApplied("密钥已删除，已从列表移除");
      refresh();
    },
    onError: (error) => announceSaveFailed(error),
  });

  /** 密钥测试（W8 票04）：行内单把与多选批量共用同一 POST，结果落库并回填对应行。 */
  const testKeys = useMutation({
    mutationFn: (target: KeyTestTarget) =>
      controlPlane.upstreams.testKeys(upstreamId, keyTestInput(target)),
    onSuccess: (result, target) => {
      const notice = keyTestNotice(target, result);
      if (notice.tone === "warning")
        // 规范 10.2：警示类提示带一个动作——按本次同一目标重跑密钥测试。
        toast.warning(notice.title, {
          description: notice.description,
          action: { label: "重试", onClick: () => testKeys.mutate(target) },
        });
      else toast.success(notice.title, { description: notice.description });
      // 批量完成后收掉选中态：批量按钮只属于「本次多选」。
      if ("keyIds" in target) setSelected(new Set());
      refresh();
    },
    onError: (error) => announceSaveFailed(error),
  });

  const batchDelete = useMutation({
    mutationFn: () => controlPlane.upstreams.batchDeleteKeys(upstreamId, { ids: [...selected] }),
    // W10 乙-8：批量删除要么都删、要么都不删。删不掉时后端返 409（文案里已写明
    // 哪几把、为什么），走 onError；成功时 deleted 就是本次全部。
    onSuccess: (result) => {
      announceSaveApplied("已删除 " + result.deleted + " 把密钥");
      setSelected(new Set());
      refresh();
    },
    onError: (error) => announceSaveFailed(error),
  });

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const rows: KeyRowModel[] = keys.map((key, index) => ({
    id: key.id,
    seq: index + 1,
    label: key.label,
    masked: key.masked,
    createdText: formatDateTime(key.created_at_ms, timezone),
    lastTest: key.last_test,
    lastTestAtMs: key.last_test_at_ms ?? 0,
    pending: false,
  }));

  const selectedCount = selected.size;
  const DeleteIcon = ACTION_ICONS.delete;
  const TestIcon = ACTION_ICONS.testConnection;
  // 正在测试的目标：只有它（批量则它的每一行）显示「测试中」，其余按钮禁用但文案不变。
  const activeTarget = testKeys.isPending ? (testKeys.variables ?? null) : null;
  const batchTarget = batchTestTarget(selected);
  const batchTestPending = activeTarget !== null && "keyIds" in activeTarget;
  const batchActions = batchTarget ? (
    <>
      {canTest ? (
        <Button
          variant="secondary"
          size="sm"
          // 固定按钮宽度（W8 票04）：文案在「批量测试 N 把 / 测试中」间切换时不挤动并列的批量删除。
          className="min-w-40"
          disabled={testKeys.isPending}
          title={"只测试选中的 " + selectedCount + " 把密钥"}
          onClick={() => testKeys.mutate(batchTarget)}
        >
          <TestIcon className="h-3.5 w-3.5" />
          {batchTestLabel(batchTestPending, selectedCount)}
        </Button>
      ) : null}
      <Button
        variant="danger"
        size="sm"
        disabled={batchDelete.isPending || selectedCount >= keys.length}
        title={selectedCount >= keys.length ? "至少保留一把密钥，先新增一把再删除" : undefined}
        onClick={() => setBatchDeleteOpen(true)}
      >
        <DeleteIcon className="h-3.5 w-3.5" /> 删除选中 {selectedCount} 把
      </Button>
    </>
  ) : null;

  return (
    <div className="space-y-2">
      <PanelHeader
        count={keys.length}
        limit={limit}
        hint="每把密钥=一个独立 AG 上游，同层概率分流（P2C）；失效密钥标红。明文只在提交时传输，控制台不回显。"
        onAdd={() => setAdding(true)}
        onBatch={() => setBatching(true)}
        addDisabled={keys.length >= limit}
        batchActions={batchActions}
      />
      {q.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : q.isError ? (
        <div className="flex items-center gap-2 text-2sm text-danger-text">
          密钥加载失败：{(q.error as Error).message}
          <Button variant="secondary" size="sm" onClick={() => void q.refetch()}>
            重试
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <p className="py-6 text-center text-2sm text-faint">
          还没有密钥；至少保留一把密钥后才能保存与调用。
        </p>
      ) : (
        <KeysTable
          rows={rows}
          selected={selected}
          onToggle={toggle}
          onToggleAll={(checked) =>
            setSelected(checked ? new Set(rows.map((row) => row.id)) : new Set())
          }
          selectable
          actions={(row) => {
            // 票 138：删除没有确认框，提交中禁用并写明原因，避免连点发出两次写请求。
            const deleting = del.isPending && del.variables?.id === row.id;
            return (
              <div className="flex gap-1">
                {canTest ? (
                  <ActionButton
                    action="testConnection"
                    size="sm"
                    disabled={testKeys.isPending}
                    title="只对该密钥发起一次最小鉴权请求"
                    onClick={() => testKeys.mutate({ keyId: row.id })}
                  >
                    {rowTestLabel(testKeys.isPending, isKeyTestTarget(activeTarget, row.id))}
                  </ActionButton>
                ) : null}
                <ActionButton
                  action="rename"
                  size="sm"
                  onClick={() => {
                    setRenaming(keys.find((key) => key.id === row.id)!);
                    setRenameLabel(row.label);
                    setRenameVerifyError(null);
                    rename.reset();
                  }}
                >
                  改名
                </ActionButton>
                <ActionButton
                  action="replaceKey"
                  size="sm"
                  title="用新密钥替换这一把；旧密钥立即失效"
                  onClick={() => setReplacing(keys.find((key) => key.id === row.id)!)}
                >
                  替换
                </ActionButton>
                <ActionButton
                  action="delete"
                  size="sm"
                  disabled={deleting || keys.length <= 1}
                  title={pendingTitle(
                    deleting,
                    keys.length <= 1 ? "至少保留一把密钥，先新增一把再删除" : undefined,
                  )}
                  onClick={() => setDeletingKey(keys.find((key) => key.id === row.id)!)}
                >
                  {pendingLabel(deleting, "删除")}
                </ActionButton>
              </div>
            );
          }}
        />
      )}

      {adding ? (
        <AddKeyDialog
          busy={add.isPending}
          locked={isUncertainWriteError(add.error)}
          onConfirm={(label, apiKey) => add.mutate({ label, apiKey })}
          onClose={() => {
            // 超时关窗 = 刷新核对：重读密钥列表并清掉超时锁（票 141）。
            if (add.error) {
              add.reset();
              refresh();
            }
            setAdding(false);
          }}
        />
      ) : null}
      {replacing ? (
        <ReplaceKeyDialog
          row={replacing}
          busy={replace.isPending}
          locked={isUncertainWriteError(replace.error)}
          onConfirm={(label, apiKey) => replace.mutate({ row: replacing, label, apiKey })}
          onClose={() => {
            if (replace.error) {
              replace.reset();
              refresh();
            }
            setReplacing(null);
          }}
        />
      ) : null}
      {batching ? (
        <BatchPasteDialog
          existingPlain={[]}
          busy={batchAdd.isPending}
          report={batchReport}
          onConfirm={(entries) => batchAdd.mutate(entries)}
          onClose={() => {
            if (batchAdd.error || batchReport?.failed.some((item) => item.uncertain)) {
              batchAdd.reset();
              refresh();
            }
            setBatchReport(null);
            setBatching(false);
          }}
        />
      ) : null}

      <Dialog
        open={renaming !== null}
        onOpenChange={(open) => {
          if (!open) requestRenameClose();
        }}
      >
        <DialogContent
          className="max-w-md"
          onSubmit={() => {
            if (
              renaming &&
              renameLabel.trim() !== "" &&
              !rename.isPending &&
              !renameLocked &&
              !renameVerifying
            ) {
              rename.mutate();
            }
          }}
          submitDisabled={
            renameLabel.trim() === "" || rename.isPending || renameLocked || renameVerifying
          }
        >
          <DialogHeader>
            <DialogTitle>重命名密钥</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <Field label="备注">
              <Input
                id="up-key-rename"
                value={renameLabel}
                disabled={rename.isPending || renameLocked || renameVerifying}
                aria-describedby={renameLocked ? "up-key-rename-lock" : undefined}
                onChange={(e) => {
                  if (rename.isPending || renameLocked || renameVerifying) return;
                  setRenameLabel(e.target.value);
                }}
              />
            </Field>
            <SaveSlowHint pending={rename.isPending} />
            {renameLocked ? (
              <div
                id="up-key-rename-lock"
                role="alert"
                data-slot="rename-key-uncertain-lock"
                className="space-y-2 rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-2xs leading-snug text-warning-text"
              >
                <p>
                  {SAVE_UNCERTAIN_TITLE}，{SAVE_UNCERTAIN_TEXT}
                  当前备注输入已锁定；请先刷新核对密钥列表，核对成功前不能关闭或再次提交。
                </p>
                {renameVerifyError ? (
                  <p role="alert" className="font-medium">
                    核对失败：{renameVerifyError}。备注草稿与不确定锁仍保留，请重试「刷新核对」。
                  </p>
                ) : null}
                <Button
                  variant="secondary"
                  size="sm"
                  loading={renameVerifying}
                  loadingLabel="核对中…"
                  disabled={rename.isPending || renameVerifying}
                  onClick={() => void verifyRenameAndClose()}
                >
                  刷新核对
                </Button>
              </div>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={rename.isPending || renameVerifying}
              onClick={requestRenameClose}
            >
              {renameLocked ? "核对并关闭" : "取消"}
            </Button>
            <Button
              loading={rename.isPending}
              loadingLabel={SAVE_PENDING_LABEL}
              disabled={renameLabel.trim() === "" || renameLocked || renameVerifying}
              title={
                renameLocked
                  ? "上次提交结果不确定：先刷新核对密钥列表；核对成功前输入与提交保持锁定"
                  : renameLabel.trim() === ""
                    ? "备注不能为空"
                    : undefined
              }
              onClick={() => {
                if (renameLabel.trim() === "" || rename.isPending || renameLocked || renameVerifying) return;
                rename.mutate();
              }}
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={batchDeleteOpen}
        onOpenChange={setBatchDeleteOpen}
        title={"删除选中的 " + selectedCount + " 把密钥？"}
        description={
          "将从该上游删除这 " +
          selectedCount +
          " 把密钥：使用这些密钥的上游请求会失败，删除后不可恢复；上游至少保留一把密钥。"
        }
        confirmLabel="删除"
        destructive
        onConfirm={() => batchDelete.mutate()}
      />
      <ConfirmDialog
        open={deletingKey !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingKey(null);
        }}
        title={"删除密钥" + (deletingKey && deletingKey.label ? "「" + deletingKey.label + "」" : "") + "？"}
        description="将立即从该上游移除这把密钥，使用它的请求可能失败；上游至少保留一把密钥，删除后不可恢复。"
        confirmLabel="删除"
        destructive
        onConfirm={() => {
          if (deletingKey) del.mutate(deletingKey);
        }}
      />

      {renameGuard.confirmNode}
    </div>
  );
}

/** 新建未保存时的密钥草稿：行只存内存，保存时第一把随创建提交，其余逐条补录。 */
export function PendingKeysPanel({
  keys,
  onChange,
}: {
  keys: PendingKey[];
  onChange: (keys: PendingKey[]) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [batching, setBatching] = useState(false);

  const addPending = (label: string, apiKey: string) => {
    onChange([
      ...keys,
      { localId: "pending_" + Date.now().toString(36) + "_" + keys.length, label, apiKey },
    ]);
  };

  return (
    <div className="space-y-2">
      <PanelHeader
        count={keys.length}
        limit={KEY_LIMIT}
        hint="每把密钥=一个独立 AG 上游，平权分流；先登记在本地草稿，保存时随创建提交。"
        onAdd={() => setAdding(true)}
        onBatch={() => setBatching(true)}
        addDisabled={keys.length >= KEY_LIMIT}
      />
      {keys.length === 0 ? (
        <p className="py-6 text-center text-2sm text-faint">
          至少添加一把密钥才能保存；测试连接与获取模型都会用到其中一把。
        </p>
      ) : (
        <KeysTable
          rows={keys.map((key, index) => ({
            id: key.localId,
            seq: index + 1,
            label: key.label,
            masked: maskPreview(key.apiKey),
            createdText: "保存后生成",
            lastTest: null,
            lastTestAtMs: 0,
            pending: true,
          }))}
          selected={new Set()}
          onToggle={() => undefined}
          onToggleAll={() => undefined}
          selectable={false}
          actions={(row) => (
            <div className="flex gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="text-danger-text"
                onClick={() => onChange(keys.filter((key) => key.localId !== row.id))}
              >
                删除
              </Button>
            </div>
          )}
        />
      )}

      {adding ? (
        <AddKeyDialog
          busy={false}
          onConfirm={(label, apiKey) => {
            addPending(label, apiKey);
            setAdding(false);
          }}
          onClose={() => setAdding(false)}
        />
      ) : null}
      {batching ? (
        <BatchPasteDialog
          existingPlain={keys.map((key) => key.apiKey.trim())}
          busy={false}
          onConfirm={(entries) => {
            const base = keys.length;
            onChange([
              ...keys,
              ...entries.map((entry, index) => ({
                localId: "pending_" + Date.now().toString(36) + "_" + (base + index),
                label: entry.label,
                apiKey: entry.apiKey,
              })),
            ]);
            setBatching(false);
          }}
          onClose={() => setBatching(false)}
        />
      ) : null}
    </div>
  );
}
