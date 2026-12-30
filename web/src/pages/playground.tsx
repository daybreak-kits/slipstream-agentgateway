import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, Sparkles } from "lucide-react";
import { toast } from "@/lib/notify";

import { Composer } from "@/components/playground/composer";
import { MessageList } from "@/components/playground/message-list";
import { ModelDialog } from "@/components/playground/model-dialog";
import {
  focusPlaygroundParamField,
  ParamsPanel,
  type ModelInfoStatus,
} from "@/components/playground/params-panel";
import { EMPTY_PLAYGROUND_PARAMS, type PlaygroundParamsState } from "@/lib/playground-params";
import { pickDefaultPlaygroundModel } from "@/lib/playground-default-model";
import { SessionList } from "@/components/playground/session-list";
import { SessionSaveNotice } from "@/components/playground/session-save-notice";
import { createSessionPersistence } from "@/components/playground/session-persistence";
import {
  clearSessionDescription,
  createSession,
  deriveSessionTitle,
  duplicateSession,
  loadSessionState,
  MAX_PLAYGROUND_SESSIONS,
  mergeImportedSessions,
  parseSessionFile,
  serializeSessionFile,
  type PlaygroundSession,
  type SessionSaveFailureReason,
  type SessionState,
} from "@/components/playground/sessions";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { controlPlane } from "@/lib/control-plane";
import { errorMessage } from "@/lib/control-plane/errors";
import { formatDuration } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { queryOptions } from "@/lib/query-options";
import {
  chatMessages,
  chatParams,
  loadChatModels,
  reconcileLedgerUsage,
  sendTurn,
  type ChatTurnOutcome,
  type PlaygroundAttachment,
  type PlaygroundUsage,
} from "@/lib/chat";
import type { PlaygroundMessage } from "@/lib/playground";
import { PageHeader } from "@/components/layout/page-header";

/** 附件上限：只读文本，256 KB / 最多 5 个，够贴日志和代码片段。 */
const MAX_ATTACHMENT_BYTES = 256 * 1024;
const MAX_ATTACHMENTS = 5;
const TEXT_FILE_PATTERN =
  /\.(txt|md|markdown|json|jsonl|csv|tsv|log|ya?ml|xml|html?|css|jsx?|tsx?|py|go|rs|sh|sql|toml|ini)$/i;
/** 撤销导出 URL 的延迟释放；红色/配置值统一在此而非导出逻辑里裸写。 */
const EXPORT_URL_REVOKE_DELAY_MS = 1_000;
/** 距离底部多少像素内仍视为吸底。 */
const SCROLL_STICK_THRESHOLD_PX = 80;

function newMessageId(): string {
  return "pg-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
}

const SAMPLE_PROMPTS = [
  "用三句话解释什么是模型接口网关",
  "把这段日志按错误码归类并给出排查顺序",
  "写一个最小可用的 SSE 解析器，并说明边界情况",
];

type PendingLocalDelete =
  | {
      kind: "message";
      sessionId: string;
      messageId: string;
      roleLabel: string;
      preview: string;
      attachmentCount: number;
    }
  | { kind: "session"; sessionId: string; title: string; messageCount: number }
  | {
      kind: "clear";
      sessionId: string;
      title: string;
      messageCount: number;
      unsentDraftChars: number;
      unsentAttachmentCount: number;
    };

function ChatHero({
  hasModel,
  onPick,
  modelListPending,
  modelListError,
  onRetryModelList,
}: {
  hasModel: boolean;
  onPick: (text: string) => void;
  modelListPending: boolean;
  modelListError: string | null;
  onRetryModelList: () => void;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 py-10 text-center">
      <div className="rounded-full bg-primary-soft p-3">
        <Sparkles className="h-5 w-5 text-primary" />
      </div>
      <p className="text-sm font-medium text-title">开始一段对话</p>
      <p className="max-w-md text-2xs leading-relaxed text-faint">
        18
        项采样/输出参数全部透传，点标签旁的说明按钮查看取值范围；每条回复回显词元、TTFT、耗时、吞吐与成本。
        会话只存在这个浏览器里，可复制、重试、导入导出。
      </p>
      {hasModel ? (
        <div className="flex flex-wrap justify-center gap-1.5">
          {SAMPLE_PROMPTS.map((prompt) => (
            <Button key={prompt} variant="secondary" size="sm" onClick={() => onPick(prompt)}>
              {prompt}
            </Button>
          ))}
        </div>
      ) : modelListPending ? (
        <p role="status" data-playground-models-status="loading" className="text-2xs text-faint">
          正在读取可用公开模型…
        </p>
      ) : modelListError ? (
        <div role="alert" className="flex flex-col items-center gap-2">
          <p className="text-2xs text-danger-text">可用公开模型读取失败：{modelListError}</p>
          <Button variant="secondary" size="sm" onClick={onRetryModelList}>
            重试读取模型列表
          </Button>
        </div>
      ) : (
        <p className="text-2xs text-warning-text">请先在“选择模型”中选择一个公开模型</p>
      )}
    </div>
  );
}

export function PlaygroundPage() {
  const [state, setState] = useState<SessionState>(() => loadSessionState());
  const [params, setParams] = useState<PlaygroundParamsState>(EMPTY_PLAYGROUND_PARAMS);
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<PlaygroundAttachment[]>([]);
  const [pendingLocalDelete, setPendingLocalDelete] = useState<PendingLocalDelete | null>(null);
  const [modelDialogOpen, setModelDialogOpen] = useState(false);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const abortRef = useRef<AbortController | null>(null);
  const ledgerAbortRef = useRef<Set<AbortController>>(new Set());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const streaming = streamingId !== null;
  const [persistenceFailure, setPersistenceFailure] = useState<SessionSaveFailureReason | null>(
    null,
  );
  const [sessionPersistence] = useState(() =>
    createSessionPersistence({ onStatusChange: setPersistenceFailure }),
  );

  const activeSession = useMemo<PlaygroundSession>(() => {
    const found = state.sessions.find((session) => session.id === state.activeId);
    if (found) return found;
    return state.sessions[0] ?? createSession();
  }, [state]);

  // 流式期间每帧都会 setState：每次提交只更新 controller 的最新快照并重置 350ms 去抖，
  // 不每帧同步写 localStorage。真正的写入、失败重试与卸载 flush 都由 controller 负责。
  useEffect(() => {
    sessionPersistence.update(state);
  }, [sessionPersistence, state]);

  useEffect(() => {
    // 关标签/刷新不一定触发组件卸载：pagehide 与页面隐藏立即补写最新快照；
    // 卸载 cleanup 同步 flush 后取消定时器，且 controller 不回调 setState。
    const flushOnPageHide = () => {
      sessionPersistence.flush({ notify: false });
    };
    const flushWhenHidden = () => {
      if (document.visibilityState === "hidden") sessionPersistence.flush();
    };
    window.addEventListener("pagehide", flushOnPageHide);
    document.addEventListener("visibilitychange", flushWhenHidden);
    return () => {
      window.removeEventListener("pagehide", flushOnPageHide);
      document.removeEventListener("visibilitychange", flushWhenHidden);
      sessionPersistence.dispose();
    };
  }, [sessionPersistence]);

  const retrySessionSave = () => {
    const result = sessionPersistence.retry();
    if (result?.ok) toast.success("会话已保存到本机，刷新后仍会保留");
  };

  // 票 66：身份与权限来自启动接口，试验台不再单独发 auth/me。
  const { me, permissions, can } = usePermissions();
  const currentUserId = me?.id ?? "";
  const canReadLogs = can("logs:read");

  // 默认模型只看第一页（25 条）；参数面板按当前模型名再做一次服务端精确搜索，
  // 不再假设「第一页 50 条 = 全部模型」（票 53）。
  const modelsQuery = useQuery({
    queryKey: ["playground", "models", "default"],
    queryFn: async () => (await controlPlane.playground.myModels({ pageSize: 25 })).items,
    ...queryOptions.detail(),
  });

  // W4-H：登录用户可见的启用公开模型参数（/api/v1/my/models，无金额键）。
  const myModelsQuery = useQuery({
    queryKey: ["my-models", "active", params.model],
    queryFn: async () =>
      (
        await controlPlane.playground.myModels({
          pageSize: 25,
          ...(params.model === "" ? {} : { q: params.model }),
        })
      ).items,
    ...queryOptions.detail(),
    retry: false,
  });
  const activeModelInfo = useMemo(
    () =>
      myModelsQuery.data?.find((item) => item.name === params.model) ??
      modelsQuery.data?.find((item) => item.name === params.model) ??
      null,
    [myModelsQuery.data, modelsQuery.data, params.model],
  );
  // 未取得登记时不得把「未知」当成「未登记」或拿安全默认冒充已确认上限。
  const modelInfoStatus: ModelInfoStatus = !params.model
    ? "idle"
    : activeModelInfo
      ? "ready"
      : myModelsQuery.isPending ||
          myModelsQuery.isFetching ||
          modelsQuery.isPending ||
          modelsQuery.isFetching
        ? "loading"
        : myModelsQuery.isError || modelsQuery.isError
          ? "error"
          : "missing";
  const modelInfoError = myModelsQuery.isError
    ? errorMessage(myModelsQuery.error)
    : modelsQuery.isError
      ? errorMessage(modelsQuery.error)
      : null;
  // 票18：切换模型后思考档位回到该模型声明的默认档；未声明回退 default（不发送）。
  // 依赖只用原始值：my/models 重新拉取产生新对象时不会重置用户手选的档位。
  const modelInfoName = activeModelInfo?.name;
  const declaredDefault = activeModelInfo?.parameters.default_reasoning_level;
  useEffect(() => {
    setParams((prev) => ({ ...prev, thinkingMode: chatParams.normalizeThinking(declaredDefault) }));
  }, [modelInfoName, declaredDefault]);

  // 票 66：身份与权限来自启动接口，试验台不再单独发 auth/me。
  const canSeeCost =
    permissions.length > 0 ? permissions.includes("billing:cost") : me?.role === "admin";

  useEffect(() => {
    const list = modelsQuery.data;
    if (!list || list.length === 0) return;
    // 票 226 裁定 1B：默认优先选 chat 类模型（种子第一页按名字排第一的是 embedding）。
    const defaultName = pickDefaultPlaygroundModel(list);
    if (!defaultName) return;
    if (!params.model) {
      setParams((prev) => (prev.model === defaultName ? prev : { ...prev, model: defaultName }));
    }
  }, [modelsQuery.data, params.model]);

  const patchSession = useCallback(
    (
      sessionId: string,
      update: (session: PlaygroundSession) => PlaygroundSession,
      touch = true,
    ) => {
      setState((prev) => ({
        ...prev,
        sessions: prev.sessions.map((session) =>
          session.id === sessionId
            ? { ...update(session), updatedAt: touch ? Date.now() : session.updatedAt }
            : session,
        ),
      }));
    },
    [],
  );

  const patchMessage = useCallback(
    (
      sessionId: string,
      messageId: string,
      update: (message: PlaygroundMessage) => PlaygroundMessage,
    ) => {
      patchSession(
        sessionId,
        (session) => ({
          ...session,
          messages: session.messages.map((message) =>
            message.id === messageId ? update(message) : message,
          ),
        }),
        false,
      );
    },
    [patchSession],
  );

  const enrichUsage = useCallback(
    async (
      sessionId: string,
      messageId: string,
      model: string,
      startedAt: number,
      endedAt: number,
      usage: PlaygroundUsage,
    ) => {
      // 没有当前用户身份或日志读取权限时不做任何猜测，保留发送时的估算/未对账标记。
      if (!currentUserId || !canReadLogs) return;
      const controller = new AbortController();
      ledgerAbortRef.current.add(controller);
      try {
        await reconcileLedgerUsage(
          {
            userId: currentUserId,
            model,
            startedAtMs: startedAt,
            endedAtMs: endedAt,
            usage,
            signal: controller.signal,
          },
          {
            listLogs: (query, options) => controlPlane.logs.list(query, options),
            onMatched: (merged) => {
              if (controller.signal.aborted) return;
              patchMessage(sessionId, messageId, (message) => ({
                ...message,
                usage: merged,
              }));
            },
          },
        );
      } catch {
        // 日志对账永远后台进行、失败静默：保留浏览器侧估算/未对账，不打断对话。
      } finally {
        ledgerAbortRef.current.delete(controller);
      }
    },
    [canReadLogs, currentUserId, patchMessage],
  );

  /** 发送、消息重试、重新生成与会话重试共用的同步预检；只有它通过才允许创建任何请求。 */
  const preflightTurn = useCallback(():
    { ok: true; model: string; registeredOutputLimit: number | null } | { ok: false } => {
    const model = params.model;
    if (!model) {
      toast.error("先选择公开模型");
      return { ok: false };
    }
    const declaredLimit =
      modelInfoStatus === "ready" ? activeModelInfo?.parameters.max_output_tokens : undefined;
    const hasRegisteredLimit = typeof declaredLimit === "number" && declaredLimit > 0;
    const hasExplicitOutputLimit = Boolean(
      params.maxTokens?.trim() || params.maxCompletionTokens?.trim(),
    );
    if (hasExplicitOutputLimit && !hasRegisteredLimit) {
      const state = modelInfoStatus === "ready" ? "undeclared" : modelInfoStatus;
      toast.error(state === "undeclared" ? "模型输出上限尚未登记" : "模型参数登记尚未就绪", {
        description:
          state === "loading"
            ? "正在读取模型登记，暂不能校验输出上限，请稍候重试。"
            : state === "error"
              ? "读取模型参数登记失败，暂不能校验 max_tokens / max_completion_tokens 上限；请先重试读取模型登记。"
              : state === "missing"
                ? "服务器未返回当前模型的参数登记，暂不能校验输出上限；请稍后重试读取模型登记。"
                : state === "undeclared"
                  ? "模型登记已取得，但未声明可用的最大输出词元；不能按旧默认值放行，请先补全模型登记或清空 max_tokens / max_completion_tokens。"
                  : "尚未取得当前模型的参数登记，暂不能校验输出上限。",
      });
      return { ok: false };
    }
    // 只有取得正的真实登记上限才校验输出上限；未知时只预检正整数与固定范围，
    // 不套用旧默认 32768，也不把 MAX_SAFE_INTEGER 当作模型能力。
    const validation = chatParams.validate(params, {
      maxOutputTokens: hasRegisteredLimit ? declaredLimit : undefined,
      outputLimitKnown: hasRegisteredLimit,
    });
    if (!validation.valid) {
      if (validation.field) focusPlaygroundParamField(validation.field);
      toast.error("参数不合法", { description: validation.message });
      return { ok: false };
    }
    return { ok: true, model, registeredOutputLimit: hasRegisteredLimit ? declaredLimit : null };
  }, [params, modelInfoStatus, activeModelInfo]);

  const executeTurn = useCallback(
    async (
      sessionId: string,
      history: PlaygroundMessage[],
      userMessage: PlaygroundMessage | undefined,
      model: string,
      registeredOutputLimit: number | null,
    ) => {
      const base = userMessage ? [...history, userMessage] : history;
      if (!base.some((message) => message.role === "user")) {
        toast.error("没有可发送的用户消息");
        return;
      }

      const assistantId = newMessageId();
      const assistantMessage: PlaygroundMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
        model,
        createdAt: Date.now(),
        streaming: true,
        streamed: params.streaming,
      };

      patchSession(sessionId, (session) => ({
        ...session,
        title:
          userMessage && session.messages.length === 0 ? deriveSessionTitle(base) : session.title,
        messages: [...base, assistantMessage],
      }));
      setStreamingId(assistantId);
      const controller = new AbortController();
      abortRef.current = controller;
      const startedAt = Date.now();

      let outcome: ChatTurnOutcome;
      try {
        outcome = await sendTurn({
          model,
          messages: base,
          systemPrompt: params.systemPrompt,
          params,
          maxOutputTokens: registeredOutputLimit ?? undefined,
          stream: params.streaming,
          signal: controller.signal,
          onDelta: (text) => {
            if (params.streaming) {
              patchMessage(sessionId, assistantId, (message) => ({ ...message, content: text }));
            }
          },
          onReasoning: (text) => {
            if (params.streaming) {
              patchMessage(sessionId, assistantId, (message) => ({ ...message, reasoning: text }));
            }
          },
        });
      } finally {
        setStreamingId(null);
        abortRef.current = null;
      }

      if (outcome.status === "done" && outcome.usage) {
        const usage = outcome.usage;
        patchMessage(sessionId, assistantId, (message) => ({
          ...message,
          content: outcome.content,
          reasoning: outcome.reasoning,
          thinkingLabel: outcome.thinkingLabel ?? undefined,
          responseModel: outcome.responseModel ?? undefined,
          requestId: outcome.requestId,
          usage,
          streaming: false,
        }));
        toast.success("回复完成", {
          description: usage.totalTokens + " 词元 · " + formatDuration(outcome.elapsedMs),
        });
        void enrichUsage(
          sessionId,
          assistantId,
          model,
          startedAt,
          startedAt + outcome.elapsedMs,
          usage,
        );
      } else if (outcome.status === "aborted") {
        patchMessage(sessionId, assistantId, (message) => ({
          ...message,
          content: outcome.content || message.content,
          reasoning: outcome.reasoning || message.reasoning,
          streaming: false,
          stopped: true,
        }));
        toast("已停止生成");
      } else {
        const reason = outcome.error ?? "请求失败，请稍后重试";
        patchMessage(sessionId, assistantId, (message) => ({
          ...message,
          content: outcome.content || message.content,
          reasoning: outcome.reasoning || message.reasoning,
          streaming: false,
          error: reason,
        }));
        // 规范 10.2：就地错误行已写原因并带「重试」，不再弹重复提示（交底 §0.4）。
      }
    },
    [enrichUsage, params, patchMessage, patchSession],
  );

  /** send 与所有重试/重新生成唯一共用的入口；返回 false 表示预检拦截，未改动任何会话或请求。 */
  const runTurn = useCallback(
    (sessionId: string, history: PlaygroundMessage[], userMessage?: PlaygroundMessage): boolean => {
      const allowed = preflightTurn();
      if (!allowed.ok) return false;
      void executeTurn(
        sessionId,
        history,
        userMessage,
        allowed.model,
        allowed.registeredOutputLimit,
      );
      return true;
    },
    [preflightTurn, executeTurn],
  );

  const send = () => {
    if (streaming) return;
    const text = draft.trim();
    if (!text && attachments.length === 0) {
      toast.error("先输入内容或添加附件");
      return;
    }
    if (!params.model) {
      toast.error("先选择公开模型");
      return;
    }
    const content = chatMessages.buildUserContent(text, attachments);
    if (!content.trim()) {
      toast.error("消息内容为空");
      return;
    }
    const userMessage: PlaygroundMessage = {
      id: newMessageId(),
      role: "user",
      content,
      createdAt: Date.now(),
      attachments: attachments.length ? attachments : undefined,
    };
    const history = activeSession.messages;
    // 先让唯一入口完成元数据与参数预检；被拦截时正文和附件原样保留。
    if (!runTurn(activeSession.id, history, userMessage)) return;
    setDraft("");
    setAttachments([]);
    stickRef.current = true;
    setAtBottom(true);
  };

  const retryMessage = (message: PlaygroundMessage) => {
    if (streaming) {
      toast.error("生成中不能重试");
      return;
    }
    const messages = activeSession.messages;
    const index = messages.indexOf(message);
    if (index < 0) return;
    if (message.role === "user") {
      void runTurn(activeSession.id, messages.slice(0, index), message);
      return;
    }
    const history = messages.slice(0, index);
    if (!history.some((item) => item.role === "user")) {
      toast.error("这条回复之前没有用户消息");
      return;
    }
    void runTurn(activeSession.id, history);
  };

  const requestDeleteMessage = (message: PlaygroundMessage) => {
    if (streaming) {
      toast.error("生成中不能删除消息");
      return;
    }
    const preview = message.content.replace(/\s+/g, " ").trim().slice(0, 32) || "空消息";
    setPendingLocalDelete({
      kind: "message",
      sessionId: activeSession.id,
      messageId: message.id,
      roleLabel: message.role === "user" ? "用户" : "助手",
      preview,
      attachmentCount: message.attachments?.length ?? 0,
    });
  };

  const executeDeleteMessage = (target: Extract<PendingLocalDelete, { kind: "message" }>) => {
    if (streaming) {
      toast.error("生成中不能删除消息");
      return;
    }
    patchSession(target.sessionId, (session) => ({
      ...session,
      messages: session.messages.filter((item) => item.id !== target.messageId),
    }));
    toast.success("已删除消息");
  };

  const stop = () => {
    abortRef.current?.abort();
  };

  const scrollToBottom = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
    stickRef.current = true;
    setAtBottom(true);
  }, []);

  const lastMessage = activeSession.messages[activeSession.messages.length - 1];
  useEffect(() => {
    if (!stickRef.current) return;
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [activeSession.id, activeSession.messages.length, lastMessage?.content.length, streamingId]);

  const handleScroll = () => {
    const node = scrollRef.current;
    if (!node) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    const bottom = distance < SCROLL_STICK_THRESHOLD_PX;
    stickRef.current = bottom;
    setAtBottom(bottom);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && abortRef.current) abortRef.current.abort();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // 票 173：离开页面（切页/关标签）时中断在途流。只停本地状态不行：请求还挂着，
  // 上游继续生成，来回切页会堆僵尸流。回来时那条半截回复按「已停止」落盘。
  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  // D5：离开页面时取消后台账本对账的有限重试与在途日志查询，清掉定时器。
  useEffect(() => {
    const controllers = ledgerAbortRef.current;
    return () => {
      for (const controller of controllers) controller.abort();
      controllers.clear();
    };
  }, []);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const next = [...attachments];
    for (const file of Array.from(files)) {
      if (next.length >= MAX_ATTACHMENTS) {
        toast.error("附件最多 " + MAX_ATTACHMENTS + " 个");
        break;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        toast.error("附件太大", { description: file.name + " 超过 256 KB" });
        continue;
      }
      if (!file.type.startsWith("text/") && !TEXT_FILE_PATTERN.test(file.name)) {
        toast.error("只支持文本附件", { description: file.name });
        continue;
      }
      if (next.some((item) => item.name === file.name && item.size === file.size)) continue;
      try {
        next.push({ name: file.name, size: file.size, text: await file.text() });
      } catch {
        toast.error("读取附件失败", { description: file.name });
      }
    }
    setAttachments(next);
  };

  const removeAttachment = (index: number) => {
    setAttachments((prev) => prev.filter((_, itemIndex) => itemIndex !== index));
  };

  const newSession = () => {
    if (streaming) {
      toast.error("生成中不能新建会话");
      return;
    }
    const session = createSession();
    setState((prev) => ({
      sessions: [session, ...prev.sessions].slice(0, MAX_PLAYGROUND_SESSIONS),
      activeId: session.id,
    }));
    setDraft("");
    setAttachments([]);
    toast.success("已新建会话");
  };

  const selectSession = (id: string) => {
    if (streaming && id !== state.activeId) {
      toast.error("生成中不能切换会话");
      return;
    }
    stickRef.current = true;
    setAtBottom(true);
    setState((prev) => ({ ...prev, activeId: id }));
  };

  const renameSession = (id: string, title: string) => {
    setState((prev) => ({
      ...prev,
      sessions: prev.sessions.map((session) =>
        session.id === id ? { ...session, title } : session,
      ),
    }));
    toast.success("已重命名会话");
  };

  const requestDeleteSession = (id: string) => {
    if (streaming) {
      toast.error("生成中不能删除会话");
      return;
    }
    const session = state.sessions.find((item) => item.id === id);
    if (!session) return;
    setPendingLocalDelete({
      kind: "session",
      sessionId: session.id,
      title: session.title,
      messageCount: session.messages.length,
    });
  };

  const executeDeleteSession = (id: string) => {
    if (streaming) {
      toast.error("生成中不能删除会话");
      return;
    }
    setState((prev) => {
      const rest = prev.sessions.filter((session) => session.id !== id);
      const first = rest[0];
      if (!first) {
        const fresh = createSession();
        return { sessions: [fresh], activeId: fresh.id };
      }
      return { sessions: rest, activeId: prev.activeId === id ? first.id : prev.activeId };
    });
    toast.success("已删除会话");
  };

  const copySession = (session: PlaygroundSession) => {
    if (streaming) {
      toast.error("生成中不能复制会话");
      return;
    }
    const copy = duplicateSession(session);
    setState((prev) => ({
      sessions: [copy, ...prev.sessions].slice(0, MAX_PLAYGROUND_SESSIONS),
      activeId: copy.id,
    }));
    setDraft("");
    setAttachments([]);
    toast.success("已复制会话");
  };

  const retrySession = (session: PlaygroundSession) => {
    if (streaming) {
      toast.error("生成中不能重试");
      return;
    }
    const lastUser = [...session.messages].reverse().find((message) => message.role === "user");
    if (!lastUser) {
      toast.error("这个会话还没有用户消息");
      return;
    }
    const index = session.messages.indexOf(lastUser);
    // 预检拒绝时不切换当前会话、不改任何内容，也不发出请求。
    if (!runTurn(session.id, session.messages.slice(0, index), lastUser)) return;
    setState((prev) => ({ ...prev, activeId: session.id }));
    stickRef.current = true;
    setAtBottom(true);
  };

  const requestClearSession = () => {
    if (streaming) {
      toast.error("生成中不能清空会话");
      return;
    }
    if (activeSession.messages.length === 0) return;
    setPendingLocalDelete({
      kind: "clear",
      sessionId: activeSession.id,
      title: activeSession.title,
      messageCount: activeSession.messages.length,
      unsentDraftChars: Array.from(draft).length,
      unsentAttachmentCount: attachments.length,
    });
  };

  const executeClearSession = (target: Extract<PendingLocalDelete, { kind: "clear" }>) => {
    if (streaming) {
      toast.error("生成中不能清空会话");
      return;
    }
    patchSession(target.sessionId, (session) => ({ ...session, messages: [], title: "新会话" }));
    setDraft("");
    setAttachments([]);
    toast.success("已清空当前会话");
  };

  const exportSessions = () => {
    try {
      const blob = new Blob([serializeSessionFile(state.sessions)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "slipstream-playground-" + new Date().toISOString().slice(0, 10) + ".json";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), EXPORT_URL_REVOKE_DELAY_MS);
      toast.success("已导出全部会话");
    } catch {
      toast.error("导出失败");
    }
  };

  const importSessions = (file: File) => {
    if (streaming) {
      toast.error("生成中不能导入会话");
      return;
    }
    void (async () => {
      try {
        const parsed = parseSessionFile(await file.text());
        if (parsed.error) {
          toast.error("导入失败", { description: parsed.error });
          return;
        }
        setState((prev) => mergeImportedSessions(prev, parsed.sessions));
        toast.success("已导入 " + parsed.sessions.length + " 个会话");
      } catch {
        toast.error("导入失败", { description: "读取文件时出错" });
      }
    })();
  };

  const modelReady = Boolean(params.model);
  const thinkingLabel = chatParams.thinkingLabel(params.thinkingMode);
  const deleteDialog = (() => {
    const target = pendingLocalDelete;
    if (!target) return null;
    if (target.kind === "message") {
      const attachments = target.attachmentCount ? `，含 ${target.attachmentCount} 个附件记录` : "";
      return {
        title: "删除这条消息？",
        description: `将从此浏览器保存的当前会话中永久删除 1 条${target.roleLabel}消息（“${target.preview}”${attachments}）。删除后无法恢复。`,
        confirmLabel: "删除消息",
      };
    }
    if (target.kind === "session") {
      return {
        title: `删除会话「${target.title}」？`,
        description: `将永久删除这个会话及其中 ${target.messageCount} 条消息（保存在本浏览器）；删除后无法恢复。`,
        confirmLabel: "删除会话",
      };
    }
    return {
      title: `清空会话「${target.title}」？`,
      description: clearSessionDescription(
        target.messageCount,
        target.unsentDraftChars,
        target.unsentAttachmentCount,
      ),
      confirmLabel: "清空会话",
    };
  })();

  return (
    // 票 81 一屏布局：根节点在桌面端撑满可视高度，页头固定，三栏（会话/对话/参数）
    // 各自占位不变——切会话或换模型时列宽与高度都不互相挤动。
    <div className="flex min-h-0 flex-col gap-3 xl:h-full">
      <PageHeader className="shrink-0" title="模型试验" />
      <SessionSaveNotice reason={persistenceFailure} onRetry={retrySessionSave} />
      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row lg:flex-wrap xl:flex-nowrap">
        {/* 票 166：窄屏顺序 = 参数 → 对话 → 会话列表（width < 1024）；1280 起三栏，1024–1279 保持会话+对话同屏、参数移到下一行铺满。 */}
        <aside className="order-3 flex min-h-0 flex-col rounded-lg border border-border bg-surface p-2 lg:order-1 lg:h-[60vh] lg:w-60 lg:shrink-0 xl:h-auto">
          <SessionList
            sessions={state.sessions}
            activeId={activeSession.id}
            onSelect={selectSession}
            onNew={newSession}
            onRename={renameSession}
            onDelete={requestDeleteSession}
            onCopy={copySession}
            onRetry={retrySession}
            onClear={requestClearSession}
            onExport={exportSessions}
            onImport={importSessions}
            busy={streaming}
          />
        </aside>

        <section
          data-slot="playground-chat"
          className="order-2 flex min-h-[60vh] min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-surface lg:h-[60vh] lg:min-h-0 xl:h-auto"
        >
          <div className="relative min-h-0 flex-1">
            <div ref={scrollRef} onScroll={handleScroll} className="h-full overflow-y-auto">
              {activeSession.messages.length === 0 ? (
                <ChatHero
                  hasModel={modelReady}
                  onPick={setDraft}
                  modelListPending={
                    !modelReady && (modelsQuery.isPending || modelsQuery.isFetching)
                  }
                  modelListError={
                    !modelReady && modelsQuery.isError ? errorMessage(modelsQuery.error) : null
                  }
                  onRetryModelList={() => void modelsQuery.refetch()}
                />
              ) : (
                <MessageList
                  messages={activeSession.messages}
                  streamingId={streamingId}
                  canSeeCost={canSeeCost}
                  onRetryMessage={retryMessage}
                  onDeleteMessage={requestDeleteMessage}
                />
              )}
            </div>
            {!atBottom && activeSession.messages.length > 0 ? (
              <Button
                variant="secondary"
                size="sm"
                className="absolute bottom-3 right-3 gap-1 shadow-md"
                onClick={scrollToBottom}
              >
                <ArrowDown className="h-3.5 w-3.5" />
                回到底部
              </Button>
            ) : null}
          </div>
          <Composer
            value={draft}
            onChange={setDraft}
            onSend={send}
            onStop={stop}
            onFiles={handleFiles}
            onRemoveAttachment={removeAttachment}
            attachments={attachments}
            streaming={streaming}
            disabled={!modelReady || streaming}
            modelReady={modelReady}
            model={params.model}
            thinkingLabel={thinkingLabel}
            onOpenModels={() => setModelDialogOpen(true)}
          />
        </section>

        <aside
          data-slot="playground-params"
          className="order-1 flex min-h-0 flex-col lg:order-3 lg:w-full xl:w-96 xl:shrink-0 2xl:w-104"
        >
          <ParamsPanel
            value={params}
            onChange={setParams}
            disabled={streaming}
            onOpenModels={() => setModelDialogOpen(true)}
            modelInfo={activeModelInfo}
            modelInfoStatus={modelInfoStatus}
            modelInfoError={modelInfoError}
            onRetryModelInfo={() => {
              void myModelsQuery.refetch();
              if (modelsQuery.isError) void modelsQuery.refetch();
            }}
          />
        </aside>

        <ModelDialog
          open={modelDialogOpen}
          onOpenChange={setModelDialogOpen}
          load={loadChatModels}
          value={params.model}
          onSelect={(name) => setParams((prev) => ({ ...prev, model: name }))}
          thinkingMode={params.thinkingMode}
          onThinkingModeChange={(mode) => setParams((prev) => ({ ...prev, thinkingMode: mode }))}
          modelInfo={activeModelInfo}
        />
      </div>
      {pendingLocalDelete && deleteDialog ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingLocalDelete(null);
          }}
          title={deleteDialog.title}
          description={deleteDialog.description}
          confirmLabel={deleteDialog.confirmLabel}
          destructive
          onConfirm={() => {
            const target = pendingLocalDelete;
            setPendingLocalDelete(null);
            if (!target) return;
            if (target.kind === "message") executeDeleteMessage(target);
            else if (target.kind === "session") executeDeleteSession(target.sessionId);
            else executeClearSession(target);
          }}
        />
      ) : null}
    </div>
  );
}
