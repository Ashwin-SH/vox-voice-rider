"use client";

import { useCallback, useEffect, useState } from "react";

// The VOX admin product. Each company's admin (Rapido, Uber) sets up VOX for THEIR
// drivers here — branding + which voice commands drivers get + the rules (geofence
// metres, cash cap, confirmations). It saves per tenant; the engine then runs
// whatever this admin configured. Deliberately non-technical: toggles and sliders,
// no JSON, no code.

interface Knobs { geofence?: boolean; maxCash?: boolean; requireConfirm?: boolean; matchFare?: boolean }
interface LibItem { id: string; label: string; description: string; knobs: Knobs }
interface CommandSetting { enabled: boolean; geofenceM?: number; maxCash?: number; requireConfirm?: boolean; matchFare?: boolean }
interface Config {
  tenant: string; name: string; accent: string; role: string; lang: string;
  confidenceFloor: number; commands: Record<string, CommandSetting>;
}
interface TenantInfo { id: string; name: string; accent: string; role: string }

const LANGS = [["en-IN", "English"], ["hi-IN", "Hindi"], ["kn-IN", "Kannada"]];

export default function AdminSettings({ tenants }: { tenants: TenantInfo[] }) {
  const [tenantId, setTenantId] = useState(tenants[0]?.id ?? "rapido");
  const [config, setConfig] = useState<Config | null>(null);
  const [library, setLibrary] = useState<LibItem[]>([]);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "dirty">("idle");

  const load = useCallback(async (id: string) => {
    const r = await fetch(`/api/tenant-config?tenant=${id}`, { cache: "no-store" });
    const j = await r.json();
    setConfig(j.config); setLibrary(j.library ?? []); setStatus("idle");
  }, []);
  useEffect(() => { void load(tenantId); }, [tenantId, load]);

  const accent = config?.accent ?? "#FFCD00";
  const edit = (patch: Partial<Config>) => { setConfig((c) => (c ? { ...c, ...patch } : c)); setStatus("dirty"); };
  const editCmd = (id: string, patch: Partial<CommandSetting>) => {
    setConfig((c) => c ? { ...c, commands: { ...c.commands, [id]: { ...c.commands[id], ...patch } } } : c);
    setStatus("dirty");
  };

  const save = async () => {
    if (!config) return;
    setStatus("saving");
    const r = await fetch(`/api/tenant-config?tenant=${tenantId}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(config),
    });
    const j = await r.json();
    if (j.config) { setConfig(j.config); setStatus("saved"); setTimeout(() => setStatus("idle"), 1800); }
    else setStatus("dirty");
  };

  const logout = async () => {
    try { await fetch("/api/admin/login", { method: "DELETE" }); } catch { /* clear anyway */ }
    window.location.href = "/admin/login";
  };

  const enabledCount = config ? Object.values(config.commands).filter((s) => s.enabled).length : 0;

  return (
    <div style={{ minHeight: "100vh", background: "var(--vox-canvas)", color: "var(--vox-ink)" }}>
      {/* top bar */}
      <div style={{ background: "var(--vox-paper)", borderBottom: "1px solid var(--vox-line)", padding: "12px 22px", display: "flex", alignItems: "center", gap: 14, position: "sticky", top: 0, zIndex: 10 }}>
        <span style={{ width: 11, height: 11, borderRadius: 3, background: accent, boxShadow: `0 0 10px ${accent}88` }} />
        <div style={{ fontWeight: 800, fontSize: 17 }}>VOX <span style={{ color: "var(--vox-ink-400)", fontWeight: 600 }}>Console</span></div>
        {/* account switcher */}
        <div style={{ display: "flex", gap: 4, background: "#1C1E26", borderRadius: 999, padding: 3, marginLeft: 8 }}>
          {tenants.map((t) => {
            const on = t.id === tenantId;
            return (
              <button key={t.id} onClick={() => setTenantId(t.id)}
                style={{ border: "none", cursor: "pointer", borderRadius: 999, padding: "6px 14px", fontSize: 13, fontWeight: 700,
                  background: on ? "var(--vox-primary)" : "transparent", color: on ? "#fff" : "var(--vox-ink-400)", boxShadow: "none" }}>{t.name}</button>
            );
          })}
        </div>
        <div style={{ flex: 1 }} />
        <a href={`/drive?tenant=${tenantId}`} style={{ fontSize: 13, color: "var(--vox-primary)", textDecoration: "none", fontWeight: 600 }}>Open driver app ↗</a>
        <button onClick={logout}
          style={{ background: "transparent", color: "var(--vox-ink-400)", border: "1px solid var(--vox-line)", borderRadius: 10, padding: "8px 14px", fontWeight: 600, fontSize: 13, cursor: "pointer" }}>
          Sign out
        </button>
        <button onClick={save} disabled={status === "saving" || status === "idle"}
          style={{ background: status === "saved" ? "var(--vox-success)" : status === "dirty" ? "var(--vox-primary)" : "#343846", color: "#fff", border: "none", borderRadius: 10, padding: "9px 18px", fontWeight: 700, fontSize: 14, cursor: status === "dirty" ? "pointer" : "default" }}>
          {status === "saving" ? "Saving…" : status === "saved" ? "Saved ✓" : status === "dirty" ? "Save changes" : "Saved"}
        </button>
      </div>

      <div style={{ maxWidth: 1080, margin: "0 auto", padding: "24px 20px 80px", display: "grid", gridTemplateColumns: "minmax(0,1fr) 340px", gap: 24, alignItems: "start" }}>
        {/* ===== settings column ===== */}
        <div>
          <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>{config?.name ?? "…"} · voice setup</h1>
          <p style={{ color: "var(--vox-ink-600)", fontSize: 14, margin: "0 0 20px" }}>
            Configure VOX for your {config?.role?.toLowerCase() ?? "driver"}s. Turn commands on or off and set the rules — they get exactly what you set here.
            <b> {enabledCount} commands live.</b>
          </p>

        {!config ? <div style={{ color: "var(--vox-ink-600)" }}>Loading…</div> : (
          <>
            {/* Branding */}
            <Card title="Branding">
              <Row label="Company name">
                <input value={config.name} onChange={(e) => edit({ name: e.target.value })} style={inp} />
              </Row>
              <Row label="What you call drivers">
                <input value={config.role} onChange={(e) => edit({ role: e.target.value })} style={inp} placeholder="e.g. Captain" />
              </Row>
              <Row label="Brand colour">
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <input type="color" value={config.accent} onChange={(e) => edit({ accent: e.target.value })} style={{ width: 42, height: 32, border: "1px solid var(--vox-line)", borderRadius: 6, background: "var(--vox-canvas)", padding: 2 }} />
                  <span style={{ fontSize: 13, color: "var(--vox-ink-600)" }}>{config.accent}</span>
                </div>
              </Row>
              <Row label="Default language">
                <select value={config.lang} onChange={(e) => edit({ lang: e.target.value })} style={inp}>
                  {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Row>
              <Row label="How sure before acting" hint={`${Math.round(config.confidenceFloor * 100)}% — higher asks the driver to repeat more often`}>
                <input type="range" min={0.3} max={0.9} step={0.05} value={config.confidenceFloor}
                  onChange={(e) => edit({ confidenceFloor: Number(e.target.value) })} style={{ width: 220, accentColor: accent }} />
              </Row>
            </Card>

            {/* Commands */}
            <Card title="Voice commands" subtitle="Turn commands on or off for your drivers and set each command's rules.">
              {library.map((item) => {
                const s = config.commands[item.id] ?? { enabled: false };
                return (
                  <div key={item.id} style={{ border: "1px solid #eef0f2", borderRadius: 10, padding: 14, marginBottom: 10, background: s.enabled ? "var(--vox-paper)" : "var(--vox-canvas)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 15 }}>{item.label}</div>
                        <div style={{ fontSize: 13, color: "var(--vox-ink-600)", marginTop: 2 }}>{item.description}</div>
                      </div>
                      <Toggle on={!!s.enabled} accent={accent} onChange={(v) => editCmd(item.id, { enabled: v })} />
                    </div>
                    {s.enabled && (item.knobs.geofence || item.knobs.maxCash || item.knobs.requireConfirm || item.knobs.matchFare) && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 18, marginTop: 12, paddingTop: 12, borderTop: "1px dashed #eef0f2" }}>
                        {item.knobs.geofence && (
                          <Knob label="Must be within">
                            <input type="number" min={20} max={1000} step={10} value={s.geofenceM ?? 100}
                              onChange={(e) => editCmd(item.id, { geofenceM: Number(e.target.value) })} style={{ ...inp, width: 80 }} /> <span style={subtle}>metres</span>
                          </Knob>
                        )}
                        {item.knobs.maxCash && (
                          <Knob label="Max cash per trip">
                            <span style={subtle}>₹</span> <input type="number" min={1} max={100000} step={50} value={s.maxCash ?? 2000}
                              onChange={(e) => editCmd(item.id, { maxCash: Number(e.target.value) })} style={{ ...inp, width: 90 }} />
                          </Knob>
                        )}
                        {item.knobs.matchFare && (
                          <Check label="Must match the trip fare" checked={!!s.matchFare} onChange={(v) => editCmd(item.id, { matchFare: v })} accent={accent} />
                        )}
                        {item.knobs.requireConfirm && (
                          <Check label="Require a spoken 'yes'" checked={!!s.requireConfirm} onChange={(v) => editCmd(item.id, { requireConfirm: v })} accent={accent} />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </Card>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 12, marginTop: 6 }}>
              <a href={`/drive?tenant=${tenantId}`} style={{ alignSelf: "center", fontSize: 13, color: "var(--vox-primary)", textDecoration: "none", fontWeight: 600 }}>Preview as a {config.role} →</a>
              <button onClick={save} disabled={status === "saving"} style={{ background: status === "saved" ? "var(--vox-success)" : "var(--vox-primary)", color: "#fff", border: "none", borderRadius: 10, padding: "10px 20px", fontWeight: 700, fontSize: 14, cursor: "pointer" }}>
                {status === "saving" ? "Saving…" : status === "saved" ? "Saved ✓" : "Save changes"}
              </button>
            </div>
          </>
        )}
        </div>

        {/* ===== live preview column ===== */}
        <aside style={{ position: "sticky", top: 86 }}>
          {config && <DriverPreview config={config} library={library} accent={accent} />}
        </aside>
      </div>
    </div>
  );
}

// A mini of the real driver app — updates as the admin toggles, so they SEE what
// their drivers will get. Dark, to match the live driver app.
function DriverPreview({ config, library, accent }: { config: Config; library: LibItem[]; accent: string }) {
  const enabled = library.filter((i) => config.commands[i.id]?.enabled);
  const cashEnabled = !!config.commands.RECORD_CASH?.enabled;
  const geo = config.commands.MARK_DELIVERED?.geofenceM ?? config.commands.MARK_PICKED_UP?.geofenceM;
  return (
    <div>
      <div style={{ fontSize: 12, fontWeight: 700, color: "var(--vox-ink-600)", textTransform: "uppercase", letterSpacing: .6, marginBottom: 8 }}>Driver sees</div>
      <div style={{ background: "radial-gradient(400px 220px at 50% -20%, #12161c, #0a0c0f 70%)", border: "1px solid #242a31", borderRadius: 18, padding: 16, color: "#f3f6f9", boxShadow: "0 10px 30px rgba(0,0,0,.18)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 9, marginBottom: 12 }}>
          <span style={{ width: 32, height: 32, borderRadius: "50%", background: `${accent}22`, border: `1px solid ${accent}`, color: accent, display: "grid", placeItems: "center", fontWeight: 800, fontSize: 13 }}>
            {(config.name?.[0] ?? "?").toUpperCase()}
          </span>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>{config.name} · {config.role}</div>
            <div style={{ fontSize: 11, color: "#79828d" }}>{cashEnabled ? "💵 Cash" : "💳 Cashless"} · {LANGS.find(([v]) => v === config.lang)?.[1] ?? config.lang}</div>
          </div>
        </div>
        <div style={{ fontSize: 10.5, color: "#79828d", letterSpacing: .5, marginBottom: 6 }}>VOICE COMMANDS ({enabled.length})</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: 12 }}>
          {enabled.length === 0 && <div style={{ fontSize: 12, color: "#79828d" }}>No commands enabled.</div>}
          {enabled.map((i) => (
            <div key={i.id} style={{ display: "flex", alignItems: "center", gap: 8, background: "#15181d", border: "1px solid #242a31", borderRadius: 8, padding: "7px 9px", fontSize: 12.5 }}>
              <span>{ICON[i.id] ?? "•"}</span><span style={{ fontWeight: 600 }}>{i.label}</span>
            </div>
          ))}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
          {geo && <span style={pill}>🛰 Geofence {geo} m</span>}
          {cashEnabled && config.commands.RECORD_CASH?.maxCash && <span style={pill}>💵 ≤ ₹{config.commands.RECORD_CASH.maxCash}</span>}
          <span style={pill}>🎯 {Math.round(config.confidenceFloor * 100)}% sure</span>
        </div>
      </div>
      <div style={{ fontSize: 12, color: "var(--vox-ink-400)", marginTop: 10, lineHeight: 1.5 }}>
        Same VOX engine, your rules. Changes go live to drivers on <b>Save</b>.
      </div>
    </div>
  );
}
const ICON: Record<string, string> = { ACCEPT_ORDER: "✅", CALL_CUSTOMER: "📞", MARK_PICKED_UP: "🧍", MARK_DELIVERED: "🏁", RECORD_CASH: "💵", EMERGENCY: "🆘" };
const pill: React.CSSProperties = { background: "#0e1116", border: "1px solid #242a31", color: "#9aa4b0", borderRadius: 999, padding: "3px 8px", fontSize: 11, fontWeight: 600 };

function Card({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <div style={{ background: "var(--vox-paper)", border: "1px solid var(--vox-line)", borderRadius: "var(--vox-radius)", padding: 18, marginBottom: 18, boxShadow: "var(--vox-shadow)" }}>
      <div style={{ fontWeight: 700, fontSize: 16 }}>{title}</div>
      {subtitle && <div style={{ fontSize: 13, color: "var(--vox-ink-600)", marginTop: 2, marginBottom: 10 }}>{subtitle}</div>}
      <div style={{ marginTop: subtitle ? 0 : 12 }}>{children}</div>
    </div>
  );
}
function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "8px 0", borderBottom: "1px solid #f3f4f6" }}>
      <div style={{ width: 200, flex: "0 0 auto" }}>
        <div style={{ fontSize: 14, fontWeight: 500 }}>{label}</div>
        {hint && <div style={{ fontSize: 12, color: "var(--vox-ink-400)" }}>{hint}</div>}
      </div>
      <div>{children}</div>
    </div>
  );
}
function Knob({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><div style={{ fontSize: 12, color: "var(--vox-ink-600)", marginBottom: 4 }}>{label}</div><div style={{ display: "flex", alignItems: "center", gap: 6 }}>{children}</div></div>;
}
function Toggle({ on, onChange, accent }: { on: boolean; onChange: (v: boolean) => void; accent: string }) {
  return (
    <button onClick={() => onChange(!on)} aria-label="toggle"
      style={{ width: 46, height: 26, borderRadius: 999, border: "none", cursor: "pointer", background: on ? accent : "#343846", position: "relative", flex: "0 0 auto", transition: "background .15s" }}>
      <span style={{ position: "absolute", top: 3, left: on ? 23 : 3, width: 20, height: 20, borderRadius: "50%", background: "#fff", transition: "left .15s", boxShadow: "0 1px 2px rgba(0,0,0,.2)" }} />
    </button>
  );
}
function Check({ label, checked, onChange, accent }: { label: string; checked: boolean; onChange: (v: boolean) => void; accent: string }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 13, cursor: "pointer", alignSelf: "flex-end" }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ width: 16, height: 16, accentColor: accent }} />
      {label}
    </label>
  );
}

const inp: React.CSSProperties = { border: "1px solid #d1d5db", borderRadius: 8, padding: "7px 10px", fontSize: 14, color: "var(--vox-ink)", background: "var(--vox-canvas)", minWidth: 160 };
const subtle: React.CSSProperties = { fontSize: 13, color: "var(--vox-ink-600)" };
