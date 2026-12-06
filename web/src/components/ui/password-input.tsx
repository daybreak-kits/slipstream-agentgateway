import { forwardRef, useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";

import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export type PasswordInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type">;

/**
 * 密码输入框（规范 12 / 票 95）：右侧常驻「显示 / 隐藏密码」切换，明文只在本地切换。
 *
 * - 切换按钮是 IconButton（36×36，aria-label 类型层必填、aria-pressed 报当前状态），
 *   不写裸 button；输入框内部右侧留固定 40px 槽位，切换不改变输入框宽度（规范 12）。
 * - type 只能由本组件管理：调用点不能传 type="password"，避免各表单各写一套切换。
 * - 明文不落库、不写日志（口令只走提交请求），切换只是把 input 的 type 在
 *   password / text 之间切换。
 */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  function PasswordInput({ className, disabled, ...rest }, ref) {
    const [visible, setVisible] = useState(false);
    const toggleLabel = visible ? "隐藏密码" : "显示密码";
    return (
      <div className="relative" data-slot="password-input">
        <Input
          ref={ref}
          type={visible ? "text" : "password"}
          disabled={disabled}
          // pr-10：给右侧 36×36 切换按钮留固定槽位，切换前后输入框宽度不变。
          className={cn("pr-10", className)}
          {...rest}
        />
        <IconButton
          data-slot="password-toggle"
          aria-label={toggleLabel}
          aria-pressed={visible}
          disabled={disabled}
          onClick={() => setVisible((current) => !current)}
          className="absolute right-0 top-0 text-muted-foreground hover:text-title"
        >
          {visible ? (
            <EyeOff aria-hidden="true" className="h-4 w-4" />
          ) : (
            <Eye aria-hidden="true" className="h-4 w-4" />
          )}
        </IconButton>
      </div>
    );
  },
);
