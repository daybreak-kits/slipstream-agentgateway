import { DirtyField } from "@/components/ui/dirty-field";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

import {
  UPSTREAM_COST_FIELDS,
  UPSTREAM_COST_HINT,
  type UpstreamPriceErrors,
  type UpstreamPriceKey,
} from "./upstream-model-form";

export interface UpstreamModelPriceFieldsProps {
  canCost: boolean;
  form: Record<UpstreamPriceKey, string>;
  errors: UpstreamPriceErrors;
  dirtyFields: ReadonlySet<UpstreamPriceKey>;
  onFieldChange: (key: UpstreamPriceKey, value: string) => void;
  onResetField: (key: UpstreamPriceKey) => void;
}

/**
 * 上游模型抽屉「价格」区：四桶成本（输入 / 输出 / 缓存读取 / 缓存写入）与倍率。
 * 只负责展示与接线；校验、dirty 与保存载荷由 upstream-model-form 的纯函数统一。
 */
export function UpstreamModelPriceFields({
  canCost,
  form,
  errors,
  dirtyFields,
  onFieldChange,
  onResetField,
}: UpstreamModelPriceFieldsProps) {
  if (!canCost) {
    return (
      <p className="text-2xs text-faint">
        成本与倍率需要成本查看权限；当前账号不可见也不可改。
      </p>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {UPSTREAM_COST_FIELDS.map((spec) => {
        const error = errors[spec.key];
        const errorId = spec.inputId + "-error";
        return (
          <DirtyField
            key={spec.key}
            dirty={dirtyFields.has(spec.key)}
            onReset={() => onResetField(spec.key)}
          >
            <Field label={spec.label} hint={UPSTREAM_COST_HINT} htmlFor={spec.inputId}>
              <Input
                id={spec.inputId}
                value={form[spec.key]}
                onChange={(event) => onFieldChange(spec.key, event.target.value)}
                placeholder={spec.placeholder}
                inputMode="decimal"
                aria-invalid={error !== null || undefined}
                aria-describedby={error !== null ? errorId : undefined}
                className="tnum"
              />
            </Field>
            {error !== null ? (
              <p id={errorId} role="alert" className="text-2xs text-danger-text">
                {error}
              </p>
            ) : null}
          </DirtyField>
        );
      })}
      <DirtyField
        dirty={dirtyFields.has("markup")}
        onReset={() => onResetField("markup")}
      >
        <Field
          label="倍率"
          hint="0.00005 至 100，如 1.2000 = 1.2 倍"
          htmlFor="upstream-model-markup"
        >
          <Input
            id="upstream-model-markup"
            value={form.markup}
            onChange={(event) => onFieldChange("markup", event.target.value)}
            placeholder="1.0000"
            inputMode="decimal"
            aria-invalid={errors.markup !== null || undefined}
            aria-describedby={errors.markup !== null ? "upstream-model-markup-error" : undefined}
            className="tnum"
          />
        </Field>
        {errors.markup !== null ? (
          <p id="upstream-model-markup-error" role="alert" className="text-2xs text-danger-text">
            {errors.markup}
          </p>
        ) : null}
      </DirtyField>
    </div>
  );
}
