"use client";

import type { Order } from "@/lib/types";

// Styled to feel like the real Rapido/Zomato "new request" card: fare up top, the
// pickup → drop route joined by a vertical line, a yellow Accept pill + a grey
// decline circle, and a live countdown. Voice ("accept" / "reject") is primary.
export default function RequestCard({
  offer,
  secsLeft,
  total,
  onAccept,
  onReject,
  disabled,
  requestLabel = "New ride request",
  pickupLabel = "Pickup",
  dropLabel = "Drop",
}: {
  offer: Order;
  secsLeft: number;
  total: number;
  onAccept: () => void;
  onReject: () => void;
  disabled?: boolean;
  requestLabel?: string;
  pickupLabel?: string;
  dropLabel?: string;
}) {
  const pct = Math.max(0, Math.min(100, (secsLeft / total) * 100));
  const urgent = secsLeft <= 6;
  return (
    <section
      aria-live="assertive"
      style={{ background: "var(--surface)", borderRadius: 20, padding: 18, boxShadow: "var(--shadow)", border: "1px solid var(--border)", animation: "voxrise 240ms ease" }}
    >
      {/* Header + countdown */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 800, color: "var(--muted)" }}>
          <span style={{ width: 16, height: 16, borderRadius: "50%", background: "var(--accent)", display: "inline-block" }} />
          {requestLabel}
        </span>
        <span style={{ fontSize: 14, fontWeight: 800, fontFamily: "ui-monospace, Menlo, monospace", color: urgent ? "var(--danger)" : "var(--text)" }}>{secsLeft}s</span>
      </div>
      <div style={{ height: 4, borderRadius: 2, background: "var(--surface-2)", overflow: "hidden", margin: "10px 0 14px" }}>
        <div style={{ height: "100%", width: `${pct}%`, background: urgent ? "var(--danger)" : "var(--accent)", transition: "width 250ms linear" }} />
      </div>

      {/* Fare */}
      <div style={{ fontSize: 32, fontWeight: 900, letterSpacing: -1, lineHeight: 1 }}>₹{offer.earnings}</div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 3 }}>you earn · collect ₹{offer.cod_amount} · {offer.distance_km} km</div>

      {/* Route: pickup → drop with a connecting line */}
      <div style={{ display: "flex", gap: 12, marginTop: 16 }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", paddingTop: 4 }}>
          <span style={{ width: 11, height: 11, borderRadius: "50%", border: "3px solid var(--accent)", background: "var(--surface)" }} />
          <span style={{ flex: 1, width: 2, background: "var(--border)", margin: "3px 0" }} />
          <span style={{ width: 11, height: 11, borderRadius: 3, background: "var(--accent)" }} />
        </div>
        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 14 }}>
          <div>
            <div style={{ fontSize: 11, color: "var(--muted)", fontWeight: 700 }}>{pickupLabel}</div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>{offer.pickup_name}</div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: "var(--muted)", fontWeight: 700 }}>{dropLabel}</div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>{offer.drop_name}</div>
          </div>
        </div>
      </div>

      {/* Actions */}
      <div style={{ display: "flex", gap: 12, marginTop: 18, alignItems: "center" }}>
        <button
          onClick={onReject}
          disabled={disabled}
          aria-label="Reject"
          style={{ width: 52, height: 52, flexShrink: 0, borderRadius: "50%", border: "1.5px solid var(--border)", background: "var(--surface)", color: "var(--muted)", fontSize: 24, fontWeight: 700, cursor: "pointer", lineHeight: 1 }}
        >
          −
        </button>
        <button
          onClick={onAccept}
          disabled={disabled}
          style={{ flex: 1, padding: "15px", borderRadius: 14, border: "none", background: "var(--accent)", color: "var(--on-accent)", fontSize: 17, fontWeight: 900, cursor: "pointer" }}
        >
          Accept
        </button>
      </div>
      <div style={{ fontSize: 11, color: "var(--muted)", textAlign: "center", marginTop: 10 }}>
        or just say <strong>“accept”</strong> / <strong>“reject”</strong>
      </div>
    </section>
  );
}
