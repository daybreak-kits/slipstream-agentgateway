import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Trash2 } from "lucide-react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toast } from "@/lib/notify";

import { MetricCard } from "@/components/stat-card";
import { ConnectionTab } from "@/components/upstreams/connection-tab";
import { DiscoverModelsDialog } from "@/components/upstreams/discover-dialog";
import { LockedTabNotice, UpstreamModelsPanel } from "@/components/upstreams/models-panel";
import { useModelProbe } from "@/components/upstreams/model-probe";
import {
  API_STYLE_LABELS,
  UPSTREAM_TABS,
  classifyKeyAddError,
  probeKindLabel,
  probeStatusView,
  probeViewFromApiError,
  resolveUpstreamTab,
  type FailedPendingKey,
  type KeyTestResult,
  type PendingKey,
  type ProbeResultView,
  type UpstreamDraft,
  type UpstreamRow,
} from "@/components/upstreams/shared";
import { TransformsEditor } from "@/components/transforms/transforms-editor";
import { ActionButton } from "@/components/ui/action-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/layout/page-header";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { DetailList, DetailRow } from "@/components/ui/detail-row";
import { SaveBar } from "@/components/ui/dirty-field";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { TabBar } from "@/components/ui/tabs";
import { controlPlane } from "@/lib/control-plane";
import { useSetDetailTitle } from "@/lib/detail-title";
import { ApiError } from "@/lib/control-plane/errors";
import { loadUpstreamLatest } from "@/lib/control-plane/latest-row";
import { NewUpstreamUncertainAlert } from "@/components/upstreams/new-upstream-uncertain-alert";
import {
  NEW_UPSTREAM_UNVERIFIABLE_MESSAGE,
  loadVerifiedUpstreamRow,
} from "@/components/upstreams/upstream-reload";
import { ACTION_ICONS } from "@/lib/icons";
import {
  SaveFeedback,
  SaveSlowHint,
  SAVE_INCONSISTENT_TITLE,
  SAVE_PENDING_LABEL,
  announceSaveApplied,
  announceSaveFailed,
  saveFailureReason,
  uncertainWriteTitle,
  useSaveFeedback,
} from "@/lib/save-feedback";
import { useDirtyGuard } from "@/lib/use-dirty-guard";
import { formatDateTime, useTimezone } from "@/lib/time";
import { METRIC_ICONS } from "@/lib/metric-icons";
import { usePermissions } from "@/lib/permissions";

/** 新建走同一条路由（/upstreams/new）；保存成功后 replace 成真实 id。 */
const NEW_UPSTREAM_ID = "new";

function draftOf(row: UpstreamRow | null): UpstreamDraft {
  return {
    name: row?.name ?? "",
    alias: row?.alias ?? "",
    baseUrl: row?.base_url ?? "",
    apiStyle: row?.api_style ?? "auto",
    enabled: row?.enabled ?? true,
  };
}

function draftEquals(a: UpstreamDraft, b: UpstreamDraft): boolean {
  return (
    a.name === b.name &&
    a.alias === b.alias &&
    a.baseUrl === b.baseUrl &&
    a.apiStyle === b.apiStyle &&
    a.enabled === b.enabled
  );
}

export function UpstreamDetailPage() {
  const params = useParams();
  const rawId = params.id ?? "";
  const isNew = rawId === NEW_UPSTREAM_ID;
  const id = isNew ? "" : rawId;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const { can } = usePermissions();
  const canWrite = can("upstreams:write");
  // 发现候选只要求渠道维护权限（discover-models: upstreams:write）；导入会按已存快照自动兑入进价，
  // 后端 import-models 另要求 billing:cost（ADR-082 R05）。
  const canFetchModels = can("upstreams:write");
  const canImportModels = canFetchModels && can("billing:cost");
  const { mode: timezone } = useTimezone();

  const upstreamQ = useQuery({
    queryKey: ["upstream", id],
    queryFn: () => controlPlane.upstreams.get(id),
    enabled: id !== "",
  });

  const [draft, setDraft] = useState<UpstreamDraft>(() => draftOf(null));
  const [baseline, setBaseline] = useState<UpstreamDraft | null>(isNew ? draftOf(null) : null);
  // 票 51：打开页面时拿到的行版本号；保存/启停成功后用响应里的新版本更新。
  const [version, setVersion] = useState<number | undefined>(undefined);
  const [reloadingLatest, setReloadingLatest] = useState(false);
  // B1：新建没有服务端 id，结果不确定时不能自动 GET 核对；只允许显式确认后放弃本页草稿。
  const [abandonNewConfirm, setAbandonNewConfirm] = useState(false);
  const [newAbandonedReview, setNewAbandonedReview] = useState(false);
  // 重名 422 的就地呈现（ADR-023 #6）：挂在标志输入框旁（role=alert），改标志或保存成功即清除。
  const [nameError, setNameError] = useState<string | null>(null);
  const [pendingKeys, setPendingKeys] = useState<PendingKey[]>([]);
  const [supplementFailures, setSupplementFailures] = useState<{
    upstreamId: string;
    items: FailedPendingKey[];
  } | null>(null);
  // W5 ticket 07：?tab=routing 由列表页「测试」快捷跳转带入；缺省/非法值回落「连接与密钥」。
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<string>(() =>
    resolveUpstreamTab(searchParams.get("tab")),
  );
  // W4-G：改写编辑器的 dirty 上抛到页面级——页签圆点、切页签确认与离页守卫都要吃到它。
  const [transformsDirty, setTransformsDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<string | null>(null);
  const [probe, setProbe] = useState<ProbeResultView | null>(null);
  const [keyTests, setKeyTests] = useState<KeyTestResult | null>(null);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);

  // 票 156：新建保存后不再自动弹「拉取模型」（弹窗会挡住保存栏），改由保存栏的次要按钮
  // 手动打开；保存后只自动跑一次逐把连通性测试。state 只读一次，读完清掉。
  const runKeyTestAfterCreate =
    (location.state as { runKeyTest?: boolean } | null)?.runKeyTest === true;
  const keyTestTriggered = useRef(false);

  // 会话内模型探测（路由与模型 Tab）：状态挂在页面，切换页签不丢结果、不落库。
  const modelProbe = useModelProbe(id);

  const upstream = upstreamQ.data ?? null;
  // 票 155：顶栏标题跟随当前详情（「上游渠道 · 名称」），新建态不跟。
  useSetDetailTitle(isNew ? null : (upstream?.name ?? null));

  // 首次载入（以及新建保存后 replace 到真实 id）时以服务端行为准重置草稿。
  const loadedId = upstream?.id;
  useEffect(() => {
    if (loadedId && !isNew) {
      setDraft(draftOf(upstreamQ.data ?? null));
      setBaseline(draftOf(upstreamQ.data ?? null));
      setVersion(upstreamQ.data?.version);
      setPendingKeys([]);
    }
  }, [loadedId, isNew]);

  // 连接表单 dirty：编辑态对照基线；新建态基线恒空导致 dirty 恒 false 的漏洞由
  // newDraftDirty 补上（W4-G）：填了任何字段或挂了待保存密钥即视为未保存。
  const draftDirty = !isNew && baseline !== null && !draftEquals(draft, baseline);
  const newDraftDirty = isNew && (pendingKeys.length > 0 || !draftEquals(draft, draftOf(null)));
  // 补录失败的备用密钥明文只在本页内存：只要用户还未处置，就必须参与离页守卫，不能静默丢失。
  const supplementDirty =
    supplementFailures !== null &&
    supplementFailures.upstreamId === id &&
    supplementFailures.items.length > 0;
  const dirty = draftDirty || newDraftDirty || transformsDirty || supplementDirty;

  // ── 未保存离开拦截（W4-G 抽到 lib/use-dirty-guard）────────────────
  const leaveGuard = useDirtyGuard(dirty);

  const onDraftChange = (patch: Partial<UpstreamDraft>) => {
    if (patch.name !== undefined) setNameError(null);
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  /**
   * 票 51 / F03：409 或结果不确定后按 id 重新取最新行，成功后才回填草稿、版本与真实基线并
   * reset 保存反馈；必须把等待取数的 Promise 交给 SaveFeedback.verify，失败保留原错误/锁定/草稿。
   */
  const reloadLatest = async (): Promise<void> => {
    // B1：新建态（尤其 POST 超时/断网/响应丢失）没有服务端 id，绝不发 get("")，
    // 也绝不把重定向后的列表信封当行来回填、清草稿或 reset 解锁。
    if (isNew || id.trim() === "") throw new Error(NEW_UPSTREAM_UNVERIFIABLE_MESSAGE);
    setReloadingLatest(true);
    try {
      await loadVerifiedUpstreamRow(id, loadUpstreamLatest, (row) => {
        qc.setQueryData(["upstream", id], row);
        setDraft(draftOf(row));
        setBaseline(draftOf(row));
        setVersion(row.version);
        setNameError(null);
        save.reset();
        toggleEnabled.reset();
      });
    } finally {
      setReloadingLatest(false);
    }
  };

  // 切页签：改写草稿挂在 TransformsEditor 组件状态里，切走即丢（W4-G 起 dirty 时先确认）。
  // 同时把页签写回 URL（?tab=）：列表页「测试」快捷跳转与分享链接都定位到同一页签。
  const switchTab = (key: string) => {
    setActiveTab(key);
    if (searchParams.get("tab") !== key) {
      const next = new URLSearchParams(searchParams);
      next.set("tab", key);
      setSearchParams(next, { replace: true });
    }
  };
  const requestTab = (key: string) => {
    if (key === activeTab) return;
    if (activeTab === "transforms" && transformsDirty) {
      setPendingTab(key);
      return;
    }
    switchTab(key);
  };

  // 未保存页签琥珀圆点：连接与密钥 Tab（草稿状态都挂在这个页签的表单上）与请求与响应 Tab。
  const tabItems = useMemo(
    () =>
      UPSTREAM_TABS.map((item) => {
        if (item.key === "connection") return { ...item, dot: draftDirty || newDraftDirty || supplementDirty };
        if (item.key === "transforms") return { ...item, dot: transformsDirty };
        return item;
      }),
    [draftDirty, newDraftDirty, supplementDirty, transformsDirty],
  );

  // ── 保存：只写配置，不触发探测（探测走页头「测试连接」与「路由与模型」的拉取/模型探测） ──
  const save = useMutation({
    mutationFn: async (): Promise<{ row: UpstreamRow; failedKeys: FailedPendingKey[] }> => {
      if (isNew) {
        const created = await controlPlane.upstreams.create({
          ...(draft.name.trim() !== "" ? { name: draft.name.trim() } : {}),
          alias: draft.alias.trim(),
          base_url: draft.baseUrl.trim(),
          api_style: draft.apiStyle,
          api_key: pendingKeys[0]?.apiKey.trim() ?? "",
        });
        const failedKeys: FailedPendingKey[] = [];
        for (const key of pendingKeys.slice(1)) {
          try {
            await controlPlane.upstreams.createKey(created.id, {
              label: key.label,
              api_key: key.apiKey.trim(),
            });
          } catch (error) {
            const kind = classifyKeyAddError(error);
            failedKeys.push({
              ...key,
              error: kind === "duplicate" ? "该密钥已存在于该上游（重复）" : saveFailureReason(error),
              uncertain: kind === "uncertain",
            });
          }
        }
        return { row: created, failedKeys };
      }
      const row = await controlPlane.upstreams.update(id, {
        base_url: draft.baseUrl.trim(),
        api_style: draft.apiStyle,
        enabled: draft.enabled,
        // ADR-023 #6 改名路径：标志已解锁，随配置一起提交；重名 422 就地呈现在标志输入框旁。
        name: draft.name.trim(),
        alias: draft.alias.trim(),
        ...(version !== undefined ? { version } : {}),
      });
      return { row, failedKeys: [] };
    },
    onSuccess: ({ row, failedKeys }) => {
      setNameError(null);
      if (isNew) {
        // RED-05 / FB-05：补录失败的备用密钥明文保留在本页内存，逐条展示原因，不关页即丢。
        setSupplementFailures(
          failedKeys.length > 0 ? { upstreamId: row.id, items: failedKeys } : null,
        );
        announceSaveApplied(
          "上游渠道已创建；首把密钥已随创建提交" +
            (failedKeys.length > 0
              ? "，" + failedKeys.length + " 把备用密钥未补录，已保留在页内供核对重试"
              : "") +
            "，正在逐把测试密钥连通性…",
        );
        void qc.invalidateQueries({ queryKey: ["upstreams"] });
        // 票 156：保存后自动跑一次逐把连通性测试；详情页读到这个 state 就触发。
        navigate("/upstreams/" + row.id, {
          replace: true,
          state: { runKeyTest: true },
        });
        return;
      }
      // 以服务端行为准：空白名称按后端语义保持原名，回填避免草稿与服务端漂移。
      setDraft(draftOf(row));
      setBaseline(draftOf(row));
      setVersion(row.version);
      qc.setQueryData(["upstream", id], row);
      void qc.invalidateQueries({ queryKey: ["upstream", id] });
      void qc.invalidateQueries({ queryKey: ["upstreams"] });
    },
    onError: (error) => {
      // 保存选 auto 时后端落库前探测；失败 422 带 probe_steps，右侧状态卡展示步骤。
      // 具体原因由 SaveFeedback 统一展示（红色、不含「成功」），这里只补探测步骤指引。
      const view = probeViewFromApiError(error, id);
      if (view) {
        // F04：失败原因由 SaveFeedback 就地唯一呈现，右侧探测卡给出步骤，不再另弹 toast。
        setProbe(view);
      }
      // ADR-023 #6 重名 422：ensure_unique_name 的 details.name 在此 → 标志输入框旁 role=alert。
      // （探测类 422 的 details 带 probe_steps 而无 name，不会误入这里。）
      if (
        error instanceof ApiError &&
        error.status === 422 &&
        typeof error.details.name === "string"
      ) {
        setNameError(
          "上游标志「" + error.details.name + "」已存在，与其他上游重名；请换一个标志后重试。",
        );
      }
    },
  });

  const saveFeedback = useSaveFeedback(save, {
    describeApplied: ({ failedKeys }) =>
      isNew
        ? "上游渠道已创建；首把密钥已随创建提交" +
          (failedKeys.length > 0
            ? "，" + failedKeys.length + " 把备用密钥未补录，已保留在页内供核对重试"
            : "") +
          "，正在逐把测试密钥连通性…"
        : "改动已写入并下发，基座网关已确认",
  });

  // B1：新建保存进入不确定/不一致态后，服务端可能已创建但本页没有 id 可核对。
  // 通用 SaveFeedback 的「刷新核对」不适用于新建，改为页内人工核对告示与显式放弃草稿。
  const newUncertainLocked =
    isNew && (saveFeedback.phase === "uncertain" || saveFeedback.phase === "inconsistent");
  const newUncertainTitle =
    saveFeedback.phase === "inconsistent"
      ? SAVE_INCONSISTENT_TITLE
      : uncertainWriteTitle(saveFeedback.error);
  /** 只有用户在这个破坏性确认框里明确确认后才清空新建草稿并解锁；不会删除服务端任何记录。 */
  const discardNewUncertainDraft = () => {
    saveFeedback.reset();
    setDraft(draftOf(null));
    setBaseline(draftOf(null));
    setVersion(undefined);
    setNameError(null);
    setPendingKeys([]);
    setSupplementFailures(null);
    setProbe(null);
    setKeyTests(null);
    setTransformsDirty(false);
    setAbandonNewConfirm(false);
    setNewAbandonedReview(true);
  };

  const retrySupplement = useMutation({
    mutationFn: async ({
      upstreamId,
      items,
    }: {
      upstreamId: string;
      items: FailedPendingKey[];
    }) => {
      const remaining: FailedPendingKey[] = [];
      let done = 0;
      for (const item of items) {
        try {
          await controlPlane.upstreams.createKey(upstreamId, {
            label: item.label,
            api_key: item.apiKey.trim(),
          });
          done += 1;
        } catch (error) {
          const kind = classifyKeyAddError(error);
          remaining.push({
            ...item,
            error: kind === "duplicate" ? "该密钥已存在于该上游（重复）" : saveFailureReason(error),
            uncertain: kind === "uncertain",
          });
        }
      }
      return { upstreamId, remaining, done };
    },
    onSuccess: ({ upstreamId, remaining, done }) => {
      if (done > 0) announceSaveApplied("已补录 " + done + " 把备用密钥");
      setSupplementFailures((prev) =>
        prev && prev.upstreamId === upstreamId
          ? remaining.length > 0
            ? { upstreamId, items: remaining }
            : null
          : prev,
      );
      void qc.invalidateQueries({ queryKey: ["upstream-keys", upstreamId] });
      void qc.invalidateQueries({ queryKey: ["upstreams"] });
    },
    onError: (error) => announceSaveFailed(error),
  });

  // ── 测试连接：逐把测（ADR-026 ③），每把密钥按 base_url 发最小鉴权请求 ──
  const test = useMutation({
    // 票 156：自动跑的那次按已保存行显式给协议风格，避免草稿尚未回填时误用默认值。
    mutationFn: (apiStyle?: string) =>
      controlPlane.upstreams.testKeys(id, { api_style: apiStyle ?? draft.apiStyle }),
    onSuccess: (result) => {
      setKeyTests(result);
      const okCount = result.items.filter((item) => item.ok).length;
      const failCount = result.items.length - okCount;
      if (result.items.length === 0) {
        toast.info("没有可测试的密钥", { description: "请先在源密钥面板添加密钥。" });
      } else if (failCount === 0) {
        toast.success("全部密钥连通", {
          description: "成功 " + okCount + " 把 · 结果已标在密钥行与状态面板。",
        });
      } else {
        // 规范 10.2：警示类提示带一个动作——直接重跑逐把测试，不用再回页面找按钮。
        toast.warning("逐把测试完成", {
          description: "成功 " + okCount + " 把 · 失效 " + failCount + " 把（已标红）。",
          action: { label: "重试", onClick: () => test.mutate() },
        });
      }
      void qc.invalidateQueries({ queryKey: ["upstream-keys", id] });
    },
    onError: (error) => announceSaveFailed(error),
  });

  const requestTest = () => {
    if (isNew || !upstream) return;
    if (draft.baseUrl.trim() !== upstream.base_url) {
      toast.info("本次测试使用已保存的连接地址", {
        description: "连接地址有未保存修改；如需按新地址测试，请先保存。",
      });
    }
    test.mutate();
  };

  // 票 156：保存（创建）后自动跑一次逐把连通性测试。进行中由「测试连接」的「测试中…」
  // 与保存提示承担反馈；只触发一次，触发即清掉路由 state，避免回退或刷新时重跑。
  useEffect(() => {
    if (!runKeyTestAfterCreate || isNew || !upstream) return;
    if (keyTestTriggered.current) return;
    keyTestTriggered.current = true;
    navigate(location.pathname + location.search, { replace: true, state: null });
    test.mutate(upstream.api_style);
  }, [runKeyTestAfterCreate, isNew, upstream, location.pathname, location.search, navigate, test]);

  // ── 启用开关：已存上游立即写库（可逆不确认）；新建只改草稿 ──
  const toggleEnabled = useMutation({
    mutationFn: (enabled: boolean) =>
      controlPlane.upstreams.update(id, {
        enabled,
        ...(version !== undefined ? { version } : {}),
      }),
    onSuccess: (row) => {
      announceSaveApplied(
        row.enabled ? "已启用，新请求会使用该上游" : "已关闭，新请求不再使用该上游",
      );
      setDraft((prev) => ({ ...prev, enabled: row.enabled }));
      setBaseline((prev) => (prev ? { ...prev, enabled: row.enabled } : prev));
      setVersion(row.version);
      qc.setQueryData(["upstream", id], row);
      void qc.invalidateQueries({ queryKey: ["upstream", id] });
      void qc.invalidateQueries({ queryKey: ["upstreams"] });
    },
    onError: (error) => announceSaveFailed(error),
  });

  const del = useMutation({
    mutationFn: () => controlPlane.upstreams.remove(id),
    onSuccess: () => {
      announceSaveApplied("上游渠道已删除");
      setDeleteConfirm(false);
      void qc.invalidateQueries({ queryKey: ["upstreams"] });
      navigate("/upstreams");
    },
    onError: (error) => announceSaveFailed(error),
  });

  const canSave =
    draft.baseUrl.trim() !== "" && (!isNew || pendingKeys.length > 0) && !save.isPending;

  const probeView = probe ?? upstream?.last_probe ?? null;
  const headerBadge = useMemo(() => {
    if (newUncertainLocked) return <StatusBadge tone="warning">新建结果待人工核对</StatusBadge>;
    if (isNew) return <StatusBadge tone="warning">未保存</StatusBadge>;
    if (dirty) return <StatusBadge tone="warning">有未保存修改</StatusBadge>;
    if (probeView) {
      const status = probeStatusView(probeView.status);
      return (
        <StatusBadge tone={status.tone}>
          {status.label}
          {probeView.status === "ok" ? " " + probeView.latency_ms + "ms" : ""}
        </StatusBadge>
      );
    }
    return <StatusBadge tone="neutral">未测试</StatusBadge>;
  }, [isNew, dirty, newUncertainLocked, probeView]);

  // 保存失败的备用密钥明文只存本页内存：详情仍在加载/读取失败时也必须展示，直到用户逐条重试或显式丢弃。
  const supplementAlert =
    !isNew && supplementFailures && supplementFailures.upstreamId === id && supplementFailures.items.length > 0 ? (
      <Alert variant="warning" data-slot="supplement-key-failures">
        <AlertTitle>备用密钥有 {supplementFailures.items.length} 把未补录</AlertTitle>
        <AlertDescription>
          <p>
            上游渠道已创建，首把密钥已生效；以下未成功条目保留在本页内存直到您重试或丢弃，刷新或关闭页面将丢失明文。即使详情暂时取不到，它们也不会被隐藏或清空。
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {supplementFailures.items.map((item, index) => (
              <li key={item.localId} className="flex flex-wrap items-center gap-2">
                <span>
                  第 {index + 1} 条{item.label ? "（" + item.label + "）" : ""}：
                  {item.uncertain ? "结果不确定，可能已创建 — " + item.error : item.error}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={retrySupplement.isPending}
                  onClick={() =>
                    setSupplementFailures((prev) =>
                      prev
                        ? {
                            ...prev,
                            items: prev.items.filter((entry) => entry.localId !== item.localId),
                          }
                        : prev,
                    )
                  }
                >
                  丢弃草稿
                </Button>
              </li>
            ))}
          </ul>
          {supplementFailures.items.some((item) => item.uncertain) ? (
            <p role="alert" className="mt-1 font-medium text-warning-text">
              结果不确定的条目不会自动重试：请先核对连接页的源密钥列表，确认未创建后再丢弃草稿重新添加。
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              loading={retrySupplement.isPending}
              loadingLabel={SAVE_PENDING_LABEL}
              disabled={!supplementFailures.items.some((item) => !item.uncertain)}
              onClick={() => {
                const def = supplementFailures.items.filter((item) => !item.uncertain);
                if (def.length === 0) return;
                retrySupplement.mutate({
                  upstreamId: supplementFailures.upstreamId,
                  items: def,
                });
              }}
            >
              重试补录 {supplementFailures.items.filter((item) => !item.uncertain).length} 把
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={retrySupplement.isPending}
              onClick={() => setSupplementFailures(null)}
            >
              全部丢弃
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    ) : null;

  if (!isNew && upstreamQ.isPending) {
    return (
      <div className="space-y-3">
        {supplementAlert}
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (!isNew && (upstreamQ.isError || !upstream)) {
    return (
      <div className="space-y-3">
        {supplementAlert}
        <div className="space-y-2 p-8 text-2sm text-danger-text">
          <p>上游不存在或加载失败：{(upstreamQ.error as Error | null)?.message ?? "NOT_FOUND"}</p>
          <Link to="/upstreams" className="text-primary-text hover:underline">
            返回上游渠道列表
          </Link>
        </div>
      </div>
    );
  }

  const modelCount = upstream?.model_count ?? 0;
  const probeRow = probeView ? (
    <span className="flex flex-wrap items-center gap-2">
      <StatusBadge tone={probeStatusView(probeView.status).tone}>
        {probeStatusView(probeView.status).label}
      </StatusBadge>
      <span className="text-2xs text-faint">
        {probeKindLabel(probeView.kind)}
        {probeView.status === "ok" ? " · " + probeView.latency_ms + " ms" : ""}
      </span>
      {probeView.tested_at_ms ? (
        <span className="tnum text-2xs text-faint">
          {formatDateTime(probeView.tested_at_ms, timezone)}
        </span>
      ) : null}
    </span>
  ) : (
    <span className="text-faint">-</span>
  );

  // 票 135（规范 6.2 判定顺序第 5 条）：路由与模型页签里只有一张主表，高度交给面板、滚动交给表体；
  // 其余页签内容更长，仍由正文内容区整体滚动（详情页骨架，规范 6.3）。
  const routingTab = activeTab === "routing";

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* 页面骨架（规范 6.3 表单页 / 应用型）：页头与页签固定，正文内容区自己滚动，贴底保存栏常驻。 */}
      <div className="shrink-0 space-y-3">
        <PageHeader
          back={
            <Button asChild variant="ghost" size="sm" className="gap-1.5">
              <Link to="/upstreams">
                <ArrowLeft className="h-3.5 w-3.5" /> 返回列表
              </Link>
            </Button>
          }
          title={isNew ? draft.name.trim() || "新建上游渠道" : (upstream?.name ?? "")}
          titleExtra={
            <>
              {/* 上游别名（展示名）跟随草稿实时展示；为空不占位（US 11/50）。 */}
              {draft.alias.trim() !== "" ? (
                <span className="min-w-0 max-w-full truncate text-2sm text-faint">
                  {draft.alias.trim()}
                </span>
              ) : null}
              {headerBadge}
            </>
          }
          actions={
            !isNew ? (
              <label className="flex items-center gap-2 text-2sm text-body">
                <Switch
                  checked={draft.enabled}
                  disabled={toggleEnabled.isPending || !canWrite}
                  onCheckedChange={(value) => toggleEnabled.mutate(value)}
                  aria-label="启用该上游渠道"
                />
                {draft.enabled ? "已启用" : "已关闭"}
              </label>
            ) : (
              <label className="flex items-center gap-2 text-2sm text-body">
                <Switch
                  checked={draft.enabled}
                  disabled={!canWrite}
                  onCheckedChange={(value) => onDraftChange({ enabled: value })}
                  aria-label="启用该上游渠道"
                />
                {draft.enabled ? "保存后启用" : "保存后关闭"}
              </label>
            )
          }
        />
      {!canWrite && (
        <p className="rounded-lg border border-border bg-surface px-3 py-2.5 text-2sm text-faint">
          只读账号：保存、启停、测试连接和密钥管理需要 upstreams:write
          权限，按钮保持禁用；需要改动请联系管理员开通。
        </p>
      )}
      {canWrite && !canSave && !save.isPending && (
        <p className="text-2xs text-faint">
          {draft.baseUrl.trim() === ""
            ? "先填写连接地址，「保存」按钮才可用。"
            : "新建上游至少要粘贴一把密钥；填好后再保存。"}
        </p>
      )}

      {/* W7 t04（US 13）：TabBar 根是 display:contents，父级 space-y 的 margin 落在它身上不渲染，
          内容会贴着下划线——显式 mb-4 给页签分隔线与内容区（含「添加模型」等操作行）留出间距。 */}
      {newUncertainLocked ? (
        <NewUpstreamUncertainAlert title={newUncertainTitle} onAbandon={() => setAbandonNewConfirm(true)} />
      ) : (
        <SaveFeedback feedback={saveFeedback} onReload={reloadLatest} reloading={reloadingLatest} />
      )}
      {newAbandonedReview &&
      isNew &&
      !newUncertainLocked &&
      draft.name === "" &&
      draft.alias === "" &&
      draft.baseUrl === "" &&
      pendingKeys.length === 0 ? (
        <Alert variant="warning" role="status" data-slot="new-upstream-abandoned-review">
          <AlertDescription>
            本页的新建草稿与密钥明文已清空，保存已解锁；这不会删除服务端可能已创建的上游。请先到上游渠道列表核对这次新建是否已经出现，再决定是否重新填写。
            <Button asChild variant="link" size="sm" className="h-auto p-0">
              <Link to="/upstreams" target="_blank" rel="noopener noreferrer">
                在上游列表核对
              </Link>
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <ConflictNotice
        error={toggleEnabled.error}
        onReload={reloadLatest}
        reloading={reloadingLatest}
      />
      {supplementAlert}

      <TabBar
        items={tabItems}
        value={activeTab}
        onValueChange={requestTab}
        // 请求与响应页签切走会丢草稿，切之前要确认；用 manual 激活，
        // 否则确认框「取消」把焦点还给页签时又触发一次切换，弹窗永远关不掉。
        activationMode="manual"
        ariaLabel="上游渠道编辑器页签"
        className="mb-4"
      />
      </div>

      {/* 正文内容区：一般页签在这里滚动；保存栏在它下面常驻，内容不会从栏底透出。 */}
      <div
        className={
          routingTab ? "flex min-h-0 flex-1 flex-col" : "min-h-0 flex-1 overflow-y-auto"
        }
      >
      {activeTab === "connection" ? (
        <ConnectionTab
          isNew={isNew}
          upstream={upstream}
          draft={draft}
          onDraftChange={onDraftChange}
          nameError={nameError}
          pendingKeys={pendingKeys}
          onPendingKeysChange={setPendingKeys}
          probe={probe}
          keyTests={keyTests}
          modelCount={modelCount}
          onGoModels={() => requestTab("routing")}
        />
      ) : null}
      {activeTab === "routing" ? (
        isNew || !upstream ? (
          <LockedTabNotice subject="路由与模型" />
        ) : (
          <UpstreamModelsPanel
            upstream={upstream}
            probe={modelProbe}
            onFetchModels={() => setDiscoverOpen(true)}
          />
        )
      ) : null}
      {activeTab === "transforms" ? (
        isNew || !upstream ? (
          <LockedTabNotice subject="请求与响应改写" />
        ) : (
          <TransformsEditor upstreamId={upstream.id} onDirtyChange={setTransformsDirty} />
        )
      ) : null}
      {activeTab === "settings" ? (
        <div className="grid gap-3 xl:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>上游信息</CardTitle>
            </CardHeader>
            <CardContent className="max-w-3xl pt-0" data-slot="settings-field-rows">
              <DetailList>
                <DetailRow label="ID">
                  <span className="tnum font-mono text-2xs">
                    {upstream?.id ?? "保存后生成"}
                  </span>
                </DetailRow>
                <DetailRow label="状态">
                  {isNew ? (
                    <StatusBadge tone="warning">草稿</StatusBadge>
                  ) : (
                    <StatusBadge tone={upstream?.enabled ? "success" : "neutral"}>
                      {upstream?.enabled ? "启用" : "关闭"}
                    </StatusBadge>
                  )}
                </DetailRow>
                <DetailRow label="协议风格">
                  {upstream ? (
                    <span className="flex items-center gap-2">
                      <Badge tone="info">
                        {API_STYLE_LABELS[upstream.api_style] ?? upstream.api_style}
                      </Badge>
                      {upstream.api_style_source === "auto" ? (
                        <Badge tone="neutral">自动探测</Badge>
                      ) : null}
                    </span>
                  ) : (
                    <span>
                      {draft.apiStyle === "auto"
                        ? "自动探测"
                        : (API_STYLE_LABELS[draft.apiStyle] ?? draft.apiStyle)}
                      （保存时生效）
                    </span>
                  )}
                </DetailRow>
                <DetailRow label="最近探测">{probeRow}</DetailRow>
                <DetailRow label="创建时间">
                  {upstream?.created_at_ms ? (
                    <span className="tnum">
                      {formatDateTime(upstream.created_at_ms, timezone)}
                    </span>
                  ) : (
                    <span className="text-faint">-</span>
                  )}
                </DetailRow>
              </DetailList>
            </CardContent>
          </Card>
          {!isNew ? (
            <Card className="border-danger/40">
              <CardHeader>
                <CardTitle className="text-danger-text">危险区</CardTitle>
              </CardHeader>
              <CardContent className="max-w-3xl space-y-2 pt-0" data-slot="settings-field-rows">
                <p className="max-w-[40em] text-2xs text-faint" data-slot="settings-danger-note">
                  删除会连带移除该上游的全部密钥、上游模型与探测记录，删除后无法恢复；被公开模型引用的上游会被拒绝删除。
                </p>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={!canWrite}
                  onClick={() => setDeleteConfirm(true)}
                >
                  <Trash2 className="h-3.5 w-3.5" /> 删除上游渠道
                </Button>
              </CardContent>
            </Card>
          ) : (
            <MetricCard
              label="密钥（草稿）"
              value={pendingKeys.length}
              icon={METRIC_ICONS.tokens.icon}
              tone="neutral"
              hint="保存时随创建提交，每把密钥展开为一个独立 AG 上游"
            />
          )}
        </div>
      ) : null}

      </div>

      {/* 贴底常驻操作栏（规范 6.3 / 12，票 95）：页头不再放保存；左侧页面级次要动作
          「测试连接」，右侧主操作「保存」与它左侧的次要动作「拉取模型」（票 156）。
          保存中当前按钮内显示进度、不可重复提交。 */}
      <SaveBar
        className="shrink-0"
        left={
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton
              action="testConnection"
              variant="secondary"
              size="lg"
              disabled={isNew || !canWrite || test.isPending}
              title={
                isNew
                  ? "先保存上游渠道，再测试连接"
                  : "逐把测试密钥连通性（结果写库并展示在连接状态）"
              }
              onClick={requestTest}
            >
              {test.isPending ? "测试中…" : "测试连接"}
            </ActionButton>
            {!isNew ? <SaveSlowHint pending={toggleEnabled.isPending} /> : null}
          </div>
        }
      >
        {/* 票 156：「拉取模型」由「保存后自动弹出」改为保存栏的次要按钮，位置在保存按钮左侧。 */}
        <ActionButton
          action="fetchModels"
          variant="secondary"
          size="lg"
          disabled={isNew || !upstream || !canFetchModels}
          title={
            isNew
              ? "先保存上游渠道，再拉取模型"
              : !canFetchModels
                ? "当前角色没有「维护上游渠道」权限（upstreams:write）：请联系管理员开通后再试。"
                : "按连接地址探测该上游的模型列表，勾选后导入"
          }
          onClick={() => setDiscoverOpen(true)}
        >
          拉取模型
        </ActionButton>
        <Button
          size="lg"
          loading={save.isPending}
          loadingLabel={saveFeedback.buttonLabel}
          disabled={!canSave || !canWrite || saveFeedback.locked}
          title={
            saveFeedback.verifying
              ? "正在刷新核对最新上游配置与真实基线，完成前不能再次保存；请稍候…"
              : newUncertainLocked
                ? "新建结果不确定：可能已创建，本页无法自动核对；请到上游列表人工核对，或明确放弃草稿后再操作"
                : saveFeedback.locked
                  ? "上次保存结果待核对：先点「刷新核对」，确认服务端有没有写入，完成前不能再次保存"
                  : "保存写入配置；测试连接使用页面最新填写的协议风格"
          }
          onClick={() => {
            if (!save.isPending && !saveFeedback.locked) save.mutate();
          }}
        >
          <ACTION_ICONS.save className="h-3.5 w-3.5" />
          {saveFeedback.buttonLabel}
        </Button>
      </SaveBar>

      {discoverOpen && upstream ? (
        <DiscoverModelsDialog
          upstreamId={upstream.id}
          apiStyle={draft.apiStyle}
          canImport={canImportModels}
          onClose={() => setDiscoverOpen(false)}
        />
      ) : null}

      {abandonNewConfirm ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setAbandonNewConfirm(false);
          }}
          title="放弃新建草稿并解锁？"
          description="只会清空本页内存中的表单与全部待保存密钥明文，不会删除任何上游。服务端可能已经创建了这次新建的上游；请先到上游列表人工核对是否已出现。确认后本页解锁；如未核对就重新保存，可能重复创建渠道。"
          confirmLabel="放弃草稿并解锁"
          destructive
          initialFocus="cancel"
          onConfirm={discardNewUncertainDraft}
        />
      ) : null}

      {/* 确认框按需挂载：同时常挂多个（open=false）Radix AlertDialog 会叠多层
          DismissableLayer，长会话里出现过层栈残留导致页面输入被吞的迹象。 */}
      {leaveGuard}

      {pendingTab !== null ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingTab(null);
          }}
          title="请求与响应改写有未保存修改"
          description="切换页签将丢弃改写草稿；可先「保存全部」再切换。"
          confirmLabel="放弃修改并切换"
          destructive
          onConfirm={() => {
            setTransformsDirty(false);
            switchTab(pendingTab);
            setPendingTab(null);
          }}
        />
      ) : null}

      {deleteConfirm ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setDeleteConfirm(false);
          }}
          title={"删除上游渠道 " + (upstream?.name ?? "") + "？"}
          description="连带删除该上游的全部密钥、上游模型与探测记录；被公开模型目标引用的上游会被拒绝删除。此操作不可逆。"
          confirmLabel="删除"
          destructive
          onConfirm={() => del.mutate()}
        />
      ) : null}
    </div>
  );
}
