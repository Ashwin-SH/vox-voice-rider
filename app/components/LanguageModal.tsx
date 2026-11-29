"use client";

// A one-time, skippable prompt: which language does the rider want to speak? Picking
// one sets the starting language; skipping defaults to English. Either way VOX still
// auto-switches to whatever language it actually hears, per utterance.
const LANGS: { code: string; label: string; native: string }[] = [
  { code: "en-IN", label: "English", native: "English" },
  { code: "hi-IN", label: "Hindi", native: "हिंदी" },
  { code: "kn-IN", label: "Kannada", native: "ಕನ್ನಡ" },
  { code: "ta-IN", label: "Tamil", native: "தமிழ்" },
  { code: "te-IN", label: "Telugu", native: "తెలుగు" },
];

export default function LanguageModal({ onPick }: { onPick: (lang: string, locked: boolean) => void }) {
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 80, display: "grid", placeItems: "center", background: "rgba(20,23,26,0.45)", padding: 20 }}>
      <div role="dialog" aria-modal="true" aria-label="Choose your language" style={{ width: "100%", maxWidth: 360, background: "var(--surface)", borderRadius: 20, padding: 22, boxShadow: "var(--shadow)", animation: "voxrise 220ms ease" }}>
        <div style={{ fontSize: 20, fontWeight: 800, marginBottom: 4 }}>Which language do you speak?</div>
        <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 18 }}>
          VOX replies in your language — and understands any of them, even mixed. You can just skip and speak.
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {LANGS.map((l) => (
            <button
              key={l.code}
              onClick={() => onPick(l.code, true)}
              style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", borderRadius: 14, border: "1px solid var(--border)", background: "var(--surface-2)", cursor: "pointer", fontSize: 16, fontWeight: 700, color: "var(--text)" }}
            >
              <span>{l.native}</span>
              <span style={{ fontSize: 12, color: "var(--muted)", fontWeight: 600 }}>{l.label}</span>
            </button>
          ))}
        </div>
        <button
          onClick={() => onPick("en-IN", false)}
          style={{ width: "100%", marginTop: 14, padding: "12px", borderRadius: 14, border: "none", background: "transparent", color: "var(--muted)", fontSize: 14, fontWeight: 600, cursor: "pointer" }}
        >
          Skip — English, or auto-match what I speak
        </button>
      </div>
    </div>
  );
}
