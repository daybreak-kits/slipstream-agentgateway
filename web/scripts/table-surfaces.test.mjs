/**
 * 票 195：「全站带行操作的表」清单改为派生，不再手抄 12 项。
 *
 * 手抄清单的毛病是新增页静默漏检：后来加的表格只有写清单的人记得补。这里给派生函数
 * 写用例：只要是「声明了操作列的表格」就必须被扫到，裸表（自己写 <table>）也算。
 */
import { describe, expect, it } from "vitest";

import {
  deriveActionTables,
  deriveIdentifierMarks,
  deriveRawActionTables,
} from "./table-surfaces.mjs";

describe("table-surfaces", () => {
  it("从列定义派生出带行操作的表", () => {
    const tables = deriveActionTables([
      { path: "src/pages/upstreams.tsx", text: 'const c = [{ key: "name" }, { key: "actions", sticky: "right" }];' },
      { path: "src/pages/plain.tsx", text: 'const c = [{ key: "name" }];' },
    ]);
    expect(tables.map((table) => table.path)).toEqual(["src/pages/upstreams.tsx"]);
    expect(tables[0].actions).toBe(1);
  });

  it("id: \"actions\" 与 key: \"actions\" 两种写法都算", () => {
    const tables = deriveActionTables([
      { path: "src/a.tsx", text: 'id: "actions",' },
      { path: "src/b.tsx", text: 'key: "actions",' },
    ]);
    expect(tables.map((table) => table.path)).toEqual(["src/a.tsx", "src/b.tsx"]);
  });

  it("自己写表格元素且有操作列的文件是裸表（必须复用冻结列类）", () => {
    const raw = deriveRawActionTables([
      { path: "src/raw.tsx", text: "<Table><THead><tr><TH>名称</TH><TH>操作</TH></tr></THead></Table>" },
      { path: "src/frozen.tsx", text: '<table><tr><th>操作</th></tr></table>' },
    ]);
    expect(raw.map((table) => table.path)).toEqual(["src/raw.tsx", "src/frozen.tsx"]);
  });

  it("没有操作列的裸表（如 diff 视图）不算", () => {
    const raw = deriveRawActionTables([
      { path: "src/diff.tsx", text: '<table className="w-full"><tbody><tr><td>a</td></tr></tbody></table>' },
    ]);
    expect(raw).toEqual([]);
  });

  it("标识列标记按文件派生，一张表可以有多条", () => {
    const marks = deriveIdentifierMarks([
      { path: "src/a.tsx", text: "identifier: true, identifier: true," },
      { path: "src/b.tsx", text: "const a = 1;" },
    ]);
    expect(marks).toEqual([{ path: "src/a.tsx", count: 2 }]);
  });
});
