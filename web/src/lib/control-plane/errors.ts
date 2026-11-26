/**
 * 控制面统一错误类型（W4 票04「Web typed operations」）。
 *
 * 页面只消费 typed operations，不再自己拼 URL/解析 HTTP 错误：所有失败都在
 * 适配层归一为 ApiError —— HTTP 非 2xx（带后端 {code, message, request_id,
 * details} 形状）、网络不可达、超时。status=0 表示没有拿到 HTTP 响应。
 *
 * 本文件保持纯函数（不碰 window/fetch/toast），便于 node 环境直接单测。
 */

/** 没有 HTTP 响应时的 status（网络错误/超时）。 */
export const NO_HTTP_STATUS = 0;

/** 统一错误载荷：后端 FastAPI 错误中间件输出的 {code, message, request_id, details}。 */
export interface ApiErrorPayload {
  code?: string;
  message?: string;
  request_id?: string;
  details?: Record<string, unknown>;
}

/** 409 冲突时后端给的最新版本号与修改时间（票 52）：供冲突提示与「加载最新内容」使用。 */
export interface ConflictDetails {
  latestVersion: number;
  updatedAtMs: number;
}

/** 结构化校验错误项（旧后端 details.errors 是对象数组）：只认字段与原因两个语义。 */
interface ValidationErrorItem {
  loc?: unknown;
  field?: unknown;
  name?: unknown;
  msg?: unknown;
  message?: unknown;
}

/** 从对象形式的校验错误里取字段名：取 loc 里最后一段业务字段（跳过 body/query/path）。 */
function errorField(item: ValidationErrorItem): string {
  if (typeof item.field === "string" && item.field !== "") return item.field;
  if (Array.isArray(item.loc)) {
    const parts = item.loc.filter(
      (part): part is string =>
        typeof part === "string" && part !== "body" && part !== "query" && part !== "path",
    );
    if (parts.length > 0) return parts[parts.length - 1] ?? "";
  }
  if (typeof item.name === "string" && item.name !== "") return item.name;
  return "";
}

/**
 * 一条校验错误 → 「字段：原因」（票 52）。后端已改发字符串数组（W3 甲-4）；
 * 这里兼容旧的对象形状，转换后仍不出现 [object Object]。
 */
function formatErrorLine(item: unknown): string | null {
  if (typeof item === "string") {
    const text = item.trim();
    return text === "" ? null : text;
  }
  if (typeof item !== "object" || item === null) return null;
  const entry = item as ValidationErrorItem;
  const reason =
    typeof entry.msg === "string" && entry.msg !== ""
      ? entry.msg
      : typeof entry.message === "string" && entry.message !== ""
        ? entry.message
        : "";
  const field = errorField(entry);
  if (field !== "" && reason !== "") return field + ": " + reason;
  if (reason !== "") return reason;
  return field === "" ? null : field;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string;
  readonly details: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId = "",
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }

  /** 后端校验错误在 details.errors（字符串数组）；逐项归一为「字段：原因」的可展示文案。 */
  errorLines(): string[] {
    const errors = this.details.errors;
    if (!Array.isArray(errors)) return [];
    return errors
      .map((item) => formatErrorLine(item))
      .filter((line): line is string => line !== null);
  }

  /**
   * 版本号对不上（409）时后端带 details.latest_version 与 details.updated_at_ms；
   * 缺任一项（例如重名的 409）返回 null，由调用方按普通错误处理。
   */
  conflict(): ConflictDetails | null {
    if (this.status !== 409) return null;
    const version = this.details.latest_version;
    const updatedAt = this.details.updated_at_ms;
    if (typeof version !== "number" || typeof updatedAt !== "number") return null;
    return { latestVersion: version, updatedAtMs: updatedAt };
  }
}

/** 是否为版本号冲突（409）：页面据此决定是否弹「别人已经改过」与「加载最新内容」。 */
export function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}

/** 取 409 冲突信息；不是 ApiError、不是 409 或 details 不全时返回 null。 */
export function conflictInfo(error: unknown): ConflictDetails | null {
  return error instanceof ApiError ? error.conflict() : null;
}

/** 409 的两种可展示形态（票 51）：行版本号对不上、字段重名。 */
export type ConflictNoticeInfo =
  | ({ kind: "version"; message: string } & ConflictDetails)
  | { kind: "duplicate"; message: string; field: string; value: string; entity: string };

/**
 * 409 → 冲突提示模型：版本冲突带 latest_version/updated_at_ms，重名冲突带
 * details.field/value（value 可能为空）。其他 409 或缺 details 时返回 null。
 */
export function conflictNoticeOf(error: unknown): ConflictNoticeInfo | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const version = error.conflict();
  if (version !== null) return { kind: "version", message: error.message, ...version };
  const field = typeof error.details.field === "string" ? error.details.field : "";
  if (field === "") return null;
  return {
    kind: "duplicate",
    message: error.message,
    field,
    value: typeof error.details.value === "string" ? error.details.value : "",
    entity: typeof error.details.entity === "string" ? error.details.entity : "",
  };
}

/** 从原始响应体解析 ApiError：JSON 契约错误优先，纯文本（如 401 认证）原样展示。 */
export function parseErrorBody(status: number, statusText: string, raw: string): ApiError {
  let code = "http_" + status;
  let message = statusText || "请求失败";
  let requestId = "";
  let details: Record<string, unknown> = {};
  try {
    const body = JSON.parse(raw) as ApiErrorPayload;
    if (typeof body.code === "string" && body.code !== "") code = body.code;
    if (typeof body.message === "string" && body.message !== "") message = body.message;
    if (typeof body.request_id === "string") requestId = body.request_id;
    if (body.details && typeof body.details === "object") details = body.details;
  } catch {
    // 认证失败等返回纯文本（如 401 Unauthorized，text/plain）：原样展示，不硬套 JSON 形状。
    if (raw.trim() !== "") message = raw.trim().slice(0, 200);
  }
  return new ApiError(status, code, message, requestId, details);
}

/** 把 fetch 的 Response 归一为 ApiError（只用于非 2xx 分支）。 */
export async function apiErrorFromResponse(response: Response): Promise<ApiError> {
  return parseErrorBody(response.status, response.statusText, await response.text());
}

/** 网络不可达：ApiError(status=0, code="network_error")。 */
export function networkError(message: string): ApiError {
  return new ApiError(NO_HTTP_STATUS, "network_error", message);
}

/** 请求超时：ApiError(status=0, code="timeout")。 */
export function timeoutError(path: string, timeoutMs: number): ApiError {
  return new ApiError(
    NO_HTTP_STATUS,
    "timeout",
    path + " 超过 " + Math.round(timeoutMs / 1000) + "s 未响应",
  );
}

/** AbortError 判定：外部取消（切区间/换页/组件卸载）是控制流，不是业务错误。 */
export function isAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}

/** 面向用户的错误文案：ApiError 用 message，其余兜底 String(error)。 */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
