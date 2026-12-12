"use client";

import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "./cn";

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md" | "lg";

const VARIANT: Record<Variant, string> = {
  primary: "bg-primary-500 text-white hover:bg-primary-600 active:bg-primary-700 shadow-vox",
  secondary: "bg-paper text-ink border border-line hover:bg-canvas",
  ghost: "bg-transparent text-ink-600 hover:bg-canvas",
  danger: "bg-danger text-white hover:brightness-110",
};
const SIZE: Record<Size, string> = {
  sm: "h-9 px-3.5 text-[13px] rounded-xl",
  md: "h-11 px-4 text-sm rounded-xl",
  lg: "h-13 px-6 text-[15px] rounded-2xl",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  block?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "primary", size = "md", block, className, ...props },
  ref
) {
  return (
    <button
      ref={ref}
      className={cn(
        "inline-flex items-center justify-center gap-2 font-semibold tracking-tight transition-all",
        "disabled:opacity-50 disabled:pointer-events-none select-none cursor-pointer",
        VARIANT[variant],
        SIZE[size],
        block && "w-full",
        className
      )}
      {...props}
    />
  );
});
