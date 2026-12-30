import type { McpSourceCatalog } from "@/lib/control-plane/operations/mcp";

import { runtimeObservationIsFreshAt } from "./observation-clock";

export const REGISTRATION_LOADING_REASON = "正在读取受控运行时来源目录";
export const REGISTRATION_LOAD_ERROR_REASON = "来源目录读取失败，暂时不能登记草稿";
export const REGISTRATION_EXPIRED_REASON = "运行时观察已过期，请重新加载来源目录后再登记新草稿";
export const REGISTRATION_UNAVAILABLE_REASON =
  "受控运行时暂不可用，暂时不能登记来源草稿；已有草稿仍可打开编辑名称或说明";
export const REGISTRATION_NOT_ENABLED_REASON = "受控运行时未启用，暂时不能登记来源草稿";
export const SWITCHING_EDITOR_REASON =
  "当前草稿操作进行中或结果待核对，请先完成刷新核对后再切换编辑对象。";
export const REGISTRATION_NO_SOURCE_REASON = "当前没有已批准来源，暂时不能登记草稿";

/**
 * Shared eligibility decision for displaying and for re-checking a queued create
 * at its actual execution instant. Pass the real current time on execution; a
 * render snapshot is not sufficient evidence after an asynchronous confirmation.
 */
export function runtimeRegistrationBlockReason(
  catalog: (Pick<McpSourceCatalog, "runtime"> & { sources: readonly unknown[] }) | null,
  nowMs: number,
  catalogFailed = false,
): string | undefined {
  if (!catalog) return catalogFailed ? REGISTRATION_LOAD_ERROR_REASON : REGISTRATION_LOADING_REASON;
  const runtime = catalog.runtime;
  const expired =
    runtime.capability_enabled && runtime.available && !runtimeObservationIsFreshAt(runtime, nowMs);
  if (expired) return REGISTRATION_EXPIRED_REASON;
  if (!runtime.capability_enabled) return REGISTRATION_NOT_ENABLED_REASON;
  if (!runtime.available) return REGISTRATION_UNAVAILABLE_REASON;
  if (catalog.sources.length === 0) return REGISTRATION_NO_SOURCE_REASON;
  return undefined;
}

export interface RegistrationGuardContext {
  editorLocked?: boolean;
  catalogFailed?: boolean;
}

/** Shared render and execution gate. A current write lock wins over runtime copy. */
export function registrationGuardReason(
  catalog: (Pick<McpSourceCatalog, "runtime"> & { sources: readonly unknown[] }) | null,
  nowMs: number,
  { editorLocked = false, catalogFailed = false }: RegistrationGuardContext = {},
): string | undefined {
  if (editorLocked) return SWITCHING_EDITOR_REASON;
  return runtimeRegistrationBlockReason(catalog, nowMs, catalogFailed);
}
