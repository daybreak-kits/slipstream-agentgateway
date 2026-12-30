import { describe, expect, it } from "vitest";

import { MCP_OBSERVATION_TTL_MS } from "@/generated/contract";

import {
  CACHE_TIERS,
  POLL_CADENCES,
  QUERY_DEFAULTS,
  queryOptions,
  type CacheTierName,
} from "./query-options";

const TIER_NAMES = Object.keys(CACHE_TIERS) as CacheTierName[];

describe("查询选项工厂（票 66 丙-3）", () => {
  it("每档都同时给 staleTime 与 gcTime，缓存期盖得住「算旧」并且至少留一分钟", () => {
    for (const name of TIER_NAMES) {
      const tier = CACHE_TIERS[name];
      expect(tier.staleTime, name).toBeGreaterThanOrEqual(0);
      // 缓存不能一松手就丢：关掉再打开的常规间隔内数据还在（live 档除外）。
      if (name !== "live") expect(tier.gcTime, name).toBeGreaterThanOrEqual(60_000);
      // 有限新鲜期的档位，缓存必须比新鲜期长，否则正在看的页面会被无谓丢掉重取。
      if (Number.isFinite(tier.staleTime)) {
        expect(tier.gcTime, name).toBeGreaterThanOrEqual(tier.staleTime);
      }
    }
  });

  it("越靠近「随时会变」的档越短：live < list < notification < detail < dictionary", () => {
    expect(CACHE_TIERS.live.staleTime).toBeLessThan(CACHE_TIERS.list.staleTime);
    expect(CACHE_TIERS.list.staleTime).toBeLessThan(CACHE_TIERS.notification.staleTime);
    expect(CACHE_TIERS.notification.staleTime).toBeLessThan(CACHE_TIERS.detail.staleTime);
    expect(CACHE_TIERS.detail.staleTime).toBeLessThan(CACHE_TIERS.dictionary.staleTime);
  });

  it("运行态档按票面 15 秒刷新，缓存比轮询间隔短", () => {
    const poll = queryOptions.poll("fast");
    expect(poll.refetchInterval).toBe(POLL_CADENCES.fast);
    expect(poll.refetchInterval).toBe(15_000);
    expect(poll.staleTime).toBeLessThan(poll.refetchInterval);
    expect(poll.gcTime).toBeGreaterThanOrEqual(poll.staleTime);
  });

  it("轮询可以配别的节奏与缓存档，但时间只来自工厂", () => {
    expect(queryOptions.poll("slow", "notification").refetchInterval).toBe(60_000);
    expect(queryOptions.poll("standard", "list").staleTime).toBe(CACHE_TIERS.list.staleTime);
    expect(queryOptions.poll().refetchInterval).toBe(POLL_CADENCES.fast); // 默认运行态
    expect(Object.keys(queryOptions.poll("slow", "list")).sort()).toEqual([
      "gcTime",
      "refetchInterval",
      "staleTime",
    ]);
  });

  it("每次都要最新的档：不缓存、进页面就重取", () => {
    const live = queryOptions.live();
    expect(live.staleTime).toBe(0);
    expect(live.refetchOnMount).toBe("always");
  });

  it("pollOnFocus 在原 poll 契约上显式增加窗口聚焦重取；fast 间隔短于 30 秒运行时观察 TTL", () => {
    const base = queryOptions.poll("fast");
    expect("refetchOnWindowFocus" in base).toBe(false);
    const focused = queryOptions.pollOnFocus("fast");
    expect(focused).toMatchObject({
      staleTime: CACHE_TIERS.runtime.staleTime,
      gcTime: CACHE_TIERS.runtime.gcTime,
      refetchInterval: POLL_CADENCES.fast,
      refetchOnWindowFocus: true,
    });
    expect(focused.refetchInterval).toBeLessThan(MCP_OBSERVATION_TTL_MS);
    expect(MCP_OBSERVATION_TTL_MS).toBe(30_000);
  });

  it("工厂返回的是副本：改一处不会污染全站档位", () => {
    const copy = queryOptions.list();
    copy.staleTime = 1;
    expect(CACHE_TIERS.list.staleTime).toBe(15_000);
    expect(queryOptions.list().staleTime).toBe(15_000);
  });

  it("QueryClient 默认值 = list 档 + 全站重试/焦点策略", () => {
    expect(QUERY_DEFAULTS.staleTime).toBe(CACHE_TIERS.list.staleTime);
    expect(QUERY_DEFAULTS.gcTime).toBe(CACHE_TIERS.list.gcTime);
    // 重试策略属 lib/query-retry，由入口接线：工厂只给缓存口径。
    expect("retry" in QUERY_DEFAULTS).toBe(false);
    expect(QUERY_DEFAULTS.refetchOnWindowFocus).toBe(false);
  });
});
