import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { logoutAdmin } from "./auth";
import { ApiError, TIMEOUT_ERROR_CODE, errorMessage } from "./control-plane/errors";
import { toast } from "./notify";

/** 退出动作的外部效果（纯函数可测；不直接依赖路由/缓存实现）。 */
export interface LogoutContext {
  logout: () => Promise<void>;
  /** 只在服务端明确确认撤销后调用：清空本地会话缓存。 */
  clearSession: () => void;
  /** 只在服务端明确确认撤销后调用：回到登录页。 */
  goLogin: () => void;
}

/** 退出失败的可操作说明：保持当前登录、不宣称已撤销，并说明下一步。 */
export function logoutFailureReason(error: unknown): string {
  if (error instanceof ApiError && error.code === TIMEOUT_ERROR_CODE) {
    return "退出请求超时，服务端会话尚未确认撤销。当前仍保持登录；请检查网络后重试。";
  }
  if (error instanceof ApiError && error.status === 0) {
    return "网络连接失败，退出请求没有送达，服务端会话尚未确认撤销。当前仍保持登录；请检查网络后重试。";
  }
  if (error instanceof ApiError) {
    return (
      "服务端返回错误（HTTP " +
      error.status +
      "：" +
      error.message +
      "），会话尚未确认撤销。当前仍保持登录；可重试退出，或联系管理员检查服务。"
    );
  }
  return (
    "退出请求失败：" +
    errorMessage(error) +
    "。当前仍保持登录；服务端会话尚未确认撤销，可重试退出。"
  );
}

/**
 * F05：退出登录的唯一结果归属。
 *
 * - 只有 logout()（服务端明确成功）返回后，才清缓存、去登录页、提示已退出；
 * - 500/超时/断网等失败保持当前登录状态与缓存不动，不跳转、不宣称服务端会话已撤销，
 *   以带「重试」动作的错误提示就地反馈；重试同一动作，成功后才走正常退出。
 */
export async function runLogout(
  context: LogoutContext,
  retry?: () => Promise<boolean>,
): Promise<boolean> {
  const retryLogout = retry ?? (() => runLogout(context));
  try {
    await context.logout();
    context.clearSession();
    context.goLogin();
    toast.success("已退出登录", { description: "服务端会话已撤销，已回到登录页" });
    return true;
  } catch (error) {
    toast.error("退出失败，仍保持登录", {
      description: logoutFailureReason(error),
      action: { label: "重试", onClick: () => void retryLogout() },
    });
    return false;
  }
}

/**
 * 顶栏退出登录 hook：pending 期间禁止重复发起（菜单项禁用并写明正在等待服务端确认），
 * 失败后 pending 复位可重试；本地缓存清理与跳登录都收口在 runLogout 的成功分支。
 */
export function useLogout(): { pending: boolean; logout: () => Promise<boolean> } {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const logout = async (): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setPending(true);
    try {
      return await runLogout(
        {
          logout: () => logoutAdmin(),
          clearSession: () => queryClient.clear(),
          goLogin: () => navigate("/login", { replace: true }),
        },
        () => logout(),
      );
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };
  return { pending, logout };
}
