import { NextResponse } from "next/server";
import { jsonError } from "@/lib/http";
import { isDbConfigured, ensureSchema, query, ORDER_COLS_PUBLIC } from "@/lib/db";
import { placeById, quote, riderEarnings } from "@/lib/places";
import type { Order } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  fromId?: string;
  toId?: string;
  customerName?: string;
}

// POST /api/rides — a CUSTOMER books a ride. We take two preset locations, compute the
// real haversine distance and a dynamic fare (never hardcoded), and insert it as an
// AVAILABLE ride order. The rider's existing offer loop picks it up automatically, and
// the customer's tracking view polls this same order — that's the end-to-end sync.
//
// The id is prefixed "ord_0b…" so it sorts BEFORE the seeded demo orders (ord_1…),
// which means the rider is offered the freshly-booked ride first. No sim change needed.
export async function POST(request: Request) {
  if (!isDbConfigured()) return jsonError("Database not configured", 503);

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const from = body.fromId ? placeById(body.fromId) : undefined;
  const to = body.toId ? placeById(body.toId) : undefined;
  if (!from || !to) return jsonError("Unknown pickup or drop location", 400);
  if (from.id === to.id) return jsonError("Pickup and drop must be different", 400);

  const q = quote(from, to);
  const id = `ord_0b${Date.now().toString(36)}`;
  const customer = (body.customerName ?? "").trim().slice(0, 40) || "Customer";
  const earnings = riderEarnings(q.fare);

  try {
    await ensureSchema();
    const result = await query<Order>(
      `INSERT INTO orders
        (kind, id, status, pickup_name, pickup_lat, pickup_lng, drop_name, drop_lat, drop_lng, distance_km, earnings, cod_amount, customer_name, customer_phone)
       VALUES ('ride',$1,'AVAILABLE',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING ${ORDER_COLS_PUBLIC}`,
      [id, from.name, from.lat, from.lng, to.name, to.lat, to.lng, q.km, earnings, q.fare, customer, "+91 90000 99999"]
    );
    return NextResponse.json({ order: result.rows[0], quote: { km: q.km, fare: q.fare, etaMin: q.etaMin } });
  } catch (e) {
    return jsonError("Could not create ride", 503, e);
  }
}
