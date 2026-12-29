import type { McpApprovedSource, McpParamSpec } from "@/lib/control-plane/operations/mcp";

export const SOURCE_KIND_LABELS: Record<McpApprovedSource["kind"], string> = {
  managed_package: "受管包",
  container_image: "容器镜像",
  managed_https: "受管 HTTPS",
};

const PROTECTION_LABELS: Record<string, string> = {
  container: "容器隔离",
  microvm: "微虚拟机",
  managed_remote: "受管远端",
};

export const PARAM_KIND_LABELS: Record<McpParamSpec["kind"], string> = {
  string: "文本",
  integer: "整数",
  boolean: "布尔值",
  enum: "枚举",
};

export const DRAFT_SOURCE_STATE_LABELS: Record<
  "available" | "unavailable" | "unapproved",
  string
> = {
  available: "来源可用",
  unavailable: "来源不可用",
  unapproved: "来源版本需重新选择",
};

export function protectionLabel(value: string): string {
  return PROTECTION_LABELS[value] ?? value;
}

export function sourceKeyOf(source: Pick<McpApprovedSource, "source_id" | "version">): string {
  return source.source_id + "@" + source.version;
}

export function sourceChoiceLabel(source: McpApprovedSource): string {
  const availability = source.availability === "available" ? "来源可用" : "来源不可用";
  return (
    source.publisher +
    " · " +
    source.source_id +
    " " +
    source.version +
    "（" +
    availability +
    "）"
  );
}

export function paramHint(spec: McpParamSpec): string {
  const parts: string[] = [];
  if (spec.description) parts.push(spec.description);
  parts.push(spec.required ? "必填" : "可选");
  if (spec.kind === "string") {
    if (spec.min_length !== null && spec.max_length !== null) {
      parts.push("长度 " + spec.min_length + " 至 " + spec.max_length + " 个字符");
    } else if (spec.min_length !== null) {
      parts.push("至少 " + spec.min_length + " 个字符");
    } else if (spec.max_length !== null) {
      parts.push("最多 " + spec.max_length + " 个字符");
    }
  }
  if (spec.kind === "integer") {
    if (spec.minimum !== null && spec.maximum !== null) {
      parts.push("范围 " + spec.minimum + " 至 " + spec.maximum);
    } else if (spec.minimum !== null) {
      parts.push("不小于 " + spec.minimum);
    } else if (spec.maximum !== null) {
      parts.push("不大于 " + spec.maximum);
    }
  }
  if (spec.kind === "enum" && spec.choices.length > 0) {
    parts.push("可选值：" + spec.choices.join(" / "));
  }
  if (spec.default !== null && spec.default !== undefined) {
    parts.push("默认 " + String(spec.default));
  }
  return parts.join(" · ");
}
