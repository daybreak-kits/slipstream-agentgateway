import { useSearchParams } from "react-router-dom";

/**
 * 列表页定位参数（W15 票 153，规范 13「URL 即状态」）：?focus=<对象 id>。
 *
 * 命令面板搜到的对象没有详情路由时，落到列表页并带上它；落地页高亮并滚到那一行。
 * 日志页的深链（票 157）用同一个参数名，所以参数名只在这一处定义。
 */
export const LIST_FOCUS_PARAM = "focus";

/** 带定位参数的地址：保留原地址已有的 ?tab= / ?view= 等参数，只加 focus。 */
export function listFocusPath(path: string, id: string): string {
  const [base, query = ""] = path.split("?", 2) as [string, string?];
  const params = new URLSearchParams(query);
  params.set(LIST_FOCUS_PARAM, id);
  return base + "?" + params.toString();
}

/** URL → 定位 id；空值与纯空白当作没给（分享链接被手工清空时不报错）。 */
export function readListFocus(params: { get(name: string): string | null }): string | null {
  const raw = params.get(LIST_FOCUS_PARAM)?.trim();
  return raw === undefined || raw === "" ? null : raw;
}

/** 页面读定位 id 的唯一入口；列表页把它变成行判据（见 DataTable 的 focusRow）。 */
export function useListFocusId(): string | null {
  const [params] = useSearchParams();
  return readListFocus(params);
}
