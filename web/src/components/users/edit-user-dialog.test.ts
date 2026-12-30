import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { roleOptionsForEdit } from "./edit-user-role";

/**
 * v4.3 A43-01（审计阻断）：编辑用户时当前角色不在 roles 列表（自定义角色 / roles:read 缺失 /
 * 角色列表尚在加载或失败），不得把角色静默改成列表首项（可能是 admin），保存其它字段时
 * 也不能顺带提交被改写的角色。当前角色必须原样保留并作为可选项展示。
 */
const source = readFileSync(new URL("./edit-user-dialog.tsx", import.meta.url), "utf8");

const roles = [
  { key: "admin", name: "管理用户" },
  { key: "customer", name: "客户" },
  { key: "reseller", name: "分销商" },
];

describe("A43-01 编辑用户角色：未知原角色必须保留", () => {
  it("不再用 roles[0] 或 customer 作为缺失角色的兜底，也不再用 effect 自动改角色", () => {
    expect(source).not.toMatch(/roles\[0\]/);
    expect(source).not.toContain("setRole(roles[0]");
    expect(source).not.toContain('?? "customer"');
    expect(source).toContain("role: user.role");
  });

  it("当前角色不在列表时把它作为首项原样保留，选项列表到达后恢复服务端名称", () => {
    const missing = roleOptionsForEdit(roles, "custom_auditor");
    expect(missing[0]).toEqual({ key: "custom_auditor", name: "custom_auditor（当前角色）" });
    expect(missing.slice(1)).toEqual(roles);
    expect(roleOptionsForEdit(roles, "customer")).toEqual(roles);
    expect(roleOptionsForEdit(roles, "admin")).toEqual(roles);
    expect(roleOptionsForEdit([], "custom_auditor")).toEqual([
      { key: "custom_auditor", name: "custom_auditor（当前角色）" },
    ]);
  });
});
