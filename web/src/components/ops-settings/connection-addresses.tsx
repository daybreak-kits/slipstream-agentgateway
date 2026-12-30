import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { DirtyField, DirtyFooter, DirtySaveButton } from "@/components/ui/dirty-field";
import { Input } from "@/components/ui/input";
import { SAVE_PENDING_LABEL, SaveSlowHint } from "@/lib/save-feedback";
import { SettingsFieldGrid, SettingsTile } from "@/components/settings/tile";
import type { SettingsAddressSnapshot } from "@/lib/control-plane/operations/settings";
import type { AddressTestOut } from "@/generated/contract";
import { ACTION_ICONS } from "@/lib/icons";

import {
  CONNECTION_ADDRESS_KEYS,
  addressEffectiveLabel,
  addressSourceLabel,
  addressTestTarget,
  addressTestTargetLabel,
  addressTestUnavailableHint,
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
    placeholder: "http://gateway.lan 或 https://gateway.example.com/slipstream",
  },
  {
    key: "gateway_admin_url",
    title: "网关管理接口地址",
    hint: "平台探活与下发确认拨的管理接口；不是网关的监听绑定地址。",
    description:
      "只填基址（可带路径前缀），系统自动拼 /api；留空 = 使用部署管理地址，" +
      "再回退到具体可拨号的绑定地址，最后用本机管理接口默认端口。" +
      "管理接口绑定地址由部署决定、只在网关侧监听，不在这里展示；本地址永不回退公开接入地址。",
    placeholder: "http://gateway 或 https://ops.example/gateway",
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
  /** 上次保存结果待核对：刷新核对成功前禁用提交（但不伪装成进行中）。 */
  saveLocked?: boolean;
  /** 仅核对请求在途：用于说明“正在核对”，不等同于保存请求在途。 */
  saveVerifying?: boolean;
  /** 页面级统一保存反馈（SaveFeedback）；保留在卡片操作区内。 */
  saveFeedback?: ReactNode;
  /** 前端字段级校验错误；任意一项非空时保存按钮禁用。 */
  clientErrors: Partial<Record<ConnectionAddressKey, string | null>>;
  /** 服务端整体失败（非 409）的文案。 */
  formError: string | null;
  /** 409 版本冲突错误对象，交给 ConflictNotice 识别。 */
  conflictError: unknown;
  /** 三项连接测试的结果（W10 票 65）；与保存互不影响。 */
  testResults?: Partial<Record<ConnectionAddressKey, AddressTestOut | null>>;
  /** 测试请求本身失败（例如 403/网络错误）时的文案。 */
  testErrors?: Partial<Record<ConnectionAddressKey, string | null>>;
  /** 当前正在测试的字段；同一时间只测一项。 */
  testingField?: ConnectionAddressKey | null;
  /** 对当前输入（或回退生效值）发起一次只读探测。 */
  onTest: (key: ConnectionAddressKey, baseUrl: string) => void;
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
  saveLocked = false,
  saveVerifying = false,
  saveFeedback = null,
  clientErrors,
  formError,
  conflictError,
  testResults = {},
  testErrors = {},
  testingField = null,
  onTest,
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
      <SettingsFieldGrid className="xl:grid-cols-3">
        {ADDRESS_FIELDS.map((field) => {
          const item = snapshotByKey.get(field.key);
          const configured = values[field.key].trim().length > 0;
          const testTarget = addressTestTarget(
            field.key,
            values[field.key],
            item,
            browserDefault,
          );
          const testResult = testResults[field.key] ?? null;
          const testError = testErrors[field.key] ?? null;
          const testingThis = testingField === field.key;
          const unavailableHint = addressTestUnavailableHint({
            key: field.key,
            item,
            snapshotLoading,
            snapshotError,
          });
          return (
            <div key={field.key} className="min-w-0 space-y-1.5">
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
                resetLabel={"撤销" + field.title}
              >
                <div className="space-y-1.5">
                  <Input
                    className="font-mono"
                    aria-label={field.title}
                    placeholder={field.placeholder}
                    value={values[field.key]}
                    disabled={!canWrite}
                    onChange={(event) => onChange(field.key, event.target.value)}
                  />
                  {clientErrors[field.key] ? (
                    <p className="text-2xs text-danger-text">{clientErrors[field.key]}</p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={testTarget === null || testingField !== null}
                      title={
                        testTarget
                          ? "只读探测一次；测试结果不影响保存，也不会下发配置"
                          : unavailableHint
                      }
                      onClick={() => {
                        if (testTarget) onTest(field.key, testTarget.baseUrl);
                      }}
                    >
                      <ACTION_ICONS.testConnection className="h-3.5 w-3.5" aria-hidden="true" />
                      {testingThis ? "测试中…" : "测试连接"}
                    </Button>
                    {testTarget && testTarget.source !== "input" ? (
                      <span className="text-2xs text-faint">
                        将测试{addressTestTargetLabel(testTarget.source)}
                      </span>
                    ) : null}
                    {!testTarget ? (
                      <span className="text-2xs text-faint">{unavailableHint}</span>
                    ) : null}
                    {testingField !== null && !testingThis ? (
                      <span className="text-2xs text-faint">正在测试另一项…</span>
                    ) : null}
                  </div>
                  {testingThis ? (
                    <p className="text-2xs text-faint" role="status">
                      正在探测，最多 3 秒…
                    </p>
                  ) : null}
                  {!testingThis && testError ? (
                    <p className="text-2xs text-danger-text" role="alert">
                      测试失败：{testError}
                    </p>
                  ) : null}
                  {!testingThis && testResult ? (
                    <div
                      className="space-y-0.5 rounded-control bg-surface-2 px-2 py-1.5 text-2xs"
                      role="status"
                      aria-live="polite"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={testResult.ok ? "success" : "danger"}>
                          {testResult.ok ? "连接正常" : "连接失败"}
                        </Badge>
                        <span className="text-body">{testResult.message}</span>
                        <span className="text-faint">{testResult.elapsed_ms} ms</span>
                      </div>
                      <p className="break-all font-mono text-faint">{testResult.probe_url}</p>
                      <p className="text-faint">
                        HTTP {testResult.http_status ?? "无响应"} ·{" "}
                        {testResult.content_type || "无 Content-Type"}
                      </p>
                    </div>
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
      </SettingsFieldGrid>
      <div className="mt-3 space-y-3">
        {saveFeedback}
        <ConflictNotice
          error={conflictError}
          onReload={onReload}
          reloading={saving || saveLocked}
        />
        {formError !== null && (
          <p className="text-2xs text-danger-text">这次没有生效：{formError}</p>
        )}
        {saveFeedback === null ? <SaveSlowHint pending={saving} /> : null}
        {canWrite ? (
          <DirtyFooter
            count={dirtyCount}
            onResetAll={onResetAll}
            saving={saving}
            locked={saveLocked}
            lockedLabel={
              saveVerifying
                ? "正在核对服务端结果，暂不能再次保存"
                : "保存结果待核对，请先刷新核对；暂不能再次保存"
            }
          >
            <Button
              variant="secondary"
              size="lg"
              disabled={saving || saveLocked}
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
              disabled={hasClientError || saveLocked}
              title={
                saveLocked
                  ? "上次保存结果待核对：先点「刷新核对」确认服务端是否已保存，完成前不能再次保存。"
                  : undefined
              }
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
