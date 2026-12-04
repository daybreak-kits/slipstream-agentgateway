/** 使用日志页与详情抽屉共用的线缆类型：直接别名到生成契约（GET /api/v1/logs）。 */

import type { ListEnvelope_LogItemOut_, LogItemOut, LogPayloadOut } from "@/generated/contract";

export type LogRow = LogItemOut;

export type LogListResponse = ListEnvelope_LogItemOut_;

/** GET /api/v1/logs/{event_id} 的形状：与列表同构（正文走 payload 端口）。 */
export type LogDetail = LogItemOut;

/** GET /api/v1/logs/{event_id}/payload 的形状（ADR-021）；无行/未开启正文记录时后端 404。 */
export type LogPayload = LogPayloadOut;
