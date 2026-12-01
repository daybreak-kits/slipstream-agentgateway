import { Badge } from "@/components/ui/badge";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import {
  DirtyField,
  DirtyFooter,
  DirtySaveButton,
} from "@/components/ui/dirty-field";
import { Input } from "@/components/ui/input";
import { SAVE_PENDING_LABEL, SaveSlowHint } from "@/lib/save-feedback";
import { SettingsTile } from "@/components/settings/tile";

export interface InternalAddressTileProps {
  /** 设置行里的原始值；空串表示按回退链解析。 */
  value: string;
  configured: boolean;
  canWrite: boolean;
  dirty: boolean;
  saving: boolean;
  /** 前端基址校验错误；非空时保存按钮禁用。 */
  clientError: string | null;
  /** 服务端保存失败（非 409）的文案。 */
  formError: string | null;
  /** 409 版本冲突错误对象，交给 ConflictNotice 识别。 */
  conflictError: unknown;
  onChange: (value: string) => void;
  onReset: () => void;
  onSave: () => void;
  onReload: () => void;
}

/**
 * 运营设置·网关内网接入地址（W10 票 02）。
 *
 * 平台后端做模型测试、模型试验、上游模型测试时拨这个基址的 /v1，避免绕公网。
 * 留空时由服务端按公开接入地址 → 部署内部数据面地址 → 本机适配器端口回退；
 * 客户拿到的连接信息仍然只有公开接入地址，本字段不进入客户接口。
 */
export function InternalAddressTile({
  value,
  configured,
  canWrite,
  dirty,
  saving,
  clientError,
  formError,
  conflictError,
  onChange,
  onReset,
  onSave,
  onReload,
}: InternalAddressTileProps) {
  return (
    <SettingsTile
      title="网关内网接入地址"
      hint="平台模型测试、模型试验与上游模型测试拨的 /v1 基址。"
      action={
        <Badge tone={configured ? "success" : "neutral"}>
          {configured ? "已配置" : "回退链"}
        </Badge>
      }
      className="md:col-span-3 xl:col-span-3"
    >
      <div className="space-y-1.5">
        <p className="text-2xs text-faint">
          只填基址（可带路径前缀），系统自动拼 /v1；留空 = 先回退公开接入地址，
          再回退部署内部数据面地址（data_plane_base_url），最后回退本机适配器端口。
          地址只影响平台后端拨号，客户拿到的连接信息仍然只有公开接入地址。
        </p>
        <DirtyField dirty={dirty} onReset={onReset} resetLabel="恢复内网接入地址">
          <div className="space-y-1.5">
            <Input
              className="h-8 font-mono"
              placeholder="http://gateway.lan:3600 或 https://gateway.example.com/slipstream"
              value={value}
              disabled={!canWrite}
              onChange={(event) => onChange(event.target.value)}
            />
            {clientError !== null && (
              <p className="text-2xs text-danger-text">{clientError}</p>
            )}
            <ConflictNotice
              error={conflictError}
              onReload={onReload}
              reloading={saving}
            />
            {formError !== null && (
              <p className="text-2xs text-danger-text">这次没有生效：{formError}</p>
            )}
            <SaveSlowHint pending={saving} />
          </div>
        </DirtyField>
        {canWrite ? (
          <DirtyFooter count={dirty ? 1 : 0} onResetAll={onReset} saving={saving}>
            <DirtySaveButton
              dirty={dirty}
              pending={saving}
              savingLabel={SAVE_PENDING_LABEL}
              onClick={onSave}
              disabled={clientError !== null}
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
