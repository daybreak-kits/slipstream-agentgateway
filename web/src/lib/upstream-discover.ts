/**
 * 「获取上游模型」失败时的原因与下一步（W10 票 64 乙-2）。
 *
 * 拉取上游模型（保存栏的「拉取模型」按钮，票 156）失败时会直接挡在导入弹窗里；只说
 * 「获取失败」等于把人留在原地。这里把 HTTP 状态与上游自己的回执翻成两条：为什么、
 * 接下来做什么。
 */

import {
  ApiError,
  NO_HTTP_STATUS,
  TIMEOUT_ERROR_CODE,
} from "@/lib/control-plane/errors";

export interface DiscoverFailureCopy {
  /** 为什么失败（保留后端原文）。 */
  reason: string;
  /** 下一步做什么。 */
  next: string;
}

export function discoverFailureCopy(error: unknown): DiscoverFailureCopy {
  if (error instanceof ApiError) {
    const message = error.message || "未知错误";
    if (error.status === 401) {
      return {
        reason: "登录状态已失效：" + message,
        next: "重新登录后再试。",
      };
    }
    if (error.status === 403) {
      return {
        reason: "当前角色没有拉取上游模型的权限：" + message,
        next: "请联系管理员开通「维护上游渠道」（upstreams:write）后再试。",
      };
    }
    if (error.status === 404) {
      return {
        reason: "这个上游不存在或已被删除：" + message,
        next: "回到上游列表刷新；确认上游渠道还在后再拉取模型。",
      };
    }
    if (error.status === 409) {
      return {
        reason: "上游当前不可用：" + message,
        next: "先在上游详情页「测试连接」确认地址与密钥，再回来拉取。",
      };
    }
    if (error.status === 422) {
      return {
        reason: "请求参数未被接受：" + message,
        next: "检查协议风格与输入后重试。",
      };
    }
    if (error.status === 429) {
      return {
        reason: "请求过于频繁：" + message,
        next: "稍候重试。",
      };
    }
    if (error.status >= 500) {
      const requestId =
        error.requestId !== "" ? "（request_id " + error.requestId + "）" : "";
      return {
        reason: "用户平台暂时失败：" + message + requestId,
        next: "稍后重试；仍然失败请把这条消息与 request_id 发给管理员（报障时附上）。",
      };
    }
    if (error.status === NO_HTTP_STATUS) {
      if (error.code === TIMEOUT_ERROR_CODE) {
        return {
          reason: "请求超时，探测结果不确定：" + message,
          next: "稍后重试；若曾超时请刷新页面核对上游状态。",
        };
      }
      return {
        reason: "无法连接用户平台：" + message,
        next: "检查浏览器与用户平台的网络，或稍后重试。",
      };
    }
    return {
      reason: message,
      next: "检查上游基础地址与密钥后重试；地址要能访问 models 接口。",
    };
  }
  return {
    reason: error instanceof Error ? error.message : "无法连接用户平台",
    next: "检查浏览器与用户平台的网络，或稍后重试。",
  };
}

/** 上游自己回答了但不可用（discover.status !== "ok"）时的下一步建议。 */
export const DISCOVER_UPSTREAM_REJECTED_NEXT =
  "检查基础地址、上游密钥与网络出口；需要代理时由部署侧配好出网（系统没有代理设置项），再回来拉取。";
