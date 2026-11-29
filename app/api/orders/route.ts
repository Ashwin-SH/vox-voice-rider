import { jsonError } from "@/lib/http";
import { NextResponse } from "next/server";
import { query, ORDER_COLS_PUBLIC } from "@/lib/db";
import { ORDER_STATUSES, type Order, type OrderStatus } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/orders                       -> all orders (newest first), without phone
// GET /api/orders?status=...&kind=ride   -> filter by lifecycle status and/or kind
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const status = params.get("status");
  const kind = params.get("kind");
  if (status && !ORDER_STATUSES.includes(status as OrderStatus)) {
    return jsonError(`Invalid status '${status}'`, 400);
  }
  if (kind && kind !== "ride" && kind !== "food") {
    return jsonError(`Invalid kind '${kind}'`, 400);
  }
  const where: string[] = [];
  const args: string[] = [];
  if (status) { args.push(status); where.push(`status = $${args.length}`); }
  if (kind) { args.push(kind); where.push(`kind = $${args.length}`); }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  try {
    const result = await query<Order>(`SELECT ${ORDER_COLS_PUBLIC} FROM orders ${clause} ORDER BY created_at DESC`, args);
    return NextResponse.json({ orders: result.rows });
  } catch (e) {
    return jsonError("Database unavailable", 503, e);
  }
}
