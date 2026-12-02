import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import {
  DirtyField,
  DirtyFooter,
  DirtySaveButton,
} from "@/components/ui/dirty-field";
import { Input } from "@/components/ui/input";
import { SAVE_PENDING_LABEL, SaveSlowHint } from "@/lib/save-feedback";
import { SettingsTile } from "@/components/settings/tile";
import type { SettingsAddressSnapshot } from "@/lib/control-plane/operations/settings";
import { ADMIN_DEFAULT_PORT, ADMIN_LOCAL_FALLBACK, ADAPTER_DEFAULT_PORT } from "@/lib/gateway-ports";
import { ACTION_ICONS } from "@/lib/icons";

import {
  CONNECTION_ADDRESS_KEYS,
  addressEffectiveLabel,
  addressSourceLabel,
  browserDefaultAddress,
  type ConnectionAddressKey,
  type ConnectionAddressValues,
} from "./connection-addresses-model";

interface AddressFieldConfig {
  key: ConnectionAddressKey;
  title: string;
  hint: string;
  description: string;
  placeholder: string;
}

/** 单个字段的文案：用途、拼接路径与留空回退顺序。 */
const ADDRESS_FIELDS: readonly AddressFieldConfig[] = [
  {
    key: "gateway_base_url",
    title: "网关公开接入地址",
    hint: "客户调用基座网关 /v1 的基址；只影响展示与客户端接入。",
    description:
      "只填基址（可带路径前缀），系统自动拼 /v1；不能以 /v1、/api 或完整端点结尾。" +
      "留空 = 跟随浏览器当前 host + 当前部署提供的端口。",
    placeholder: "https://gateway.example.com 或 https://example.com/slipstream",
  },
  {
    key: "gateway_internal_url",
    title: "网关内网接入地址",
    hint: "平台模型测试、模型试验与上游模型测试拨的 /v1 基址。",
    description:
      "只填基址（可带路径前缀），系统自动拼 /v1；留空 = 先回退公开接入地址，" +
      "再回退部署内部网关地址（data_plane_base_url），最后回退本机适配器端口。" +
      "客户拿到的连接信息仍然只有公开接入地址。",
    placeholder:
      "http://gateway.lan:" + ADAPTER_DEFAULT_PORT + " 或 https://gateway.example.com/slipstream",
  },
  {
    key: "gateway_admin_url",
    title: "网关管理接口地址",
    hint: "平台探活与下发确认拨的管理接口；不是网关的监听绑定地址。",
    description:
      "只填基址（可带路径前缀），系统自动拼 /api；留空 = 使用部署管理地址，" +
      "再回退到具体可拨号的绑定地址，最后用本机 " +
      ADMIN_LOCAL_FALLBACK +
      "。" +
      "管理接口绑定地址由部署决定、只在网关侧监听，不在这里展示；本地址永不回退公开接入地址。",
    placeholder: "http://gateway:" + ADMIN_DEFAULT_PORT + " 或 https://ops.example/gateway",
  },
];

export interface ConnectionAddressesTileProps {
  values: ConnectionAddressValues;
  /** 当前部署提供的基座网关端口（GET /api/v1/connection 的 default_port）；0/缺失 = 未启用。 */
  defaultPort?: number | null;
  snapshot?: SettingsAddressSnapshot;
  snapshotLoading?: boolean;
  snapshotError?: string | null;
  canWrite: boolean;
  dirtyFields: ReadonlySet<ConnectionAddressKey>;
  saving: boolean;
  /** 前端字段级校验错误；任意一项非空时保存按钮禁用。 */
  clientErrors: Partial<Record<ConnectionAddressKey, string | null>>;
  /** 服务端整体失败（非 409）的文案。 */
  formError: string | null;
  /** 409 版本冲突错误对象，交给 ConflictNotice 识别。 */
  conflictError: unknown;
  onChange: (key: ConnectionAddressKey, value: string) => void;
  onReset: (key: ConnectionAddressKey) => void;
  onResetAll: () => void;
  onClearAll: () => void;
  onSave: () => void;
  onReload: () => void;
}

/**
 * 运营设置·连接地址（W10 票 03）。
 *
 * 三个地址在同一个分区展示，共用一次保存、一个 ops 版本号和一个脏数据守卫；
 * 管理接口的监听绑定地址由部署决定，既不展示也不提交。每个字段下面显示
 * 地址快照的生效值与来源；公开地址留空时服务端不伪造 host，页面用当前部署的
 * default_port 补出「浏览器实际会用的地址」并照常标注来源，不停在占位词上。
 */
export function ConnectionAddressesTile({
  values,
  defaultPort = null,
  snapshot,
  snapshotLoading = false,
  snapshotError = null,
  canWrite,
  dirtyFields,
  saving,
  clientErrors,
  formError,
  conflictError,
  onChange,
  onReset,
  onResetAll,
  onClearAll,
  onSave,
  onReload,
}: ConnectionAddressesTileProps) {
  const snapshotByKey = new Map(snapshot?.items.map((item) => [item.key, item]));
  // 公开地址留空时服务端只回 source=browser、effective 为空；浏览器默认值由页面补。
  const browserDefault = browserDefaultAddress(defaultPort);
  const dirtyCount = dirtyFields.size;
  const hasClientError = CONNECTION_ADDRESS_KEYS.some((key) => clientErrors[key]);

  return (
    <SettingsTile
      title="连接地址"
      hint="三个地址共用一次保存；这里只填基址，平台自动拼 /v1 或 /api。管理接口绑定地址由部署决定，不在这里配置。"
      action={
        <Badge tone={dirtyCount > 0 ? "warning" : "neutral"}>
          {dirtyCount > 0 ? dirtyCount + " 项待保存" : "以服务端为准"}
        </Badge>
      }
      className="md:col-span-3 xl:col-span-6"
    >
      <div className="space-y-3">
        {ADDRESS_FIELDS.map((field) => {
          const item = snapshotByKey.get(field.key);
          const configured = values[field.key].trim().length > 0;
          return (
            <div key={field.key} className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-2sm font-medium text-title">{field.title}</span>
                <Badge tone={configured ? "success" : "neutral"}>
                  {configured ? "已配置" : "随回退"}
                </Badge>
              </div>
              <p className="text-2xs text-faint">{field.hint}</p>
              <DirtyField
                dirty={dirtyFields.has(field.key)}
                onReset={() => onReset(field.key)}
                resetLabel={"恢复" + field.title}
              >
                <div className="space-y-1.5">
                  <Input
                    className="h-8 font-mono"
                    placeholder={field.placeholder}
                    value={values[field.key]}
                    disabled={!canWrite}
                    onChange={(event) => onChange(field.key, event.target.value)}
                  />
                  {clientErrors[field.key] ? (
                    <p className="text-2xs text-danger-text">{clientErrors[field.key]}</p>
                  ) : null}
                  <p className="text-2xs text-faint">
                    {snapshotLoading
                      ? "读取当前生效值…"
                      : snapshotError
                        ? "当前生效值读取失败：" + snapshotError
                        : "当前生效：" +
                          addressEffectiveLabel(item, browserDefault) +
                          "（来源：" +
                          addressSourceLabel(item?.source) +
                          "）"}
                  </p>
                  <p className="text-2xs text-faint">{field.description}</p>
                </div>
              </DirtyField>
            </div>
          );
        })}
        <ConflictNotice error={conflictError} onReload={onReload} reloading={saving} />
        {formError !== null && (
          <p className="text-2xs text-danger-text">这次没有生效：{formError}</p>
        )}
        <SaveSlowHint pending={saving} />
        {canWrite ? (
          <DirtyFooter count={dirtyCount} onResetAll={onResetAll} saving={saving}>
            <Button
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={onClearAll}
              title="把三个地址都清空，保存后按各自的回退链生效"
            >
              <ACTION_ICONS.restore className="h-3.5 w-3.5" /> 全部清空
            </Button>
            <DirtySaveButton
              dirty={dirtyCount > 0}
              pending={saving}
              savingLabel={SAVE_PENDING_LABEL}
              onClick={onSave}
              disabled={hasClientError}
            >
              保存
            </DirtySaveButton>
          </DirtyFooter>
        ) : (
          <p className="text-2xs text-faint">只读（缺少 settings:write）</p>
        )}
      </div>
    </SettingsTile>
  );
}
