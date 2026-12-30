import { useEffect, useRef, useState } from "react";
import { toast } from "@/lib/notify";

import { CapabilityBadge, Chips, DirtyHint, Fact, Field } from "./shared";
import {
  BACKOFF_OPTIONS,
  DEFAULT_HEALTH_EXPRESSION,
  DEFAULT_RETRY_CODES,
  HEALTH_EXPRESSION_PRESETS,
  policyDraftProblem,
} from "./helpers";
import { RawJsonEditor } from "@/components/governance/raw-json-editor";
import { PageToolbar, SectionCard } from "@/components/governance/panel";
import { StatusBadge } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { TransformsDocumentEditor } from "@/components/transforms/transforms-editor";
import { ACTION_ICONS } from "@/lib/icons";
import {
  linesToList,
  listToLines,
  parseJsonDocument,
  policyConfigShapeProblem,
  type PolicyConfig,
  type PoliciesResponse,
} from "@/lib/policies";
import {
  TRANSFORM_SECTIONS,
  documentFromRules,
  rulesFromDocument,
} from "@/lib/transforms/document";

/** 全局改写规则的只读摘要：按段报条数，直通文本单独点名，未配置的段不出现。 */
function describeGlobalRules(raw: PolicyConfig["transformations"]["global_rules"]): string {
  const document = documentFromRules(raw);
  const parts = TRANSFORM_SECTIONS.filter((meta) => document[meta.section].length > 0).map(
    (meta) => meta.title + " " + String(document[meta.section].length) + " 条",
  );
  if (String(document.request_body_raw ?? "").trim() !== "") parts.push("请求体原始改写直通");
  if (String(document.response_body_raw ?? "").trim() !== "") parts.push("响应体原始改写直通");
  return parts.length > 0 ? parts.join("，") : "未配置（不下发 llm.policies.transformations）";
}

/**
 * 全局改写规则的受控容器：空白占位行只存在本地 document，写回草稿前过滤（票 124）。
 * 未配置时先给入口按钮；编辑器打开后即使清空也保持可用，直到重新进入编辑态。
 * 票 211：level="global" 让段级二选一的直通入口按全局层级行事；保存期预检失败的原因
 * 显示在段卡上（不只留在通知里）。
 */
function GlobalRulesField({
  value,
  disabled,
  applyErrors,
  onUnappliedChange,
  onChange,
}: {
  value: PolicyConfig["transformations"]["global_rules"];
  disabled: boolean;
  applyErrors?: readonly string[];
  onUnappliedChange?: (dirty: boolean) => void;
  onChange: (next: PolicyConfig["transformations"]["global_rules"]) => void;
}) {
  const [document, setDocument] = useState(() => documentFromRules(value));
  const [open, setOpen] = useState(value !== null);

  if (!open) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-2xs text-faint">
          尚未配置：不下发
          llm.policies.transformations。上游模型级改写表达不了的条件规则、响应体规则放在这里。
        </span>
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          title={
            disabled ? "基座网关不支持改写策略，不能配置全局改写规则" : "打开编辑器，填行后才下发"
          }
          onClick={() => {
            setDocument(documentFromRules(null));
            setOpen(true);
          }}
        >
          <ACTION_ICONS.add className="h-3.5 w-3.5" /> 添加全局改写规则
        </Button>
      </div>
    );
  }

  return (
    <TransformsDocumentEditor
      value={document}
      disabled={disabled}
      level="global"
      applyErrors={applyErrors}
      onUnappliedChange={onUnappliedChange}
      onChange={(next) => {
        setDocument(next);
        onChange(rulesFromDocument(next));
      }}
    />
  );
}

/** codes 自由输入：支持逗号/空格分隔与 a-b 区间；输入过程中保留原文不抖动。 */
function RetryCodesField({
  id,
  codes,
  onChange,
  disabled,
}: {
  id: string;
  codes: readonly string[];
  onChange: (codes: string[]) => void;
  disabled?: boolean;
}) {
  const normalized = codes.join(", ");
  const [text, setText] = useState(normalized);
  const synced = useRef(normalized);
  useEffect(() => {
    if (normalized !== synced.current) {
      synced.current = normalized;
      setText(normalized);
    }
  }, [normalized]);
  return (
    <Input
      id={id}
      placeholder="429, 500-504"
      className="font-mono text-xs"
      value={text}
      onChange={(event) => {
        const raw = event.target.value;
        setText(raw);
        const next = raw
          .split(/[,，\s]+/)
          .map((token) => token.trim())
          .filter((token) => token.length > 0);
        synced.current = next.join(", ");
        onChange(next);
      }}
      disabled={disabled}
    />
  );
}

/**
 * 网关策略·流量策略 Tab：表单/原始 JSON 都只改草稿；校验与保存统一走页级动作条
 * （validate → 保存 → 等基座网关确认 → 配置版本留档）。
 */

export function PoliciesTab({
  data,
  draft,
  onDraftChange,
  canWrite,
  dirtyCount,
  saveErrorLines = [],
  onUnappliedDirtyChange,
}: {
  data: PoliciesResponse;
  draft: PolicyConfig | null;
  onDraftChange: (draft: PolicyConfig | null) => void;
  canWrite: boolean;
  dirtyCount: number;
  /** 页级保存（预检/下发）失败的原因行：进全局改写规则段卡，不只留在通知里（票 211）。 */
  saveErrorLines?: readonly string[];
  /** 原始 JSON 或改写 JSON 有尚未落回草稿的文本时上报页级脏守卫。 */
  onUnappliedDirtyChange?: (dirty: boolean) => void;
}) {
  const [rawOpen, setRawOpen] = useState(false);
  const [rawText, setRawText] = useState("");
  const [rawError, setRawError] = useState<string | undefined>(undefined);
  const [transformsUnapplied, setTransformsUnapplied] = useState(false);

  const config = data.config;
  const caps = data.capabilities;
  const editing = draft !== null;
  const retryCardProblem = policyDraftProblem(draft);
  const rawDirty = rawOpen && rawText !== JSON.stringify(draft ?? config, null, 2);
  useEffect(() => {
    onUnappliedDirtyChange?.(rawDirty || transformsUnapplied);
  }, [rawDirty, transformsUnapplied, onUnappliedDirtyChange]);

  const startEdit = () => {
    onDraftChange(structuredClone(config));
    setRawError(undefined);
  };

  const startRaw = () => {
    setRawText(JSON.stringify(draft ?? config, null, 2));
    setRawError(undefined);
    setRawOpen(true);
  };

  const cancel = () => {
    onDraftChange(null);
    setRawOpen(false);
    setRawError(undefined);
  };

  const update = (mutate: (current: PolicyConfig) => void) => {
    if (draft === null) return;
    const next = structuredClone(draft);
    mutate(next);
    onDraftChange(next);
  };

  const applyRaw = () => {
    try {
      const parsed = parseJsonDocument<PolicyConfig>(rawText);
      const shapeProblem = policyConfigShapeProblem(parsed);
      if (shapeProblem !== null) throw new Error(shapeProblem);
      setRawError(undefined);
      onDraftChange(parsed);
      setRawOpen(false);
      toast.success("JSON 已应用到草稿", { description: "确认无误后用页级动作条校验/保存" });
    } catch (error) {
      setRawError((error as Error).message);
    }
  };

  return (
    <div className="space-y-3">
      <PageToolbar>
        <span className="text-2sm text-faint">
          策略在这里编辑并落库；页级「保存」= 写配置 + 渲染校验 + 自动下发 + 配置版本留档。
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          {!editing && canWrite ? (
            <>
              <Button variant="secondary" size="sm" onClick={startRaw}>
                <ACTION_ICONS.rawJson className="h-3.5 w-3.5" /> 原始 JSON
              </Button>
              <Button variant="primary" size="sm" onClick={startEdit}>
                <ACTION_ICONS.edit className="h-3.5 w-3.5" /> 编辑
              </Button>
            </>
          ) : editing ? (
            <Button variant="ghost" size="sm" onClick={cancel}>
              取消
            </Button>
          ) : null}
        </div>
      </PageToolbar>

      <DirtyHint count={dirtyCount} />

      {rawOpen ? (
        <SectionCard
          title="原始 JSON 高级编辑"
          description="整份策略文档；「应用 JSON 更改」先写回草稿，再由页级动作条校验与保存。"
          actions={
            <Button
              variant="primary"
              size="sm"
              onClick={applyRaw}
              disabled={rawError !== undefined}
            >
              应用 JSON 更改
            </Button>
          }
        >
          <RawJsonEditor
            value={rawText}
            onChange={(next) => {
              setRawText(next);
              if (rawError !== undefined) setRawError(undefined);
            }}
            error={rawError}
          />
        </SectionCard>
      ) : editing && draft !== null ? (
        <>
          <SectionCard
            title="跨域 CORS"
            description={data.notes.cors}
            actions={<CapabilityBadge capability={caps.cors} />}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <Field label="启用基座网关 CORS（llm.policies.cors）">
                  <Switch
                    checked={draft.cors.enabled}
                    onCheckedChange={(checked) =>
                      update((next) => {
                        next.cors.enabled = checked;
                      })
                    }
                    disabled={!caps.cors.supported}
                  />
                </Field>
                <Field label="允许携带凭证">
                  <Switch
                    checked={draft.cors.allow_credentials}
                    onCheckedChange={(checked) =>
                      update((next) => {
                        next.cors.allow_credentials = checked;
                      })
                    }
                    disabled={!caps.cors.supported || !draft.cors.enabled}
                  />
                </Field>
              </div>
              <Field label="允许来源（每行一个）">
                <Textarea
                  value={listToLines(draft.cors.allow_origins)}
                  onChange={(event) =>
                    update((next) => {
                      next.cors.allow_origins = linesToList(event.target.value);
                    })
                  }
                  className="min-h-18 font-mono text-xs"
                  disabled={!caps.cors.supported || !draft.cors.enabled}
                />
              </Field>
              <Field label="暴露响应头（每行一个）">
                <Textarea
                  value={listToLines(draft.cors.expose_headers)}
                  onChange={(event) =>
                    update((next) => {
                      next.cors.expose_headers = linesToList(event.target.value);
                    })
                  }
                  className="min-h-14 font-mono text-xs"
                  disabled={!caps.cors.supported || !draft.cors.enabled}
                />
              </Field>
              <Field label="预检缓存 maxAge（秒，留空不渲染）">
                <Input
                  value={draft.cors.max_age ?? ""}
                  inputMode="numeric"
                  onChange={(event) =>
                    update((next) => {
                      // 非数字不落库：避免 NaN 进入受控 value（React 会告警并显示 NaN）。
                      const parsed = Number(event.target.value);
                      next.cors.max_age =
                        event.target.value === ""
                          ? null
                          : Number.isFinite(parsed)
                            ? parsed
                            : next.cors.max_age;
                    })
                  }
                  disabled={!caps.cors.supported || !draft.cors.enabled}
                />
              </Field>
            </div>
          </SectionCard>

          <SectionCard
            title="密钥鉴权"
            description={data.notes.api_key}
            actions={<CapabilityBadge capability={caps.api_key} />}
          >
            <div className="flex flex-wrap items-end gap-4">
              <Field label="启用连接密钥校验">
                <Switch
                  checked={draft.api_key.enabled}
                  onCheckedChange={(checked) =>
                    update((next) => {
                      next.api_key.enabled = checked;
                    })
                  }
                  disabled={!caps.api_key.supported}
                />
              </Field>
              <Field label="模式（仅支持 strict）" htmlFor="policy-api-key-mode">
                <Select
                  value={draft.api_key.mode}
                  onValueChange={(value) =>
                    update((next) => {
                      next.api_key.mode = value as "strict";
                    })
                  }
                  disabled={!caps.api_key.supported}
                >
                  <SelectTrigger id="policy-api-key-mode" className="w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="strict">strict</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <p className="text-2xs text-faint">关闭后基座网关匿名放行；台账里的密钥不会删除。</p>
            </div>
          </SectionCard>

          <SectionCard
            title="本地限流"
            description={data.notes.rate_limit}
            actions={<CapabilityBadge capability={caps.local_rate_limit} />}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="每分钟请求数（留空 = 不渲染）">
                <Input
                  value={draft.local_rate_limit.requests_per_minute ?? ""}
                  inputMode="numeric"
                  onChange={(event) =>
                    update((next) => {
                      const parsed = Number(event.target.value);
                      next.local_rate_limit.requests_per_minute =
                        event.target.value === ""
                          ? null
                          : Number.isFinite(parsed)
                            ? parsed
                            : next.local_rate_limit.requests_per_minute;
                    })
                  }
                  disabled={!caps.local_rate_limit.supported}
                />
              </Field>
              <Field label="每分钟词元数（留空 = 不渲染）">
                <Input
                  value={draft.local_rate_limit.tokens_per_minute ?? ""}
                  inputMode="numeric"
                  onChange={(event) =>
                    update((next) => {
                      const parsed = Number(event.target.value);
                      next.local_rate_limit.tokens_per_minute =
                        event.target.value === ""
                          ? null
                          : Number.isFinite(parsed)
                            ? parsed
                            : next.local_rate_limit.tokens_per_minute;
                    })
                  }
                  disabled={!caps.local_rate_limit.supported}
                />
              </Field>
            </div>
          </SectionCard>

          <SectionCard
            title="超时"
            description={data.notes.timeout}
            actions={<CapabilityBadge capability={caps.timeout} />}
          >
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="请求超时 requestTimeout">
                <Input
                  value={draft.timeout.request_timeout}
                  placeholder="60s"
                  onChange={(event) =>
                    update((next) => {
                      next.timeout.request_timeout = event.target.value;
                    })
                  }
                  disabled={!caps.timeout.supported}
                />
              </Field>
              <Field label="后端超时 backendRequestTimeout">
                <Input
                  value={draft.timeout.backend_request_timeout}
                  placeholder="55s"
                  onChange={(event) =>
                    update((next) => {
                      next.timeout.backend_request_timeout = event.target.value;
                    })
                  }
                  disabled={!caps.timeout.supported}
                />
              </Field>
              <Field label="空闲超时 responseIdleTimeout">
                <Input
                  value={draft.timeout.response_idle_timeout}
                  placeholder="30s"
                  onChange={(event) =>
                    update((next) => {
                      next.timeout.response_idle_timeout = event.target.value;
                    })
                  }
                  disabled={!caps.timeout.supported}
                />
              </Field>
            </div>
          </SectionCard>

          <SectionCard
            title="默认改写动作"
            description={data.notes.transformations}
            actions={<CapabilityBadge capability={caps.transformations} />}
          >
            <div className="grid gap-3 lg:grid-cols-2">
              <Field label="默认删除响应头（每行一个）">
                <Textarea
                  value={listToLines(draft.transformations.default_response_header_deletes)}
                  onChange={(event) =>
                    update((next) => {
                      next.transformations.default_response_header_deletes = linesToList(
                        event.target.value,
                      );
                    })
                  }
                  className="min-h-18 font-mono text-xs"
                  disabled={!caps.transformations.supported}
                />
              </Field>
              <Field label="受保护请求头（每行一个）">
                <Textarea
                  value={listToLines(draft.transformations.protected_request_headers)}
                  onChange={(event) =>
                    update((next) => {
                      next.transformations.protected_request_headers = linesToList(
                        event.target.value,
                      );
                    })
                  }
                  className="min-h-18 font-mono text-xs"
                  disabled={!caps.transformations.supported}
                />
              </Field>
            </div>
          </SectionCard>

          <SectionCard
            title="全局改写规则"
            description="作用于全部模型（llm.policies.transformations）。条件规则与非条件规则只能二选一；动作只能落在顶层或对象字段，数组下标只能放进条件字段（如 messages.0.role）；响应体规则只对非流式请求生效。"
            actions={<CapabilityBadge capability={caps.transformations} />}
          >
            <GlobalRulesField
              value={draft.transformations.global_rules}
              disabled={!caps.transformations.supported}
              applyErrors={saveErrorLines}
              onUnappliedChange={setTransformsUnapplied}
              onChange={(next) =>
                update((current) => {
                  current.transformations.global_rules = next;
                })
              }
            />
          </SectionCard>

          <SectionCard
            title="请求内重试与健康驱逐"
            description={data.notes.retry}
            actions={<CapabilityBadge capability={caps.retry} />}
          >
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Field
                  label="启用请求内重试（默认关 = 当前行为）"
                  hint="渲染为顶层 policies[] 的 route 级 retry（target internal/llm:request），不写入 llm.policies。"
                >
                  <Switch
                    checked={draft.retry !== null}
                    onCheckedChange={(checked) =>
                      update((next) => {
                        next.retry = checked
                          ? {
                              attempts: 2,
                              backoff: "200ms",
                              codes: [...DEFAULT_RETRY_CODES],
                              precondition: "",
                              condition: "",
                            }
                          : null;
                      })
                    }
                    disabled={!caps.retry.supported}
                  />
                </Field>
                <Field
                  label="启用健康标记与驱逐（llm.models[].health）"
                  hint="只配表达式不会驱逐主层：必须同时填连续失败次数（至少 1）。"
                >
                  <Switch
                    checked={draft.health !== null}
                    onCheckedChange={(checked) =>
                      update((next) => {
                        next.health = checked
                          ? {
                              unhealthy_expression: DEFAULT_HEALTH_EXPRESSION,
                              consecutive_failures: 1,
                              duration: "",
                              restore_health: 0,
                            }
                          : null;
                      })
                    }
                    disabled={!caps.health.supported}
                  />
                </Field>
              </div>

              {draft.retry !== null && (
                <div className="grid gap-3 md:grid-cols-2">
                  <Field
                    label="attempts（首次之后的尝试次数，1-10）"
                    hint="填 2 即最多 3 次上游尝试；跨层切换发生在驱逐标记后的下一次尝试。"
                    required
                  >
                    <Input
                      inputMode="numeric"
                      value={draft.retry.attempts}
                      onChange={(event) =>
                        update((next) => {
                          if (next.retry === null) return;
                          const parsed = Number(event.target.value);
                          next.retry.attempts =
                            event.target.value === ""
                              ? next.retry.attempts
                              : Number.isFinite(parsed)
                                ? parsed
                                : next.retry.attempts;
                        })
                      }
                      disabled={!caps.retry.supported}
                    />
                  </Field>
                  <Field label="backoff（重试间隔）" htmlFor="policy-retry-backoff">
                    <Select
                      value={
                        BACKOFF_OPTIONS.includes(
                          draft.retry.backoff as (typeof BACKOFF_OPTIONS)[number],
                        )
                          ? draft.retry.backoff
                          : "custom"
                      }
                      onValueChange={(value) =>
                        update((next) => {
                          if (next.retry === null || value === "custom") return;
                          next.retry.backoff = value;
                        })
                      }
                      disabled={!caps.retry.supported}
                    >
                      <SelectTrigger id="policy-retry-backoff" className="w-40">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {BACKOFF_OPTIONS.map((option) => (
                          <SelectItem key={option} value={option}>
                            {option}
                          </SelectItem>
                        ))}
                        <SelectItem value="custom">自定义…</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field label="退避时长自定义（覆盖下拉值）" hint="时长写法，如 150ms / 3s">
                    <Input
                      value={draft.retry.backoff}
                      onChange={(event) =>
                        update((next) => {
                          if (next.retry === null) return;
                          next.retry.backoff = event.target.value;
                        })
                      }
                      disabled={!caps.retry.supported}
                    />
                  </Field>
                </div>
              )}

              {draft.retry !== null && (
                <Field
                  label="重试状态码（400-599，支持区间）"
                  hint="逗号或空格分隔，可写区间：429, 500-504。返回这些状态码时按上面的尝试次数重试；含 4xx 时必须同时启用健康组，否则不能保存（成对规则）。"
                  required
                  htmlFor="policy-retry-codes"
                >
                  <RetryCodesField
                    id="policy-retry-codes"
                    codes={draft.retry.codes ?? []}
                    disabled={!caps.retry.supported}
                    onChange={(codes) =>
                      update((next) => {
                        if (next.retry === null) return;
                        next.retry.codes = codes;
                      })
                    }
                  />
                </Field>
              )}

              {draft.health !== null && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field
                    label="unhealthy_expression（预设）"
                    hint="判定上游不健康的表达式。"
                    htmlFor="policy-health-expression"
                  >
                    <Select
                      value={
                        HEALTH_EXPRESSION_PRESETS.includes(
                          draft.health
                            .unhealthy_expression as (typeof HEALTH_EXPRESSION_PRESETS)[number],
                        )
                          ? draft.health.unhealthy_expression
                          : "custom"
                      }
                      onValueChange={(value) =>
                        update((next) => {
                          if (next.health === null || value === "custom") return;
                          next.health.unhealthy_expression = value;
                        })
                      }
                      disabled={!caps.health.supported}
                    >
                      <SelectTrigger id="policy-health-expression" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={DEFAULT_HEALTH_EXPRESSION}>
                          {DEFAULT_HEALTH_EXPRESSION}
                        </SelectItem>
                        <SelectItem value="response.code >= 500">
                          response.code &gt;= 500
                        </SelectItem>
                        <SelectItem value="response.code >= 400">
                          response.code &gt;= 400
                        </SelectItem>
                        <SelectItem value="custom">自定义…</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field label="表达式（可自定义 CEL）" required>
                    <Input
                      value={draft.health.unhealthy_expression}
                      onChange={(event) =>
                        update((next) => {
                          if (next.health === null) return;
                          next.health.unhealthy_expression = event.target.value;
                        })
                      }
                      disabled={!caps.health.supported}
                    />
                  </Field>
                  <Field
                    label="consecutive_failures（>=1）"
                    hint="连续失败几次后驱逐；只配表达式不会换组。"
                    required
                  >
                    <Input
                      inputMode="numeric"
                      value={draft.health.consecutive_failures}
                      onChange={(event) =>
                        update((next) => {
                          if (next.health === null) return;
                          const parsed = Number(event.target.value);
                          next.health.consecutive_failures =
                            event.target.value === ""
                              ? next.health.consecutive_failures
                              : Number.isFinite(parsed)
                                ? parsed
                                : next.health.consecutive_failures;
                        })
                      }
                      disabled={!caps.health.supported}
                    />
                  </Field>
                  <Field
                    label="驱逐时长与恢复阈值"
                    hint="驱逐时长（可空）与恢复阈值。"
                    htmlFor="policy-health-duration"
                  >
                    <div className="flex gap-1.5">
                      <Input
                        id="policy-health-duration"
                        placeholder="60s"
                        value={draft.health.duration}
                        onChange={(event) =>
                          update((next) => {
                            if (next.health === null) return;
                            next.health.duration = event.target.value;
                          })
                        }
                        disabled={!caps.health.supported}
                      />
                      <Input
                        aria-label="restore_health"
                        inputMode="numeric"
                        className="w-20"
                        value={draft.health.restore_health}
                        onChange={(event) =>
                          update((next) => {
                            if (next.health === null) return;
                            const parsed = Number(event.target.value);
                            next.health.restore_health =
                              event.target.value === ""
                                ? next.health.restore_health
                                : Number.isFinite(parsed)
                                  ? parsed
                                  : next.health.restore_health;
                          })
                        }
                        disabled={!caps.health.supported}
                      />
                    </div>
                  </Field>
                </div>
              )}

              {retryCardProblem !== null && (
                <p className="rounded-md border border-warning bg-warning-soft px-2.5 py-1.5 text-2xs text-warning-text">
                  无法保存：{retryCardProblem}
                </p>
              )}

              <ul className="space-y-0.5 text-2xs text-faint">
                <li>· 同层组内切换为 P2C 概率性，不保证切到指定目标。</li>
                <li>· 流式响应首字节之后中断不会切换目标，客户端会收到截断流。</li>
                <li>· 每次请求仍只记一条日志。</li>
              </ul>
            </div>
          </SectionCard>
        </>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          <SectionCard
            title="跨域 CORS"
            description={data.notes.cors}
            actions={<CapabilityBadge capability={caps.cors} />}
          >
            <div className="space-y-2">
              <Fact label="基座网关渲染">
                {config.cors.enabled ? (
                  <StatusBadge tone="success">已启用</StatusBadge>
                ) : (
                  <StatusBadge tone="neutral">未启用（不渲染）</StatusBadge>
                )}
              </Fact>
              <Fact label="允许来源">
                <Chips items={config.cors.allow_origins} />
              </Fact>
              <Fact label="允许凭证">{config.cors.allow_credentials ? "是" : "否"}</Fact>
            </div>
          </SectionCard>

          <SectionCard
            title="密钥鉴权"
            description={data.notes.api_key}
            actions={<CapabilityBadge capability={caps.api_key} />}
          >
            <div className="space-y-2">
              <Fact label="基座网关校验">
                {config.api_key.enabled ? (
                  <StatusBadge tone="success">启用 strict</StatusBadge>
                ) : (
                  <StatusBadge tone="warning">匿名放行</StatusBadge>
                )}
              </Fact>
              <Fact label="存储与失败响应">
                {data.effective.key_auth.storage}；{data.effective.key_auth.failure}
              </Fact>
            </div>
          </SectionCard>

          <SectionCard
            title="本地限流"
            description={data.notes.rate_limit}
            actions={<CapabilityBadge capability={caps.local_rate_limit} />}
          >
            <div className="space-y-2">
              <Fact label="每分钟请求数">
                <span className="tnum">
                  {config.local_rate_limit.requests_per_minute ?? "未设置"}
                </span>
              </Fact>
              <Fact label="每分钟词元数">
                <span className="tnum">
                  {config.local_rate_limit.tokens_per_minute ?? "未设置"}
                </span>
              </Fact>
              <Fact label="桶语义">{data.effective.local_rate_limit.semantics}</Fact>
            </div>
          </SectionCard>

          <SectionCard
            title="超时"
            description={data.notes.timeout}
            actions={<CapabilityBadge capability={caps.timeout} />}
          >
            {data.effective.timeout === null ? (
              <p className="text-2xs text-faint">未配置超时（AG 默认）。</p>
            ) : (
              <div className="space-y-2">
                <Fact label="请求超时">{data.effective.timeout.request_timeout || "-"}</Fact>
                <Fact label="后端请求超时">
                  {data.effective.timeout.backend_request_timeout || "-"}
                </Fact>
                <Fact label="响应空闲超时">
                  {data.effective.timeout.response_idle_timeout || "-"}
                </Fact>
              </div>
            )}
          </SectionCard>

          <SectionCard
            title="默认改写动作"
            description={data.notes.transformations}
            actions={<CapabilityBadge capability={caps.transformations} />}
          >
            <div className="space-y-2">
              <Fact label="默认删除响应头">
                <Chips items={config.transformations.default_response_header_deletes} />
              </Fact>
              <Fact label="受保护请求头">
                <Chips items={config.transformations.protected_request_headers} />
              </Fact>
              <Fact label="全局改写规则">
                <span className="font-mono">
                  {describeGlobalRules(config.transformations.global_rules)}
                </span>
              </Fact>
              <Fact label="允许改写的 body 路径">
                <span className="font-mono">
                  {data.effective.transforms_defaults.body_editable_paths}
                </span>
              </Fact>
            </div>
          </SectionCard>

          <SectionCard
            title="请求内重试与健康驱逐"
            description={data.notes.retry}
            actions={<CapabilityBadge capability={caps.retry} />}
          >
            {config.retry === null && config.health === null ? (
              <p className="text-2xs text-faint">
                未启用（默认关闭，保持当前行为：不重试、不做健康驱逐）。
              </p>
            ) : (
              <div className="space-y-2">
                <Fact label="请求内重试">
                  {config.retry === null
                    ? "未启用"
                    : "attempts " +
                      config.retry.attempts +
                      " · codes " +
                      (config.retry.codes ?? []).join("/") +
                      " · backoff " +
                      (config.retry.backoff || "-")}
                </Fact>
                <Fact label="健康标记与驱逐">
                  {config.health === null
                    ? "未启用"
                    : config.health.unhealthy_expression +
                      " · 连续 " +
                      config.health.consecutive_failures +
                      " 次 · duration " +
                      (config.health.duration || "-") +
                      " · restore " +
                      config.health.restore_health}
                </Fact>
                <ul className="space-y-0.5 text-2xs text-faint">
                  <li>· 同层组内切换为 P2C 概率性，不保证切到指定目标。</li>
                  <li>· 流式响应首字节之后中断不会切换目标，客户端会收到截断流。</li>
                  <li>· 每次请求仍只记一条日志。</li>
                </ul>
              </div>
            )}
          </SectionCard>

          <SectionCard title="配置规模" description="当前用户平台行数，仅供策略页参考。">
            <div className="grid grid-cols-2 gap-2 text-2xs text-body sm:grid-cols-4">
              <div>
                上游 <span className="tnum">{data.counts.upstreams}</span>
              </div>
              <div>
                公开模型 <span className="tnum">{data.counts.public_models}</span>
              </div>
              <div>
                活跃密钥 <span className="tnum">{data.counts.api_keys_active}</span>
              </div>
              <div>
                用户 <span className="tnum">{data.counts.users}</span>
              </div>
            </div>
          </SectionCard>
        </div>
      )}
    </div>
  );
}
