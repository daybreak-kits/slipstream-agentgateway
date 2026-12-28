/**
 * 全局搜索对象区的分页取数（F21）。
 *
 * 各资源列表接口默认只回第一页（50 条），原实现在首屏上本地过滤：后面的记录永远搜不到，
 * 还被显示成「没有匹配的结果」。这里按后端列表信封的 next_offset 循环取页直到 null；
 * 查询为空时只取首批预览（输入关键词后再跨页检索），每类设有上限，达到上限/遇到异常
 * next_offset 时如实返回 limited=true，由界面提示「结果可能不全」而不是谎称全量。
 *
 * 为什么不是直接改用各资源接口的 q：服务端 q 的匹配字段是各列表页的子集
 * （例如 upstreams 的 q 只搜 name/alias/base_url，不含 api_style；api-keys 只搜
 * name/prefix，不含 user_id/status；roles 没有 q 也没有分页），直接切过去会让原先
 * 能搜到的本地关键词静默消失。循环取页 + 既有本地关键词过滤保持行为不回退，且能搜到
 * 后续页的名称。
 */
import { fmtInt } from "@/lib/format";
import { DEFAULT_PAGE_SIZE } from "@/lib/page-size";
import type { ListEnvelope } from "@/lib/control-plane/types";

/** 跨页检索时每页请求条数（后端允许的档位 25/50/100/200 中最大档，减少请求数）。 */
export const PALETTE_SEARCH_PAGE_SIZE = 200;
/** 每类对象单次检索最多加载的条数；超过时界面必须提示结果可能不全。 */
export const PALETTE_SEARCH_MAX_ITEMS = 1000;

export interface PaletteCollection<T> {
  items: T[];
  /** 首页响应里的 total（可能被后端封顶，仅作参考，不作为本地过滤边界）。 */
  total: number;
  /** 是否已读到 next_offset=null（完整取到该资源全部匹配记录）。 */
  complete: boolean;
  /** 是否因每类上限或异常 next_offset 提前停止（区别于空查询的首屏预览）。 */
  limited: boolean;
}

export type PalettePageLoader<T> = (args: {
  offset: number;
  pageSize: number;
  signal: AbortSignal;
}) => Promise<ListEnvelope<T>>;

export interface CollectPaletteOptions {
  /** true：跨页取到 next_offset=null 或达到上限；false：只取首批预览。 */
  full: boolean;
  signal?: AbortSignal;
  pageSize?: number;
  maxItems?: number;
}

function abortError(): Error {
  const error = new Error("请求已取消");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError();
}

/**
 * 取回一个资源集合（F21）：
 * - full=false：只取第 1 页预览，complete 表示它是否恰好也是最后一页；
 * - full=true：沿 next_offset 翻页直到 null；达到 maxItems 或 next_offset 非前进/重复时
 *   停止并标记 limited=true（绝不无限循环），complete=false 让界面如实提示未全量。
 */
export async function collectPalettePages<T>(
  load: PalettePageLoader<T>,
  options: CollectPaletteOptions,
): Promise<PaletteCollection<T>> {
  const signal = options.signal ?? new AbortController().signal;
  const pageSize = Math.max(
    1,
    Math.trunc(options.pageSize ?? (options.full ? PALETTE_SEARCH_PAGE_SIZE : DEFAULT_PAGE_SIZE)),
  );
  const maxItems = Math.max(1, Math.trunc(options.maxItems ?? PALETTE_SEARCH_MAX_ITEMS));
  throwIfAborted(signal);
  const first = await load({ offset: 0, pageSize, signal });
  throwIfAborted(signal);
  const total =
    typeof first.total === "number" ? first.total : first.items.length;
  const firstNext = first.next_offset ?? null;

  if (!options.full) {
    return {
      items: [...first.items],
      total,
      complete: firstNext === null,
      limited: false,
    };
  }

  const items = first.items.slice(0, maxItems);
  let limited = first.items.length > maxItems;
  let nextOffset: number | null = firstNext;
  let offset = 0;
  let requests = 1;
  // 正常翻页所需请求数上限（再加 1 页余量）；异常服务端一直给前进的 next_offset 但空页时也能停。
  const maxRequests = Math.ceil(maxItems / pageSize) + 1;
  const seenOffsets = new Set<number>([0]);

  while (!limited) {
    if (nextOffset === null) break;
    if (items.length >= maxItems) {
      limited = true;
      break;
    }
    if (
      !Number.isSafeInteger(nextOffset) ||
      nextOffset <= offset ||
      seenOffsets.has(nextOffset) ||
      requests >= maxRequests
    ) {
      limited = true;
      break;
    }
    offset = nextOffset;
    seenOffsets.add(offset);
    requests += 1;
    throwIfAborted(signal);
    const page = await load({ offset, pageSize, signal });
    throwIfAborted(signal);
    const remaining = maxItems - items.length;
    if (page.items.length > remaining) {
      items.push(...page.items.slice(0, remaining));
      limited = true;
      break;
    }
    items.push(...page.items);
    nextOffset = page.next_offset ?? null;
  }

  return {
    items,
    total,
    complete: !limited && nextOffset === null,
    limited,
  };
}

/** 无命中时的空态文案：有类别被截断时不能断言「没有匹配的结果」。 */
export function paletteEmptyMessage(limitedHeadings: readonly string[]): string {
  if (limitedHeadings.length > 0) {
    return "已加载的记录中没有匹配；部分类别还有更多记录未检索，结果可能不全。";
  }
  return "没有匹配的结果";
}

/** 跨页检索被每类上限截断时的提示；没有截断返回 null。 */
export function paletteLimitNotice(
  limitedHeadings: readonly string[],
  maxItems = PALETTE_SEARCH_MAX_ITEMS,
): string | null {
  if (limitedHeadings.length === 0) return null;
  return (
    "结果可能不全：" +
    limitedHeadings.join("、") +
    " 每类仅检索前 " +
    fmtInt(maxItems) +
    " 条。"
  );
}

/** 空查询只展示首批预览时的提示（有类别还有更多记录时展示）。 */
export function palettePreviewNotice(): string | null {
  return (
    "当前仅显示首批记录；输入关键词可跨页检索（每类最多检索前 " +
    fmtInt(PALETTE_SEARCH_MAX_ITEMS) +
    " 条）。"
  );
}
