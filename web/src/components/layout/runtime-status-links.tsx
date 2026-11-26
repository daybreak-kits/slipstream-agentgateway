/**
 * 顶栏常驻运行状态（W4 票60 乙-3）。
 *
 * 两个状态是两个独立事实：网关是否在线、配置是否正常。网关在线但配置没生效
 * 必须单独看得见；管理员接口没启用时用警告色「无法确认」，不冒充红色故障。
 * 点任意一个进入运营设置的「系统状态」分区。
 */

import { ShieldAlert, ShieldCheck, ShieldQuestion, Wifi, WifiOff } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { HoverInfo } from "@/components/ui/hover-info";
import { cn } from "@/lib/utils";
import type { GatewayRuntime } from "@/lib/control-plane/operations/system";
import {
  checkedAtText,
  configStatus,
  gatewayStatus,
  type RuntimeStatusView,
  type RuntimeTone,
} from "@/lib/runtime-status";
import { useGatewayRuntime } from "@/lib/use-runtime-status";

const TONE_CLASS: Record<RuntimeTone, string> = {
  success: "text-success-text hover:bg-success-soft",
  warning: "text-warning-text hover:bg-warning-soft",
  danger: "text-danger-text hover:bg-danger-soft",
};

type RuntimeStatusKind = "gateway" | "config";

const ICONS = {
  gateway: { success: Wifi, warning: WifiOff, danger: WifiOff },
  config: { success: ShieldCheck, warning: ShieldQuestion, danger: ShieldAlert },
} as const;

function RuntimeStatusButton({
  kind,
  slot,
  status,
  checkedAt,
  onOpen,
}: {
  kind: RuntimeStatusKind;
  slot: string;
  status: RuntimeStatusView;
  checkedAt: string;
  onOpen: () => void;
}) {
  const Icon = ICONS[kind][status.tone];
  return (
    <HoverInfo
      side="bottom"
      align="end"
      label={status.label + "，" + checkedAt + "。点击查看系统状态"}
      content={
        <div data-slot="runtime-status-tooltip" className="max-w-64 space-y-1.5">
          <p className="text-2sm leading-5 text-title">{status.detail}</p>
          <p className="text-2xs text-faint">{checkedAt}</p>
          <p className="text-2xs text-faint">点击查看系统状态</p>
        </div>
      }
    >
      <button
        type="button"
        data-slot={slot}
        onClick={onOpen}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-control px-1.5 text-2xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg",
          TONE_CLASS[status.tone],
        )}
      >
        <Icon className="size-4" aria-hidden="true" />
        <span className="hidden lg:inline">{status.label}</span>
      </button>
    </HoverInfo>
  );
}

/** 纯展示版本：SSR 测试与 Topbar 共用，数据由调用方给。 */
export function RuntimeStatusLinks({
  runtime,
  onOpen,
}: {
  runtime: GatewayRuntime | null | undefined;
  onOpen: () => void;
}) {
  const gateway = gatewayStatus(runtime);
  const config = configStatus(runtime);
  const checkedAt = checkedAtText(runtime);
  return (
    <div className="flex items-center gap-0.5" aria-label="基座网关与配置状态">
      <RuntimeStatusButton
        kind="gateway"
        slot="topbar-gateway-status"
        status={gateway}
        checkedAt={checkedAt}
        onOpen={onOpen}
      />
      <RuntimeStatusButton
        kind="config"
        slot="topbar-config-status"
        status={config}
        checkedAt={checkedAt}
        onOpen={onOpen}
      />
    </div>
  );
}

/** 顶栏接线：轮询 + 跳转；无 settings:read 时由 Topbar 不渲染（客户角色看不到）。 */
export function TopbarRuntimeStatus() {
  const runtime = useGatewayRuntime();
  const navigate = useNavigate();
  return (
    <RuntimeStatusLinks
      runtime={runtime.data}
      onOpen={() => navigate("/ops-settings/runtime")}
    />
  );
}
