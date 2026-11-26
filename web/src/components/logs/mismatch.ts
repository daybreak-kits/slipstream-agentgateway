import type { LogRow } from "@/components/logs/types";

export interface ModelMismatch {
  /** 请求上游时使用的模型名。 */
  requested: string;
  /** 上游应答里带回来的模型名。 */
  responded: string;
}

/**
 * 「模型不一致」事实（票 53 / 决策票 23）：请求上游模型与应答上游模型名字不同。
 *
 * 只做事实判定，不猜：任一侧缺失（旧行、上游失败没有应答模型、后端未序列化该字段）
 * 或名字相同都返回 null。两个名字的大小写与前后空白先归一。
 */
export function logModelMismatch(
  row: Partial<Pick<LogRow, "request_upstream_model" | "upstream_model">>,
): ModelMismatch | null {
  const requested = (row.request_upstream_model ?? "").trim();
  const responded = (row.upstream_model ?? "").trim();
  if (requested === "" || responded === "" || requested === responded) return null;
  return { requested, responded };
}

export const MODEL_MISMATCH_HINT =
  "请求上游模型与应答上游模型名字不同：上游可能做了别名或改写；计费按请求模型归属。";