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
  accent: string; // brand colour (becomes --accent across the app)
  accentDim: string;
  onAccent: string; // readable text on the accent colour
  headerBg: string;
  headerFg: string;
  glow: string; // faint top-of-screen tint, so each skin feels distinct
}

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
    accent: "#FFCD00",
    accentDim: "#D9AD00",
    onAccent: "#141414",
    headerBg: "#141414",
    headerFg: "#FFCD00",
    glow: "rgba(255, 205, 0, 0.14)",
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
    accent: "#E23744",
    accentDim: "#A3262F",
    onAccent: "#FFFFFF",
    headerBg: "#E23744",
    headerFg: "#FFFFFF",
    glow: "rgba(226, 55, 68, 0.13)",
  },
};

export const PLATFORM_IDS: PlatformId[] = ["rapido", "zomato"];
