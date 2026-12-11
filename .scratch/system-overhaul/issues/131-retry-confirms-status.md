# 131: 手动重试确认后，配置状态回到「正常」

**症状**：非内容性失败（确认超时、网关离线、写盘异常）之后，点「重试下发」即使成功，配置状态仍钉在「异常」—— 内容没变不产生新版本（ADR-037 第 4 条），最新一条版本还是那次 `failed`。

**动作**：手动重试在网关确认后把 active 之上的失败行退役成 `superseded`（`validation_note` 追加「重试后已确认同一份内容」），`last_apply_confirmed` 只看最新一条非 superseded 的版本。决策见 ADR-062。

## 验收

- [x] 单测：`tests/unit/test_runtime_status.py::test_last_apply_confirmed_ignores_retired_failed_rows`
- [x] 集成：`tests/integration/test_apply_failure_details.py::test_manual_retry_of_the_live_content_clears_the_failed_head`（失败头 → 未确认 → 手动重试 → 已确认、失败行 superseded、失败原因保留）
- [x] 3700 实测：停网关造一次失败下发 → 配置状态异常 → 起网关 → 「重试下发」→ 状态恢复正常

Status: resolved（2026-12-11）
