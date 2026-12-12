"use client";

import { useEffect, useRef, type MutableRefObject } from "react";

// Always-on, hands-free command listening (browser SpeechRecognition, continuous).
// Unlike the wake word — which only fires on "Hey VOX" — this forwards EVERY final
// utterance straight to the pipeline, so the rider just speaks: no tap, no wake
// phrase. Results stream as the rider talks and the recogniser endpoints on its own,
// so there's no fixed record window and latency is ~a second, not the 6s a
// record-then-send capture costs.
//
// `active` is computed by the caller as (hands-free on && supported && online &&
// VOX idle && not speaking), so the whole listener tears down the instant VOX starts
// talking or a tap capture begins — it's half-duplex and never transcribes VOX's own
// voice or fights tap-to-talk for the mic. When VOX returns to idle, `active` flips
// true and the effect restarts a fresh session cleanly.
//
// `stopRef` (optional) is populated with a synchronous abort so a caller (tap-to-talk)
// can release the mic in the SAME tick it starts its own recording.
export function useLiveListen(
  active: boolean,
  lang: string,
  onUtterance: (transcript: string, confidence: number, language: string | undefined) => void,
  stopRef?: MutableRefObject<() => void>,
  onStatus?: (s: "listening" | "error" | "stopped") => void
) {
  const onUttRef = useRef(onUtterance);
  onUttRef.current = onUtterance;
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const langRef = useRef(lang);
  langRef.current = lang;

  useEffect(() => {
    if (!active) return;
    const report = (s: "listening" | "error" | "stopped") => onStatusRef.current?.(s);
    const Ctor =
      (window as unknown as { SpeechRecognition?: typeof SpeechRecognition }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: typeof SpeechRecognition }).webkitSpeechRecognition;
    if (!Ctor) return;

    let rec: SpeechRecognition | null = null;
    let stopped = false;
    let fired = false; // one command per session; `active` flips false on hand-off, tearing this down
    let restartTimer: ReturnType<typeof setTimeout> | null = null;
    let consecutiveErrors = 0; // bound the restart loop on a flaky/blocked backend

    const start = () => {
      if (stopped || fired || document.hidden) return;
      // Clear any pending restart and abort a lingering session FIRST, so two
      // recognition instances never hold the mic at once (e.g. visibility flapping).
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      if (rec) {
        try {
          rec.abort();
        } catch {
          /* ignore */
        }
        rec = null;
      }
      let r: SpeechRecognition;
      try {
        r = new Ctor();
      } catch {
        return;
      }
      rec = r;
      r.lang = langRef.current || "en-IN"; // the rider's chosen language drives recognition
      r.continuous = true;
      r.interimResults = true; // snappier endpointing; we only ACT on finals
      r.maxAlternatives = 1;
      r.onstart = () => {
        consecutiveErrors = 0; // capture started → backend is healthy; clear the backoff
        report("listening");
      };
      r.onresult = (e: SpeechRecognitionEvent) => {
        consecutiveErrors = 0; // a result means the backend is working
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          if (!res?.isFinal) continue;
          const alt = res[0];
          const txt = (alt?.transcript ?? "").trim();
          if (!txt) continue;
          if (fired) return;
          fired = true; // one-shot; the caller takes it from here
          const conf = alt && typeof alt.confidence === "number" && alt.confidence > 0 ? alt.confidence : 0.9;
          try {
            r.stop();
          } catch {
            /* ignore */
          }
          onUttRef.current(txt, conf, langRef.current);
          return;
        }
      };
      r.onerror = (ev: SpeechRecognitionErrorEvent) => {
        // Mic permission denied / unavailable → stop retrying (avoid a hot loop).
        if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
          stopped = true;
          report("stopped");
          return;
        }
        // Benign and expected: 'aborted' is our own abort, 'no-speech' is ordinary
        // silence between commands. Don't count these or a quiet stretch would trip
        // the backoff and silently kill hands-free.
        if (ev.error === "no-speech" || ev.error === "aborted") return;
        // A transient backend error (network / audio-capture). These come in bursts
        // exactly when the mic re-arms right after VOX speaks several lines in a row
        // (ride-end: deliver → "collect cash?" → "recorded"). NEVER permanently stop
        // on these — just back off and keep recovering. onend does the restart.
        report("error");
        consecutiveErrors += 1;
      };
      r.onend = () => {
        // Only the CURRENT session restarts; a stale session's onend is ignored, so
        // there's no runaway/overlapping restart loop. After errors, back off a little
        // (capped) but ALWAYS retry — only a real permission denial stops for good.
        if (rec === r && !stopped && !fired && !document.hidden) {
          const delay = consecutiveErrors > 0 ? Math.min(3000, 400 * consecutiveErrors) : 150;
          restartTimer = setTimeout(start, delay); // re-arm so the rider isn't left waiting after VOX finishes
        }
      };
      try {
        r.start();
      } catch {
        /* start() throws if a session is already live; ignore */
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (restartTimer) {
          clearTimeout(restartTimer);
          restartTimer = null;
        }
        try {
          rec?.abort();
        } catch {
          /* ignore */
        }
      } else {
        start();
      }
    };

    // Synchronous release for a caller about to start its own recognition/recording.
    if (stopRef) {
      stopRef.current = () => {
        if (restartTimer) {
          clearTimeout(restartTimer);
          restartTimer = null;
        }
        try {
          rec?.abort();
        } catch {
          /* ignore */
        }
        rec = null;
      };
    }

    document.addEventListener("visibilitychange", onVisibility);
    start();

    return () => {
      stopped = true;
      if (restartTimer) clearTimeout(restartTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      try {
        rec?.abort();
      } catch {
        /* ignore */
      }
      rec = null;
      if (stopRef) stopRef.current = () => {};
    };
  }, [active, stopRef]);
}
