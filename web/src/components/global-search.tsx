import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { roleLabel } from "@/components/governance/roles";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  composePaletteGroups,
  paletteObjectPath,
  paletteShortcut,
  type PaletteGroup,
  type SearchHit,
} from "@/lib/command-palette";
import { controlPlane } from "@/lib/control-plane";
import {
  collectPalettePages,
  paletteEmptyMessage,
  paletteLimitNotice,
  palettePreviewNotice,
  type PalettePageLoader,
} from "@/lib/palette-search";
import { usePermissions } from "@/lib/permissions";

/** 输入停下后再切到跨页对象检索，避免每个按键都跑一次全量翻页。 */
const PALETTE_SEARCH_DEBOUNCE_MS = 200;

/**
 * 全局搜索的一类对象集合（F21）：
 * - 打开时（关键词为空，mode=preview）只取首批预览，打开即快；
 * - 输入关键词并停下后（mode=all）沿 next_offset 拉全到每类上限，之后本地关键词过滤，
 *   因此名称在后续页也搜得到；达到上限时集合带 limited=true，由界面如实提示未全量。
 * 每类的 queryKey 挂在各资源既有前缀下（[key, "palette", mode]）：跨页全量结果在本次
 * 打开的后续输入里直接复用，页面改动后的 invalidateQueries(["upstreams"] 等) 也会一起失效。
 */
function usePaletteCollection<T>(
  key: string,
  enabled: boolean,
  mode: "preview" | "all",
  load: PalettePageLoader<T>,
) {
  const loadRef = useRef(load);
  loadRef.current = load;
  return useQuery({
    queryKey: [key, "palette", mode],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      collectPalettePages((args) => loadRef.current(args), {
        full: mode === "all",
        signal,
      }),
  });
}

function HitGroup({
  heading,
  hits,
  onPick,
}: {
  heading: string;
  hits: SearchHit[];
  onPick: (path: string) => void;
}) {
  if (hits.length === 0) return null;
  return (
    <CommandGroup heading={heading}>
      {hits.map((hit) => (
        <CommandItem key={hit.id} value={hit.id} onSelect={() => onPick(hit.path)}>
          <span className="truncate">{hit.label}</span>
          <span className="ml-auto truncate pl-3 text-2xs text-faint">{hit.detail}</span>
        </CommandItem>
      ))}
    </CommandGroup>
  );
}

/** 分组渲染：空分组不渲染；组间用分隔线。导出给单测核对动作组的渲染结构。 */
export function PaletteGroupList({
  groups,
  onPick,
}: {
  groups: PaletteGroup[];
  onPick: (path: string) => void;
}) {
  return (
    <>
      {groups.map((group, index) =>
        group.items.length > 0 ? (
          <div key={group.heading}>
            {index > 0 ? <CommandSeparator /> : null}
            <HitGroup heading={group.heading} hits={group.items} onPick={onPick} />
          </div>
        ) : null,
      )}
    </>
  );
}

export function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const { can } = usePermissions();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 规范 8.1：⌘K / Ctrl+K 开关面板，/ 打开面板并聚焦搜索（输入框里按 / 不抢）。
      const action = paletteShortcut(event, event.target as HTMLElement | null);
      if (action === null) return;
      event.preventDefault();
      if (action === "toggle") setOpen((prev) => !prev);
      else setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    // 打开就把焦点落到搜索框（/ 键的意义所在）：Radix 的自动聚焦落在弹层容器上，
    // 打字进的是容器，这里显式落一次。
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  /** 防抖后的关键词：空串走预览模式，非空走跨页全量检索。关闭时清零。 */
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    if (!open) {
      setDebouncedQuery("");
      return;
    }
    const trimmed = query.trim();
    if (trimmed === "") {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), PALETTE_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [open, query]);
  const searchMode: "preview" | "all" = debouncedQuery === "" ? "preview" : "all";
  const pendingDebounce = open && query.trim() !== debouncedQuery;

  // 只在打开时拉取；六类对象都按页面读权限门控（规范 7.10）：无对应权限不发请求、
  // 不出现分组，也不让无关的 403 把整个面板打成「加载失败」。
  const canSearchUpstreams = open && can("upstreams:read");
  const canSearchUpstreamModels = open && can("upstream_models:read");
  const canSearchPublicModels = open && can("public_models:read");
  const canSearchApiKeys = open && can("apikeys:read");
  const canSearchUsers = open && can("users:read");
  const canSearchRoles = open && can("roles:read");
  const upstreams = usePaletteCollection(
    "upstreams",
    canSearchUpstreams,
    searchMode,
    ({ offset, pageSize, signal }) => controlPlane.upstreams.list({ pageSize, offset }, { signal }),
  );
  const upstreamModels = usePaletteCollection(
    "upstream-models",
    canSearchUpstreamModels,
    searchMode,
    ({ offset, pageSize, signal }) =>
      controlPlane.models.listUpstreamModels({ pageSize, offset }, { signal }),
  );
  const publicModels = usePaletteCollection(
    "public-models",
    canSearchPublicModels,
    searchMode,
    ({ offset, pageSize, signal }) =>
      controlPlane.models.listPublicModels({ pageSize, offset }, { signal }),
  );
  const apiKeys = usePaletteCollection(
    "api-keys",
    canSearchApiKeys,
    searchMode,
    ({ offset, pageSize, signal }) => controlPlane.clientKeys.list({ pageSize, offset }, { signal }),
  );
  const users = usePaletteCollection(
    "users",
    canSearchUsers,
    searchMode,
    ({ offset, pageSize, signal }) => controlPlane.users.list({ pageSize, offset }, { signal }),
  );
  const roles = usePaletteCollection(
    "roles",
    canSearchRoles,
    searchMode,
    async ({ offset, pageSize, signal }) => {
      const page = await controlPlane.roles.list({ pageSize, offset }, { signal });
      // 角色接口不分页（后端一次返回全部，只回 items/total）：补齐列表信封形状；
      // next_offset=null 表示这一页就是全部，collectPalettePages 不会再翻页。
      return { items: page.items, total: page.total, total_capped: false, next_offset: null };
    },
  );

  const queries = [upstreams, upstreamModels, publicModels, apiKeys, users, roles];
  const enabledQueries = queries.filter((item) => item.isEnabled);
  const failed = enabledQueries.find((item) => item.isError);
  const loading =
    pendingDebounce ||
    enabledQueries.some((item) => item.isPending || item.isFetching || item.isPlaceholderData);
  const retrying = enabledQueries.some((item) => item.isError && item.isFetching);
  const showLoading = pendingDebounce || (loading && (failed === undefined || retrying));
  const sources = [
    { heading: "上游", enabled: canSearchUpstreams, data: upstreams.data },
    { heading: "上游模型", enabled: canSearchUpstreamModels, data: upstreamModels.data },
    { heading: "公开模型", enabled: canSearchPublicModels, data: publicModels.data },
    { heading: "密钥管理", enabled: canSearchApiKeys, data: apiKeys.data },
    { heading: "用户", enabled: canSearchUsers, data: users.data },
    { heading: "角色", enabled: canSearchRoles, data: roles.data },
  ];
  const limitedHeadings = sources
    .filter((source) => source.enabled && source.data?.limited === true)
    .map((source) => source.heading);
  const previewIncomplete = sources.some(
    (source) => source.enabled && source.data !== undefined && !source.data.complete,
  );
  const limitNotice = searchMode === "all" ? paletteLimitNotice(limitedHeadings) : null;
  const previewNotice = searchMode === "preview" && previewIncomplete ? palettePreviewNotice() : null;
  const emptyText = paletteEmptyMessage(searchMode === "all" ? limitedHeadings : []);

  // 动作、运维、跳到页面三组排在最前（命令面板惯例，票 153）：回车直接执行；
  // 新建用各列表页认识的 ?new=1，运维动作落到该动作所在的页签。
  // 无权限的条目在 composePaletteGroups 里就过滤掉，整组为空时不渲染（规范 7.10）。
  const groups = composePaletteGroups(query, can, [
    {
      heading: "上游",
      items: canSearchUpstreams
        ? (upstreams.data?.items ?? []).map<SearchHit>((row) => ({
            id: "upstream-" + row.id,
            label: row.name,
            detail: row.base_url,
            path: paletteObjectPath.upstream(row.id),
            keywords: [row.name, row.alias, row.base_url, row.api_style].filter(Boolean).join(" "),
          }))
        : [],
    },
    {
      heading: "上游模型",
      items: canSearchUpstreamModels
        ? (upstreamModels.data?.items ?? []).map<SearchHit>((row) => ({
            id: "upstream-model-" + row.id,
            label: row.name,
            detail: [row.upstream_name, row.model_type].filter(Boolean).join(" · "),
            path: paletteObjectPath.upstreamModel(row.id),
            keywords: [row.name, row.upstream_name, row.model_type].filter(Boolean).join(" "),
          }))
        : [],
    },
    {
      heading: "公开模型",
      items: canSearchPublicModels
        ? (publicModels.data?.items ?? []).map<SearchHit>((row) => ({
            id: "public-model-" + row.id,
            label: row.name,
            detail: row.routing_mode,
            path: paletteObjectPath.publicModel(row.id, can("public_models:write")),
            keywords: [row.name, row.routing_mode, row.note].filter(Boolean).join(" "),
          }))
        : [],
    },
    {
      heading: "密钥管理",
      items: canSearchApiKeys
        ? (apiKeys.data?.items ?? []).map<SearchHit>((row) => ({
            id: "api-key-" + row.id,
            label: row.mask,
            detail: [row.key_suffix, row.status].filter(Boolean).join(" · "),
            path: paletteObjectPath.clientKey(row.id),
            keywords: [row.mask, row.key_suffix, row.user_id, row.status].filter(Boolean).join(" "),
          }))
        : [],
    },
    {
      heading: "用户",
      items: canSearchUsers
        ? (users.data?.items ?? []).map<SearchHit>((row) => ({
            id: "user-" + row.id,
            label: row.name,
            detail: [row.username, roleLabel(row.role)].filter(Boolean).join(" · "),
            path: paletteObjectPath.user(row.id),
            keywords: [row.name, row.username, row.role].filter(Boolean).join(" "),
          }))
        : [],
    },
    {
      heading: "角色",
      items: canSearchRoles
        ? (roles.data?.items ?? []).map<SearchHit>((row) => ({
            id: "role-" + row.id,
            label: row.name,
            detail: [row.key, row.member_count + " 名成员"].filter(Boolean).join(" · "),
            // W10 票62：角色管理并进用户管理的角色页签。
            path: paletteObjectPath.role(row.id),
            keywords: [row.name, row.key, row.description].filter(Boolean).join(" "),
          }))
        : [],
    },
  ]);
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  const footerScope = limitNotice ? "（已加载范围内）" : previewNotice ? "（当前显示）" : "";

  const pick = (path: string) => {
    setOpen(false);
    navigate(path);
  };

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className="gap-2 border-control-border bg-surface font-normal text-faint hover:text-body"
        title="全局搜索（⌘K / Ctrl+K）"
        onClick={() => setOpen(true)}
      >
        <Search className="h-4 w-4" />
        <span className="hidden text-2sm sm:inline">搜索</span>
        <kbd className="hidden rounded border border-border-strong bg-surface-2 px-1 text-2xs text-muted-foreground sm:inline">
          ⌘K
        </kbd>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg" showCloseButton={false}>
          <DialogTitle className="sr-only">全局搜索</DialogTitle>
          <DialogDescription className="sr-only">
            搜索上游、模型、连接密钥、用户与角色，或执行动作、跳到页面；↑↓ 选择，回车执行。
          </DialogDescription>
          <Command shouldFilter={false}>
            <CommandInput
              ref={inputRef}
              placeholder="搜索上游 / 模型 / 连接密钥 / 用户 / 角色，或执行动作…"
              value={query}
              onValueChange={setQuery}
            />
            <CommandList>
              {showLoading ? (
                <div role="status" className="py-6 text-center text-2sm text-faint">
                  正在搜索…
                </div>
              ) : null}
              {!showLoading && failed ? (
                <div className="space-y-1 py-6 text-center text-2sm text-danger-text">
                  <div>
                    加载失败：{failed.error instanceof Error ? failed.error.message : "未知错误"}
                  </div>
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto px-0 text-2xs underline underline-offset-2"
                    onClick={() =>
                      void Promise.all(
                        enabledQueries
                          .filter((item) => item.isError)
                          .map((item) => item.refetch()),
                      )
                    }
                  >
                    重试
                  </Button>
                </div>
              ) : null}
              {!showLoading && !failed ? (
                <>
                  <CommandEmpty>{emptyText}</CommandEmpty>
                  <PaletteGroupList groups={groups} onPick={pick} />
                </>
              ) : null}
            </CommandList>
            {!showLoading && !failed ? (
              <div className="space-y-1 border-t border-border px-3 py-2 text-2xs text-faint">
                {previewNotice ? <p>{previewNotice}</p> : null}
                {limitNotice ? <p className="text-warning-text">{limitNotice}</p> : null}
                <p>
                  共 {total} 条{footerScope} · ↑↓ 选择 · 回车跳转 · Esc 关闭
                </p>
              </div>
            ) : null}
          </Command>
        </DialogContent>
      </Dialog>
    </>
  );
}
