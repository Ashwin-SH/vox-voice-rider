import { NextResponse } from "next/server";
import { jsonError } from "@/lib/http";
import { isDbConfigured } from "@/lib/db";
import { getManifest, isKnownTenant, interpretForTenant, listTenants } from "@/lib/tenants";
import { getSession, getEvents, runTenantIntent } from "@/lib/tenantEngine";
import type { TenantIntent, SessionView } from "@/lib/manifest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Never leak the customer's phone to the client (the dial number reaches the UI
// only via a CALL decision's side effect).
function publicSession(s: { state: string; data: Record<string, unknown> } | null): SessionView | null {
  if (!s) return null;
  const { customer_phone: _omit, ...data } = s.data;
  void _omit;
  return { state: s.state, data };
}

// GET /api/vox?tenant=rapido — the live driver session, recent audit trail, and the
// tenant's ENABLED actions (built from the admin's saved config). No tenant → the
// list for the switcher.
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const tenant = searchParams.get("tenant");

  if (!tenant) {
    const list = listTenants().map((t) => ({ ...t, tagline: `${t.role}s · voice-operated` }));
    return NextResponse.json({ tenants: list });
  }
  if (!isKnownTenant(tenant)) return jsonError("Unknown tenant", 404);
  if (!isDbConfigured()) return jsonError("Database not configured", 503);

  try {
    const manifest = await getManifest(tenant);
    if (!manifest) return jsonError("Unknown tenant", 404);
    const session = await getSession(tenant);
    const events = await getEvents(tenant);
    return NextResponse.json({
      tenant: { id: manifest.id, name: manifest.name, tagline: manifest.tagline, accent: manifest.accent, states: manifest.states },
      actions: manifest.actions.map((a) => ({
        name: a.name, label: a.label, from: a.from ?? null, readOnly: !a.to,
        params: a.params ?? null, needsLocation: !!a.guardrails?.geofence,
      })),
      session: publicSession(session),
      events,
    });
  } catch (e) {
    return jsonError("Engine error", 503, e);
  }
}

interface CommandBody {
  tenant?: string;
  transcript?: string;
  action?: string;
  params?: Record<string, unknown>;
  confirmed?: boolean;
  language?: string;
  confidence?: number;
  pendingAction?: string;
}

// POST /api/vox — run one command for a tenant (raw transcript or resolved action).
export async function POST(request: Request) {
  if (!isDbConfigured()) return jsonError("Database not configured", 503);
  let body: CommandBody;
  try {
    body = (await request.json()) as CommandBody;
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  const tenant = body.tenant;
  if (!tenant || !isKnownTenant(tenant)) return jsonError("Unknown or missing tenant", 400);

  let intent: TenantIntent;
  if (body.action) {
    intent = { action: body.action, params: body.params ?? {}, confirmed: body.confirmed, language: body.language, confidence: body.confidence, transcript: body.transcript };
  } else if (typeof body.transcript === "string") {
    intent = interpretForTenant(tenant, body.transcript, { awaitingConfirm: !!body.pendingAction });
    intent.language = body.language;
    intent.confidence = body.confidence;
  } else {
    return jsonError("Provide 'action' or 'transcript'", 400);
  }

  const t0 = Date.now();
  try {
    const result = await runTenantIntent(tenant, intent);
    if (!result) return jsonError("Unknown tenant", 404);
    const events = await getEvents(tenant);
    return NextResponse.json({ decision: result.decision, session: publicSession(result.session), events, latencyMs: Date.now() - t0 });
  } catch (e) {
    return jsonError("Engine error", 503, e);
  }
}
