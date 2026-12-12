"use client";

import { type ButtonHTMLAttributes } from "react";
import { cn } from "./cn";

// A round icon button (header actions, dismiss, etc.).
export function IconButton({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cn(
        "inline-grid place-items-center h-10 w-10 rounded-full border border-line bg-paper text-ink-600",
        "hover:bg-canvas transition-colors disabled:opacity-50 cursor-pointer",
        className
      )}
      {...props}
    />
  );
}
