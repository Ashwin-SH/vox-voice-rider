import { type HTMLAttributes } from "react";
import { cn } from "./cn";

type Tone = "primary" | "success" | "danger" | "warn" | "neutral";

const TONE: Record<Tone, string> = {
  primary: "bg-primary-500/15 text-primary-400",
  success: "bg-success/15 text-success",
  danger: "bg-danger/15 text-danger",
  warn: "bg-warn/15 text-warn",
  neutral: "bg-paper-2 text-ink-600 border border-line",
};

// Badge / Pill — small status label.
export function Badge({ tone = "neutral", className, ...props }: { tone?: Tone } & HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-semibold leading-none", TONE[tone], className)}
      {...props}
    />
  );
}

// Stat — a label/value pair (earnings, rides, …).
export function Stat({ label, value, accent, className }: { label: string; value: string; accent?: boolean; className?: string }) {
  return (
    <div className={cn("text-right", className)}>
      <div className={cn("text-sm font-extrabold tabular-nums", accent ? "text-primary-400" : "text-ink")}>{value}</div>
      <div className="text-[10px] text-ink-400 font-medium">{label}</div>
    </div>
  );
}
