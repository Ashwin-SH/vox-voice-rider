// Evocative skins for the two rider platforms — brand colours + wordmark + role,
// no real logos. Switching platform reskins the same working app (VOX on top).
import type { OrderKind } from "@/lib/types";

export type PlatformId = "rapido" | "zomato";

export interface Platform {
  id: PlatformId;
  name: string;
  role: string; // what the platform calls its riders
  kind: OrderKind; // which scenario pool + workflow terminology this skin uses
  requestLabel: string; // "New ride request" / "New order"
  pickupLabel: string; // "Pickup" / "Restaurant"
  dropLabel: string; // "Drop" / "Customer"
  steps: string[]; // 6 labels aligned with the lifecycle STEPS keys
  accent: string; // VOX violet — fixed across platforms (one identity)
  accentDim: string;
  onAccent: string;
  headerBg: string; // VOX Midnight chrome (dark), same for all platforms
  headerFg: string;
  brandDot: string; // the platform's own brand colour — used ONLY as a small label dot
  glow: string;
}

// VOX Midnight identity is constant; the "platform" only changes copy + a small brand dot.
const VOX = { accent: "#7C5CFF", accentDim: "#9D83FF", onAccent: "#FFFFFF", headerBg: "#16181F", headerFg: "#F4F5F7", glow: "rgba(124,92,255,0.18)" };

export const PLATFORMS: Record<PlatformId, Platform> = {
  rapido: {
    id: "rapido",
    name: "Rapido",
    role: "Captain",
    kind: "ride",
    requestLabel: "New ride request",
    pickupLabel: "Pickup",
    dropLabel: "Drop",
    steps: ["Accepted", "To pickup", "Passenger", "To drop", "Dropped", "Paid"],
    brandDot: "#FFCD00",
    ...VOX,
  },
  zomato: {
    id: "zomato",
    name: "Zomato",
    role: "Delivery Partner",
    kind: "food",
    requestLabel: "New order",
    pickupLabel: "Restaurant",
    dropLabel: "Customer",
    steps: ["Accepted", "To restaurant", "Picked up", "To customer", "Delivered", "Paid"],
    brandDot: "#E23744",
    ...VOX,
  },
};

export const PLATFORM_IDS: PlatformId[] = ["rapido", "zomato"];
