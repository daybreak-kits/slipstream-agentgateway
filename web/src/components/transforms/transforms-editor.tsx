import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp } from "lucide-react";
import { toast } from "@/lib/notify";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { controlPlane } from "@/lib/control-plane";
import { ApiError, errorMessage } from "@/lib/control-plane/errors";
import { ACTION_ICONS } from "@/lib/icons";
import { SaveFeedback, useSaveFeedback } from "@/lib/save-feedback";
import {
  CONDITION_MODES,
  GLOBAL_REQUEST_PARAMS_READONLY_MESSAGE,
  TRANSFORM_OPS,
  TRANSFORM_SECTIONS,
  documentIssues,
  emptyParamRow,
  emptyTransformRule,
  formatTransformsJson,
  isBlankParamRow,
  isBlankRule,
  isProtectedHeader,
  paramValidation,
  parseTransformsJson,
  rawPassthroughEnabled,
  rawPassthroughText,
  requestParamsEqual,
  ruleValidation,
  transformsDocumentEqual,
  transformOpLabel,
  withoutBlankRules,
  type TransformIssue,
  type TransformSectionMeta,
} from "@/lib/transforms/document";
import { formatSampleValue, parseHeaderLines, parseJsonSample } from "@/lib/transforms/sample";
import { transformsEditorDirty, transformsJsonUnapplied } from "@/lib/transforms/unapplied";
import { cn } from "@/lib/utils";
import { TransformsIoActions } from "./transforms-io";
import type {
  ConditionMode,
  ParamExpression,
  RewriteCondition,
  TransformOp,
  TransformPreviewResult,
  TransformRule,
  TransformSampleInput,
  TransformSamplePhase,
  TransformSampleResult,
  TransformSection,
  UpstreamTransforms,
} from "@/types";

/**
 * 改写规则编辑器（W8 t05 重做）。
 *
 * 一份规则文档（UpstreamTransforms，wire 形状由 lib/transforms/document 定义）同时驱动
 * 可视化与 JSON 两个视图：JSON 合法时立即回写同一份 draft，非法时保留文本与错误但不覆盖
 * draft；切换视图不丢未保存状态。空白占位行只是编辑辅助，预览/保存前由同一模块过滤，
 * 因此新增一行不会让既有规则变成「无效」。样例测试把粘贴的请求/响应交给后端内存回放
 * （POST /transforms/sample），前端只做输入解析与 before/after diff 展示，不访问上游。
 */

/** 四段全空的规则文档：加载完成前用它承载 draft 编辑。 */
const EMPTY_DOCUMENT: UpstreamTransforms = {
  request_headers: [],
  request_body: [],
  response_headers: [],
  response_body: [],
  request_params: [],
};

/** 只读的「系统默认行为」说明块：让管理用户分清哪些改写不是自己写的。 */
function ReadOnlyBlock({ title, lines }: { title: string; lines: string[] }) {
  return (
    <Card size="compact" className="border-border bg-surface-2/40">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {title}
          <Badge tone="neutral">只读</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-1">
        {lines.map((line) => (
          <div key={line} className="text-2xs text-body">
            · {line}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/** 行摘要（仅展示）：目标是头名 / 路径；copy 行体规则目标是 target_path。 */
function displayTarget(rule: TransformRule, kind: "header" | "body"): string {
  if (kind === "header") return rule.name ?? "";
  return rule.op === "copy" ? (rule.target_path ?? "") : (rule.path ?? "");
}

function displayDetail(rule: TransformRule, kind: "header" | "body"): string {
  if (rule.op === "copy") {
    const source = kind === "header" ? (rule.source_name ?? "") : (rule.source_path ?? "");
    return source.trim() + " → " + displayTarget(rule, kind).trim();
  }
  if (rule.op === "regex_replace")
    return (rule.regex ?? "").trim() + " → " + (rule.replacement ?? "");
  if (rule.op === "delete" || rule.op === "to_upper" || rule.op === "to_lower") return "";
  return (rule.value ?? "").trim();
}

interface SectionEditorProps {
  config: TransformSectionMeta;
  rules: TransformRule[];
  onChange: (rules: TransformRule[]) => void;
  /** 段级二选一（票 211）：本段当前的直通文本（空白＝未配置）。 */
  rawText: string;
  onRawTextChange: (text: string) => void;
  /** 编辑层级：上游详情页（模型级）或网关策略的全局改写规则。 */
  level: "upstream" | "global";
  /** 预检或下发失败的原因（基座网关校验器原文）：显示在段卡上，不只留在通知里。 */
  applyErrors?: readonly string[];
}

/** 直通段的常驻静态文字（票 211 / 217）：期望形状、失去保护清单与预览语义，一次写全。 */
function RawPassthroughNotes({ config }: { config: TransformSectionMeta }) {
  const isResponseBody = config.section === "response_body";
  return (
    <div className="space-y-1 text-2xs text-faint" data-slot="transforms-raw-passthrough-notes">
      <p>
        期望形状：整段{config.title.replace(/改写$/, "")}表达式，不是字段片段；表达式求值的结果就是
        {isResponseBody ? "返回给客户端的整段响应正文" : "发给上游的整段正文"}。
        直通文本由您直接写基座网关的变换文本：用户平台只做 JSON
        结构校验，表达式语法由下发前的网关预检把关，语义由运行时兜底。
      </p>
      {isResponseBody && (
        <p data-slot="transforms-raw-response-stream-note">
          响应体改写只对非流式请求生效：流式请求跳过改写并记录 rewrite_skipped=stream。
        </p>
      )}
      <p>
        切到原始改写直通后，本段不再受这些平台校验保护：动作词表与条件比较的枚举校验、动作路径的数组下标拦截、
        无条件行末位的顺序校验、预览与样例回放的逐行模拟。
      </p>
      <p>
        保护头拦截不受影响：请求头与响应头两段不提供直通，仍只走结构化规则。
        预检通过不等于运行时不报错：变换表达式在运行时才由基座网关求值；
        预览与样例回放不求值直通段，但这段文本会原样出现在预览产物与下发配置里。
      </p>
    </div>
  );
}

/**
 * 单段规则编辑器：折叠行只显示摘要，展开才编辑；条件逐条就地校验（role=alert），
 * 空白占位行不标无效。行内动作下拉的展示标签是中文，wire 值仍是英文枚举。
 */
/**
 * 参数表达式（票 126）：本渠道每条模型条目自己的顶层字段 CEL，下发为
 * llm.models[].transformation。它不经过改写段，因此不参与条件/顺序规则，
 * 预览与样例回放也不模拟求值（网关求值失败会静默丢弃该字段）。
 */
function ParamExpressionsEditor({
  rows,
  onChange,
}: {
  rows: ParamExpression[];
  onChange: (next: ParamExpression[]) => void;
}) {
  const update = (index: number, patch: Partial<ParamExpression>) => {
    onChange(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  };
  return (
    <Card size="compact" data-slot="transforms-param-expressions">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>参数表达式</CardTitle>
        <Badge tone={rows.length > 0 ? "primary" : "neutral"} className="tnum">
          {rows.length}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="max-w-3xl text-2xs text-faint">
          按本渠道下发到每条模型条目（网关的
          llm.models[].transformation）：字段必须是顶层请求字段，值是按请求求值的 CEL
          表达式。改到消息列表这类嵌套内容请用上面四段的改写行；预览与样例回放不模拟表达式，求值出错时网关会静默丢弃该字段。
        </p>
        {rows.length === 0 && (
          <div className="text-2xs text-faint">未配置参数表达式：请求体字段原样透传。</div>
        )}
        {rows.map((row, index) => {
          const message = isBlankParamRow(row) ? "" : paramValidation(row);
          return (
            <div key={index} className="space-y-1">
              <div className="flex flex-wrap items-start gap-2">
                <span className="shrink-0 self-center text-2xs text-faint">字段名</span>
                <Input
                  aria-label={`参数表达式第 ${String(index + 1)} 行字段名`}
                  placeholder="temperature"
                  value={row.field}
                  aria-invalid={message ? true : undefined}
                  aria-describedby={message ? `param-error-${String(index)}` : undefined}
                  onChange={(event) => update(index, { field: event.target.value })}
                  className="w-44"
                />
                <span className="shrink-0 self-center text-2xs text-faint">表达式</span>
                <Input
                  aria-label={`参数表达式第 ${String(index + 1)} 行表达式`}
                  placeholder={'llmRequest.messages[0].role == "developer" ? 0.42 : 0.9'}
                  value={row.expression}
                  aria-invalid={message ? true : undefined}
                  aria-describedby={message ? `param-error-${String(index)}` : undefined}
                  onChange={(event) => update(index, { expression: event.target.value })}
                  className="min-w-0 flex-1 font-mono"
                />
                <Button
                  variant="ghost"
                  size="md"
                  title="删除这条表达式"
                  aria-label={`删除参数表达式第 ${String(index + 1)} 行`}
                  onClick={() => onChange(rows.filter((_, at) => at !== index))}
                >
                  <ACTION_ICONS.delete className="h-3.5 w-3.5 text-danger-text" />
                </Button>
              </div>
              {message && (
                <div id={`param-error-${String(index)}`} role="alert" className="text-2xs text-danger-text">
                  {message}
                </div>
              )}
            </div>
          );
        })}
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
          <Button
            variant="secondary"
            size="md"
            onClick={() => onChange([...rows, emptyParamRow()])}
          >
            <ACTION_ICONS.add className="h-3.5 w-3.5" /> 添加表达式
          </Button>
          <span className="text-2xs text-faint">
            空白行不校验也不下发；字段名带点号或方括号会被网关当成字面量，保存时拒绝。
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * 全局改写层级的参数表达式说明（F14）：request_params 只随上游渠道的
 * llm.models[] 条目下发，全局策略不支持编辑它。这里只说明边界与原值保留，
 * 不提供任何可改写该字段的控件；JSON 视图对修改同样拦截。
 */
function GlobalParamsReadOnlyNotice({ rows }: { rows: readonly ParamExpression[] }) {
  const count = rows.filter((row) => !isBlankParamRow(row)).length;
  return (
    <Card
      size="compact"
      data-slot="transforms-global-params-notice"
      className="border-border bg-surface-2/40"
    >
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          参数表达式
          <Badge tone="neutral">只读</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-1">
        <p className="max-w-3xl text-2xs text-faint">
          参数表达式仅属于上游渠道：它按渠道下发到每条模型条目（llm.models[].transformation），是渠道专属配置，不能在这里编辑或新增。
        </p>
        {count > 0 ? (
          <p className="text-2xs text-faint" data-slot="transforms-global-params-preserved">
            已有 {count} 条参数表达式原值会原样保留，不会因编辑全局规则被丢弃；如需修改，请到对应上游渠道 › 改写规则 › 参数表达式处理。
          </p>
        ) : (
          <p className="text-2xs text-faint">当前没有全局参数表达式；需要配置时请到上游渠道 › 改写规则中维护。</p>
        )}
      </CardContent>
    </Card>
  );
}

function SectionEditor({
  config,
  rules,
  onChange,
  rawText,
  onRawTextChange,
  level,
  applyErrors = [],
}: SectionEditorProps) {
  const kind = config.kind;
  const [renameSrc, setRenameSrc] = useState("");
  const [renameDst, setRenameDst] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  // 段级二选一（票 211）：切换组是本地视图状态；直通文本是否非空才是文档事实。
  const rawEnabled = rawPassthroughEnabled(config.section, level);
  const [rawMode, setRawMode] = useState(rawText.trim() !== "");
  const hasStructuredRows = rules.some((rule) => !isBlankRule(rule));
  const conflict = rawText.trim() !== "" && hasStructuredRows;
  // 上游详情页不接受响应体直通（保存期拒绝在编解码校验层）：段卡写明生效位置。
  const responseBodyNotice =
    level === "upstream" && config.section === "response_body"
      ? "响应体改写只在网关策略 › 流量策略 › 全局改写规则里生效"
      : null;

  const update = (index: number, patch: Partial<TransformRule>) => {
    onChange(rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));
  };
  const toggleRow = (index: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };
  const moveRow = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= rules.length) return;
    const next = [...rules];
    const moved = next.splice(index, 1)[0];
    if (!moved) return;
    next.splice(target, 0, moved);
    onChange(next);
    setExpanded((prev) => {
      const remapped = new Set<number>();
      for (const i of prev) {
        if (i === index) remapped.add(target);
        else if (i === target) remapped.add(index);
        else remapped.add(i);
      }
      return remapped;
    });
  };
  const removeRow = (index: number) => {
    onChange(rules.filter((_, i) => i !== index));
    setExpanded((prev) => {
      const remapped = new Set<number>();
      for (const i of prev) {
        if (i < index) remapped.add(i);
        else if (i > index) remapped.add(i - 1);
      }
      return remapped;
    });
  };
  const addRule = () => {
    const next = [...rules, emptyTransformRule(kind)];
    onChange(next);
    // Keep existing rows open: collapsing a row with an open Select/portal while
    // adding another row can leave an invisible focus trap over the editor.
    setExpanded((prev) => {
      const expandedNext = new Set(prev);
      expandedNext.add(next.length - 1);
      return expandedNext;
    });
  };

  /** 重命名不是独立动作：一键生成 copy + delete 两行，wire 字段按段 canonical。 */
  const renameValid =
    renameSrc.trim().length > 0 &&
    renameDst.trim().length > 0 &&
    renameSrc.trim() !== renameDst.trim() &&
    !(kind === "header" && isProtectedHeader(renameSrc));
  const addRename = () => {
    if (!renameValid) return;
    const src = renameSrc.trim();
    const dst = renameDst.trim();
    const copyRow: TransformRule =
      kind === "header"
        ? { op: "copy", name: dst, source_name: src, conditions: [] }
        : { op: "copy", source_path: src, target_path: dst, conditions: [] };
    const deleteRow: TransformRule =
      kind === "header"
        ? { op: "delete", name: src, conditions: [] }
        : { op: "delete", path: src, conditions: [] };
    onChange([...rules, copyRow, deleteRow]);
    setExpanded(new Set([rules.length, rules.length + 1]));
    setRenameSrc("");
    setRenameDst("");
  };

  const invalidCount = rules.filter((rule) => {
    const validation = ruleValidation(rule, config.section);
    return (
      validation.message !== "" || validation.conditionMessages.some((message) => message !== null)
    );
  }).length;

  return (
    <Card>
      <CardHeader className="flex items-center justify-between">
        <CardTitle>
          {config.title}
          <span className="tnum ml-2 text-2xs font-normal text-faint">
            {rules.length} 行
            {invalidCount > 0 ? " · " + String(invalidCount) + " 行无效" : ""}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {applyErrors.length > 0 && (
          <Alert variant="danger" data-slot="transforms-segment-apply-errors">
            <AlertDescription>
              <p className="font-medium">
                基座网关没有接受这次保存（预检或下发失败，未写入任何文件，旧配置继续服务）。按行修正后重新保存：
              </p>
              <ul className="mt-1 space-y-0.5 font-mono text-2xs">
                {applyErrors.map((line, index) => (
                  <li key={index} className="break-all">
                    {line}
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
        {config.fixedNotice && (
          <div className="rounded-md bg-warning-soft px-3 py-2 text-2xs text-warning-text">
            {config.fixedNotice}
          </div>
        )}
        {responseBodyNotice && (
          <div className="rounded-md bg-surface-2/60 px-3 py-2 text-2xs text-body">
            {responseBodyNotice}
          </div>
        )}
        {rawEnabled && (
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup
              type="single"
              variant="secondary"
              size="sm"
              value={rawMode ? "raw" : "structured"}
              onValueChange={(next) => {
                if (next === "raw" || next === "structured") setRawMode(next === "raw");
              }}
              aria-label={config.title + "的编辑方式"}
            >
              <ToggleGroupItem value="structured">结构化规则</ToggleGroupItem>
              <ToggleGroupItem value="raw">原始改写直通</ToggleGroupItem>
            </ToggleGroup>
            <span className="text-2xs text-faint">
              同一段二选一：结构化规则行与原始改写直通文本不能同时保存。
            </span>
          </div>
        )}
        {conflict && (
          <Alert variant="danger" data-slot="transforms-segment-conflict">
            <AlertDescription>
              该段只能二选一：结构化规则行与原始改写直通文本同时非空，保存会被拒绝。
              清空直通文本或删除本段的结构化规则行后重试。
            </AlertDescription>
          </Alert>
        )}
        {rawMode && rawEnabled ? (
          <div className="space-y-2" data-slot="transforms-raw-passthrough">
            <Textarea
              aria-label={config.title + "的原始改写直通文本"}
              spellCheck={false}
              rows={8}
              value={rawText}
              placeholder={
                config.section === "response_body"
                  ? '例：toJson(json(response.body).with(b, b.merge({"x-trace": "rewritten"})))'
                  : '例：toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'
              }
              onChange={(event) => onRawTextChange(event.target.value)}
              className="font-mono text-2xs"
            />
            <RawPassthroughNotes config={config} />
          </div>
        ) : (
          <>
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-surface-2/50 p-2">
          <span className="text-2xs text-faint">重命名（生成 copy + delete 两行）：</span>
          <Input
            value={renameSrc}
            onChange={(e) => setRenameSrc(e.target.value)}
            placeholder={kind === "header" ? "源头名" : "源路径"}
            aria-label="重命名的源"
            className="max-w-40 font-mono text-2xs"
          />
          <span className="text-2xs text-faint">改为</span>
          <Input
            value={renameDst}
            onChange={(e) => setRenameDst(e.target.value)}
            placeholder={kind === "header" ? "新头名" : "新路径"}
            aria-label="重命名的目标"
            className="max-w-40 font-mono text-2xs"
          />
          <Button variant="secondary" size="md" disabled={!renameValid} onClick={addRename}>
            生成两行
          </Button>
        </div>
        {!renameValid && (renameSrc !== "" || renameDst !== "") && (
          <p className="text-2xs text-faint">源和目标都填写、且两者不同，才能生成两行。</p>
        )}
        {rules.length === 0 && (
          <div className="py-6 text-center text-2xs text-faint">
            本段暂无规则，点击下方「添加规则」
          </div>
        )}
        <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
          {rules.map((rule, index) => {
            const blank = isBlankRule(rule);
            const validation = ruleValidation(rule, config.section);
            const invalid =
              !blank &&
              (validation.message !== "" ||
                validation.conditionMessages.some((message) => message !== null));
            const reason =
              validation.message || validation.conditionMessages.find((message) => message) || "";
            const open = expanded.has(index);
            return (
              <div
                key={index}
                className={cn(
                  "rounded-md border",
                  invalid ? "border-danger bg-danger-soft/40" : "border-border",
                )}
              >
                <div className="flex items-center gap-2 p-2">
                  {/* 整行可点：只包规则摘要行；用 Button 原语覆盖为自适应高度，保持原行高。 */}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-auto min-w-0 flex-1 justify-start gap-2 p-0 text-left font-normal hover:bg-transparent"
                    aria-expanded={open}
                    aria-label={(open ? "收起" : "展开") + "第 " + String(index + 1) + " 行规则"}
                    onClick={() => toggleRow(index)}
                  >
                    <ChevronDown
                      className={cn(
                        "h-3.5 w-3.5 shrink-0 text-faint transition-transform",
                        open && "rotate-90",
                      )}
                    />
                    <Badge tone="neutral" className="shrink-0">
                      {transformOpLabel(rule.op)}
                    </Badge>
                    {blank ? (
                      <span className="min-w-0 flex-1 truncate text-2xs text-faint">
                        空白占位行（不参与校验/保存）
                      </span>
                    ) : (
                      <span className="min-w-0 flex-1 truncate font-mono text-2xs text-title">
                        {displayTarget(rule, kind) || (
                          <span className="text-danger-text">（未填目标）</span>
                        )}
                      </span>
                    )}
                    {!blank && (
                      <span className="hidden max-w-48 truncate text-2xs text-faint md:block">
                        {displayDetail(rule, kind)}
                      </span>
                    )}
                    {!blank && (
                      <span className="shrink-0 text-2xs text-faint">
                        {rule.conditions.length > 0
                          ? String(rule.conditions.length) + " 条件"
                          : "无条件"}
                      </span>
                    )}
                    {invalid && (
                      <Badge tone="danger" className="shrink-0" title={reason}>
                        无效
                      </Badge>
                    )}
                  </Button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      title="上移"
                      aria-label="上移"
                      disabled={index === 0}
                      onClick={() => moveRow(index, -1)}
                    >
                      <ChevronUp className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      title="下移"
                      aria-label="下移"
                      disabled={index === rules.length - 1}
                      onClick={() => moveRow(index, 1)}
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      title="删除本行"
                      aria-label="删除本行"
                      onClick={() => removeRow(index)}
                    >
                      <ACTION_ICONS.delete className="h-3.5 w-3.5 text-danger-text" />
                    </Button>
                  </div>
                </div>

                {open && (
                  <div className="border-t border-border p-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Select
                        value={rule.op}
                        onValueChange={(next) => update(index, { op: next as TransformOp })}
                      >
                        <SelectTrigger
                          aria-label="动作"
                          className="h-7 w-auto min-w-24 gap-1 rounded-md border-control-border bg-surface px-1.5 py-0 text-2xs text-body"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {TRANSFORM_OPS.map((op) => (
                            <SelectItem key={op.value} value={op.value}>
                              {op.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <span className="text-2xs text-faint">
                        {TRANSFORM_OPS.find((op) => op.value === rule.op)?.hint}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {kind === "header" ? (
                        <>
                          <span className="self-center text-2xs text-faint">头名称</span>
                          <Input
                            value={rule.name ?? ""}
                            onChange={(e) => update(index, { name: e.target.value })}
                            placeholder="头名称"
                            aria-label="头名称"
                            className="max-w-52 font-mono"
                          />
                          {rule.op === "copy" && (
                            <>
                              <span className="self-center text-2xs text-faint">源头名</span>
                              <Input
                              value={rule.source_name ?? ""}
                              onChange={(e) => update(index, { source_name: e.target.value })}
                              placeholder="源头名"
                              aria-label="源头名"
                              className="max-w-52 font-mono"
                              />
                            </>
                          )}
                          {isProtectedHeader(rule.name ?? "") && (
                            <Badge tone="danger" title="保护头禁止改写（契约不变量 1）">
                              保护头，禁止改写
                            </Badge>
                          )}
                        </>
                      ) : rule.op === "copy" ? (
                        <>
                          <span className="self-center text-2xs text-faint">源路径</span>
                          <Input
                            value={rule.source_path ?? ""}
                            onChange={(e) => update(index, { source_path: e.target.value })}
                            placeholder="源路径"
                            aria-label="源路径"
                            className="max-w-52 font-mono"
                          />
                          <span className="text-2xs text-faint">→</span>
                          <span className="self-center text-2xs text-faint">目标路径</span>
                          <Input
                            value={rule.target_path ?? ""}
                            onChange={(e) => update(index, { target_path: e.target.value })}
                            placeholder="目标路径 a.b.0.c"
                            aria-label="目标路径"
                            className="max-w-52 font-mono"
                          />
                        </>
                      ) : (
                        <>
                          <span className="self-center text-2xs text-faint">目标路径</span>
                          <Input
                            value={rule.path ?? ""}
                            onChange={(e) => update(index, { path: e.target.value })}
                            placeholder="目标路径 a.b.0.c"
                            aria-label="目标路径"
                            className="max-w-52 font-mono"
                          />
                          {["model", "stream"].includes((rule.path ?? "").trim().toLowerCase()) && (
                            <span className="text-2xs text-warning-text">
                              该路径影响
                              {rule.path?.trim().toLowerCase() === "model"
                                ? "后续选路"
                                : "SSE 流式帧"}
                              ，风险由管理用户承担
                            </span>
                          )}
                        </>
                      )}
                      {rule.op === "regex_replace" ? (
                        <>
                          <span className="self-center text-2xs text-faint">正则</span>
                          <Input
                            value={rule.regex ?? ""}
                            onChange={(e) => update(index, { regex: e.target.value })}
                            placeholder="正则"
                            aria-label="正则"
                            className="max-w-52 font-mono"
                          />
                          <span className="self-center text-2xs text-faint">替换为</span>
                          <Input
                            value={rule.replacement ?? ""}
                            onChange={(e) => update(index, { replacement: e.target.value })}
                            placeholder="替换文本（留空=删除匹配）"
                            aria-label="替换文本"
                            className="max-w-52"
                          />
                        </>
                      ) : (
                        !(
                          rule.op === "delete" ||
                          rule.op === "to_upper" ||
                          rule.op === "to_lower"
                        ) && (
                          <>
                          <span className="self-center text-2xs text-faint">值</span>
                          <Input
                            value={rule.value ?? ""}
                            onChange={(e) => update(index, { value: e.target.value })}
                            placeholder="值"
                            aria-label="值"
                            className="max-w-72"
                          />
                          </>
                        )
                      )}
                    </div>

                    <div className="mt-2 space-y-1.5">
                      {rule.conditions.map((condition, conditionIndex) => {
                        const conditionMessage =
                          validation.conditionMessages[conditionIndex] ?? null;
                        return (
                          <div key={conditionIndex} className="space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-2xs text-faint">条件字段</span>
                              <Input
                                value={condition.field}
                                onChange={(e) => {
                                  const conditions = rule.conditions.map((item, i) =>
                                    i === conditionIndex
                                      ? { ...item, field: e.target.value }
                                      : item,
                                  );
                                  update(index, { conditions });
                                }}
                                placeholder={
                                  kind === "header" ? "头名称（如 x-route）" : "字段（如 model）"
                                }
                                aria-label="条件字段"
                                aria-invalid={conditionMessage ? true : undefined}
                                aria-describedby={
                                  conditionMessage
                                    ? "condition-error-" + String(index) + "-" + String(conditionIndex)
                                    : undefined
                                }
                                className={cn(
                                  "h-7 max-w-48 text-2xs",
                                  conditionMessage ? "border-danger" : "",
                                )}
                              />
                              <span className="text-2xs text-faint">比较</span>
                              <Select
                                value={condition.mode}
                                onValueChange={(next) => {
                                  const conditions = rule.conditions.map((item, i) =>
                                    i === conditionIndex
                                      ? { ...item, mode: next as ConditionMode }
                                      : item,
                                  );
                                  update(index, { conditions });
                                }}
                              >
                                <SelectTrigger
                                  aria-label="条件模式"
                                  className="h-7 w-auto min-w-20 gap-1 rounded-md border-control-border bg-surface px-1.5 py-0 text-2xs text-body"
                                >
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {CONDITION_MODES.map((mode) => (
                                    <SelectItem key={mode.value} value={mode.value}>
                                      {mode.label}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <span className="text-2xs text-faint">比较值</span>
                              <Input
                                value={condition.value}
                                onChange={(e) => {
                                  const conditions = rule.conditions.map((item, i) =>
                                    i === conditionIndex
                                      ? { ...item, value: e.target.value }
                                      : item,
                                  );
                                  update(index, { conditions });
                                }}
                                placeholder="值"
                                aria-label="条件值"
                                aria-invalid={conditionMessage ? true : undefined}
                                aria-describedby={
                                  conditionMessage
                                    ? "condition-error-" + String(index) + "-" + String(conditionIndex)
                                    : undefined
                                }
                                className={cn(
                                  "h-7 max-w-48 text-2xs",
                                  conditionMessage ? "border-danger" : "",
                                )}
                              />
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7"
                                onClick={() =>
                                  update(index, {
                                    conditions: rule.conditions.filter(
                                      (_, i) => i !== conditionIndex,
                                    ),
                                  })
                                }
                              >
                                移除条件
                              </Button>
                            </div>
                            {conditionMessage && (
                              <div
                                id={"condition-error-" + String(index) + "-" + String(conditionIndex)}
                                role="alert"
                                className="text-2xs text-danger-text"
                              >
                                {conditionMessage}
                              </div>
                            )}
                          </div>
                        );
                      })}
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          update(index, {
                            conditions: [
                              ...rule.conditions,
                              { field: "", mode: "full", value: "" } as RewriteCondition,
                            ],
                          })
                        }
                      >
                        <ACTION_ICONS.add className="h-3 w-3" /> 加条件
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
          <Button variant="secondary" size="sm" onClick={addRule}>
            <ACTION_ICONS.add className="h-3.5 w-3.5" /> 添加规则
          </Button>
          <span className="text-2xs text-faint">
            空白占位行不参与预览/保存校验；同段顺序即生效顺序，无条件行必须排在末位。
          </span>
        </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

interface SampleFormState {
  requestHeaders: string;
  requestBody: string;
  responseHeaders: string;
  responseBody: string;
}

const DEFAULT_SAMPLE: SampleFormState = {
  requestHeaders: "content-type: application/json\nx-trace: demo",
  requestBody: JSON.stringify(
    {
      model: "glm-5.3",
      temperature: 0.7,
      messages: [{ role: "user", content: "你好" }],
    },
    null,
    2,
  ),
  responseHeaders: "content-type: application/json",
  responseBody: JSON.stringify(
    {
      id: "chatcmpl-demo",
      model: "glm-5.3",
      usage: { prompt_tokens: 12, completion_tokens: 4 },
    },
    null,
    2,
  ),
};

function sectionTitle(section: TransformSection): string {
  return TRANSFORM_SECTIONS.find((meta) => meta.section === section)?.title ?? section;
}

function issueLabel(issue: TransformIssue): string {
  if (!issue.section) return issue.message;
  const title = sectionTitle(issue.section);
  if (issue.index === undefined) return title + "：" + issue.message;
  return title + " 第 " + String(issue.index + 1) + " 行：" + issue.message;
}

function SampleTextarea({
  label,
  value,
  rows,
  onChange,
}: {
  label: string;
  value: string;
  rows: number;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-2xs text-faint">{label}</span>
      <Textarea
        aria-label={label}
        spellCheck={false}
        rows={rows}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="font-mono text-2xs"
      />
    </label>
  );
}

/**
 * 受控的规则文档编辑器（票 124）：四段行编辑 + JSON 视图 + 逐行校验 + 空白行过滤。
 * 上游抽屉与「全局改写规则」卡共用这一份实现：调用方只传文档与回写函数，
 * 查询、保存、预览与样例回放留在各自的容器里。
 */
export function TransformsDocumentEditor({
  value,
  onChange,
  disabled = false,
  onBlockingIssuesChange,
  upstreamModelCount,
  level = "upstream",
  initialSection,
  applyErrors = [],
  onUnappliedChange,
}: {
  value: UpstreamTransforms;
  onChange: (next: UpstreamTransforms) => void;
  /** 只读展示：整块用 fieldset 禁用，内部输入与行操作一并失效。 */
  disabled?: boolean;
  /** 会阻塞保存的问题数（按当前视图）：可视化看文档校验，JSON 视图还含未应用的文本问题。 */
  onBlockingIssuesChange?: (count: number) => void;
  /** 上游渠道已登记的模型数（只有上游编辑器知道；全局规则卡不传）。 */
  upstreamModelCount?: number;
  /** 编辑层级（票 211 / 217）：决定直通入口与段卡说明（响应体直通只在全局级提供）。 */
  level?: "upstream" | "global";
  /** 初始展开的段（界面门禁与调用方用）；缺省第一个段。 */
  initialSection?: TransformSection;
  /** 预检或下发失败的原因（校验器原文）：显示在当前段卡上。 */
  applyErrors?: readonly string[];
  /** JSON 视图有未落回文档的文本（含非法文本）时上报，供父级脏守卫防静默丢失。 */
  onUnappliedChange?: (dirty: boolean) => void;
}) {
  const [activeSection, setActiveSection] = useState<TransformSection>(
    initialSection ?? "request_headers",
  );
  const [view, setView] = useState<"visual" | "json">("visual");
  const [jsonText, setJsonText] = useState("");
  const [jsonIssues, setJsonIssues] = useState<TransformIssue[]>([]);
  // 票 218：导入替换的是整份草稿，SectionEditor 的 rawMode 是挂载时从 rawText 初始化的
  // 本地视图状态（行 264）；不改 key 重建的话，导入直通文本会被「结构化规则」视图藏住，
  // 导入结构化规则也会被旧的 raw 视图藏住。每次导入递增 epoch，让当前段按新文档重新挂载。
  const [importEpoch, setImportEpoch] = useState(0);

  const jsonUnapplied = transformsJsonUnapplied({ view, jsonIssues, jsonText, value });
  useEffect(() => {
    onUnappliedChange?.(jsonUnapplied);
    return () => onUnappliedChange?.(false);
  }, [jsonUnapplied, onUnappliedChange]);

  const issues = useMemo(() => documentIssues(value), [value]);
  // 四段改写、参数表达式与直通文本都按 `llm.models[]` 条目扇出：渠道没有模型时整个文档
  // 渲染不出内容，网关的 --validate-only 也就查不出其中的 CEL 错误。
  const configured = useMemo(() => {
    const filtered = withoutBlankRules(value);
    return (
      filtered.request_headers.length +
        filtered.request_body.length +
        filtered.response_headers.length +
        filtered.response_body.length +
        (filtered.request_params?.length ?? 0) +
        String(filtered.request_body_raw ?? "").length +
        String(filtered.response_body_raw ?? "").length >
      0
    );
  }, [value]);
  const activeCfg =
    TRANSFORM_SECTIONS.find((meta) => meta.section === activeSection) ?? TRANSFORM_SECTIONS[0]!;

  const blockedCount = issues.length + (view === "json" ? jsonIssues.length : 0);
  useEffect(() => {
    onBlockingIssuesChange?.(blockedCount);
  }, [blockedCount, onBlockingIssuesChange]);

  const setSection = (section: TransformSection, rules: TransformRule[]) => {
    onChange({ ...value, [section]: rules });
  };

  /** 直通文本写回同一份文档（空白即未配置，保存前由 withoutBlankRules 收口）。 */
  const setRawText = (section: TransformSection, text: string) => {
    if (section === "request_body") onChange({ ...value, request_body_raw: text });
    if (section === "response_body") onChange({ ...value, response_body_raw: text });
  };

  /** 票 218：导入只写进草稿（与可视化视图同源）；JSON 视图里未应用的手改按既有语义保留。 */
  const applyImportedDocument = (next: UpstreamTransforms) => {
    if (level === "global" && !requestParamsEqual(next.request_params, value.request_params)) {
      toast.error("全局改写不能导入参数表达式", {
        description: GLOBAL_REQUEST_PARAMS_READONLY_MESSAGE,
      });
      return;
    }
    if (level === "global") next = { ...next, request_params: value.request_params ?? [] };
    onChange(next);
    setImportEpoch((epoch) => epoch + 1);
    if (view === "json" && jsonIssues.length === 0) {
      setJsonText(formatTransformsJson(next));
      setJsonIssues([]);
    }
  };

  /** 视图切换：可视化 → JSON 时从当前文档重新序列化；JSON 有错则保留用户文本便于修正。 */
  const changeView = (next: "visual" | "json") => {
    if (next === view) return;
    if (next === "json" && jsonIssues.length === 0) {
      setJsonText(formatTransformsJson(value));
      setJsonIssues([]);
    }
    setView(next);
  };

  /** JSON 编辑：合法即回写同一份文档；非法只记录问题，绝不覆盖已加载的合法文档。 */
  const handleJsonChange = (text: string) => {
    setJsonText(text);
    const parsed = parseTransformsJson(text);
    const checked = guardGlobalJson(parsed.document, parsed.issues);
    setJsonIssues(checked.issues);
    if (checked.document) onChange(checked.document);
  };

  const formatJson = () => {
    const parsed = parseTransformsJson(jsonText);
    const checked = guardGlobalJson(parsed.document, parsed.issues);
    setJsonIssues(checked.issues);
    if (checked.document) {
      onChange(checked.document);
      setJsonText(formatTransformsJson(checked.document));
    }
  };

  /** 全局层级：JSON 视图可以编辑其它规则，但不能增删改 request_params；原值始终保留。 */
  function guardGlobalJson(
    document: UpstreamTransforms | null,
    parsedIssues: TransformIssue[],
  ): { document: UpstreamTransforms | null; issues: TransformIssue[] } {
    if (!document || level !== "global") return { document, issues: parsedIssues };
    if (!requestParamsEqual(document.request_params, value.request_params)) {
      return {
        document: null,
        issues: [...parsedIssues, { message: GLOBAL_REQUEST_PARAMS_READONLY_MESSAGE }],
      };
    }
    return {
      document: { ...document, request_params: value.request_params ?? [] },
      issues: parsedIssues,
    };
  }

  /** 重新载入：放弃 JSON 面板里的手改，用当前规则文档重建文本并清掉未应用的问题（W8 复审 B1）。 */
  const reloadJsonFromDocument = () => {
    setJsonText(formatTransformsJson(value));
    setJsonIssues([]);
  };

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <p className="max-w-3xl text-2xs text-faint">
        四段改写共用同一套动作词表（ADR-009），动作值仍是英文 wire
        枚举，界面只做中文展示。同段顺序即生效顺序；
        无条件规则必须排在末位。空白占位行不参与预览/保存校验，保存前自动过滤。
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          type="single"
          variant="secondary"
          size="sm"
          value={view}
          onValueChange={(next) => {
            if (next === "visual" || next === "json") changeView(next);
          }}
          aria-label="编辑方式"
        >
          <ToggleGroupItem value="visual" aria-label="可视化编辑">
            可视化
          </ToggleGroupItem>
          <ToggleGroupItem value="json" aria-label="JSON 规则编辑">
            JSON 规则
          </ToggleGroupItem>
        </ToggleGroup>
        <span className="text-2xs text-faint">
          {view === "json"
            ? "JSON 合法时立即同步到同一份规则文档；非法只提示，不覆盖已加载文档。"
            : "可视化与 JSON 共用同一份规则文档，切换视图不丢未保存状态。"}
        </span>
        <TransformsIoActions
          value={value}
          disabled={disabled}
          level={level}
          onImport={applyImportedDocument}
        />
      </div>
      {issues.length > 0 && (
        <Alert variant="danger">
          <AlertDescription>
            <div className="font-medium">
              有 {String(issues.length)} 处校验问题，预览与保存已禁用
            </div>
            <div className="mt-1 space-y-0.5">
              {issues.slice(0, 5).map((issue, index) => (
                <div key={index} className="text-2xs">
                  {issueLabel(issue)}
                </div>
              ))}
              {issues.length > 5 && (
                <div className="text-2xs">…另有 {String(issues.length - 5)} 处，展开对应行查看</div>
              )}
            </div>
          </AlertDescription>
        </Alert>
      )}
      {upstreamModelCount === 0 && configured && (
        <Alert variant="warning" data-slot="transforms-no-models-note">
          <AlertDescription>
            这条上游渠道还没有登记模型：改写规则与参数表达式都跟着模型条目下发，登记模型后才会生效。
            现在保存能通过；但规则里的表达式错误在没有模型时不会被网关校验出来。
          </AlertDescription>
        </Alert>
      )}
      {view === "visual" && jsonIssues.length > 0 && (
        <Alert variant="warning">
          <AlertDescription>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                JSON 视图里还有 {String(jsonIssues.length)}{" "}
                处未应用的问题；当前按可视化规则预览/保存，未应用的 JSON 文本不会写入。
              </span>
              <Button variant="secondary" size="sm" onClick={reloadJsonFromDocument}>
                重新载入 JSON
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {view === "json" ? (
        <Card size="compact">
          <CardContent className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-2xs text-faint">
                规则 JSON（wire 形状）；保存/预览前按 schema 校验，非法内容不会写库。
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="md"
                  onClick={reloadJsonFromDocument}
                  title="放弃 JSON 面板里的手改，按当前规则文档重新生成"
                >
                  重新载入
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  onClick={formatJson}
                  disabled={jsonText.trim().length === 0}
                >
                  格式化
                </Button>
              </div>
            </div>
            <Textarea
              aria-label="改写规则 JSON"
              spellCheck={false}
              rows={22}
              value={jsonText}
              onChange={(event) => handleJsonChange(event.target.value)}
              className="font-mono text-2xs"
            />
            {jsonIssues.length > 0 && (
              <Alert variant="danger">
                <AlertDescription>
                  <div className="font-medium">
                    JSON 校验未通过（{String(jsonIssues.length)} 处）
                  </div>
                  <div className="mt-1 space-y-0.5">
                    {jsonIssues.slice(0, 8).map((issue, index) => (
                      <div key={index} className="text-2xs">
                        {issueLabel(issue)}
                      </div>
                    ))}
                    {jsonIssues.length > 8 && (
                      <div className="text-2xs">…另有 {String(jsonIssues.length - 8)} 处</div>
                    )}
                  </div>
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          <nav aria-label="改写段落导航" className="flex flex-wrap gap-1 border-b border-border">
            {/* 段导航用 Button 原语保留 aria-current + 下划线样式，按内容自适应高度。 */}
            {TRANSFORM_SECTIONS.map((meta) => {
              const active = meta.section === activeSection;
              const count = value[meta.section].length;
              return (
                <Button
                  key={meta.section}
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-current={active ? "true" : undefined}
                  onClick={() => setActiveSection(meta.section)}
                  className={cn(
                    "-mb-px h-auto flex shrink-0 items-center gap-2 whitespace-normal rounded-none border-b-2 px-3 py-2 text-left font-normal transition-colors hover:bg-transparent",
                    active
                      ? "border-primary text-primary hover:text-primary"
                      : "border-transparent text-body hover:border-border hover:text-title",
                  )}
                >
                  <span className="min-w-0 flex-1 text-2sm font-medium">{meta.title}</span>
                  <Badge tone={count > 0 ? "primary" : "neutral"} className="tnum shrink-0">
                    {count}
                  </Badge>
                </Button>
              );
            })}
          </nav>
          <SectionEditor
            key={activeCfg.section + ":" + String(importEpoch)}
            config={activeCfg}
            rules={value[activeCfg.section]}
            onChange={(rules) => setSection(activeCfg.section, rules)}
            rawText={rawPassthroughText(value, activeCfg.section)}
            onRawTextChange={(text) => setRawText(activeCfg.section, text)}
            level={level}
            applyErrors={applyErrors}
          />
          {level === "upstream" ? (
            <ParamExpressionsEditor
              rows={value.request_params ?? []}
              onChange={(rows) => onChange({ ...value, request_params: rows })}
            />
          ) : (
            <GlobalParamsReadOnlyNotice rows={value.request_params ?? []} />
          )}
        </div>
      )}
    </fieldset>
  );
}

export function TransformsEditor({
  upstreamId,
  onDirtyChange,
}: {
  upstreamId: string;
  /** dirty 状态上抛给页面（upstream_detail）：页签圆点、切页签确认与离页守卫共用（W4-G）。 */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const loaded = useQuery({
    queryKey: ["upstream-transforms", upstreamId],
    queryFn: async (): Promise<UpstreamTransforms> => {
      const data = await controlPlane.upstreams.getTransforms(upstreamId);
      return data.transforms ?? EMPTY_DOCUMENT;
    },
  });
  // 参数表达式跟着模型条目下发：渠道没有模型时渲染不出条目，给一条不阻塞保存的提示。
  const modelCount = useQuery({
    queryKey: ["upstream-model-count", upstreamId],
    queryFn: async (): Promise<number> => {
      // page_size 只有 25/50/100/200 四档（后端校验），取最小档只要 total。
      const page = await controlPlane.models.listUpstreamModels({
        pageSize: 25,
        filters: { upstream_id: upstreamId },
      });
      return page.total;
    },
  });

  const [draft, setDraft] = useState<UpstreamTransforms | null>(null);
  const [blockingIssues, setBlockingIssues] = useState(0);
  // G-04B：非法/未应用的 JSON 文本不改 draft；包装层必须单独接住并并入页签圆点、切页签确认与离页守卫。
  const [unappliedJson, setUnappliedJson] = useState(false);
  // 保存成功后重挂编辑器：JSON 文本、视图与未应用问题一起复位（与旧行为一致）。
  const [editorEpoch, setEditorEpoch] = useState(0);
  const [preview, setPreview] = useState<TransformPreviewResult | null>(null);
  const [sampleForm, setSampleForm] = useState<SampleFormState>(DEFAULT_SAMPLE);
  const [sampleErrors, setSampleErrors] = useState<string[]>([]);
  const [sampleResult, setSampleResult] = useState<TransformSampleResult | null>(null);

  const value = draft ?? loaded.data ?? null;
  /** 预览/保存实际提交的文档：空白占位行只存在于本地草稿。 */
  const filtered = useMemo(() => (value ? withoutBlankRules(value) : null), [value]);
  /** dirty 按 canonical wire 语义比较：空白占位行、wire null 字段与等价格式不算未保存修改。 */
  const dirty = useMemo(() => {
    if (!value || !loaded.data) return false;
    return !transformsDocumentEqual(value, loaded.data);
  }, [value, loaded.data]);

  const hasUnsavedTransforms = transformsEditorDirty({
    canonicalDirty: dirty,
    unapplied: unappliedJson,
  });
  useEffect(() => {
    onDirtyChange?.(hasUnsavedTransforms);
  }, [hasUnsavedTransforms, onDirtyChange]);
  // 卸载时复位上抛的 dirty：切页签/保存成功后页面级状态不留脏标记。
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // 只有当前视图的问题阻塞操作：可视化视图下，JSON 面板里尚未应用的非法文本不可见，
  // 不能因此永久禁用预览/保存（W8 复审 B1）。JSON 视图的问题仍然阻塞并在面板内提示。
  const blocked = blockingIssues > 0;

  const previewMut = useMutation({
    mutationFn: (input: UpstreamTransforms) =>
      controlPlane.upstreams.previewTransforms(upstreamId, input),
    onSuccess: (result) => setPreview(result),
    onError: (error) => toast.error("预览编译失败", { description: errorMessage(error) }),
  });

  const saveMut = useMutation({
    mutationFn: (input: UpstreamTransforms) =>
      controlPlane.upstreams.saveTransforms(upstreamId, input),
    onSuccess: () => {
      setDraft(null);
      setEditorEpoch((epoch) => epoch + 1);
      setPreview(null);
      setSampleResult(null);
      void queryClient.invalidateQueries({ queryKey: ["upstream-transforms", upstreamId] });
    },
  });
  // 被网关校验拒绝时后端把原文放在 details.errors（422）：toast 只显示一句概述，
  // 这里逐行摊开，用户才知道是哪一行写错了。
  const saveRejection = saveMut.error instanceof ApiError ? saveMut.error.errorLines() : [];
  const saveFeedback = useSaveFeedback(saveMut, {
    describeApplied: () => "改写规则已保存并下发，基座网关已确认",
    idleButtonLabel: "保存全部",
  });

  const sampleMut = useMutation({
    mutationFn: (input: TransformSampleInput) =>
      controlPlane.upstreams.sampleTransforms(upstreamId, input),
    onSuccess: (result) => setSampleResult(result),
    onError: (error) => setSampleErrors([errorMessage(error)]),
  });

  if (loaded.isPending) return <Skeleton className="h-64 w-full" />;
  if (loaded.isError || !value)
    return <div className="text-2sm text-danger-text">改写规则加载失败</div>;

  const document = value;

  const runPreview = () => {
    if (!filtered) return;
    previewMut.mutate(filtered);
  };

  /** 样例测试：先在前端校验粘贴格式，再交给后端同一 codec 在内存中回放。 */
  const runSample = () => {
    const requestHeaders = parseHeaderLines(sampleForm.requestHeaders);
    const requestBody = parseJsonSample(sampleForm.requestBody, "请求体");
    const responseHeaders = parseHeaderLines(sampleForm.responseHeaders);
    const responseBody = parseJsonSample(sampleForm.responseBody, "响应体");
    const errors = [
      requestHeaders.error,
      requestBody.error,
      responseHeaders.error,
      responseBody.error,
    ].filter((item): item is string => Boolean(item));
    setSampleErrors(errors);
    setSampleResult(null);
    if (errors.length > 0 || !filtered) return;
    sampleMut.mutate({
      transforms: { ...filtered },
      request: {
        headers: requestHeaders.headers,
        body: requestBody.value,
      } satisfies TransformSamplePhase,
      response: {
        headers: responseHeaders.headers,
        body: responseBody.value,
      } satisfies TransformSamplePhase,
    });
  };

  const saveBlockedReason = saveFeedback.locked
    ? saveFeedback.verifying
      ? "正在刷新核对服务端最新规则，完成前不能再次保存；请稍候…"
      : "上次保存结果待核对：先点上方「刷新核对」，确认服务端有没有保存，完成前不能再次保存"
    : blocked
      ? "先修正校验问题再保存"
      : !dirty
        ? "没有未保存的修改"
        : "保存全部规则（空白占位行不保存）";

  return (
    <div className="space-y-3">
      <ReadOnlyBlock
        title="系统默认规则"
        lines={["删除出站头 server 与 x-powered-by（代理指纹），对所有上游固定生效"]}
      />
      <ReadOnlyBlock
        title="响应改写默认条件：无"
        lines={[
          "用户平台不再注入 response.code < 400 守卫，管理用户写的改写行原样生效",
          "要只改成功响应，请自行加一行 response.code < 400 条件；错误体是否改写由管理用户决定",
        ]}
      />
      {/* pr-1.5：页签内容区（overflow-y-auto）右缘贴边，给按钮焦点描边留出余量（规范 15.2、6.2）。 */}
      <div className="flex flex-wrap items-center justify-end gap-2 pr-1.5">
        <Button
          variant="secondary"
          size="sm"
          disabled={blocked || previewMut.isPending}
          title={blocked ? "先修正校验问题再预览" : "编译预览下发内容，不落库"}
          onClick={runPreview}
        >
          <ACTION_ICONS.dryRun className="h-3.5 w-3.5" /> 预览编译
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={!dirty || blocked || saveMut.isPending || saveFeedback.locked}
          title={saveBlockedReason}
          onClick={() => {
            if (filtered && !saveMut.isPending && !saveFeedback.locked) saveMut.mutate(filtered);
          }}
        >
          <ACTION_ICONS.save className="h-3.5 w-3.5" /> {saveFeedback.buttonLabel}
        </Button>
      </div>

      <SaveFeedback feedback={saveFeedback} className="mb-2" />

      {saveRejection.length > 0 && (
        <Alert variant="danger" data-slot="transforms-save-rejection">
          <AlertDescription>
            <p className="font-medium">
              基座网关拒绝了这份配置，未保存（旧配置继续服务）。下面是校验器原文，按行修正后重新保存：
            </p>
            <ul className="mt-1 space-y-0.5 font-mono text-2xs">
              {saveRejection.map((line, index) => (
                <li key={index} className="break-all">
                  {line}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      <TransformsDocumentEditor
        key={editorEpoch}
        value={document}
        onChange={setDraft}
        onBlockingIssuesChange={setBlockingIssues}
        onUnappliedChange={setUnappliedJson}
        upstreamModelCount={modelCount.data}
        applyErrors={saveRejection}
      />

      {preview && (
        <Card size="compact">
          <CardHeader className="flex items-center justify-between">
            <CardTitle>编译预览</CardTitle>
            <Badge tone="info">不落库</Badge>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="text-2xs text-faint">下发前的规则文档（已过滤空白行）：</div>
            <pre className="max-h-48 overflow-auto rounded-md bg-surface-2/60 p-2 font-mono text-2xs text-body">
              {JSON.stringify(preview.before, null, 2)}
            </pre>
            <div className="text-2xs text-faint">编译后的 transformations：</div>
            <pre className="max-h-64 overflow-auto rounded-md bg-surface-2/60 p-2 font-mono text-2xs text-body">
              {JSON.stringify(preview.after, null, 2)}
            </pre>
            {preview.skipped.length > 0 && (
              <div className="text-2xs text-warning-text">跳过：{preview.skipped.join("；")}</div>
            )}
            {preview.notes.length > 0 && (
              <div className="space-y-0.5 text-2xs text-faint">
                {preview.notes.map((note) => (
                  <div key={note}>· {note}</div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex items-center justify-between">
          <CardTitle>样例测试</CardTitle>
          <Badge tone="neutral">不访问上游 · 不落库</Badge>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-2xs text-faint">
            粘贴请求/响应 headers 与 JSON body，用当前规则在内存中回放，列出字段修改前后
            diff；不会调用真实上游，也不会保存。
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-2">
              <div className="text-2xs font-medium text-body">请求样例</div>
              <SampleTextarea
                label="请求头（每行 Name: Value）"
                rows={3}
                value={sampleForm.requestHeaders}
                onChange={(next) => setSampleForm((prev) => ({ ...prev, requestHeaders: next }))}
              />
              <SampleTextarea
                label="请求体（JSON，留空表示没有 body）"
                rows={6}
                value={sampleForm.requestBody}
                onChange={(next) => setSampleForm((prev) => ({ ...prev, requestBody: next }))}
              />
            </div>
            <div className="space-y-2">
              <div className="text-2xs font-medium text-body">响应样例</div>
              <SampleTextarea
                label="响应头（每行 Name: Value）"
                rows={3}
                value={sampleForm.responseHeaders}
                onChange={(next) => setSampleForm((prev) => ({ ...prev, responseHeaders: next }))}
              />
              <SampleTextarea
                label="响应体（JSON，留空表示没有 body）"
                rows={6}
                value={sampleForm.responseBody}
                onChange={(next) => setSampleForm((prev) => ({ ...prev, responseBody: next }))}
              />
            </div>
          </div>

          {sampleErrors.length > 0 && (
            <Alert variant="danger">
              <AlertDescription>
                <div className="font-medium">样例格式有误，未执行回放</div>
                <div className="mt-1 space-y-0.5">
                  {sampleErrors.map((message) => (
                    <div key={message} className="text-2xs">
                      {message}
                    </div>
                  ))}
                </div>
              </AlertDescription>
            </Alert>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={sampleMut.isPending || blocked}
              title={blocked ? "先修正校验问题再运行样例" : "用当前规则回放粘贴的样例"}
              onClick={runSample}
            >
              <ACTION_ICONS.dryRun className="h-3.5 w-3.5" />{" "}
              {sampleMut.isPending ? "回放中…" : "运行样例"}
            </Button>
            <span className="text-2xs text-faint">
              使用当前编辑中的规则（空白占位行不参与），不需要先保存。
            </span>
          </div>

          {sampleResult && (
            <div className="space-y-2 rounded-md border border-border bg-surface-2/40 p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-2xs font-medium text-body">字段差异</span>
                <span className="text-2xs text-faint">
                  共 {String(sampleResult.diff.length)} 处
                </span>
              </div>
              {sampleResult.diff.length === 0 ? (
                <div className="text-2xs text-faint">
                  样例中没有字段被这套规则改写（before 与 after 相同）。
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <div className="grid min-w-[36rem] grid-cols-[7rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2 border-b border-border pb-1 text-2xs text-faint">
                    <span>段落</span>
                    <span>字段</span>
                    <span>修改前</span>
                    <span>修改后</span>
                  </div>
                  {sampleResult.diff.map((item, index) => (
                    <div
                      key={index}
                      className="grid min-w-[36rem] grid-cols-[7rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2 border-b border-border/50 py-1 text-2xs"
                    >
                      <span className="text-body">{sectionTitle(item.segment)}</span>
                      <span className="truncate font-mono text-title" title={item.path}>
                        {item.path}
                      </span>
                      <span className="break-all font-mono text-faint">
                        {formatSampleValue(item.before)}
                      </span>
                      <span className="break-all font-mono text-success-text">
                        {formatSampleValue(item.after)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <details className="text-2xs text-faint">
                <summary className="cursor-pointer">查看回放后的完整快照</summary>
                <pre className="mt-1 max-h-64 overflow-auto rounded-md bg-surface-2/60 p-2 font-mono text-2xs text-body">
                  {JSON.stringify(sampleResult.after, null, 2)}
                </pre>
              </details>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
