import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import { ORDER_STATUSES } from "./types";

// Rendered into the orders.status CHECK constraint (single source of truth).
const STATUS_LIST = ORDER_STATUSES.map((x) => `'${x}'`).join(", ");

// Column lists shared by the routes and the engine. PUBLIC omits customer_phone
// (never returned to clients); FULL includes it (the call feature needs it, but
// responses either use PUBLIC or strip it, so it reaches a client only via the
// CALL side effect).
export const ORDER_COLS_PUBLIC =
  "id, rider_id, status, kind, pickup_name, pickup_lat, pickup_lng, drop_name, drop_lat, drop_lng, distance_km, earnings, cod_amount, customer_name, created_at";
export const ORDER_COLS_FULL = `${ORDER_COLS_PUBLIC}, customer_phone`;

// A single pooled connection. We DON'T connect at import time, so the app
// (and its static/keyless screens) boot fine even with no database reachable.
let pool: Pool | null = null;
let schemaReady: Promise<void> | null = null;

export function isDbConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

function getPool(): Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    // Managed Postgres (Neon / Supabase / Vercel Postgres — used for a cloud deploy)
    // requires TLS; the bundled docker Postgres (host "db") does not. Enable SSL only
    // for a REMOTE host, so BOTH `docker compose up` locally AND a cloud deploy work
    // from the same code with no config change.
    const isLocalDb = !connectionString || /@(db|localhost|127\.0\.0\.1)[:/]/.test(connectionString);
    pool = new Pool({
      connectionString,
      ssl: isLocalDb ? undefined : { rejectUnauthorized: false },
      // Keep failures fast so an API route degrades quickly instead of hanging.
      connectionTimeoutMillis: 4000,
      max: 5,
    });
    // An idle, already-connected client can later emit 'error' (db restart,
    // killed connection). Without a listener Node rethrows it as an uncaught
    // exception and the web process dies. Swallow + log instead.
    pool.on("error", (e) => console.error("[pg pool]", e));
  }
  return pool;
}

// Idempotent schema + seed. Safe to call on every request; it only does real
// work once per process and only seeds when the orders table is empty.
export async function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      const p = getPool();
      await p.query(`
        CREATE TABLE IF NOT EXISTS riders (
          id          TEXT PRIMARY KEY,
          name        TEXT NOT NULL,
          city        TEXT NOT NULL,
          phone       TEXT NOT NULL,
          lang_pref   TEXT NOT NULL DEFAULT 'en',
          available   BOOLEAN NOT NULL DEFAULT true
        );
        CREATE TABLE IF NOT EXISTS orders (
          id            TEXT PRIMARY KEY,
          rider_id      TEXT REFERENCES riders(id),
          status        TEXT NOT NULL DEFAULT 'AVAILABLE',
          kind          TEXT NOT NULL DEFAULT 'ride',
          pickup_name   TEXT NOT NULL,
          pickup_lat    DOUBLE PRECISION NOT NULL,
          pickup_lng    DOUBLE PRECISION NOT NULL,
          drop_name     TEXT NOT NULL,
          drop_lat      DOUBLE PRECISION NOT NULL,
          drop_lng      DOUBLE PRECISION NOT NULL,
          distance_km   DOUBLE PRECISION NOT NULL,
          earnings      INTEGER NOT NULL,
          cod_amount    INTEGER NOT NULL DEFAULT 0,
          customer_name TEXT NOT NULL,
          customer_phone TEXT NOT NULL,
          created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
        CREATE INDEX IF NOT EXISTS idx_orders_rider ON orders(rider_id);
        CREATE TABLE IF NOT EXISTS transactions (
          id          TEXT PRIMARY KEY,
          order_id    TEXT NOT NULL REFERENCES orders(id),
          amount      INTEGER NOT NULL,
          method      TEXT NOT NULL DEFAULT 'CASH',
          recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_txn_order ON transactions(order_id);
        CREATE TABLE IF NOT EXISTS task_events (
          id          BIGSERIAL PRIMARY KEY,
          order_id    TEXT,
          event_type  TEXT NOT NULL,
          payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_events_order ON task_events(order_id);
        -- Multi-tenant Trust Engine (lib/manifest.ts): one live session per tenant,
        -- plus an append-only audit trail of every voice decision. Kept separate
        -- from the rider tables so the flagship app is untouched.
        CREATE TABLE IF NOT EXISTS tenant_sessions (
          tenant      TEXT PRIMARY KEY,
          state       TEXT NOT NULL,
          data        JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS tenant_events (
          id          BIGSERIAL PRIMARY KEY,
          tenant      TEXT NOT NULL,
          action      TEXT NOT NULL,
          validation  TEXT NOT NULL,
          payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_tenant_events_tenant ON tenant_events(tenant);
        -- Each company's admin-saved configuration (branding + which commands are
        -- enabled + their tuned rules). The engine builds a tenant's manifest from
        -- this. Seeded lazily from factory defaults on first read.
        CREATE TABLE IF NOT EXISTS tenant_configs (
          tenant      TEXT PRIMARY KEY,
          config      JSONB NOT NULL,
          updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
        );
      `);
      // Idempotent migrations for PRE-EXISTING volumes: CREATE TABLE IF NOT EXISTS
      // won't add a new column or constraint to a table that already exists.
      await p.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS cod_amount INTEGER NOT NULL DEFAULT 0`);
      await p.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'ride'`);
      // Customer identity arrived after the first deploy; a pre-existing volume's
      // orders table lacks these, and every order query selects them. Add with a
      // default so the ALTER succeeds on a non-empty table, then backfill below.
      await p.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_name TEXT NOT NULL DEFAULT ''`);
      await p.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_phone TEXT NOT NULL DEFAULT ''`);
      // Backfill the seed orders' COD on an old volume (seed won't re-run once the
      // table is non-empty); only touches rows still at the 0 default.
      await p.query(`
        UPDATE orders SET cod_amount = v.cod
        FROM (VALUES ('ord_1001', 320), ('ord_1002', 250), ('ord_1003', 180)) AS v(id, cod)
        WHERE orders.id = v.id AND orders.cod_amount = 0
      `);
      // Backfill the seed orders' customer identity on an old volume (only rows
      // still at the '' default), so read-outs name the rider/customer as intended.
      await p.query(`
        UPDATE orders SET customer_name = v.name, customer_phone = v.phone
        FROM (VALUES
          ('ord_1001', 'Priya', '+91 90000 11111'),
          ('ord_1002', 'Arjun', '+91 90000 22222'),
          ('ord_1003', 'Sana',  '+91 90000 33333'),
          ('ord_f01',  'Rohan', '+91 90000 44444'),
          ('ord_f02',  'Divya', '+91 90000 55555'),
          ('ord_f03',  'Kabir', '+91 90000 66666')
        ) AS v(id, name, phone)
        WHERE orders.id = v.id AND orders.customer_name = ''
      `);
      // Named status constraint applied idempotently — CREATE TABLE IF NOT EXISTS
      // won't add a CHECK to a table from an existing volume, so enforce it here.
      await p.query(`
        DO $$ BEGIN
          ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN (${STATUS_LIST}));
        EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      `);

      // Idempotent seed (ON CONFLICT DO NOTHING): inserts any missing demo rows
      // without disturbing existing ones or their progress. Run unconditionally (not
      // only when the table is empty) so NEW scenario rows — e.g. the food orders
      // added after a volume already held the ride orders — still land on upgrade.
      await seed(p);
    })().catch((e) => {
      // Reset so a later request can retry (e.g. DB still starting up).
      schemaReady = null;
      throw e;
    });
  }
  return schemaReady;
}

// Deterministic demo scenario — real-ish Bengaluru coordinates so the geofence math
// is meaningful. Order matters: the journey offers these oldest-first. Keep this the
// single source of truth so seed() and resetScenario() stay identical.
// kind, id, pickup_name, p_lat, p_lng, drop_name, d_lat, d_lng, distance_km, earnings, cod, customer, phone.
// distance_km is kept consistent with the haversine of the coords (read-out / nav / QUERY_DISTANCE agree).
type SeedOrder = [string, string, string, number, number, string, number, number, number, number, number, string, string];
const SEED_ORDERS: SeedOrder[] = [
  // Rapido — ride-hailing (passenger pickup → drop)
  ["ride", "ord_1001", "Jayanagar 4th Block", 12.925, 77.5938, "BTM Layout", 12.9166, 77.6101, 2.0, 84, 320, "Priya", "+91 90000 11111"],
  ["ride", "ord_1002", "Koramangala", 12.9352, 77.6245, "HSR Layout", 12.9116, 77.6389, 3.0, 66, 250, "Arjun", "+91 90000 22222"],
  ["ride", "ord_1003", "Indiranagar", 12.9719, 77.6412, "Domlur", 12.9609, 77.6387, 1.3, 48, 180, "Sana", "+91 90000 33333"],
  // Zomato — food delivery (restaurant pickup → customer)
  ["food", "ord_f01", "Truffles, Koramangala", 12.9352, 77.6245, "HSR Layout", 12.9116, 77.6389, 3.1, 52, 480, "Rohan", "+91 90000 44444"],
  ["food", "ord_f02", "Meghana Foods, Residency Rd", 12.9718, 77.6033, "Indiranagar", 12.9719, 77.6412, 4.1, 58, 620, "Divya", "+91 90000 55555"],
  ["food", "ord_f03", "Empire, Church Street", 12.9746, 77.609, "Richmond Town", 12.959, 77.599, 2.0, 44, 340, "Kabir", "+91 90000 66666"],
];

async function insertSeed(client: PoolClient): Promise<void> {
  await client.query(
    `INSERT INTO riders (id, name, city, phone, lang_pref, available)
     VALUES ('rider_ravi', 'Ravi Kumar', 'Bengaluru', '+91 90000 00001', 'kn', true)
     ON CONFLICT (id) DO NOTHING`
  );
  for (const o of SEED_ORDERS) {
    await client.query(
      `INSERT INTO orders
        (kind, id, status, pickup_name, pickup_lat, pickup_lng, drop_name, drop_lat, drop_lng, distance_km, earnings, cod_amount, customer_name, customer_phone)
       VALUES ($1,$2,'AVAILABLE',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (id) DO NOTHING`,
      o
    );
  }
}

async function seed(p: Pool): Promise<void> {
  // One transaction: either the whole seed lands or none of it does, so a retry
  // never sees a partial table and skips the rest.
  const client = await p.connect();
  try {
    await client.query("BEGIN");
    await insertSeed(client);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// Restore the deterministic demo from any state: clear rides/txns/events and
// re-seed. Riders are kept. Used by POST /api/orders/reset so every demo run starts
// identically. All-or-nothing in one transaction.
export async function resetScenario(): Promise<void> {
  if (!isDbConfigured()) throw new Error("DATABASE_URL is not configured");
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM transactions`);
    await client.query(`DELETE FROM task_events`);
    await client.query(`DELETE FROM orders`);
    await insertSeed(client);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// Thin typed query helper that guarantees the schema exists first.
export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  if (!isDbConfigured()) throw new Error("DATABASE_URL is not configured");
  await ensureSchema();
  return getPool().query<T>(text, params as unknown[]);
}

// Run several statements atomically on one client. Used where a multi-write must
// be all-or-nothing (e.g. mark an order PAID *and* record its cash together).
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  if (!isDbConfigured()) throw new Error("DATABASE_URL is not configured");
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
