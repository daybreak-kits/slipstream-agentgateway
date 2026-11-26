/**
 * 页面内页签（W10 票62 / ADR-041）：价目、角色、配置版本三条旧路由并进
 * 模型管理、用户管理、网关策略的页签，页签写进地址（?tab=<key>），可直接跳转。
 *
 * 页签定义放在 routes.ts 的 RouteDef.tabs（页面清单是唯一事实来源），这里只负责
 * 按权限过滤、解析地址与写回地址。纯函数，页面与单测共用。
 */
import { ROUTES } from "../routes";

export interface PageTab {
  key: string;
  label: string;
  /** 页签自身的可见权限；缺省表示跟着路由权限走。 */
  permission?: string;
}

/** 路由声明的全部页签（未按权限过滤）；没有声明或没有这条路由时返回空数组。 */
export function declaredPageTabs(path: string): PageTab[] {
  return ROUTES.find((route) => route.path === path)?.tabs ?? [];
}

/** 当前账号可用的页签；第一个即可用页签的默认项。 */
export function pageTabs(path: string, can: (permission: string) => boolean): PageTab[] {
  return declaredPageTabs(path).filter((tab) => tab.permission === undefined || can(tab.permission));
}

/**
 * 解析地址里的 ?tab=：命中可见页签就用它，否则回落到第一个可见页签。
 * 越权深链（例如客户打开 /models?tab=pricing）不报错、不回白屏，只回落。
 */
export function resolvePageTab(
  path: string,
  requested: string | null,
  can: (permission: string) => boolean,
): string {
  const tabs = pageTabs(path, can);
  return tabs.find((tab) => tab.key === requested)?.key ?? tabs[0]?.key ?? "";
}

/** 写回地址：默认页签不写进地址（地址保持短），其余查询参数（?role= 等）原样保留。 */
export function withTabParam(
  previous: URLSearchParams,
  key: string,
  defaultKey: string,
): URLSearchParams {
  const next = new URLSearchParams(previous);
  if (key === defaultKey) next.delete("tab");
  else next.set("tab", key);
  return next;
}
