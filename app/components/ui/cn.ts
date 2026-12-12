import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

// Merge Tailwind classes safely (later classes win on conflicts). Mico's convention.
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
