/**
 * 「最后一次请求赢」的取消闸（票 53）：筛选连续变化时，新请求一发出就取消上一次
 * 还没回来的请求，避免旧响应后到覆盖新结果。
 *
 * 用 AbortController 而不是只靠序号：取消能真的停掉 fetch，网络与后端都不再为
 * 已经过期的筛选白跑。时序：begin() 先 abort 旧控制器，再返回新的 signal。
 */
export interface LatestAbort {
  /** 开一次新请求：取消上一次未完成的请求，返回本次的 signal。 */
  begin(): AbortSignal;
  /** 页面卸载/关闭时取消当前请求。 */
  abort(): void;
}

export function createLatestAbort(): LatestAbort {
  let current: AbortController | null = null;
  return {
    begin() {
      current?.abort();
      current = new AbortController();
      return current.signal;
    },
    abort() {
      current?.abort();
      current = null;
    },
  };
}
