import { useState } from "react";
import { Link } from "react-router-dom";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AsyncCombobox, type AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { chatParams } from "@/lib/chat";
import type { ReasoningLevel } from "@/lib/chat";
import { rememberPlaygroundModel } from "@/lib/playground";
import type { ListEnvelope } from "@/lib/control-plane/types";
import type { MyModelOut, PublicModel } from "@/types";

export interface ModelDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 服务端搜索的公开模型候选（票 53：输入即搜索、每页 25 条、可翻下一页）。 */
  load: (args: AsyncComboboxLoadArgs) => Promise<ListEnvelope<PublicModel>>;
  value: string;
  onSelect: (name: string) => void;
  thinkingMode: ReasoningLevel;
  onThinkingModeChange: (mode: ReasoningLevel) => void;
  /** 票18：当前模型的参数合集；档位按声明收敛，非 chat 模型不显示档位行。 */
  modelInfo?: MyModelOut | null;
}

/**
 * 选择公开模型（票 53）：候选不再一次性拉全量，改为 AsyncCombobox 的服务端搜索；
 * 最近使用仍记在本地，只用于回填选中文案。
 */
export function ModelDialog({
  open,
  onOpenChange,
  load,
  value,
  onSelect,
  thinkingMode,
  onThinkingModeChange,
  modelInfo,
}: ModelDialogProps) {
  const [picked, setPicked] = useState<PublicModel | null>(null);
  const showThinking = chatParams.isChatModel(modelInfo);
  const thinkingLevels = chatParams.thinkingOptions(modelInfo?.parameters.reasoning_levels);
  const thinkingLabel = chatParams.thinkingLabel(thinkingMode);

  const choose = (name: string) => {
    if (name === "") return;
    rememberPlaygroundModel(name);
    onSelect(name);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(30rem,calc(100vw-2rem))] gap-3">
        <DialogHeader className="text-left">
          <DialogTitle className="text-sm">选择公开模型</DialogTitle>
          <DialogDescription className="text-2xs leading-relaxed">
            输入模型名即时搜索（服务端分页，每页 25 条）；最近使用会置顶到本地记录。
          </DialogDescription>
        </DialogHeader>

        <AsyncCombobox<PublicModel>
          value={value}
          onChange={choose}
          onSelectItem={setPicked}
          load={load}
          getValue={(model) => model.name}
          getLabel={(model) => model.name}
          getDescription={(model) =>
            "目标 " + (model.target_count ?? 0) + " 个 · " + model.routing_mode
          }
          placeholder="搜索并选择公开模型"
          searchPlaceholder="搜索模型名"
          emptyText="没有匹配的模型"
          selectedLabel={value}
          ariaLabel="选择公开模型"
        />

        {value === "" ? (
          <p className="text-2xs text-faint">
            还没有可用模型？{" "}
            <Link to="/models?tab=public" onClick={() => onOpenChange(false)}>
              去创建公开模型
            </Link>
          </p>
        ) : null}

        <div className="space-y-2 border-t border-border pt-3">
          {showThinking ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-2xs text-faint">思考等级</span>
              {thinkingLevels.map((level) => (
                <Button
                  key={level}
                  size="sm"
                  variant={thinkingMode === level ? "primary" : "secondary"}
                  className="h-7 px-2 text-2xs"
                  onClick={() => onThinkingModeChange(level)}
                >
                  {chatParams.thinkingLabel(level)}
                </Button>
              ))}
            </div>
          ) : null}
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 text-2xs leading-relaxed text-faint">
              当前 {value || "未选择模型"} · 思考 {thinkingLabel}。 默认档不发送
              reasoning_effort；其余档位按值转发到上游。
            </p>
            <Badge tone="neutral" className="tnum">
              {picked?.name === value
                ? (picked.target_count ?? 0) + " 个目标"
                : "未选择"}
            </Badge>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
