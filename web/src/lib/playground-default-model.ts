import type { MyModelOut } from "@/types";

/**
 * 模型试验默认模型（票 226 裁定 1B）：模型试验是对话试验台，默认优先取第一页里
 * 第一条 chat 类模型；整页没有 chat 时才退回第一条；空列表返回空串（不选）。
 *
 * 调用方只在当前还没选模型（params.model 为空）时使用，不覆盖用户手选。
 */
export function pickDefaultPlaygroundModel(
  models: ReadonlyArray<Pick<MyModelOut, "name" | "model_type">>,
): string {
  if (models.length === 0) return "";
  const chat = models.find((model) => model.model_type === "chat");
  return (chat ?? models[0]!).name;
}
