import { ApiError, networkError, timeoutError } from "./errors";

/** 认证入口统一超时（毫秒）：登录、退出、启动三处不再裸 fetch 无限等待。 */
export const AUTH_REQUEST_TIMEOUT_MS = 30_000;

export interface AuthHttpOptions {
  /** 默认沿用 API_BASE；测试可注入独立基址。 */
  baseUrl?: string;
  /** 单次认证请求的默认超时；调用级 options.timeoutMs 可覆盖。 */
  timeoutMs?: number;
}

export interface AuthFetchInit extends Omit<RequestInit, "signal"> {
  baseUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * F06 认证请求统一传输：携带同源 httpOnly cookie、统一 AbortController 超时与外部取消。
 *
 * - 超时：即使底层 fetch/代理不响应 AbortSignal，也由计时器竞速立即以 ApiError(timeout) 结束；
 * - 网络失败：归一为 ApiError(status=0, network_error)，保留 base + 原因供调用方给出可重试文案；
 * - 外部取消（options.signal）：原样透传 abort reason，不伪装成超时或网络业务失败；
 * - 任何 settle 都清理计时器和监听，不残留挂起定时器。
 */
export async function authFetch(path: string, init: AuthFetchInit = {}): Promise<Response> {
  const {
    baseUrl = "",
    timeoutMs = AUTH_REQUEST_TIMEOUT_MS,
    signal: external,
    credentials = "include",
    ...requestInit
  } = init;
  const url = baseUrl + path;
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abortReject: ((reason: unknown) => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    abortReject = reject;
  });
  const onExternalAbort = () => {
    const reason = external?.reason ?? new DOMException("请求已取消", "AbortError");
    controller.abort(reason);
    abortReject?.(reason);
  };
  if (external) {
    if (external.aborted) onExternalAbort();
    else external.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timeoutPromise =
    timeoutMs > 0
      ? new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            const error = timeoutError(path, timeoutMs);
            controller.abort(error);
            reject(error);
          }, timeoutMs);
        })
      : undefined;
  try {
    const response = await Promise.race([
      fetch(url, { ...requestInit, credentials, signal: controller.signal }),
      abortPromise,
      ...(timeoutPromise ? [timeoutPromise] : []),
    ]);
    return response;
  } catch (error) {
    if (external?.aborted) throw error;
    if (timedOut) throw timeoutError(path, timeoutMs);
    if (error instanceof ApiError) throw error;
    throw networkError(
      "无法连接用户平台 API：" + baseUrl + "（" + (error instanceof Error ? error.message : String(error)) + "）",
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    external?.removeEventListener("abort", onExternalAbort);
  }
}
