import type {
  ApiKeyIssue,
  ApiKeyIssuedOut,
  ApiKeyRename,
  ApiKeyRevealedOut,
  ApiKeyRotatedOut,
  ApiKeyStatusPatch,
} from "@/generated/contract";
import type { ApiKey } from "@/types";

import type { ClientKeyFilterCountsQuery, FilterCounts } from "./filter-counts";
import type { ListEnvelope, ListQuery, OperationOptions } from "../types";

/** 签发结果：明文只在这一条响应里出现一次（ADR-023）。 */
export type IssuedApiKey = ApiKeyIssuedOut;

/**
 * 连接密钥（ADR-023）操作：列表、签发、启停、重命名、重置、删除、审计化 reveal。
 * 每用户最多 50 把的限制由适配器执行；页面只表达意图。
 */
export interface ClientKeysOperations {
  /** GET /api/v1/api-keys：掩码列表（服务端分页/搜索；页面只拿当前页）。 */
  list(query?: ListQuery, options?: OperationOptions): Promise<ListEnvelope<ApiKey>>;
  /** GET /api/v1/api-keys/filter-counts：状态下拉的命中数（关键词/归属用户照常生效）。 */
  filterCounts(
    query?: ClientKeyFilterCountsQuery,
    options?: OperationOptions,
  ): Promise<FilterCounts>;
  /** GET /api/v1/api-keys/{id}：按 id 取单把密钥（冲突后重新加载）。 */
  get(id: string, options?: OperationOptions): Promise<ApiKey>;
  /** POST /api/v1/users/{userId}/api-keys：为目标用户签发一把密钥。 */
  issue(userId: string, body: ApiKeyIssue): Promise<IssuedApiKey>;
  /** PATCH /api/v1/api-keys/{id}/status：启停。 */
  setStatus(id: string, body: ApiKeyStatusPatch): Promise<ApiKey>;
  /** PATCH /api/v1/api-keys/{id}：重命名。 */
  rename(id: string, body: ApiKeyRename): Promise<ApiKey>;
  /** POST /api/v1/api-keys/{id}/rotate：重置密钥材料，返回新明文。 */
  rotate(id: string, idempotencyKey?: string): Promise<ApiKeyRotatedOut>;
  /** DELETE /api/v1/api-keys/{id}：删除立即生效、不可恢复。 */
  remove(id: string): Promise<void>;
  /** POST /api/v1/api-keys/{id}/reveal：审计化取回明文。 */
  reveal(id: string): Promise<ApiKeyRevealedOut>;
}
