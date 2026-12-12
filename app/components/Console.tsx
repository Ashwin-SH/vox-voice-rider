"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVoice } from "./useVoice";

// The multi-tenant Trust Engine console. Switch between clients (tenants) and run
// voice/typed commands through the SAME deterministic engine — proving VOX is a
// platform, not a single app. Everything is rendered from the tenant's manifest
// (fetched from /api/vox), so adding a client needs no UI change. Voice reuses the
// exact same hook (Sarvam when keyed, browser Web Speech when keyless) as the
// flagship rider app.

interface ParamSpec {
  type: "number" | "string" | "enum";
  required?: boolean; integer?: boolean; min?: number; max?: number; values?: string[]; ask?: string;
}
interface ActionInfo {
  name: string; label: string; from: string[] | null; readOnly: boolean;
  params: Record<string, ParamSpec> | null; needsLocation: boolean;
}
interface TenantInfo { id: string; name: string; tagline: string; accent: string; states: string[] }
interface Decision {
  validation: "PASSED" | "BLOCKED" | "CONFIRM_REQUIRED" | "NOOP";
  outcome: string; action: string; label?: string; reason?: string; feedback: string;
  stateBefore: string | null; stateAfter: string | null;
  geo?: { distanceM: number; thresholdM: number; within: boolean };
}
interface EventRow { action: string; validation: string; created_at: string; payload: { decision?: Decision } }
interface SessionView { state: string; data: Record<string, unknown> }

const VALIDATION_COLOR: Record<string, string> = {
  PASSED: "#16a37b", BLOCKED: "#e23744", CONFIRM_REQUIRED: "#e67700", NOOP: "#6b7280",
};
const YES = ["yes", "yeah", "yep", "haan", "haa", "ok", "okay", "sari", "howdu", "theek", "confirm", "correct", "ಹೌದು", "ಸರಿ", "हाँ", "ठीक"];
const NO = ["no", "nahi", "beda", "cancel", "stop", "galat", "wrong", "ಇಲ್ಲ", "ಬೇಡ", "नहीं", "ना"];
const said = (t: string, list: string[]) => { const s = ` ${t.toLowerCase().trim()} `; return list.some((w) => s.includes(` ${w} `)); };

type MicState = "idle" | "listening" | "thinking" | "speaking";

interface Lang { code: string; label: string; native: string }
// Languages VOX speaks/listens in (Sarvam covers these; browser falls back to en).
const LANGS: Lang[] = [
  { code: "en-IN", label: "English", native: "English" },
  { code: "hi-IN", label: "Hindi", native: "हिन्दी" },
  { code: "kn-IN", label: "Kannada", native: "ಕನ್ನಡ" },
  { code: "ta-IN", label: "Tamil", native: "தமிழ்" },
  { code: "te-IN", label: "Telugu", native: "తెలుగు" },
  { code: "mr-IN", label: "Marathi", native: "मराठी" },
  { code: "bn-IN", label: "Bengali", native: "বাংলা" },
  { code: "ml-IN", label: "Malayalam", native: "മലയാളം" },
];

export default function Console({
  tenants, hasSarvam, initialTenant,
}: { tenants: TenantInfo[]; hasSarvam: boolean; hasGemini: boolean; voiceProvider: string; initialTenant?: string }) {
  const [tenantId, setTenantId] = useState(
    initialTenant && tenants.some((t) => t.id === initialTenant) ? initialTenant : (tenants[0]?.id ?? "rapido")
  );
  const [tenant, setTenant] = useState<TenantInfo | null>(null);
  const [actions, setActions] = useState<ActionInfo[]>([]);
  const [session, setSession] = useState<SessionView | null>(null);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [latency, setLatency] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [params, setParams] = useState<Record<string, Record<string, string>>>({});
  const [riderPos, setRiderPos] = useState<"pickup" | "drop" | "far">("far");
  const [pending, setPending] = useState<{ action: string; params: Record<string, unknown> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [mic, setMic] = useState<MicState>("idle");
  const [hint, setHint] = useState<string>("");
  const [lastHeard, setLastHeard] = useState<string>("");
  const [trustOpen, setTrustOpen] = useState(false);
  const [view, setView] = useState<"lang" | "choose" | "driver">("lang");
  const [lang, setLang] = useState<Lang>(LANGS[0]);

  const voice = useVoice();
  const langRef = useRef("en-IN");
  const pickLang = (l: Lang) => { setLang(l); langRef.current = l.code; setView("choose"); };
  const pendingRef = useRef<typeof pending>(null);
  useEffect(() => { pendingRef.current = pending; }, [pending]);

  const accent = tenant?.accent ?? "#2E6BE6";

  const load = useCallback(async (id: string) => {
    const r = await fetch(`/api/vox?tenant=${id}`, { cache: "no-store" });
    const j = await r.json();
    setTenant(j.tenant); setActions(j.actions ?? []); setSession(j.session); setEvents(j.events ?? []);
  }, []);

  useEffect(() => { void load(tenantId); setDecision(null); setPending(null); setLatency(null); setHint(""); setLastHeard(""); voice.stopSpeaking(); }, [tenantId, load, voice]);

  // A refusal is the moment that proves the moat — surface the receipt automatically.
  useEffect(() => { if (decision?.validation === "BLOCKED") setTrustOpen(true); }, [decision]);

  const riderLatLng = useMemo(() => {
    const d = session?.data ?? {};
    if (riderPos === "pickup") return { lat: Number(d.pickup_lat), lng: Number(d.pickup_lng) };
    if (riderPos === "drop") return { lat: Number(d.drop_lat), lng: Number(d.drop_lng) };
    return { lat: Number(d.drop_lat) + 0.00118, lng: Number(d.drop_lng) + 0.00118 }; // ~180 m → geofence BLOCK
  }, [session, riderPos]);

  // Run one command, update everything, and speak the decision aloud.
  const post = useCallback(async (payload: Record<string, unknown>, speakOut = true) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/vox`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenant: tenantId, ...payload }),
      });
      const j = await r.json();
      if (j.decision) {
        const d: Decision = j.decision;
        setDecision(d); setSession(j.session); setEvents(j.events ?? []);
        setLatency(typeof j.latencyMs === "number" ? j.latencyMs : null);
        if (d.validation === "CONFIRM_REQUIRED" && d.outcome === "CONFIRM") {
          setPending({ action: d.action, params: (payload.params as Record<string, unknown>) ?? {} });
        } else {
          setPending(null);
        }
        if (speakOut && d.feedback && voice.isSupported) {
          setMic("speaking");
          const lang = langRef.current;
          if (hasSarvam) await voice.speakSarvam(d.feedback, lang); else await voice.speak(d.feedback, lang);
        }
      }
    } catch {
      setHint("Something went wrong — try again.");
    } finally { setBusy(false); setMic("idle"); }
  }, [tenantId, hasSarvam, voice]);

  // One entry point for a spoken/typed utterance — handles a pending read-back
  // (yes/no) client-side, then routes to the engine.
  const handleUtterance = useCallback(async (transcript: string) => {
    const t = transcript.trim();
    if (!t) { setHint("I didn't catch that."); return; }
    const p = pendingRef.current;
    if (p) {
      if (said(t, NO)) {
        setPending(null);
        setDecision({ validation: "NOOP", outcome: "CANCELLED", action: p.action, feedback: "Okay, cancelled.", stateBefore: session?.state ?? null, stateAfter: null });
        if (voice.isSupported) { setMic("speaking"); await (hasSarvam ? voice.speakSarvam("Okay, cancelled.", langRef.current) : voice.speak("Okay, cancelled.", langRef.current)); setMic("idle"); }
        return;
      }
      if (said(t, YES)) { await post({ action: p.action, params: p.params, confirmed: true }); return; }
    }
    await post({ transcript: t, pendingAction: p?.action });
  }, [post, session, voice, hasSarvam]);

  // Tap-to-talk: listen (Sarvam if keyed, else browser), then handle the utterance.
  const startMic = useCallback(async () => {
    if (mic !== "idle" || busy) return;
    setHint(""); voice.stopSpeaking(); setMic("listening");
    try {
      const res = hasSarvam ? await voice.listenSarvam(6000) : await voice.listen(langRef.current);
      if (res.language) langRef.current = res.language;
      setLastHeard(res.transcript);
      setMic("thinking");
      await handleUtterance(res.transcript);
    } catch {
      setMic("idle");
      setHint("Didn't hear anything — tap the mic and speak.");
    }
  }, [mic, busy, hasSarvam, voice, handleUtterance]);

  const paramsFor = useCallback((a: ActionInfo): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const raw = params[a.name] ?? {};
    for (const [k, spec] of Object.entries(a.params ?? {})) {
      const v = raw[k];
      if (v === undefined || v === "") continue;
      out[k] = spec.type === "number" ? Number(v) : v;
    }
    if (a.needsLocation) { out.lat = riderLatLng.lat; out.lng = riderLatLng.lng; }
    // One-tap "Collect cash": default the amount to the trip's fare (voice can still override).
    if (a.name === "RECORD_CASH" && out.amount === undefined) {
      const cod = Number(session?.data?.cod_amount);
      if (Number.isFinite(cod)) out.amount = cod;
    }
    return out;
  }, [params, riderLatLng, session]);

  const runAction = (a: ActionInfo) => post({ action: a.name, params: paramsFor(a) });
  const confirmPending = () => pending && post({ action: pending.action, params: pending.params, confirmed: true });
  const sendText = () => { const t = text.trim(); if (!t) return; setText(""); setLastHeard(t); void handleUtterance(t); };
  const reset = async () => {
    await fetch(`/api/vox/reset?tenant=${tenantId}`, { method: "POST" });
    setDecision(null); setPending(null); setLatency(null); setHint(""); voice.stopSpeaking(); void load(tenantId);
  };
  const setParam = (action: string, key: string, val: string) =>
    setParams((p) => ({ ...p, [action]: { ...(p[action] ?? {}), [key]: val } }));

  const micLabel: Record<MicState, string> = { idle: "Tap to speak", listening: "Listening…", thinking: "Working…", speaking: "VOX is speaking…" };

  // ---- derived view model (presentation only; engine is untouched) ----
  const data = (session?.data ?? {}) as Record<string, unknown>;
  const cashEnabled = actions.some((a) => a.name === "RECORD_CASH");
  const steps = stepsFor(cashEnabled);
  const stepIdx = Math.max(0, steps.findIndex((s) => s.state === session?.state));
  const stateInfo = friendlyState(session?.state, cashEnabled, data);
  const availActions = actions.filter((a) => a.name !== "EMERGENCY" && (!a.from || (!!session && a.from.includes(session.state))));
  const sos = actions.find((a) => a.name === "EMERGENCY");
  const hasGeoNow = availActions.some((a) => a.needsLocation);
  const blocked = decision?.validation === "BLOCKED";

  const FRAME: React.CSSProperties = {
    minHeight: "100vh", background: "radial-gradient(1200px 600px at 50% -10%, #12161c, #0a0c0f 60%)",
    color: "#f3f6f9", fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    display: "flex", flexDirection: "column", alignItems: "center", padding: "20px 14px 60px",
  };
  const KEYFRAMES = `
    @keyframes voxpulse { 0%,100%{ box-shadow:0 0 0 0 ${accent}55 } 50%{ box-shadow:0 0 0 14px ${accent}00 } }
    @keyframes voxblink { 0%,100%{ opacity:1 } 50%{ opacity:.55 } }
    @keyframes voxwave { 0%,100%{ transform:scaleY(.35) } 50%{ transform:scaleY(1) } }
    @keyframes voxrise { from{ opacity:0; transform:translateY(6px) } to{ opacity:1; transform:none } }
  `;

  // ---------- Language picker (the very first screen) ----------
  if (view === "lang") {
    return (
      <div style={FRAME}>
        <style>{KEYFRAMES}</style>
        <div style={{ width: "100%", maxWidth: 440, margin: "auto 0", animation: "voxrise .3s ease" }}>
          <div style={{ textAlign: "center", marginBottom: 26 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
              <span style={{ width: 12, height: 12, borderRadius: 3, background: accent, boxShadow: `0 0 16px ${accent}` }} />
              <span style={{ fontSize: 26, fontWeight: 800, letterSpacing: -0.5 }}>VOX</span>
            </div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>Choose your language</div>
            <div style={{ fontSize: 13.5, color: "#9aa4b0", marginTop: 4 }}>अपनी भाषा चुनें · ನಿಮ್ಮ ಭಾಷೆ ಆರಿಸಿ</div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            {LANGS.map((l) => (
              <button key={l.code} onClick={() => pickLang(l)}
                style={{ background: "#15181d", border: `1px solid ${lang.code === l.code ? accent : "#242a31"}`, borderRadius: 14,
                  padding: "16px 12px", cursor: "pointer", color: "#f3f6f9", textAlign: "center" }}>
                <div style={{ fontSize: 19, fontWeight: 700 }}>{l.native}</div>
                <div style={{ fontSize: 12, color: "#79828d", marginTop: 3 }}>{l.label}</div>
              </button>
            ))}
          </div>
          <div style={{ textAlign: "center", marginTop: 22, fontSize: 12, color: "#67707b" }}>
            You can speak in any language — VOX understands and replies in it.
          </div>
        </div>
      </div>
    );
  }

  // ---------- Role gate (the front door) ----------
  if (view === "choose") {
    return (
      <div style={FRAME}>
        <style>{KEYFRAMES}</style>
        <div style={{ width: "100%", maxWidth: 440, margin: "auto 0", animation: "voxrise .3s ease" }}>
          <div style={{ textAlign: "center", marginBottom: 30 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
              <span style={{ width: 12, height: 12, borderRadius: 3, background: accent, boxShadow: `0 0 16px ${accent}` }} />
              <span style={{ fontSize: 26, fontWeight: 800, letterSpacing: -0.5 }}>VOX</span>
            </div>
            <div style={{ fontSize: 15, color: "#aeb8c4", lineHeight: 1.5 }}>
              The voice operating layer for India&apos;s roads.<br />Choose how you&apos;re signing in.
            </div>
          </div>

          <button onClick={() => setView("driver")} style={gateCard}>
            <div style={{ fontSize: 30 }}>🛵</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 17, fontWeight: 700 }}>I&apos;m a Driver</div>
              <div style={{ fontSize: 13, color: "#9aa4b0", marginTop: 2 }}>Run your rides hands-free, by voice.</div>
            </div>
            <div style={{ fontSize: 20, color: accent }}>→</div>
          </button>

          <a href="/admin" style={{ ...gateCard, textDecoration: "none", color: "#f3f6f9" }}>
            <div style={{ fontSize: 30 }}>🏢</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 17, fontWeight: 700 }}>I&apos;m a Company Admin</div>
              <div style={{ fontSize: 13, color: "#9aa4b0", marginTop: 2 }}>Set up VOX for your fleet — commands &amp; rules.</div>
            </div>
            <div style={{ fontSize: 20, color: accent }}>→</div>
          </a>

          <div style={{ textAlign: "center", marginTop: 20 }}>
            <button onClick={() => setView("lang")} style={{ ...ghostBtn, borderRadius: 999, padding: "6px 14px" }}>🌐 {lang.native} · change</button>
          </div>
          <div style={{ textAlign: "center", marginTop: 16, fontSize: 12, color: "#67707b" }}>
            One engine · many companies — {tenants.map((t) => t.name).join(" · ")}
          </div>
        </div>
      </div>
    );
  }

  // ---------- Driver app ----------
  return (
    <div style={FRAME}>
      <style>{KEYFRAMES}</style>
      <div style={{ width: "100%", maxWidth: 440 }}>
        {/* App bar */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <button onClick={() => setView("choose")} style={{ ...ghostBtn, padding: "5px 9px" }}>←</button>
          <div style={{ display: "flex", gap: 4, background: "#14171c", border: "1px solid #242a31", borderRadius: 999, padding: 3 }}>
            {tenants.map((t) => {
              const on = t.id === tenantId;
              return (
                <button key={t.id} onClick={() => setTenantId(t.id)}
                  style={{ border: "none", cursor: "pointer", borderRadius: 999, padding: "5px 13px", fontSize: 12.5, fontWeight: 700,
                    background: on ? t.accent : "transparent", color: on ? "#0b0c0f" : "#9aa4b0" }}>{t.name}</button>
              );
            })}
          </div>
          <a href="/admin" style={{ ...ghostBtn, padding: "5px 9px", textDecoration: "none" }}>Admin ↗</a>
        </div>

        {/* Driver identity */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
          <div style={{ width: 38, height: 38, borderRadius: "50%", background: `${accent}22`, border: `1px solid ${accent}`, color: accent,
            display: "grid", placeItems: "center", fontWeight: 800, fontSize: 15 }}>{initialOf(tenant?.name)}</div>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 14.5 }}>{tenant?.name ?? "…"} {roleLabel(tenants, tenantId)}</div>
            <button onClick={() => setView("lang")} style={{ background: "none", border: "none", padding: 0, color: "#79828d", fontSize: 12, cursor: "pointer" }}>🌐 {lang.native} · change</button>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#3ecf8e", fontWeight: 600 }}>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#3ecf8e", boxShadow: "0 0 8px #3ecf8e" }} /> Online
          </div>
        </div>

        {/* Active ride card */}
        <div style={{ ...card, padding: 0, overflow: "hidden", marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "13px 16px 10px" }}>
            <span style={{ fontSize: 11, letterSpacing: 1.2, color: "#79828d", fontWeight: 700 }}>CURRENT RIDE</span>
            <span style={{ fontSize: 12, fontWeight: 700, color: accent, background: `${accent}18`, padding: "4px 11px", borderRadius: 999 }}>{stateInfo.title}</span>
          </div>

          {/* customer */}
          <div style={{ display: "flex", alignItems: "center", gap: 11, padding: "0 16px 12px" }}>
            <div style={{ width: 40, height: 40, borderRadius: "50%", background: "#232a33", display: "grid", placeItems: "center", fontWeight: 700, fontSize: 16 }}>
              {initialOf(String(data.customer ?? "R"))}
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>{String(data.customer ?? "Rider")}</div>
              <div style={{ fontSize: 12, color: "#79828d" }}>{stateInfo.sub}</div>
            </div>
          </div>

          {/* route */}
          <div style={{ padding: "0 16px 14px", display: "flex", gap: 11 }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", paddingTop: 5 }}>
              <span style={{ width: 9, height: 9, borderRadius: "50%", border: `2px solid ${accent}` }} />
              <span style={{ width: 2, flex: 1, minHeight: 20, background: "#2a313a", margin: "2px 0" }} />
              <span style={{ fontSize: 11, lineHeight: 1 }}>📍</span>
            </div>
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 14 }}>
              <div>
                <div style={{ fontSize: 10.5, color: "#79828d", letterSpacing: .5 }}>PICKUP</div>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{String(data.pickup_name ?? "—")}</div>
              </div>
              <div>
                <div style={{ fontSize: 10.5, color: "#79828d", letterSpacing: .5 }}>DROP</div>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{String(data.drop_name ?? "—")}</div>
              </div>
            </div>
          </div>

          {/* fare */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 16px", background: "#0e1116", borderTop: "1px solid #20262d" }}>
            <div>
              <div style={{ fontSize: 10.5, color: "#79828d", letterSpacing: .5 }}>FARE</div>
              <div style={{ fontSize: 19, fontWeight: 800 }}>₹{String(data.cod_amount ?? "—")}</div>
            </div>
            <span style={{ fontSize: 12.5, fontWeight: 700, padding: "6px 12px", borderRadius: 999,
              background: cashEnabled ? "rgba(255,205,0,.13)" : "rgba(62,198,255,.13)", color: cashEnabled ? "#ffcd3a" : "#5fd0ff" }}>
              {cashEnabled ? "💵 Cash" : "💳 Cashless"}
            </span>
          </div>
        </div>

        {/* Stepper */}
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", padding: "0 6px", marginBottom: 16 }}>
          {steps.map((s, i) => {
            const done = i < stepIdx, active = i === stepIdx;
            const col = done || active ? accent : "#39414b";
            return (
              <div key={s.state} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", position: "relative" }}>
                {i > 0 && <span style={{ position: "absolute", top: 10, right: "50%", width: "100%", height: 2, background: i <= stepIdx ? accent : "#262d35" }} />}
                <span style={{ zIndex: 1, width: 22, height: 22, borderRadius: "50%", background: done ? accent : "#14171c",
                  border: `2px solid ${col}`, color: done ? "#0b0c0f" : col, display: "grid", placeItems: "center", fontSize: 11, fontWeight: 800 }}>
                  {done ? "✓" : i + 1}
                </span>
                <span style={{ fontSize: 10.5, marginTop: 5, color: active ? "#f3f6f9" : "#79828d", fontWeight: active ? 700 : 500 }}>{s.label}</span>
              </div>
            );
          })}
        </div>

        {/* GPS demo (only when a geofenced action is available now) */}
        {hasGeoNow && (
          <div style={{ ...card, padding: "10px 13px", marginBottom: 12 }}>
            <div style={{ fontSize: 11.5, color: "#79828d", marginBottom: 7 }}>📍 Your GPS <span style={{ opacity: .7 }}>· demo — move yourself to test the geofence</span></div>
            <div style={{ display: "flex", gap: 6 }}>
              {([["pickup", "At pickup"], ["drop", "At drop"], ["far", "180 m away"]] as const).map(([val, lbl]) => (
                <button key={val} onClick={() => setRiderPos(val)}
                  style={{ ...chip, flex: 1, ...(riderPos === val ? { background: accent, color: "#0b0c0f", borderColor: accent, fontWeight: 700 } : {}) }}>{lbl}</button>
              ))}
            </div>
          </div>
        )}

        {/* Actions available right now */}
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 14 }}>
          {availActions.length === 0 && (
            <div style={{ ...card, padding: 14, textAlign: "center", color: "#79828d", fontSize: 13 }}>
              Ride {String(session?.state ?? "").toLowerCase()} — say &quot;reset&quot; below to take a new ride.
            </div>
          )}
          {availActions.map((a) => {
            const primary = !a.readOnly;
            const icon = ACTION_ICON[a.name] ?? "•";
            if (a.name === "RECORD_CASH") {
              return (
                <div key={a.name} style={{ ...card, padding: 12, display: "flex", alignItems: "center", gap: 10 }}>
                  <span style={{ fontSize: 20 }}>{icon}</span>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>{a.label}</div>
                    <div style={{ fontSize: 12, color: "#79828d" }}>Say &quot;collect {String(data.cod_amount ?? "")}&quot; or tap</div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 4, background: "#0e1116", border: "1px solid #242a31", borderRadius: 8, padding: "4px 8px" }}>
                    <span style={{ color: "#79828d" }}>₹</span>
                    <input value={params[a.name]?.amount ?? String(data.cod_amount ?? "")} onChange={(e) => setParam(a.name, "amount", e.target.value)}
                      style={{ width: 54, background: "transparent", border: "none", color: "#f3f6f9", fontSize: 14, fontWeight: 700 }} />
                  </div>
                  <button onClick={() => runAction(a)} disabled={busy} style={{ ...actionBtn, background: accent, color: "#0b0c0f" }}>Collect</button>
                </div>
              );
            }
            return (
              <button key={a.name} onClick={() => runAction(a)} disabled={busy}
                style={{ ...card, padding: "13px 14px", display: "flex", alignItems: "center", gap: 11, cursor: busy ? "default" : "pointer", textAlign: "left",
                  border: primary ? `1px solid ${accent}` : "1px solid #242a31", background: primary ? `${accent}12` : "#15181d" }}>
                <span style={{ fontSize: 20 }}>{icon}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700, fontSize: 14 }}>{a.label}</div>
                  <div style={{ fontSize: 12, color: "#79828d" }}>{a.needsLocation ? "GPS-checked" : a.readOnly ? "hands-free" : "voice command"}</div>
                </div>
                <span style={{ color: primary ? accent : "#79828d", fontWeight: 700 }}>{primary ? "→" : "Run"}</span>
              </button>
            );
          })}
        </div>

        {/* Voice hero */}
        <div style={{ ...card, padding: 16, marginBottom: 12, textAlign: "center", position: "relative" }}>
          {pending ? (
            <>
              <div style={{ fontSize: 13, color: "#9aa4b0", marginBottom: 10 }}>{decision?.feedback ?? "Confirm?"}</div>
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={confirmPending} disabled={busy} style={{ ...actionBtn, flex: 1, background: "#16a37b", color: "#fff", padding: "12px" }}>✓ Yes, confirm</button>
                <button onClick={() => { setPending(null); setDecision({ validation: "NOOP", outcome: "CANCELLED", action: pending.action, feedback: "Okay, cancelled.", stateBefore: session?.state ?? null, stateAfter: null }); }}
                  disabled={busy} style={{ ...actionBtn, background: "#232a33", color: "#f3f6f9", padding: "12px 18px" }}>✕ No</button>
              </div>
            </>
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "center", alignItems: "flex-end", gap: 3, height: 22, marginBottom: 12 }}>
                {[0, 1, 2, 3, 4].map((i) => (
                  <span key={i} style={{ width: 4, height: 18, borderRadius: 2, background: mic === "listening" ? accent : "#2a313a",
                    transformOrigin: "bottom", animation: mic === "listening" ? `voxwave .9s ease-in-out ${i * 0.1}s infinite` : "none" }} />
                ))}
              </div>
              <button onClick={startMic} disabled={mic !== "idle" || busy} aria-label="Tap to speak"
                style={{ width: 66, height: 66, borderRadius: "50%", border: "none", cursor: mic === "idle" ? "pointer" : "default",
                  background: mic === "listening" ? "#e23744" : accent, color: "#0b0c0f", fontSize: 26,
                  animation: mic === "listening" ? "voxpulse 1.1s infinite" : mic === "speaking" ? "voxblink 1.1s infinite" : "none" }}>🎙</button>
              <div style={{ fontWeight: 700, fontSize: 14, marginTop: 10 }}>{micLabel[mic]}</div>
              {lastHeard ? (
                <div style={{ fontSize: 13, color: "#c4ccd6", marginTop: 4 }}>You said: &ldquo;{lastHeard}&rdquo;</div>
              ) : (
                <div style={{ fontSize: 12, color: "#79828d", marginTop: 4 }}>{hint || 'Try: "accept" · "picked up" · "trip complete"'}</div>
              )}
            </>
          )}
          {/* type fallback */}
          <div style={{ display: "flex", gap: 6, marginTop: 13 }}>
            <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") sendText(); }}
              placeholder="or type a command" style={inputS} />
            <button onClick={sendText} disabled={busy} style={{ ...actionBtn, background: "#232a33", color: "#f3f6f9" }}>Send</button>
          </div>
        </div>

        {/* VOX reply bubble */}
        {decision && !pending && (
          <div style={{ display: "flex", gap: 9, marginBottom: 12, animation: "voxrise .25s ease" }}>
            <span style={{ width: 28, height: 28, borderRadius: "50%", background: blocked ? "#e2374420" : `${accent}22`,
              border: `1px solid ${blocked ? "#e23744" : accent}`, color: blocked ? "#ff8088" : accent, display: "grid", placeItems: "center", fontSize: 13, flex: "0 0 auto" }}>
              {blocked ? "🛑" : "🗣"}
            </span>
            <div style={{ flex: 1, background: blocked ? "rgba(226,55,68,.09)" : "#15181d", border: `1px solid ${blocked ? "#e23744" : "#242a31"}`,
              borderRadius: "4px 14px 14px 14px", padding: "10px 13px" }}>
              {blocked && <div style={{ fontSize: 11, fontWeight: 800, color: "#ff8088", letterSpacing: .4, marginBottom: 4 }}>VOX REFUSED THIS</div>}
              <div style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.4 }}>{decision.feedback}</div>
              {decision.reason && <div style={{ fontSize: 12, color: "#ff8088", marginTop: 5 }}>{decision.reason}</div>}
            </div>
          </div>
        )}

        {/* Trust panel (collapsible) */}
        <div style={{ ...card, padding: 0, marginBottom: 12, overflow: "hidden" }}>
          <button onClick={() => setTrustOpen((v) => !v)} style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between",
            background: "transparent", border: "none", color: "#f3f6f9", padding: "12px 15px", cursor: "pointer", fontSize: 13.5, fontWeight: 700 }}>
            <span>🛡 VOX Trust — why it decided that</span>
            <span style={{ color: "#79828d" }}>{trustOpen ? "▾" : "▸"}</span>
          </button>
          {trustOpen && (
            <div style={{ padding: "0 15px 15px" }}>
              {decision ? (
                <>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12, color: "#9aa4b0", marginBottom: 10 }}>
                    <span style={{ background: VALIDATION_COLOR[decision.validation], color: "#fff", fontWeight: 700, padding: "3px 9px", borderRadius: 999 }}>{decision.validation}</span>
                    <span>{decision.stateBefore ?? "—"} → {decision.stateAfter ?? decision.stateBefore ?? "—"}{latency !== null ? ` · ${latency}ms` : ""}</span>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
                    {blocked ? (
                      <>
                        {decision.geo
                          ? <span style={proofBad}>🛰 Geofence FAILED · {decision.geo.distanceM} m &gt; {decision.geo.thresholdM} m</span>
                          : <span style={proofBad}>✋ Rule FAILED</span>}
                        <span style={proofBad}>🔒 Blocked</span>
                        <span style={proofNeutral}>⏸ State UNCHANGED</span>
                      </>
                    ) : decision.geo ? (
                      <span style={proofGood}>🛰 Geofence OK · {decision.geo.distanceM} m ≤ {decision.geo.thresholdM} m</span>
                    ) : (
                      <span style={proofGood}>✓ Rules passed</span>
                    )}
                  </div>
                </>
              ) : <div style={{ fontSize: 12.5, color: "#79828d", marginBottom: 10 }}>Run a command to see the receipt.</div>}

              <div style={{ fontSize: 11, color: "#79828d", marginBottom: 6 }}>AUDIT TRAIL <span style={{ opacity: .6 }}>· append-only</span></div>
              <div style={{ display: "flex", flexDirection: "column", gap: 5, maxHeight: 220, overflowY: "auto" }}>
                {events.length === 0 && <div style={{ fontSize: 12, color: "#79828d" }}>No events yet.</div>}
                {events.map((e, idx) => {
                  const g = e.payload?.decision?.geo;
                  return (
                    <div key={idx} style={{ background: "#0e1116", border: `1px solid ${e.validation === "BLOCKED" ? "#5c2a2f" : "#20262d"}`, borderRadius: 7, padding: "6px 9px", fontSize: 11.5 }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span style={{ fontWeight: 600 }}>{e.action}</span>
                        <span style={{ color: VALIDATION_COLOR[e.validation] ?? "#79828d", fontWeight: 600 }}>{e.validation}</span>
                      </div>
                      {g && <div style={{ fontSize: 11, color: "#79828d", marginTop: 3 }}>📍 {g.distanceM} m / {g.thresholdM} m · {g.within ? "within ✓" : "OUTSIDE ✕"}</div>}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer: SOS + reset */}
        <div style={{ display: "flex", gap: 8 }}>
          {sos && (
            <button onClick={() => post({ action: "EMERGENCY", params: {} })} disabled={busy}
              style={{ flex: 1, background: "rgba(226,55,68,.12)", border: "1px solid #e23744", color: "#ff8088", fontWeight: 800, borderRadius: 10, padding: "12px", fontSize: 14, cursor: "pointer" }}>
              🆘 Emergency SOS
            </button>
          )}
          <button onClick={reset} style={{ ...ghostBtn, padding: "12px 16px" }}>Reset ride</button>
        </div>

        {!hasSarvam && (
          <div style={{ marginTop: 14, fontSize: 11.5, color: "#67707b", textAlign: "center" }}>
            Demo voice (browser). Add <code style={{ color: accent }}>SARVAM_API_KEY</code> for the natural Indian voice &amp; native scripts.
          </div>
        )}
      </div>
    </div>
  );
}

// ----- presentation helpers (pure) -----
const ACTION_ICON: Record<string, string> = {
  ACCEPT_ORDER: "✅", CALL_CUSTOMER: "📞", MARK_PICKED_UP: "🧍", MARK_DELIVERED: "🏁", RECORD_CASH: "💵", EMERGENCY: "🆘",
};
function stepsFor(cashEnabled: boolean): { state: string; label: string }[] {
  return [
    { state: "AVAILABLE", label: "Request" },
    { state: "ACCEPTED", label: "Pickup" },
    { state: "PICKED_UP", label: "Drop" },
    { state: "DELIVERED", label: cashEnabled ? "Collect" : "Done" },
    ...(cashEnabled ? [{ state: "PAID", label: "Paid" }] : []),
  ];
}
function friendlyState(state: string | undefined, cashEnabled: boolean, data: Record<string, unknown>): { title: string; sub: string } {
  const drop = String(data.drop_name ?? "the drop");
  const pickup = String(data.pickup_name ?? "pickup");
  switch (state) {
    case "AVAILABLE": return { title: "New request", sub: "Review and accept this ride" };
    case "ACCEPTED": return { title: "To pickup", sub: `Head to ${pickup}` };
    case "PICKED_UP": return { title: "In progress", sub: `Driving to ${drop}` };
    case "DELIVERED": return cashEnabled ? { title: "Collect fare", sub: `₹${String(data.cod_amount ?? "")} due` } : { title: "Completed", sub: "Ready for your next ride" };
    case "PAID": return { title: "Completed", sub: "Fare collected · ready for next ride" };
    default: return { title: state ?? "—", sub: "" };
  }
}
function initialOf(name?: string): string { return (name?.trim()?.[0] ?? "?").toUpperCase(); }
function roleLabel(tenants: TenantInfo[], id: string): string {
  const t = tenants.find((x) => x.id === id);
  // tagline is "<Role>s · voice-operated" → recover the role word
  const role = t?.tagline?.split("·")[0]?.trim()?.replace(/s$/, "") ?? "";
  return role ? `· ${role}` : "";
}

// ----- style tokens -----
const card: React.CSSProperties = { background: "#15181d", border: "1px solid #242a31", borderRadius: 16 };
const ghostBtn: React.CSSProperties = { background: "transparent", border: "1px solid #242a31", color: "#9aa4b0", borderRadius: 9, padding: "5px 10px", fontSize: 12.5, cursor: "pointer", fontWeight: 600 };
const chip: React.CSSProperties = { background: "transparent", border: "1px solid #242a31", color: "#f3f6f9", borderRadius: 8, padding: "6px 10px", fontSize: 12, cursor: "pointer" };
const actionBtn: React.CSSProperties = { border: "none", fontWeight: 700, borderRadius: 9, padding: "9px 14px", fontSize: 13.5, cursor: "pointer" };
const inputS: React.CSSProperties = { flex: 1, background: "#0e1116", border: "1px solid #242a31", borderRadius: 9, padding: "9px 11px", color: "#f3f6f9", fontSize: 13.5 };
const gateCard: React.CSSProperties = { width: "100%", display: "flex", alignItems: "center", gap: 14, background: "#15181d", border: "1px solid #242a31", borderRadius: 16, padding: "18px 18px", marginBottom: 12, cursor: "pointer", textAlign: "left" };
const proofBad: React.CSSProperties = { background: "rgba(226,55,68,.12)", border: "1px solid #e23744", color: "#ff8088", borderRadius: 999, padding: "3px 9px", fontSize: 11.5, fontWeight: 600 };
const proofGood: React.CSSProperties = { background: "rgba(22,163,123,.13)", border: "1px solid #16a37b", color: "#4bd6a8", borderRadius: 999, padding: "3px 9px", fontSize: 11.5, fontWeight: 600 };
const proofNeutral: React.CSSProperties = { background: "#0e1116", border: "1px solid #242a31", color: "#9aa4b0", borderRadius: 999, padding: "3px 9px", fontSize: 11.5, fontWeight: 600 };
