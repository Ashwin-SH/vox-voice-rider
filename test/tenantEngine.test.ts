import { test } from "node:test";
import assert from "node:assert/strict";
import { decideGeneric, type SessionView, type TenantIntent, type TenantManifest } from "../lib/manifest";
import { buildManifest, DEFAULT_CONFIGS } from "../lib/tenantConfig";
import { interpretForTenant } from "../lib/tenants";

const rapido = buildManifest(DEFAULT_CONFIGS.rapido);
const uber = buildManifest(DEFAULT_CONFIGS.uber);

function sess(m: TenantManifest, state?: string): SessionView {
  return { state: state ?? m.initialState, data: { ...m.initialData } };
}
const i = (p: TenantIntent): TenantIntent => p;
const has = (m: TenantManifest, name: string) => m.actions.some((a) => a.name === name);

// ---------- Two admins → two different manifests from the SAME engine ----------

test("rapido enables cash; uber (cashless) does not", () => {
  assert.equal(has(rapido, "RECORD_CASH"), true);
  assert.equal(has(uber, "RECORD_CASH"), false);
  assert.ok(rapido.states.includes("PAID"));
  assert.ok(!uber.states.includes("PAID")); // no cash step → no PAID state
});

test("admins set different geofence thresholds", () => {
  const rDrop = sess(rapido, "PICKED_UP");
  const uDrop = sess(uber, "PICKED_UP");
  const far = (m: TenantManifest) => ({ lat: Number(m.initialData.drop_lat) + 0.0016, lng: Number(m.initialData.drop_lng) + 0.0012 });
  const rd = decideGeneric(rapido, rDrop, i({ action: "MARK_DELIVERED", params: far(rapido) }));
  const ud = decideGeneric(uber, uDrop, i({ action: "MARK_DELIVERED", params: far(uber) }));
  assert.equal(rd.geo?.thresholdM, 100); // Rapido admin set 100 m
  assert.equal(ud.geo?.thresholdM, 150); // Uber admin set 150 m
});

// ---------- Rapido: geofence + cash guardrails ----------

test("rapido: accept (no confirm) passes immediately", () => {
  const d = decideGeneric(rapido, sess(rapido), i({ action: "ACCEPT_ORDER" }));
  assert.equal(d.validation, "PASSED");
  assert.equal(d.stateAfter, "ACCEPTED");
});

test("rapido: complete trip outside geofence is blocked with distance", () => {
  const far = { lat: Number(rapido.initialData.drop_lat) + 0.0016, lng: Number(rapido.initialData.drop_lng) + 0.0012 };
  const d = decideGeneric(rapido, sess(rapido, "PICKED_UP"), i({ action: "MARK_DELIVERED", params: far }));
  assert.equal(d.validation, "BLOCKED");
  assert.equal(d.geo?.within, false);
  assert.ok(d.geo!.distanceM > 100);
});

test("rapido: cash over the admin's ₹2000 cap is blocked", () => {
  const d = decideGeneric(rapido, sess(rapido, "DELIVERED"), i({ action: "RECORD_CASH", params: { amount: 5000 }, confirmed: true }));
  assert.equal(d.validation, "BLOCKED");
});

test("rapido: wrong fare re-asks; correct fare + yes → PAID", () => {
  const wrong = decideGeneric(rapido, sess(rapido, "DELIVERED"), i({ action: "RECORD_CASH", params: { amount: 100 } }));
  assert.equal(wrong.validation, "CONFIRM_REQUIRED");
  const ok = decideGeneric(rapido, sess(rapido, "DELIVERED"), i({ action: "RECORD_CASH", params: { amount: 320 }, confirmed: true }));
  assert.equal(ok.validation, "PASSED");
  assert.equal(ok.stateAfter, "PAID");
});

// ---------- Uber: confirm-on-accept, cashless ----------

test("uber: accept requires a spoken yes (admin turned it on)", () => {
  const needConfirm = decideGeneric(uber, sess(uber), i({ action: "ACCEPT_ORDER" }));
  assert.equal(needConfirm.validation, "CONFIRM_REQUIRED");
  const ok = decideGeneric(uber, sess(uber), i({ action: "ACCEPT_ORDER", confirmed: true }));
  assert.equal(ok.validation, "PASSED");
});

test("uber: collecting cash is not an available command", () => {
  const d = decideGeneric(uber, sess(uber, "DELIVERED"), i({ action: "RECORD_CASH", params: { amount: 320 }, confirmed: true }));
  assert.equal(d.outcome, "CLARIFY"); // action not in this tenant's manifest
});

// ---------- Confidence floor is admin-tunable ----------

test("uber: low-confidence below the admin's 0.6 floor → clarify", () => {
  const d = decideGeneric(uber, sess(uber), i({ action: "ACCEPT_ORDER", confidence: 0.5 }));
  assert.equal(d.outcome, "CLARIFY");
});

test("emergency bypasses the confidence floor", () => {
  const d = decideGeneric(rapido, sess(rapido), i({ action: "EMERGENCY", confidence: 0.1 }));
  assert.equal(d.validation, "PASSED");
  assert.equal(d.sideEffect?.type, "EMERGENCY");
});

// ---------- Shared ride interpreter ----------

test("interpreter: 'accept' → ACCEPT_ORDER", () => {
  assert.equal(interpretForTenant("rapido", "accept").action, "ACCEPT_ORDER");
});
test("interpreter: 'trip complete' → MARK_DELIVERED", () => {
  assert.equal(interpretForTenant("uber", "trip complete").action, "MARK_DELIVERED");
});
test("interpreter: 'collect 320' → RECORD_CASH with amount", () => {
  const r = interpretForTenant("rapido", "collect 320");
  assert.equal(r.action, "RECORD_CASH");
  assert.equal(r.params?.amount, 320);
});
test("interpreter: 'picked up' → MARK_PICKED_UP", () => {
  assert.equal(interpretForTenant("rapido", "passenger picked up").action, "MARK_PICKED_UP");
});
