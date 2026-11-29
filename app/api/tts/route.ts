import { NextResponse } from "next/server";
import { jsonError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// VOX draws its voice from a pool (SARVAM_SPEAKER, comma-separated; a single name
// pins one voice). `lastSpeaker` is module-level so the choice persists across
// requests and never repeats twice in a row. The pool itself is read per-request
// (like the rest of the app reads env), so it reflects a key/config added at runtime.
let lastSpeaker: string | null = null;

function speakerPool(): string[] {
  return (process.env.SARVAM_SPEAKER?.trim() || "tanya,rahul,rohan")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function pickSpeaker(pool: string[]): string {
  if (pool.length <= 1) return pool[0] ?? "priya";
  const choices = pool.filter((s) => s !== lastSpeaker);
  const c = choices.length ? choices : pool;
  const s = c[Math.floor(Math.random() * c.length)];
  lastSpeaker = s;
  return s;
}

// POST /api/tts { text, lang } -> Sarvam Bulbul audio (WAV). Server-side key.
// 503 when no key, so the client falls back to the browser's speech synthesis.
export async function POST(request: Request) {
  const key = process.env.SARVAM_API_KEY?.trim();
  if (!key) return jsonError("Sarvam not configured", 503);
  let body: { text?: string; lang?: string };
  try {
    body = (await request.json()) as { text?: string; lang?: string };
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  let text = (body.text ?? "").trim().slice(0, 500);
  const lang = body.lang ?? "en-IN";
  if (!text) return jsonError("Missing 'text'", 400);
  // Reply in the rider's language: translate the English feedback first (keep
  // English on any failure), then speak it. So Kannada in -> Kannada out.
  if (lang !== "en-IN") {
    try {
      const tr = await fetch("https://api.sarvam.ai/translate", {
        method: "POST",
        headers: { "api-subscription-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({ input: text, source_language_code: "en-IN", target_language_code: lang, model: "sarvam-translate:v1" }),
        signal: AbortSignal.timeout(8000),
      });
      if (tr.ok) {
        const td = (await tr.json()) as { translated_text?: string };
        if (td.translated_text) text = td.translated_text;
      }
    } catch {
      /* keep English */
    }
  }
  // A different voice each reply (from the pool). enable_preprocessing gives better
  // prosody on numbers/English in mixed text; a slightly slower pace reads warmer.
  const speaker = pickSpeaker(speakerPool());
  // Clamp to Bulbul's accepted range so a typo'd SARVAM_PACE can't 502 the call
  // (which would silently fall back to the robotic browser voice).
  const pace = Math.min(3, Math.max(0.3, Number(process.env.SARVAM_PACE) || 0.95));
  try {
    const res = await fetch("https://api.sarvam.ai/text-to-speech", {
      method: "POST",
      headers: { "api-subscription-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ text, target_language_code: lang, speaker, model: "bulbul:v3", enable_preprocessing: true, pace }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return jsonError("TTS failed", 502, await res.text());
    const data = (await res.json()) as { audios?: string[] };
    const b64 = data.audios?.[0];
    if (!b64) return jsonError("No audio returned", 502);
    return new NextResponse(Buffer.from(b64, "base64"), { headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store", "X-VOX-Speaker": speaker } });
  } catch (e) {
    return jsonError("TTS error", 502, e);
  }
}
