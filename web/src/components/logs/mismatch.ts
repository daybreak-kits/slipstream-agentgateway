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
 * （`MiniMax-M3.1-Flash`）；还有的上游会在应答模型名后追加自己的后缀标记
 * （请求 `qianxin/deepseek-flash`、应答 `qianxin/deepseek-flash-internal`）。
 * 这些都不是「上游改写模型」，不该标不一致。
 */
function modelKey(name: string): string {
  const trimmed = name.trim();
  const tail = trimmed.slice(trimmed.lastIndexOf("/") + 1).trim();
  return (tail || trimmed).toLowerCase();
}

/**
 * 「模型不一致」事实（票 53 / 决策票 23）：请求上游模型与应答上游模型名字不同。
 *
 * 只做事实判定，不猜：任一侧缺失（旧行、上游失败没有应答模型、后端未序列化该字段）
 * 或名字相同都返回 null。两个名字先去掉前后空白，再按「最后一段 + 不分大小写」
 * 比较——请求带渠道前缀、应答大小写不同、应答名以请求名为前缀（上游追加后缀标记）
 * 都不算不一致，只报真正的模型名字不同。反向（请求带后缀、应答更短）不在此列。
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
  if (requestedKey === respondedKey || respondedKey.startsWith(requestedKey)) {
    return null;
  }
  return { requested, responded };
}

export const MODEL_MISMATCH_HINT =
  "请求上游模型与应答上游模型名字不同：上游可能做了别名或改写；计费按请求模型归属。";
