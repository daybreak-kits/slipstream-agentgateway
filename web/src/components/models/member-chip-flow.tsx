import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Check, ChevronDown, GripVertical, Plus, Search } from "lucide-react";

import {
  type MemberChip,
  conditionalMultiKeyHint,
  memberChipLabel,
  memberLabeler,
  memberLayers,
} from "@/components/models/member-chip";
import {
  swapMemberSlots,
  type MemberDraft,
  nextPriority,
} from "@/components/models/member-drafts";
import { MODEL_TYPES } from "@/components/models/model-vocab";
import { PUBLIC_STATE_LABELS, type PublicState } from "@/components/models/public-state";
import { AsyncCombobox, type AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HoverInfo } from "@/components/ui/hover-info";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { ACTION_ICONS } from "@/lib/icons";
import { MAX_PAGE_SIZE } from "@/lib/page-size";
import { useUpstreams } from "@/lib/use-upstreams";
import { cn } from "@/lib/utils";
import type { ListEnvelope } from "@/lib/control-plane/types";
import type { ModelTarget, RoutingMode, UpstreamModel } from "@/types";

/** 分层提示：同层语义随渲染策略变化（failover 平权 / weighted 比例 / conditional 顺序）。 */
const LAYER_NOTES: Record<RoutingMode, string> = {
  failover: "同层 P2C 平权（带偏置随机）",
  weighted: "同层按权重整数比例分配",
  conditional: "按条件表达式顺序 first-match",
};

/**
 * 行内字段提示：行内编辑只渲染当前策略适用的字段（票15）——priority 永远在；
 * weight 仅 weighted、when 仅 conditional，其余模式完全不渲染（不是 disabled 摆着）。
 * W7 票05：提示不再挂在输入框 title 上，收进行内展开区（「更多配置」）。
 */
const FIELD_HINTS = {
  priority: "优先级：数值小优先；同值即同层",
  weight: "权重：整数比例，如 1 与 3 = 1:3（仅加权分流模式使用）",
  when: "条件：CEL 谓词；末位留空即兜底（仅条件路由模式使用）",
} as const;

/**
 * 成员卡列模板（W9：底部成员编辑改为横向小卡片，每张卡都有优先级/权重/条件与删除按钮）；
 * 窄屏同一套 DOM 退化为卡片堆叠，模板只在 lg 以上生效。
 * 列：拖动 | 优先级 | 权重 | 条件 | 成员/上游（含展开） | 移除。
 */
const ROW_GRID = "lg:grid-cols-[2rem_4.5rem_4.5rem_minmax(6.5rem,1fr)_minmax(0,1.15fr)_2rem]";

export interface MemberChipFlowProps {
  members: MemberDraft[];
  /** 服务端 targets 的 id → 展示名兜底（票82：已是「上游名/模型名」全名，上游模型列表不含被删的引用行时仍可显示）。 */
  fallbackNames: Map<string, string>;
  mode: RoutingMode;
  onChange: (next: MemberDraft[]) => void;
  /** 候选上游模型：输入即搜索，每次只取 25 条并可翻下一页（票 53）。 */
  load: (args: AsyncComboboxLoadArgs) => Promise<ListEnvelope<UpstreamModel>>;
  /** 上游模型已关闭的成员 id：这些成员留在配置里但不会进下发配置，行上要标出来。 */
  closedMembers?: Set<string>;
  /**
   * 已保存公开模型的成员（F35）：E20 告警按服务端当前的 upstream_name 解析上游，
   * 不依赖本次会话是否点选过候选。保存成功/加载最新后随服务端行一起更新。
   */
  savedTargets?: readonly (Pick<ModelTarget, "upstream_model_id" | "upstream_name"> &
    Partial<Pick<ModelTarget, "enabled" | "upstream_model_enabled">>)[];
}

/** 窄屏卡片模式下的行内字段标签（桌面由表头提供，lg 起隐藏）。 */
function CellLabel({ children }: { children: ReactNode }) {
  return <span className="mb-1 block text-2xs text-faint lg:hidden">{children}</span>;
}

/** 单元格的窄屏卡片定位：首行放 chevron/成员/移除，输入整行铺开；lg 起回归表格列。 */
const CELL_CARD = "col-span-3 col-start-1 lg:col-auto lg:row-auto";
const CELL_CARD_ROW1 = "lg:col-auto lg:row-auto";

interface MemberRowProps {
  chip: MemberChip;
  mode: RoutingMode;
  expanded: boolean;
  /** 该成员的上游模型已关闭：这个成员还在配置里，但不会进下发配置。 */
  closed: boolean;
  onToggle: () => void;
  onPatch: (patch: Partial<MemberDraft>) => void;
  onRemove: () => void;
  dragging: boolean;
  dropTarget: boolean;
  onDragStart: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onDragMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onDragEnd: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onDragCancel: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onDragKey: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
}

interface DragState {
  pointerId: number;
  sourceId: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  overId: string | null;
}

/** 已选成员表格行：输入前置（优先级 → 权重/表达式 → 成员/上游），chevron 展开更多配置；脏态走页头体系（整页单 PATCH）。 */
function MemberRow({
  chip,
  mode,
  expanded,
  closed,
  onToggle,
  onPatch,
  onRemove,
  dragging,
  dropTarget,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDragCancel,
  onDragKey,
}: MemberRowProps) {
  const { member } = chip;
  return (
    <div
      role="row"
      data-slot="member-row"
      data-upstream-model-id={member.upstream_model_id}
      data-index={chip.index}
      data-fallback={chip.fallback ? "true" : "false"}
      data-dragging={dragging ? "true" : undefined}
      data-drop-target={dropTarget ? "true" : undefined}
      className={cn(
        // 单一表格容器内的连续行：行间只有 border-t，没有行级边框/圆角/外边距/独立底色。
        "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 px-3 py-2 hover:bg-[var(--row-hover)]",
        "lg:items-center lg:gap-2",
        ROW_GRID,
        dragging && "bg-primary-soft/50 opacity-60",
        dropTarget && "bg-primary-soft/60 ring-2 ring-primary ring-inset",
      )}
    >
      <div role="cell" className={cn("flex items-center", CELL_CARD_ROW1)}>
        <Button
          variant="ghost"
          size="sm"
          data-slot="member-row-drag"
          aria-label={"拖动调整成员位置：" + chip.label}
          title="拖到另一成员行可对换优先级、权重、条件；聚焦后按 ↑ / ↓ 与相邻成员对换"
          draggable={false}
          className={cn(
            "h-8 w-8 touch-none select-none px-0 text-faint hover:cursor-grab hover:text-body",
            dragging && "cursor-grabbing text-primary-text",
          )}
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          onPointerCancel={onDragCancel}
          onLostPointerCapture={onDragCancel}
          onKeyDown={onDragKey}
        >
          <GripVertical aria-hidden="true" className="h-4 w-4" />
        </Button>
      </div>
      <div role="cell" className={cn("min-w-0", CELL_CARD, "row-start-2")}>
        <CellLabel>优先级</CellLabel>
        <Input
          aria-label="优先级"
          inputMode="numeric"
          placeholder="1"
          title={FIELD_HINTS.priority}
          className="w-full tnum"
          value={member.priority}
          onChange={(event) => onPatch({ priority: event.target.value })}
        />
      </div>
      {/* W9：每张成员卡都展示优先级/权重/条件三项；非当前策略的字段禁用（不隐藏），
          让「这张卡能配什么」一眼可见，也不会让行高随策略变化。 */}
      <div role="cell" className={cn("min-w-0", CELL_CARD, "row-start-3")}>
        <CellLabel>权重</CellLabel>
        <Input
          aria-label="权重"
          inputMode="numeric"
          placeholder="0"
          title={FIELD_HINTS.weight}
          className="w-full tnum"
          value={member.weight}
          disabled={mode !== "weighted"}
          onChange={(event) => onPatch({ weight: event.target.value })}
        />
      </div>
      <div role="cell" className={cn("min-w-0", CELL_CARD, "row-start-4")}>
        <CellLabel>条件</CellLabel>
        <Input
          aria-label="条件"
          placeholder={'request.tier == "pro"'}
          title={FIELD_HINTS.when}
          className="w-full"
          value={member.when}
          disabled={mode !== "conditional"}
          onChange={(event) => onPatch({ when: event.target.value })}
        />
      </div>
      <div role="cell" className={cn("min-w-0 lg:min-w-24", CELL_CARD_ROW1)}>
        <div className="flex min-w-0 items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            data-slot="member-row-expand"
            aria-expanded={expanded}
            aria-label={(expanded ? "收起更多配置 " : "展开更多配置 ") + chip.label}
            title={expanded ? "收起更多配置" : "展开更多配置"}
            className="h-7 w-7 shrink-0 px-0 text-faint hover:text-body"
            onClick={onToggle}
          >
            <ChevronDown
              aria-hidden="true"
              className={cn("h-3.5 w-3.5 transition-transform", expanded && "rotate-180")}
            />
          </Button>
          {mode === "conditional" ? (
            <span
              data-slot="chip-order"
              title={"顺序 " + chip.order}
              className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-surface-2 px-1 text-2xs text-faint tnum"
            >
              {chip.order}
            </span>
          ) : null}
          <span
            data-slot="member-row-label"
            title={chip.label}
            className="min-w-0 truncate font-mono text-2sm text-body"
          >
            {chip.label}
          </span>
          {chip.fallback ? (
            <Badge tone="info" data-slot="chip-fallback">
              末位兜底
            </Badge>
          ) : null}
          {closed ? (
            <Badge
              tone="warning"
              data-slot="chip-closed"
              title="上游模型已关闭，这个成员不会进下发配置"
            >
              不会下发
            </Badge>
          ) : null}
        </div>
      </div>
      <div role="cell" className={cn("flex items-center justify-end", CELL_CARD_ROW1)}>
        <Button
          variant="ghost"
          size="sm"
          data-slot="member-row-remove"
          className="shrink-0 text-faint hover:bg-danger-soft hover:text-danger-text"
          title="移除成员"
          aria-label={"移除 " + chip.label}
          onClick={onRemove}
        >
          <ACTION_ICONS.clear aria-hidden="true" className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}

interface MemberRowDetailProps {
  chip: MemberChip;
  upstreamName: string;
  typeLabel: string;
  hint: string;
}

/** 行展开区（更多配置）：承接未来扩展字段；当前放上游渠道/模型类型/成员 ID 与当前策略字段说明。 */
function MemberRowDetail({ chip, upstreamName, typeLabel, hint }: MemberRowDetailProps) {
  return (
    <div role="row" data-slot="member-row-detail" className="bg-surface-2/40 px-3 py-2">
      <div role="cell">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-2xs">
          <dt className="shrink-0 text-faint">上游渠道</dt>
          <dd className="min-w-0 truncate text-body">{upstreamName}</dd>
          <dt className="shrink-0 text-faint">模型类型</dt>
          <dd className="min-w-0 text-body">{typeLabel}</dd>
          <dt className="shrink-0 text-faint">成员 ID</dt>
          <dd className="min-w-0 break-all font-mono text-body">{chip.member.upstream_model_id}</dd>
          <dt className="shrink-0 text-faint">字段说明</dt>
          <dd className="min-w-0 text-body">{hint}</dd>
        </dl>
      </div>
    </div>
  );
}

/**
 * 候选行「是否对外」的文案（W11 票 83）：状态由后端按「有没有启用的直连别名」派生，
 * 行上带 public_state；这里只做文案，不按名字拼、也不自己算。
 * 口径与公开模型页的公开状态列一致：公开 = 外部可直接调用它的直连别名，其余都是灰点。
 */
const PUBLIC_STATE_NOTES: Record<PublicState, string> = {
  public: "公开：外部可直接调用它的直连别名",
  internal: "仅内部：外部调不到它的直连别名，自家公开模型的路由组合照常可用",
  custom: "自定义：直连别名被删除或改成了多成员组合，外部调不到它",
};

/** 后端没给 public_state（字段缺省）时按未知处理：灰点，绝不当成公开。 */
const UNKNOWN_PUBLIC_STATE_NOTE = "对外状态未知：接口没有返回公开状态，不能判断外部能否直接调用它";

/** 候选行对外标识：短标签（进 chip 的可访问名称）+ 悬浮说明 + 是否可直调（决定点的颜色）。 */
function candidatePublicState(state: PublicState | undefined): {
  label: string;
  note: string;
  publiclyCallable: boolean;
} {
  if (state === undefined) {
    return { label: "对外状态未知", note: UNKNOWN_PUBLIC_STATE_NOTE, publiclyCallable: false };
  }
  return {
    label: PUBLIC_STATE_LABELS[state],
    note: PUBLIC_STATE_NOTES[state],
    publiclyCallable: state === "public",
  };
}

/**
 * 候选行右侧的对外标识（W11 票 83 收尾）：彩点 + 悬浮说明，鼠标/键盘/触屏三路都读得到
 * （统一走 HoverInfo，不用原生 title）。点本身不进 Tab 序列——候选常有上百条，不能每条
 * 再加一个焦点落点；状态同时写进 chip 的可访问名称，读屏照样听得到。
 */
export function CandidatePublicStateMark({ state }: { state: PublicState | undefined }) {
  const view = candidatePublicState(state);
  return (
    <HoverInfo side="top" align="end" label={view.note} content={view.note}>
      <span
        tabIndex={-1}
        data-slot="member-candidate-public-state"
        data-public-state={state ?? "unknown"}
        className="inline-flex h-3 w-3 shrink-0 items-center justify-center"
      >
        <span
          aria-hidden="true"
          className={cn(
            "h-1.5 w-1.5 rounded-full",
            view.publiclyCallable ? "bg-success" : "bg-faint",
          )}
        />
      </span>
    </HoverInfo>
  );
}

interface MemberCandidateListProps {
  load: (args: AsyncComboboxLoadArgs) => Promise<ListEnvelope<UpstreamModel>>;
  members: MemberDraft[];
  groupByUpstream: boolean;
  onAdd: (model: UpstreamModel) => void;
  onRemove: (id: string) => void;
}

/**
 * 右栏可点击候选：首屏直接展示服务端第一页（25 条），点击加入左侧；
 * 已加入的行保留原位并显示勾选，再点一次移除；上方 AsyncCombobox 仍用于快速精确搜索。
 * 这样既保留票 53 的服务端分页预算，也恢复「点选而不是逐个搜」的主路径。
 */
function MemberCandidateList({
  load,
  members,
  groupByUpstream,
  onAdd,
  onRemove,
}: MemberCandidateListProps) {
  const [items, setItems] = useState<UpstreamModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    const loadAll = async () => {
      const collected: UpstreamModel[] = [];
      const seen = new Set<string>();
      let offset = 0;
      for (let pageNo = 0; pageNo < 20; pageNo += 1) {
        const page = await loadRef.current({
          query: "",
          offset,
          pageSize: MAX_PAGE_SIZE,
          signal: controller.signal,
        });
        if (!mountedRef.current || controller.signal.aborted) return;
        for (const model of page.items) {
          if (!seen.has(model.id)) {
            seen.add(model.id);
            collected.push(model);
          }
        }
        const next = page.next_offset ?? null;
        if (next === null) break;
        offset = next;
      }
      setItems(collected);
    };

    void loadAll()
      .catch((reason: unknown) => {
        if (!mountedRef.current || controller.signal.aborted) return;
        setError(reason instanceof Error && reason.message ? reason.message : "候选加载失败");
      })
      .finally(() => {
        if (mountedRef.current && !controller.signal.aborted) setLoading(false);
      });
    return () => {
      mountedRef.current = false;
      controller.abort();
    };
  }, []);

  const selectedIds = useMemo(
    () => new Set(members.map((member) => member.upstream_model_id)),
    [members],
  );

  const groups = useMemo(() => {
    if (!groupByUpstream) return [["全部候选", items] as const];
    const grouped = new Map<string, UpstreamModel[]>();
    for (const model of items) {
      const key = model.upstream_name || "未命名上游";
      const bucket = grouped.get(key);
      if (bucket) bucket.push(model);
      else grouped.set(key, [model]);
    }
    return [...grouped.entries()];
  }, [groupByUpstream, items]);

  return (
    <div data-slot="member-candidates" className="rounded-md border border-border bg-surface">
      <div className="flex items-center justify-between gap-2 border-b border-border px-2.5 py-2">
        <span className="flex min-w-0 items-center gap-1.5 text-2xs font-medium text-body">
          <Search aria-hidden="true" className="h-3 w-3 shrink-0 text-faint" />
          候选（{items.length}）
        </span>
        {/* 票83：候选名右侧圆点的图例——绿点外部可直调，其余（仅内部/自定义/未知）调不到。 */}
        <span className="flex shrink-0 items-center gap-1 text-2xs text-faint">
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-success" />
          外部可直调
          <span aria-hidden="true" className="ml-1 h-1.5 w-1.5 rounded-full bg-faint" />
          外部调不到
        </span>
      </div>
      {loading ? (
        <p className="px-2.5 py-3 text-2xs text-faint">加载候选…</p>
      ) : error ? (
        <p className="px-2.5 py-3 text-2xs text-danger-text">{error}</p>
      ) : items.length === 0 ? (
        <p className="px-2.5 py-3 text-2xs text-faint">没有匹配的上游模型</p>
      ) : (
        <ul className="space-y-2 p-1.5">
          {groups.map(([group, models]) => (
            <li key={group}>
              {groupByUpstream ? (
                <div className="mb-1 flex items-center justify-between gap-2 px-1">
                  <span className="min-w-0 truncate text-2xs font-medium text-body">{group}</span>
                  <span className="shrink-0 text-2xs text-faint">{models.length}</span>
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-1 xl:grid-cols-3">
                {models.map((model) => {
                  const selected = selectedIds.has(model.id);
                  const label = memberChipLabel(model.upstream_name, model.name);
                  // 票83：候选行带上后端派生的 public_state；缺省按未知处理，不当成公开。
                  const publicState: PublicState | undefined = model.public_state;
                  const stateLabel = candidatePublicState(publicState).label;
                  return (
                    <div key={model.id} className="flex min-w-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        data-slot="member-candidate-chip"
                        data-upstream-model-id={model.id}
                        data-selected={selected ? "true" : "false"}
                        data-public-state={publicState ?? "unknown"}
                        aria-pressed={selected}
                        aria-label={
                          (selected ? "取消选择成员 " : "加入成员 ") +
                          label +
                          "（" +
                          stateLabel +
                          "）"
                        }
                        title={label}
                        onClick={() => (selected ? onRemove(model.id) : onAdd(model))}
                        className={cn(
                          "h-8 min-w-0 flex-1 justify-start gap-1.5 rounded-control border px-2 text-left font-normal",
                          selected
                            ? "border-primary/50 bg-primary-soft/60 text-title hover:bg-primary-soft"
                            : "border-control-border bg-surface text-body hover:bg-surface-2",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                            selected
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-control-border text-faint",
                          )}
                        >
                          {selected ? (
                            <Check className="h-2.5 w-2.5" />
                          ) : (
                            <Plus className="h-2.5 w-2.5" />
                          )}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-2xs">{label}</span>
                      </Button>
                      <CandidatePublicStateMark state={publicState} />
                    </div>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="border-t border-border px-2.5 py-1.5 text-2xs text-faint">
        共 {items.length} 个候选；点击图标加入，再点一次移除。
      </p>
    </div>
  );
}

/**
 * 成员编排左 6 右 6（W7 ticket 05 表格化）：左栏已选成员是输入前置的表格
 * （优先级/权重/表达式在前，成员信息靠后），按 priority 升序逐行展示，行内只渲染
 * 并允许编辑当前策略字段（failover 只 priority、weighted 加 weight、conditional
 * 加 when，非当前策略字段完全不渲染）；每行有显式 chevron 展开区承接更多配置。
 * 右栏候选按上游渠道分组 chip，候选始终保留原位——点击加入原地灰显、+ 变 ×，
 * 再点灰态候选取消选择；左侧已选只能点行内 × 移除。窄屏（<lg）同一套 DOM 退化为
 * 卡片堆叠，不引入横向滚动。改 priority 即换层；拖动或聚焦手柄按 ↑/↓ 时由
 * member-drafts.swapMemberSlots 对换成员身份与三项路由配置，conditional 的空条件
 * 始终留在末位。保存语义不变：草稿 members 与整页一起走单 PATCH，脏态由页头
 * DirtyCount 呈现；Pointer Events 只负责手柄命中与自动滚动，不引入拖拽库。
 */
export function MemberChipFlow({
  members,
  fallbackNames,
  mode,
  onChange,
  load,
  closedMembers,
  savedTargets,
}: MemberChipFlowProps) {
  const upstreams = useUpstreams();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [groupByUpstream, setGroupByUpstream] = useState(true);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [dragNotice, setDragNotice] = useState("");
  const dragRef = useRef<DragState | null>(null);
  const memberListRef = useRef<HTMLDivElement | null>(null);
  // 票 53：候选改为服务端搜索后，只缓存用户选中过的行用于展示名/上报名/类型；
  // 其余已有成员用服务端 targets 拼好的「上游名/模型名」兜底（票82），不再要求一次取回全部上游模型。
  const [known, setKnown] = useState<Map<string, UpstreamModel>>(() => new Map());
  const knownModels = useMemo(() => [...known.values()], [known]);

  const labelOf = useMemo(
    () => memberLabeler(knownModels, fallbackNames),
    [knownModels, fallbackNames],
  );
  const layers = useMemo(() => memberLayers(members, labelOf, mode), [members, labelOf, mode]);
  const chips = useMemo(() => layers.flatMap((layer) => layer.chips), [layers]);
  const modelById = known;
  const typeLabelOf = useMemo(() => {
    const labels = new Map(MODEL_TYPES.map((item) => [item.value, item.label]));
    return (upstreamModelId: string) => {
      const model = modelById.get(upstreamModelId);
      return model ? (labels.get(model.model_type) ?? model.model_type) : "未记录";
    };
  }, [modelById]);
  // 三张策略字段都常驻在卡片上，展开区的字段说明给出全部三项的中文口径。
  const hint = FIELD_HINTS.priority + "；" + FIELD_HINTS.weight + "；" + FIELD_HINTS.when;
  const e20Hint = useMemo(
    () =>
      mode === "conditional"
        ? conditionalMultiKeyHint(members, knownModels, upstreams, savedTargets)
        : null,
    [mode, members, knownModels, upstreams, savedTargets],
  );

  const updateByIndex = (index: number, patch: Partial<MemberDraft>) => {
    onChange(members.map((member, i) => (i === index ? { ...member, ...patch } : member)));
  };
  const removeByIndex = (index: number) => {
    onChange(members.filter((_, i) => i !== index));
  };
  const addModel = (upstreamModelId: string) => {
    onChange([
      ...members,
      {
        upstream_model_id: upstreamModelId,
        priority: String(nextPriority(members)),
        weight: "",
        when: "",
      },
    ]);
  };
  const swapByIds = (sourceId: string, targetId: string) => {
    const source = chips.find((chip) => chip.member.upstream_model_id === sourceId);
    const target = chips.find((chip) => chip.member.upstream_model_id === targetId);
    if (source === undefined || target === undefined || sourceId === targetId) return;
    const next = swapMemberSlots(members, sourceId, targetId);
    if (next === members) return;
    onChange(next);
    setDragNotice(
      "已将 " + source.label + " 与 " + target.label + " 对换：" +
        source.label + " 现在第 " + target.order + " 位，优先级 " + target.member.priority + "；" +
        target.label + " 现在第 " + source.order + " 位，优先级 " + source.member.priority + "。",
    );
  };
  const moveByKeyboard = (sourceId: string, direction: -1 | 1) => {
    const position = chips.findIndex((chip) => chip.member.upstream_model_id === sourceId);
    const target = position < 0 ? undefined : chips[position + direction];
    if (target === undefined) {
      setDragNotice(direction < 0 ? "已在第一位，不能再上移。" : "已在最后一位，不能再下移。");
      return;
    }
    swapByIds(sourceId, target.member.upstream_model_id);
  };
  const updateDragOver = useCallback((x: number, y: number) => {
    const current = dragRef.current;
    if (current === null || !current.active) return;
    const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-slot="member-row"]');
    const overId = hit?.getAttribute("data-upstream-model-id") ?? null;
    if (overId === current.overId) return;
    current.overId = overId;
    setDrag({ ...current });
  }, []);
  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>, chip: MemberChip) => {
    if (event.button !== 0 || !event.isPrimary || dragRef.current !== null) return;
    event.preventDefault();
    const next: DragState = {
      pointerId: event.pointerId,
      sourceId: chip.member.upstream_model_id,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      overId: null,
    };
    dragRef.current = next;
    event.currentTarget.focus({ preventScroll: true });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 指针已失效时浏览器会拒绝捕获；后续 move/up 找不到会话即自然取消。
    }
  };
  const moveDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = dragRef.current;
    if (current === null || event.pointerId !== current.pointerId) return;
    current.x = event.clientX;
    current.y = event.clientY;
    if (!current.active) {
      if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < 5) return;
      current.active = true;
      const source = chips.find((chip) => chip.member.upstream_model_id === current.sourceId);
      setDragNotice("正在拖动 " + (source?.label ?? "成员") + "，移到目标成员行后松开即可对换。");
      setDrag({ ...current });
    }
    event.preventDefault();
    updateDragOver(event.clientX, event.clientY);
  };
  const finishDrag = (event: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const current = dragRef.current;
    if (current === null || event.pointerId !== current.pointerId) return;
    dragRef.current = null;
    setDrag(null);
    if (cancelled || !current.active || current.overId === null) return;
    if (current.overId !== current.sourceId) swapByIds(current.sourceId, current.overId);
  };
  const dragging = drag?.active === true;
  useEffect(() => {
    if (!dragging) return;
    // 成员板自身不再内部滚动：沿 DOM 找唯一负责页面/表单纵向滚动的祖先。
    let scroller: HTMLElement | null = memberListRef.current?.parentElement ?? null;
    while (scroller !== null) {
      const overflow = window.getComputedStyle(scroller).overflowY;
      if ((overflow === "auto" || overflow === "scroll") && scroller.scrollHeight > scroller.clientHeight + 1) {
        break;
      }
      scroller = scroller.parentElement;
    }
    if (scroller === null) return;
    const scrollRegion: HTMLElement = scroller;
    let frame = 0;
    const tick = () => {
      const current = dragRef.current;
      if (current === null || !current.active) return;
      const bounds = scrollRegion.getBoundingClientRect();
      const edge = 36;
      const insideX = current.x >= bounds.left && current.x <= bounds.right;
      const up =
        insideX && current.y >= bounds.top && current.y < bounds.top + edge && scrollRegion.scrollTop > 0;
      const down =
        insideX &&
        current.y <= bounds.bottom &&
        current.y > bounds.bottom - edge &&
        scrollRegion.scrollTop + scrollRegion.clientHeight < scrollRegion.scrollHeight - 1;
      if (up || down) {
        scrollRegion.scrollTop += up ? -10 : 10;
        updateDragOver(current.x, current.y);
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [dragging, updateDragOver]);

  return (
    <div className="space-y-3" data-slot="member-chip-flow">
      <p className="sr-only" aria-live="polite" aria-atomic="true" data-slot="member-drag-status">
        {dragNotice}
      </p>
      {/* 桌面 xl 起左 6 右 6，较低宽度上下堆叠。两栏都随页面唯一纵向滚动区展开，
       * 不再各自套一个 60vh 的内部滚动；行拖到视口边缘时自动滚动该祖先。 */}
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-12" data-slot="member-board-grid">
        <section data-slot="member-board-left" className="min-w-0 xl:col-span-6">
          <div
            data-slot="member-column-head"
            data-column="left"
            className="mb-1.5 flex h-9 items-center justify-between gap-x-2 gap-y-1 overflow-hidden"
          >
            <h4 className="shrink-0 text-2sm font-medium text-title">已选成员</h4>
            <span className="min-w-0 truncate text-2xs text-faint">
              共 {members.length} 个成员，{layers.length} 层；{LAYER_NOTES[mode]}
            </span>
          </div>
          <div
            ref={memberListRef}
            data-slot="member-list"
            className="min-w-0"
          >
            {/* 已选成员是一张连续表格（用户反馈：行间留白让它像一排按钮）：
             * 整张表只有外层一圈圆角外框 + border，行间靠 border-t 分隔，行内不再
             * 自带边框/圆角/外边距/底色；悬停按规范 7.7 走 --row-hover。窄屏隐藏表头，
             * 回到卡片式堆叠（行内 CellLabel 补字段名），不引入横向滚动。 */}
            {members.length === 0 ? (
              <p
                className="rounded-md border border-dashed border-border p-3 text-2xs text-faint"
                data-slot="member-empty"
              >
                暂无成员；从右侧候选点击加入。
              </p>
            ) : (
              <div
                role="table"
                aria-label="已选成员"
                data-slot="member-table"
                className="w-full overflow-hidden rounded-card border border-border bg-surface"
              >
                <div
                  role="row"
                  data-slot="member-table-head"
                  className={cn(
                    "hidden h-9 items-center gap-2 border-b border-border bg-surface-2/60 px-3 lg:grid",
                    ROW_GRID,
                  )}
                >
                  <span role="columnheader" className="text-2xs font-medium text-faint">
                    拖动
                  </span>
                  <span role="columnheader" className="text-2xs font-medium text-faint">
                    优先级
                  </span>
                  <span role="columnheader" className="text-2xs font-medium text-faint">
                    权重
                  </span>
                  <span role="columnheader" className="text-2xs font-medium text-faint">
                    条件
                  </span>
                  <span role="columnheader" className="text-2xs font-medium text-faint">
                    成员 / 上游
                  </span>
                  <span role="columnheader" className="sr-only">
                    移除
                  </span>
                </div>
                {/* 表体：行间只留一条 border-t（divide-y），行本身无边框/圆角/外边距/底色。 */}
                <div
                  role="rowgroup"
                  data-slot="member-table-body"
                  className="divide-y divide-border"
                >
                  {chips.map((chip) => {
                    const memberId = chip.member.upstream_model_id;
                    const isDragging = dragging && drag.sourceId === memberId;
                    const isDropTarget =
                      dragging && drag.overId === memberId && drag.sourceId !== memberId;
                    return (
                    <Fragment key={memberId}>
                      <MemberRow
                        chip={chip}
                        mode={mode}
                        expanded={expandedId === memberId}
                        closed={closedMembers?.has(chip.member.upstream_model_id) ?? false}
                        onToggle={() =>
                          setExpandedId((current) => (current === memberId ? null : memberId))
                        }
                        onPatch={(patch) => updateByIndex(chip.index, patch)}
                        onRemove={() => removeByIndex(chip.index)}
                        dragging={isDragging}
                        dropTarget={isDropTarget}
                        onDragStart={(event) => startDrag(event, chip)}
                        onDragMove={moveDrag}
                        onDragEnd={(event) => finishDrag(event, false)}
                        onDragCancel={(event) => finishDrag(event, true)}
                        onDragKey={(event) => {
                          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                          event.preventDefault();
                          moveByKeyboard(memberId, event.key === "ArrowUp" ? -1 : 1);
                        }}
                      />
                      {expandedId === memberId ? (
                        <MemberRowDetail
                          chip={chip}
                          upstreamName={
                            modelById.get(chip.member.upstream_model_id)?.upstream_name ?? "未记录"
                          }
                          typeLabel={typeLabelOf(chip.member.upstream_model_id)}
                          hint={hint}
                        />
                      ) : null}
                    </Fragment>
                    );
                  })}
                </div>
              </div>
            )}

            {e20Hint !== null ? (
              <p className="mt-2 text-2xs text-warning-text" data-slot="e20-hint">
                {e20Hint}
              </p>
            ) : null}
          </div>
        </section>

        <section data-slot="member-board-right" className="min-w-0 xl:col-span-6">
          <div
            data-slot="member-column-head"
            data-column="right"
            className="mb-1.5 flex h-9 items-center justify-between gap-x-2 gap-y-1 overflow-hidden"
          >
            <h4 className="shrink-0 text-2sm font-medium text-title">添加候选成员</h4>
            <span className="hidden min-w-0 truncate text-2xs text-faint sm:inline">
              已加入 {members.length} 个成员
            </span>
          </div>
          <div
            data-slot="member-candidate-head"
            className="mb-1.5 hidden h-9 items-center justify-between gap-2 border-b border-border px-2 text-2xs font-medium text-faint lg:flex"
          >
            <span>输入即搜索上游模型</span>
            <label className="flex cursor-pointer items-center gap-1.5 font-normal">
              <span>选中即加入</span>
              <span className="text-faint">按上游分组</span>
              <Switch
                checked={groupByUpstream}
                onCheckedChange={setGroupByUpstream}
                aria-label="按上游分组"
              />
            </label>
          </div>
          <div className="mb-2" data-slot="member-candidate-search">
            <AsyncCombobox<UpstreamModel>
              placeholder="输入上游渠道或模型名搜索"
              searchPlaceholder="搜索上游模型名或上游渠道"
              emptyText="没有匹配的上游模型"
              ariaLabel="搜索上游渠道或模型"
              value=""
              load={load}
              getValue={(model) => model.id}
              getLabel={(model) => memberChipLabel(model.upstream_name, model.name)}
              getDescription={(model) =>
                model.model_type + (model.upstream_name ? " · " + model.upstream_name : "")
              }
              onSelectItem={(model) =>
                setKnown((current) => {
                  const next = new Map(current);
                  next.set(model.id, model);
                  return next;
                })
              }
              onChange={(modelId) => {
                if (modelId === "") return;
                if (members.some((member) => member.upstream_model_id === modelId)) return;
                addModel(modelId);
              }}
            />
          </div>
          <div data-slot="member-candidates" className="min-w-0">
            <MemberCandidateList
              load={load}
              members={members}
              groupByUpstream={groupByUpstream}
              onAdd={(model) => {
                setKnown((current) => {
                  const next = new Map(current);
                  next.set(model.id, model);
                  return next;
                });
                addModel(model.id);
              }}
              onRemove={(id) =>
                onChange(members.filter((member) => member.upstream_model_id !== id))
              }
            />
          </div>
        </section>
      </div>
    </div>
  );
}
