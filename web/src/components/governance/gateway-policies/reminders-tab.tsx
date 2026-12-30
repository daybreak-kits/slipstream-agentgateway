import { useMemo, useRef, useState } from "react";

import { DataTable } from "@/components/data-table";
import { PageToolbar } from "@/components/governance/panel";
import { selectionAfterToggleAll, selectionColumn } from "@/components/table-selection";
import { ActionButton } from "@/components/ui/action-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { BulkBar, BulkBarAction } from "@/components/ui/bulk-bar";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RequiredFieldsNote, RequiredMark } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ACTION_ICONS } from "@/lib/icons";
import type { PoliciesResponse, PolicyConfig, PromptInjectionItemConfig } from "@/lib/policies";
import type { TableColumn } from "@/lib/table-columns";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";

import {
  PROMPT_INJECTION_NAME_MAX,
  PROMPT_INJECTION_RESERVED_MARKER,
  PROMPT_INJECTION_ROLE_OPTIONS,
  appendPromptInjectionItem,
  buildPromptInjectionItem,
  deletePromptInjectionItems,
  generatePromptInjectionId,
  isPromptInjectionEnabled,
  movePromptInjectionItem,
  promptInjectionBulkReasons,
  promptInjectionFormErrors,
  promptInjectionRoleLabel,
  promptInjectionSummary,
  replacePromptInjectionItem,
  setPromptInjectionEnabled,
  setPromptInjectionEnabledFor,
  trimPromptInjectionForm,
  type PromptInjectionFormValues,
  type PromptInjectionRole,
} from "./reminders";
import { DirtyHint } from "./shared";

const EMPTY_REMINDERS: PromptInjectionItemConfig[] = [];
const READ_ONLY_REASON = "只读账号缺少 policies:write 权限，不能修改提示词注入";
const DELETE_COLUMN_WIDTH = "17rem";

type DeleteTarget =
  | { kind: "single"; id: string; name: string }
  | { kind: "batch"; ids: string[] };

/**
 * 网关策略 · 提示词注入页签（ADR-106）：用户自定义条目的增删改查、启停、排序与批量草稿操作。
 * 所有修改只写页面级 policyDraft.prompt_injection.items，随策略整批保存/下发；本组件不取数，
 * 加载/错误/空/正常由页级既有四态与本表空/正常态覆盖。
 */
export function RemindersTab({
  data,
  draft,
  onDraftChange,
  canWrite,
  dirtyCount,
}: {
  data: PoliciesResponse;
  draft: PolicyConfig | null;
  onDraftChange: (draft: PolicyConfig | null) => void;
  canWrite: boolean;
  dirtyCount: number;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<PromptInjectionItemConfig | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);

  const source = draft ?? data.config;
  const items = source.prompt_injection?.items ?? EMPTY_REMINDERS;
  // 选中集合只认当前列表里仍存在的条目：外部刷新删掉条目后，计数与批量动作不携带脏 ID。
  const activeSelected = useMemo(() => {
    const ids = new Set(items.map((item) => item.id));
    return new Set(Array.from(selected).filter((id) => ids.has(id)));
  }, [items, selected]);
  const selectedItems = useMemo(
    () => items.filter((item) => activeSelected.has(item.id)),
    [items, activeSelected],
  );
  const anySelected = selectedItems.length > 0;
  const enabledSelected = selectedItems.filter(isPromptInjectionEnabled).length;

  const applyItems = (nextItems: PromptInjectionItemConfig[]) => {
    if (nextItems === items) return;
    const current = draft ?? data.config;
    const next = structuredClone(current);
    next.prompt_injection = { items: structuredClone(nextItems) };
    onDraftChange(next);
  };

  const openCreate = () => {
    if (!canWrite) return;
    setEditing(null);
    setFormOpen(true);
  };
  const openEdit = (item: PromptInjectionItemConfig) => {
    if (!canWrite) return;
    setEditing(item);
    setFormOpen(true);
  };
  const closeForm = () => {
    setFormOpen(false);
    setEditing(null);
  };
  const saveItem = (item: PromptInjectionItemConfig, isNew: boolean) => {
    if (!canWrite) return;
    const currentItems = source.prompt_injection?.items ?? EMPTY_REMINDERS;
    if (isNew) {
      applyItems(appendPromptInjectionItem(currentItems, item));
    } else {
      const existing = currentItems.find((row) => row.id === item.id);
      if (existing !== undefined && JSON.stringify(existing) === JSON.stringify(item)) {
        closeForm();
        return;
      }
      applyItems(replacePromptInjectionItem(currentItems, item));
    }
    closeForm();
  };

  const toggleItem = (item: PromptInjectionItemConfig) => {
    if (!canWrite) return;
    applyItems(setPromptInjectionEnabled(items, item.id, !isPromptInjectionEnabled(item)));
  };
  const moveItem = (item: PromptInjectionItemConfig, direction: "up" | "down") => {
    if (!canWrite) return;
    applyItems(movePromptInjectionItem(items, item.id, direction));
  };

  const bulkEnable = () => {
    if (!canWrite || !anySelected) return;
    applyItems(setPromptInjectionEnabledFor(items, activeSelected, true));
  };
  const bulkDisable = () => {
    if (!canWrite || !anySelected) return;
    applyItems(setPromptInjectionEnabledFor(items, activeSelected, false));
  };
  const askBulkDelete = () => {
    if (!canWrite || !anySelected) return;
    setDeleteTarget({ kind: "batch", ids: selectedItems.map((item) => item.id) });
  };
  const confirmDelete = () => {
    if (deleteTarget === null || !canWrite) return;
    const ids = new Set(
      deleteTarget.kind === "single" ? [deleteTarget.id] : deleteTarget.ids,
    );
    applyItems(deletePromptInjectionItems(items, ids));
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) next.delete(id);
      return next;
    });
    setDeleteTarget(null);
  };

  const bulkBaseReason = !canWrite
    ? READ_ONLY_REASON
    : !anySelected
      ? "先勾选下方至少一条提示词注入，再使用批量操作"
      : undefined;
  const bulkReasons = promptInjectionBulkReasons({
    canWrite,
    anySelected,
    allEnabled: anySelected && enabledSelected === selectedItems.length,
    allDisabled: anySelected && enabledSelected === 0,
    readOnlyReason: READ_ONLY_REASON,
  });
  const bulkEnableReason =
    bulkBaseReason ?? (bulkReasons.enableDisabledReason === "" ? undefined : bulkReasons.enableDisabledReason);
  const bulkDisableReason =
    bulkBaseReason ?? (bulkReasons.disableDisabledReason === "" ? undefined : bulkReasons.disableDisabledReason);

  const columns: TableColumn<PromptInjectionItemConfig>[] = [
    selectionColumn<PromptInjectionItemConfig>({
      rows: items,
      selected: activeSelected,
      rowId: (item) => item.id,
      rowName: (item) => item.name || "ID " + item.id,
      headerLabel: "全选当前列表的提示词注入",
      disabled: !canWrite,
      disabledReason: READ_ONLY_REASON,
      onToggleAll: () => {
        if (!canWrite) return;
        setSelected(selectionAfterToggleAll(items, activeSelected, (item) => item.id));
      },
      onToggleRow: (item, checked) => {
        if (!canWrite) return;
        setSelected((current) => {
          const next = new Set(current);
          if (checked) next.add(item.id);
          else next.delete(item.id);
          return next;
        });
      },
    }),
    {
      key: "name",
      label: "顺序与名称",
      identifier: true,
      cell: (item) => {
        const enabled = isPromptInjectionEnabled(item);
        const index = items.findIndex((row) => row.id === item.id);
        return (
          <div className="min-w-0 space-y-0.5" data-slot="reminder-name-cell">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="tnum text-2xs text-faint">{index + 1}</span>
              <span className="min-w-0 max-w-56 truncate font-medium text-title" title={item.name}>
                {item.name}
              </span>
              <StatusBadge tone={enabled ? "success" : "neutral"} data-slot="reminder-status">
                {enabled ? "已启用" : "已关闭"}
              </StatusBadge>
            </div>
            <div className="font-mono text-2xs text-faint" title="创建后不可修改的条目 ID">
              ID {item.id}
            </div>
          </div>
        );
      },
    },
    {
      key: "role",
      label: "目标角色",
      cell: (item) => (
        <span className="whitespace-nowrap text-2sm text-body" data-slot="reminder-role-label">
          {promptInjectionRoleLabel(item.role)}
        </span>
      ),
    },
    {
      key: "text",
      label: "提示词摘要",
      cell: (item) => (
        <span
          className="block max-w-72 truncate text-2sm text-body"
          title={item.text}
          data-slot="reminder-summary"
        >
          {promptInjectionSummary(item.text)}
        </span>
      ),
    },
    {
      key: "actions",
      label: "操作",
      sticky: "right",
      hideable: false,
      width: DELETE_COLUMN_WIDTH,
      cell: (item) => {
        const enabled = isPromptInjectionEnabled(item);
        const index = items.findIndex((row) => row.id === item.id);
        const label = item.name || "ID " + item.id;
        const upReason = !canWrite
          ? READ_ONLY_REASON
          : index <= 0
            ? "已是列表第一项，不能上移"
            : undefined;
        const downReason = !canWrite
          ? READ_ONLY_REASON
          : index >= items.length - 1
            ? "已是列表最后一项，不能下移"
            : undefined;
        return (
          <div className="flex items-center justify-end gap-1" data-slot="reminder-actions">
            <ActionButton
              action="moveUp"
              aria-label={"上移「" + label + "」"}
              disabled={upReason !== undefined}
              title={upReason ?? "上移「" + label + "」（越靠前越先追加）"}
              onClick={() => moveItem(item, "up")}
            >
              上移
            </ActionButton>
            <ActionButton
              action="moveDown"
              aria-label={"下移「" + label + "」"}
              disabled={downReason !== undefined}
              title={downReason ?? "下移「" + label + "」（越靠后越晚追加）"}
              onClick={() => moveItem(item, "down")}
            >
              下移
            </ActionButton>
            <ActionButton
              action="edit"
              aria-label={"编辑「" + label + "」"}
              disabled={!canWrite}
              title={canWrite ? "编辑名称、目标角色、正文与启用状态" : READ_ONLY_REASON}
              onClick={() => openEdit(item)}
            >
              编辑
            </ActionButton>
            <ActionButton
              action={enabled ? "disable" : "enable"}
              variant="secondary"
              data-slot="reminder-toggle"
              aria-label={(enabled ? "关闭" : "启用") + "「" + label + "」"}
              disabled={!canWrite}
              title={
                !canWrite
                  ? READ_ONLY_REASON
                  : enabled
                    ? "关闭后保存下发时不再注入这条提示词"
                    : "启用后保存下发时会追加这条提示词"
              }
              onClick={() => toggleItem(item)}
            >
              {enabled ? "关闭" : "启用"}
            </ActionButton>
            <ActionButton
              action="delete"
              aria-label={"删除「" + label + "」"}
              disabled={!canWrite}
              title={canWrite ? "从草稿删除这条提示词注入" : READ_ONLY_REASON}
              onClick={() => setDeleteTarget({ kind: "single", id: item.id, name: label })}
            >
              删除
            </ActionButton>
          </div>
        );
      },
    },
  ];

  const deleteTitle =
    deleteTarget === null
      ? ""
      : deleteTarget.kind === "single"
        ? "删除提示词「" + deleteTarget.name + "」？"
        : "删除选中的 " + String(deleteTarget.ids.length) + " 条提示词注入？";
  const deleteDescription =
    deleteTarget === null
      ? ""
      : deleteTarget.kind === "single"
        ? "将从草稿删除这条提示词（ID " +
          deleteTarget.id +
          "）。保存下发后它不再注入；删除后无法恢复，若只想暂停请改用「关闭」。"
        : "将从草稿删除选中的 " +
          String(deleteTarget.ids.length) +
          " 条提示词注入（其中 " +
          String(enabledSelected) +
          " 条已启用）。保存下发后它们不再注入；删除后无法恢复，若只想暂停请改用「批量关闭」。";

  return (
    <div className="space-y-3" data-slot="reminders-tab">
      <PageToolbar
        className="shrink-0"
        actions={
          <Button
            variant="primary"
            size="sm"
            data-slot="reminder-add"
            disabled={!canWrite}
            title={canWrite ? "新增一条用户自定义提示词注入" : READ_ONLY_REASON}
            onClick={openCreate}
          >
            <ACTION_ICONS.add className="h-3.5 w-3.5" /> 新增提示词
          </Button>
        }
      >
        <span className="text-2sm text-faint">
          自定义提示词按列表顺序追加到 chat 请求首条目标角色消息尾部；保存到草稿后由页面底部统一保存下发。
        </span>
      </PageToolbar>

      <DirtyHint count={dirtyCount} />

      {!canWrite ? (
        <Alert variant="info" data-slot="reminders-readonly">
          <AlertTitle>只读</AlertTitle>
          <AlertDescription>
            当前账号缺少 policies:write 权限：新增、编辑、启用/关闭、上移/下移、删除与批量操作都已禁用。如需修改，请联系管理员为你的角色授予 policies:write。
          </AlertDescription>
        </Alert>
      ) : null}

      <ul
        className="space-y-0.5 text-2xs text-faint"
        data-slot="reminders-scope"
        aria-label="提示词注入生效规则"
      >
        <li>
          · 仅对 chat 端点（/v1/chat/completions）生效；responses、原生 messages 与 generateContent 端点不注入。
        </li>
        <li>
          · 先执行请求体改写，再把已启用条目按列表顺序追加到改写结果中第一条目标角色消息的 content 尾部；列表顺序就是同角色的追加顺序。
        </li>
        <li>
          · 目标角色没有消息时跳过该条，不新建消息；列表为空或条目全部关闭时不注入。
        </li>
        <li>
          · 注入会增加输入词元用量；账本与日志仍按真实上游调用计量。名称最多 {PROMPT_INJECTION_NAME_MAX} 个字符，正文不得包含保留子串 {PROMPT_INJECTION_RESERVED_MARKER}。
        </li>
      </ul>

      <DataTable<PromptInjectionItemConfig>
        columns={columns}
        data={items}
        rowHeight="two-line"
        scroll="page"
        storageKey="slipstream.cols.gateway-policies.reminders"
        rowTone={(item) => (isPromptInjectionEnabled(item) ? undefined : "neutral")}
        // 规范 7.7：常显批量栏与列设置同一行行尾（DataTable 把同一份列设置菜单交进来，
        // 不再自建第二条工具条行）；窄屏在 BulkBar 的 flex-wrap 内换行，不溢出。
        renderToolbar={(columnSettings) => (
          <div data-slot="reminders-bulk-bar" className="shrink-0">
            <BulkBar
              count={activeSelected.size}
              unit="条"
              variant="standalone"
              onClear={anySelected ? () => setSelected(new Set()) : undefined}
              end={columnSettings}
            >
              <BulkBarAction
                action="enable"
                variant="secondary"
                data-slot="reminder-bulk-enable"
                disabled={bulkEnableReason !== undefined}
                title={bulkEnableReason ?? "把选中的条目全部设为启用（写入草稿）"}
                onClick={bulkEnable}
              >
                批量启用
              </BulkBarAction>
              <BulkBarAction
                action="disable"
                variant="secondary"
                data-slot="reminder-bulk-disable"
                disabled={bulkDisableReason !== undefined}
                title={bulkDisableReason ?? "把选中的条目全部设为关闭（写入草稿）"}
                onClick={bulkDisable}
              >
                批量关闭
              </BulkBarAction>
              <BulkBarAction
                action="delete"
                data-slot="reminder-bulk-delete"
                disabled={bulkBaseReason !== undefined}
                title={bulkBaseReason ?? "删除选中的条目（写入草稿）"}
                onClick={askBulkDelete}
              >
                批量删除
              </BulkBarAction>
              {!anySelected ? (
                <span className="text-2xs text-faint">先勾选下方条目，再使用批量操作</span>
              ) : bulkReasons.visibleReason !== "" ? (
                <span role="status" data-slot="reminder-bulk-reason" className="text-2xs text-faint">
                  {bulkReasons.visibleReason}
                </span>
              ) : null}
              {/* 列设置菜单由 DataTable 通过 renderToolbar 传入并挂到 BulkBar 的 end 槽位，
                  位于清除选择之后的行尾；读写权限不影响列显隐，只读时仍可用。 */}
            </BulkBar>
          </div>
        )}
        emptyText="尚未配置提示词注入"
        emptyDescription="列表为空时不会注入任何内容。点击「新增提示词」添加条目、选择目标角色并启用；保存到草稿后还需用页面底部的保存下发才会生效。"
        emptyAction={
          <Button
            variant="secondary"
            size="sm"
            disabled={!canWrite}
            title={canWrite ? undefined : READ_ONLY_REASON}
            onClick={openCreate}
          >
            <ACTION_ICONS.add className="h-3.5 w-3.5" /> 新增提示词
          </Button>
        }
      />

      {formOpen ? (
        <ReminderFormDialog
          key={editing === null ? "new-reminder" : editing.id}
          initial={editing}
          existingIds={items.map((item) => item.id)}
          onClose={closeForm}
          onSave={saveItem}
        />
      ) : null}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={deleteTitle}
        description={deleteDescription}
        confirmLabel="删除"
        destructive
        onConfirm={confirmDelete}
      />
    </div>
  );
}

/** 目标角色单选组（A11Y-04）：校验错误同时挂到 radiogroup 的 invalid/describedby 与带 id 的错误节点。 */
export function ReminderRoleField({
  role,
  onRoleChange,
  error,
}: {
  role: PromptInjectionRole;
  onRoleChange: (role: PromptInjectionRole) => void;
  error?: string;
}) {
  const invalid = Boolean(error);
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium text-title">
        目标角色
        <RequiredMark />
      </legend>
      <p id="reminder-role-hint" className="text-2xs text-faint">
        每条提示词只能单选一个目标角色，注入时追加到首条该角色消息的 content 尾部。
      </p>
      <RadioGroup
        value={role}
        onValueChange={(value) => onRoleChange(value as PromptInjectionRole)}
        aria-label="目标角色"
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? "reminder-role-hint reminder-role-error" : "reminder-role-hint"}
        className="grid gap-2 sm:grid-cols-2"
        data-slot="reminder-role-radio"
      >
        {PROMPT_INJECTION_ROLE_OPTIONS.map((option) => (
          <label
            key={option.value}
            className="flex items-start gap-2 rounded-md border border-border p-2.5 text-2sm"
          >
            <RadioGroupItem
              value={option.value}
              className="mt-0.5 shrink-0"
              data-slot={"reminder-role-" + option.value}
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="block font-medium text-body">{option.label}</span>
              <span className="block text-2xs leading-4 text-faint">{option.hint}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
      {invalid ? (
        <p id="reminder-role-error" role="alert" className="text-2xs text-danger-text">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

/** 新增/编辑单条提示词注入的弹窗：保存到草稿，不直接提交服务端。 */
function ReminderFormDialog({
  initial,
  existingIds,
  onClose,
  onSave,
}: {
  initial: PromptInjectionItemConfig | null;
  existingIds: string[];
  onClose: () => void;
  onSave: (item: PromptInjectionItemConfig, isNew: boolean) => void;
}) {
  const isNew = initial === null;
  const [name, setName] = useState(initial?.name ?? "");
  const [role, setRole] = useState<PromptInjectionRole>(initial?.role ?? "system");
  const [text, setText] = useState(initial?.text ?? "");
  const [enabled, setEnabled] = useState(
    initial === null ? true : isPromptInjectionEnabled(initial),
  );
  const [touched, setTouched] = useState<{ name: boolean; text: boolean }>({
    name: false,
    text: false,
  });
  const [submitted, setSubmitted] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  const values: PromptInjectionFormValues = { name, role, text, enabled };
  const trimmed = trimPromptInjectionForm(values);
  const errors = promptInjectionFormErrors(values);
  const showNameError = (touched.name || submitted) && errors.name !== undefined;
  const showTextError = (touched.text || submitted) && errors.text !== undefined;
  const showRoleError = submitted && errors.role !== undefined;
  const baseline: PromptInjectionFormValues = {
    name: initial?.name ?? "",
    role: initial?.role ?? "system",
    text: initial?.text ?? "",
    enabled: initial === null ? true : isPromptInjectionEnabled(initial),
  };
  const dirty =
    name !== baseline.name ||
    role !== baseline.role ||
    text !== baseline.text ||
    enabled !== baseline.enabled;
  const guard = useDialogDraftGuard({
    dirty,
    onClose,
    description: (isNew ? "新增" : "编辑") + "提示词弹窗里已填的内容不会保存，关闭后将丢失。",
  });

  const submit = () => {
    setSubmitted(true);
    if (Object.keys(errors).length > 0) {
      // INT-08：提交失败把焦点送到首个出错字段，读屏与键盘用户无需在长弹窗里寻找。
      if (errors.name !== undefined) nameRef.current?.focus();
      else if (errors.text !== undefined) textRef.current?.focus();
      return;
    }
    if (initial !== null) {
      onSave(buildPromptInjectionItem(initial.id, values), false);
      return;
    }
    const id = generatePromptInjectionId(existingIds);
    onSave(buildPromptInjectionItem(id, values), true);
  };

  return (
    <>
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next) guard.requestClose();
        }}
      >
        <DialogContent className="max-w-lg" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{isNew ? "新增提示词注入" : "编辑提示词注入"}</DialogTitle>
            <DialogDescription>
              {isNew
                ? "保存只写入本页草稿，并生成不可变的 4 位小写十六进制 ID；之后仍需在页面底部点击「保存」并确认下发才会生效。"
                : "保存只写入本页草稿；改名不会改变条目 ID；仍需在页面底部点击「保存」并确认下发才会生效。"}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="space-y-3">
              <RequiredFieldsNote />
              {initial !== null ? (
                <p className="text-2xs text-faint">
                  条目 ID：<span className="font-mono text-body">{initial.id}</span>（创建后不可修改）
                </p>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="reminder-name">
                  名称
                  <RequiredMark />
                </Label>
                <Input
                  ref={nameRef}
                  id="reminder-name"
                  data-slot="reminder-name-input"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  onBlur={() => {
                    setTouched((current) => ({ ...current, name: true }));
                    setName((current) => current.trim());
                  }}
                  placeholder="给这条提示词起一个便于识别的名字"
                  autoComplete="off"
                  aria-invalid={showNameError ? true : undefined}
                  aria-describedby={showNameError ? "reminder-name-error" : "reminder-name-hint"}
                />
                {showNameError ? (
                  <p
                    id="reminder-name-error"
                    role="alert"
                    className="text-2xs text-danger-text"
                    data-slot="reminder-name-error"
                  >
                    {errors.name}
                  </p>
                ) : (
                  <p id="reminder-name-hint" className="text-2xs text-faint">
                    用户自由命名，最多 {PROMPT_INJECTION_NAME_MAX} 个字符；失焦与保存时会去掉首尾空白。
                  </p>
                )}
              </div>

              <ReminderRoleField
                role={role}
                onRoleChange={setRole}
                error={showRoleError ? errors.role : undefined}
              />

              <div className="space-y-1.5">
                <Label htmlFor="reminder-text">
                  提示词正文
                  <RequiredMark />
                </Label>
                <Textarea
                  ref={textRef}
                  id="reminder-text"
                  data-slot="reminder-text-input"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  onBlur={() => {
                    setTouched((current) => ({ ...current, text: true }));
                    setText((current) => current.trim());
                  }}
                  rows={6}
                  className="min-h-32"
                  placeholder="填写要追加到目标角色首条消息末尾的提示词正文"
                  aria-invalid={showTextError ? true : undefined}
                  aria-describedby={showTextError ? "reminder-text-error" : "reminder-text-hint"}
                />
                {showTextError ? (
                  <p
                    id="reminder-text-error"
                    role="alert"
                    className="text-2xs text-danger-text"
                    data-slot="reminder-text-error"
                  >
                    {errors.text}
                  </p>
                ) : (
                  <p id="reminder-text-hint" className="text-2xs text-faint">
                    失焦与保存时会去掉首尾空白；正文不得包含保留子串 {PROMPT_INJECTION_RESERVED_MARKER}
                    （系统用它标记注入边界）。
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 rounded-md border border-border p-2.5">
                <div className="space-y-0.5">
                  <Label htmlFor="reminder-enabled">是否启用</Label>
                  <p id="reminder-enabled-hint" className="text-2xs text-faint">
                    关闭后保留条目与顺序，保存下发时不会注入；新建条目默认启用。
                  </p>
                </div>
                <Switch
                  id="reminder-enabled"
                  data-slot="reminder-enabled-switch"
                  checked={enabled}
                  onCheckedChange={setEnabled}
                  aria-describedby="reminder-enabled-hint"
                />
              </div>
              {submitted && Object.keys(errors).length > 0 ? (
                <p role="alert" className="text-2xs text-danger-text" data-slot="reminder-form-error">
                  还不能保存：请先修正上面标出的字段（当前名称长度为去掉首尾空白后的{" "}
                  {trimmed.name.length} 个字符）。
                </p>
              ) : null}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={() => guard.requestClose()}>
              取消
            </Button>
            <Button variant="primary" data-slot="reminder-form-save" onClick={submit}>
              <ACTION_ICONS.save className="h-3.5 w-3.5" /> 保存到草稿
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}
