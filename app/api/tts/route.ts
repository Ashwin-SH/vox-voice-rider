import { NextResponse } from "next/server";
import { jsonError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Translate (≤8s) + synthesize (≤10s) can exceed a serverless platform's 10s
// default. Ignored locally / in Docker; used by Vercel et al.
export const maxDuration = 30;

// VOX has ONE consistent voice (rohan), with the rest as fallbacks: if a reply fails
// to synthesize (bad response / timeout) we try the next voice before giving up and
// letting the client drop to the browser. SARVAM_SPEAKER overrides the ordered list
// (first = primary). Read per-request so it reflects config added at runtime.
function speakerPool(): string[] {
  const p = (process.env.SARVAM_SPEAKER?.trim() || "rohan,rahul,tanya")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return p.length ? p : ["rohan"]; // never an empty pool (e.g. a malformed env value)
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
  // enable_preprocessing gives better prosody on numbers/English in mixed text.
  // Pace a touch above 1 reads briskly but stays clear (riders are on the move and
  // the offer window is short); loudness >1 keeps it audible over traffic. Both are
  // clamped to Bulbul's 0.3–3 range so a typo'd env value can't 502 every call into
  // the robotic browser fallback.
  const pace = Math.min(3, Math.max(0.3, Number(process.env.SARVAM_PACE) || 1.1));
  const loudness = Math.min(3, Math.max(0.3, Number(process.env.SARVAM_LOUDNESS) || 1.4));
  const pool = speakerPool();
  // Try the primary voice; fall back to the next ONLY for a speaker-specific failure
  // (HTTP 400 = bad/unavailable speaker, or an empty audio payload). A 401/403/429
  // or a network/timeout isn't speaker-specific — retrying a different voice would
  // just triple the load while Sarvam is throttling, so we stop and let the client
  // fall back to the browser. Normally only the first voice (rohan) runs.
  let lastDetail: unknown = "no speaker configured";
  for (const speaker of pool) {
    let res: Response;
    try {
      res = await fetch("https://api.sarvam.ai/text-to-speech", {
        method: "POST",
        headers: { "api-subscription-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({ text, target_language_code: lang, speaker, model: "bulbul:v3", enable_preprocessing: true, pace, loudness }),
        signal: AbortSignal.timeout(10000),
      });
    } catch (e) {
      lastDetail = e; // network/timeout — not speaker-specific, don't hammer
      break;
    }
    if (res.ok) {
      const data = (await res.json()) as { audios?: string[] };
      const b64 = data.audios?.[0];
      if (b64) {
        return new NextResponse(Buffer.from(b64, "base64"), { headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store", "X-VOX-Speaker": speaker } });
      }
      lastDetail = "no audio returned"; // odd but speaker-specific enough to retry
      continue;
    }
    lastDetail = await res.text();
    if (res.status !== 400) break; // 401/403/429/5xx → not speaker-specific, stop
    // 400 → likely a bad/unavailable speaker name; try the next one.
  }
  return jsonError("TTS failed", 502, lastDetail);
}
