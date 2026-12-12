import { NextResponse } from "next/server";
import { jsonError } from "@/lib/http";
import { verifyCredentials, createSession, ADMIN_COOKIE, SESSION_MAX_AGE_S } from "@/lib/adminAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body { username?: string; password?: string }

// POST /api/admin/login — validate the admin's ID + password server-side and, on
// success, set a signed HttpOnly session cookie. The password is never trusted from
// the client beyond this check, and the cookie can't be read or forged in the browser.
export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  const username = String(body.username ?? "").trim().slice(0, 64);
  const password = String(body.password ?? "").slice(0, 128);
  if (!username || !password) return jsonError("Enter your ID and password", 400);
  if (!verifyCredentials(username, password)) return jsonError("Incorrect ID or password", 401);

  const res = NextResponse.json({ ok: true, tenant: username.toLowerCase() });
  res.cookies.set(ADMIN_COOKIE, createSession(username), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_S,
    secure: process.env.NODE_ENV === "production",
  });
  return res;
}

// DELETE /api/admin/login — sign out by clearing the session cookie.
export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return res;
}
