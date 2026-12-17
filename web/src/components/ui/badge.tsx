import type { HTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { TONE_BADGE } from "@/lib/semantic-tone";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center whitespace-nowrap rounded-badge px-1.5 py-0.5 text-2xs font-medium",
  {
    variants: {
      tone: {
        neutral: TONE_BADGE.neutral,
        primary: TONE_BADGE.primary,
        success: TONE_BADGE.success,
        warning: TONE_BADGE.warning,
        danger: TONE_BADGE.danger,
        info: TONE_BADGE.info,
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...rest }: BadgeProps) {
  return <span data-slot="badge" className={cn(badgeVariants({ tone }), className)} {...rest} />;
}
