import { type HTMLAttributes } from "react";
import { cn } from "./cn";

// Card — the base surface (Mico: white, hairline border, soft shadow, 20px radius).
export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("bg-paper border border-line rounded-card shadow-vox", className)} {...props} />;
}

// Sheet — a bottom-sheet surface (rounded top only).
export function Sheet({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("bg-paper rounded-t-sheet shadow-vox-lg", className)} {...props} />;
}

// Surface — a quiet inset panel (chips, insets).
export function Surface({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("bg-canvas border border-line rounded-2xl", className)} {...props} />;
}
