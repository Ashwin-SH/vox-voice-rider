// DB-backed runner for the multi-tenant Trust Engine. Mirrors lib/engine.ts (the
// rider runner): load context → decide (pure) → apply the allowed transition in
// one transaction → audit. Works for every tenant because the decision logic is
// data-driven (lib/manifest.ts) and the only domain state is a single JSON
// session record per tenant.

import { query, withTransaction } from "./db";
import { decideGeneric, applyEffects, render, type TenantDecision, type TenantIntent, type SessionView } from "./manifest";
import { getManifest } from "./tenants";

interface SessionRow { tenant: string; state: string; data: Record<string, unknown> }

const MAX_TRANSCRIPT = 500;

// Load the live session for a tenant, creating it from the manifest's initial
// state on first touch (so a fresh visitor always starts clean & deterministic).
export async function getSession(tenantId: string): Promise<SessionRow | null> {
  const manifest = await getManifest(tenantId);
  if (!manifest) return null;
  const existing = await query<SessionRow>(
    `SELECT tenant, state, data FROM tenant_sessions WHERE tenant = $1 LIMIT 1`,
    [tenantId]
  );
  if (existing.rows[0]) return existing.rows[0];
  const seeded = await query<SessionRow>(
    `INSERT INTO tenant_sessions (tenant, state, data) VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (tenant) DO UPDATE SET tenant = EXCLUDED.tenant
     RETURNING tenant, state, data`,
    [tenantId, manifest.initialState, JSON.stringify(manifest.initialData)]
  );
  return seeded.rows[0];
}

// Restore a tenant to its manifest's initial state — used by the reset button so
// every demo run starts identically.
export async function resetSession(tenantId: string): Promise<SessionRow | null> {
  const manifest = await getManifest(tenantId);
  if (!manifest) return null;
  const r = await query<SessionRow>(
    `INSERT INTO tenant_sessions (tenant, state, data, updated_at) VALUES ($1, $2, $3::jsonb, now())
     ON CONFLICT (tenant) DO UPDATE SET state = EXCLUDED.state, data = EXCLUDED.data, updated_at = now()
     RETURNING tenant, state, data`,
    [tenantId, manifest.initialState, JSON.stringify(manifest.initialData)]
  );
  await query(`DELETE FROM tenant_events WHERE tenant = $1`, [tenantId]);
  return r.rows[0];
}

export interface TenantEventRow {
  action: string;
  validation: string;
  payload: { decision?: TenantDecision; intent?: TenantIntent };
  created_at: string;
}

export async function getEvents(tenantId: string, limit = 20): Promise<TenantEventRow[]> {
  const r = await query<TenantEventRow>(
    `SELECT action, validation, payload, created_at FROM tenant_events
     WHERE tenant = $1 ORDER BY id DESC LIMIT $2`,
    [tenantId, limit]
  );
  return r.rows;
}

function auditPayload(decision: TenantDecision, intent: TenantIntent): string {
  const safe: TenantDecision = decision.sideEffect?.value
    ? { ...decision, sideEffect: { ...decision.sideEffect, value: "[redacted]" } }
    : decision;
  const safeIntent: TenantIntent =
    typeof intent.transcript === "string" && intent.transcript.length > MAX_TRANSCRIPT
      ? { ...intent, transcript: intent.transcript.slice(0, MAX_TRANSCRIPT) }
      : intent;
  return JSON.stringify({ decision: safe, intent: safeIntent });
}

export interface TenantIntentResult {
  decision: TenantDecision;
  session: SessionView;
}

// Run one voice command for a tenant through the full pipeline.
export async function runTenantIntent(tenantId: string, intent: TenantIntent): Promise<TenantIntentResult | null> {
  const manifest = await getManifest(tenantId);
  if (!manifest) return null;
  const row = await getSession(tenantId);
  if (!row) return null;

  const sessionView: SessionView = { state: row.state, data: row.data };
  const decision = decideGeneric(manifest, sessionView, intent);

  // A state-changing PASS: update the session (compare-and-swap on the state the
  // decision actually saw) + write the audit row atomically.
  const action = manifest.actions.find((a) => a.name === intent.action);
  const changesState = decision.validation === "PASSED" && action && (decision.stateAfter !== null || (action.effects?.length ?? 0) > 0);

  if (changesState && action) {
    const nextData = applyEffects(action, row.data, intent.params ?? {});
    const nextState = decision.stateAfter ?? row.state;
    const updated = await withTransaction(async (c) => {
      const upd = await c.query<SessionRow>(
        `UPDATE tenant_sessions SET state = $1, data = $2::jsonb, updated_at = now()
         WHERE tenant = $3 AND state = $4 RETURNING tenant, state, data`,
        [nextState, JSON.stringify(nextData), tenantId, row.state]
      );
      if (upd.rowCount === 0) return null; // lost a race: state already advanced
      await c.query(
        `INSERT INTO tenant_events (tenant, action, validation, payload) VALUES ($1, $2, $3, $4::jsonb)`,
        [tenantId, decision.outcome, decision.validation, auditPayload(decision, intent)]
      );
      return upd.rows[0];
    });
    if (updated === null) {
      const blocked: TenantDecision = {
        ...decision, validation: "BLOCKED", outcome: "BLOCKED", stateAfter: null,
        reason: "Session already advanced by a concurrent action.", feedback: "That was already done.",
      };
      await audit(tenantId, blocked, intent);
      const fresh = await getSession(tenantId);
      return { decision: blocked, session: { state: fresh!.state, data: fresh!.data } };
    }
    // Re-render feedback against the UPDATED data so "new balance ₹{balance}" is correct.
    const finalDecision = {
      ...decision,
      feedback: render(action.passFeedback, intent.params ?? {}, updated.data),
      stateAfter: updated.state,
    };
    return { decision: finalDecision, session: { state: updated.state, data: updated.data } };
  }

  // Non-state-change paths (BLOCKED / CONFIRM_REQUIRED / read-only / NOOP): audit only.
  await audit(tenantId, decision, intent);
  return { decision, session: { state: row.state, data: row.data } };
}

async function audit(tenantId: string, decision: TenantDecision, intent: TenantIntent): Promise<void> {
  await query(
    `INSERT INTO tenant_events (tenant, action, validation, payload) VALUES ($1, $2, $3, $4::jsonb)`,
    [tenantId, decision.outcome, decision.validation, auditPayload(decision, intent)]
  );
}
