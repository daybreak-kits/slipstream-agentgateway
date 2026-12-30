import { useEffect, useMemo, useState } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DirtyCountBadge,
  DirtyField,
  DirtySaveButton,
  DirtySummary,
} from "@/components/ui/dirty-field";
import { Field, FieldError, FieldLabel, RequiredFieldsNote } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { sameSet } from "@/lib/dirty-fields";
import { defaultNewRolePermissions, type PermissionGroup, type RoleDefinition } from "@/lib/roles";
import { useDirtyFields } from "@/lib/use-dirty-fields";

import { RolePermissionEditor } from "./role-permission-editor";

export interface RoleFormValues {
  name: string;
  /** 仅创建时可填；留空 = 后端自动生成 custom_xxx */
  key: string;
  description: string;
  permissions: string[];
}

interface RoleDrawerProps {
  open: boolean;
  /** null = 创建模式；非 null = 编辑（内置角色只读） */
  role: RoleDefinition | null;
  groups: PermissionGroup[];
  groupsPending: boolean;
  /** Initial/refetch failure of the permission registry: never seed or submit against an empty stand-in. */
  groupsError?: boolean;
  groupsErrorMessage?: string | null;
  groupsRetrying?: boolean;
  onRetryGroups?: () => void;
  pending: boolean;
  errorText: string | null;
  /** 票 51：409 的版本/重名冲突。 */
  conflictError?: unknown;
  onReload?: () => void;
  reloading?: boolean;
  onClose: () => void;
  onSubmit: (values: RoleFormValues) => void;
}

/**
 * 角色新建/编辑抽屉：基本信息 + 分节权限编辑器。
 * 内置角色只读（权限清单照常展示，checkbox 禁用）；自定义角色可全选/清空每组。
 */
export function RoleDrawer({
  open,
  role,
  groups,
  groupsPending,
  groupsError = false,
  groupsErrorMessage = null,
  groupsRetrying = false,
  onRetryGroups,
  pending,
  errorText,
  conflictError,
  onReload,
  reloading = false,
  onClose,
  onSubmit,
}: RoleDrawerProps) {
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [description, setDescription] = useState("");
  const [permissions, setPermissions] = useState<ReadonlySet<string>>(new Set());
  // W4-G：关闭前与打开时的基线比较，dirty 时先确认再放弃（Esc/遮罩/取消都汇入 requestClose）。
  const [baseline, setBaseline] = useState<{
    name: string;
    key: string;
    description: string;
    permissions: ReadonlySet<string>;
  } | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);
  // 新建角色时注册表异步到达后再补上默认勾选；用户未改动前不产生脏状态。
  const [defaultsSeeded, setDefaultsSeeded] = useState(false);

  const isOpen = open;
  const readOnly = role !== null && role.builtin;
  const isCreate = role === null;

  useEffect(() => {
    if (!isOpen) {
      setBaseline(null);
      setConfirmDiscard(false);
      setNameTouched(false);
      setDefaultsSeeded(false);
      return;
    }
    const initial = {
      name: role?.name ?? "",
      key: "",
      description: role?.description ?? "",
      permissions: new Set<string>(role?.permissions ?? []),
    };
    setName(initial.name);
    setKey(initial.key);
    setDescription(initial.description);
    setPermissions(initial.permissions);
    setBaseline(initial);
    setNameTouched(false);
  }, [isOpen, role]);

  useEffect(() => {
    if (!isOpen || role !== null || defaultsSeeded || groupsPending || groupsError) return;
    const defaults = defaultNewRolePermissions(groups);
    setPermissions(new Set(defaults));
    setBaseline((previous) =>
      previous === null ? previous : { ...previous, permissions: new Set(defaults) },
    );
    setDefaultsSeeded(true);
  }, [defaultsSeeded, groups, groupsError, groupsPending, isOpen, role]);

  const grantedCount = useMemo(() => permissions.size, [permissions]);

  // 字段级脏标记：baseline = 打开时的快照；保存成功后父级回填 role，重开即清零。
  const { dirtyCount, isDirty, isDirtyField } = useDirtyFields(
    readOnly ? null : baseline,
    { name, key, description, permissions },
    { equals: { permissions: sameSet } },
  );

  // 权限区块标题的未保存数量 = 新增 + 移除的权限键数，而不是「勾选了 N 项」。
  const permissionChangeCount = useMemo(() => {
    if (!baseline || !isDirtyField("permissions")) return 0;
    let changes = 0;
    for (const permission of permissions) if (!baseline.permissions.has(permission)) changes += 1;
    for (const permission of baseline.permissions) if (!permissions.has(permission)) changes += 1;
    return changes;
  }, [baseline, isDirtyField, permissions]);

  const resetField = (field: "name" | "key" | "description" | "permissions") => {
    if (!baseline) return;
    if (field === "name") setName(baseline.name);
    else if (field === "key") setKey(baseline.key);
    else if (field === "description") setDescription(baseline.description);
    else setPermissions(new Set(baseline.permissions));
  };

  const resetAll = () => {
    if (!baseline) return;
    setName(baseline.name);
    setKey(baseline.key);
    setDescription(baseline.description);
    setPermissions(new Set(baseline.permissions));
  };

  const requestClose = () => {
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  // 角色名称必填：清空后点保存要明确告诉用户卡在哪一步，而不是静默不动。
  const nameInvalid = nameTouched && name.trim().length === 0;

  const submit = () => {
    if (readOnly || groupsError) return;
    const cleanedName = name.trim();
    if (cleanedName.length === 0) {
      setNameTouched(true);
      return;
    }
    onSubmit({
      name: cleanedName,
      key: key.trim(),
      description: description.trim(),
      permissions: [...permissions].sort(),
    });
  };

  return (
    <>
      <Sheet
        open={isOpen}
        onOpenChange={(next) => {
          if (!next) requestClose();
        }}
      >
        <SheetContent size="xl" className="gap-0">
          <SheetHeader className="shrink-0 border-b border-border px-6 py-4 pr-14">
            <SheetTitle>
              {isCreate ? "新建角色" : readOnly ? "内置角色权限摘要" : "编辑角色"}
            </SheetTitle>
            <SheetDescription>
              {isCreate
                ? "创建自定义角色并勾选权限；权限键以后端注册表为准。"
                : readOnly
                  ? "内置角色权限由后端锁定，仅供查看，不可修改或删除。"
                  : "调整名称与权限后保存，变更立即对使用该角色的账号生效。"}
            </SheetDescription>
          </SheetHeader>

          <SheetBody className="space-y-3 px-6 py-4">
            <ConflictNotice error={conflictError} onReload={onReload} reloading={reloading} />
            {errorText !== null && (
              <Alert variant="danger">
                <span>{errorText}</span>
              </Alert>
            )}

            {/* 表单顶部必填说明（规范 12）：只有「角色名称」必填，星号见标签。 */}
            <RequiredFieldsNote />

            <div className="space-y-3">
              {/* 票 201：字段标签与控件走表单原语（规范 4.1 / 12 / 7.9），间距归 Field 档位；
                必填星号由 required 自动补。id 被 w7_dirty_field 等验收脚本当选择器，原样保留。 */}
              <DirtyField
                dirty={isDirtyField("name")}
                onReset={() => resetField("name")}
                resetLabel="撤销角色名称"
              >
                <Field required>
                  <FieldLabel htmlFor="role-name">角色名称</FieldLabel>
                  <Input
                    id="role-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={64}
                    disabled={pending || readOnly}
                    autoComplete="off"
                    aria-invalid={nameInvalid ? true : undefined}
                    aria-describedby={nameInvalid ? "role-name-error" : undefined}
                  />
                  {nameInvalid && (
                    <FieldError id="role-name-error">
                      角色名称不能为空：它是授权页与用户列表里显示的角色名，填写后才能保存。
                    </FieldError>
                  )}
                </Field>
              </DirtyField>

              <DirtyField
                dirty={isDirtyField("key")}
                onReset={() => resetField("key")}
                resetLabel="撤销角色标识"
              >
                {isCreate ? (
                  <Field
                    label="角色标识（可选）"
                    hint="标识创建后不可修改，用户表的 role 字段存的就是它。"
                  >
                    <Input
                      id="role-key"
                      value={key}
                      onChange={(event) => setKey(event.target.value)}
                      placeholder="留空自动生成（custom_xxxx）；3-32 位小写字母开头"
                      maxLength={32}
                      disabled={pending}
                      autoComplete="off"
                      className="font-mono"
                    />
                  </Field>
                ) : (
                  <Field label="角色标识">
                    <Input id="role-key" value={role?.key ?? ""} disabled className="font-mono" />
                  </Field>
                )}
              </DirtyField>

              <DirtyField
                dirty={isDirtyField("description")}
                onReset={() => resetField("description")}
                resetLabel="撤销角色描述"
              >
                <Field label="描述">
                  <Textarea
                    id="role-description"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    maxLength={255}
                    disabled={pending || readOnly}
                    placeholder="这个角色负责什么"
                  />
                </Field>
              </DirtyField>

              <DirtyField
                dirty={isDirtyField("permissions")}
                onReset={() => resetField("permissions")}
                resetLabel="撤销权限勾选"
              >
                <div className="space-y-2 border-t border-border pt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-title">权限</h3>
                    <span className="tnum text-2xs text-faint">已选 {grantedCount} 项</span>
                    <DirtyCountBadge count={permissionChangeCount} />
                  </div>
                  {groupsPending ? (
                    <div className="space-y-1.5">
                      {Array.from({ length: 6 }, (_, index) => (
                        <Skeleton key={index} className="h-7 w-full" />
                      ))}
                    </div>
                  ) : groupsError ? (
                    <Alert variant="danger" data-role-permissions-error="">
                      <AlertDescription className="space-y-2">
                        <p className="font-medium">权限注册表加载失败，暂不能核对或编辑权限</p>
                        <p className="text-2xs">
                          尚未取得后端权限清单。为避免新建角色漏掉默认权限，或误改既有权限，提交已禁用；请重试成功后再保存。
                        </p>
                        {groupsErrorMessage ? (
                          <p className="break-words text-2xs text-danger-text">
                            {groupsErrorMessage}
                          </p>
                        ) : null}
                        {onRetryGroups ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            loading={groupsRetrying}
                            loadingLabel="重试中…"
                            onClick={() => onRetryGroups()}
                          >
                            重试加载权限注册表
                          </Button>
                        ) : null}
                      </AlertDescription>
                    </Alert>
                  ) : (
                    <RolePermissionEditor
                      groups={groups}
                      value={permissions}
                      onChange={(next) => setPermissions(new Set(next))}
                      readOnly={readOnly}
                    />
                  )}
                </div>
              </DirtyField>
            </div>
          </SheetBody>

          {!readOnly && (
            <SheetFooter className="flex-row flex-wrap items-center justify-between gap-2 border-t border-border bg-surface sm:justify-between">
              <DirtySummary count={dirtyCount} onResetAll={resetAll} saving={pending} />
              <div className="flex items-center gap-1.5">
                <Button variant="secondary" onClick={requestClose} disabled={pending}>
                  取消
                </Button>
                <DirtySaveButton
                  size="md"
                  dirty={isDirty}
                  pending={pending}
                  savingLabel={isCreate ? "创建中…" : "保存中…"}
                  onClick={submit}
                  disabled={name.trim().length === 0 || groupsError}
                  title={
                    groupsError
                      ? "权限注册表尚未成功加载，请先在抽屉内重试后再提交"
                      : name.trim().length === 0
                        ? "先填写角色名称"
                        : undefined
                  }
                >
                  {isCreate ? "创建角色" : "保存"}
                </DirtySaveButton>
              </div>
            </SheetFooter>
          )}
        </SheetContent>
      </Sheet>
      {confirmDiscard ? (
        <ConfirmDialog
          open
          onOpenChange={(next) => {
            if (!next) setConfirmDiscard(false);
          }}
          title="放弃修改？"
          description="抽屉内有未保存的修改（名称、描述或权限勾选），关闭后将丢失。"
          confirmLabel="放弃修改"
          destructive
          onConfirm={() => {
            setConfirmDiscard(false);
            onClose();
          }}
        />
      ) : null}
    </>
  );
}
