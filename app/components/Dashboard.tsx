"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Order, OrderStatus, GeoPoint } from "@/lib/types";
import { CONFIDENCE_FLOOR, CLIENT_INTENTS, type Decision, type IntentType } from "@/lib/intents";
import { isTerseConfirm } from "@/lib/interpret";
import { type VoiceState } from "./VoxBubble";
import VoxBubble from "./VoxBubble";
import Landing from "./Landing";
import DecisionPanel, { type Metrics, type TraceEntry } from "./DecisionPanel";
import RideMap from "./RideMap";
import RequestCard from "./RequestCard";
import DevPanel from "./DevPanel";
import { useVoice } from "./useVoice";
import { useLiveListen } from "./useLiveListen";
import { useLiveListenVad } from "./useLiveListenVad";
import { useRideSim } from "./useRideSim";
import { PLATFORMS, PLATFORM_IDS, type PlatformId } from "./platforms";
import { Card, Button, Stat, cn } from "./ui";
import { Mic, ShieldAlert, AlertTriangle, X } from "lucide-react";

const PLATFORM_KEY = "vox.platform";

// Lifecycle stepper for the active ride.
const STEPS: { key: string; label: string }[] = [
  { key: "ACCEPTED", label: "Accepted" },
  { key: "NAVIGATING", label: "To pickup" },
  { key: "PICKED_UP", label: "Picked up" },
  { key: "NAVIGATING_DROP", label: "To drop" },
  { key: "DELIVERED", label: "Delivered" },
  { key: "PAID", label: "Paid" },
];
function stepIndex(status: OrderStatus | null): number {
  if (!status) return -1;
  const norm = status === "NAVIGATING_PICKUP" ? "NAVIGATING" : status;
  return STEPS.findIndex((s) => s.key === norm);
}

// Rough screen-tap cost each action would take in a normal rider app (for the
// "taps saved" counter in the judge panel).
const TAP_COST: Record<string, number> = {
  ACCEPT_ORDER: 2, REJECT_ORDER: 1, START_NAVIGATION: 2, MARK_PICKED_UP: 2, CALL_CUSTOMER: 3,
  MARK_DELIVERED: 2, RECORD_CASH: 4, NEXT_ORDER: 1, REPORT_HAZARD: 3, EMERGENCY: 3,
};

// A short incoming-request chime (WebAudio, no asset). Best-effort; respects autoplay.
function playChime() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    [880, 1320].forEach((f, idx) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f;
      const t = now + idx * 0.16;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.32);
    });
    setTimeout(() => ctx.close().catch(() => {}), 800);
  } catch {
    /* ignore */
  }
}

// A soft descending tone when a request times out (distinct from the arrival chime).
function playExpiry() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(440, now);
    o.frequency.exponentialRampToValueAtTime(180, now + 0.3);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.14, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
    o.connect(g);
    g.connect(ctx.destination);
    o.start(now);
    o.stop(now + 0.35);
    setTimeout(() => ctx.close().catch(() => {}), 700);
  } catch {
    /* ignore */
  }
}

interface Props {
  hasGemini: boolean;
  hasSarvam: boolean;
  hasGroq: boolean;
  voiceProvider: string;
}

export default function Dashboard({ hasGemini, hasSarvam, hasGroq }: Props) {
  // Any server-side STT (Groq's free Whisper OR Sarvam) lets us run the recording /
  // VAD pipeline through /api/stt. TTS stays Sarvam-only (hasSarvam), falling back to
  // the browser voice otherwise. So dropping a dead Sarvam key keeps hands-free working.
  const hasServerStt = hasSarvam || hasGroq;
  const [order, setOrder] = useState<Order | null>(null);
  const [voice, setVoice] = useState<VoiceState>("idle");
  const [feedback, setFeedback] = useState<string>("Go online to start receiving rides.");
  const [connected, setConnected] = useState(true);
  const [pendingConfirm, setPendingConfirm] = useState<{ intent: IntentType; amount: number; orderId?: string } | null>(null);
  const [trace, setTrace] = useState<TraceEntry[]>([]);
  const [panelOpen, setPanelOpen] = useState(false);
  const [voiceLang, setVoiceLang] = useState("en-IN");
  const [safety, setSafety] = useState<{ type: "EMERGENCY" | "HAZARD" } | null>(null);
  const [justPaid, setJustPaid] = useState<Order | null>(null); // briefly held completed ride
  const [simStt, setSimStt] = useState(false); // armed: next voice capture fails
  const [simNet, setSimNet] = useState(false); // armed: next engine call fails
  const sttFailRef = useRef(false);
  const netFailRef = useRef(false);
  const clarifyThrottleRef = useRef(0); // last time hands-free said "I didn't catch that" — throttles so background chatter can't nag-loop
  const [platform, setPlatform] = useState<PlatformId>("rapido");
  const [handsFree, setHandsFree] = useState(true); // always-on listening while online (no tap, no wake word)
  const [sttSupported, setSttSupported] = useState(false); // browser SpeechRecognition available (fallback path)
  const [mediaCapable, setMediaCapable] = useState(false); // getUserMedia + AudioContext (our VAD pipeline)
  const [langPicked, setLangPicked] = useState(false); // false on SSR → the landing role-picker is the FIRST paint, so the driver screen never flashes first on a scan
  const [landingStep, setLandingStep] = useState<"lang" | "role">("lang"); // which Landing step to open on
  const [liveStatus, setLiveStatus] = useState<"listening" | "error" | "stopped" | null>(null); // real hands-free mic state
  const [vadDisabled, setVadDisabled] = useState(false); // our noise pipeline hit a fatal → revert to browser STT for the session
  const [vadOptIn, setVadOptIn] = useState(false); // ?vad=1 opts into the noise-robust VAD→Groq pipeline; default off (proven browser path)
  const micLevelRef = useRef(0); // live mic energy 0..1 for the bubble glow (ref: no re-render storm)

  const speech = useVoice();
  const busyRef = useRef(false);
  const voiceActiveRef = useRef(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const paidTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wakeStopRef = useRef<() => void>(() => {});
  const voiceLangRef = useRef(voiceLang);
  voiceLangRef.current = voiceLang;
  const replyLangRef = useRef("en-IN");
  const langLockedRef = useRef(false); // true when the rider explicitly picked a language (vs. skip/auto)
  const voiceRef = useRef<VoiceState>(voice);
  voiceRef.current = voice;
  const [speaking, setSpeaking] = useState(false); // true while VOX is talking (any line) — pauses listening
  const speakingRef = useRef(false); // SYNCHRONOUS mirror of `speaking` — the hard half-duplex guard (React state is too slow)
  const speakSeq = useRef(0); // tags each utterance so a cut earlier one can't clear a later one's state
  const speakSafety = useRef<ReturnType<typeof setTimeout> | null>(null);
  const convoRef = useRef<{ role: string; text: string }[]>([]); // short conversation memory, sent to the model for context
  const traceId = useRef(0);

  // The in-flight ride (an AVAILABLE order is an offer, owned by the sim; a PAID
  // order is finished) — this is what the cockpit treats as the active ride.
  const activeOrder = order && order.status !== "AVAILABLE" && order.status !== "PAID" ? order : null;

  const pushTrace = useCallback((e: Omit<TraceEntry, "id" | "at">) => {
    setTrace((t) => [...t, { ...e, id: traceId.current++, at: Date.now() }].slice(-60));
  }, []);

  // Speak a system line (offer read-out, arrival cue) in the rider's language. While
  // it plays we mark VOX "speaking" (only if it was idle) so the wake word pauses and
  // doesn't mis-hear VOX's own voice as a command — which otherwise produced a stray
  // "I didn't catch that" on top of the announcement. Auto-clears after an estimate.
  // Speak a line and HOLD the `speaking` flag until it actually finishes (both
  // speak/speakSarvam resolve on real end), so the wake word stays paused for the
  // whole utterance — not a length estimate. Each call is sequence-tagged: a newer
  // utterance (which cuts the older via stopSpeaking) owns the flag, so the cut
  // older one can't clear it early. Used for BOTH system cues and spoken replies.
  const say = useCallback(
    (text: string, lang?: string): Promise<void> => {
      if (!text) return Promise.resolve();
      convoRef.current = [...convoRef.current, { role: "vox", text: text.slice(0, 140) }].slice(-10);
      const l = lang ?? replyLangRef.current;
      const seq = ++speakSeq.current;
      speakingRef.current = true; // synchronous: true BEFORE any audio can reach the mic
      setSpeaking(true);
      wakeStopRef.current(); // release the mic in this same tick — the recogniser must never hear VOX itself
      if (speakSafety.current) clearTimeout(speakSafety.current);
      speakSafety.current = setTimeout(() => { if (speakSeq.current === seq) { speakingRef.current = false; setSpeaking(false); } }, 15000);
      const done = () => {
        if (speakSeq.current !== seq) return; // a newer utterance now owns the flag
        if (speakSafety.current) clearTimeout(speakSafety.current);
        // Brief cooldown before the mic re-arms, so VOX's own tail/echo through the
        // speakers isn't captured as the rider's next command. Keep the SYNCHRONOUS
        // guard (speakingRef) armed through that whole window — clear it together with
        // the `speaking` state, not early, or handleAmbient is unguarded for exactly
        // the cooldown it exists to cover.
        setTimeout(() => { if (speakSeq.current === seq) { speakingRef.current = false; setSpeaking(false); } }, 300);
      };
      const p = hasSarvam ? speech.speakSarvam(text, l) : speech.speak(text, voiceLangRef.current);
      void p.then(done);
      return p;
    },
    [hasSarvam, speech]
  );

  // System cue (offer read-out, arrival). Skip while the rider is mid-interaction so
  // VOX doesn't talk over an open mic.
  const announce = useCallback(
    (text: string): Promise<void> => {
      const interacting =
        voiceRef.current === "listening" || voiceRef.current === "processing";
      if (interacting) return Promise.resolve();
      return say(text); // resolves when the read-out finishes — the sim waits for this before starting the timer
    },
    [say]
  );

  const plat = PLATFORMS[platform];
  const sim = useRideSim({
    activeOrder,
    kind: plat.kind,
    onOffer: (o) => {
      playChime();
      setFeedback(`${plat.requestLabel} · ${o.pickup_name} → ${o.drop_name}`);
      const verb = plat.kind === "food" ? `Pick up from ${o.pickup_name}. Deliver to ${o.drop_name}.` : `Pickup ${o.pickup_name}. Drop ${o.drop_name}.`;
      return announce(`${plat.requestLabel}. ${verb} ${o.distance_km} kilometres. You earn ${o.earnings} rupees. Say accept or reject.`);
    },
    onArrive: (where, o) => {
      if (where === "pickup") {
        setFeedback(`Arrived · ${o.pickup_name}`);
        announce(`You've reached ${o.pickup_name}. Say pickup done when you have ${plat.kind === "food" ? "the order" : "the passenger"}.`);
      } else {
        setFeedback(`Arrived · ${o.drop_name}`);
        announce(`You've reached ${o.drop_name}. Say ${plat.kind === "food" ? "delivered" : "dropped"} to complete.`);
      }
    },
    onExpire: () => {
      playExpiry();
      setFeedback("Request expired — looking for the next one.");
    },
  });
  const simRef = useRef(sim);
  simRef.current = sim;

  // Restore platform skin + detect wake support after mount (no hydration mismatch).
  useEffect(() => {
    try {
      const saved = localStorage.getItem(PLATFORM_KEY);
      if (saved === "rapido" || saved === "zomato") setPlatform(saved);
    } catch {
      /* ignore */
    }
    setSttSupported("SpeechRecognition" in window || "webkitSpeechRecognition" in window);
    setMediaCapable(
      !!navigator.mediaDevices?.getUserMedia && ("AudioContext" in window || "webkitAudioContext" in window)
    );
    try {
      // Opt into the noise-robust VAD→Groq pipeline only when the URL asks for it.
      setVadOptIn(new URLSearchParams(window.location.search).get("vad") === "1");
    } catch {
      /* ignore */
    }
    try {
      if (localStorage.getItem("vox.handsFree") === "0") setHandsFree(false);
    } catch {
      /* ignore */
    }
    try {
      const savedLang = localStorage.getItem("vox.lang");
      if (savedLang) {
        setVoiceLang(savedLang);
        replyLangRef.current = savedLang;
        langLockedRef.current = localStorage.getItem("vox.langLocked") === "1";
        setLandingStep("role"); // language known → open the front door on role selection
      }
      // Always show the landing front door on open so the user can pick a role
      // (Driver / Customer / Admin) every time, not just on the first visit.
      setLangPicked(false);
    } catch {
      /* ignore */
    }
  }, []);

  // Persist the hands-free preference across reloads.
  useEffect(() => {
    try {
      localStorage.setItem("vox.handsFree", handsFree ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [handsFree]);

  const handlePickLang = useCallback((lang: string, locked: boolean) => {
    setVoiceLang(lang);
    replyLangRef.current = lang;
    langLockedRef.current = locked;
    setLangPicked(true);
    try {
      localStorage.setItem("vox.lang", lang);
      localStorage.setItem("vox.langLocked", locked ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, []);

  // Apply platform brand colours as CSS variables + persist.
  useEffect(() => {
    const p = PLATFORMS[platform];
    const root = document.documentElement.style;
    root.setProperty("--accent", p.accent);
    root.setProperty("--accent-dim", p.accentDim);
    root.setProperty("--on-accent", p.onAccent);
    root.setProperty("--glow", p.glow);
    try {
      localStorage.setItem(PLATFORM_KEY, platform);
    } catch {
      /* ignore */
    }
  }, [platform]);

  // Fresh start for a NEW visitor; recover in-flight only on a same-session reload.
  // The ride state lives in the (shared, hosted) database, so without this every new
  // visitor — even in incognito — would inherit the previous session's leftover ride.
  // A new browser session (new tab / incognito / new person) resets to the clean,
  // deterministic demo; a reload within the same session keeps your ride in progress.
  useEffect(() => {
    let sameSession = false;
    try {
      sameSession = !!sessionStorage.getItem("vox.session");
      sessionStorage.setItem("vox.session", "1");
    } catch {
      /* private mode / storage blocked → treat as a new session (reset) */
    }
    if (!sameSession) {
      void simRef.current.reset(); // new visitor → clean deterministic demo
      return;
    }
    fetch("/api/orders/current", { cache: "no-store" }) // same-session reload → recover the ride
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const o = d?.order as Order | undefined;
        if (o && o.status !== "AVAILABLE" && o.status !== "PAID") setOrder(o);
      })
      .catch(() => {});
  }, []);

  // Connectivity dot (browser flag + periodic health ping).
  useEffect(() => {
    const set = () => setConnected(navigator.onLine);
    set();
    window.addEventListener("online", set);
    window.addEventListener("offline", set);
    const id = setInterval(async () => {
      try {
        const r = await fetch("/api/health?strict=1", { cache: "no-store" });
        setConnected(r.ok);
      } catch {
        setConnected(false);
      }
    }, 30000);
    return () => {
      window.removeEventListener("online", set);
      window.removeEventListener("offline", set);
      clearInterval(id);
    };
  }, []);

  useEffect(() => () => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
    if (paidTimer.current) clearTimeout(paidTimer.current);
    if (speakSafety.current) clearTimeout(speakSafety.current);
  }, []);

  // A hazard report is transient; an emergency stays until the rider dismisses it.
  useEffect(() => {
    if (safety?.type !== "HAZARD") return;
    const id = setTimeout(() => setSafety(null), 6000);
    return () => clearTimeout(id);
  }, [safety]);

  const flash = (state: VoiceState, ms: number) => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
    setVoice(state);
    resetTimer.current = setTimeout(() => setVoice("idle"), ms);
  };

  // Run one intent through the real engine (/api/intent). Targets a specific order
  // and sends the rider's CURRENT simulated GPS, so the geofence is genuinely checked.
  const send = useCallback(
    async (
      intent: IntentType,
      kind?: "geo" | "cash",
      opts?: { amount?: number; confirmed?: boolean; confidence?: number; transcript?: string; orderId?: string; source?: TraceEntry["source"]; language?: string }
    ): Promise<{ validation?: string; feedback?: string } | undefined> => {
      if (busyRef.current) return undefined;
      busyRef.current = true;
      if (resetTimer.current) clearTimeout(resetTimer.current);
      setVoice("processing");
      const body: Record<string, unknown> = { intent };
      if (opts?.orderId) body.orderId = opts.orderId;
      if (typeof opts?.confidence === "number") body.confidence = opts.confidence;
      if (opts?.transcript) body.transcript = opts.transcript;
      if (opts?.language) body.language = opts.language;
      // Real simulated GPS for the geofence check.
      if (kind === "geo") {
        const r = simRef.current.rider;
        body.riderLat = r.lat;
        body.riderLng = r.lng;
      }
      if (kind === "cash") {
        // Default to THIS ride's fare (the in-flight order), not the last `order`
        // state which can lag a step behind. The engine still validates it.
        body.amount = opts?.amount ?? activeOrder?.cod_amount ?? order?.cod_amount ?? 0;
        if (opts?.confirmed) body.confirmed = true;
      }
      try {
        // Simulated network failure (dev): fail BEFORE the fetch, so no state is
        // touched — the ride is provably unchanged. Recovers on the next attempt.
        if (netFailRef.current) {
          netFailRef.current = false;
          setSimNet(false);
          pushTrace({ source: opts?.source ?? "voice", transcript: opts?.transcript, intent,
            decision: { intent, orderId: opts?.orderId ?? null, statusBefore: activeOrder?.status ?? null, statusAfter: null, validation: "NOOP", action: "NETWORK_ERROR", feedback: "Network error — ride unchanged." } as Decision });
          setFeedback("Network error — ride unchanged. Try again.");
          flash("blocked", 1800);
          return { feedback: "Network error — ride unchanged. Try again." };
        }
        const r = await fetch("/api/intent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const d = await r.json();
        if (!r.ok) {
          setFeedback(d.error ?? "Something went wrong.");
          flash("blocked", 1800);
          return { feedback: d.error ?? "Something went wrong." };
        }
        const dec = d.decision as Decision | undefined;
        pushTrace({ source: opts?.source ?? "voice", transcript: opts?.transcript, intent, language: dec?.language ?? opts?.language, confidence: dec?.confidence, decision: dec, latencyMs: typeof d.latencyMs === "number" ? d.latencyMs : undefined });
        setFeedback(dec?.feedback ?? "");
        if (dec?.validation === "CONFIRM_REQUIRED") {
          // Use the ENGINE's amount (what it actually validated this order against) —
          // it's authoritative and per-order, so the chip/read-back never drift to a
          // stale fare. Fall back to the in-flight ride's fare only if absent.
          setPendingConfirm({
            intent,
            amount: typeof dec.amount === "number" ? dec.amount : activeOrder?.cod_amount ?? order?.cod_amount ?? 0,
            orderId: opts?.orderId ?? activeOrder?.id,
          });
          if (resetTimer.current) clearTimeout(resetTimer.current);
          setVoice("confirm");
          return { validation: "CONFIRM_REQUIRED", feedback: dec?.feedback };
        }
        setPendingConfirm(null);
        // A PAID order is already excluded from activeOrder, so the cockpit returns
        // to "searching" and the sim banks earnings + brings the next ride. We keep
        // `order` as-is until the next accept overwrites it (never shown while PAID).
        const newOrder = (d.order as Order | null) ?? null;
        setOrder(newOrder);
        // The engine's MARK_DELIVERED asks "Did you collect the cash?" but returns
        // PASSED (not CONFIRM_REQUIRED), so arm the cash read-back here. Without it a
        // plain "yes" has no pending confirm to answer and reads as an unknown command —
        // the rider would be stuck unless they first said "cash received". Now a spoken
        // "yes" or a tap on "Yes" records the fare directly.
        if (
          dec?.validation === "PASSED" &&
          dec.action === "MARK_DELIVERED" &&
          newOrder?.status === "DELIVERED" &&
          typeof newOrder.cod_amount === "number" &&
          newOrder.cod_amount > 0
        ) {
          setPendingConfirm({ intent: "RECORD_CASH", amount: newOrder.cod_amount, orderId: newOrder.id });
        }
        // Hold the finished ride briefly so the judge sees the journey complete
        // (the "Paid" step lights up) before it returns to searching.
        if (newOrder?.status === "PAID") {
          setJustPaid(newOrder);
          if (paidTimer.current) clearTimeout(paidTimer.current);
          paidTimer.current = setTimeout(() => setJustPaid(null), 3600);
        }
        if (dec?.sideEffect?.type === "CALL" && dec.sideEffect.value) {
          window.location.href = `tel:${String(dec.sideEffect.value).replace(/[^+\d]/g, "")}`;
        }
        // Surface a distinct safety state (clearly simulated) for SOS / hazard.
        if (dec?.sideEffect?.type === "EMERGENCY") setSafety({ type: "EMERGENCY" });
        else if (dec?.sideEffect?.type === "HAZARD") setSafety({ type: "HAZARD" });
        flash(dec?.validation === "BLOCKED" ? "blocked" : "speaking", 1700);
        return { validation: dec?.validation, feedback: dec?.feedback };
      } catch {
        setFeedback("Network error — try again.");
        flash("blocked", 1800);
        return { feedback: "Network error — try again." };
      } finally {
        busyRef.current = false;
      }
    },
    [order, activeOrder, pushTrace]
  );

  const confirmCash = useCallback(async () => {
    if (!pendingConfirm) return undefined;
    const p = pendingConfirm;
    setPendingConfirm(null);
    return send(p.intent, "cash", { amount: p.amount, confirmed: true, orderId: p.orderId });
  }, [pendingConfirm, send]);

  const cancelConfirm = useCallback(() => {
    setPendingConfirm(null);
    // "No" means the amount was wrong — don't just drop it; re-ask so the rider can
    // say the right figure. The delivery stays complete; only the cash is unrecorded.
    setFeedback("Okay — tell me the correct amount collected.");
    setVoice("idle");
  }, []);

  // A manual chip / button → same engine path as voice (never a bypass).
  const runCommand = useCallback(
    (intent: IntentType, kind?: "geo" | "cash") => {
      void send(intent, kind, { orderId: activeOrder?.id, source: "manual" });
    },
    [send, activeOrder]
  );

  // Accept / reject buttons mirror the voice path: await the engine BEFORE advancing
  // the offer, so a reject always lands an audit row (never a silent local drop).
  const acceptOffer = useCallback(() => {
    const o = simRef.current.offer;
    if (o) void send("ACCEPT_ORDER", undefined, { orderId: o.id, source: "manual" });
  }, [send]);
  const rejectOffer = useCallback(async () => {
    const o = simRef.current.offer;
    if (!o) return;
    const res = await send("REJECT_ORDER", undefined, { orderId: o.id, source: "manual" });
    // Only drop the offer if the engine actually logged the decline (not a net-fail noop).
    if (res?.validation === "PASSED") simRef.current.rejectOffer();
  }, [send]);

  // The shared tail of every voice interaction: interpret the transcript → route it
  // (client answer, offer accept/reject, or the engine) → speak back. Factored out
  // so BOTH real speech and an injected test utterance go through the exact same path.
  const processUtterance = useCallback(
    async (transcript: string, confidence: number, language: string | undefined, meta?: { ambient?: boolean }) => {
      const ambient = meta?.ambient ?? false; // hands-free capture: stay silent on non-commands (never nag ambient speech)
      // If the rider explicitly picked a language, ALWAYS reply in it (never let a
      // per-utterance auto-detect override their choice). Only when they skipped the
      // modal (auto mode) do we follow the detected language.
      const replyLang = langLockedRef.current ? replyLangRef.current : language ?? replyLangRef.current;
      if (language && !langLockedRef.current) replyLangRef.current = language;
      const sp = (t: string) => say(t, replyLang); // holds the speaking flag until the reply actually ends

      if (!transcript.trim()) {
        // Empty capture = silence / false trigger. Go quiet — never SPEAK a nag.
        if (!ambient) setFeedback("Didn't catch that — tap VOX to try again.");
        setVoice("idle");
        return;
      }
      setVoice("processing");
      setFeedback(`“${transcript}”`);

      let r: { intent?: string; amount?: number; isYes?: boolean; isNo?: boolean; keyword?: boolean; isDefer?: boolean };
      // Record the rider's line in order BEFORE the model round-trip: a VOX line that
      // fires during the ~1.5s call would otherwise land in history ahead of the
      // utterance that preceded it. Send the pre-push snapshot so the current line
      // isn't also duplicated into its own history.
      const history = convoRef.current.slice(-6);
      convoRef.current = [...convoRef.current, { role: "rider", text: transcript.slice(0, 140) }].slice(-10);
      try {
        const resp = await fetch("/api/interpret", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ transcript, awaitingConfirm: !!pendingConfirm, status: activeOrder?.status, history }),
        });
        r = await resp.json();
      } catch {
        if (ambient) { setVoice("idle"); return; } // ambient: fail quietly, keep listening
        setFeedback("Couldn't understand — try again.");
        void sp("Say that again, please.");
        flash("blocked", 1600);
        return;
      }

      // A deterministic command keyword in the phrase is trusted even when STT
      // confidence is low — a rider saying "pickup done" amid two people talking
      // nearby must still fire. Treat it as certain so neither the gate below nor the
      // engine's own floor rejects it. (Non-keyword intents keep the raw confidence.)
      const effConf = r.keyword === true ? 1 : confidence;

      // "Not yet / still waiting / hold on" → the rider wants VOX to WAIT, not act.
      // Stay on the current step, acknowledge once, KEEP any pending read-back alive,
      // then go quiet. This is what makes the flow conversational instead of a form.
      if (r.isDefer) {
        const st = activeOrder?.status;
        const msg = pendingConfirm
          ? "Okay — say yes once you've collected the cash."
          : st === "ACCEPTED" || st === "NAVIGATING_PICKUP"
            ? "Okay, I'll wait. Say “picked up” when you have the parcel."
            : st === "PICKED_UP" || st === "NAVIGATING_DROP"
              ? "Okay. Say “delivered” when you've handed it over."
              : st === "DELIVERED"
                ? "No problem. Say “cash received” or “yes” once the customer pays."
                : "Okay, I'll wait — just tell me when you're ready.";
        setFeedback(msg);
        if (!ambient) void sp(msg);
        setVoice(pendingConfirm ? "confirm" : "idle"); // keep the read-back armed
        return;
      }

      // Answering a cash read-back.
      if (pendingConfirm) {
        if (r.isNo) {
          cancelConfirm();
          void sp("Okay. Please tell me the correct amount collected.");
          return;
        }
        if (r.isYes) {
          // Hands-free, the mic stays open through the read-back. The model already
          // classed this as a yes (any script); requiring it to be TERSE (≤2 words)
          // is what makes it deliberate — a yes buried in chatter to the customer
          // ("haan theek hai" / "हाँ ठीक है") is rejected. A tap always counts.
          if (ambient && !isTerseConfirm(transcript)) {
            setFeedback("Say just “yes” to confirm."); // visual-only: never talks over
            setVoice("confirm");
            return;
          }
          const res = await confirmCash();
          void sp(res?.feedback ?? "Recorded.");
          return;
        }
        setFeedback("Please say yes or no to confirm.");
        if (!ambient) void sp("Please say yes or no to confirm."); // ambient: don't nag; stay open for yes/no
        setVoice("confirm");
        return;
      }

      // A clear "no" outside a read-back, read in context:
      //  • a request on offer  → decline it ("no" / "no thanks" to a ride is a reject)
      //  • just delivered      → the rider hasn't collected cash yet → wait for it
      //  • anything else        → acknowledge and stay put (never advance on a "no")
      if (r.isNo) {
        const off = simRef.current.offer;
        if (off) {
          const res = await send("REJECT_ORDER", undefined, { orderId: off.id, confidence: effConf, transcript, language });
          if (res?.validation === "PASSED") simRef.current.rejectOffer();
          void sp(res?.feedback ?? "Request declined. Finding your next ride.");
          return;
        }
        if (activeOrder?.status === "DELIVERED") {
          setFeedback("No problem. Say “cash received” or “yes” once the customer pays.");
          if (!ambient) void sp("No problem. Say cash received once the customer pays.");
          setVoice("idle");
          return;
        }
        setFeedback("Okay.");
        if (!ambient) void sp("Okay.");
        setVoice("idle");
        return;
      }

      // Low confidence or genuinely unclear → ask again, never act. Logged to the
      // trace as a real NOOP/CLARIFY decision (this is the misheard-recovery proof).
      if (!r.intent || r.intent === "UNKNOWN" || effConf < CONFIDENCE_FLOOR) {
        // Hands-free hears everything — a rider talking to a customer, a horn, the
        // radio. We DO want it to recover audibly from a misheard command ("I didn't
        // catch that"), but not nag on every scrap of background speech. So for ambient
        // capture we clarify only when the capture looks like a deliberate phrase
        // (≥2 words, not a cough or VOX's own tail) AND we haven't just clarified —
        // one clarify per cooldown. Pure noise / rapid chatter still stays silent.
        if (ambient) {
          const CLARIFY_COOLDOWN_MS = 6000;
          const words = transcript.trim().split(/\s+/).filter(Boolean).length;
          const now = Date.now();
          if (words < 2 || now - clarifyThrottleRef.current < CLARIFY_COOLDOWN_MS) {
            setVoice("idle");
            return;
          }
          clarifyThrottleRef.current = now;
        }
        const intent = (r.intent as IntentType) || "UNKNOWN";
        pushTrace({
          source: "voice", transcript, intent, language, confidence,
          decision: { intent, language, confidence, orderId: activeOrder?.id ?? null, statusBefore: activeOrder?.status ?? null, statusAfter: null, validation: "NOOP", action: "CLARIFY", feedback: "I didn't catch that — say it again." },
        });
        setFeedback("I didn't catch that — say it again.");
        void sp("I didn't catch that. Please say it again.");
        flash("blocked", 1600);
        return;
      }

      const intent = r.intent as IntentType;
      const s = simRef.current;

      // Client-handled intents (no engine state change).
      if (CLIENT_INTENTS.has(intent)) {
        let answer = "";
        if (intent === "GO_ONLINE") {
          if (!s.online) {
            s.goOnline();
            answer = "You're online. Looking for ride requests.";
          } else {
            answer = "You're already online.";
          }
        } else if (intent === "QUERY_EARNINGS") {
          answer = `You've earned ${s.earnings} rupees across ${s.rides} ${s.rides === 1 ? "ride" : "rides"} today.`;
        } else if (intent === "QUERY_DISTANCE") {
          answer =
            s.distanceToTargetM != null
              ? `The ${s.navTarget === "pickup" ? "pickup" : "drop"} is ${(s.distanceToTargetM / 1000).toFixed(1)} kilometres away${s.etaMin ? `, about ${s.etaMin} minutes` : ""}.`
              : "There's no active navigation right now.";
        } else if (intent === "CANCEL_RIDE") {
          if (s.offer) {
            s.rejectOffer();
            answer = "Request cancelled. Finding your next ride.";
          } else if (activeOrder) {
            answer = "You're mid-ride — finish or report an issue; I won't cancel it.";
          } else {
            answer = "There's nothing to cancel.";
          }
        }
        setFeedback(answer);
        pushTrace({ source: "voice", transcript, intent, language, answer });
        void sp(answer);
        flash("speaking", 1600);
        return;
      }

      // Accept / reject the current request (targets the offered order).
      if (intent === "ACCEPT_ORDER") {
        if (!s.offer) {
          setFeedback("There's no ride request to accept.");
          void sp("There's no ride request right now.");
          flash("blocked", 1500);
          return;
        }
        const res = await send("ACCEPT_ORDER", undefined, { orderId: s.offer.id, confidence: effConf, transcript, language });
        void sp(res?.feedback ?? "");
        return;
      }
      if (intent === "REJECT_ORDER") {
        if (!s.offer) {
          setFeedback("There's no request to reject.");
          void sp("There's no ride request right now.");
          flash("blocked", 1500);
          return;
        }
        const res = await send("REJECT_ORDER", undefined, { orderId: s.offer.id, confidence: effConf, transcript, language });
        if (res?.validation === "PASSED") s.rejectOffer(); // keep the offer if the engine didn't log it
        void sp(res?.feedback ?? "Finding your next ride.");
        return;
      }

      // Everything else runs against the active ride through the engine.
      const kind = intent === "MARK_DELIVERED" || intent === "MARK_PICKED_UP" ? "geo" : intent === "RECORD_CASH" ? "cash" : undefined;
      const opts: { amount?: number; confidence?: number; transcript?: string; orderId?: string; language?: string } = {
        confidence: effConf, transcript, orderId: activeOrder?.id, language,
      };
      if (intent === "RECORD_CASH" && typeof r.amount === "number") opts.amount = r.amount;
      const res = await send(intent, kind, opts);
      void sp(res?.feedback ?? "");
    },
    [hasSarvam, speech, pendingConfirm, activeOrder, send, confirmCash, cancelConfirm, pushTrace, say]
  );

  // Push-to-talk (and wake): listen on the mic, then run the shared pipeline.
  const handleVoice = useCallback(async () => {
    if (voice === "listening") {
      if (hasServerStt) speech.stopRecording();
      return;
    }
    if (voice === "processing" || busyRef.current || voiceActiveRef.current) return;
    if (!hasServerStt && !speech.isSupported) {
      setFeedback("Voice isn't available in this browser — use the controls below.");
      flash("blocked", 1800);
      return;
    }
    voiceActiveRef.current = true;
    speech.stopSpeaking(); // cut any in-progress announcement so it doesn't overlap
    speakSeq.current++; // invalidate any pending clear from the line we just cut
    speakingRef.current = false;
    setSpeaking(false);
    if (speakSafety.current) clearTimeout(speakSafety.current);
    try {
      // Simulated STT failure (dev): the capture "fails" — recover via retry/manual.
      if (sttFailRef.current) {
        sttFailRef.current = false;
        setSimStt(false);
        setFeedback("Couldn't hear you (simulated) — tap VOX to retry, or use manual controls.");
        void say("I couldn't hear you. Please try again.");
        flash("blocked", 1700);
        return;
      }
      let heard: { transcript: string; confidence: number; language?: string };
      try {
        wakeStopRef.current();
        setVoice("listening");
        // Default to the browser recogniser (reliable) in the chosen language; the
        // interpret pipeline's LLM handles any script a non-Latin language returns.
        // Server STT (Groq) is used only when the noise pipeline is opted in (?vad=1)
        // or when this browser has no speech engine at all.
        const useServerTap = (vadOptIn && hasServerStt) || !sttSupported;
        heard = useServerTap ? await speech.listenSarvam() : await speech.listen(voiceLang);
      } catch {
        setFeedback("Didn't hear anything — tap VOX and speak.");
        setVoice("idle");
        return;
      }
      await processUtterance(heard.transcript, heard.confidence, heard.language);
    } finally {
      voiceActiveRef.current = false;
    }
  }, [voice, hasServerStt, sttSupported, vadOptIn, speech, voiceLang, processUtterance, say]);

  // Hands-free: a final utterance from the always-on recogniser. We already have the
  // text (no mic to open, no record window), so route it straight through the shared
  // pipeline, marked ambient so non-commands stay silent. Guarded so it never races a
  // tap capture, and it barges in over any reply VOX is mid-way through speaking.
  const handleAmbient = useCallback(
    (transcript: string, confidence: number, language: string | undefined) => {
      // HARD half-duplex guard: if VOX is speaking, this capture is VOX's own voice
      // leaking into the mic — drop it, never act on it. The recogniser is also torn
      // down while speaking; this is the belt-and-braces that makes self-capture
      // impossible even if a stale final slips through.
      if (speakingRef.current) return;
      if (busyRef.current || voiceActiveRef.current || voiceRef.current === "processing" || voiceRef.current === "listening") return;
      voiceActiveRef.current = true;
      speakSeq.current++;
      wakeStopRef.current(); // release the recogniser before we speak the reply
      void processUtterance(transcript, confidence, language, { ambient: true }).finally(() => {
        voiceActiveRef.current = false;
      });
    },
    [processUtterance]
  );

  // Inject a realistic noisy/ambiguous utterance through the SAME pipeline (dev) —
  // so misheard-recovery is demoable on demand, not left to chance.
  const simulateNoisy = useCallback(() => {
    if (busyRef.current || voiceActiveRef.current || voice === "listening" || voice === "processing") return;
    const phrases = ["uh, the, you know, that one", "umm... can you... the thing", "hmm, [static] ... go", "... take the ... er"];
    const phrase = phrases[Math.floor(Math.random() * phrases.length)];
    wakeStopRef.current();
    voiceActiveRef.current = true;
    void processUtterance(phrase, 0.35, undefined).finally(() => {
      voiceActiveRef.current = false;
    });
  }, [voice, processUtterance]);

  const toggleSimStt = useCallback(() => setSimStt((v) => { const n = !v; sttFailRef.current = n; return n; }), []);
  const toggleSimNet = useCallback(() => setSimNet((v) => { const n = !v; netFailRef.current = n; return n; }), []);

  // Hands-free capture has two listeners, exactly ONE active at a time:
  //   - browser SpeechRecognition (useLiveListen) — the proven, reliable default.
  //   - our noise-robust VAD → Groq Whisper pipeline (useLiveListenVad) — OPT-IN via
  //     ?vad=1, so the demo always runs on the dependable path while the noise
  //     pipeline stays available to show when conditions are good. It also needs a
  //     server STT key + getUserMedia/AudioContext, and self-disables (vadDisabled)
  //     after repeated STT failures, falling back to the browser engine.
  const useVadPath = vadOptIn && hasServerStt && mediaCapable && !vadDisabled;
  const voiceCapable = sttSupported || useVadPath;
  // Always-on hands-free listening while online: the rider just speaks. Torn down
  // during a tap capture and whenever VOX is talking (half-duplex), so it never
  // transcribes VOX's own voice.
  const liveActive = handsFree && voiceCapable && sim.online && (voice === "idle" || voice === "confirm") && !speaking;
  useLiveListenVad(
    liveActive && useVadPath,
    voiceLang,
    handleAmbient,
    wakeStopRef,
    setLiveStatus,
    (level) => { micLevelRef.current = level; },
    () => setVadDisabled(true)
  );
  useLiveListen(liveActive && !useVadPath && sttSupported, voiceLang, handleAmbient, wakeStopRef, setLiveStatus);
  // Clear stale status when hands-free is turned off.
  useEffect(() => { if (!handsFree) setLiveStatus(null); }, [handsFree]);

  const curStep = stepIndex(activeOrder?.status ?? null);

  // Metrics from the engine-decided trace entries.
  const decided = trace.filter((e) => e.decision);
  const executed = decided.filter((e) => e.decision!.validation === "PASSED");
  const lats = decided.map((e) => e.latencyMs).filter((n): n is number => typeof n === "number");
  const metrics: Metrics = {
    total: decided.length,
    executed: executed.length,
    blocked: decided.filter((e) => e.decision!.validation === "BLOCKED").length,
    confirms: decided.filter((e) => e.decision!.validation === "CONFIRM_REQUIRED").length,
    lastLatency: lats.length ? lats[lats.length - 1] : null,
    avgLatency: lats.length ? Math.round(lats.reduce((s, n) => s + n, 0) / lats.length) : null,
    tapsOldWay: executed.reduce((s, e) => s + (TAP_COST[e.intent] ?? 2), 0),
  };

  const busy = voice === "processing" || voice === "listening"; // reactive; also blocks taps while the mic is open
  // Don't switch skins mid-ride (the active ride belongs to one workflow).
  const switchPlatform = (id: PlatformId) => {
    if (id === platform) return;
    if (activeOrder) {
      setFeedback("Finish or reset the ride before switching platforms.");
      return;
    }
    setPlatform(id);
  };
  const pickup: GeoPoint | null = activeOrder ? { lat: activeOrder.pickup_lat, lng: activeOrder.pickup_lng } : null;
  const drop: GeoPoint | null = activeOrder ? { lat: activeOrder.drop_lat, lng: activeOrder.drop_lng } : null;

  return (
    <div className="min-h-[100dvh] flex justify-center" style={{ background: "#07070A" }}>
    <main className="w-full max-w-[440px] min-h-[100dvh] flex flex-col relative shadow-vox-lg" style={{ background: "var(--bg)" }}>
      {!langPicked && <Landing onEnter={handlePickLang} initialLangCode={voiceLang} initialStep={landingStep} />}

      {/* VOX is the brand; the host platform is a small 'running on' label. */}
      <header className="flex items-center gap-2.5 px-4 py-3 bg-paper border-b border-line">
        <span className="inline-flex items-center gap-1.5 text-[17px] font-black tracking-tight text-ink">
          <span className="grid place-items-center h-6 w-6 rounded-lg bg-primary-500 text-white"><Mic size={14} strokeWidth={2.5} /></span>
          VOX
        </span>
        <span className="text-[11px] text-ink-400 font-medium inline-flex items-center gap-1.5">
          on <span className="font-semibold text-ink-600">{plat.name}</span>
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: plat.brandDot }} />
        </span>
        <div className="flex-1" />
        <div className="flex gap-0.5 bg-paper-2 rounded-full p-0.5" role="tablist" aria-label="Platform">
          {PLATFORM_IDS.map((id) => {
            const on = id === platform;
            return (
              <button key={id} role="tab" aria-selected={on} onClick={() => switchPlatform(id)}
                className={cn("px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer transition-colors",
                  on ? "bg-primary-500 text-white" : "text-ink-400 hover:text-ink")}>
                {PLATFORMS[id].name}
              </button>
            );
          })}
        </div>
      </header>

      {/* Rider status strip */}
      <div className="flex items-center gap-2.5 px-3.5 py-2 bg-paper border-b border-line">
        <button
          onClick={() => {
            if (sim.online) {
              // Going offline: silence VOX immediately (cut any read-out/reply in flight).
              speech.stopSpeaking();
              speakSeq.current++;
              speakingRef.current = false;
              setSpeaking(false);
              if (speakSafety.current) clearTimeout(speakSafety.current);
              sim.goOffline();
            } else {
              sim.goOnline();
            }
          }}
          className={cn("px-3 py-1.5 rounded-full text-xs font-extrabold cursor-pointer transition-colors",
            sim.online ? "bg-success text-white" : "bg-canvas text-ink border border-line")}>
          {sim.online ? (connected ? "● Online" : "● Offline") : "Go Online"}
        </button>
        <div className="flex-1" />
        <Stat label="Earnings" value={`₹${sim.earnings}`} accent />
        <Stat label="Rides" value={`${sim.rides}`} />
        <Stat label="Rating" value="4.9★" />
      </div>

      {!hasSarvam && (
        <div className="text-[11px] text-warn bg-warn/10 border-b border-line px-3.5 py-1.5">
          {!hasGemini && <strong>🔑 Demo mode (keyless). </strong>}Add SARVAM_API_KEY for the natural voice.
        </div>
      )}

      {safety && (
        <div role="alert" className="flex items-center gap-2.5 px-3.5 py-2.5"
          style={{ background: safety.type === "EMERGENCY" ? "rgba(225,25,0,0.10)" : "rgba(209,110,0,0.10)", borderBottom: `2px solid ${safety.type === "EMERGENCY" ? "var(--danger)" : "var(--warn)"}`, animation: safety.type === "EMERGENCY" ? "voxblink 1s ease-in-out infinite" : "voxrise 200ms ease" }}>
          {safety.type === "EMERGENCY" ? <ShieldAlert size={20} className="text-danger" /> : <AlertTriangle size={20} className="text-warn" />}
          <div className="flex-1">
            <div className={cn("text-[13px] font-extrabold", safety.type === "EMERGENCY" ? "text-danger" : "text-warn")}>{safety.type === "EMERGENCY" ? "Emergency alert sent" : "Road hazard reported"}</div>
            <div className="text-[11px] text-ink-400">Simulated for demo</div>
          </div>
          <button onClick={() => setSafety(null)} aria-label="Dismiss" className="grid place-items-center h-8 w-8 rounded-lg bg-canvas border border-line cursor-pointer text-ink-600"><X size={14} /></button>
        </div>
      )}

      {/* Content cards */}
      <div className="p-3 flex flex-col gap-2.5">
        {activeOrder && sim.navTarget && (
          <Card className="flex items-center gap-2.5 px-3 py-2.5 rounded-2xl">
            <span className="text-xl">🧭</span>
            <div className="flex-1">
              <div className="text-[13px] font-bold text-ink">{sim.moving ? "Navigating to" : "Arrived at"} {sim.navTarget === "pickup" ? activeOrder.pickup_name : activeOrder.drop_name}</div>
              <div className="text-[11px] text-ink-400">{sim.distanceToTargetM != null ? (sim.distanceToTargetM >= 1000 ? (sim.distanceToTargetM / 1000).toFixed(1) + " km" : sim.distanceToTargetM + " m") : "—"}{sim.etaMin ? ` · ~${sim.etaMin} min` : ""}</div>
            </div>
          </Card>
        )}

        {sim.phase === "OFFER" && sim.offer ? (
          <RequestCard offer={sim.offer} secsLeft={sim.offerSecsLeft} total={30} onAccept={acceptOffer} onReject={() => void rejectOffer()} disabled={busy} requestLabel={plat.requestLabel} pickupLabel={plat.pickupLabel} dropLabel={plat.dropLabel} />
        ) : activeOrder ? (
          <Card className="p-4">
            <div className="flex justify-between items-baseline">
              <span className="text-xs text-ink-400 uppercase tracking-wider font-semibold">Active {plat.kind === "food" ? "order" : "ride"}</span>
              <span className="text-xs font-bold text-primary-600">{activeOrder.status.replace(/_/g, " ")}</span>
            </div>
            <div className="flex gap-1 my-3" aria-label="Ride progress">
              {STEPS.map((s, idx) => (
                <div key={s.key} className="flex-1 text-center">
                  <div className="h-1 rounded-full" style={{ background: idx <= curStep ? "var(--accent)" : "var(--border)" }} />
                  <div className={cn("text-[9px] mt-1", idx === curStep ? "text-ink font-semibold" : "text-ink-400")}>{plat.steps[idx]}</div>
                </div>
              ))}
            </div>
            <div className="flex gap-3">
              <div className="flex-1">
                <div className="text-[11px] text-ink-400">{plat.dropLabel}</div>
                <div className="text-[15px] font-bold text-ink">{activeOrder.drop_name}</div>
              </div>
              <div>
                <div className="text-[11px] text-ink-400">Earn</div>
                <div className="text-[15px] font-extrabold text-ink">₹{activeOrder.earnings}</div>
              </div>
            </div>
            <div className="flex justify-between items-center mt-3 bg-canvas rounded-xl px-3 py-2">
              <span className="text-xs text-ink-400">Collect (COD)</span>
              <span className="text-base font-extrabold text-ink">₹{activeOrder.cod_amount}</span>
            </div>
            <div className="text-xs text-ink-400 mt-2.5">Customer: {activeOrder.customer_name}</div>
          </Card>
        ) : justPaid ? (
          <Card className="p-4 border-2" style={{ borderColor: "var(--accent)", animation: "voxrise 200ms ease" }}>
            <div className="flex items-center gap-2.5 mb-3">
              <span className="text-[22px]">✅</span>
              <div className="flex-1">
                <div className="text-[15px] font-extrabold text-ink">{plat.kind === "food" ? "Order" : "Ride"} complete</div>
                <div className="text-xs text-ink-400">{justPaid.drop_name} · ₹{justPaid.cod_amount} collected</div>
              </div>
              <div className="text-right">
                <div className="text-lg font-extrabold text-ink">+₹{justPaid.earnings}</div>
                <div className="text-[10px] text-ink-400">earned</div>
              </div>
            </div>
            <div className="flex gap-1">
              {STEPS.map((s, idx) => (
                <div key={s.key} className="flex-1 text-center">
                  <div className="h-1 rounded-full" style={{ background: "var(--accent)" }} />
                  <div className={cn("text-[9px] mt-1", s.key === "PAID" ? "text-ink font-semibold" : "text-ink-400")}>{plat.steps[idx]}</div>
                </div>
              ))}
            </div>
          </Card>
        ) : (
          <Card className="p-5 text-center">
            {sim.phase === "OFFLINE" ? (
              <>
                <div className="text-[15px] font-bold text-ink mb-1.5">You&apos;re offline</div>
                <div className="text-[13px] text-ink-600 mb-3.5">Go online to start receiving requests — tap below or say &ldquo;go online&rdquo;.</div>
                <button onClick={sim.goOnline} className="px-7 py-3 rounded-xl text-[15px] font-extrabold cursor-pointer" style={{ background: "var(--accent)", color: "var(--on-accent)" }}>Go Online</button>
              </>
            ) : sim.phase === "NO_RIDES" ? (
              <div className="text-[13px] text-ink-400">No more rides in this demo. Reset in the dev panel to run it again.</div>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <div className="text-[15px] font-bold text-ink" style={{ animation: "voxblink 1.4s ease-in-out infinite" }}>Listening for ride requests…</div>
                <div className="text-xs text-ink-400">VOX reads out the next request the moment a customer books.</div>
              </div>
            )}
          </Card>
        )}
      </div>

      {/* Map fills the rest */}
      <div className="flex-1 min-h-[220px] px-3 pb-3">
        <RideMap rider={sim.rider} pickup={pickup} drop={drop} pickupName={activeOrder?.pickup_name} dropName={activeOrder?.drop_name} navTarget={sim.navTarget} active={!!activeOrder} />
      </div>

      {/* Cash read-back (floats above the bubble) */}
      {pendingConfirm && (
        <div className="fixed left-3 right-3 bottom-24 max-w-[416px] mx-auto z-[55]">
          <Card className="flex items-center gap-2 border-2 px-3.5 py-3" style={{ borderColor: "var(--warn)" }}>
            <span className="flex-1 text-sm font-semibold text-ink">Collected ₹{pendingConfirm.amount}?</span>
            <Button size="sm" onClick={confirmCash} disabled={busy} style={{ background: "var(--accent)", color: "var(--on-accent)" }}>Yes</Button>
            <Button size="sm" variant="secondary" onClick={cancelConfirm} disabled={busy}>No</Button>
          </Card>
        </div>
      )}

      {/* The embedded VOX button */}
      <VoxBubble state={voice} onPress={handleVoice} feedback={feedback} speaking={speaking} disabled={voice === "processing"} handsFree={liveActive} levelRef={micLevelRef} reactive={liveActive && useVadPath} />

      {/* Bottom toolbar + dev/judge tools — in-flow (left: hands-free · right: trace),
          so nothing collides with the floating mic. Extra bottom space clears the bubble. */}
      <div className="px-3 pt-1 flex flex-col gap-2.5" style={{ paddingBottom: 104 }}>
        <div className="flex items-center gap-2">
          {voiceCapable && (() => {
            const unavailable = handsFree && sim.online && (liveStatus === "error" || liveStatus === "stopped");
            const live = liveActive && liveStatus === "listening";
            const dot = !handsFree ? "var(--border)" : unavailable ? "var(--danger)" : live ? "var(--color-success)" : "var(--warn)";
            const label = !handsFree ? "Hands-free off" : unavailable ? "Mic blocked" : live ? "Listening…" : sim.online ? "Starting…" : "Hands-free on";
            return (
              <button onClick={() => setHandsFree((v) => !v)} aria-pressed={handsFree}
                title={unavailable ? "The browser speech service is unreachable here — tap the mic button to talk" : "Always-on listening while you're online — just speak, no tapping"}
                className={cn("flex items-center gap-1.5 px-2.5 py-[7px] rounded-full border border-line bg-paper shadow-vox cursor-pointer text-[11px] font-bold shrink-0",
                  unavailable ? "text-danger" : handsFree ? "text-success" : "text-ink-400")}>
                <span className="w-2 h-2 rounded-full" style={{ background: dot, animation: live ? "voxblink 1.2s ease-in-out infinite" : "none" }} />
                🎙️ {label}
              </button>
            );
          })()}
          <div className="flex-1" />
          <button onClick={() => setPanelOpen(true)} className="inline-flex items-center gap-1.5 bg-paper border border-line rounded-full px-3 py-1.5 text-[11px] font-bold cursor-pointer shadow-vox text-ink-600 shrink-0">
            📊 VOX Trace{metrics.tapsOldWay ? ` · ~${metrics.tapsOldWay}` : ""}
          </button>
        </div>
        <DevPanel sim={sim} order={activeOrder} onCommand={runCommand} canCommand={voice !== "listening" && voice !== "processing"} scenarios={{ onNoisy: simulateNoisy, stt: simStt, net: simNet, toggleStt: toggleSimStt, toggleNet: toggleSimNet }} />
      </div>
      <DecisionPanel trace={trace} metrics={metrics} open={panelOpen} onClose={() => setPanelOpen(false)} />
    </main>
    </div>
  );
}
