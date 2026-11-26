import { controlPlane } from "./index";

/**
 * 票 51/53：409 后「加载最新内容」的按 id 重取入口。
 *
 * 三个编辑面（公开模型编辑器、上游编辑、连接密钥）都走详情 GET，不再翻列表找行；
 * 抽成小函数便于单测断言「按钮确实触发重取并回填」。
 */
export function loadUpstreamModelLatest(id: string) {
  return controlPlane.models.getUpstreamModel(id);
}

export function loadPublicModelLatest(id: string) {
  return controlPlane.models.getPublicModel(id);
}

export function loadUpstreamLatest(id: string) {
  return controlPlane.upstreams.get(id);
}

export function loadUserLatest(id: string) {
  return controlPlane.users.get(id);
}

export function loadClientKeyLatest(id: string) {
  return controlPlane.clientKeys.get(id);
}

/** 取最新行并交给回填函数；返回最新行便于调用方继续处理。 */
export async function reloadLatestRow<T>(load: () => Promise<T>, apply: (row: T) => void): Promise<T> {
  const row = await load();
  apply(row);
  return row;
}
