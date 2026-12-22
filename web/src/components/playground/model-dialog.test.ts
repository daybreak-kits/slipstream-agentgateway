import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = readFileSync(fileURLToPath(new URL("./model-dialog.tsx", import.meta.url)), "utf8");
const description = source.match(/<DialogDescription[^>]*>([\s\S]*?)<\/DialogDescription>/)?.[1] ?? "";

describe("模型选择弹窗：说明文案不写死每页条数（票 207）", () => {
  it("分页原语可调每页行数，说明不再写死「每页 25 条」", () => {
    expect(source).toContain("onPageSizeChange={changePageSize}");
    expect(description).not.toContain("每页 25 条");
    expect(description).toContain("每页行数可调");
  });
});
