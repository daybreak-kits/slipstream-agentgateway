import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/control-plane/errors";
import { isApplyStateInconsistent, saveFailureReason } from "./state";

describe("回滚失败契约与原因（v4.3 审计 G-09）", () => {
  it("APPLY_FAILED + restored=false 视为线上状态待核对，不得解锁重提", () => {
    const error = new ApiError(502, "APPLY_FAILED", "回滚下发失败：基座网关继续服务原配置", "req", { restored: false, waited_ms: 30000 });
    expect(isApplyStateInconsistent(error)).toBe(true);
    expect(saveFailureReason(error)).toContain("回滚下发失败");
  });
  it("restored=true 仍是确定失败；details.message 的原因进入展示文案", () => {
    expect(isApplyStateInconsistent(new ApiError(502, "APPLY_FAILED", "failed", "r", { restored: true }))).toBe(false);
    const rejected = new ApiError(502, "APPLY_FAILED", "回滚下发失败：基座网关继续服务原配置", "r", { message: "未知字段 model_aliases" });
    expect(saveFailureReason(rejected)).toContain("未知字段 model_aliases");
  });
});
