/**
 * 票 172：重要写（充值、调账、批量充值、重置密钥）的幂等键。
 *
 * 键跟着「这一份内容」走：内容没变（用户又点了一次提交、网络失败重试）就复用
 * 同一个键，服务端把第二次当重放、不会再记一笔账；内容一变（改了金额）就换新
 * 键，否则服务端会因为「同一个键配了另一份请求体」判 409。
 */
import { useRef } from "react";

/** 128 位随机串；无 secure context 时用 getRandomValues 兜底（内网 http 部署会走到这里）。 */
export function newIdempotencyKey(): string {
  const source = globalThis.crypto;
  if (typeof source?.randomUUID === "function") return source.randomUUID();
  const bytes = new Uint8Array(16);
  source.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface HeldIdempotencyKey {
  signature: string;
  key: string;
}

/** 纯函数：同一份内容（signature）复用已持有的键，变了或首次才生成新键。 */
export function advanceIdempotencyKey(
  held: HeldIdempotencyKey | null,
  signature: string,
  generate: () => string = newIdempotencyKey,
): HeldIdempotencyKey {
  if (held === null || held.signature !== signature) {
    return { signature, key: generate() };
  }
  return held;
}

/** 一次提交对应的幂等键：signature（要提交的内容）不变就返回同一个键。 */
export function useIdempotencyKey(signature: string): string {
  const held = useRef<HeldIdempotencyKey | null>(null);
  held.current = advanceIdempotencyKey(held.current, signature);
  return held.current.key;
}
