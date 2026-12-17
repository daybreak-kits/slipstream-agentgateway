/**
 * 每页条数（票 189）：档位表、默认档与「取全量」档都只有一处真源。
 *
 * 后端 `api/src/l06_api/deps.py` 的 ALLOWED_PAGE_SIZES / DEFAULT_PAGE_SIZE 经
 * ops/contract/gen_ts.py 生成到 `@/generated/contract`；这里只补一个派生量，
 * 页面与请求层都从这里取，不要再写 50 / 200 这类裸字面量（门禁会失败）。
 */
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_TIERS } from "@/generated/contract";

export { DEFAULT_PAGE_SIZE };

/** 「取全量」的页宽：档位表的最大档（后端只接受档位里的值）。 */
export const MAX_PAGE_SIZE = PAGE_SIZE_TIERS.at(-1) ?? DEFAULT_PAGE_SIZE;
