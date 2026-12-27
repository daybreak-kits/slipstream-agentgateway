import { useEffect, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { fmtMoney } from "@/lib/format";
import { SELECT_NONE_VALUE } from "@/lib/select-sentinels";
import { BALANCE_SHORTAGE_HINT, isBalanceInsufficient } from "./balance";
import { initialBalanceMicroInput } from "./create-user-payload";
import { useIdempotencyKey } from "@/lib/idempotency-key";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";
import { useDirtyFields } from "@/lib/use-dirty-fields";

/**
 * 新建用户的默认角色：内置「客户」的 key（后端 BUILTIN_ROLE_CUSTOMER 的同值字面量，
 * 前端拿不到后端常量）。维护者 2026-12-13 裁定：默认按普通用户给权限。
 * 不能取角色列表第一项：列表顺序是「管理用户 → 客户 → 分销商」，第一项是管理员。
 */
export const DEFAULT_NEW_USER_ROLE = "customer";

/** 选中的角色没填说明时的兜底（自定义角色可以不写说明）。 */
const ROLE_MEANING_FALLBACK = "该角色没有填写说明，权限明细见「角色」页签。";

export interface CreateUserValues {
  name: string;
  /** 留空 = 后端按用户名称派生（ADR-019：username 唯一且不可改，创建后无法再改） */
  username: string;
  role: string;
  parentUserId: string | null;
  /** 初始余额（micro，票 156）：输入框留空时为 0，随创建记一笔充值。 */
  initialBalanceMicro: number;
  /** 审计 A06：带初始余额建号的一次性幂等键；0 余额不提交。 */
  idempotencyKey?: string;
}

interface CreateUserDialogProps {
  open: boolean;
  pending: boolean;
  /** 审计 A01 / ADR-070：没有 billing:credit 时不能填初始余额，只能建 0 余额用户。 */
  canCredit: boolean;
  errorText: string | null;
  roles: Array<{ key: string; name: string; description?: string }>;
  parents: Array<{ id: string; name: string; depth: number }>;
  onClose: () => void;
  onSubmit: (values: CreateUserValues) => void;
}

/** 创建用户（ADR-019）：不填密码，后端生成 12 位随机 initial_password 一次性返回。 */
export function CreateUserDialog({
  open,
  pending,
  canCredit,
  errorText,
  roles,
  parents,
  onClose,
  onSubmit,
}: CreateUserDialogProps) {
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<string>(DEFAULT_NEW_USER_ROLE);
  const [parentId, setParentId] = useState<string>(SELECT_NONE_VALUE);
  const [balance, setBalance] = useState("");
  const [touched, setTouched] = useState(false);
  /** 每次打开算新的一轮：同内容重开弹框是新的一次建号，不复用旧键。 */
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!open) return;
    setName("");
    setUsername("");
    setRole(DEFAULT_NEW_USER_ROLE);
    setParentId(SELECT_NONE_VALUE);
    setBalance("");
    setTouched(false);
    setRound((previous) => previous + 1);
  }, [open]);

  // 票 156：留空 = 0；填了非法金额时挡住提交，并在输入框下写清原因。
  // 审计 A01：没有授信权限时初始余额字段禁用，提交固定为 0，不把用户输入带入请求。
  const balanceMicro = canCredit ? initialBalanceMicroInput(balance) : 0;
  // 审计 A06：内容不变（网络失败后重试）复用同一个键；改了内容或重开一轮就换新键。
  const idempotencyKey = useIdempotencyKey(
    round +
      "|" +
      name.trim() +
      "|" +
      username.trim() +
      "|" +
      role +
      "|" +
      parentId +
      "|" +
      balanceMicro,
  );
  const balanceProblem =
    !canCredit || balanceMicro !== null
      ? null
      : "「" +
        balance.trim().slice(0, 20) +
        "」不是有效金额：请输入 0 或正数，最多 6 位小数，可带 $ / ¥ / CNY / USD。";
  const nameInvalid = touched && name.trim().length === 0;
  // 打开时的初始值就是基线：改了名称/登录帐户/角色/上级才算脏（Esc 与「取消」先确认放弃）。
  // 初值与基线取同一个常量，角色列表到达前后没有跳变。
  const baseline = open
    ? {
        name: "",
        username: "",
        role: DEFAULT_NEW_USER_ROLE,
        parentId: SELECT_NONE_VALUE,
        balance: "",
      }
    : null;
  const { isDirty } = useDirtyFields(baseline, { name, username, role, parentId, balance });
  const selectedRole = roles.find((item) => item.key === role);
  const guard = useDialogDraftGuard({
    dirty: isDirty,
    onClose,
    description: "新建用户弹框里已填的内容不会提交，关闭后将丢失。",
  });

  const submit = () => {
    setTouched(true);
    if (name.trim().length === 0 || balanceMicro === null) return;
    onSubmit({
      name: name.trim(),
      username: username.trim(),
      role,
      parentUserId: parentId === SELECT_NONE_VALUE ? null : parentId,
      initialBalanceMicro: balanceMicro,
      idempotencyKey,
    });
  };

  // 按钮禁用时把原因写在旁边（规范 7.5 / 12）：先填名称，再看金额是否有效。
  const submitBlockedReason =
    name.trim().length === 0 ? "先填写用户名称" : (balanceProblem ?? undefined);

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) guard.requestClose();
        }}
      >
        <DialogContent className="max-w-md" onSubmit={submit} submitDisabled={pending}>
          <DialogHeader>
            <DialogTitle>新建用户</DialogTitle>
            <DialogDescription>
              创建成功后会生成 12 位随机初始密码，仅弹窗展示一次；登录名创建后不可修改，初始密码可随时在用户管理或用户设置里改。
            </DialogDescription>
          </DialogHeader>

          <DialogBody>
            <div className="space-y-3">
              {/* 表单顶部必填说明（规范 12）：只有「用户名称」「角色」必填，其余可选。 */}
            <RequiredFieldsNote />
            {errorText !== null && (
              <Alert variant="danger">
                <span>{errorText}</span>
              </Alert>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="create-user-name">
                用户名称
                <RequiredMark />
              </Label>
              <Input
                id="create-user-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如 数据分析组"
                maxLength={255}
                disabled={pending}
                autoComplete="off"
                aria-invalid={nameInvalid ? true : undefined}
                aria-describedby={nameInvalid ? "create-user-name-error" : undefined}
              />
              {nameInvalid && (
                <p id="create-user-name-error" className="text-2xs text-danger-text" role="alert">
                  用户名称不能为空：它是用户列表与计费归属里的显示名，填写后才能创建。
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="create-user-username">登录帐户（可选）</Label>
              <Input
                id="create-user-username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="留空则按用户名称自动生成"
                maxLength={128}
                disabled={pending}
                autoComplete="off"
              />
              <p className="text-2xs text-faint">登录帐户唯一且不可修改（ADR-019）。</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="create-user-balance">初始余额（元，可选）</Label>
              <Input
                id="create-user-balance"
                value={balance}
                onChange={(event) => setBalance(event.target.value)}
                placeholder={canCredit ? "留空表示 0" : "无授信权限，初始余额固定为 0"}
                inputMode="decimal"
                disabled={pending || !canCredit}
                autoComplete="off"
                aria-invalid={balanceProblem !== null}
                aria-describedby={
                  balanceProblem !== null
                    ? "create-user-balance-error"
                    : !canCredit
                      ? "create-user-balance-hint"
                      : undefined
                }
              />
              {balanceProblem !== null ? (
                <p id="create-user-balance-error" className="text-2xs text-danger-text" role="alert">
                  {balanceProblem}
                </p>
              ) : !canCredit ? (
                <p id="create-user-balance-hint" className="text-2xs text-faint">
                  需要授信权限（billing:credit）才能填写初始余额；当前只能创建余额为 0 的用户，如需充值请联系管理员。
                </p>
              ) : (
                <p className="text-2xs text-faint">留空表示 0；填了金额会随创建记一笔充值。</p>
              )}
            </div>

            {/* 提示随字段动态显示当前金额（票 156）：不再固定写 0，余额不足时的说明照旧保留。 */}
            <Alert variant={isBalanceInsufficient(balanceMicro ?? 0) ? "warning" : "info"}>
              <div className="space-y-1">
                <div className="font-medium">
                  新用户初始余额为 {fmtMoney(balanceMicro ?? 0, "USD")}
                </div>
                {isBalanceInsufficient(balanceMicro ?? 0) ? (
                  <div className="text-2sm">{BALANCE_SHORTAGE_HINT}</div>
                ) : null}
              </div>
            </Alert>

            <div className="space-y-1.5">
              <Label htmlFor="create-user-role">
                角色
                <RequiredMark />
              </Label>
              <Select value={role} onValueChange={setRole}>
                <SelectTrigger
                  id="create-user-role"
                  className="w-full"
                  aria-describedby="create-user-role-hint"
                >
                  <SelectValue placeholder="选择角色" />
                </SelectTrigger>
                <SelectContent>
                  {roles.map((item) => (
                    <SelectItem key={item.key} value={item.key}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id="create-user-role-hint" className="text-2xs text-faint">
                {selectedRole?.description ?? ROLE_MEANING_FALLBACK}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="create-user-parent">上级用户（可选）</Label>
              <Select value={parentId} onValueChange={setParentId}>
                <SelectTrigger id="create-user-parent" className="w-full">
                  <SelectValue placeholder="自动挂靠" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={SELECT_NONE_VALUE}>自动挂靠（按当前账号层级）</SelectItem>
                  {parents.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {"　".repeat(item.depth) + (item.depth > 0 ? "└ " : "") + item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          </DialogBody>

          <DialogFooter>
            <Button variant="secondary" onClick={guard.requestClose} disabled={pending}>
              取消
            </Button>
            <Button
              onClick={submit}
              loading={pending}
              loadingLabel="创建中…"
              disabled={submitBlockedReason !== undefined}
              title={submitBlockedReason}
            >
              创建用户
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}
