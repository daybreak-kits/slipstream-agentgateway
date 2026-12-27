import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { ROLES_WRITE_SUPERADMIN_WARNING } from "./role-permission-editor";

/** ADR-071 / 审计 A08：roles:write 走超管等价口径；界面必须在授权处明确告知代价。 */
const source = readFileSync(new URL("./role-permission-editor.tsx", import.meta.url), "utf8");

describe("ADR-071 roles:write 超管等价告知", () => {
  it("权限矩阵始终标注 roles:write 等同超级管理员，勾选后顶部出现警示", () => {
    expect(ROLES_WRITE_SUPERADMIN_WARNING).toContain("等同超级管理员");
    expect(ROLES_WRITE_SUPERADMIN_WARNING).toContain("可授予任意权限");
    expect(source).toContain('entry.key === "roles:write"');
    expect(source).toContain('value.has("roles:write")');
    expect(source).toContain("data-slot=\"roles-write-superadmin-warning\"");
    expect(source).toMatch(/<Alert variant="warning"/);
  });
});
