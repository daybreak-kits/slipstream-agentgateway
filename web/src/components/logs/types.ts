/** 使用日志页与详情抽屉共用的线缆类型：直接别名到生成契约（GET /api/v1/logs）。 */

import type { LogItemOut, LogListEnvelope, LogPayloadOut } from "@/generated/contract";

export type LogRow = LogItemOut;

/**
 * 列表 + 状态下拉的命中数（票 147）：两者同一次请求返回，计数不再另发一次请求，
 * 默认视图下两个数字来自同一次基础计数。
 */
export type LogListResponse = LogListEnvelope;

/** GET /api/v1/logs/{event_id} 的形状：与列表同构（正文走 payload 端口）。 */
export type LogDetail = LogItemOut;

/** GET /api/v1/logs/{event_id}/payload 的形状（ADR-021）；无行/未开启正文记录时后端 404。 */
export type LogPayload = LogPayloadOut;
