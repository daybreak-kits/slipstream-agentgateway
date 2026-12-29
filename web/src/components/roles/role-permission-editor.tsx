import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { PermissionGroup } from "@/lib/roles";

/** ADR-071 / 审计 A08：roles:write 是超管等价权限，矩阵里必须把代价写在授予处。 */
export const ROLES_WRITE_SUPERADMIN_WARNING =
  "该权限（roles:write）等同超级管理员：可授予任意权限；授予任何人之前请确认其可信。";

interface RolePermissionEditorProps {
  /** GET /api/v1/permissions 的分组（后端注册表，前端不硬编键名） */
  groups: PermissionGroup[];
  /** 已勾选的权限键 */
  value: ReadonlySet<string>;
  onChange: (next: string[]) => void;
  /** 内置角色只读展示 */
  readOnly?: boolean;
}

/**
 * 权限编辑器（ADR-023）：按后端分组的 7 个小节渲染 checkbox 列表，
 * 每组带全选/清空；绝不渲染角色 × 权限的大矩阵。
 */
export function RolePermissionEditor({
  groups,
  value,
  onChange,
  readOnly = false,
}: RolePermissionEditorProps) {
  const toggle = (key: string) => {
    if (readOnly) return;
    const next = new Set(value);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange([...next].sort());
  };

  const selectGroup = (group: PermissionGroup, selected: boolean) => {
    if (readOnly) return;
    const next = new Set(value);
    for (const entry of group.permissions) {
      if (selected) next.add(entry.key);
      else next.delete(entry.key);
    }
    onChange([...next].sort());
  };

  return (
    <div className="space-y-4">
      {value.has("roles:write") ? (
        <Alert variant="warning" data-slot="roles-write-superadmin-warning">
          {ROLES_WRITE_SUPERADMIN_WARNING}
        </Alert>
      ) : null}
      {groups
        .flatMap((group) => group.permissions)
        .filter((entry) => entry.high_risk && value.has(entry.key))
        .map((entry) => (
          <Alert key={entry.key} variant="warning" data-slot="high-risk-permission-warning">
            {entry.label}（{entry.key}）：{entry.description}
          </Alert>
        ))}
      {groups.map((group) => {
        const granted = group.permissions.filter((entry) => value.has(entry.key)).length;
        return (
          <section key={group.group} className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-2sm font-semibold text-title">{group.group}</h4>
              <span className="tnum text-2xs text-faint">
                {granted}/{group.permissions.length}
              </span>
              {!readOnly && (
                <span className="ml-auto flex items-center gap-1">
                  <Button variant="ghost" size="sm" onClick={() => selectGroup(group, true)}>
                    全选
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => selectGroup(group, false)}>
                    清空
                  </Button>
                </span>
              )}
            </div>
            <div className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
              {group.permissions.map((entry) => (
                <label
                  key={entry.key}
                  className={
                    "flex cursor-pointer items-start gap-2 rounded-control px-1 py-0.5 transition-colors hover:bg-surface-2" +
                    (readOnly ? " cursor-default hover:bg-transparent" : "")
                  }
                >
                  <Checkbox
                    className="mt-0.5"
                    checked={value.has(entry.key)}
                    onCheckedChange={() => toggle(entry.key)}
                    disabled={readOnly}
                    aria-label={entry.label + "（" + entry.key + "）"}
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-2sm text-body">{entry.label}</span>
                    <span
                      className="block truncate font-mono text-2xs text-faint"
                      title={entry.description}
                    >
                      {entry.key}
                    </span>
                    {entry.high_risk ? (
                      <span
                        className="block text-2xs text-warning-text"
                        data-slot="high-risk-permission-note"
                      >
                        {entry.description}
                      </span>
                    ) : entry.key === "roles:write" ? (
                      <span className="block text-2xs text-warning-text">
                        等同超级管理员：可授予任意权限
                      </span>
                    ) : entry.default_for_new_role ? (
                      <span className="block text-2xs text-faint" data-slot="default-new-role-note">
                        {entry.description}
                      </span>
                    ) : null}
                  </span>
                </label>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
