import type { UserCreate } from "@/generated/contract";
import { parseYuanToMicroAllowZero } from "@/lib/format";

import type { CreateUserValues } from "./create-user-dialog";

/**
 * 初始余额输入框 → micro（票 156）。
 * 留空表示 0；非法输入返回 null，由弹窗挡住提交并就近说明原因。
 */
export function initialBalanceMicroInput(input: string): number | null {
  return parseYuanToMicroAllowZero(input);
}

/**
 * 新建用户的请求体（票 156）：初始余额随创建一起提交。
 * 后端 balance_micro > 0 时才记一笔充值流水，0 等同于「留空」。
 */
export function createUserBody(values: CreateUserValues): UserCreate {
  return {
    name: values.name,
    ...(values.username !== "" ? { username: values.username } : {}),
    role: values.role,
    parent_user_id: values.parentUserId,
    balance_micro: values.initialBalanceMicro,
    status: "active",
  };
}
