import type { LogRow } from "@/components/logs/types";

export interface ModelMismatch {
  /** 请求上游时使用的模型名。 */
  requested: string;
  /** 上游应答里带回来的模型名。 */
  responded: string;
}

/**
 * 名字的比较键：只看最后一段（最后一个 `/` 之后），不区分大小写。
 *
 * 请求上游模型常常带路由前缀（`cbai/hy4-flash`、`9router/cbcn/hy4-flash`），
 * 上游应答回的却是裸模型名（`hy4-flash`）；有的上游还会改大小写
 * （`MiniMax-M3.1-Flash`）。这两种规范化后名字相同，不算不一致。
 */
function modelKey(name: string): string {
  const trimmed = name.trim();
  const tail = trimmed.slice(trimmed.lastIndexOf("/") + 1).trim();
  return (tail || trimmed).toLowerCase();
}

/**
 * 应答追加的、可证明不改变模型身份的元数据后缀（F33）。
 *
 * 只认两种有明确边界的后缀：日期快照（`-20260101` / `-2026-01-01`）与
 * `-internal` 标记；分隔符只认 `-` 与 `_`，且后缀必须完整匹配到名字末尾。
 * 不能用任意 `startsWith`：`gpt-4 → gpt-4o`、`glm-4 → glm-4.5`、
 * `deepseek-chat → deepseek-chat-v3` 是不同模型，必须报不一致。
 */
const KNOWN_ALIAS_SUFFIX_RE = /^[-_](?:internal|\d{8}|\d{4}-\d{2}-\d{2})$/;

function sameModelIdentity(requestedKey: string, respondedKey: string): boolean {
  if (requestedKey === respondedKey) return true;
  if (!respondedKey.startsWith(requestedKey)) return false;
  return KNOWN_ALIAS_SUFFIX_RE.test(respondedKey.slice(requestedKey.length));
}

/**
 * 「模型不一致」事实（票 53 / 决策票 23）：请求上游模型与应答上游模型名字不同。
 *
 * 只做事实判定，不猜：任一侧缺失（旧行、上游失败没有应答模型、后端未序列化该字段）
 * 或名字相同都返回 null。两个名字先去掉前后空白，再按「最后一段 + 不分大小写」
 * 比较；请求带渠道前缀、应答大小写不同算同一个名字。应答仅在追加已登记的
 * 日期快照或 `internal` 边界后缀时视为等价别名（F33）——不同的版本、
 * 规格或能力后缀（如 `gpt-4o`、`glm-4.5`、`-v3`）一律报不一致。
 * 反向（请求带后缀、应答更短）不在豁免之列。
 */
export function logModelMismatch(
  row: Partial<Pick<LogRow, "request_upstream_model" | "upstream_model">>,
): ModelMismatch | null {
  const requested = (row.request_upstream_model ?? "").trim();
  const responded = (row.upstream_model ?? "").trim();
  if (requested === "" || responded === "") {
    return null;
  }
  const requestedKey = modelKey(requested);
  const respondedKey = modelKey(responded);
  if (sameModelIdentity(requestedKey, respondedKey)) {
    return null;
  }
  return { requested, responded };
}

export const MODEL_MISMATCH_HINT =
  "请求上游模型与应答上游模型名字不同：上游可能做了别名或改写；计费按请求模型归属。";
