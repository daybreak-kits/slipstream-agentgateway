import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";

import { pageTabs, resolvePageTab, withTabParam, type PageTab } from "./page-tabs";
import { usePermissions } from "./permissions";

/**
 * 页签与地址的唯一接线点（W10 票62）：读 ?tab= → 按权限过滤 → 写回地址。
 * 页面只拿 { tabs, active, setTab }，不再各自解析查询参数。
 */
export function usePageTab(path: string): {
  tabs: PageTab[];
  active: string;
  setTab: (key: string) => void;
} {
  const { can } = usePermissions();
  const [params, setParams] = useSearchParams();
  const tabs = pageTabs(path, can);
  const active = resolvePageTab(path, params.get("tab"), can);
  const setTab = useCallback(
    (key: string) => {
      const defaultKey = pageTabs(path, can)[0]?.key ?? "";
      setParams((previous) => withTabParam(previous, key, defaultKey), { replace: true });
    },
    [can, path, setParams],
  );
  return { tabs, active, setTab };
}
