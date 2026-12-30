/* eslint-disable react-refresh/only-export-components -- 单文件同时提供核对结论纯函数、稳定文案与该结论的展示组件，调用方与单测共用。 */
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/** 一次成功读回后给管理员的核对结论；只有“未确认写入”需要持续展示。 */
export interface SaveVerificationNotice {
  title: string;
  detail: string;
}

/**
 * 不确定写之后 GET 核对成功，但服务器值并不等于用户草稿：
 * 写可能未落库，也可能被其他管理员改过；不能把它说成保存成功，也不能自动重放。
 */
export const SERVER_NOT_WRITTEN_NOTICE: SaveVerificationNotice = {
  title: "核对完成：服务器未写入本次修改",
  detail:
    "服务器当前保存的值与你的草稿不一致，未确认本次保存生效。服务器未写入；你的草稿已保留，可核对后手动再保存。页面不会自动重放保存请求。",
};

export type OpsStringRecord = Record<string, string>;

/** key 顺序不参与比较；用于判断服务器基线的真实值是否变化，而不是对象引用是否变化。 */
export function opsStringRecordsEqual(left: OpsStringRecord, right: OpsStringRecord): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && left[key] === right[key]);
}

/** 设置保存提交的是 trim 后的文本框值；服务器读回值与该口径一致才算草稿已写入。 */
export function opsDraftMatchesServer(serverBaseline: OpsStringRecord, draft: OpsStringRecord): boolean {
  return Object.keys(serverBaseline).every(
    (key) => (draft[key] ?? "").trim() === (serverBaseline[key] ?? "").trim(),
  );
}

/**
 * 新服务端基线到达时的草稿收敛：
 * - 值没变（只是父级重渲染/重新生成对象）绝不碰草稿；
 * - 旧草稿与服务端旧基线一致（本地没有未保存改动）才跟随新基线；
 * - 草稿按提交口径已等于新服务端值（这次保存确实落库）才收口为规范值并清脏；
 * - 其余情况（保存超时未落库、核对失败、服务端被他人改动）原样保留草稿。
 */
export function reconcileOpsDraftAfterServer<T extends OpsStringRecord>(
  current: T,
  previousBaseline: T,
  nextBaseline: T,
): T {
  if (opsStringRecordsEqual(previousBaseline, nextBaseline)) return current;
  if (opsStringRecordsEqual(current, previousBaseline)) return nextBaseline;
  if (opsDraftMatchesServer(nextBaseline, current)) return nextBaseline;
  return current;
}

/** 核对成功但未确认落库时的可见说明；与 SaveFeedback 的超时警告/进行中摘要分开。 */
export function OpsVerificationNotice({ notice }: { notice: SaveVerificationNotice | null }) {
  if (notice === null) return null;
  return (
    <Alert variant="info" role="status" data-slot="ops-save-verification-notice" data-save-verified="unwritten">
      <AlertTitle>{notice.title}</AlertTitle>
      <AlertDescription>
        <p>{notice.detail}</p>
      </AlertDescription>
    </Alert>
  );
}
