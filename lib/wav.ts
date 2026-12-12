// PCM → WAV (16-bit mono) and a simple resampler.
//
// Why WAV and not the MediaRecorder webm/mp4 blob the tap path uses: the always-on
// pipeline cuts ONE utterance out of a continuous PCM buffer. A webm/Opus container
// can't be sliced at arbitrary points (frames aren't independently decodable), but a
// Float32 sample buffer can — so we buffer raw PCM, slice the segment, and wrap it in
// a WAV header here. Sarvam Saarika accepts 16 kHz mono WAV, and /api/stt already
// labels the upload by extension, so nothing server-side changes.
//
// Pure and DOM-free: unit-testable, and identical in the browser and in Node.

// Linear-interpolation resample. Good enough for speech STT and dependency-free.
// If inRate === outRate the input is returned as-is.
export function resample(input: Float32Array, inRate: number, outRate: number): Float32Array {
  if (inRate === outRate || input.length === 0) return input;
  const ratio = inRate / outRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcPos = i * ratio;
    const i0 = Math.floor(srcPos);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = srcPos - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

// Encode mono Float32 samples (-1..1) as a 16-bit PCM WAV. Returns the full file bytes.
export function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const bytesPerSample = 2;
  const blockAlign = bytesPerSample; // mono
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true); // chunk size
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // subchunk1 size (PCM)
  view.setUint16(20, 1, true); // audio format = PCM
  view.setUint16(22, 1, true); // channels = mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  // Float (-1..1) → signed 16-bit, clamped so clipping wraps safely to the rails.
  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    let v = samples[i];
    if (v > 1) v = 1;
    else if (v < -1) v = -1;
    view.setInt16(offset, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    offset += bytesPerSample;
  }
  return buffer;
}

// Root-mean-square energy of a frame (0..1-ish for normalized input). The VAD's unit.
export function rms(frame: Float32Array): number {
  if (frame.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}
