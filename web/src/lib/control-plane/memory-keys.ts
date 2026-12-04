import type { ApiKey } from "@/types";

import { clone } from "./memory-adapter";
import { clientKeys, mockUsers } from "./memory/fixtures";
import type { ClientKeysOperations } from "./operations/client-keys";
import { paginateRows } from "./types";

/** 每用户最多 50 把（后端同口径，ADR-023）。 */
const KEY_LIMIT = 50;

let keySeq = clientKeys.length;

function nextKeyId(): string {
  keySeq += 1;
  return "ak_" + String(keySeq).padStart(2, "0");
}

function randomSuffix(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 4; i += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

function requireKey(id: string): ApiKey {
  const row = clientKeys.find((key) => key.id === id);
  if (!row) throw Object.assign(new Error("密钥不存在：" + id), { status: 404, code: "not_found" });
  return row;
}

/** 内存连接密钥域：签发/启停/重命名/重置/删除都在内存行上完成。 */
export function createMemoryClientKeys(): ClientKeysOperations {
  return {
    list: async (query) => {
      const page = paginateRows(
        clientKeys,
        query,
        (row) => (row.name ?? "") + " " + row.key_suffix + " " + row.user_id,
      );
      return { ...page, items: clone(page.items) };
    },
    get: async (id) => clone(requireKey(id)),
    issue: async (userId, body) => {
      const user = mockUsers.find((row) => row.id === userId && row.status !== "deleted");
      if (!user)
        throw Object.assign(new Error("用户不存在：" + userId), { status: 404, code: "not_found" });
      if (clientKeys.filter((key) => key.user_id === userId).length >= KEY_LIMIT) {
        throw Object.assign(new Error("每用户最多 " + KEY_LIMIT + " 把密钥"), {
          status: 409,
          code: "KEY_LIMIT",
        });
      }
      const suffix = randomSuffix();
      const now = Date.now();
      const row: ApiKey = {
        id: nextKeyId(),
        user_id: userId,
        name: body.name?.trim() ?? "",
        mask: "sk-…" + suffix,
        key_suffix: suffix,
        status: "active",
        // 后端发号即把 last_used_at_ms 置为发放时间（client_keys.py:94）。
        last_used_at_ms: now,
        created_at_ms: now,
        version: 1,
        updated_at_ms: now,
      };
      clientKeys.push(row);
      return {
        id: row.id,
        name: row.name,
        key: "sk-ss-" + suffix + "A1B2C3D4",
        note: "密钥只在签发时显示一次；再次查看会写入审计日志。",
      };
    },
    setStatus: async (id, body) => {
      const row = requireKey(id);
      row.status = body.status as ApiKey["status"];
      row.version = (row.version ?? 1) + 1;
      row.updated_at_ms = Date.now();
      return clone(row);
    },
    rename: async (id, body) => {
      const row = requireKey(id);
      row.name = body.name;
      row.version = (row.version ?? 1) + 1;
      row.updated_at_ms = Date.now();
      return clone(row);
    },
    rotate: async (id) => {
      const row = requireKey(id);
      row.key_suffix = randomSuffix();
      row.mask = "sk-…" + row.key_suffix;
      // 轮换同样刷新 last_used_at_ms（client_keys.py:144）。
      row.last_used_at_ms = Date.now();
      return {
        id: row.id,
        key: "sk-ss-" + row.key_suffix + "R9T8U7V6",
        note: "轮换后旧密钥立即失效，请更新所有调用方。",
      };
    },
    remove: async (id) => {
      const index = clientKeys.findIndex((key) => key.id === id);
      if (index < 0)
        throw Object.assign(new Error("密钥不存在：" + id), { status: 404, code: "not_found" });
      clientKeys.splice(index, 1);
    },
    reveal: async (id) => {
      const row = requireKey(id);
      return { id: row.id, key: "sk-ss-" + row.key_suffix + "DEMO0000" };
    },
  };
}
