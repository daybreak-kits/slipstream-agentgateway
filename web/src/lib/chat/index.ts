/**
 * Playground 对话模块（W5 票05）的公共入口。
 *
 * 页面只依赖少量命令与事件：
 *  - sendTurn：唯一发送命令，返回 done/aborted/error 三种结局；
 *  - chatParams：参数表派生的校验/摘要/上限/思考档位命令；
 *  - chatMessages：会话消息 → 请求内容（附件、system prompt）；
 *  - loadChatModels：模型选择候选（一次加载全部启用公开模型，本地筛选）；
 *  - filterChatModels：对已加载候选做模型名本地即时过滤；
 *  - locateCurrentChatModel：当前模型的精确等值查找（票 207）。
 *
 * SSE/thinking/usage 解析、参数白名单与 mock 线上形状都收在模块内部，
 * 页面不再 import 任何底层 helper。
 */

export { sendTurn, describeChatError } from "./send-turn";
export {
  LEDGER_MATCH_TOLERANCE_MS,
  LEDGER_POLL_DELAYS_MS,
  mergeLedgerUsage,
  reconcileLedgerUsage,
  selectLedgerRow,
} from "./ledger";
export type {
  LedgerMatch,
  LedgerMatchWindow,
  LedgerReconcileDeps,
  LedgerReconcileRequest,
  LedgerReconcileResult,
} from "./ledger";
export { usageReconciliation } from "./usage";
export type { UsageReconciliation } from "./usage";
export type {
  ChatStreamTransport,
  ChatTurnOutcome,
  ChatTurnRequest,
  ChatTurnStatus,
} from "./send-turn";
export { chatParams, REASONING_LEVELS, REASONING_LEVEL_LABELS } from "./params";
export type {
  ChatParamInput,
  ChatParamValidation,
  ChatParamValidationOptions,
  ParamHint,
  ParamHintKey,
} from "./params";
export { chatMessages } from "./messages";
export { loadChatModels, filterChatModels, locateCurrentChatModel } from "./models";
export type { ChatModelLoader, CurrentChatModelLookup } from "./models";
export type {
  ChatMessage,
  ChatUsage,
  PlaygroundAttachment,
  PlaygroundUsage,
  ReasoningEffort,
  ReasoningLevel,
  ResponseFormatType,
  ThinkingCarrier,
  UsageSource,
} from "./types";
