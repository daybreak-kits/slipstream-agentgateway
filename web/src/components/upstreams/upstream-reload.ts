/** 上游详情保存后的回读核验：只接受当前 id 的真实上游行，绝不把重定向/列表信封当详情。 */
import { isPlainObject } from "@/lib/plain-object";
import type { UpstreamRow } from "@/lib/control-plane/operations/upstreams";

export const NEW_UPSTREAM_UNVERIFIABLE_MESSAGE =
  "新建上游尚未获得服务端 ID，无法自动刷新核对；服务端可能已创建它。请保持本页草稿不要刷新/关闭，先到上游渠道列表人工核对是否已出现，再明确选择是否放弃草稿。";

export const UPSTREAM_RELOAD_NOT_ROW_MESSAGE =
  "核对返回的数据不是当前上游的详情（可能被重定向到列表或响应格式不符）；草稿与保存锁定已保留，请稍后重试，或到上游渠道列表人工核对。";

/** 运行时的行形状校验：至少具备详情/版本/草稿回填所需的字段，且 id 必须与请求一致。 */
export function isMatchingUpstreamRow(value: unknown, expectedId: string): value is UpstreamRow {
  if (expectedId.trim() === "" || !isPlainObject(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id !== "" &&
    value.id === expectedId &&
    typeof value.name === "string" &&
    typeof value.alias === "string" &&
    typeof value.base_url === "string" &&
    typeof value.api_style === "string" &&
    typeof value.enabled === "boolean" &&
    typeof value.version === "number" &&
    Number.isFinite(value.version)
  );
}

/**
 * 按服务端 id 回读并交给调用方收敛基线。
 * - 空 id（新建路由还没有服务端主键）直接拒绝，不调用 loader；POST 结果不确定时只能人工核对。
 * - 返回值不是匹配 id 的上游行（例如 GET /upstreams/ 被 307 到列表后的 ListEnvelope）也拒绝，
 *   在 apply 之前抛错，因此不会写缓存、不会清草稿、不会 reset 保存反馈。
 */
export async function loadVerifiedUpstreamRow(
  id: string,
  load: (id: string) => Promise<unknown>,
  apply: (row: UpstreamRow) => void,
): Promise<UpstreamRow> {
  if (id.trim() === "") throw new Error(NEW_UPSTREAM_UNVERIFIABLE_MESSAGE);
  const raw = await load(id);
  if (!isMatchingUpstreamRow(raw, id)) throw new Error(UPSTREAM_RELOAD_NOT_ROW_MESSAGE);
  apply(raw);
  return raw;
}
