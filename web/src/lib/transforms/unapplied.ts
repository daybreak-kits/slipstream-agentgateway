import { formatTransformsJson, type TransformIssue } from "./document";
import type { UpstreamTransforms } from "@/types";

/**
 * JSON 视图的未应用文本判定（G-04 / INT-10 / RED-05）：
 * - 只要还有校验问题（非法 JSON / 全局层级改了只读 request_params 等），无论当前看的是 JSON 还是
 *   切回了可视化，未应用文本都还在组件状态里，必须持续报脏，直到显式重新载入/成功保存重挂。
 * - JSON 视图里尚未格式化成 canonical 的文本也保守报脏；切回可视化且问题清空后才不算未应用。
 */
export function transformsJsonUnapplied(input: {
  view: "visual" | "json";
  jsonIssues: readonly TransformIssue[];
  jsonText: string;
  value: UpstreamTransforms;
}): boolean {
  if (input.jsonIssues.length > 0) return true;
  return input.view === "json" && input.jsonText !== formatTransformsJson(input.value);
}

/** 包装层真正的未保存状态：canonical 草稿有改动，或子编辑器里还有未应用文本（含非法 JSON）。 */
export function transformsEditorDirty(input: {
  canonicalDirty: boolean;
  unapplied: boolean;
}): boolean {
  return input.canonicalDirty || input.unapplied;
}
