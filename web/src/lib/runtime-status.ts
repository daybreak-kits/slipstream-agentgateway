/**
 * 顶栏与「系统状态」分区的展示词表（W4 票60 乙-3/乙-4）。
 *
 * 状态判定只做展示层归一：在线/离线/无法确认与配置正常/异常/无法确认是两组
 * 独立事实，不能用一个绿点代替另一个。无法确认（管理员接口未启用、还没取到
 * 数据）一律用警告色，不冒充红色故障。
 */

import { fmtMs } from "@/lib/format";

import type { GatewayRuntime } from "@/lib/control-plane/operations/system";

export type RuntimeTone = "success" | "warning" | "danger";
export type JobTone = "success" | "warning" | "danger" | "neutral";

export interface RuntimeStatusView {
  label: string;
  tone: RuntimeTone;
  detail: string;
}

function gatewayDetail(runtime: GatewayRuntime): string {
  if (!runtime.online) {
    const reason = runtime.last_error ? "：" + runtime.last_error : "";
    return "最近一次探测连不上基座网关管理接口" + reason + "。";
  }
  return "每 15 秒探测一次基座网关管理接口，目前能连上。";
}

export function isUnconfigured(runtime: GatewayRuntime | null | undefined): boolean {
  return Boolean(
    runtime &&
      runtime.admin_enabled &&
      runtime.last_apply_confirmed === null &&
      !runtime.synchronized &&
      !runtime.last_error,
  );
}

function configDetail(runtime: GatewayRuntime): string {
  if (runtime.config_state === "ok") {
    return "配置已同步、没有报错，且最近一次下发已确认。";
  }
  const reason = runtime.last_error ? "：" + runtime.last_error : "";
  return "配置没有生效或与最新配置不一致" + reason + "。";
}

/** 顶栏「网关在线/离线」：只回答管理接口通不通。 */
export function gatewayStatus(runtime: GatewayRuntime | null | undefined): RuntimeStatusView {
  if (!runtime) {
    return {
      label: "网关无法确认",
      tone: "warning",
      detail: "暂时读不到基座网关状态，正在重试。",
    };
  }
  if (!runtime.admin_enabled) {
    return {
      label: "网关无法确认",
      tone: "warning",
      detail: "基座网关管理接口未启用，无法确认网关是否在线。",
    };
  }
  if (isUnconfigured(runtime)) {
    return {
      label: "网关待配置",
      tone: "warning",
      detail: "还没有下发过配置，基座网关在等待首次下发；保存上游和公开模型后会自动启动。",
    };
  }
  return {
    label: runtime.online ? "网关在线" : "网关离线",
    tone: runtime.online ? "success" : "danger",
    detail: gatewayDetail(runtime),
  };
}

/** 顶栏「配置正常/异常」：回答配置是否同步并生效，与在线状态分开。 */
export function configStatus(runtime: GatewayRuntime | null | undefined): RuntimeStatusView {
  if (!runtime) {
    return {
      label: "配置无法确认",
      tone: "warning",
      detail: "暂时读不到配置状态，正在重试。",
    };
  }
  if (!runtime.admin_enabled) {
    return {
      label: "配置无法确认",
      tone: "warning",
      detail: "基座网关管理接口未启用，无法确认配置是否生效。",
    };
  }
  if (isUnconfigured(runtime)) {
    return {
      label: "配置未下发",
      tone: "warning",
      detail: "还没有下发过配置；保存上游与公开模型后，系统会自动下发并在这里确认。",
    };
  }
  if (runtime.config_state === "ok") {
    return { label: "配置正常", tone: "success", detail: configDetail(runtime) };
  }
  if (runtime.config_state === "abnormal") {
    return { label: "配置异常", tone: "danger", detail: configDetail(runtime) };
  }
  const reason = runtime.last_error ? "：" + runtime.last_error : "";
  return {
    label: "配置无法确认",
    tone: "warning",
    detail: "配置是否生效暂时无法确认" + reason + "。",
  };
}

/** 悬浮说明里的「最近探测」一行。 */
export function checkedAtText(runtime: GatewayRuntime | null | undefined): string {
  return "最近探测：" + fmtMs(runtime?.checked_at_ms);
}

/** 上次收到适配层尝试链的时间；0/null 表示从未收到。 */
export function attemptPushText(ms: number | null | undefined): string {
  return ms ? fmtMs(ms) : "还没收到过";
}

/** 最近一次下发是否得到基座网关确认。 */
export function applyConfirmationText(confirmed: boolean | null | undefined): string {
  if (confirmed === true) return "基座网关已确认";
  if (confirmed === false) return "基座网关尚未确认";
  return "还没有确认记录";
}

/** 使用日志回流间隔。 */
export function usageIntervalText(seconds: number | null | undefined): string {
  return seconds && seconds > 0 ? "约 " + seconds + " 秒一次" : "回流间隔未知";
}

export interface JobStatusMeta {
  label: string;
  tone: JobTone;
}

/** 后台任务最近状态。空字符串表示本次进程还没跑过。 */
export function jobStatusMeta(status: string | null | undefined): JobStatusMeta {
  switch (status) {
    case "ok":
      return { label: "正常", tone: "success" };
    case "error":
      return { label: "失败", tone: "danger" };
    case "skipped":
      return { label: "跳过", tone: "warning" };
    default:
      return { label: "还没运行", tone: "neutral" };
  }
}

/** 单条运行记录的状态（与任务最近状态同一个词表）。 */
export function jobRunMeta(run: { ok: boolean; skipped: boolean }): JobStatusMeta {
  if (run.ok) return { label: "正常", tone: "success" };
  if (run.skipped) return { label: "跳过", tone: "warning" };
  return { label: "失败", tone: "danger" };
}
