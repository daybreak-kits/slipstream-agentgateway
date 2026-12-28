/**
 * AsyncCombobox 的异步选项状态机（F22）：把防抖取第一页、加载下一页、取消与淘汰
 * 从 React 组件里抽成可单测的纯控制逻辑（无 DOM 依赖）。
 *
 * 竞态规则：
 * - 每次换词/关闭/卸载立即作废旧序号、清定时器、abort 在途请求，并清掉 loading / loadingMore；
 * - 只有最新序号能更新 items / nextOffset / error / loading / loadingMore；
 * - 旧 loadMore 被新查询淘汰后，即使响应晚到也不追加，也不再把 loadingMore 留在 true；
 * - 下一页失败只清 loadingMore，保留已有选项与 nextOffset，允许再次加载重试。
 */
import type { ListEnvelope } from "@/lib/control-plane/types";

import { appendOptionPage } from "./async-options";

export interface OptionSearchLoadArgs {
  /** 关键词（已去首尾空白）；空串表示不过滤。 */
  query: string;
  /** 0 表示第一页；翻下一页时用上一页的 next_offset。 */
  offset: number;
  /** 本次要取多少条。 */
  pageSize: number;
  signal: AbortSignal;
}

export interface OptionSearchState<T> {
  items: T[];
  nextOffset: number | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
}

export interface OptionSearchControllerDeps<T> {
  load: (args: OptionSearchLoadArgs) => Promise<ListEnvelope<T>>;
  getValue: (item: T) => string;
  getPageSize: () => number;
  /** 防抖时长，默认 250ms（与组件原行为一致）。 */
  debounceMs?: number;
}

export interface OptionSearchController<T> {
  /** 打开状态或关键词变化时调用：立即淘汰旧请求并清理加载态，防抖后取第一页。 */
  search(open: boolean, query: string): void;
  /** 加载下一页；仅在未加载、非加载更多且存在 nextOffset 时生效。 */
  loadMore(): void;
  /** 关闭/卸载：取消定时器与在途请求并清理加载态。 */
  dispose(): void;
  /** 稳定快照（useSyncExternalStore 要求引用只在状态变化时更新）。 */
  getState(): OptionSearchState<T>;
  subscribe(listener: () => void): () => void;
}

const DEFAULT_DEBOUNCE_MS = 250;

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : "加载失败";
}

export function createOptionSearchController<T>(
  deps: OptionSearchControllerDeps<T>,
): OptionSearchController<T> {
  let state: OptionSearchState<T> = {
    items: [],
    nextOffset: null,
    loading: false,
    loadingMore: false,
    error: null,
  };
  const listeners = new Set<() => void>();
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: AbortController | null = null;
  let activeQuery = "";

  const emit = (patch: Partial<OptionSearchState<T>>) => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const cancel = () => {
    seq += 1;
    clearTimer();
    pending?.abort();
    pending = null;
    if (
      state.loading ||
      state.loadingMore ||
      state.error !== null ||
      state.nextOffset !== null
    ) {
      emit({ loading: false, loadingMore: false, error: null, nextOffset: null });
    }
  };

  const search = (open: boolean, query: string) => {
    cancel();
    const trimmed = query.trim();
    activeQuery = trimmed;
    if (!open) return;
    const mySeq = seq;
    timer = setTimeout(
      () => {
        timer = null;
        if (mySeq !== seq) return;
        const controller = new AbortController();
        pending = controller;
        emit({ loading: true, error: null });
        let request: Promise<ListEnvelope<T>>;
        try {
          request = deps.load({
            query: trimmed,
            offset: 0,
            pageSize: deps.getPageSize(),
            signal: controller.signal,
          });
        } catch (cause) {
          request = Promise.reject(cause);
        }
        request
          .then((page) => {
            if (mySeq !== seq) return;
            pending = null;
            emit({ items: page.items, nextOffset: page.next_offset ?? null });
          })
          .catch((cause: unknown) => {
            if (mySeq !== seq || controller.signal.aborted) return;
            pending = null;
            emit({ items: [], nextOffset: null, error: errorMessage(cause) });
          })
          .finally(() => {
            if (mySeq === seq) emit({ loading: false });
          });
      },
      deps.debounceMs ?? DEFAULT_DEBOUNCE_MS,
    );
  };

  const loadMore = () => {
    if (state.loading || state.loadingMore || state.nextOffset === null) return;
    const offset = state.nextOffset;
    const query = activeQuery;
    const controller = new AbortController();
    pending?.abort();
    pending = controller;
    const mySeq = seq + 1;
    seq = mySeq;
    emit({ loadingMore: true, error: null });
    let request: Promise<ListEnvelope<T>>;
    try {
      request = deps.load({
        query,
        offset,
        pageSize: deps.getPageSize(),
        signal: controller.signal,
      });
    } catch (cause) {
      request = Promise.reject(cause);
    }
    request
      .then((page) => {
        if (mySeq !== seq) return;
        pending = null;
        emit({
          items: appendOptionPage(state.items, page.items, deps.getValue),
          nextOffset: page.next_offset ?? null,
        });
      })
      .catch((cause: unknown) => {
        if (mySeq !== seq || controller.signal.aborted) return;
        pending = null;
        emit({ error: errorMessage(cause) });
      })
      .finally(() => {
        if (mySeq === seq) emit({ loadingMore: false });
      });
  };

  return {
    search,
    loadMore,
    dispose: cancel,
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
