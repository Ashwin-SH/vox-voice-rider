import { NextResponse } from "next/server";
import { jsonError } from "@/lib/http";
import { isDbConfigured } from "@/lib/db";
import { isKnownTenant } from "@/lib/tenants";
import { resetSession } from "@/lib/tenantEngine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/vox/reset?tenant=novapay — restore a tenant to its manifest's initial
// state and clear its audit trail, so every demo run starts identically.
export async function POST(request: Request) {
  const { searchParams } = new URL(request.url);
  const tenant = searchParams.get("tenant");
  if (!tenant || !isKnownTenant(tenant)) return jsonError("Unknown or missing tenant", 400);
  if (!isDbConfigured()) return jsonError("Database not configured", 503);
  try {
    const session = await resetSession(tenant);
    return NextResponse.json({ session: session ? { state: session.state, data: session.data } : null });
  } catch (e) {
    return jsonError("Engine error", 503, e);
  }
}
