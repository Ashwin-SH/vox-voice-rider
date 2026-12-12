// The multi-tenant SaaS configuration layer.
//
// VOX ships a fixed LIBRARY of ride-hailing voice commands (the "framework"). Each
// company (tenant) has an ADMIN who, on the settings page, turns commands on/off
// for their drivers and tunes the rules (geofence metres, cash cap, confirmations,
// branding). That choice is saved per tenant in the database. buildManifest() turns
// a tenant's saved config into a manifest the generic Trust Engine runs — so Rapido
// and Uber can run completely different logic on the SAME engine.

import type { ActionSpec, TenantManifest } from "./manifest";
import { query } from "./db";

// ---------- What an admin can tune per command ----------
export interface CommandSetting {
  enabled: boolean;
  geofenceM?: number;     // how close the driver must be (metres) for a geofenced step
  maxCash?: number;       // cap on a single cash collection (rupees)
  requireConfirm?: boolean; // must the driver say "yes" before it runs?
  matchFare?: boolean;    // collected cash must equal the trip fare
}

export interface Knobs { geofence?: boolean; maxCash?: boolean; requireConfirm?: boolean; matchFare?: boolean }

interface BuildCtx { cashEnabled: boolean }

export interface CommandDef {
  id: string;
  label: string;
  description: string;      // friendly, admin-facing
  knobs: Knobs;             // which tuning controls to show the admin
  build: (s: CommandSetting, ctx: BuildCtx) => ActionSpec;
}

// ---------- The command library (the framework VOX provides) ----------
export const COMMAND_LIBRARY: CommandDef[] = [
  {
    id: "ACCEPT_ORDER", label: "Accept ride", description: "Driver accepts the incoming ride request by voice.",
    knobs: { requireConfirm: true },
    build: (s) => ({
      name: "ACCEPT_ORDER", label: "Accept ride", from: ["AVAILABLE"], to: "ACCEPTED",
      guardrails: s.requireConfirm ? { requireConfirm: true } : undefined,
      readBack: "Accept this ride to {drop_name}? Say yes.",
      passFeedback: "Ride accepted. Head to {pickup_name}.",
    }),
  },
  {
    id: "CALL_CUSTOMER", label: "Call customer", description: "Place a hands-free call to the rider.",
    knobs: {},
    build: () => ({
      name: "CALL_CUSTOMER", label: "Call customer", from: ["ACCEPTED", "PICKED_UP"],
      sideEffect: { type: "CALL", valueField: "customer_phone" },
      passFeedback: "Calling {customer}.",
    }),
  },
  {
    id: "MARK_PICKED_UP", label: "Mark pickup", description: "Confirm the passenger is on board — checked against GPS.",
    knobs: { geofence: true },
    build: (s) => ({
      name: "MARK_PICKED_UP", label: "Mark pickup", from: ["ACCEPTED"], to: "PICKED_UP",
      guardrails: s.geofenceM ? { geofence: { latParam: "lat", lngParam: "lng", targetLatField: "pickup_lat", targetLngField: "pickup_lng", thresholdM: s.geofenceM } } : undefined,
      passFeedback: "Pickup confirmed. Drive to {drop_name}.",
    }),
  },
  {
    id: "MARK_DELIVERED", label: "Complete trip", description: "End the trip at the drop — checked against GPS.",
    knobs: { geofence: true },
    build: (s, ctx) => ({
      name: "MARK_DELIVERED", label: "Complete trip", from: ["PICKED_UP"], to: "DELIVERED",
      guardrails: s.geofenceM ? { geofence: { latParam: "lat", lngParam: "lng", targetLatField: "drop_lat", targetLngField: "drop_lng", thresholdM: s.geofenceM } } : undefined,
      passFeedback: ctx.cashEnabled ? "Trip complete. Collect the fare." : "Trip complete. Ready for your next ride.",
    }),
  },
  {
    id: "RECORD_CASH", label: "Collect cash", description: "Record a cash fare with a spoken read-back. (Turn OFF for cashless-only.)",
    knobs: { maxCash: true, matchFare: true, requireConfirm: true },
    build: (s) => ({
      name: "RECORD_CASH", label: "Collect cash", from: ["DELIVERED"], to: "PAID",
      params: { amount: { type: "number", required: true, integer: true, min: 1, max: s.maxCash ?? 100000, ask: "How much did you collect?" } },
      guardrails: {
        ...(s.matchFare ? { equalsField: { param: "amount", field: "cod_amount", message: "I heard ₹{amount}, but this trip collects ₹{cod_amount}. Please say the correct amount." } } : {}),
        requireConfirm: s.requireConfirm ?? true,
      },
      readBack: "₹{amount} collected — say yes to confirm.",
      effects: [{ op: "set", field: "collected", fromParam: "amount" }],
      passFeedback: "₹{amount} recorded. Ready for your next ride.",
    }),
  },
  {
    id: "EMERGENCY", label: "Emergency SOS", description: "Safety trigger — always runs, even on a low-confidence hearing.",
    knobs: {},
    build: () => ({
      name: "EMERGENCY", label: "Emergency SOS", exemptConfidenceFloor: true,
      sideEffect: { type: "EMERGENCY" }, passFeedback: "Emergency alert sent. Help is on the way.",
    }),
  },
];

export const COMMAND_IDS = COMMAND_LIBRARY.map((c) => c.id);
const DEF = Object.fromEntries(COMMAND_LIBRARY.map((c) => [c.id, c])) as Record<string, CommandDef>;

// ---------- A tenant's saved configuration ----------
export interface TenantConfig {
  tenant: string;
  name: string;
  accent: string;
  role: string;            // what the company calls its drivers
  lang: string;            // default language for voice
  confidenceFloor: number; // how sure VOX must be before acting (0..1)
  commands: Record<string, CommandSetting>;
}

// The demo ride every driver session starts on (real-ish Bengaluru coords so the
// geofence maths is meaningful).
const SEED_RIDE: Record<string, unknown> = {
  pickup_name: "Jayanagar 4th Block", pickup_lat: 12.925, pickup_lng: 77.5938,
  drop_name: "BTM Layout", drop_lat: 12.9166, drop_lng: 77.6101,
  cod_amount: 320, customer: "Priya", customer_phone: "+91 90000 11111",
};

// ---------- Factory defaults for the two tenants (an admin can change all of it) ----------
export const DEFAULT_CONFIGS: Record<string, TenantConfig> = {
  rapido: {
    tenant: "rapido", name: "Rapido", accent: "#FFCD00", role: "Captain", lang: "en-IN", confidenceFloor: 0.55,
    commands: {
      ACCEPT_ORDER: { enabled: true, requireConfirm: false },
      CALL_CUSTOMER: { enabled: true },
      MARK_PICKED_UP: { enabled: true, geofenceM: 100 },
      MARK_DELIVERED: { enabled: true, geofenceM: 100 },
      RECORD_CASH: { enabled: true, maxCash: 2000, matchFare: true, requireConfirm: true },
      EMERGENCY: { enabled: true },
    },
  },
  uber: {
    // A different admin's choices: looser geofence, confirm-on-accept, and CASHLESS
    // (cash collection turned off) — the clearest "two admins, different logic" contrast.
    tenant: "uber", name: "Uber", accent: "#3EC6FF", role: "Driver Partner", lang: "en-IN", confidenceFloor: 0.6,
    commands: {
      ACCEPT_ORDER: { enabled: true, requireConfirm: true },
      CALL_CUSTOMER: { enabled: true },
      MARK_PICKED_UP: { enabled: true, geofenceM: 150 },
      MARK_DELIVERED: { enabled: true, geofenceM: 150 },
      RECORD_CASH: { enabled: false, maxCash: 2000, matchFare: true, requireConfirm: true },
      EMERGENCY: { enabled: true },
    },
  },
};

export const TENANT_IDS = Object.keys(DEFAULT_CONFIGS);
export function listTenants() {
  return TENANT_IDS.map((id) => ({ id, name: DEFAULT_CONFIGS[id].name, accent: DEFAULT_CONFIGS[id].accent, role: DEFAULT_CONFIGS[id].role }));
}

// ---------- Build the engine manifest from a saved config ----------
export function buildManifest(cfg: TenantConfig): TenantManifest {
  const cashEnabled = !!cfg.commands.RECORD_CASH?.enabled;
  const ctx: BuildCtx = { cashEnabled };
  const actions: ActionSpec[] = [];
  for (const def of COMMAND_LIBRARY) {
    const setting = cfg.commands[def.id];
    if (!setting?.enabled) continue;
    actions.push(def.build(setting, ctx));
  }
  const states = ["AVAILABLE", "ACCEPTED", "PICKED_UP", "DELIVERED", ...(cashEnabled ? ["PAID"] : [])];
  return {
    id: cfg.tenant, name: cfg.name, tagline: `${cfg.role}s · voice-operated`, accent: cfg.accent,
    initialState: "AVAILABLE", states, initialData: { ...SEED_RIDE }, actions,
    confidenceFloor: cfg.confidenceFloor,
  };
}

// ---------- DB load / save (config is editable data, not code) ----------
function isConfig(v: unknown): v is TenantConfig {
  return !!v && typeof v === "object" && typeof (v as TenantConfig).tenant === "string" && !!(v as TenantConfig).commands;
}

// Load a tenant's config, seeding the factory default on first touch.
export async function getTenantConfig(tenantId: string): Promise<TenantConfig | null> {
  const fallback = DEFAULT_CONFIGS[tenantId];
  if (!fallback) return null;
  const r = await query<{ config: unknown }>(`SELECT config FROM tenant_configs WHERE tenant = $1 LIMIT 1`, [tenantId]);
  if (r.rows[0] && isConfig(r.rows[0].config)) return r.rows[0].config;
  await query(
    `INSERT INTO tenant_configs (tenant, config) VALUES ($1, $2::jsonb) ON CONFLICT (tenant) DO NOTHING`,
    [tenantId, JSON.stringify(fallback)]
  );
  return fallback;
}

// Persist an admin's edits. Only known commands/fields are kept (the admin tunes a
// fixed library — never injects arbitrary logic).
export async function saveTenantConfig(tenantId: string, incoming: Partial<TenantConfig>): Promise<TenantConfig | null> {
  const current = await getTenantConfig(tenantId);
  if (!current) return null;
  const merged: TenantConfig = {
    ...current,
    name: typeof incoming.name === "string" && incoming.name.trim() ? incoming.name.trim().slice(0, 40) : current.name,
    accent: typeof incoming.accent === "string" ? incoming.accent : current.accent,
    role: typeof incoming.role === "string" && incoming.role.trim() ? incoming.role.trim().slice(0, 30) : current.role,
    lang: typeof incoming.lang === "string" ? incoming.lang : current.lang,
    confidenceFloor: clampFloor(incoming.confidenceFloor, current.confidenceFloor),
    commands: sanitizeCommands(incoming.commands, current.commands),
  };
  await query(
    `INSERT INTO tenant_configs (tenant, config, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (tenant) DO UPDATE SET config = EXCLUDED.config, updated_at = now()`,
    [tenantId, JSON.stringify(merged)]
  );
  return merged;
}

function clampFloor(v: unknown, fallback: number): number {
  return typeof v === "number" && v >= 0 && v <= 1 ? v : fallback;
}

function sanitizeCommands(
  incoming: Record<string, CommandSetting> | undefined,
  current: Record<string, CommandSetting>
): Record<string, CommandSetting> {
  if (!incoming) return current;
  const out: Record<string, CommandSetting> = {};
  for (const def of COMMAND_LIBRARY) {
    const src = incoming[def.id] ?? current[def.id] ?? { enabled: false };
    const s: CommandSetting = { enabled: !!src.enabled };
    if (def.knobs.geofence) s.geofenceM = clampInt(src.geofenceM, 20, 1000, current[def.id]?.geofenceM ?? 100);
    if (def.knobs.maxCash) s.maxCash = clampInt(src.maxCash, 1, 100000, current[def.id]?.maxCash ?? 2000);
    if (def.knobs.requireConfirm) s.requireConfirm = !!src.requireConfirm;
    if (def.knobs.matchFare) s.matchFare = !!src.matchFare;
    out[def.id] = s;
  }
  void DEF; // library is the source of truth for which commands exist
  return out;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? Math.round(v) : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
