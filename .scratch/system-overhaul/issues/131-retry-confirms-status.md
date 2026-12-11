# 131: 手动重试确认后，配置状态回到「正常」

**症状**：非内容性失败（确认超时、网关离线、写盘异常）之后，点「重试下发」即使成功，配置状态仍钉在「异常」—— 内容没变不产生新版本（ADR-037 第 4 条），最新一条版本还是那次 `failed`。

**动作**：手动重试在网关确认后把 active 之上的失败行退役成 `superseded`（`validation_note` 追加「重试后已确认同一份内容」），`last_apply_confirmed` 只看最新一条非 superseded 的版本。决策见 ADR-062。

## 验收

- [x] 单测：`tests/unit/test_runtime_status.py::test_last_apply_confirmed_ignores_retired_failed_rows`
- [x] 集成：`tests/integration/test_apply_failure_details.py::test_manual_retry_of_the_live_content_clears_the_failed_head`（失败头 → 未确认 → 手动重试 → 已确认、失败行 superseded、失败原因保留）
- [ ] 3700 端到端实测：**未做，有意不做**。造「网关不可用」必须停 3600 共享网关，2026-12-11 曾因此停了 22 分钟影响其它项目，已定为禁止动作。语义由集成用例覆盖（上面那条用 monkeypatch 造「确认超时后手动重试成功」），部署后 3700 的 `config_state=ok`/`last_apply_confirmed=true` 说明既有链路未被改坏。需要真机复验时用隔离栈（票 123 形态）造前置，不碰共享网关。

Status: resolved（2026-12-11）
