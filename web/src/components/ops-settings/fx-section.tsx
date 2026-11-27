import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { SectionCard } from "@/components/governance/panel";
import { SettingsGrid, SettingsTile } from "@/components/settings/tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { DirtyFooter, DirtySaveButton } from "@/components/ui/dirty-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { controlPlane } from "@/lib/control-plane";
import { conflictNoticeOf } from "@/lib/control-plane/errors";
import { fmtMs } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import {
  SAVE_PENDING_LABEL,
  announceSaveApplied,
  announceSaveFailed,
  announceSavePartial,
  saveFailureReason,
} from "@/lib/save-feedback";
import { useDirtyFields } from "@/lib/use-dirty-fields";
import { useDirtyGuard } from "@/lib/use-dirty-guard";
import { SYSTEM_STATUS_QUERY_KEY } from "@/lib/use-runtime-status";

/** 汇率分区的查询键：保存与「立即同步」后要同时刷新设置、汇率表与系统状态。 */
export const FX_QUERY_KEY = ["settings", "fx"] as const;

const MODE_OPTIONS = [
  { value: "manual", label: "手动填写" },
  { value: "api", label: "接口自动获取" },
];

const EXTRACT_OPTIONS = [
  { value: "field", label: "按字段路径" },
  { value: "regex", label: "按正则（取第一个捕获组）" },
];

interface FxForm {
  mode: string;
  apiUrl: string;
  extractMode: string;
  rules: string;
}

interface RateDraft {
  currency: string;
  rate: string;
}

const EMPTY_FORM: FxForm = { mode: "manual", apiUrl: "", extractMode: "field", rules: "{}" };

/** micro-USD 折回「1 单位该币种折合多少美元」的可编辑文本。 */
function rateText(micro: number): string {
  return String(Number((micro / 1_000_000).toFixed(6)));
}

/** 输入文本折成 micro-USD；空/非正按无效处理。 */
function parseRate(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) return null;
  const micro = Math.round(value * 1_000_000);
  return micro > 0 ? micro : null;
}

function formOf(payload: { values: Record<string, string> } | undefined): FxForm {
  if (!payload) return EMPTY_FORM;
  return {
    mode: payload.values.fx_mode ?? "manual",
    apiUrl: payload.values.fx_api_url ?? "",
    extractMode: payload.values.fx_extract_mode ?? "field",
    rules: payload.values.fx_rules_json ?? "{}",
  };
}

/**
 * 运营设置·汇率（W10 票 68）：手动汇率表 + 接口来源 + 「立即同步」。
 *
 * 汇率一律按「1 单位该币种折合多少美元」记（美元是记账基准）；报表币种切换
 * 需要目标币种已有汇率，缺了就在这里补。接口来源只在后台任务里跑，这里的
 * 按钮是「马上跑一次」并把结果原样摊开：拉到几个币种、哪个没取到。
 */
export function FxSection({
  canWrite,
  reportCurrency,
}: {
  canWrite: boolean;
  reportCurrency: string;
}) {
  const queryClient = useQueryClient();
  const fx = useQuery({
    queryKey: FX_QUERY_KEY,
    queryFn: () => controlPlane.settings.getFxSettings(),
  });
  const data = fx.data;
  const baseline = useMemo(() => (data ? formOf(data) : null), [data]);
  const [form, setForm] = useState<FxForm>(EMPTY_FORM);
  const [rates, setRates] = useState<RateDraft[]>([]);
  const [newCurrency, setNewCurrency] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setForm(formOf(data));
    setRates(data.rates.map((row) => ({ currency: row.currency, rate: rateText(row.rate_micro) })));
  }, [data]);

  const serverRates = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of data?.rates ?? []) map.set(row.currency, row.rate_micro);
    return map;
  }, [data]);

  const invalidRates = rates.filter((row) => parseRate(row.rate) === null);
  const changedRates = rates.filter((row) => parseRate(row.rate) !== serverRates.get(row.currency));
  const formState = useDirtyFields(baseline, form);
  const dirtyCount = formState.dirtyCount + changedRates.length;
  const isDirty = dirtyCount > 0;
  const leaveGuard = useDirtyGuard(isDirty);

  const save = useMutation({
    mutationFn: () => {
      const values: Record<string, string> = {};
      if (baseline) {
        if (form.mode !== baseline.mode) values.fx_mode = form.mode;
        if (form.apiUrl !== baseline.apiUrl) values.fx_api_url = form.apiUrl;
        if (form.extractMode !== baseline.extractMode) {
          values.fx_extract_mode = form.extractMode;
        }
        if (form.rules !== baseline.rules) values.fx_rules_json = form.rules;
      }
      const rateBody: Record<string, number> = {};
      for (const row of changedRates) {
        const micro = parseRate(row.rate);
        if (micro !== null) rateBody[row.currency] = micro;
      }
      return controlPlane.settings.saveFxSettings({
        values,
        rates: rateBody,
        version: data?.versions.ops,
      });
    },
    onSuccess: () => {
      setError(null);
      announceSaveApplied("汇率设置已保存");
      void queryClient.invalidateQueries({ queryKey: FX_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
    onError: (mutationError) => {
      setError(
        conflictNoticeOf(mutationError) === null ? saveFailureReason(mutationError) : null,
      );
      announceSaveFailed(mutationError);
    },
  });

  const sync = useMutation({
    mutationFn: () => controlPlane.settings.syncFxNow(),
    onSuccess: (payload) => {
      const result = payload.result;
      if (payload.ok === false) {
        announceSaveFailed(new Error(payload.error ?? "同步失败"), payload.error ?? undefined);
      } else if ((result?.missing ?? []).length > 0) {
        announceSavePartial(
          "同步完成；" + (result?.missing ?? []).join("、") + " 取不到，沿用上一次的汇率",
        );
      } else {
        announceSaveApplied(result?.detail ?? "同步完成");
      }
      void queryClient.invalidateQueries({ queryKey: FX_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
      void queryClient.invalidateQueries({ queryKey: SYSTEM_STATUS_QUERY_KEY });
    },
    onError: (mutationError) => announceSaveFailed(mutationError),
  });

  const resetAll = () => {
    if (baseline) setForm(baseline);
    setRates(
      (data?.rates ?? []).map((row) => ({ currency: row.currency, rate: rateText(row.rate_micro) })),
    );
    setNewCurrency("");
    setError(null);
  };

  const addRate = () => {
    const code = newCurrency.trim().toUpperCase();
    if (!/^[A-Z]{2,8}$/.test(code)) {
      setError("币种代码要是 2-8 位大写字母（例如 CNY）");
      return;
    }
    if (rates.some((row) => row.currency === code)) return;
    setRates([...rates, { currency: code, rate: "" }]);
    setNewCurrency("");
    setError(null);
  };

  if (fx.isPending) {
    return <p className="text-2sm text-faint">读取汇率分区…</p>;
  }
  if (fx.isError) {
    return <p className="text-2sm text-danger-text">汇率分区加载失败：{fx.error.message}</p>;
  }

  const lastSync = data?.last_sync ?? null;
  const recentRuns = (data?.job.recent_runs ?? []).slice(-3).reverse();
  const missing = lastSync?.missing ?? [];

  return (
    <div className="space-y-3">
      <SectionCard
        title="汇率"
        description="汇率按「1 单位该币种折合多少美元」记录（美元是记账基准，恒为 1）。切换报表币种时经美元中转，不会重新解释已存的表。"
        actions={
          canWrite ? (
            <Button
              variant="outline"
              size="sm"
              disabled={sync.isPending}
              onClick={() => sync.mutate()}
            >
              <ACTION_ICONS.refresh className="h-3.5 w-3.5" />
              {sync.isPending ? "同步中…" : "立即同步"}
            </Button>
          ) : undefined
        }
      >
        <div className="space-y-3">
          <CurrentReportHint reportCurrency={reportCurrency} rates={rates} />
          <SettingsGrid className="xl:grid-cols-4">
            <SettingsTile
              title="汇率来源"
              hint="手动填写：用下面的汇率表；接口自动获取：后台任务按接口与规则拉取。"
            >
              <Select
                value={form.mode}
                onValueChange={(value) => setForm({ ...form, mode: value })}
                disabled={!canWrite}
              >
                <SelectTrigger className="h-8">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MODE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsTile>
            <SettingsTile
              title="接口地址"
              hint="http(s) 绝对地址，可带查询参数；不能含账号密码或锚点。取不到时沿用上一次的汇率。"
            >
              <Input
                className="h-8 font-mono"
                placeholder="https://fx.example.com/rates?key=…"
                aria-label="汇率接口地址"
                value={form.apiUrl}
                disabled={!canWrite || form.mode !== "api"}
                onChange={(event) => setForm({ ...form, apiUrl: event.target.value })}
              />
            </SettingsTile>
            <SettingsTile
              title="取值方式"
              hint="字段路径按点号取值（例如 rates.CNY）；正则对整份响应文本匹配，取第一个捕获组。"
            >
              <Select
                value={form.extractMode}
                onValueChange={(value) => setForm({ ...form, extractMode: value })}
                disabled={!canWrite || form.mode !== "api"}
              >
                <SelectTrigger className="h-8">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXTRACT_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsTile>
            <SettingsTile
              title="取值规则"
              hint="JSON 对象：币种 -> 规则。每条最长 200 个字符；正则不接受嵌套量词，匹配超时按取不到处理。"
            >
              <Textarea
                className="min-h-16 font-mono text-2xs"
                aria-label="汇率取值规则"
                value={form.rules}
                disabled={!canWrite || form.mode !== "api"}
                onChange={(event) => setForm({ ...form, rules: event.target.value })}
              />
            </SettingsTile>
          </SettingsGrid>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Label className="text-2sm font-medium text-title">汇率表</Label>
              <span className="text-2xs text-faint">
                每行填「1 单位该币种折合多少美元」；美元本身不需要填。
              </span>
            </div>
            <div className="space-y-1.5">
              {rates.length === 0 && (
                <p className="text-2xs text-faint">还没有汇率：先加一个币种（例如 CNY）。</p>
              )}
              {rates.map((row) => {
                const invalid = parseRate(row.rate) === null;
                const server = data?.rates.find((item) => item.currency === row.currency);
                return (
                  <div key={row.currency} className="flex flex-wrap items-center gap-2">
                    <span className="w-14 font-mono text-2sm text-title">{row.currency}</span>
                    <Input
                      className="h-8 w-40 tnum"
                      aria-label={row.currency + " 汇率"}
                      placeholder="例如 0.138889"
                      value={row.rate}
                      disabled={!canWrite}
                      onChange={(event) => {
                        setRates(
                          rates.map((item) =>
                            item.currency === row.currency
                              ? { ...item, rate: event.target.value }
                              : item,
                          ),
                        );
                      }}
                    />
                    <span className="text-2xs text-faint">美元 / 1 {row.currency}</span>
                    {server !== undefined && (
                      <Badge tone="neutral">
                        {server.source === "api" ? "接口" : "手动"} · {fmtMs(server.as_of_ms)}
                      </Badge>
                    )}
                    {invalid && <span className="text-2xs text-danger-text">要大于 0 的数字</span>}
                  </div>
                );
              })}
            </div>
            {canWrite && (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  className="h-8 w-28 font-mono uppercase"
                  aria-label="新增币种代码"
                  placeholder="CNY"
                  value={newCurrency}
                  onChange={(event) => setNewCurrency(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addRate();
                    }
                  }}
                />
                <Button variant="outline" size="sm" onClick={addRate}>
                  <ACTION_ICONS.add className="h-3.5 w-3.5" /> 添加币种
                </Button>
              </div>
            )}
          </div>

          {(lastSync !== null || recentRuns.length > 0) && (
            <div className="space-y-1 rounded-control border border-border bg-surface-2 p-2">
              <p className="text-2sm font-medium text-title">最近一次同步</p>
              {lastSync?.error ? (
                <p className="text-2xs text-danger-text">失败：{lastSync.error}</p>
              ) : (
                <p className="text-2xs text-faint">
                  {lastSync?.detail ?? "还没有同步过"}
                  {lastSync?.checked_at_ms ? " · " + fmtMs(lastSync.checked_at_ms) : ""}
                </p>
              )}
              {missing.length > 0 && (
                <p className="text-2xs text-warning-text">
                  取不到：{missing.join("、")}（沿用上一次的汇率）
                </p>
              )}
              {recentRuns.map((run) => (
                <p key={run.started_at_ms} className="text-2xs text-faint">
                  {fmtMs(run.started_at_ms)} · {run.ok ? (run.skipped ? "跳过" : "完成") : "失败"} ·{" "}
                  {run.summary}
                </p>
              ))}
            </div>
          )}

          <ConflictNotice
            error={save.error}
            onReload={() => {
              save.reset();
              setError(null);
              void queryClient.invalidateQueries({ queryKey: FX_QUERY_KEY });
            }}
            reloading={save.isPending}
          />
          {error !== null && <p className="text-2xs text-danger-text">这次没有生效：{error}</p>}
          {canWrite && (
            <DirtyFooter count={dirtyCount} onResetAll={resetAll} saving={save.isPending}>
              <DirtySaveButton
                dirty={isDirty && invalidRates.length === 0}
                pending={save.isPending}
                savingLabel={SAVE_PENDING_LABEL}
                onClick={() => save.mutate()}
              >
                保存汇率设置
              </DirtySaveButton>
            </DirtyFooter>
          )}
        </div>
      </SectionCard>
      {leaveGuard}
    </div>
  );
}

/** 报表币种没有汇率时的提示（美元是基准，不需要）。 */
function CurrentReportHint({
  reportCurrency,
  rates,
}: {
  reportCurrency: string;
  rates: RateDraft[];
}) {
  const known = reportCurrency === "USD" || rates.some((row) => row.currency === reportCurrency);
  if (!known) {
    return (
      <p className="text-2xs text-warning-text">
        报表币种 {reportCurrency} 还没有汇率：报表与账本暂时按各笔账本币种显示，补上这一行后才会折算。
      </p>
    );
  }
  return (
    <p className="text-2xs text-faint">
      当前报表币种 {reportCurrency}：报表、看板、账本按它折算并显示对应符号。
    </p>
  );
}
