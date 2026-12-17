import { cva, type VariantProps } from "class-variance-authority";
import { AlertCircle, CheckCircle2, Info, TriangleAlert } from "lucide-react";
import { forwardRef, type HTMLAttributes } from "react";

import { TONE_ALERT, type SemanticTone } from "@/lib/semantic-tone";
import { cn } from "@/lib/utils";

const alertVariants = cva(
  "relative grid w-full grid-cols-[0_1fr] items-start gap-y-0.5 rounded-md border px-3.5 py-3 text-sm leading-relaxed has-[>svg]:grid-cols-[1rem_1fr] has-[>svg]:gap-x-2.5 [&>svg]:size-4 [&>svg]:translate-y-0.5",
  {
    variants: {
      variant: {
        neutral: TONE_ALERT.neutral,
        info: TONE_ALERT.info,
        danger: TONE_ALERT.danger,
        warning: TONE_ALERT.warning,
        success: TONE_ALERT.success,
      },
    },
    defaultVariants: {
      variant: "neutral",
    },
  },
);

const icons: Record<SemanticTone, typeof Info> = {
  neutral: Info,
  info: Info,
  danger: AlertCircle,
  warning: TriangleAlert,
  success: CheckCircle2,
} as const;

export interface AlertProps
  extends HTMLAttributes<HTMLDivElement>, VariantProps<typeof alertVariants> {}

export const Alert = forwardRef<HTMLDivElement, AlertProps>(
  ({ className, variant = "neutral", children, ...props }, ref) => {
    const Icon = icons[variant ?? "neutral"];
    return (
      <div
        ref={ref}
        role="alert"
        data-slot="alert"
        className={cn(alertVariants({ variant }), className)}
        {...props}
      >
        <Icon aria-hidden="true" className="shrink-0" />
        {children}
      </div>
    );
  },
);
Alert.displayName = "Alert";

export const AlertTitle = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      ref={ref}
      data-slot="alert-title"
      className={cn("col-start-2 line-clamp-1 min-h-4 font-medium tracking-tight", className)}
      {...props}
    />
  ),
);
AlertTitle.displayName = "AlertTitle";

export const AlertDescription = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      ref={ref}
      data-slot="alert-description"
      className={cn("col-start-2 grid justify-items-start gap-1 text-sm opacity-90", className)}
      {...props}
    />
  ),
);
AlertDescription.displayName = "AlertDescription";
