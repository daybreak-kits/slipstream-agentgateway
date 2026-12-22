import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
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
import { usePermissions } from "@/lib/permissions";
import { fetchRoles } from "@/lib/roles";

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

  // 只在打开时拉取；与页面共享同一组 queryKey，打开即命中缓存。
  // 六类对象都按页面读权限门控（规范 7.10）：无对应权限不发请求、不出现分组，
  // 也不让无关的 403 把整个面板打成「加载失败」（客户/分销商没有上游读权限）。
  const canSearchUpstreams = open && can("upstreams:read");
  const canSearchUpstreamModels = open && can("upstream_models:read");
  const canSearchPublicModels = open && can("public_models:read");
  const canSearchApiKeys = open && can("apikeys:read");
  const canSearchUsers = open && can("users:read");
  const canSearchRoles = open && can("roles:read");
  const upstreams = useQuery({
    queryKey: ["upstreams"],
    queryFn: async () => (await controlPlane.upstreams.list()).items,
    enabled: canSearchUpstreams,
  });
  const upstreamModels = useQuery({
    queryKey: ["upstream-models"],
    queryFn: async () => (await controlPlane.models.listUpstreamModels()).items,
    enabled: canSearchUpstreamModels,
  });
  const publicModels = useQuery({
    queryKey: ["public-models"],
    queryFn: async () => (await controlPlane.models.listPublicModels()).items,
    enabled: canSearchPublicModels,
  });
  const apiKeys = useQuery({
    queryKey: ["api-keys"],
    queryFn: async () => (await controlPlane.clientKeys.list()).items,
    enabled: canSearchApiKeys,
  });
  const users = useQuery({
    queryKey: ["users"],
    queryFn: async () => (await controlPlane.users.list()).items,
    enabled: canSearchUsers,
  });
  const roles = useQuery({
    queryKey: ["roles"],
    queryFn: fetchRoles,
    enabled: canSearchRoles,
  });

  const queries = [upstreams, upstreamModels, publicModels, apiKeys, users, roles];
  const loading = queries.some((query) => query.isPending && query.isEnabled);
  const failed = queries.find((query) => query.isEnabled && query.isError);

  // 动作、运维、跳到页面三组排在最前（命令面板惯例，票 153）：回车直接执行；
  // 新建用各列表页认识的 ?new=1，运维动作落到该动作所在的页签。
  // 无权限的条目在 composePaletteGroups 里就过滤掉，整组为空时不渲染（规范 7.10）。
  const groups = composePaletteGroups(query, can, [
    {
      heading: "上游",
      items: canSearchUpstreams
        ? (upstreams.data ?? []).map<SearchHit>((row) => ({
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
        ? (upstreamModels.data ?? []).map<SearchHit>((row) => ({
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
        ? (publicModels.data ?? []).map<SearchHit>((row) => ({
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
        ? (apiKeys.data ?? []).map<SearchHit>((row) => ({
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
        ? (users.data ?? []).map<SearchHit>((row) => ({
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
        ? (roles.data ?? []).map<SearchHit>((row) => ({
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

  const pick = (path: string) => {
    setOpen(false);
    navigate(path);
  };

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className="gap-2 border-border-strong bg-surface font-normal text-faint hover:text-body"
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
        <DialogContent className="overflow-hidden p-0" showCloseButton={false}>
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
              {loading ? (
                <div className="py-6 text-center text-2sm text-faint">正在加载…</div>
              ) : null}
              {!loading && failed ? (
                <div className="space-y-1 py-6 text-center text-2sm text-danger-text">
                  <div>
                    加载失败：{failed.error instanceof Error ? failed.error.message : "未知错误"}
                  </div>
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto px-0 text-2xs underline underline-offset-2"
                    onClick={() => void Promise.all(queries.map((query) => query.refetch()))}
                  >
                    重试
                  </Button>
                </div>
              ) : null}
              {!loading && !failed ? (
                <>
                  <CommandEmpty>没有匹配的结果</CommandEmpty>
                  <PaletteGroupList groups={groups} onPick={pick} />
                </>
              ) : null}
            </CommandList>
            {!loading && !failed ? (
              <div className="border-t border-border px-3 py-2 text-2xs text-faint">
                共 {total} 条 · ↑↓ 选择 · 回车跳转 · Esc 关闭
              </div>
            ) : null}
          </Command>
        </DialogContent>
      </Dialog>
    </>
  );
}
