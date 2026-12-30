/**
 * A43-01：编辑既有用户时角色选项必须包含当前角色。列表还在加载、读取失败或账号没有
 * roles:read 时，自定义角色不会出现在服务端列表里；此时原样保留当前角色作为可选项，
 * 绝不自动改成列表首项（那可能是 admin）。列表到达且包含该角色后自然使用服务端名称。
 */
export function roleOptionsForEdit(
  roles: ReadonlyArray<{ key: string; name: string }>,
  currentRole: string,
): Array<{ key: string; name: string }> {
  if (currentRole === "" || roles.some((item) => item.key === currentRole)) return [...roles];
  return [{ key: currentRole, name: currentRole + "（当前角色）" }, ...roles];
}
