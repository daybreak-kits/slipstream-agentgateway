import { cloneElement, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { ChevronDown, Info } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { IconButton } from "@/components/ui/icon-button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { chatParams } from "@/lib/chat";
import type { ChatParamInput, ParamHintKey, ReasoningLevel } from "@/lib/chat";
import { fmtInt } from "@/lib/format";
import type { PlaygroundParamsState } from "@/lib/playground-params";
import { cn } from "@/lib/utils";
import type { MyModelOut } from "@/types";

export interface ParamsPanelProps {
  value: PlaygroundParamsState;
  onChange: (next: PlaygroundParamsState) => void;
  disabled: boolean;
  onOpenModels: () => void;
  /** W4-H：当前选中公开模型的参数合集（GET /api/v1/my/models，登录即可）。 */
  modelInfo?: MyModelOut | null;
  /** 登记读取状态；只有 ready 才可宣称「已登记/校验通过」或使用登记上限。 */
  modelInfoStatus?: ModelInfoStatus;
  modelInfoError?: string | null;
  onRetryModelInfo?: () => void;
}

export type ModelInfoStatus = "idle" | "loading" | "error" | "missing" | "ready";

const PARAM_FIELD_IDS: Partial<Record<keyof ChatParamInput, string>> = {
  temperature: "playground-temperature",
  topP: "playground-topp",
  topK: "playground-topk",
  seed: "playground-seed",
  frequencyPenalty: "playground-frequency-penalty",
  presencePenalty: "playground-presence-penalty",
  maxTokens: "playground-max-tokens",
  maxCompletionTokens: "playground-max-completion-tokens",
  n: "playground-n",
  stop: "playground-stop",
  topLogprobs: "playground-top-logprobs",
  user: "playground-user",
  extraFields: "playground-extra",
};

/** 提交校验失败时聚焦首个错误控件；top_logprobs 自身禁用时落到它的开关。 */
// eslint-disable-next-line react-refresh/only-export-components
export function focusPlaygroundParamField(field: keyof ChatParamInput): void {
  if (typeof document === "undefined") return;
  let target = document.getElementById(PARAM_FIELD_IDS[field] ?? "");
  if (field === "topLogprobs" && target instanceof HTMLInputElement && target.disabled) {
    target = document.getElementById("playground-logprobs");
  }
  target?.focus();
}

function ParamLabel({
  htmlFor,
  hintKey,
  range,
  children,
}: {
  htmlFor: string;
  hintKey: ParamHintKey;
  range?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const labelText = typeof children === "string" ? children : String(children);
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <Label
        htmlFor={htmlFor}
        title={labelText}
        className="min-w-0 flex-1 truncate border-b border-dotted border-border-strong pb-0.5 text-2xs font-normal leading-tight text-body"
      >
        {children}
      </Label>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <IconButton
            variant="ghost"
            size="inline"
            aria-label={`${labelText} 参数说明`}
            title={`查看 ${labelText} 的参数说明`}
            onClick={() => setOpen(true)}
          >
            <Info />
          </IconButton>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-64" title={labelText}>
          {chatParams.hint(hintKey, range)}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

function ParamField({
  id,
  label,
  hintKey,
  range,
  error,
  className,
  children,
}: {
  id: string;
  label: string;
  hintKey: ParamHintKey;
  range?: string;
  error?: string;
  className?: string;
  children: ReactNode;
}) {
  const control =
    error && isValidElement(children)
      ? cloneElement(
          children as ReactElement<{ "aria-invalid"?: boolean; "aria-describedby"?: string }>,
          { "aria-invalid": true, "aria-describedby": `${id}-error` },
        )
      : children;
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <ParamLabel htmlFor={id} hintKey={hintKey} range={range}>
        {label}
      </ParamLabel>
      {control}
      {error ? (
        <p id={`${id}-error`} className="text-2xs leading-relaxed text-danger-text">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function ParamGroup({
  title,
  count,
  children,
  defaultOpen = true,
}: {
  title: string;
  count: number;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex w-full items-center gap-1.5 py-1 text-left text-2xs font-medium text-faint transition-colors hover:text-body">
        <ChevronDown
          className={cn("h-3.5 w-3.5 shrink-0 transition-transform", !open && "-rotate-90")}
        />
        <span>{title}</span>
        <span className="ml-auto font-normal tnum">{count} 项</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 pb-1 pl-5">{children}</CollapsibleContent>
    </Collapsible>
  );
}

const inputClass = "h-7 px-1.5 text-2xs tnum";

const CAPABILITY_LABELS: Array<[keyof MyModelOut["parameters"], string]> = [
  ["tool_call", "工具调用"],
  ["reasoning", "推理"],
  ["attachment", "附件"],
  ["structured_output", "结构化输出"],
];

/** W4-H：当前模型的登记参数（用户平台只读元数据，不参与请求改写）。 */
function ModelInfoBlock({ modelInfo }: { modelInfo: MyModelOut }) {
  const p = modelInfo.parameters;
  const capabilities = CAPABILITY_LABELS.filter(([key]) => p[key] === true).map(
    ([, label]) => label,
  );
  return (
    <ParamGroup title="模型参数" count={4} defaultOpen={false}>
      <div className="space-y-1.5 text-2xs leading-relaxed">
        <div className="tnum">
          上下文窗口 {p.max_input_tokens > 0 ? fmtInt(p.max_input_tokens) : "未声明"}
          <span className="mx-1.5 text-faint">·</span>
          最大输出 {p.max_output_tokens > 0 ? fmtInt(p.max_output_tokens) : "未声明"}
        </div>
        <div>
          输入 {p.input_types.join(" / ")}
          <span className="mx-1.5 text-faint">→</span>
          输出 {p.output_types.join(" / ")}
          {p.reasoning_level ? (
            <>
              <span className="mx-1.5 text-faint">·</span>
              推理档位 {p.reasoning_level}
            </>
          ) : null}
        </div>
        {p.reasoning_levels && p.reasoning_levels.length > 0 ? (
          <div>
            思考档位 {p.reasoning_levels.join(" / ")}
            {p.default_reasoning_level ? `（默认 ${p.default_reasoning_level}）` : ""}
          </div>
        ) : null}
        {capabilities.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {capabilities.map((label) => (
              <Badge key={label} tone="info" className="text-2xs">
                {label}
              </Badge>
            ))}
          </div>
        ) : null}
        {modelInfo.sources.length > 1 ? (
          <p className="text-faint">成员参数合集：{modelInfo.sources.join("、")}</p>
        ) : null}
        <p className="text-faint">
          来自用户平台「{modelInfo.model_type}」模型登记（models.dev / 手动维护），不改动请求。
        </p>
      </div>
    </ParamGroup>
  );
}

export function ParamsPanel({
  value,
  onChange,
  disabled,
  onOpenModels,
  modelInfo,
  modelInfoStatus,
  modelInfoError = null,
  onRetryModelInfo,
}: ParamsPanelProps) {
  const patch = (next: Partial<PlaygroundParamsState>) => onChange({ ...value, ...next });
  const metadataState: ModelInfoStatus = modelInfo ? "ready" : (modelInfoStatus ?? "idle");
  const metadataReady = metadataState === "ready";
  // 票19：上限取所选模型登记的 max_output_tokens；0 = 未声明，与无能力数据一样
  // 回退安全默认，并在下方如实标注，不冒充登记值。
  const limit = metadataReady
    ? chatParams.maxOutputTokens(modelInfo?.parameters.max_output_tokens)
    : null;
  const limitRegistered = metadataReady && (modelInfo?.parameters.max_output_tokens ?? 0) > 0;
  // 加载/失败/缺登记时只做格式和固定范围预检：不用安全默认冒充真实输出上限。
  const errors = chatParams.errors(value, {
    maxOutputTokens: limit ?? Number.MAX_SAFE_INTEGER,
  });
  const fieldErrors = new Map(errors.map((error) => [error.field, error.message]));
  const outputRange = limit !== null ? "1 至 " + fmtInt(limit) : "受所选模型登记的输出上限约束";
  // 票18：思考档位控件只给 chat 类模型；档位选项按模型声明收敛，未声明回退全集。
  const showThinking = chatParams.isChatModel(modelInfo);
  const thinkingOptions = chatParams.thinkingOptions(modelInfo?.parameters.reasoning_levels);

  return (
    <TooltipProvider delayDuration={0}>
      <Card className="flex h-full min-h-0 flex-col">
        <CardHeader className="flex-row items-center gap-2 pb-2">
          <CardTitle>参数</CardTitle>
          <Badge tone={value.streaming ? "primary" : "neutral"} className="ml-auto">
            {value.streaming ? "流式" : "整段"}
          </Badge>
        </CardHeader>
        <CardContent className="min-h-0 flex-1 space-y-4 overflow-y-auto pt-0">
          {modelInfo ? <ModelInfoBlock modelInfo={modelInfo} /> : null}
          {metadataState === "loading" ? (
            <p
              role="status"
              data-model-meta-status="loading"
              className="rounded-md border border-border bg-surface-2 px-2 py-1.5 text-2xs leading-relaxed text-faint"
            >
              正在读取模型登记与输出上限；完成前不能确认模型能力，也不会按安全默认判定上限。
            </p>
          ) : null}
          {metadataState === "error" ? (
            <div
              role="alert"
              data-model-meta-status="error"
              className="space-y-1.5 rounded-md border border-warning/40 bg-warning-soft px-2 py-1.5 text-2xs leading-relaxed text-warning-text"
            >
              <p>
                模型参数登记读取失败{modelInfoError ? "：" + modelInfoError : ""}
                。暂不能确认模型能力与输出上限；不会把安全默认当作已登记上限。
              </p>
              {onRetryModelInfo ? (
                <Button variant="secondary" size="sm" onClick={onRetryModelInfo}>
                  重试读取模型登记
                </Button>
              ) : null}
            </div>
          ) : null}
          {metadataState === "missing" ? (
            <p
              role="status"
              data-model-meta-status="missing"
              className="rounded-md border border-warning/40 bg-warning-soft px-2 py-1.5 text-2xs leading-relaxed text-warning-text"
            >
              服务器未返回当前模型的参数登记（可能已停用或不在可见范围）；暂不能确认模型能力与输出上限。
            </p>
          ) : null}
          <ParamGroup title="系统" count={3}>
            <ParamField id="playground-system" label="系统提示词" hintKey="systemPrompt">
              <Textarea
                id="playground-system"
                rows={3}
                placeholder="可选：给模型的系统指令"
                value={value.systemPrompt}
                disabled={disabled}
                onChange={(event) => patch({ systemPrompt: event.target.value })}
                className="resize-y text-2xs"
              />
            </ParamField>

            <ParamField id="playground-streaming" label="流式" hintKey="streamMode">
              <div className="flex h-7 items-center justify-between gap-2">
                <span className="text-2xs text-faint">{value.streaming ? "开" : "关"}</span>
                <Switch
                  id="playground-streaming"
                  checked={value.streaming}
                  onCheckedChange={(checked) => patch({ streaming: checked })}
                  disabled={disabled}
                />
              </div>
            </ParamField>

            {showThinking ? (
              <div className="flex items-center gap-2 py-0.5">
                <div className="min-w-0 flex-1">
                  <ParamLabel htmlFor="playground-reasoning-level" hintKey="reasoningLevel">
                    思考等级（只读）
                  </ParamLabel>
                  <p id="playground-reasoning-level" className="truncate text-2xs text-faint">
                    {chatParams.thinkingLabel(value.thinkingMode)}
                  </p>
                  <p className="mt-0.5 text-2xs leading-snug text-faint">
                    当前档位来自模型登记；点「调整思考等级」可在选择模型时切换本次档位，补登记或改档位选项请前往模型管理
                    › 上游模型 / 公开模型。
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-7 px-2 text-2xs"
                  onClick={onOpenModels}
                  disabled={disabled}
                >
                  调整思考等级
                </Button>
              </div>
            ) : null}
          </ParamGroup>

          <ParamGroup title="采样" count={6}>
            <div className="grid grid-cols-3 gap-2">
              <ParamField
                id="playground-temperature"
                label="temperature"
                hintKey="temperature"
                error={fieldErrors.get("temperature")}
              >
                <Input
                  id="playground-temperature"
                  inputMode="decimal"
                  placeholder="默认"
                  value={value.temperature}
                  disabled={disabled}
                  onChange={(event) => patch({ temperature: event.target.value })}
                  className={inputClass}
                />
              </ParamField>
              <ParamField
                id="playground-topp"
                label="top_p"
                hintKey="topP"
                error={fieldErrors.get("topP")}
              >
                <Input
                  id="playground-topp"
                  inputMode="decimal"
                  placeholder="默认"
                  value={value.topP}
                  disabled={disabled}
                  onChange={(event) => patch({ topP: event.target.value })}
                  className={inputClass}
                />
              </ParamField>
              <ParamField
                id="playground-topk"
                label="top_k"
                hintKey="topK"
                error={fieldErrors.get("topK")}
              >
                <Input
                  id="playground-topk"
                  inputMode="numeric"
                  placeholder="默认"
                  value={value.topK}
                  disabled={disabled}
                  onChange={(event) => patch({ topK: event.target.value })}
                  className={inputClass}
                />
              </ParamField>
              <ParamField
                id="playground-seed"
                label="seed"
                hintKey="seed"
                error={fieldErrors.get("seed")}
              >
                <Input
                  id="playground-seed"
                  inputMode="numeric"
                  placeholder="默认"
                  value={value.seed}
                  disabled={disabled}
                  onChange={(event) => patch({ seed: event.target.value })}
                  className={inputClass}
                />
              </ParamField>
              <ParamField
                id="playground-frequency-penalty"
                label="frequency_penalty"
                hintKey="frequencyPenalty"
                error={fieldErrors.get("frequencyPenalty")}
              >
                <Input
                  id="playground-frequency-penalty"
                  inputMode="decimal"
                  placeholder="默认"
                  value={value.frequencyPenalty}
                  disabled={disabled}
                  onChange={(event) => patch({ frequencyPenalty: event.target.value })}
                  className={inputClass}
                />
              </ParamField>
              <ParamField
                id="playground-presence-penalty"
                label="presence_penalty"
                hintKey="presencePenalty"
                error={fieldErrors.get("presencePenalty")}
              >
                <Input
                  id="playground-presence-penalty"
                  inputMode="decimal"
                  placeholder="默认"
                  value={value.presencePenalty}
                  disabled={disabled}
                  onChange={(event) => patch({ presencePenalty: event.target.value })}
                  className={inputClass}
                />
              </ParamField>
            </div>
          </ParamGroup>

          <ParamGroup title="输出" count={5}>
            <div className="grid grid-cols-3 gap-2">
              <ParamField
                id="playground-max-tokens"
                label="max_tokens"
                hintKey="maxTokens"
                range={outputRange}
                error={fieldErrors.get("maxTokens")}
              >
                <Input
                  id="playground-max-tokens"
                  inputMode="numeric"
                  placeholder="默认"
                  value={value.maxTokens}
                  disabled={disabled}
                  onChange={(event) => patch({ maxTokens: event.target.value })}
                  className={inputClass}
                />
              </ParamField>
              <ParamField
                id="playground-max-completion-tokens"
                label="max_completion_tokens"
                hintKey="maxCompletionTokens"
                range={outputRange}
                error={fieldErrors.get("maxCompletionTokens")}
              >
                <Input
                  id="playground-max-completion-tokens"
                  inputMode="numeric"
                  placeholder="默认"
                  value={value.maxCompletionTokens}
                  disabled={disabled}
                  onChange={(event) => patch({ maxCompletionTokens: event.target.value })}
                  className={inputClass}
                />
              </ParamField>
              <ParamField id="playground-n" label="n" hintKey="n" error={fieldErrors.get("n")}>
                <Input
                  id="playground-n"
                  inputMode="numeric"
                  placeholder="默认"
                  value={value.n}
                  disabled={disabled}
                  onChange={(event) => patch({ n: event.target.value })}
                  className={inputClass}
                />
              </ParamField>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <ParamField
                id="playground-response-format"
                label="response_format"
                hintKey="responseFormat"
              >
                <Select
                  value={value.responseFormat}
                  onValueChange={(next) =>
                    patch({ responseFormat: next === "json_object" ? "json_object" : "text" })
                  }
                  disabled={disabled}
                >
                  <SelectTrigger id="playground-response-format" size="sm" className="px-1.5 text-2xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="text">text</SelectItem>
                    <SelectItem value="json_object">json_object</SelectItem>
                  </SelectContent>
                </Select>
              </ParamField>
              <ParamField
                id="playground-stop"
                label="stop"
                hintKey="stop"
                className="col-span-2"
                error={fieldErrors.get("stop")}
              >
                <Input
                  id="playground-stop"
                  placeholder="逗号分隔，最多 4 条"
                  value={value.stop}
                  disabled={disabled}
                  onChange={(event) => patch({ stop: event.target.value })}
                  className={inputClass}
                />
              </ParamField>
            </div>
          </ParamGroup>

          <ParamGroup title="高级" count={5} defaultOpen={false}>
            <div className="grid grid-cols-3 gap-2">
              <ParamField id="playground-logprobs" label="logprobs" hintKey="logprobs">
                <div className="flex h-7 items-center gap-2">
                  <Checkbox
                    id="playground-logprobs"
                    checked={value.logprobs}
                    onCheckedChange={(checked) =>
                      patch({
                        logprobs: checked === true,
                        ...(checked === true ? {} : { topLogprobs: "" }),
                      })
                    }
                    disabled={disabled}
                  />
                  <span className="text-2xs text-faint">{value.logprobs ? "开" : "关"}</span>
                </div>
              </ParamField>
              <ParamField
                id="playground-top-logprobs"
                label="top_logprobs"
                hintKey="topLogprobs"
                error={fieldErrors.get("topLogprobs")}
              >
                <Input
                  id="playground-top-logprobs"
                  inputMode="numeric"
                  placeholder="0 至 20"
                  value={value.topLogprobs}
                  disabled={disabled || !value.logprobs}
                  onChange={(event) => patch({ topLogprobs: event.target.value })}
                  className={inputClass}
                />
              </ParamField>
              <ParamField
                id="playground-user"
                label="user"
                hintKey="user"
                error={fieldErrors.get("user")}
              >
                <Input
                  id="playground-user"
                  placeholder="≤256 字符"
                  value={value.user}
                  disabled={disabled}
                  onChange={(event) => patch({ user: event.target.value })}
                  className={inputClass}
                />
              </ParamField>
            </div>

            {showThinking ? (
              <>
                <ParamField id="playground-thinking" label="思考档位" hintKey="thinkingMode">
                  <Select
                    value={value.thinkingMode}
                    onValueChange={(next) => patch({ thinkingMode: next as ReasoningLevel })}
                    disabled={disabled}
                  >
                    <SelectTrigger id="playground-thinking" size="sm" className="px-1.5 text-2xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {thinkingOptions.map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {chatParams.thinkingLabel(mode)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </ParamField>
                {value.thinkingMode === "default" ? (
                  <p className="text-2xs leading-relaxed text-faint">
                    默认档不发送 reasoning_effort，由上游按自身默认行为决定是否思考。
                  </p>
                ) : null}
              </>
            ) : null}

            <ParamField
              id="playground-extra"
              label="额外请求字段（JSON）"
              hintKey="extraFields"
              error={fieldErrors.get("extraFields")}
            >
              <Textarea
                id="playground-extra"
                rows={3}
                placeholder={'{"extra_field": "value"}'}
                value={value.extraFields}
                disabled={disabled}
                onChange={(event) => patch({ extraFields: event.target.value })}
                className="min-h-[52px] resize-y px-1.5 py-1 font-mono text-2xs"
              />
            </ParamField>
          </ParamGroup>

          <div className="space-y-1.5">
            <p className="text-2xs text-faint">请求摘要</p>
            <p className="break-words text-2xs leading-relaxed text-body">
              {chatParams.summarize(value)}
            </p>
            {errors.length > 0 ? (
              <p
                role="alert"
                data-param-validation="invalid"
                className="rounded-md border border-danger/40 bg-danger-soft px-2 py-1 text-2xs text-danger-text"
              >
                共 {errors.length} 项参数不合法：{errors[0]?.message}
              </p>
            ) : metadataReady ? (
              <p data-param-validation="passed" className="text-2xs text-success-text">
                参数校验通过
              </p>
            ) : (
              <p
                role="status"
                data-param-validation="provisional"
                className="text-2xs leading-relaxed text-faint"
              >
                {metadataState === "loading"
                  ? "模型登记尚在加载；当前仅完成格式与固定范围预检，尚未确认输出上限。"
                  : metadataState === "error"
                    ? "模型登记不可用；当前仅完成格式与固定范围预检，尚不能确认参数有效。"
                    : metadataState === "missing"
                      ? "未取得模型参数登记；当前仅完成格式与固定范围预检，尚未确认输出上限。"
                      : "尚未选择模型；当前仅完成格式与固定范围预检。"}
              </p>
            )}
            {metadataReady && !limitRegistered ? (
              <p className="text-2xs leading-relaxed text-faint">
                当前模型未登记最大输出词元，输出上限按安全默认{" "}
                {fmtInt(chatParams.defaultMaxOutputTokens)} 校验；可在用户平台模型登记里声明。
              </p>
            ) : null}
            <p className="rounded-md bg-surface-2 px-2 py-1.5 text-2xs leading-relaxed text-faint">
              用户平台透传面板全部参数（reasoning_effort 按档位转发，default
              不发送；额外字段不覆盖标准参数）。
            </p>
          </div>
        </CardContent>
      </Card>
    </TooltipProvider>
  );
}
