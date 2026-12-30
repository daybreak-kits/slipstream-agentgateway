import { useEffect, useReducer } from "react";

import { MCP_OBSERVATION_TTL_MS } from "@/generated/contract";
import type {
  McpRuntimeState,
  McpServiceDraft,
  McpServiceObservation,
} from "@/lib/control-plane/operations/mcp";

/** True only for a ready report observed inside the shared backend freshness budget. */
export function observationIsFreshAt(
  observation: Pick<McpServiceObservation, "fresh" | "ready" | "observed_at_ms">,
  nowMs: number,
): boolean {
  const observedAt = observation.observed_at_ms;
  if (!observation.fresh || !observation.ready) return false;
  if (!Number.isFinite(observedAt) || observedAt <= 0) return false;
  return nowMs < observedAt + MCP_OBSERVATION_TTL_MS;
}

export function observationDeadline(observation: McpServiceObservation): number | null {
  if (!observation.fresh || !observation.ready || observation.observed_at_ms <= 0) return null;
  return observation.observed_at_ms + MCP_OBSERVATION_TTL_MS;
}

/** Render-time expiry: stale ready data is never shown as a current ready service. */
export function withObservationExpiry(draft: McpServiceDraft, nowMs: number): McpServiceDraft {
  const current = observationIsFreshAt(draft.observation, nowMs);
  const usable = Boolean(draft.usable && current);
  if (draft.effective_state === "enabled_ready" && !usable) {
    return {
      ...draft,
      effective_state: "enabled_stale",
      usable: false,
      observation: { ...draft.observation, fresh: false },
    };
  }
  if (draft.usable !== usable) return { ...draft, usable };
  return draft;
}

export function runtimeObservationIsFreshAt(runtime: McpRuntimeState, nowMs: number): boolean {
  const observedAt = runtime.observed_at_ms;
  if (!Number.isFinite(observedAt) || observedAt <= 0) return false;
  return nowMs < observedAt + MCP_OBSERVATION_TTL_MS;
}

export function runtimeObservationDeadline(runtime: McpRuntimeState): number | null {
  if (!runtime.capability_enabled || !runtime.available || runtime.observed_at_ms <= 0) return null;
  return runtime.observed_at_ms + MCP_OBSERVATION_TTL_MS;
}

/**
 * Re-render when the earliest active observation expires. Render-time checks use
 * Date.now(), so fake-timer SSR re-renders and real browsers agree on the cutoff.
 */
export function useObservationTick(deadline: number | null): number {
  const [, force] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    if (deadline === null) return;
    const delay = deadline - Date.now() + 1;
    if (delay <= 0) return;
    const timer = setTimeout(() => force(), delay);
    return () => clearTimeout(timer);
  }, [deadline]);
  return Date.now();
}
