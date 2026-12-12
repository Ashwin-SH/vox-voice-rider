// Voice Activity Detection — a pure, framework-free state machine.
//
// It consumes a stream of short-term RMS energy frames (0..1) with timestamps and
// emits speech-segment boundaries. It owns NO audio and NO browser APIs, so it runs
// identically in the browser pipeline and in unit tests (feed it a synthetic energy
// trace, assert the events). The hook that wraps a real mic (useLiveListenVad) maps
// the emitted timestamps back to buffered PCM.
//
// Why energy-based (not neural): it needs no model/dependency, runs in microseconds,
// and — paired with the browser's own noiseSuppression on the capture stream — is
// enough to tell "the rider is speaking" from "road/traffic hum". The noise floor is
// tracked adaptively, so a loud street just raises the bar rather than firing
// constantly. A proper neural VAD can slot in later behind the same event contract.

export interface VadConfig {
  absThreshold: number; // absolute RMS a frame must beat to count as speech (0..1)
  floorRatio: number; // ...OR beat noiseFloor * floorRatio, whichever is higher
  floorAdapt: number; // EMA weight for tracking the ambient noise floor during silence
  enterMs: number; // sustained speech frames needed to OPEN a segment (debounce horns/clicks)
  hangoverMs: number; // sustained silence needed to CLOSE a segment (ride out mid-word pauses)
  minSpeechMs: number; // segments shorter than this are discarded as noise, not sent to STT
  maxSpeechMs: number; // hard cap so a stuck-open mic can't record forever
  prerollMs: number; // extra audio kept BEFORE speech onset so the first syllable isn't clipped
}

// Tuned for a phone mic in traffic with browser noiseSuppression already on. Every
// value is overridable by the caller so it can be tuned against real noisy audio.
export const DEFAULT_VAD: VadConfig = {
  absThreshold: 0.018,
  floorRatio: 2.2,
  floorAdapt: 0.05,
  enterMs: 120,
  hangoverMs: 450,
  minSpeechMs: 320,
  maxSpeechMs: 8000,
  prerollMs: 250,
};

export type VadEvent =
  | { type: "speech-start"; at: number }
  // A completed utterance. [startAt, endAt] are timestamps into the caller's buffer;
  // sliceFromMs already subtracts the pre-roll so the caller just cuts [sliceFromMs, endAt].
  | { type: "speech-end"; startAt: number; endAt: number; sliceFromMs: number; durationMs: number }
  // Opened but too short to be real speech → caller drops the buffered audio, no STT call.
  | { type: "speech-abort"; startAt: number; at: number };

export interface Vad {
  // Feed one frame. `rms` is 0..1, `tMs` is a monotonically increasing timestamp (ms).
  // Returns an event when a boundary is crossed this frame, else null.
  push(rms: number, tMs: number): VadEvent | null;
  reset(): void;
  // Current adaptive noise floor and whether a segment is open — for the live meter/UI.
  readonly noiseFloor: number;
  readonly speaking: boolean;
}

export function createVad(config: Partial<VadConfig> = {}): Vad {
  const cfg: VadConfig = { ...DEFAULT_VAD, ...config };
  let noiseFloor = cfg.absThreshold / cfg.floorRatio; // seed so we don't fire on the first loud frame
  let speaking = false;
  let speechStartAt = 0;
  let aboveSince: number | null = null; // first frame of the candidate onset (not yet confirmed)
  let belowSince: number | null = null; // first frame of the candidate trailing silence

  const api: Vad = {
    get noiseFloor() {
      return noiseFloor;
    },
    get speaking() {
      return speaking;
    },
    reset() {
      noiseFloor = cfg.absThreshold / cfg.floorRatio;
      speaking = false;
      speechStartAt = 0;
      aboveSince = null;
      belowSince = null;
    },
    push(rms, tMs) {
      const threshold = Math.max(cfg.absThreshold, noiseFloor * cfg.floorRatio);
      const isSpeech = rms > threshold;

      if (!speaking) {
        // Track the ambient floor only while we're NOT in speech, so a shout doesn't
        // drag the floor up and deafen the detector afterwards.
        noiseFloor = noiseFloor * (1 - cfg.floorAdapt) + rms * cfg.floorAdapt;

        if (isSpeech) {
          if (aboveSince === null) aboveSince = tMs;
          if (tMs - aboveSince >= cfg.enterMs) {
            speaking = true;
            speechStartAt = aboveSince;
            belowSince = null;
            aboveSince = null;
            return { type: "speech-start", at: speechStartAt };
          }
        } else {
          aboveSince = null; // onset must be CONTINUOUS; a gap resets the debounce
        }
        return null;
      }

      // --- a segment is open ---
      // Slow upward floor creep ONLY when the frame is barely above the bar — that's
      // the signature of steady noise that slipped through onset (a constant hum), not
      // a real voice sitting well above threshold. It lets such a segment raise its own
      // floor and self-close, while genuine (louder) speech never triggers the creep,
      // so a long sentence is never clipped.
      if (rms < threshold * 1.4) {
        const slow = cfg.floorAdapt * 0.15;
        noiseFloor = noiseFloor * (1 - slow) + rms * slow;
      }

      if (isSpeech) {
        belowSince = null;
      } else if (belowSince === null) {
        belowSince = tMs;
      }

      const forcedEnd = tMs - speechStartAt >= cfg.maxSpeechMs;
      const hungOut = belowSince !== null && tMs - belowSince >= cfg.hangoverMs;

      if (forcedEnd || hungOut) {
        // The utterance really ended at the moment silence began (belowSince), not now —
        // trimming the hangover tail keeps road noise out of what STT hears.
        const endAt = forcedEnd ? tMs : (belowSince as number);
        const durationMs = endAt - speechStartAt;
        const startAt = speechStartAt;
        speaking = false;
        speechStartAt = 0;
        belowSince = null;
        aboveSince = null;
        if (durationMs < cfg.minSpeechMs) {
          return { type: "speech-abort", startAt, at: endAt };
        }
        return {
          type: "speech-end",
          startAt,
          endAt,
          sliceFromMs: Math.max(0, startAt - cfg.prerollMs),
          durationMs,
        };
      }
      return null;
    },
  };
  return api;
}
