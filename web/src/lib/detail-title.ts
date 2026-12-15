import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

/**
 * 详情页顶栏标题（票 155，规范 8.2 / 13）。
 *
 * 顶栏标题由外壳按路径前缀匹配路由表得出，详情页的上级路由名对不上当前详情；
 * 详情页载入数据后把对象名递给外壳，标题变成「页面名 · 对象名」。
 * 与 lib/permissions.ts 同一套写法：.ts + createElement，避免组件文件混合导出。
 */
export function composeDetailTitle(
  pageTitle: string,
  detailName: string | null | undefined,
): string {
  const name = detailName?.trim() ?? "";
  return name === "" ? pageTitle : pageTitle + " · " + name;
}

interface DetailTitleApi {
  /** 当前详情名；没有详情页挂载时为 null。 */
  title: string | null;
  setTitle: (title: string | null) => void;
}

const NO_DETAIL_TITLE: DetailTitleApi = { title: null, setTitle: () => {} };

const DetailTitleContext = createContext<DetailTitleApi>(NO_DETAIL_TITLE);

export function DetailTitleProvider({ children }: { children: ReactNode }) {
  const [title, setTitle] = useState<string | null>(null);
  return createElement(DetailTitleContext.Provider, { value: { title, setTitle } }, children);
}

/** 外壳读当前详情名；没有就是 null。 */
export function useDetailTitle(): string | null {
  return useContext(DetailTitleContext).title;
}

/**
 * 详情页把对象名递给外壳；卸载或改回空值时清掉，顶栏回落到页面名。
 * 传 null/空串表示「这一页没有可跟随的详情」（例如新建态）。
 */
export function useSetDetailTitle(detailName: string | null | undefined): void {
  const { setTitle } = useContext(DetailTitleContext);
  useEffect(() => {
    setTitle(detailName?.trim() || null);
    return () => setTitle(null);
  }, [setTitle, detailName]);
}
