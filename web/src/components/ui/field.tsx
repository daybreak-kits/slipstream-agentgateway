"use client";

import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useId,
  useMemo,
  type ReactElement,
  type ReactNode,
} from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";

function FieldSet({ className, ...props }: React.ComponentProps<"fieldset">) {
  return (
    <fieldset
      data-slot="field-set"
      className={cn(
        "flex flex-col gap-6",
        "has-[>[data-slot=checkbox-group]]:gap-3 has-[>[data-slot=radio-group]]:gap-3",
        className,
      )}
      {...props}
    />
  );
}

function FieldLegend({
  className,
  variant = "legend",
  ...props
}: React.ComponentProps<"legend"> & { variant?: "legend" | "label" }) {
  return (
    <legend
      data-slot="field-legend"
      data-variant={variant}
      className={cn(
        "mb-3 font-medium",
        "data-[variant=legend]:text-base",
        "data-[variant=label]:text-sm",
        className,
      )}
      {...props}
    />
  );
}

function FieldGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="field-group"
      className={cn(
        "group/field-group @container/field-group flex w-full flex-col gap-7 data-[slot=checkbox-group]:gap-3 [&>[data-slot=field-group]]:gap-4",
        className,
      )}
      {...props}
    />
  );
}

/** 必填上下文：Field 标 required，内部 FieldLabel 自动补星号（不必每个调用点重复写）。 */
const FieldRequiredContext = createContext(false);

/** 控件 id 上下文：Field 用 useId 生成并注入单个子控件，FieldLabel 用它补 htmlFor。 */
const FieldIdContext = createContext<string | undefined>(undefined);

const fieldVariants = cva("group/field data-[invalid=true]:text-destructive flex w-full gap-3", {
  variants: {
    orientation: {
      vertical: ["flex-col [&>*]:w-full [&>.sr-only]:w-auto"],
      horizontal: [
        "flex-row items-center",
        "[&>[data-slot=field-label]]:flex-auto",
        "has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px has-[>[data-slot=field-content]]:items-start",
      ],
      responsive: [
        "@md/field-group:flex-row @md/field-group:items-center @md/field-group:[&>*]:w-auto flex-col [&>*]:w-full [&>.sr-only]:w-auto",
        "@md/field-group:[&>[data-slot=field-label]]:flex-auto",
        "@md/field-group:has-[>[data-slot=field-content]]:items-start @md/field-group:has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px",
      ],
    },
  },
  defaultVariants: {
    orientation: "vertical",
  },
});

function Field({
  className,
  orientation = "vertical",
  required = false,
  label,
  hint,
  htmlFor,
  children,
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof fieldVariants> & {
    /** 必填字段（规范 12）：标签后自动补「*」，并由表单顶部统一说明「* 为必填项」。 */
    required?: boolean;
    /** 便捷写法：字段标签文案；等价于 FieldLabel，但自动把 htmlFor 指向注入的控件 id。 */
    label?: ReactNode;
    /** 便捷写法：字段说明；渲染在控件下方。 */
    hint?: ReactNode;
    /** 控件 id：给了就不再向单个子控件注入 id（Select 等不落 DOM 的组合控件用它）。 */
    htmlFor?: string;
  }) {
  // useId 产物含框架特殊字符（如 :r0:），转成可安全放进 id/htmlFor 的片段。
  const autoId = "field-" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const onlyChild =
    Children.count(children) === 1 && isValidElement(children)
      ? (children as ReactElement<{ id?: string }>)
      : null;
  const childId = onlyChild?.props.id;
  const canInject =
    htmlFor === undefined &&
    Boolean(onlyChild) &&
    childId === undefined &&
    typeof onlyChild?.type !== "symbol";
  const controlId = htmlFor ?? childId ?? (canInject ? autoId : undefined);
  const labelId = autoId + "-label";
  const control = canInject
    ? cloneElement(onlyChild as ReactElement<{ id?: string }>, { id: autoId })
    : children;
  // 便捷写法里控件统一再包一层：Field 的 vertical 变体给直接子元素 w-full，
  // 开关/勾选框这类固定尺寸控件若当直接子元素会被拉成整行。
  const controlBox =
    label !== undefined ? (
      <div
        className="min-w-0 w-full"
        {...(controlId === undefined ? { role: "group", "aria-labelledby": labelId } : {})}
      >
        {control}
      </div>
    ) : (
      control
    );
  const body =
    label !== undefined || hint !== undefined ? (
      <>
        {label !== undefined ? (
          <FieldLabel id={labelId} htmlFor={controlId}>
            {label}
          </FieldLabel>
        ) : null}
        {controlBox}
        {hint !== undefined ? <FieldDescription>{hint}</FieldDescription> : null}
      </>
    ) : (
      control
    );
  return (
    <FieldRequiredContext.Provider value={required}>
      <FieldIdContext.Provider value={controlId}>
        <div
          role="group"
          data-slot="field"
          data-orientation={orientation}
          data-required={required ? "true" : undefined}
          className={cn(fieldVariants({ orientation }), className)}
          {...props}
        >
          {body}
        </div>
      </FieldIdContext.Provider>
    </FieldRequiredContext.Provider>
  );
}

/** 必填星号：标签后紧跟「*」（规范 12），与表单顶部的「* 为必填项」说明配对。 */
function RequiredMark({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="required-mark"
      // 星号偏移只在这里定义一次：抵消 Label 的 gap-2，留 4px（规范 4.1 / 12）。
      className={cn("-ml-1 text-danger-text", className)}
      {...props}
    >
      *
    </span>
  );
}

/** 表单顶部必填说明（规范 12）：有必填字段的表单在顶部放一行「* 为必填项」。 */
function RequiredFieldsNote({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="required-fields-note"
      className={cn("max-w-[40em] text-2xs text-faint", className)}
      {...props}
    >
      * 为必填项
    </p>
  );
}

function FieldContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="field-content"
      className={cn("group/field-content flex flex-1 flex-col gap-1.5 leading-snug", className)}
      {...props}
    />
  );
}

function FieldLabel({
  className,
  required,
  children,
  htmlFor,
  ...props
}: React.ComponentProps<typeof Label> & {
  /** 单独覆盖上下文：默认跟随外层 Field 的 required。 */
  required?: boolean;
}) {
  const inheritedRequired = useContext(FieldRequiredContext);
  const inheritedId = useContext(FieldIdContext);
  const isRequired = required ?? inheritedRequired;
  return (
    <Label
      data-slot="field-label"
      htmlFor={htmlFor ?? inheritedId}
      className={cn(
        "group/field-label peer/field-label flex w-fit gap-2 leading-snug group-data-[disabled=true]/field:opacity-50",
        "has-[>[data-slot=field]]:w-full has-[>[data-slot=field]]:flex-col has-[>[data-slot=field]]:rounded-md has-[>[data-slot=field]]:border [&>[data-slot=field]]:p-4",
        "has-data-[state=checked]:bg-primary/5 has-data-[state=checked]:border-primary dark:has-data-[state=checked]:bg-primary/10",
        className,
      )}
      {...props}
    >
      {children}
      {isRequired ? <RequiredMark /> : null}
    </Label>
  );
}

function FieldTitle({ className, children, ...props }: React.ComponentProps<"div">) {
  const inheritedRequired = useContext(FieldRequiredContext);
  return (
    <div
      data-slot="field-label"
      className={cn(
        "flex w-fit items-center gap-2 text-sm font-medium leading-snug group-data-[disabled=true]/field:opacity-50",
        className,
      )}
      {...props}
    >
      {children}
      {inheritedRequired ? <RequiredMark /> : null}
    </div>
  );
}

function FieldDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="field-description"
      className={cn(
        "max-w-[40em] text-faint text-sm font-normal leading-normal group-has-[[data-orientation=horizontal]]/field:text-balance",
        "nth-last-2:-mt-1 last:mt-0 [[data-variant=legend]+&]:-mt-1.5",
        "[&>a:hover]:text-primary [&>a]:underline [&>a]:underline-offset-4",
        className,
      )}
      {...props}
    />
  );
}

function FieldSeparator({
  children,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  children?: React.ReactNode;
}) {
  return (
    <div
      data-slot="field-separator"
      data-content={!!children}
      className={cn(
        "relative -my-2 h-5 text-sm group-data-[variant=outline]/field-group:-mb-2",
        className,
      )}
      {...props}
    >
      <Separator className="absolute inset-0 top-1/2" />
      {children && (
        <span
          className="bg-surface text-faint relative mx-auto block w-fit px-2"
          data-slot="field-separator-content"
        >
          {children}
        </span>
      )}
    </div>
  );
}

function FieldError({
  className,
  children,
  errors,
  ...props
}: React.ComponentProps<"div"> & {
  errors?: Array<{ message?: string } | undefined>;
}) {
  const content = useMemo(() => {
    if (children) {
      return children;
    }

    if (!errors) {
      return null;
    }

    if (errors?.length === 1 && errors[0]?.message) {
      return errors[0].message;
    }

    return (
      <ul className="ml-4 flex list-disc flex-col gap-1">
        {errors.map((error, index) => error?.message && <li key={index}>{error.message}</li>)}
      </ul>
    );
  }, [children, errors]);

  if (!content) {
    return null;
  }

  return (
    <div
      role="alert"
      data-slot="field-error"
      className={cn("text-destructive text-sm font-normal", className)}
      {...props}
    >
      {content}
    </div>
  );
}

export {
  Field,
  FieldLabel,
  RequiredFieldsNote,
  RequiredMark,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldContent,
  FieldTitle,
};
