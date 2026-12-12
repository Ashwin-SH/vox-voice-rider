import crypto from "node:crypto";

// Admin console authentication. The VOX admin (a company's ops person) signs in with
// an ID + password before they can configure VOX for their fleet. Credentials are
// per tenant; demo defaults ship rapido/rapido and uber/uber, and a deployment can
// override them with the ADMIN_CREDENTIALS env (a JSON object of id → password) and
// set VOX_ADMIN_SECRET for the session signature. Kept server-only (Node crypto, a
// signed HttpOnly cookie) so neither the password check nor the signing key ever
// reaches the browser.

const DEFAULT_CREDENTIALS: Record<string, string> = { rapido: "rapido", uber: "uber" };

function credentials(): Record<string, string> {
  const raw = process.env.ADMIN_CREDENTIALS?.trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out[k.toLowerCase()] = v;
      if (Object.keys(out).length) return out;
    } catch {
      console.error("[adminAuth] ADMIN_CREDENTIALS is not valid JSON — using defaults");
    }
  }
  return DEFAULT_CREDENTIALS;
}

export const ADMIN_COOKIE = "vox_admin";
export const SESSION_MAX_AGE_S = 60 * 60 * 8; // 8 hours
const SECRET = process.env.VOX_ADMIN_SECRET?.trim() || "vox-dev-admin-secret-change-me";

// Constant-time string compare (equal length required — length itself isn't secret).
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

// True when the id + password match a configured admin account.
export function verifyCredentials(username: string, password: string): boolean {
  const expected = credentials()[username.trim().toLowerCase()];
  return typeof expected === "string" && safeEqual(password, expected);
}

function sign(payload: string): string {
  return crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
}

// A signed session token: base64url(JSON{u,iat}).hmac — tamper-evident and expiring.
export function createSession(username: string): string {
  const body = Buffer.from(JSON.stringify({ u: username.trim().toLowerCase(), iat: Date.now() })).toString("base64url");
  return `${body}.${sign(body)}`;
}

// Returns the signed-in account if the token is authentic and unexpired, else null.
export function verifySession(token: string | undefined | null): { u: string } | null {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig || !safeEqual(sig, sign(body))) return null;
  try {
    const { u, iat } = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { u?: unknown; iat?: unknown };
    if (typeof u !== "string" || typeof iat !== "number") return null;
    if (Date.now() - iat > SESSION_MAX_AGE_S * 1000) return null;
    return { u };
  } catch {
    return null;
  }
}
