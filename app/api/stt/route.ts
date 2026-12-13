import { NextResponse } from "next/server";
import { jsonError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30; // one STT call (≤10s); ignored locally / in Docker.

// POST /api/stt (multipart: file) -> transcript. Server-side keys only.
// Provider is chosen by which key is present (Groq's free Whisper preferred, then
// Sarvam). 503 when neither is set, so the client falls back to the browser's Web Speech.
//
// The response shape is identical whichever provider runs — { transcript, language,
// confidence } — so the whole voice pipeline downstream is provider-agnostic.

// Whisper reports the spoken language as a name ("english") or ISO code ("en"); map the
// common Indian ones to the BCP-47 tags the client speaks replies in. Unknown → en-IN.
const WHISPER_LANG: Record<string, string> = {
  english: "en-IN", en: "en-IN", hindi: "hi-IN", hi: "hi-IN", kannada: "kn-IN", kn: "kn-IN",
  tamil: "ta-IN", ta: "ta-IN", telugu: "te-IN", te: "te-IN", marathi: "mr-IN", mr: "mr-IN",
  malayalam: "ml-IN", ml: "ml-IN", gujarati: "gu-IN", gu: "gu-IN", bengali: "bn-IN", bn: "bn-IN",
  punjabi: "pa-IN", pa: "pa-IN", odia: "od-IN", oriya: "od-IN", or: "od-IN",
};

interface Stt {
  transcript: string;
  language: string | null;
  confidence: number;
}

async function transcribeGroq(bytes: ArrayBuffer, name: string, type: string, key: string): Promise<Stt> {
  const fd = new FormData();
  fd.append("file", new Blob([bytes], { type }), name);
  fd.append("model", "whisper-large-v3-turbo"); // fast + free tier; multilingual
  fd.append("response_format", "verbose_json"); // so we get the detected language
  fd.append("temperature", "0");
  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: fd,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`groq ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { text?: string; language?: string };
  const lang = data.language ? WHISPER_LANG[data.language.toLowerCase()] ?? null : null;
  // Whisper gives no ASR confidence; a mis-hear is caught downstream by the interpreter
  // returning UNKNOWN ("say it again"), so a fixed floor-clearing value is fine.
  return { transcript: (data.text ?? "").trim(), language: lang, confidence: 0.9 };
}

async function transcribeSarvam(bytes: ArrayBuffer, name: string, type: string, key: string): Promise<Stt> {
  const fd = new FormData();
  fd.append("file", new Blob([bytes], { type }), name);
  fd.append("model", "saarika:v2.5");
  const res = await fetch("https://api.sarvam.ai/speech-to-text", {
    method: "POST",
    headers: { "api-subscription-key": key },
    body: fd,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`sarvam ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { transcript?: string; language_code?: string; language_probability?: number };
  return {
    transcript: data.transcript ?? "",
    language: data.language_code ?? null,
    // NOTE: Sarvam returns language-detection probability, not ASR confidence — a coarse floor only.
    confidence: typeof data.language_probability === "number" ? data.language_probability : 0.9,
  };
}

export async function POST(request: Request) {
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const sarvamKey = process.env.SARVAM_API_KEY?.trim();
  if (!groqKey && !sarvamKey) return jsonError("No STT provider configured", 503);

  let file: FormDataEntryValue | null;
  try {
    const form = await request.formData();
    file = form.get("file");
  } catch {
    return jsonError("Expected multipart form with 'file'", 400);
  }
  if (!(file instanceof Blob)) return jsonError("Missing audio 'file'", 400);
  if (file.size > 10_000_000) return jsonError("Audio too large", 413); // ~>60s; cap a public endpoint

  // Preserve the filename/extension (our pipeline→wav, Chrome→webm, Safari→mp4) but STRIP
  // the codec parameter — providers accept "audio/webm" yet reject "audio/webm;codecs=opus".
  const name = file instanceof File && file.name ? file.name : "audio.webm";
  const baseType = (file.type || "audio/webm").split(";")[0];
  const bytes = await file.arrayBuffer();

  try {
    const out = groqKey
      ? await transcribeGroq(bytes, name, baseType, groqKey)
      : await transcribeSarvam(bytes, name, baseType, sarvamKey as string);
    return NextResponse.json(out);
  } catch (e) {
    return jsonError("STT failed", 502, e);
  }
}
