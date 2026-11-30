"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Order, OrderStatus, GeoPoint } from "@/lib/types";
import { CONFIDENCE_FLOOR, CLIENT_INTENTS, type Decision, type IntentType } from "@/lib/intents";
import { isTerseConfirm } from "@/lib/interpret";
import { type VoiceState } from "./VoxBubble";
import VoxBubble from "./VoxBubble";
import LanguageModal from "./LanguageModal";
import DecisionPanel, { type Metrics, type TraceEntry } from "./DecisionPanel";
import RideMap from "./RideMap";
import RequestCard from "./RequestCard";
import DevPanel from "./DevPanel";
import { useVoice } from "./useVoice";
import { useLiveListen } from "./useLiveListen";
import { useRideSim } from "./useRideSim";
import { PLATFORMS, PLATFORM_IDS, type PlatformId } from "./platforms";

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
  voiceProvider: string;
}

export default function Dashboard({ hasGemini, hasSarvam, voiceProvider }: Props) {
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
  const [platform, setPlatform] = useState<PlatformId>("rapido");
  const [handsFree, setHandsFree] = useState(true); // always-on listening while online (no tap, no wake word)
  const [sttSupported, setSttSupported] = useState(false); // browser SpeechRecognition available
  const [langPicked, setLangPicked] = useState(true); // true on SSR → modal shown after mount only
  const [liveStatus, setLiveStatus] = useState<"listening" | "error" | "stopped" | null>(null); // real hands-free mic state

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
      } else {
        setLangPicked(false); // first visit → show the language modal
      }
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
        body.amount = opts?.amount ?? order?.cod_amount ?? 0;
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
          setPendingConfirm({ intent, amount: order?.cod_amount ?? 0, orderId: opts?.orderId });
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
    setFeedback("Cancelled.");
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

      let r: { intent?: string; amount?: number; isYes?: boolean; isNo?: boolean };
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

      // Answering a cash read-back.
      if (pendingConfirm) {
        if (r.isNo) {
          cancelConfirm();
          void sp("Cancelled.");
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

      // Low confidence or genuinely unclear → ask again, never act. Logged to the
      // trace as a real NOOP/CLARIFY decision (this is the misheard-recovery proof).
      if (!r.intent || r.intent === "UNKNOWN" || confidence < CONFIDENCE_FLOOR) {
        // Hands-free hears everything — a rider talking to a customer, a horn, the
        // radio. When it isn't a command, stay silent and keep listening; don't nag
        // or flood the trace with noise. (A deliberate tap still gets a clarify.)
        if (ambient) { setVoice("idle"); return; }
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
        const res = await send("ACCEPT_ORDER", undefined, { orderId: s.offer.id, confidence, transcript, language });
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
        const res = await send("REJECT_ORDER", undefined, { orderId: s.offer.id, confidence, transcript, language });
        if (res?.validation === "PASSED") s.rejectOffer(); // keep the offer if the engine didn't log it
        void sp(res?.feedback ?? "Finding your next ride.");
        return;
      }

      // Everything else runs against the active ride through the engine.
      const kind = intent === "MARK_DELIVERED" || intent === "MARK_PICKED_UP" ? "geo" : intent === "RECORD_CASH" ? "cash" : undefined;
      const opts: { amount?: number; confidence?: number; transcript?: string; orderId?: string; language?: string } = {
        confidence, transcript, orderId: activeOrder?.id, language,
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
      if (hasSarvam) speech.stopRecording();
      return;
    }
    if (voice === "processing" || busyRef.current || voiceActiveRef.current) return;
    if (!hasSarvam && !speech.isSupported) {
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
        // Keyless STT is the BROWSER recogniser: asked to listen in hi-IN/kn-IN it
        // returns native script, which the romanized rule interpreter can't match.
        // So keyless always listens in en-IN — the browser then writes Hinglish in
        // Latin ("order le lo", "haan"), which the rules understand. With a Sarvam
        // key the model understands any script, so the picked language is used.
        heard = hasSarvam ? await speech.listenSarvam() : await speech.listen("en-IN");
      } catch {
        setFeedback("Didn't hear anything — tap VOX and speak.");
        setVoice("idle");
        return;
      }
      await processUtterance(heard.transcript, heard.confidence, heard.language);
    } finally {
      voiceActiveRef.current = false;
    }
  }, [voice, hasSarvam, speech, voiceLang, processUtterance, say]);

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

  // Always-on hands-free listening while online: the rider just speaks. Torn down
  // during a tap capture and whenever VOX is talking (half-duplex), so it never
  // transcribes VOX's own voice. Falls back to tap-to-talk if unsupported/denied.
  const liveActive = handsFree && sttSupported && sim.online && (voice === "idle" || voice === "confirm") && !speaking;
  // Keyless hands-free listens in en-IN (romanized/Hinglish the rules understand);
  // with a Sarvam key the model handles any script, so the picked language is used.
  useLiveListen(liveActive, hasSarvam ? voiceLang : "en-IN", handleAmbient, wakeStopRef, setLiveStatus);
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
    <main style={{ maxWidth: 440, margin: "0 auto", minHeight: "100dvh", display: "flex", flexDirection: "column", background: "var(--bg)", position: "relative" }}>
      {!langPicked && <LanguageModal onPick={handlePickLang} />}

      {/* Host chrome — the rider app VOX is running on top of */}
      <header style={{ background: plat.headerBg, color: plat.headerFg, padding: "10px 14px", display: "flex", alignItems: "center", gap: 8 }}>
        <div style={{ fontSize: 20, fontWeight: 900, letterSpacing: -0.5, lineHeight: 1 }}>{plat.name}</div>
        <span style={{ fontSize: 10, fontWeight: 700, opacity: 0.85, border: "1px solid currentColor", borderRadius: 999, padding: "1px 7px" }}>{plat.role}</span>
        <div style={{ flex: 1 }} />
        <div style={{ display: "flex", gap: 4 }} role="tablist" aria-label="Platform">
          {PLATFORM_IDS.map((id) => {
            const on = id === platform;
            return (
              <button key={id} role="tab" aria-selected={on} onClick={() => switchPlatform(id)}
                style={{ padding: "4px 10px", borderRadius: 999, border: "none", cursor: "pointer", fontSize: 11, fontWeight: 800, background: on ? plat.headerFg : "transparent", color: on ? plat.headerBg : plat.headerFg, opacity: on ? 1 : 0.75 }}>
                {PLATFORMS[id].name}
              </button>
            );
          })}
        </div>
      </header>

      {/* Rider status strip */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 14px", background: "var(--surface)", borderBottom: "1px solid var(--border)" }}>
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
          style={{ padding: "6px 12px", borderRadius: 999, cursor: "pointer", fontSize: 12, fontWeight: 800, background: sim.online ? "#15a34a" : "var(--surface-2)", color: sim.online ? "#fff" : "var(--text)", border: sim.online ? "none" : "1px solid var(--border)" }}>
          {sim.online ? (connected ? "● Online" : "● Offline") : "Go Online"}
        </button>
        <div style={{ flex: 1 }} />
        <Stat label="Earnings" value={`₹${sim.earnings}`} accent />
        <Stat label="Rides" value={`${sim.rides}`} />
        <Stat label="Rating" value="4.9★" />
      </div>

      {!hasSarvam && (
        <div style={{ fontSize: 11, color: "#8a5a00", background: "#fff7e6", borderBottom: "1px solid var(--border)", padding: "6px 14px" }}>
          {!hasGemini && <strong>🔑 Demo mode (keyless). </strong>}Add SARVAM_API_KEY for the natural voice.
        </div>
      )}

      {safety && (
        <div role="alert" style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", background: safety.type === "EMERGENCY" ? "rgba(226,55,68,0.12)" : "rgba(230,119,0,0.12)", borderBottom: `2px solid ${safety.type === "EMERGENCY" ? "var(--danger)" : "var(--warn)"}`, animation: safety.type === "EMERGENCY" ? "voxblink 1s ease-in-out infinite" : "voxrise 200ms ease" }}>
          <span style={{ fontSize: 20 }}>{safety.type === "EMERGENCY" ? "🆘" : "⚠️"}</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: safety.type === "EMERGENCY" ? "var(--danger)" : "var(--warn)" }}>{safety.type === "EMERGENCY" ? "Emergency alert sent" : "Road hazard reported"}</div>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>Simulated for demo</div>
          </div>
          <button onClick={() => setSafety(null)} aria-label="Dismiss" style={{ background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 8, padding: "4px 10px", cursor: "pointer" }}>✕</button>
        </div>
      )}

      {/* Content cards */}
      <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
        {activeOrder && sim.navTarget && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, background: "var(--surface)", borderRadius: 14, padding: "10px 12px", boxShadow: "var(--shadow)" }}>
            <span style={{ fontSize: 20 }}>🧭</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 700 }}>{sim.moving ? "Navigating to" : "Arrived at"} {sim.navTarget === "pickup" ? activeOrder.pickup_name : activeOrder.drop_name}</div>
              <div style={{ fontSize: 11, color: "var(--muted)" }}>{sim.distanceToTargetM != null ? (sim.distanceToTargetM >= 1000 ? (sim.distanceToTargetM / 1000).toFixed(1) + " km" : sim.distanceToTargetM + " m") : "—"}{sim.etaMin ? ` · ~${sim.etaMin} min` : ""}</div>
            </div>
          </div>
        )}

        {sim.phase === "OFFER" && sim.offer ? (
          <RequestCard offer={sim.offer} secsLeft={sim.offerSecsLeft} total={30} onAccept={acceptOffer} onReject={() => void rejectOffer()} disabled={busy} requestLabel={plat.requestLabel} pickupLabel={plat.pickupLabel} dropLabel={plat.dropLabel} />
        ) : activeOrder ? (
          <section style={{ background: "var(--surface)", borderRadius: 16, padding: 16, boxShadow: "var(--shadow)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
              <span style={{ fontSize: 12, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 1 }}>Active {plat.kind === "food" ? "order" : "ride"}</span>
              <span style={{ fontSize: 12, fontWeight: 700, color: "var(--accent-dim)" }}>{activeOrder.status.replace(/_/g, " ")}</span>
            </div>
            <div style={{ display: "flex", gap: 4, margin: "12px 0" }} aria-label="Ride progress">
              {STEPS.map((s, idx) => (
                <div key={s.key} style={{ flex: 1, textAlign: "center" }}>
                  <div style={{ height: 4, borderRadius: 2, background: idx <= curStep ? "var(--accent)" : "var(--border)" }} />
                  <div style={{ fontSize: 9, marginTop: 4, color: idx === curStep ? "var(--text)" : "var(--muted)" }}>{plat.steps[idx]}</div>
                </div>
              ))}
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>{plat.dropLabel}</div>
                <div style={{ fontSize: 15, fontWeight: 700 }}>{activeOrder.drop_name}</div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>Earn</div>
                <div style={{ fontSize: 15, fontWeight: 800 }}>₹{activeOrder.earnings}</div>
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, background: "var(--surface-2)", borderRadius: 10, padding: "8px 12px" }}>
              <span style={{ fontSize: 12, color: "var(--muted)" }}>Collect (COD)</span>
              <span style={{ fontSize: 16, fontWeight: 800 }}>₹{activeOrder.cod_amount}</span>
            </div>
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 10 }}>Customer: {activeOrder.customer_name}</div>
          </section>
        ) : justPaid ? (
          <section style={{ background: "var(--surface)", border: "2px solid var(--accent)", borderRadius: 16, padding: 16, boxShadow: "var(--shadow)", animation: "voxrise 200ms ease" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
              <span style={{ fontSize: 22 }}>✅</span>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 15, fontWeight: 800 }}>{plat.kind === "food" ? "Order" : "Ride"} complete</div>
                <div style={{ fontSize: 12, color: "var(--muted)" }}>{justPaid.drop_name} · ₹{justPaid.cod_amount} collected</div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: 18, fontWeight: 800 }}>+₹{justPaid.earnings}</div>
                <div style={{ fontSize: 10, color: "var(--muted)" }}>earned</div>
              </div>
            </div>
            <div style={{ display: "flex", gap: 4 }}>
              {STEPS.map((s, idx) => (
                <div key={s.key} style={{ flex: 1, textAlign: "center" }}>
                  <div style={{ height: 4, borderRadius: 2, background: "var(--accent)" }} />
                  <div style={{ fontSize: 9, marginTop: 4, color: s.key === "PAID" ? "var(--text)" : "var(--muted)" }}>{plat.steps[idx]}</div>
                </div>
              ))}
            </div>
          </section>
        ) : (
          <section style={{ background: "var(--surface)", borderRadius: 16, padding: 20, textAlign: "center", boxShadow: "var(--shadow)" }}>
            {sim.phase === "OFFLINE" ? (
              <>
                <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>You&apos;re offline</div>
                <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 14 }}>Go online to start receiving requests — tap below or say &ldquo;go online&rdquo;.</div>
                <button onClick={sim.goOnline} style={{ padding: "12px 28px", borderRadius: 12, border: "none", background: "var(--accent)", color: "var(--on-accent)", fontSize: 15, fontWeight: 800, cursor: "pointer" }}>Go Online</button>
              </>
            ) : sim.phase === "NO_RIDES" ? (
              <div style={{ fontSize: 13, color: "var(--muted)" }}>No more rides in this demo. Reset in the dev panel to run it again.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
                <div style={{ fontSize: 15, fontWeight: 700, animation: "voxblink 1.4s ease-in-out infinite" }}>Looking for rides…</div>
                <div style={{ fontSize: 12, color: "var(--muted)" }}>A request will arrive shortly.</div>
              </div>
            )}
          </section>
        )}
      </div>

      {/* Map fills the rest */}
      <div style={{ flex: 1, minHeight: 220, padding: "0 12px 12px" }}>
        <RideMap rider={sim.rider} pickup={pickup} drop={drop} pickupName={activeOrder?.pickup_name} dropName={activeOrder?.drop_name} navTarget={sim.navTarget} active={!!activeOrder} />
      </div>

      {/* Cash read-back (floats above the bubble) */}
      {pendingConfirm && (
        <div style={{ position: "fixed", left: 12, right: 12, bottom: 96, maxWidth: 416, margin: "0 auto", zIndex: 55 }}>
          <section style={{ display: "flex", alignItems: "center", gap: 8, background: "var(--surface)", border: "2px solid var(--warn)", borderRadius: 14, padding: "12px 14px", boxShadow: "var(--shadow)" }}>
            <span style={{ flex: 1, fontSize: 14, fontWeight: 600 }}>Collected ₹{pendingConfirm.amount}?</span>
            <button onClick={confirmCash} disabled={busy} style={{ padding: "9px 18px", borderRadius: 10, border: "none", background: "var(--accent)", color: "var(--on-accent)", fontSize: 14, fontWeight: 800, cursor: "pointer" }}>Yes</button>
            <button onClick={cancelConfirm} disabled={busy} style={{ padding: "9px 16px", borderRadius: 10, border: "1px solid var(--border)", background: "var(--surface-2)", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>No</button>
          </section>
        </div>
      )}

      {/* The embedded VOX button */}
      <VoxBubble state={voice} onPress={handleVoice} feedback={feedback} speaking={speaking} disabled={voice === "processing"} handsFree={liveActive} />

      {/* Tucked bottom-left: Hey VOX + SOS */}
      <div style={{ position: "fixed", left: 12, bottom: 18, zIndex: 50, display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" }}>
        {sttSupported && (() => {
          const unavailable = handsFree && sim.online && (liveStatus === "error" || liveStatus === "stopped");
          const live = liveActive && liveStatus === "listening";
          const dot = !handsFree ? "var(--border)" : unavailable ? "var(--danger)" : live ? "#15a34a" : "var(--warn)";
          const label = !handsFree ? "Hands-free off" : unavailable ? "Mic blocked — tap to talk" : live ? "Listening…" : sim.online ? "Starting…" : "Hands-free on";
          return (
            <button onClick={() => setHandsFree((v) => !v)} aria-pressed={handsFree}
              title={unavailable ? "The browser speech service is unreachable here — tap the mic button to talk" : "Always-on listening while you're online — just speak, no tapping"}
              style={{ display: "flex", alignItems: "center", gap: 6, padding: "7px 12px", borderRadius: 999, border: "1px solid var(--border)", background: "var(--surface)", boxShadow: "var(--shadow)", cursor: "pointer", fontSize: 12, fontWeight: 700, color: unavailable ? "var(--danger)" : handsFree ? "#15a34a" : "var(--muted)" }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: dot, animation: live ? "voxblink 1.2s ease-in-out infinite" : "none" }} />
              🎙️ {label}
            </button>
          );
        })()}
        <button onClick={() => void send("EMERGENCY", undefined, { source: "manual" })} aria-label="Emergency SOS"
          style={{ width: 44, height: 44, borderRadius: "50%", border: "1px solid var(--danger)", background: "var(--surface)", color: "var(--danger)", fontSize: 12, fontWeight: 800, cursor: "pointer", boxShadow: "var(--shadow)" }}>SOS</button>
      </div>

      {/* Dev + judge, tucked at the bottom */}
      <div style={{ padding: "4px 12px 120px", display: "flex", flexDirection: "column", gap: 10 }}>
        <button onClick={() => setPanelOpen(true)} style={{ alignSelf: "flex-start", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 999, padding: "6px 12px", fontSize: 11, fontWeight: 700, cursor: "pointer", boxShadow: "var(--shadow)" }}>
          📊 VOX Trace{metrics.tapsOldWay ? ` · ~${metrics.tapsOldWay} taps saved` : ""}
        </button>
        <DevPanel sim={sim} order={activeOrder} onCommand={runCommand} canCommand={voice !== "listening" && voice !== "processing"} scenarios={{ onNoisy: simulateNoisy, stt: simStt, net: simNet, toggleStt: toggleSimStt, toggleNet: toggleSimNet }} />
      </div>
      <DecisionPanel trace={trace} metrics={metrics} open={panelOpen} onClose={() => setPanelOpen(false)} />
    </main>
  );
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div style={{ textAlign: "right" }}>
      <div style={{ fontSize: 14, fontWeight: 800, color: accent ? "var(--accent)" : "var(--text)" }}>{value}</div>
      <div style={{ fontSize: 10, color: "var(--muted)" }}>{label}</div>
    </div>
  );
}
