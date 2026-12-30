import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { Boxes, ChevronDown, Paperclip, Send, Square, X } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { fmtFileSize } from "@/lib/format";
import type { PlaygroundAttachment } from "@/lib/chat";
import { cn } from "@/lib/utils";

const ACCEPT =
  ".txt,.md,.markdown,.json,.jsonl,.csv,.tsv,.log,.yaml,.yml,.xml,.html,.css,.js,.jsx,.ts,.tsx,.py,.go,.rs,.sh,.sql,.toml,.ini,text/*";

/**
 * 输入框随内容增高（规范 20.10、交底 §8）：最少 3 行、最多 8 行，再长在框内滚动。
 * 8 行是交底定的取值（维护者可否决）；3 行是规范 7.4 对文本域的最小行数。
 */
export const COMPOSER_MIN_ROWS = 3;
export const COMPOSER_MAX_ROWS = 8;

/** 量输入框高度用的度量：一行的高度、上下内边距、上下边框（单位 px）。 */
export interface ComposerTextareaMetrics {
  lineHeight: number;
  paddingBlock: number;
  borderBlock: number;
}

/** 计算样式里量高度要用的字段：浏览器传 CSSStyleDeclaration，单测传普通对象。 */
export type ComposerTextareaStyle = Pick<
  CSSStyleDeclaration,
  "lineHeight" | "paddingTop" | "paddingBottom" | "borderTopWidth" | "borderBottomWidth"
>;

/** 从计算样式读度量；行高不是像素值（如 normal）时返回 null，退回浏览器默认高度。 */
// 纯函数导出给单测直接断言（react-refresh 只认组件导出，这里显式豁免，同 pages/logs.tsx）。
// eslint-disable-next-line react-refresh/only-export-components
export function composerTextareaMetrics(
  style: ComposerTextareaStyle,
): ComposerTextareaMetrics | null {
  const lineHeight = Number.parseFloat(style.lineHeight);
  const paddingBlock =
    Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
  const borderBlock =
    Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.borderBottomWidth);
  if (![lineHeight, paddingBlock, borderBlock].every(Number.isFinite)) return null;
  return { lineHeight, paddingBlock, borderBlock };
}

/**
 * 输入框高度（border-box，px）：内容在 3 至 8 行之间随行数增高，超过 8 行停在 8 行。
 * scrollHeight 含内边距、不含边框，所以补上 borderBlock 才是 CSS height。返回数字而不是
 * 带单位的字符串，px 只在写 style 那一处出现，源码里不写死视觉尺寸。
 */
// eslint-disable-next-line react-refresh/only-export-components
export function composerTextareaHeight(
  scrollHeight: number,
  metrics: ComposerTextareaMetrics,
): number {
  const frame = metrics.paddingBlock + metrics.borderBlock;
  const min = metrics.lineHeight * COMPOSER_MIN_ROWS + frame;
  const max = metrics.lineHeight * COMPOSER_MAX_ROWS + frame;
  return Math.min(Math.max(scrollHeight + metrics.borderBlock, min), max);
}

/** 发送键判定用的按键信息：React 的键盘事件与普通对象都能传。 */
export interface ComposerKeyEvent {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  keyCode: number;
}

/** Enter 发送；Shift/Alt + Enter 换行；输入法组合中一律不发送（规范 15.2）。 */
// eslint-disable-next-line react-refresh/only-export-components
export function isComposerSendShortcut(event: ComposerKeyEvent): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  return event.key === "Enter" && !event.shiftKey && !event.altKey;
}

/** 客户端用布局副作用量高度，避免内容先溢出再回弹；SSR（单测）里退化成 useEffect。 */
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  onFiles: (files: FileList | null) => void;
  onRemoveAttachment: (index: number) => void;
  attachments: PlaygroundAttachment[];
  streaming: boolean;
  disabled: boolean;
  modelReady: boolean;
  model: string;
  thinkingLabel: string;
  onOpenModels: () => void;
}

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  onFiles,
  onRemoveAttachment,
  attachments,
  streaming,
  disabled,
  modelReady,
  model,
  thinkingLabel,
  onOpenModels,
}: ComposerProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  /** 按内容重算输入框高度：读计算样式 → 收回高度 → 量内容 → 写回 3 至 8 行之间的高度。 */
  const fitTextareaToContent = useCallback(() => {
    const node = textareaRef.current;
    if (!node) return;
    const metrics = composerTextareaMetrics(window.getComputedStyle(node));
    if (!metrics) return;
    // 先把高度收回到内容高度再量，否则 scrollHeight 会被上一帧写死的高度撑住。
    node.style.height = "auto";
    node.style.height = composerTextareaHeight(node.scrollHeight, metrics) + "px";
  }, []);

  useIsomorphicLayoutEffect(() => {
    fitTextareaToContent();
  }, [fitTextareaToContent, value]);

  useEffect(() => {
    // 视口宽窄变化会改变换行与行数；内容没变也要重量一次。
    window.addEventListener("resize", fitTextareaToContent);
    return () => window.removeEventListener("resize", fitTextareaToContent);
  }, [fitTextareaToContent]);

  return (
    <div className="shrink-0 border-t border-border bg-surface px-4 py-3">
      <div className="mx-auto w-full max-w-3xl">
        {attachments.length > 0 ? (
          <div className="mb-2 flex flex-wrap gap-1">
            {attachments.map((file, index) => (
              <Badge key={file.name + "-" + index} tone="neutral" className="gap-1 pr-0.5">
                <Paperclip className="h-3 w-3" />
                <span className="max-w-40 truncate" title={file.name}>{file.name}</span>
                <span className="tnum text-faint">{fmtFileSize(file.size)}</span>
                <IconButton
                  variant="ghost"
                  size="inline"
                  aria-label={"移除附件 " + file.name}
                  onClick={() => onRemoveAttachment(index)}
                >
                  <X />
                </IconButton>
              </Badge>
            ))}
          </div>
        ) : null}

        <Textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (
              isComposerSendShortcut({
                key: event.key,
                shiftKey: event.shiftKey,
                altKey: event.altKey,
                isComposing: event.nativeEvent.isComposing,
                keyCode: event.keyCode,
              })
            ) {
              event.preventDefault();
              if (!disabled) onSend();
              return;
            }
            if (event.key === "Escape" && streaming) {
              event.preventDefault();
              onStop();
            }
          }}
          rows={COMPOSER_MIN_ROWS}
          placeholder={
            modelReady
              ? "输入消息，Enter 发送，Shift + Enter 换行"
              : "请先在“选择模型”中选择公开模型"
          }
          // 高度由内容决定，关掉手动拖拽；超过 8 行时由 textarea 自己滚动。
          className="resize-none overflow-y-auto"
          aria-label="消息输入框"
        />

        <Input
          ref={fileRef}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          aria-label="添加文本附件"
          onChange={(event) => {
            onFiles(event.target.files);
            event.target.value = "";
          }}
        />

        <div className="mt-2 flex items-center gap-2 text-2xs text-faint">
          <IconButton
            variant="ghost"
            size="sm"
            title="添加文本附件"
            aria-label="添加文本附件"
            disabled={disabled}
            onClick={() => fileRef.current?.click()}
          >
            <Paperclip />
          </IconButton>

          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              className="min-w-0 flex-1 shrink gap-1.5"
              title="选择公开模型与思考等级"
              onClick={onOpenModels}
            >
              <Boxes className="h-3.5 w-3.5" />
              <span className="min-w-0 flex-1 truncate">{model || "选择模型"}</span>
              <span className="hidden text-2xs text-faint sm:inline">· {thinkingLabel}</span>
              <ChevronDown className="h-3 w-3 opacity-60" />
            </Button>
            {/* 动作槽同时保留两颗按钮的占位宽度：发送↔停止切换时宽度不变，模型按钮不被挤动。 */}
            <div className="grid shrink-0 grid-cols-1">
              <Button
                size="sm"
                className={cn(
                  "col-start-1 row-start-1 w-full",
                  streaming && "invisible pointer-events-none",
                )}
                onClick={onSend}
                disabled={disabled || streaming}
                aria-hidden={streaming || undefined}
                tabIndex={streaming ? -1 : undefined}
              >
                <Send className="h-3.5 w-3.5" />
                发送
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className={cn(
                  "col-start-1 row-start-1 w-full",
                  !streaming && "invisible pointer-events-none",
                )}
                onClick={onStop}
                disabled={!streaming}
                aria-hidden={!streaming || undefined}
                tabIndex={streaming ? undefined : -1}
              >
                <Square className="h-3.5 w-3.5" />
                停止生成
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
