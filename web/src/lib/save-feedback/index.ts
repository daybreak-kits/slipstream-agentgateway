export {
  SAVE_APPLIED_LABEL,
  SAVE_FAILED_LABEL,
  SAVE_FAILURE_FALLBACK,
  SAVE_PENDING_LABEL,
  SAVE_SLOW_AFTER_MS,
  SAVE_SLOW_HINT,
  SAVE_UNCERTAIN_TEXT,
  SAVE_UNCERTAIN_TITLE,
  isSlowPending,
  saveButtonLabel,
  saveFailureReason,
  saveFeedbackSnapshot,
  stripSuccessWord,
  type SaveFeedbackController,
  type SaveFeedbackPhase,
  type SaveFeedbackSnapshot,
  type SaveMutationStatus,
} from "./state";
export {
  useSaveFeedback,
  type SaveMutationLike,
  type UseSaveFeedbackOptions,
} from "./use-save-feedback";
export { SaveFeedback, type SaveFeedbackProps } from "./save-feedback";
export { SaveSlowHint, type SaveSlowHintProps } from "./slow-hint";
export { announceSaveApplied, announceSaveFailed, announceSavePartial } from "./announce";
export { batchDescription, reportBatchResult, type BatchOutcome } from "./batch";
