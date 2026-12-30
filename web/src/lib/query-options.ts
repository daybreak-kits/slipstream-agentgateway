/**
 * React Query 缓存口径的唯一定义处（W10 票 66 丙-3）。
 *
 * 全站曾经散着二十来处手写缓存时间：同样是「列表」，看板是 15 秒、模型页 60 秒、
 * 通知中心 30 秒，谁也说不清哪个是口径；轮询间隔也一样散着。现在每种数据只从
 * 下面几档里选，档位改这一处就全站生效。
 *
 * 规矩由 ESLint 兜底（eslint.config.js 的 no-restricted-syntax）：除本文件外，
 * staleTime / gcTime / refetchInterval / refetchOnMount 一律不许就地写——要调缓存
 * 就加一个档位，别在页面里报数。
 */

/** 一档缓存口径：staleTime = 多久之后算旧，gcTime = 没人看之后还留多久。 */
export interface CachePolicy {
  staleTime: number;
  gcTime: number;
  /** 只在「每次都要最新」那一档用；其余档位不写。 */
  refetchOnMount?: "always" | boolean;
}

/**
 * 缓存档位。选档看数据的性质，不看它在哪个页面：
 *
 * - list：分页/列表，翻页、筛选、刷新都会变（表格、日志、审计、用量）。
 * - detail：单条详情或编辑初始值（抽屉、编辑弹窗、当前账号）。
 * - dictionary：静态字典，基本不变（角色清单、设置项说明、模型目录快照）。
 * - runtime：运行态轮询（基座网关在线状态、配置判定）。
 * - notification：通知中心（每分钟看一眼，中间不重取）。
 * - live：每次进页面都要最新（快速上手的进度、登录探测）。
 */
export const CACHE_TIERS = {
  list: { staleTime: 15_000, gcTime: 5 * 60_000 },
  detail: { staleTime: 60_000, gcTime: 10 * 60_000 },
  dictionary: { staleTime: Number.POSITIVE_INFINITY, gcTime: 60 * 60_000 },
  runtime: { staleTime: 10_000, gcTime: 60_000 },
  notification: { staleTime: 30_000, gcTime: 5 * 60_000 },
  live: { staleTime: 0, gcTime: 0, refetchOnMount: "always" },
} as const satisfies Record<string, CachePolicy>;

export type CacheTierName = keyof typeof CACHE_TIERS;

/** 轮询节奏：页面只说快/中/慢，不写毫秒。 */
export const POLL_CADENCES = {
  /** 15 秒：运行态（票面要求 15 秒刷新基座网关状态）。 */
  fast: 15_000,
  /** 30 秒：模型清单、手工把关的运行面板。 */
  standard: 30_000,
  /** 60 秒：通知、报表摘要、上游模型。 */
  slow: 60_000,
} as const;

export type PollCadence = keyof typeof POLL_CADENCES;

export interface PollPolicy extends CachePolicy {
  refetchInterval: number;
  refetchOnWindowFocus?: boolean;
}

/**
 * 查询选项工厂：页面写 `...queryOptions.list()`，不写时间。
 *
 * 返回的可选片段直接展开进 useQuery 的选项对象，所以 queryKey / queryFn 的类型
 * 推导不受影响（工厂只给缓存与轮询两个旋钮）。
 */
export const queryOptions = {
  list: (): CachePolicy => ({ ...CACHE_TIERS.list }),
  detail: (): CachePolicy => ({ ...CACHE_TIERS.detail }),
  dictionary: (): CachePolicy => ({ ...CACHE_TIERS.dictionary }),
  notification: (): CachePolicy => ({ ...CACHE_TIERS.notification }),
  live: (): CachePolicy => ({ ...CACHE_TIERS.live }),
  /**
   * 轮询：缓存档 + 间隔一起给。
   *
   * 运行态默认用 fast；列表类摘要可以配 standard/slow，缓存口径跟档位走。
   */
  poll: (cadence: PollCadence = "fast", tier: CacheTierName = "runtime"): PollPolicy => ({
    ...CACHE_TIERS[tier],
    refetchInterval: POLL_CADENCES[cadence],
  }),
  /** 有短有效期的运行态观察：短轮询之外，窗口重新可见时也立即重取。 */
  pollOnFocus: (cadence: PollCadence = "fast"): PollPolicy => ({
    ...CACHE_TIERS.runtime,
    refetchInterval: POLL_CADENCES[cadence],
    refetchOnWindowFocus: true,
  }),
};

/**
 * QueryClient 的全局默认：口径跟 list 档一致，外加全站统一的焦点策略。
 *
 * 失败重试不在这里：它是 lib/query-retry 的领域（4xx 不重试、5xx/网络错一次），
 * 由 main.tsx 接到 QueryClient，别处不再重复声明。
 */
export const QUERY_DEFAULTS = {
  ...CACHE_TIERS.list,
  refetchOnWindowFocus: false,
} as const;
