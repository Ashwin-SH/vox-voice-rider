"use client";

// VoiceState lives here now — VoxBubble is the only surface that renders it, and the
// old VoxButton component was removed.
export type VoiceState = "idle" | "listening" | "processing" | "speaking" | "blocked" | "confirm";

// The embedded VOX control: a small floating mic button (like a chat FAB) that sits
// over the host app, with a compact response card that pops above it. This is the
// "VOX lives on top of your rider app" surface.
const STATES: Record<VoiceState, { label: string; color: string; ring: boolean }> = {
  idle:       { label: "Tap to speak",        color: "var(--accent)", ring: false },
  listening:  { label: "Listening…",        color: "#4C58FF",       ring: true },
  processing: { label: "Thinking…",          color: "#D16E00",       ring: true },
  speaking:   { label: "VOX",                 color: "#05944F",       ring: true },
  blocked:    { label: "Hmm",                 color: "var(--danger)", ring: false },
  confirm:    { label: "Confirm?",            color: "#D16E00",       ring: true },
};

function MicIcon({ color }: { color: string }) {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" fill={color} />
      <path d="M6 11a6 6 0 0 0 12 0" stroke={color} strokeWidth="2" strokeLinecap="round" />
      <path d="M12 17v3M9 20h6" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export default function VoxBubble({
  state,
  onPress,
  feedback,
  disabled,
  speaking,
  handsFree,
}: {
  state: VoiceState;
  onPress?: () => void;
  feedback?: string;
  disabled?: boolean;
  speaking?: boolean;
  handsFree?: boolean; // always-on listening is armed → show "just speak", not "tap"
}) {
  const s = STATES[state];
  const active = s.ring || speaking;
  // When hands-free is armed, idle means "I'm already listening" — not "tap me".
  const label = state === "idle" && handsFree ? "Listening — just speak" : s.label;
  return (
    <div style={{ position: "fixed", right: "max(16px, calc(50vw - 204px))", bottom: 18, zIndex: 60, display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 10, maxWidth: "min(calc(100vw - 32px), 408px)" }}>
      {feedback ? (
        <div style={{ maxWidth: 280, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 16, padding: "10px 14px", boxShadow: "var(--shadow)", animation: "voxrise 160ms ease" }}>
          <div style={{ fontSize: 10, fontWeight: 800, color: s.color, textTransform: "uppercase", letterSpacing: 0.6 }}>{label}</div>
          <div style={{ fontSize: 14, color: "var(--text)", marginTop: 2, lineHeight: 1.35 }}>{feedback}</div>
        </div>
      ) : null}

      <button
        onClick={onPress}
        disabled={disabled}
        aria-label={`VOX voice control — ${label}`}
        style={{
          position: "relative", width: 66, height: 66, borderRadius: "50%", border: "none",
          background: "var(--surface)", boxShadow: "var(--shadow)", cursor: disabled ? "default" : "pointer",
          display: "grid", placeItems: "center",
          outline: `3px solid ${s.color}`, outlineOffset: -3,
          animation: state === "listening" ? "voxpulse 1.1s ease-in-out infinite" : "none",
        }}
      >
        {active && (
          <>
            <span style={{ position: "absolute", inset: 0, borderRadius: "50%", border: `2px solid ${s.color}`, animation: "voxring 1.4s ease-out infinite" }} />
            <span style={{ position: "absolute", inset: 0, borderRadius: "50%", border: `2px solid ${s.color}`, animation: "voxring 1.4s ease-out infinite 0.5s" }} />
          </>
        )}
        <MicIcon color={s.color} />
      </button>
    </div>
  );
}
