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

export interface AdminAddressTileProps {
  /** 设置行里的原始值；空串表示按部署默认回退。 */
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
 * 运营设置·网关管理接口地址（W10 票 01）。
 *
 * 只展示「拨号地址」；管理接口的监听绑定地址由部署决定，既不展示也不提交。
 * 字段说明明确写出它和公开接入地址、绑定地址的区别，以及留空时的回退顺序。
 */
export function AdminAddressTile({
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
}: AdminAddressTileProps) {
  return (
    <SettingsTile
      title="网关管理接口地址"
      hint="平台探活与下发确认拨的管理接口；不是网关的监听绑定地址。"
      action={
        <Badge tone={configured ? "success" : "neutral"}>
          {configured ? "已配置" : "部署默认"}
        </Badge>
      }
      className="md:col-span-3 xl:col-span-3"
    >
      <div className="space-y-1.5">
        <p className="text-2xs text-faint">
          只填基址（可带路径前缀），系统自动拼 /api；留空 = 使用部署管理地址，
          再回退到具体可拨号的绑定地址，最后用本机 127.0.0.1:15000。
          管理接口绑定地址由部署决定、只在网关侧监听，不在这里展示；本地址永不回退公开接入地址。
        </p>
        <DirtyField dirty={dirty} onReset={onReset} resetLabel="恢复管理接口地址">
          <div className="space-y-1.5">
            <Input
              className="h-8 font-mono"
              placeholder="http://gateway:15000 或 https://ops.example/gateway"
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
