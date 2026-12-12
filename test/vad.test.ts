import { test } from "node:test";
import assert from "node:assert/strict";
import { createVad, DEFAULT_VAD } from "../lib/vad";

// Feed a VAD a scripted energy trace at a fixed frame interval and collect its events.
function run(frames: { rms: number; ms: number }[], cfg = {}) {
  const vad = createVad(cfg);
  const events = [];
  for (const f of frames) {
    const e = vad.push(f.rms, f.ms);
    if (e) events.push(e);
  }
  return { events, vad };
}

// Build a trace: `ms` of silence (low rms), then `speechMs` of speech (high rms),
// then `tailMs` of silence — at 20ms frames.
function trace(silenceMs: number, speechMs: number, tailMs: number, speechRms = 0.2, noiseRms = 0.004) {
  const frames: { rms: number; ms: number }[] = [];
  let t = 0;
  const step = 20;
  for (; t < silenceMs; t += step) frames.push({ rms: noiseRms, ms: t });
  const sEnd = t + speechMs;
  for (; t < sEnd; t += step) frames.push({ rms: speechRms, ms: t });
  const end = t + tailMs;
  for (; t < end; t += step) frames.push({ rms: noiseRms, ms: t });
  return frames;
}

test("a clear utterance produces exactly one speech-start then one speech-end", () => {
  const { events } = run(trace(500, 1000, 1500));
  const starts = events.filter((e) => e.type === "speech-start");
  const ends = events.filter((e) => e.type === "speech-end");
  assert.equal(starts.length, 1, "one start");
  assert.equal(ends.length, 1, "one end");
  assert.equal(events.filter((e) => e.type === "speech-abort").length, 0);
});

test("pure background noise never opens a segment", () => {
  const frames = [];
  for (let t = 0; t < 4000; t += 20) frames.push({ rms: 0.006, ms: t });
  const { events } = run(frames);
  assert.equal(events.length, 0, "no speech events on steady low noise");
});

test("a brief click (below minSpeechMs) is aborted, not emitted as speech", () => {
  // 120ms of speech — long enough to open (enterMs 140? no) — use a spike that opens
  // then dies immediately. Make it just past enterMs but under minSpeechMs.
  const { events } = run(trace(500, 200, 1500));
  const ends = events.filter((e) => e.type === "speech-end");
  const aborts = events.filter((e) => e.type === "speech-abort");
  // 200ms speech < minSpeechMs(320) → must abort, never a real end.
  assert.equal(ends.length, 0, "no speech-end for a sub-minimum blip");
  assert.equal(aborts.length, 1, "one abort");
});

test("a mid-utterance pause shorter than hangover does NOT split the segment", () => {
  // speech 400ms, 300ms gap (< hangover 650), speech 400ms → one segment.
  const frames: { rms: number; ms: number }[] = [];
  let t = 0;
  const push = (ms: number, rms: number) => { for (let e = t + ms; t < e; t += 20) frames.push({ rms, ms: t }); };
  push(500, 0.004); // lead silence
  push(400, 0.2); // speech
  push(300, 0.004); // short pause
  push(400, 0.2); // speech again
  push(1200, 0.004); // trailing silence
  const { events } = run(frames);
  assert.equal(events.filter((e) => e.type === "speech-start").length, 1, "still one start");
  assert.equal(events.filter((e) => e.type === "speech-end").length, 1, "still one end");
});

test("speech-end trims the hangover tail and includes pre-roll in the slice", () => {
  const { events } = run(trace(600, 1000, 1500));
  const end = events.find((e) => e.type === "speech-end");
  assert.ok(end && end.type === "speech-end");
  if (end.type === "speech-end") {
    // Onset is ~600ms; slice starts prerollMs(250) earlier.
    assert.ok(end.sliceFromMs <= end.startAt, "slice begins at or before onset");
    assert.ok(end.startAt - end.sliceFromMs <= DEFAULT_VAD.prerollMs + 1, "pre-roll bounded");
    // End is near silence onset (~1600ms), NOT the far end of the trailing silence.
    assert.ok(end.endAt < 1900, `endAt (${end.endAt}) trimmed near silence onset`);
    assert.ok(end.endAt > end.startAt, "non-empty segment");
  }
});

test("a stuck-open loud mic is force-closed at maxSpeechMs", () => {
  const frames = [];
  for (let t = 0; t < 400; t += 20) frames.push({ rms: 0.004, ms: t });
  for (let t = 400; t < 12000; t += 20) frames.push({ rms: 0.25, ms: t }); // never stops
  const { events } = run(frames);
  const end = events.find((e) => e.type === "speech-end");
  assert.ok(end && end.type === "speech-end", "force-closed");
  if (end.type === "speech-end") assert.ok(end.durationMs <= DEFAULT_VAD.maxSpeechMs + 40);
});

test("the noise floor adapts so a loud-but-steady street doesn't trigger", () => {
  // Steady elevated hum at 0.03 (above the seed absThreshold) should get absorbed into
  // the floor and stop firing, rather than reading as perpetual speech.
  const frames = [];
  for (let t = 0; t < 6000; t += 20) frames.push({ rms: 0.03, ms: t });
  const { events, vad } = run(frames, { absThreshold: 0.01 });
  // It may briefly open before the floor catches up, but it must settle: the floor
  // should rise toward the hum level and no segment should be open at the end.
  assert.ok(vad.noiseFloor > 0.02, `floor rose to the hum (${vad.noiseFloor.toFixed(3)})`);
  assert.equal(vad.speaking, false, "not stuck in speech on steady hum");
  // And actual speech ABOVE the risen floor still registers afterwards.
  const after = [];
  let t = 6000;
  for (const e2 of [0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2]) { const ev = vad.push(e2, t); if (ev) after.push(ev); t += 20; }
  assert.ok(after.some((e) => e.type === "speech-start"), "loud speech still opens over the risen floor");
});
