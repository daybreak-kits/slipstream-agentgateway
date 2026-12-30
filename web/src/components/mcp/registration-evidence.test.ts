import { describe, expect, it } from "vitest";

import { MCP_OBSERVATION_TTL_MS } from "@/generated/contract";
import type { McpRuntimeState } from "@/lib/control-plane/operations/mcp";

import {
  REGISTRATION_EXPIRED_REASON,
  REGISTRATION_LOADING_REASON,
  REGISTRATION_LOAD_ERROR_REASON,
  REGISTRATION_NO_SOURCE_REASON,
  REGISTRATION_NOT_ENABLED_REASON,
  REGISTRATION_UNAVAILABLE_REASON,
  SWITCHING_EDITOR_REASON,
  registrationGuardReason,
  runtimeRegistrationBlockReason,
} from "./registration-evidence";

const OBSERVED_AT = 1_800_000_000_000;
const RUNTIME: McpRuntimeState = {
  capability_enabled: true,
  available: true,
  runtime_id: "fake-mcp-runtime",
  simulated: true,
  reason: "test fixture",
  observed_at_ms: OBSERVED_AT,
};

function catalog(runtime: Partial<McpRuntimeState> = {}, sources: readonly unknown[] = [{}]) {
  return { runtime: { ...RUNTIME, ...runtime }, sources };
}

describe("MCP registration evidence guard", () => {
  it("distinguishes loading from a failed catalog read when no catalog exists", () => {
    expect(runtimeRegistrationBlockReason(null, OBSERVED_AT)).toBe(REGISTRATION_LOADING_REASON);
    expect(runtimeRegistrationBlockReason(null, OBSERVED_AT, true)).toBe(
      REGISTRATION_LOAD_ERROR_REASON,
    );
    expect(registrationGuardReason(null, OBSERVED_AT, { catalogFailed: true })).toBe(
      REGISTRATION_LOAD_ERROR_REASON,
    );
  });

  it("is ready only before the shared freshness deadline and rechecks the exact execution time", () => {
    const evidence = catalog();
    expect(registrationGuardReason(evidence, OBSERVED_AT)).toBeUndefined();
    expect(
      registrationGuardReason(evidence, OBSERVED_AT + MCP_OBSERVATION_TTL_MS - 1),
    ).toBeUndefined();
    // Exactly at the deadline the old render snapshot is still fresh, but execution is not.
    expect(runtimeRegistrationBlockReason(evidence, OBSERVED_AT)).toBeUndefined();
    expect(registrationGuardReason(evidence, OBSERVED_AT + MCP_OBSERVATION_TTL_MS)).toBe(
      REGISTRATION_EXPIRED_REASON,
    );
    expect(registrationGuardReason(catalog({ observed_at_ms: 0 }), OBSERVED_AT)).toBe(
      REGISTRATION_EXPIRED_REASON,
    );
  });

  it("keeps not-enabled, unavailable and no-approved-source reasons distinct", () => {
    const late = OBSERVED_AT + MCP_OBSERVATION_TTL_MS + 500;
    expect(registrationGuardReason(catalog({ capability_enabled: false }), OBSERVED_AT)).toBe(
      REGISTRATION_NOT_ENABLED_REASON,
    );
    expect(registrationGuardReason(catalog({ available: false }), OBSERVED_AT)).toBe(
      REGISTRATION_UNAVAILABLE_REASON,
    );
    // Explicitly unavailable is not mislabeled as a stale ready observation.
    expect(registrationGuardReason(catalog({ available: false }), late)).toBe(
      REGISTRATION_UNAVAILABLE_REASON,
    );
    expect(registrationGuardReason(catalog({}, []), OBSERVED_AT)).toBe(
      REGISTRATION_NO_SOURCE_REASON,
    );
  });

  it("gives a current write lock priority over both fresh and stale runtime evidence", () => {
    const evidence = catalog();
    expect(registrationGuardReason(evidence, OBSERVED_AT, { editorLocked: true })).toBe(
      SWITCHING_EDITOR_REASON,
    );
    expect(
      registrationGuardReason(evidence, OBSERVED_AT + MCP_OBSERVATION_TTL_MS, {
        editorLocked: true,
        catalogFailed: true,
      }),
    ).toBe(SWITCHING_EDITOR_REASON);
    expect(registrationGuardReason(null, OBSERVED_AT, { editorLocked: true })).toBe(
      SWITCHING_EDITOR_REASON,
    );
  });
});
