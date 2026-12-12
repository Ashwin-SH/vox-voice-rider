"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";

export interface VoiceResult {
  transcript: string;
  confidence: number;
  language?: string; // detected by Sarvam STT (for replying in the same language)
}

// Pick a file extension that matches what MediaRecorder actually produced
// (Chrome/Firefox → webm, Safari → mp4), so Sarvam gets a correctly labelled file.
function extForType(type: string): string {
  if (type.includes("mp4") || type.includes("aac")) return "mp4";
  if (type.includes("ogg")) return "ogg";
  if (type.includes("wav")) return "wav";
  return "webm";
}

// Browser speech (keyless) + a Sarvam path (keyed). Everything is defensive: any
// failure rejects/falls back so the UI never wedges and the keyless path survives.
export function useVoice() {
  const recogRef = useRef<SpeechRecognition | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null); // the currently-playing Sarvam audio
  const ttsAbortRef = useRef<{ ctrl: AbortController; deliberate: boolean } | null>(null); // an in-flight TTS fetch (not yet playing)
  // Chrome populates the voice list asynchronously (getVoices() is [] on a fresh
  // page and fills on 'voiceschanged'). Cache it so even the FIRST spoken line can
  // use a good voice instead of the robotic default.
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    const load = () => { voicesRef.current = window.speechSynthesis.getVoices(); };
    load();
    window.speechSynthesis.addEventListener?.("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", load);
  }, []);

  const isSupported =
    typeof window !== "undefined" &&
    ("SpeechRecognition" in window || "webkitSpeechRecognition" in window) &&
    "speechSynthesis" in window;

  const listen = useCallback((lang: string): Promise<VoiceResult> => {
    return new Promise((resolve, reject) => {
      const Ctor =
        (window as unknown as { SpeechRecognition?: typeof SpeechRecognition }).SpeechRecognition ??
        (window as unknown as { webkitSpeechRecognition?: typeof SpeechRecognition }).webkitSpeechRecognition;
      if (!Ctor) {
        reject(new Error("speech-recognition-unsupported"));
        return;
      }
      const r = new Ctor();
      recogRef.current = r;
      r.lang = lang;
      r.interimResults = false;
      r.maxAlternatives = 1;
      r.continuous = false;
      let settled = false;
      r.onresult = (e: SpeechRecognitionEvent) => {
        settled = true;
        const best = e.results[0]?.[0];
        resolve({
          transcript: best?.transcript ?? "",
          confidence: best && typeof best.confidence === "number" && best.confidence > 0 ? best.confidence : 0.9,
        });
      };
      r.onerror = (e: SpeechRecognitionErrorEvent) => {
        if (!settled) reject(new Error(e.error || "speech-error"));
      };
      r.onend = () => {
        if (!settled) reject(new Error("no-speech"));
      };
      try {
        r.start();
      } catch (err) {
        reject(err instanceof Error ? err : new Error("speech-start-failed"));
      }
    });
  }, []);

  const stop = useCallback(() => {
    try {
      recogRef.current?.stop();
    } catch {
      /* ignore */
    }
  }, []);

  // Cut off whatever VOX is currently saying (browser synthesis AND Sarvam audio),
  // so only one voice is ever heard at a time — the latest utterance wins.
  const stopSpeaking = useCallback(() => {
    // Also cancel a TTS request that hasn't started playing yet (the slow
    // translate+synth round-trip for a non-English reply). Otherwise its audio
    // arrives a beat later and talks OVER the mic we're about to open / the next
    // line — which is exactly what swallowed tap-to-talk commands.
    const h = ttsAbortRef.current;
    if (h) {
      h.deliberate = true;
      try {
        h.ctrl.abort();
      } catch {
        /* ignore */
      }
      ttsAbortRef.current = null;
    }
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* ignore */
    }
    const a = audioRef.current;
    if (a) {
      try {
        a.pause();
        a.src = "";
      } catch {
        /* ignore */
      }
      audioRef.current = null;
    }
  }, []);

  // Resolves when the utterance finishes (or fails), so callers can tie UI state to
  // the real end of speech rather than a length estimate.
  const speak = useCallback(
    (text: string, lang: string): Promise<void> =>
      new Promise((resolve) => {
        try {
          const synth = window.speechSynthesis;
          if (!synth || !text) return resolve();
          stopSpeaking();
          const u = new SpeechSynthesisUtterance(text);
          u.lang = lang;
          // Prefer a higher-quality voice for this language when the browser has one
          // (Google/Natural/Neural voices sound far less robotic than the default).
          const base = lang.split("-")[0];
          const voices = voicesRef.current.length ? voicesRef.current : synth.getVoices();
          const match =
            voices.find((v) => v.lang === lang && /google|natural|neural|online/i.test(v.name)) ??
            voices.find((v) => v.lang.startsWith(base) && /google|natural|neural|online/i.test(v.name)) ??
            voices.find((v) => v.lang === lang) ??
            voices.find((v) => v.lang.startsWith(base));
          if (match) u.voice = match;
          u.rate = 0.95;
          u.pitch = 1.0;
          u.onend = () => resolve();
          u.onerror = () => resolve();
          synth.speak(u);
        } catch {
          resolve();
        }
      }),
    [stopSpeaking]
  );

  // --- Sarvam path (used when the server has SARVAM_API_KEY) ---------------
  // Record the mic → /api/stt (Sarvam Saarika). Auto-stops after `maxMs`;
  // stopRecording() ends it early. The watchdog is cleared only when the promise
  // actually settles (in finish), so it also covers a stalled /api/stt fetch —
  // and the fetch itself has a timeout. The UI can never hang at "listening".
  const listenSarvam = useCallback((maxMs = 6000): Promise<VoiceResult> => {
    return new Promise((resolve, reject) => {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        reject(new Error("recording-unsupported"));
        return;
      }
      let settled = false;
      const watchdog = setTimeout(() => finish(() => reject(new Error("mic-timeout"))), maxMs + 15000);
      function finish(fn: () => void) {
        if (!settled) {
          settled = true;
          clearTimeout(watchdog);
          fn();
        }
      }

      navigator.mediaDevices
        // Ask the browser/OS for its own noise suppression, echo cancellation and gain
        // control — the cheapest, safest noise win. Plain booleans are advisory, so a
        // device that lacks one simply ignores it (never a getUserMedia rejection).
        .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
        .then((stream) => {
          const stopTracks = () => stream.getTracks().forEach((t) => t.stop());
          let rec: MediaRecorder;
          try {
            rec = new MediaRecorder(stream);
          } catch (err) {
            stopTracks();
            finish(() => reject(err instanceof Error ? err : new Error("recorder-failed")));
            return;
          }
          recorderRef.current = rec;
          const chunks: BlobPart[] = [];
          rec.ondataavailable = (e) => {
            if (e.data.size) chunks.push(e.data);
          };
          rec.onstop = async () => {
            stopTracks();
            const type = rec.mimeType || "audio/webm";
            const blob = new Blob(chunks, { type });
            if (!blob.size) {
              finish(() => reject(new Error("no-audio")));
              return;
            }
            try {
              const fd = new FormData();
              fd.append("file", blob, `audio.${extForType(type)}`);
              const res = await fetch("/api/stt", { method: "POST", body: fd, signal: AbortSignal.timeout(12000) });
              if (!res.ok) {
                finish(() => reject(new Error("stt-failed")));
                return;
              }
              const d = (await res.json()) as { transcript?: string; confidence?: number; language?: string };
              finish(() =>
                resolve({
                  transcript: d.transcript ?? "",
                  confidence: typeof d.confidence === "number" ? d.confidence : 0.9,
                  language: d.language ?? undefined,
                })
              );
            } catch (err) {
              finish(() => reject(err instanceof Error ? err : new Error("stt-error")));
            }
          };
          try {
            rec.start();
          } catch (err) {
            stopTracks();
            finish(() => reject(err instanceof Error ? err : new Error("start-failed")));
            return;
          }
          setTimeout(() => {
            try {
              if (rec.state !== "inactive") rec.stop();
            } catch {
              /* ignore */
            }
          }, maxMs);
        })
        .catch((err) => finish(() => reject(err instanceof Error ? err : new Error("mic-denied"))));
    });
  }, []);

  const stopRecording = useCallback(() => {
    try {
      if (recorderRef.current && recorderRef.current.state !== "inactive") recorderRef.current.stop();
    } catch {
      /* ignore */
    }
  }, []);

  // Speak via Sarvam Bulbul (natural Indian voice); fall back to the browser.
  // Resolves when playback ends. Crucially, a DELIBERATE interrupt (stopSpeaking from
  // a tap or a newer utterance) must NOT fall back to the browser voice — otherwise it
  // would replay the just-cancelled line and re-create the overlap. Only a genuine
  // fetch / play failure falls back.
  const speakSarvam = useCallback(
    async (text: string, lang: string): Promise<void> => {
      if (!text) return;
      stopSpeaking(); // cut any previous reply/announcement first — one voice at a time
      const ctrl = new AbortController();
      const handle = { ctrl, deliberate: false };
      ttsAbortRef.current = handle;
      const timeout = setTimeout(() => ctrl.abort(), 12000); // genuine timeout (not a deliberate cut)
      let url: string | null = null;
      try {
        const res = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, lang }),
          signal: ctrl.signal,
        });
        clearTimeout(timeout);
        if (ttsAbortRef.current === handle) ttsAbortRef.current = null; // fetch done — playback owns the cut from here
        if (!res.ok) throw new Error("tts-failed");
        const blob = await res.blob();
        url = URL.createObjectURL(blob);
        const u = url;
        const audio = new Audio(u);
        audioRef.current = audio;
        await new Promise<void>((resolve) => {
          let done = false;
          const finishOnce = (fallback: boolean) => {
            if (done) return;
            done = true;
            URL.revokeObjectURL(u);
            if (audioRef.current === audio) audioRef.current = null;
            if (fallback) void speak(text, lang).then(resolve);
            else resolve();
          };
          audio.onended = () => finishOnce(false);
          // A genuine decode error should still fall back to the browser voice; but
          // stopSpeaking() (deliberate cut) nulls audioRef first, so only fall back
          // when this is still the current audio.
          audio.onerror = () => finishOnce(audioRef.current === audio);
          audio.play().catch((err: unknown) => {
            // pause()/src="" from stopSpeaking rejects play() with AbortError, and a
            // newer utterance swaps audioRef — both are deliberate: don't fall back.
            const interrupted = (err as DOMException)?.name === "AbortError" || audioRef.current !== audio;
            finishOnce(!interrupted);
          });
        });
      } catch {
        clearTimeout(timeout);
        if (ttsAbortRef.current === handle) ttsAbortRef.current = null;
        if (url) URL.revokeObjectURL(url);
        // A DELIBERATE cut (tap-to-talk, or a newer line) must stay silent — never
        // replay the just-cancelled line through the browser voice, which is what
        // created the overlap. Only a real fetch/TTS failure or timeout falls back.
        if (handle.deliberate) return;
        await speak(text, lang);
      }
    },
    [speak, stopSpeaking]
  );

  return useMemo(
    () => ({ isSupported, listen, stop, speak, stopSpeaking, listenSarvam, stopRecording, speakSarvam }),
    [isSupported, listen, stop, speak, stopSpeaking, listenSarvam, stopRecording, speakSarvam]
  );
}
