"use client";

import { useEffect, useRef, type MutableRefObject } from "react";
import { createVad } from "@/lib/vad";
import { encodeWav, resample, rms } from "@/lib/wav";

// Always-on, hands-free listening that we fully control — the noise-robust path.
//
// Unlike useLiveListen (which hands the mic to the browser's SpeechRecognition and
// can't be filtered), this keeps OUR OWN mic stream — opened with noiseSuppression /
// echoCancellation / AGC — runs a continuous VAD on it, and sends only the detected
// speech segment to Sarvam (India-tuned) via /api/stt. No tap, no wake word; the rider
// just speaks, and road/traffic noise is gated out before it ever reaches STT.
//
// It is a drop-in for useLiveListen: same (active, lang, onUtterance, stopRef, onStatus)
// contract, ending in the SAME onUtterance callback — so the entire meaning-layer
// downstream is untouched. Two extra optional callbacks:
//   • onLevel(level, speaking) — live mic energy (0..1) for a subtle UI reaction
//   • onFatal() — capture/AudioContext is unavailable here → caller reverts to the
//     browser SpeechRecognition fallback. Nothing ever wedges.
//
// Half-duplex: the caller flips `active` false while VOX is speaking, so the whole
// stream tears down and we never transcribe VOX's own voice.
export function useLiveListenVad(
  active: boolean,
  lang: string,
  onUtterance: (transcript: string, confidence: number, language: string | undefined) => void,
  stopRef?: MutableRefObject<() => void>,
  onStatus?: (s: "listening" | "error" | "stopped") => void,
  onLevel?: (level: number, speaking: boolean) => void,
  onFatal?: () => void
) {
  const onUttRef = useRef(onUtterance);
  onUttRef.current = onUtterance;
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onLevelRef = useRef(onLevel);
  onLevelRef.current = onLevel;
  const onFatalRef = useRef(onFatal);
  onFatalRef.current = onFatal;
  const langRef = useRef(lang);
  langRef.current = lang;

  useEffect(() => {
    if (!active) return;
    if (typeof window === "undefined") return;
    const AC: typeof AudioContext | undefined =
      (window as unknown as { AudioContext?: typeof AudioContext }).AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!navigator.mediaDevices?.getUserMedia || !AC || typeof MediaRecorder === "undefined") {
      onFatalRef.current?.(); // this device can't do our pipeline → caller falls back
      return;
    }

    let stopped = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let processor: ScriptProcessorNode | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let sink: GainNode | null = null;
    let sttBusy = false; // one STT round-trip at a time; extra segments are dropped, not queued
    let sttFails = 0; // consecutive STT failures → the key is dead (e.g. no credits) → fall back

    const vad = createVad();
    // Rolling PCM buffer of recent audio, as frames tagged with their absolute sample
    // offset — so a VAD segment (given in ms) can be sliced back out, pre-roll included.
    let frames: { start: number; data: Float32Array }[] = [];
    let totalSamples = 0;

    const teardown = () => {
      stopped = true;
      try { processor?.disconnect(); } catch { /* ignore */ }
      try { source?.disconnect(); } catch { /* ignore */ }
      try { sink?.disconnect(); } catch { /* ignore */ }
      try { if (ctx && ctx.state !== "closed") void ctx.close(); } catch { /* ignore */ }
      try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
      processor = null; source = null; sink = null; ctx = null; stream = null;
      frames = [];
    };

    // Cut [fromMs, toMs] out of the rolling buffer, resample to 16k mono, send to STT.
    const sliceAndSend = (fromMs: number, toMs: number, rate: number) => {
      if (sttBusy || stopped) return;
      const fromSample = Math.max(0, Math.floor((fromMs / 1000) * rate));
      const toSample = Math.floor((toMs / 1000) * rate);
      if (toSample <= fromSample) return;
      const seg = new Float32Array(toSample - fromSample);
      let wrote = 0;
      for (const f of frames) {
        const fEnd = f.start + f.data.length;
        if (fEnd <= fromSample || f.start >= toSample) continue;
        const copyStart = Math.max(fromSample, f.start);
        const copyEnd = Math.min(toSample, fEnd);
        for (let i = copyStart; i < copyEnd; i++) seg[i - fromSample] = f.data[i - f.start];
        wrote += copyEnd - copyStart;
      }
      if (wrote < seg.length * 0.5) return; // buffer had rolled past this segment — drop it

      const pcm16k = rate === 16000 ? seg : resample(seg, rate, 16000);
      const wav = encodeWav(pcm16k, 16000);
      const blob = new Blob([wav], { type: "audio/wav" });

      sttBusy = true;
      const fd = new FormData();
      fd.append("file", blob, "audio.wav");
      fetch("/api/stt", { method: "POST", body: fd, signal: AbortSignal.timeout(12000) })
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error("stt-" + res.status))))
        .then((d: { transcript?: string; confidence?: number; language?: string }) => {
          sttFails = 0; // a reachable STT (even an empty transcript) means the key is live
          const txt = (d.transcript ?? "").trim();
          if (txt && !stopped) {
            onUttRef.current(txt, typeof d.confidence === "number" ? d.confidence : 0.9, d.language ?? undefined);
          }
        })
        .catch(() => {
          // A dropped segment never wedges the loop — the rider just repeats. But if STT
          // keeps failing (an unfunded / invalid Sarvam key returns 502 every time), stop
          // silently eating commands: hand off to the browser SpeechRecognition fallback.
          sttFails += 1;
          if (sttFails >= 2 && !stopped) {
            onFatalRef.current?.();
            teardown();
          }
        })
        .finally(() => { sttBusy = false; });
    };

    navigator.mediaDevices
      .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
      .then((s) => {
        if (stopped) { s.getTracks().forEach((t) => t.stop()); return; }
        stream = s;
        try {
          // Ask for 16k so frames are STT-ready; browsers that refuse hand back their
          // native rate and we resample per-segment instead.
          try { ctx = new AC({ sampleRate: 16000 }); } catch { ctx = new AC(); }
          const rate = ctx.sampleRate;
          source = ctx.createMediaStreamSource(s);
          processor = ctx.createScriptProcessor(1024, 1, 1);
          sink = ctx.createGain();
          sink.gain.value = 0; // processor must reach the graph to fire, but we mute it (no echo)

          processor.onaudioprocess = (e) => {
            if (stopped) return;
            const ch = e.inputBuffer.getChannelData(0);
            const copy = new Float32Array(ch); // the engine reuses its buffer — must copy
            frames.push({ start: totalSamples, data: copy });
            totalSamples += copy.length;
            // Keep ~10s so even an 8s segment plus pre-roll is always still in buffer.
            const capacity = Math.ceil(10 * rate);
            const minKeep = totalSamples - capacity;
            while (frames.length && frames[0].start + frames[0].data.length < minKeep) frames.shift();

            const energy = rms(copy);
            const tMs = (totalSamples / rate) * 1000;
            onLevelRef.current?.(Math.min(1, energy * 6), vad.speaking);
            const ev = vad.push(energy, tMs);
            if (ev && ev.type === "speech-end") sliceAndSend(ev.sliceFromMs, ev.endAt, rate);
          };

          source.connect(processor);
          processor.connect(sink);
          sink.connect(ctx.destination);
          if (ctx.state === "suspended") void ctx.resume();
          onStatusRef.current?.("listening");
        } catch {
          teardown();
          onFatalRef.current?.(); // graph setup failed → fall back
        }
      })
      .catch(() => {
        // Permission denied / no device. Report stopped; the fallback path will show the
        // same "mic blocked" state (both paths need the mic), so we don't loop.
        onStatusRef.current?.("stopped");
        onFatalRef.current?.();
      });

    // Synchronous release for a caller about to speak or start a tap capture.
    if (stopRef) stopRef.current = () => teardown();

    return () => {
      teardown();
      if (stopRef) stopRef.current = () => {};
    };
  }, [active, stopRef]);
}
