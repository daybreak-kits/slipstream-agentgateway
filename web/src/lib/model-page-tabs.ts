/**
 * 模型管理页的页签可见性（W10 票44）：客户只能看到公开模型，页签与默认项由权限推导。
 * 纯函数，页面与单测共用；没有 upstream_models:read 的账号连上游模型 Tab 都不渲染，
 * 也就不会触发上游列表请求（避免 403 把页面打进错误态）。
 */
export type ModelPageTabKey = "upstream" | "public";

export interface ModelPageTab {
  key: ModelPageTabKey;
  label: string;
}

const UPSTREAM_TAB: ModelPageTab = { key: "upstream", label: "上游模型" };
const PUBLIC_TAB: ModelPageTab = { key: "public", label: "公开模型" };

export function modelPageTabs(
  permissions: readonly string[],
  requested: string | null = null,
): { tabs: ModelPageTab[]; initial: string } {
  const canUpstream = permissions.includes("upstream_models:read");
  const canPublic = permissions.includes("public_models:read");
  const tabs: ModelPageTab[] = [
    ...(canUpstream ? [UPSTREAM_TAB] : []),
    ...(canPublic ? [PUBLIC_TAB] : []),
  ];
  const deepLink =
    requested === "upstream" && canUpstream
      ? "upstream"
      : requested === "public" && canPublic
        ? "public"
        : "";
  const fallback = canUpstream ? "upstream" : canPublic ? "public" : "";
  return { tabs, initial: deepLink || fallback };
}
