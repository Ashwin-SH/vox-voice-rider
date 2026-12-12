import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeWav, resample, rms } from "../lib/wav";

function u8(buf: ArrayBuffer) {
  return new Uint8Array(buf);
}
function str(buf: ArrayBuffer, off: number, len: number) {
  return String.fromCharCode(...u8(buf).slice(off, off + len));
}
function u32(buf: ArrayBuffer, off: number) {
  return new DataView(buf).getUint32(off, true);
}
function u16(buf: ArrayBuffer, off: number) {
  return new DataView(buf).getUint16(off, true);
}

test("encodeWav writes a valid 16-bit mono PCM header", () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const buf = encodeWav(samples, 16000);
  assert.equal(str(buf, 0, 4), "RIFF");
  assert.equal(str(buf, 8, 4), "WAVE");
  assert.equal(str(buf, 12, 4), "fmt ");
  assert.equal(u16(buf, 20), 1, "PCM format");
  assert.equal(u16(buf, 22), 1, "mono");
  assert.equal(u32(buf, 24), 16000, "sample rate");
  assert.equal(u16(buf, 34), 16, "bits per sample");
  assert.equal(str(buf, 36, 4), "data");
  assert.equal(u32(buf, 40), samples.length * 2, "data chunk size");
  assert.equal(buf.byteLength, 44 + samples.length * 2, "total size");
});

test("encodeWav clamps out-of-range samples to the 16-bit rails", () => {
  const buf = encodeWav(new Float32Array([2, -2]), 16000);
  const view = new DataView(buf);
  assert.equal(view.getInt16(44, true), 0x7fff, "clamped +full scale");
  assert.equal(view.getInt16(46, true), -0x8000, "clamped -full scale");
});

test("resample is a no-op when rates match", () => {
  const input = new Float32Array([1, 2, 3]);
  assert.strictEqual(resample(input, 16000, 16000), input);
});

test("resample downsamples by the correct ratio", () => {
  const input = new Float32Array(48000).fill(0.1); // 1s @ 48k
  const out = resample(input, 48000, 16000);
  assert.ok(Math.abs(out.length - 16000) <= 1, `~16000 samples, got ${out.length}`);
  // A constant signal stays constant through linear interpolation.
  assert.ok(Math.abs(out[100] - 0.1) < 1e-6);
});

test("resample preserves a ramp roughly linearly", () => {
  const input = new Float32Array(100);
  for (let i = 0; i < 100; i++) input[i] = i / 100;
  const out = resample(input, 100, 50);
  assert.ok(Math.abs(out.length - 50) <= 1);
  assert.ok(out[0] < out[out.length - 1], "monotonic ramp preserved");
});

test("rms is zero for silence and ~amplitude for a constant signal", () => {
  assert.equal(rms(new Float32Array(10)), 0);
  const r = rms(new Float32Array(10).fill(0.5));
  assert.ok(Math.abs(r - 0.5) < 1e-6);
  assert.equal(rms(new Float32Array(0)), 0, "empty frame is safe");
});
