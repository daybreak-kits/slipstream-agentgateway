import type {
  McpApprovedSource,
  McpSecretBinding,
  McpSecretBindingChange,
  McpSecretBindingsWriteBody,
  McpServiceDraft,
} from "@/lib/control-plane/operations/mcp";
import { ApiError } from "@/lib/control-plane/errors";

/** One template slot merged with its redacted binding metadata (never a secret value). */
export interface McpSecretSlotView {
  key: string;
  label: string;
  description: string;
  /** null when the runtime template is unavailable or this stored key is undeclared. */
  required: boolean | null;
  format: string | null;
  minLength: number | null;
  maxLength: number | null;
  /** True only when the currently observed approved source declares this slot. */
  declared: boolean;
  binding: McpSecretBinding | null;
}

export function secretSlotViews(
  draft: Pick<McpServiceDraft, "secret_bindings">,
  source: McpApprovedSource | null,
): McpSecretSlotView[] {
  const bindings = new Map(draft.secret_bindings.map((binding) => [binding.slot_key, binding]));
  const views: McpSecretSlotView[] = [];
  const declared = new Set<string>();
  if (source !== null) {
    for (const spec of source.secret_slots) {
      declared.add(spec.key);
      views.push({
        key: spec.key,
        label: spec.label,
        description: spec.description,
        required: spec.required,
        format: spec.format,
        minLength: spec.min_length,
        maxLength: spec.max_length,
        declared: true,
        binding: bindings.get(spec.key) ?? null,
      });
    }
  }
  for (const binding of draft.secret_bindings) {
    if (declared.has(binding.slot_key)) continue;
    views.push({
      key: binding.slot_key,
      label: binding.slot_key,
      description: "",
      required: null,
      format: null,
      minLength: null,
      maxLength: null,
      declared: false,
      binding,
    });
  }
  return views;
}

export function secretInputId(draftId: string, slotKey: string): string {
  const safe = (text: string) => text.replace(/[^a-zA-Z0-9_-]/g, "-");
  return "mcp-secret-" + safe(draftId) + "-" + safe(slotKey);
}

/** Blank input means "no write"; it never becomes a revoke or a replacement. */
export function isBlankSecretInput(value: string | undefined): boolean {
  return (value ?? "").trim() === "";
}

export function buildSetChange(
  slotKey: string,
  value: string | undefined,
): McpSecretBindingChange | null {
  if (isBlankSecretInput(value)) return null;
  return { slot_key: slotKey, action: "set", value: value ?? "" };
}

export function buildReplaceChange(
  slotKey: string,
  value: string | undefined,
  expectedBindingVersion: number,
): McpSecretBindingChange | null {
  if (isBlankSecretInput(value)) return null;
  if (!Number.isInteger(expectedBindingVersion) || expectedBindingVersion < 1) return null;
  return {
    slot_key: slotKey,
    action: "replace",
    value: value ?? "",
    expected_binding_version: expectedBindingVersion,
  };
}

export function buildRevokeChange(
  slotKey: string,
  expectedBindingVersion: number,
): McpSecretBindingChange | null {
  if (!Number.isInteger(expectedBindingVersion) || expectedBindingVersion < 1) return null;
  return {
    slot_key: slotKey,
    action: "revoke",
    expected_binding_version: expectedBindingVersion,
  };
}

export function singleChangeBody(
  draftVersion: number,
  change: McpSecretBindingChange,
): McpSecretBindingsWriteBody {
  return { version: draftVersion, changes: [change] };
}

export function secretFieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const structured = error.details.field_errors;
  if (structured && typeof structured === "object" && !Array.isArray(structured)) {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(structured)) {
      if (typeof value === "string" && value !== "") result[key] = value;
    }
    return result;
  }
  const result: Record<string, string> = {};
  for (const line of error.errorLines()) {
    const index = line.indexOf("：");
    if (index <= 0) continue;
    const field = line.slice(0, index).trim();
    const reason = line.slice(index + 1).trim();
    if (field !== "" && reason !== "") result[field] = reason;
  }
  return result;
}

export function secretSlotFieldKeys(slotKey: string): string[] {
  return [
    "secret_bindings." + slotKey + ".value",
    "secret_bindings." + slotKey + ".expected_binding_version",
    "secret_bindings." + slotKey + ".slot_key",
  ];
}

export function secretSlotError(
  fieldErrors: Record<string, string>,
  slotKey: string,
): string | undefined {
  for (const key of secretSlotFieldKeys(slotKey)) {
    const message = fieldErrors[key];
    if (message) return message;
  }
  return undefined;
}

/** Validation lines not already shown under a specific secret slot. */
export function secretUnhandledErrorLines(error: unknown, slots: McpSecretSlotView[]): string[] {
  if (!(error instanceof ApiError)) return [];
  const handled = new Set(slots.flatMap((slot) => secretSlotFieldKeys(slot.key)));
  return error.errorLines().filter((line) => {
    const index = line.indexOf("：");
    if (index <= 0) return true;
    return !handled.has(line.slice(0, index).trim());
  });
}

export function secretPanelErrorTitle(error: unknown): string {
  if (error instanceof ApiError && error.status === 409) {
    return "秘密绑定状态已变化，这次没有生效";
  }
  return "秘密绑定保存失败";
}

export function secretPanelErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
