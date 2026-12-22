/** 模型探测（POST /api/v1/upstreams/{id}/models/probe，W5 ticket 05/07）的会话状态与纯逻辑。
 *
 *  - 结果同时写入基座网关用量日志；本页会话结果优先，刷新后从日志回读最近一次；
 *  - 串行逐模型发起一次请求：进度可见、可中止（AbortController 透传 api）、>20 个模型也不失控；
 *  - 失败行的错误信息来自后端已截断脱敏的 message，前端只负责按语义色展示。
 *  展示组件在同目录 model-probe-view.tsx（保持 react-refresh 的文件职责）。 */

import { useCallback, useEffect, useRef, useState } from "react";

import { controlPlane } from "@/lib/control-plane";
import { ApiError } from "@/lib/control-plane/errors";
import type { ModelProbeItem } from "@/lib/control-plane/operations/upstreams";

// 探测响应类型归 control-plane（W4 票04）：页面不再维护 wire 形状。
export type { ModelProbeItem, ModelProbeResponse } from "@/lib/control-plane/operations/upstreams";

/** 单模型请求的超时上限：后端每个模型 60s，留出用户平台余量。 */
export const MODEL_PROBE_REQUEST_TIMEOUT_MS = 75_000;

/** 探测目标：只带行 id 与展示名，请求体只发 id。 */
export interface ModelProbeTarget {
  id: string;
  name: string;
}

/** 「测试本页」切分所需的最小行形状（与 UpstreamModel 的结构兼容）。 */
export interface ProbeCandidateRow extends ModelProbeTarget {
  enabled?: boolean;
  availability?: { state?: string; cooldown_until_ms?: number };
}

/** 已关闭口径（票 205）：只认可用性状态 closed（含未启用的兜底口径）；冷却中与未知状态不算。 */
export function isClosedProbeRow(row: ProbeCandidateRow): boolean {
  return row.availability?.state === "closed" || row.enabled === false;
}

/** 本页测试的目标切分：启用中的模型发探测，已关闭的进跳过集合（保留原顺序）。 */
export function splitProbeTargets(rows: readonly ProbeCandidateRow[]): {
  targets: ModelProbeTarget[];
  skipped: ModelProbeTarget[];
} {
  const targets: ModelProbeTarget[] = [];
  const skipped: ModelProbeTarget[] = [];
  for (const row of rows) {
    const target = { id: row.id, name: row.name };
    if (isClosedProbeRow(row)) skipped.push(target);
    else targets.push(target);
  }
  return { targets, skipped };
}

/** 跳过数量（与跳过集合同源）。 */
export function probeSkippedCount(skipped: readonly ModelProbeTarget[]): number {
  return skipped.length;
}

/** 跳过名称清单（按列表顺序）。 */
export function probeSkippedNames(skipped: readonly ModelProbeTarget[]): string[] {
  return skipped.map((row) => row.name);
}

export interface ModelProbeSession {
  running: boolean;
  total: number;
  done: number;
  currentModelId: string | null;
  /** model_id → 本次会话的测试结果（刷新后由日志回读补位） */
  results: Record<string, ModelProbeItem>;
  /** 本次会话跳过的已关闭模型（「测试本页」写入，行内模型测试清空） */
  skipped: ModelProbeTarget[];
  cancelled: boolean;
  /** 批次级错误（权限/网络等非单模型失败） */
  error: string;
}

export function emptyProbeSession(): ModelProbeSession {
  return {
    running: false,
    total: 0,
    done: 0,
    currentModelId: null,
    results: {},
    skipped: [],
    cancelled: false,
    error: "",
  };
}

export type ModelProbeAction =
  /** reset=false 时保留本次会话既有结果（单模型「测试」只更新一行；「全部测试」整体重测）。 */
  | { type: "start"; total: number; reset?: boolean; skipped?: ModelProbeTarget[] }
  | { type: "begin"; modelId: string }
  | { type: "item"; item: ModelProbeItem }
  | { type: "finish"; cancelled?: boolean }
  | { type: "error"; message: string }
  | { type: "reset" };

export function probeReducer(
  state: ModelProbeSession,
  action: ModelProbeAction,
): ModelProbeSession {
  switch (action.type) {
    case "start":
      return {
        ...emptyProbeSession(),
        results: action.reset === false ? state.results : {},
        skipped: action.skipped ?? [],
        total: action.total,
        running: action.total > 0,
      };
    case "begin":
      return state.running ? { ...state, currentModelId: action.modelId } : state;
    case "item": {
      const results = { ...state.results, [action.item.model_id]: action.item };
      return {
        ...state,
        results,
        done: state.done + 1,
        currentModelId: null,
      };
    }
    case "finish":
      return {
        ...state,
        running: false,
        currentModelId: null,
        cancelled: action.cancelled === true,
      };
    case "error":
      return { ...state, running: false, currentModelId: null, error: action.message };
    case "reset":
      return emptyProbeSession();
  }
}

export interface ModelProbeResultView {
  label: string;
  tone: "success" | "warning" | "danger";
  latencyText: string;
  detail: string;
}

/** 徽章需要的最小结果形状：会话探测行（ModelProbeItemOut）与日志回读行都可映射到它。 */
export interface ProbeOutcome {
  ok: boolean;
  status: number;
  latency_ms: number;
  /** "" | "http" | "timeout" | "connection" */
  error_type: string;
  message: string;
}

/** 单项结果 → 徽章文案/语义色/延迟/脱敏错误行。 */
export function probeResultView(item: ProbeOutcome): ModelProbeResultView {
  const latencyText = item.latency_ms > 0 ? item.latency_ms + " ms" : "";
  const detail = (item.message ?? "").trim();
  if (item.ok) return { label: "连通", tone: "success", latencyText, detail: "" };
  if (item.error_type === "timeout") return { label: "超时", tone: "warning", latencyText, detail };
  if (item.error_type === "connection")
    return { label: "连接失败", tone: "danger", latencyText, detail };
  return { label: "失败", tone: "danger", latencyText, detail };
}

export interface ModelProbeSummary {
  total: number;
  done: number;
  ok: number;
  failed: number;
  percent: number;
}

export function probeSummary(session: ModelProbeSession): ModelProbeSummary {
  const items = Object.values(session.results);
  const ok = items.filter((item) => item.ok).length;
  return {
    total: session.total,
    done: session.done,
    ok,
    failed: items.length - ok,
    percent: session.total > 0 ? Math.round((session.done / session.total) * 100) : 0,
  };
}

/** 批次级错误的人话说明（control-plane 已统一提示，这里只给行内摘要）。 */
export function probeErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  return message.trim() === "" ? "测试请求失败" : message;
}

export interface ModelProbeRunOptions {
  /** 「测试本页」跳过的已关闭模型（会话结果区展示）。 */
  skipped?: ModelProbeTarget[];
  /** 整批重测（清空旧结果）；缺省按多目标视为整批重测，单行保留本次会话其他结果。 */
  reset?: boolean;
}

export interface ModelProbeController {
  session: ModelProbeSession;
  running: boolean;
  run: (targets: ModelProbeTarget[], options?: ModelProbeRunOptions) => void;
  cancel: () => void;
  clear: () => void;
}

/** 会话内模型探测：串行逐模型请求，进度/中止/清空；切换页签不丢（状态挂在详情页）。 */
export function useModelProbe(upstreamId: string): ModelProbeController {
  const [session, setSession] = useState<ModelProbeSession>(emptyProbeSession);
  const abortRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);

  const run = useCallback(
    (targets: ModelProbeTarget[], options?: ModelProbeRunOptions) => {
      const skipped = options?.skipped ?? [];
      if (upstreamId === "" || (targets.length === 0 && skipped.length === 0)) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      runningRef.current = true;
      // 「测试本页」整批重测；行内单模型「测试」只更新该行，保留本次会话其他结果。
      const reset = options?.reset ?? targets.length > 1;
      setSession((prev) =>
        probeReducer(prev, { type: "start", total: targets.length, reset, skipped }),
      );
      void (async () => {
        for (const target of targets) {
          if (controller.signal.aborted) break;
          setSession((prev) => probeReducer(prev, { type: "begin", modelId: target.id }));
          try {
            const body: { model_ids: string[] } = { model_ids: [target.id] };
            const result = await controlPlane.upstreams.probeModels(upstreamId, body, {
              signal: controller.signal,
              timeoutMs: MODEL_PROBE_REQUEST_TIMEOUT_MS,
            });
            const item = result.items[0];
            if (item) setSession((prev) => probeReducer(prev, { type: "item", item }));
          } catch (error) {
            // 用户中止：静默退出；其余批次级错误（权限/网络）保留摘要并停止。
            if (controller.signal.aborted) break;
            setSession((prev) =>
              probeReducer(prev, { type: "error", message: probeErrorMessage(error) }),
            );
            break;
          }
        }
        runningRef.current = false;
        setSession((prev) =>
          probeReducer(prev, { type: "finish", cancelled: controller.signal.aborted }),
        );
      })();
    },
    [upstreamId],
  );

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  // 离开页面时中止在途的串行探测，避免后台请求继续占用连接。
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const clear = useCallback(() => {
    if (runningRef.current) return;
    setSession(emptyProbeSession());
  }, []);

  return { session, running: session.running, run, cancel, clear };
}
