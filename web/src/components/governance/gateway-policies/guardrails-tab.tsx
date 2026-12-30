import { useEffect, useState } from "react";
import { ShieldOff } from "lucide-react";
import { toast } from "@/lib/notify";

import { CapabilityBadge, DirtyHint } from "./shared";
import { RawJsonEditor } from "@/components/governance/raw-json-editor";
import { PageToolbar, SectionCard } from "@/components/governance/panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableWrap, TD, TH, THead, TR } from "@/components/ui/table";
import { ACTION_ICONS } from "@/lib/icons";
import {
  guardrailConfigShapeProblem,
  parseJsonDocument,
  type GuardConfig,
  type GuardrailConfig,
  type GuardrailsResponse,
} from "@/lib/policies";

type Phase = "request" | "response";

const BUILTINS = [
  { value: "ssn", label: "ssn 社会安全号" },
  { value: "creditCard", label: "creditCard 信用卡号" },
  { value: "phoneNumber", label: "phoneNumber 电话号码" },
  { value: "email", label: "email 邮箱" },
  { value: "caSin", label: "caSin 加拿大 SIN" },
];
const SCOPES = [
  { value: "systemPrompt", label: "systemPrompt" },
  { value: "messages", label: "messages" },
  { value: "toolInput", label: "toolInput" },
  { value: "toolOutput", label: "toolOutput" },
];
const REGEX_ACTIONS = ["mask", "reject", "audit"];
const WEBHOOK_ACTIONS = ["reject", "audit"];

function newRegexGuard(): GuardConfig {
  return {
    kind: "regex",
    action: "mask",
    rules: [{ pattern: "", builtin: "ssn" }],
    scope: ["messages"],
    rejection_status: 0,
    rejection_body: "",
    webhook_target: "",
    failure_mode: "failClosed",
  };
}

function newWebhookGuard(): GuardConfig {
  return {
    kind: "webhook",
    action: "reject",
    rules: [],
    scope: [],
    rejection_status: 0,
    rejection_body: "",
    webhook_target: "",
    failure_mode: "failClosed",
  };
}

/**
 * 网关策略·护栏 Tab：streaming + request/response 护栏列表（regex|webhook）。
 * 表单/原始 JSON 只改草稿；校验与保存统一走页级动作条，保存后自动下发。
 */
/** 护栏空卡：与其它页签的空状态同骨架（图标 + 标题 + 说明），不用裸段落。 */
function emptyGuardCard(phase: Phase, description: string) {
  return (
    <Empty
      icon={ShieldOff}
      title={`尚未配置${phase === "request" ? "请求" : "响应"}护栏`}
      description={description}
      className="gap-2 py-6"
    />
  );
}

export function GuardrailsTab({
  data,
  draft,
  onDraftChange,
  canWrite,
  dirtyCount,
  onUnappliedDirtyChange,
}: {
  data: GuardrailsResponse;
  draft: GuardrailConfig | null;
  onDraftChange: (draft: GuardrailConfig | null) => void;
  canWrite: boolean;
  dirtyCount: number;
  /** 原始 JSON 有尚未应用的文本时上报页级脏守卫。 */
  onUnappliedDirtyChange?: (dirty: boolean) => void;
}) {
  const [rawOpen, setRawOpen] = useState(false);
  const [rawText, setRawText] = useState("");
  const [rawError, setRawError] = useState<string | undefined>(undefined);

  const config = data.config;
  const caps = data.capabilities;
  const editing = draft !== null;
  const rawDirty = rawOpen && rawText !== JSON.stringify(draft ?? config, null, 2);
  useEffect(() => {
    onUnappliedDirtyChange?.(rawDirty);
  }, [rawDirty, onUnappliedDirtyChange]);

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

  const update = (mutate: (current: GuardrailConfig) => void) => {
    if (draft === null) return;
    const next = structuredClone(draft);
    mutate(next);
    onDraftChange(next);
  };

  const updateGuard = (phase: Phase, index: number, mutate: (guard: GuardConfig) => void) => {
    update((next) => {
      const guard = next[phase][index];
      if (guard !== undefined) mutate(guard);
    });
  };

  const setGuardKind = (phase: Phase, index: number, kind: "regex" | "webhook") => {
    update((next) => {
      const guard = next[phase][index];
      if (guard === undefined) return;
      if (kind === "webhook") {
        guard.kind = "webhook";
        guard.action = guard.action === "mask" ? "reject" : guard.action;
        guard.rules = [];
        guard.scope = [];
      } else {
        guard.kind = "regex";
        guard.action = guard.action === "length" ? "mask" : guard.action;
        if (!guard.rules || guard.rules.length === 0) {
          guard.rules = [{ pattern: "", builtin: "ssn" }];
        }
      }
    });
  };

  const applyRaw = () => {
    try {
      const parsed = parseJsonDocument<GuardrailConfig>(rawText);
      const shapeProblem = guardrailConfigShapeProblem(parsed);
      if (shapeProblem !== null) throw new Error(shapeProblem);
      setRawError(undefined);
      onDraftChange(parsed);
      setRawOpen(false);
      toast.success("JSON 已应用到草稿", { description: "确认无误后用页级动作条校验/保存" });
    } catch (error) {
      setRawError((error as Error).message);
    }
  };

  const renderGuardEditor = (phase: Phase, guard: GuardConfig, index: number) => {
    const actions = guard.kind === "webhook" ? WEBHOOK_ACTIONS : REGEX_ACTIONS;
    // 响应文档里 rules/scope 可省略（后端按默认值补齐）；编辑器一律按空数组处理。
    const rules = guard.rules ?? [];
    const scopes = guard.scope ?? [];
    // 票 201：Select 与组头不落单个 DOM 节点，按 phase+index 给稳定 id 补关联
    // （规范 12：label 经 htmlFor 或 aria-labelledby 关联）。
    const failureModeId = "guard-" + phase + "-" + index + "-failure-mode";
    const rulesLabelId = "guard-" + phase + "-" + index + "-rules-label";
    return (
      <div key={phase + "-" + index} className="space-y-2 rounded-md border border-border p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={guard.kind === "webhook" ? "info" : "neutral"}>
            {phase === "request" ? "request" : "response"}[{index}]
          </Badge>
          <span className="text-2xs text-faint">护栏类型</span>
          <Select
            value={guard.kind}
            onValueChange={(value) => setGuardKind(phase, index, value as "regex" | "webhook")}
          >
            <SelectTrigger aria-label="护栏类型" size="sm" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="regex">regex 正则</SelectItem>
              <SelectItem value="webhook">webhook</SelectItem>
            </SelectContent>
          </Select>
          <span className="text-2xs text-faint">处理动作</span>
          <Select
            value={guard.action}
            onValueChange={(value) =>
              updateGuard(phase, index, (item) => {
                item.action = value;
              })
            }
          >
            <SelectTrigger aria-label="处理动作" size="sm" className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {actions.map((action) => (
                <SelectItem key={action} value={action}>
                  {action}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={() =>
              update((next) => {
                next[phase].splice(index, 1);
              })
            }
          >
            删除护栏
          </Button>
        </div>

        {guard.kind === "webhook" ? (
          <div className="grid gap-2 md:grid-cols-2">
            {/* 票 201：标签与控件走表单原语（规范 4.1 / 12 / 7.9），间距归 Field 档位；
                单个 Input 子控件由原语自动注入 id，补上原先缺失的标签关联。 */}
            <Field label="审核服务 host（不能带路径）">
              <Input
                value={guard.webhook_target}
                placeholder="https://audit.example"
                onChange={(event) =>
                  updateGuard(phase, index, (item) => {
                    item.webhook_target = event.target.value;
                  })
                }
              />
            </Field>
            <Field label="失败模式" htmlFor={failureModeId}>
              <Select
                value={guard.failure_mode}
                onValueChange={(value) =>
                  updateGuard(phase, index, (item) => {
                    item.failure_mode = value as "failClosed" | "failOpen";
                  })
                }
              >
                <SelectTrigger id={failureModeId}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="failClosed">failClosed 审核失败即拒绝</SelectItem>
                  <SelectItem value="failOpen">failOpen 审核失败放行</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <p className="text-2xs text-faint sm:col-span-2">
              webhook 固定检查 systemPrompt + messages，不支持 scope；target 只接受 host。
            </p>
          </div>
        ) : (
          <>
            {/* 票 201：「规则」是带动作按钮的组头，不是字段标签（同角色抽屉的权限组头），
                走组标题 + role=group/aria-labelledby（规范 12 的关联要求），间距归 Field
                档位；组内行距保持紧凑，不属标签与控件的间距。 */}
            <Field>
              <div className="flex items-center justify-between">
                <h3 id={rulesLabelId} className="text-sm font-semibold text-title">
                  规则（内置敏感信息或自定义正则）
                </h3>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    updateGuard(phase, index, (item) => {
                      item.rules = [...(item.rules ?? []), { pattern: "", builtin: "ssn" }];
                    })
                  }
                >
                  添加规则
                </Button>
              </div>
              <div role="group" aria-labelledby={rulesLabelId} className="space-y-1.5">
                {rules.length === 0 && (
                  <p className="text-2xs text-danger-text">regex 护栏至少需要一条规则。</p>
                )}
                {rules.map((rule, ruleIndex) => {
                  const builtinMode = Boolean(rule.builtin);
                  return (
                    <div key={ruleIndex} className="flex flex-wrap items-center gap-1.5">
                      <span className="text-2xs text-faint">匹配方式</span>
                      <Select
                        value={builtinMode ? "builtin" : "pattern"}
                        onValueChange={(value) =>
                          updateGuard(phase, index, (item) => {
                            const next = [...(item.rules ?? [])];
                            next[ruleIndex] =
                              value === "builtin"
                                ? { pattern: "", builtin: "ssn" }
                                : { pattern: "", builtin: "" };
                            item.rules = next;
                          })
                        }
                      >
                        <SelectTrigger aria-label="匹配方式" size="sm" className="w-32">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="builtin">内置敏感信息</SelectItem>
                          <SelectItem value="pattern">自定义正则</SelectItem>
                        </SelectContent>
                      </Select>
                      {builtinMode ? (
                        <>
                        <span className="text-2xs text-faint">内置项</span>
                        <Select
                          value={rule.builtin}
                          onValueChange={(value) =>
                            updateGuard(phase, index, (item) => {
                              const next = [...(item.rules ?? [])];
                              next[ruleIndex] = { pattern: "", builtin: value };
                              item.rules = next;
                            })
                          }
                        >
                          <SelectTrigger aria-label="内置敏感信息类型" size="sm" className="w-56">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {BUILTINS.map((builtin) => (
                              <SelectItem key={builtin.value} value={builtin.value}>
                                {builtin.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        </>
                      ) : (
                        <>
                          <label className="flex items-center gap-1.5 text-2xs text-faint">
                            <span className="shrink-0">正则</span>
                            <Input
                              aria-label="自定义正则表达式"
                              value={rule.pattern}
                              placeholder="secret-[0-9]+"
                              className="max-w-xs font-mono text-xs"
                              onChange={(event) =>
                                updateGuard(phase, index, (item) => {
                                  const next = [...(item.rules ?? [])];
                                  next[ruleIndex] = { pattern: event.target.value, builtin: "" };
                                  item.rules = next;
                                })
                              }
                            />
                          </label>
                        </>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          updateGuard(phase, index, (item) => {
                            item.rules = (item.rules ?? []).filter((_, at) => at !== ruleIndex);
                          })
                        }
                      >
                        移除
                      </Button>
                    </div>
                  );
                })}
              </div>
            </Field>
            {/* 票 201：scope 是勾选组的字段标签——子元素用 Fragment（组控件不落单个
                DOM 节点），原语不给唯一子控件注入 id，改挂 role=group + aria-labelledby
                的组关联（规范 12），间距归 Field 档位。 */}
            <Field label="检查范围 scope">
              <>
                <div className="flex flex-wrap gap-3">
                  {SCOPES.map((scope) => {
                    const checked = scopes.includes(scope.value);
                    return (
                      <label
                        key={scope.value}
                        className="flex items-center gap-1.5 text-2xs text-body"
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(value) =>
                            updateGuard(phase, index, (item) => {
                              const currentScope = item.scope ?? [];
                              item.scope =
                                value === true
                                  ? [...currentScope, scope.value]
                                  : currentScope.filter((entry) => entry !== scope.value);
                            })
                          }
                        />
                        <span className="font-mono">{scope.label}</span>
                      </label>
                    );
                  })}
                </div>
              </>
            </Field>
          </>
        )}

        <div className="grid gap-2 md:grid-cols-2">
          <Field label="拒绝状态码（可选，4xx/5xx）">
            <Input
              value={guard.rejection_status === 0 ? "" : String(guard.rejection_status)}
              inputMode="numeric"
              placeholder="403"
              onChange={(event) => {
                const raw = event.target.value.trim();
                if (raw === "") {
                  updateGuard(phase, index, (item) => {
                    item.rejection_status = 0;
                  });
                  return;
                }
                if (!/^[0-9]+$/.test(raw)) return;
                const parsed = Number(raw);
                if (!Number.isSafeInteger(parsed)) return;
                updateGuard(phase, index, (item) => {
                  item.rejection_status = parsed;
                });
              }}
            />
          </Field>
          <Field label="拒绝响应体（可选）">
            <Input
              value={guard.rejection_body}
              placeholder="blocked by policy"
              onChange={(event) =>
                updateGuard(phase, index, (item) => {
                  item.rejection_body = event.target.value;
                })
              }
            />
          </Field>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3">
      <PageToolbar>
        <span className="text-2sm text-faint">
          护栏支持 regex（内置敏感信息 + 自定义正则）与 webhook 审核的安全子集；保存后自动走 apply
          流程，不支持的能力由后端显式拒绝。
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
          description="整份护栏文档；「应用 JSON 更改」先写回草稿，再由页级动作条校验与保存。"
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
            title="流式检查"
            description="streaming 开关；支持 Disabled / Enabled。"
            actions={<CapabilityBadge capability={caps.regex} />}
          >
            <div className="flex items-center gap-2">
              <Switch
                aria-label="流式响应也做护栏检查"
                checked={draft.streaming === "Enabled"}
                onCheckedChange={(checked) =>
                  update((next) => {
                    next.streaming = checked ? "Enabled" : "Disabled";
                  })
                }
                disabled={!caps.regex.supported}
              />
              <span className="text-2xs text-body">
                {draft.streaming === "Enabled" ? "流式响应也做护栏检查" : "仅检查完整消息"}
              </span>
            </div>
          </SectionCard>

          {(["request", "response"] as Phase[]).map((phase) => (
            <SectionCard
              key={phase}
              title={phase === "request" ? "请求护栏 request" : "响应护栏 response"}
              description={
                phase === "request"
                  ? "在发往模型前检查；scope 决定检查哪些对话字段。"
                  : "在返回客户端前检查；webhook 审核同样可用。"
              }
              actions={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    update((next) => {
                      next[phase].push(newRegexGuard());
                    })
                  }
                >
                  添加护栏
                </Button>
              }
            >
              {draft[phase].length === 0 ? (
                emptyGuardCard(
                  phase,
                  "点「添加护栏」新增 regex 审核，或「添加 webhook 审核」。",
                )
              ) : (
                <div className="space-y-2">
                  {draft[phase].map((guard, index) => renderGuardEditor(phase, guard, index))}
                </div>
              )}
              <div className="mt-2 flex gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    update((next) => {
                      next[phase].push(newWebhookGuard());
                    })
                  }
                >
                  添加 webhook 审核
                </Button>
              </div>
            </SectionCard>
          ))}
        </>
      ) : (
        <>
          <div className="grid gap-3 lg:grid-cols-2">
            {(["request", "response"] as Phase[]).map((phase) => (
              <SectionCard
                key={phase}
                title={phase === "request" ? "请求护栏 request" : "响应护栏 response"}
                description={phase === "request" ? "发往模型前检查" : "返回客户端前检查"}
                actions={<Badge tone="info">{config[phase].length} 条</Badge>}
              >
                {config[phase].length === 0 ? (
                  emptyGuardCard(phase, "点击「编辑」后添加 regex 或 webhook 审核。")
                ) : (
                  <div className="space-y-2">
                    {config[phase].map((guard, index) => (
                      <div key={index} className="rounded-md border border-border p-2 text-2xs">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-body">{guard.kind}</span>
                          <Badge tone="neutral">{guard.action}</Badge>
                          {guard.kind === "webhook" && (
                            <Badge tone="info">{guard.failure_mode}</Badge>
                          )}
                          {guard.rejection_status !== 0 && (
                            <Badge tone="warning">reject {guard.rejection_status}</Badge>
                          )}
                        </div>
                        <div className="mt-1 text-faint">
                          {guard.kind === "webhook"
                            ? guard.webhook_target || "未填写审核地址"
                            : (guard.rules ?? [])
                                .map((rule) => rule.builtin || rule.pattern)
                                .join("、") || "无规则"}
                        </div>
                        {guard.kind === "regex" && (guard.scope ?? []).length > 0 && (
                          <div className="mt-0.5 font-mono text-2xs text-faint">
                            scope: {(guard.scope ?? []).join(", ")}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </SectionCard>
            ))}
            <SectionCard
              title="流式检查"
              description="streaming 开关"
              actions={<CapabilityBadge capability={caps.regex} />}
            >
              <p className="text-2xs text-body">
                {config.streaming === "Enabled" ? "已启用流式检查" : "未启用（仅检查完整消息）"}
              </p>
            </SectionCard>
          </div>

          <SectionCard
            title={`能力矩阵 · ${data.adapter}`}
            description="基座网关声明；不支持项在表单中已禁用，后端也会 422 拒绝。"
            actions={<CapabilityBadge capability={caps.webhook} />}
          >
            <TableWrap className="rounded-md border border-border">
              <Table>
                <THead>
                  <tr>
                    <TH>能力键</TH>
                    <TH>支持</TH>
                    <TH>起始版本</TH>
                    <TH>已验证</TH>
                    <TH>说明</TH>
                  </tr>
                </THead>
                <tbody>
                  {data.items.map((item) => (
                    <TR key={item.key}>
                      <TD className="font-mono text-2xs">{item.key}</TD>
                      <TD>
                        {item.supported ? (
                          <Badge tone="success">支持</Badge>
                        ) : (
                          <Badge tone="neutral">不支持</Badge>
                        )}
                      </TD>
                      <TD className="tnum text-2xs">{item.since_version || "-"}</TD>
                      <TD>
                        {item.verified ? (
                          <Badge tone="success">已验证</Badge>
                        ) : (
                          <Badge tone="neutral">未验证</Badge>
                        )}
                      </TD>
                      <TD className="text-2xs text-body">{item.note}</TD>
                    </TR>
                  ))}
                </tbody>
              </Table>
            </TableWrap>
            <p className="mt-2 text-2xs text-faint">{data.note}</p>
          </SectionCard>
        </>
      )}
    </div>
  );
}
