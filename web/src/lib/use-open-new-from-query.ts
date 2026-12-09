import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";

import { usePermissions } from "./permissions";

/**
 * ?new=1 深链的唯一接线点（规范 8.2 / 13）：进页读一次就打开新建，并把 new 从地址里删掉。
 * 刷新或返回不会重复弹；权限未定时先等启动接口，再由页面自己的 open 判权限。
 * 地址里已没有 new=1 时复位，浏览器后退回到 ?new=1 的地址还能再打开一次。
 */
export function useOpenNewFromQuery(open: () => void): void {
  const [searchParams, setSearchParams] = useSearchParams();
  const { isPending } = usePermissions();
  const handled = useRef(false);
  const hasNew = searchParams.get("new") === "1";

  useEffect(() => {
    const action = newQueryAction(hasNew, handled.current, isPending);
    if (action === "idle") {
      if (!hasNew) handled.current = false;
      return;
    }
    if (action === "wait") return;
    handled.current = true;
    setSearchParams(stripNewParam, { replace: true });
    open();
  }, [hasNew, isPending, open, setSearchParams]);
}

/** idle=不处理（没参数或本次已处理过）；wait=权限未定先等；consume=本次打开并清参数。 */
export function newQueryAction(
  hasNew: boolean,
  handled: boolean,
  permissionsPending: boolean,
): "idle" | "wait" | "consume" {
  if (!hasNew) return "idle";
  if (permissionsPending) return "wait";
  return handled ? "idle" : "consume";
}

/** 清掉 new，其余查询参数原样保留。 */
export function stripNewParam(current: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(current);
  next.delete("new");
  return next;
}
