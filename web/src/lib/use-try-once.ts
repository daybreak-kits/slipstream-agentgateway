/**
 * 「试一次」（W10 票 64 乙-2）：用现有的模型试验通道替当前账号发一条最小对话，
 * 把结果翻成一句人话。不新造后端接口——基座网关通道、密钥选择（最早的启用密钥）、
 * 余额线与错误文案都由 POST /api/v1/playground/stream 与 sendTurn 给出。
 */

import { useCallback, useState } from "react";

import { sendTurn } from "@/lib/chat/send-turn";

export type TryOnceStatus = "idle" | "running" | "ok" | "error";

export interface TryOnceState {
  status: TryOnceStatus;
  /** 给用户看的一句话：成功说通了多久、失败说清原因。 */
  message: string;
}

const IDLE: TryOnceState = { status: "idle", message: "" };

/** 最小请求：一句话、限 64 个输出词元，够证明链路通又不烧钱。 */
export function useTryOnce(): TryOnceState & {
  run: (model: string) => Promise<boolean>;
  reset: () => void;
} {
  const [state, setState] = useState<TryOnceState>(IDLE);

  const run = useCallback(async (model: string): Promise<boolean> => {
    setState({ status: "running", message: "正在经基座网关请求…" });
    const outcome = await sendTurn({
      model,
      messages: [{ role: "user", content: "你好" }],
      params: { maxTokens: "64" },
      stream: false,
    });
    if (outcome.status === "done") {
      const head =
        outcome.content.length > 0
          ? "通了：返回 " + outcome.content.length + " 字"
          : "通了：上游返回 2xx（没有正文）";
      setState({
        status: "ok",
        message: head + "，用时 " + outcome.elapsedMs + " ms。",
      });
      return true;
    }
    setState({
      status: "error",
      message:
        outcome.status === "aborted" ? "请求已取消。" : (outcome.error ?? "请求失败，请稍后重试。"),
    });
    return false;
  }, []);

  const reset = useCallback(() => setState(IDLE), []);

  return { ...state, run, reset };
}
