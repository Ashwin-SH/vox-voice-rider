// The VOX manifest + generic Trust Engine.
//
// This is the heart of the platform story: ONE deterministic engine that drives
// ANY tenant. A tenant does not ship code — it ships a declarative manifest of
// what voice is allowed to do (actions, parameters, guardrails, state machine).
// The AI only interprets speech into a structured intent; THIS engine decides
// whether the intent is allowed and PROVES it (same role as lib/stateMachine.ts,
// but data-driven so it is no longer rider-specific).
//
// Nothing here touches the database or any provider — it is pure and testable,
// exactly like decide() in stateMachine.ts.

import { distanceMeters } from "./geo";

// ---------- Parameter schema ----------

export type ParamType = "number" | "string" | "enum";

export interface ParamSpec {
  type: ParamType;
  required?: boolean;
  integer?: boolean;      // number must be a whole number
  min?: number;           // numeric lower bound (inclusive)
  max?: number;           // numeric upper bound (inclusive) — e.g. a transfer cap
  values?: string[];      // allowed values for an enum
  ask?: string;           // spoken prompt when required but missing
}

// ---------- Guardrails (deterministic, zero-AI checks) ----------

export interface Guardrails {
  // The command must be confirmed with an explicit read-back ("yes") before it runs.
  requireConfirm?: boolean;
  // A param must equal a field already on the session (e.g. collected cash must
  // equal the order's COD total — a misheard amount can never be recorded).
  equalsField?: { param: string; field: string; message: string };
  // A param must be <= a field on the session (e.g. transfer <= available balance).
  maxField?: { param: string; field: string; message: string };
  // Location proof: the acting user must be within thresholdM of a point stored on
  // the session (rider geofence). Omitted for tenants that don't need location.
  geofence?: {
    latParam: string; lngParam: string;
    targetLatField: string; targetLngField: string;
    thresholdM: number;
  };
}

// On a PASSED action, how the session's stored data changes.
export type Effect =
  | { op: "set"; field: string; fromParam: string }     // data[field] = params[fromParam]
  | { op: "dec"; field: string; byParam: string }        // data[field] -= params[byParam]
  | { op: "inc"; field: string; byParam: string };       // data[field] += params[byParam]

export interface ActionSpec {
  name: string;                 // intent id, e.g. "TRANSFER_MONEY"
  label: string;                // human label for the UI
  from?: string[];              // states this is allowed in (omit = any state)
  to?: string | null;           // state after a PASS (omit/null = no state change)
  params?: Record<string, ParamSpec>;
  guardrails?: Guardrails;
  effects?: Effect[];           // mutations to session data on PASS
  readBack?: string;            // confirm prompt template (uses {param}/{field})
  passFeedback: string;         // spoken response on PASS (template)
  sideEffect?: { type: string; valueField?: string }; // e.g. place a call
  exemptConfidenceFloor?: boolean; // safety actions bypass the low-confidence gate
  readOnly?: boolean;           // informational (balance check) — never changes state
}

export interface TenantManifest {
  id: string;                   // "rider" | "novapay" | "medibook"
  name: string;                 // display name
  tagline: string;              // one line shown in the switcher
  accent: string;               // brand colour
  initialState: string;
  states: string[];
  initialData: Record<string, unknown>; // the fresh session record ("preloaded" state)
  actions: ActionSpec[];
  confidenceFloor?: number; // how sure VOX must be before acting (admin-tunable)
}

// ---------- The structured intent the engine consumes ----------

export interface TenantIntent {
  action: string;               // which action the user wants (resolved from speech)
  params?: Record<string, unknown>;
  confirmed?: boolean;          // explicit read-back confirmation
  language?: string;
  confidence?: number;          // 0..1 from the recogniser (voice path)
  transcript?: string;          // raw text, for the audit trail
}

// ---------- The structured decision the engine returns ----------

export type Validation = "PASSED" | "BLOCKED" | "CONFIRM_REQUIRED" | "NOOP";

export interface TenantDecision {
  tenant: string;
  action: string;               // action attempted
  label?: string;
  language?: string;
  confidence?: number;
  stateBefore: string | null;
  stateAfter: string | null;    // null = no state change
  validation: Validation;
  outcome: string;              // machine label: action name | "BLOCKED" | "CLARIFY"
  reason?: string;              // why, especially when BLOCKED
  geo?: { distanceM: number; thresholdM: number; within: boolean };
  params?: Record<string, unknown>;
  sideEffect?: { type: string; value?: string };
  feedback: string;             // short spoken response text
}

// Low-confidence recognitions never execute — VOX asks again instead of guessing.
// Shared with the rider engine so both paths behave identically.
export const CONFIDENCE_FLOOR = 0.55;

// Fill {name} placeholders from params first, then session data.
export function render(tpl: string, params: Record<string, unknown>, data: Record<string, unknown>): string {
  return tpl.replace(/\{(\w+)\}/g, (_m, key: string) => {
    const v = key in params ? params[key] : data[key];
    return v === undefined || v === null ? "" : String(v);
  });
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export interface SessionView {
  state: string;
  data: Record<string, unknown>;
}

// Pure decision: (manifest, current session, structured intent) -> decision.
// Mirrors decide() in stateMachine.ts but is entirely driven by the manifest, so
// the SAME function serves a rider, a bank and a clinic. No DB, no I/O.
export function decideGeneric(
  manifest: TenantManifest,
  session: SessionView,
  intent: TenantIntent
): TenantDecision {
  const params = intent.params ?? {};
  const data = session.data ?? {};
  const base: TenantDecision = {
    tenant: manifest.id,
    action: intent.action,
    language: intent.language,
    confidence: intent.confidence,
    stateBefore: session.state,
    stateAfter: null,
    validation: "NOOP",
    outcome: "NOOP",
    params,
    feedback: "",
  };

  const action = manifest.actions.find((a) => a.name === intent.action);
  if (!action) {
    return { ...base, outcome: "CLARIFY", feedback: "Sorry, I didn't understand. Could you repeat?" };
  }
  base.label = action.label;

  const block = (reason: string, feedback: string, extra: Partial<TenantDecision> = {}): TenantDecision => ({
    ...base, validation: "BLOCKED", outcome: "BLOCKED", reason, feedback, ...extra,
  });
  const confirm = (feedback: string, outcome = "CONFIRM_REQUIRED"): TenantDecision => ({
    ...base, validation: "CONFIRM_REQUIRED", outcome, feedback,
  });

  // 1) Low-confidence gate (safety actions are exempt — a false alarm beats a miss).
  const floor = typeof manifest.confidenceFloor === "number" ? manifest.confidenceFloor : CONFIDENCE_FLOOR;
  if (
    !action.exemptConfidenceFloor &&
    typeof intent.confidence === "number" &&
    intent.confidence < floor
  ) {
    return confirm("I didn't catch that — say it again.", "CLARIFY");
  }

  // 2) State guard — the action must be allowed from the current state.
  if (action.from && action.from.length > 0 && !action.from.includes(session.state)) {
    return block(
      `${action.name} not allowed from state ${session.state}.`,
      `You can't do that right now.`
    );
  }

  // 3) Parameter validation.
  if (action.params) {
    for (const [pname, spec] of Object.entries(action.params)) {
      const raw = params[pname];
      const missing = raw === undefined || raw === null || raw === "";
      if (missing) {
        if (spec.required) return confirm(spec.ask ?? `What ${pname}?`, "NEED_PARAM");
        continue;
      }
      if (spec.type === "number") {
        const n = num(raw);
        if (n === undefined) return confirm(spec.ask ?? `What ${pname}?`, "NEED_PARAM");
        if (spec.integer && !Number.isInteger(n))
          return block(`${pname} must be a whole number.`, `That ${pname} doesn't look right.`);
        if (spec.min !== undefined && n < spec.min)
          return block(`${pname} ${n} below minimum ${spec.min}.`, `That ${pname} is too low.`);
        if (spec.max !== undefined && n > spec.max)
          return block(`${pname} ${n} over the limit of ${spec.max}.`,
            `That's over the ${spec.max} limit. I haven't done it.`);
      }
      if (spec.type === "enum" && spec.values && !spec.values.includes(String(raw)))
        return block(`${pname} '${String(raw)}' not allowed.`, `I can't do that one.`);
    }
  }

  // 4) equalsField — a param must match a value already on the session.
  const eq = action.guardrails?.equalsField;
  if (eq) {
    const pv = num(params[eq.param]);
    const fv = num(data[eq.field]);
    if (pv === undefined || fv === undefined || pv !== fv)
      return confirm(render(eq.message, params, data), "CONFIRM_AMOUNT");
  }

  // 5) maxField — a param must not exceed a value on the session (e.g. balance).
  const mf = action.guardrails?.maxField;
  if (mf) {
    const pv = num(params[mf.param]);
    const fv = num(data[mf.field]);
    if (pv !== undefined && fv !== undefined && pv > fv)
      return block(render(mf.message, params, data), render(mf.message, params, data));
  }

  // 6) geofence — location proof within a threshold of a session point.
  const gf = action.guardrails?.geofence;
  let geo: TenantDecision["geo"];
  if (gf) {
    const lat = num(params[gf.latParam]);
    const lng = num(params[gf.lngParam]);
    const tlat = num(data[gf.targetLatField]);
    const tlng = num(data[gf.targetLngField]);
    if (lat === undefined || lng === undefined || tlat === undefined || tlng === undefined)
      return block("Location unavailable.", "I can't confirm your location, so I haven't done it.");
    const distanceM = distanceMeters({ lat, lng }, { lat: tlat, lng: tlng });
    geo = { distanceM, thresholdM: gf.thresholdM, within: distanceM <= gf.thresholdM };
    if (!geo.within)
      return block(
        `${distanceM}m away (> ${gf.thresholdM}m geofence).`,
        `You're still ${distanceM} metres away. I haven't done it.`,
        { geo }
      );
  }

  // 7) read-back confirmation for risky actions.
  if (action.guardrails?.requireConfirm && intent.confirmed !== true) {
    const tpl = action.readBack ?? `Confirm ${action.label}? Say yes.`;
    return { ...confirm(render(tpl, params, data), "CONFIRM"), geo };
  }

  // PASS — build the side effect + next state + spoken feedback.
  const sideEffect = action.sideEffect
    ? { type: action.sideEffect.type, value: action.sideEffect.valueField ? String(data[action.sideEffect.valueField] ?? "") : undefined }
    : undefined;

  return {
    ...base,
    validation: "PASSED",
    outcome: action.name,
    stateAfter: action.readOnly ? null : (action.to ?? null),
    geo,
    sideEffect,
    feedback: render(action.passFeedback, params, data),
  };
}

// Apply a PASSED decision's effects to a copy of the session data — used by the
// DB runner to compute the new stored record. Pure.
export function applyEffects(
  action: ActionSpec,
  data: Record<string, unknown>,
  params: Record<string, unknown>
): Record<string, unknown> {
  const next = { ...data };
  for (const e of action.effects ?? []) {
    if (e.op === "set") next[e.field] = params[e.fromParam];
    else if (e.op === "dec") next[e.field] = (num(next[e.field]) ?? 0) - (num(params[e.byParam]) ?? 0);
    else if (e.op === "inc") next[e.field] = (num(next[e.field]) ?? 0) + (num(params[e.byParam]) ?? 0);
  }
  return next;
}
