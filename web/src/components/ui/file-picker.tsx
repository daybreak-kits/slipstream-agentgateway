import { useRef, type ReactNode } from "react";

import { Button, type ButtonProps } from "@/components/ui/button";

export interface FilePickerProps {
  /** 用户选中文件后回调（同一文件再次选择也会触发）。 */
  onFile: (file: File) => void;
  accept?: string;
  disabled?: boolean;
  children: ReactNode;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  className?: string;
  title?: string;
  "aria-describedby"?: string;
  /** 文件输入的可访问名；缺省取按钮文案。 */
  inputAriaLabel?: string;
}

/**
 * 最小文件选择原语（RED-02）：页面不直接写 `<input type="file">`；
 * 可见 Button 承担键盘激活、禁用与焦点样式，原生文件输入只做隐藏载体。
 */
export function FilePicker({
  onFile,
  accept,
  disabled = false,
  children,
  variant = "secondary",
  size = "md",
  className,
  title,
  "aria-describedby": ariaDescribedBy,
  inputAriaLabel,
}: FilePickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const label =
    inputAriaLabel ?? (typeof children === "string" ? children : "选择文件");
  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        className={className}
        disabled={disabled}
        title={title}
        aria-describedby={ariaDescribedBy}
        onClick={() => inputRef.current?.click()}
      >
        {children}
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="sr-only"
        tabIndex={-1}
        aria-label={label}
        disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onFile(file);
          event.target.value = "";
        }}
      />
    </>
  );
}
