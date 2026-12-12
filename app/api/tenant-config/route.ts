import { NextResponse } from "next/server";
import { jsonError } from "@/lib/http";
import { isDbConfigured } from "@/lib/db";
import { isKnownTenant } from "@/lib/tenants";
import { getTenantConfig, saveTenantConfig, COMMAND_LIBRARY, type TenantConfig } from "@/lib/tenantConfig";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The command library an admin can tune (labels, descriptions, which knobs show).
const LIBRARY = COMMAND_LIBRARY.map((c) => ({ id: c.id, label: c.label, description: c.description, knobs: c.knobs }));

// GET /api/tenant-config?tenant=rapido — the admin's saved config + the library.
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const tenant = searchParams.get("tenant");
  if (!tenant || !isKnownTenant(tenant)) return jsonError("Unknown or missing tenant", 400);
  if (!isDbConfigured()) return jsonError("Database not configured", 503);
  try {
    const config = await getTenantConfig(tenant);
    return NextResponse.json({ config, library: LIBRARY });
  } catch (e) {
    return jsonError("Config error", 503, e);
  }
}

// PUT /api/tenant-config?tenant=rapido — save an admin's edits. Only known
// commands/fields are kept (the admin tunes a fixed library, never injects logic).
export async function PUT(request: Request) {
  const { searchParams } = new URL(request.url);
  const tenant = searchParams.get("tenant");
  if (!tenant || !isKnownTenant(tenant)) return jsonError("Unknown or missing tenant", 400);
  if (!isDbConfigured()) return jsonError("Database not configured", 503);
  let body: Partial<TenantConfig>;
  try {
    body = (await request.json()) as Partial<TenantConfig>;
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  try {
    const config = await saveTenantConfig(tenant, body);
    return NextResponse.json({ config, library: LIBRARY });
  } catch (e) {
    return jsonError("Config error", 503, e);
  }
}
