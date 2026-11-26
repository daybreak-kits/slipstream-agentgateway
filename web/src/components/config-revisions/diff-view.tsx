import type { ConfigRevisionDiffOut } from "@/generated/contract";
import {
  diffLineGutter,
  diffLineSign,
  diffSideLabel,
  diffSummaryText,
  type DiffLineOp,
} from "@/lib/config-revisions/diff";
import { toneSoftBg, toneText, type SemanticTone } from "@/lib/semantic-tone";
import { cn } from "@/lib/utils";

const OP_TONES: Record<DiffLineOp, SemanticTone> = {
  same: "neutral",
  added: "success",
  removed: "danger",
};

const OP_LABELS: Record<DiffLineOp, string> = {
  same: "相同",
  added: "新增",
  removed: "删除",
};

/**
 * 文字对比的逐行视图（票 61）：两侧行号 + 增删标记 + 内容。
 *
 * 左侧是基准（另一条记录或当前运行版本），右侧是正在查看的版本：
 * 绿色（新增）表示右侧有这一行，红色（删除）表示右侧没有这一行。
 * 颜色只从语义色表取，不自己拼裸色值。
 */
export function DiffView({
  diff,
  className,
}: {
  diff: ConfigRevisionDiffOut;
  className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-faint">
        <span>
          左侧 <span className="text-body">{diffSideLabel(diff.left)}</span>（基准）
        </span>
        <span aria-hidden="true">→</span>
        <span>
          右侧 <span className="text-body">{diffSideLabel(diff.right)}</span>（这条版本）
        </span>
        <span className="ml-auto tnum text-body">{diffSummaryText(diff.summary)}</span>
      </div>
      <div className="max-h-80 overflow-auto rounded-md border border-border bg-surface">
        <table className="w-full border-collapse font-mono text-2xs leading-5">
          <thead>
            <tr className="sticky top-0 bg-surface-2 text-faint">
              <th className="w-10 px-1.5 py-1 text-right font-normal">左</th>
              <th className="w-10 px-1.5 py-1 text-right font-normal">右</th>
              <th className="w-6 px-1 py-1 font-normal">
                <span className="sr-only">增删标记</span>
              </th>
              <th className="px-2 py-1 text-left font-normal">内容</th>
            </tr>
          </thead>
          <tbody>
            {diff.lines.map((line, index) => {
              const gutter = diffLineGutter(line);
              const tone = OP_TONES[line.op];
              return (
                <tr
                  key={String(index)}
                  data-op={line.op}
                  className={line.op === "same" ? undefined : toneSoftBg(tone)}
                >
                  <td className="tnum px-1.5 text-right align-top text-faint select-none">
                    {gutter.left}
                  </td>
                  <td className="tnum px-1.5 text-right align-top text-faint select-none">
                    {gutter.right}
                  </td>
                  <td className={cn("px-1 text-center align-top select-none", toneText(tone))}>
                    {diffLineSign(line.op)}
                    <span className="sr-only">{OP_LABELS[line.op]}</span>
                  </td>
                  <td className="whitespace-pre px-2 align-top text-body">{line.text}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
