import { NextResponse } from "next/server";
import { jsonError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// VOX has ONE consistent voice (rohan), with the rest as fallbacks: if a reply fails
// to synthesize (bad response / timeout) we try the next voice before giving up and
// letting the client drop to the browser. SARVAM_SPEAKER overrides the ordered list
// (first = primary). Read per-request so it reflects config added at runtime.
function speakerPool(): string[] {
  return (process.env.SARVAM_SPEAKER?.trim() || "rohan,rahul,tanya")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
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
  // enable_preprocessing gives better prosody on numbers/English in mixed text; a
  // slightly slower pace reads warmer. Clamp pace to Bulbul's 0.3–3 range so a
  // typo'd SARVAM_PACE can't 502 every call into the robotic browser fallback.
  const pace = Math.min(3, Math.max(0.3, Number(process.env.SARVAM_PACE) || 0.95));
  const pool = speakerPool();
  // Try the primary voice; on a failure, fall back to the next voice before giving
  // up. Normally only the first (rohan) runs, so it stays one call per reply.
  let lastDetail: unknown = "no speaker configured";
  for (const speaker of pool) {
    try {
      const res = await fetch("https://api.sarvam.ai/text-to-speech", {
        method: "POST",
        headers: { "api-subscription-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({ text, target_language_code: lang, speaker, model: "bulbul:v3", enable_preprocessing: true, pace }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        lastDetail = await res.text();
        continue; // try the next voice
      }
      const data = (await res.json()) as { audios?: string[] };
      const b64 = data.audios?.[0];
      if (!b64) {
        lastDetail = "no audio returned";
        continue;
      }
      return new NextResponse(Buffer.from(b64, "base64"), { headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store", "X-VOX-Speaker": speaker } });
    } catch (e) {
      lastDetail = e; // network/timeout → try the next voice
    }
  }
  return jsonError("TTS failed", 502, lastDetail);
}
