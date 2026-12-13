import { NextResponse } from "next/server";
import { jsonError } from "@/lib/http";
import { interpret, extractAmount, likelyActions, terseAnswer, type Interpretation } from "@/lib/interpret";
import type { IntentType } from "@/lib/intents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30; // Sarvam → Gemini fallback chain; ignored locally / in Docker.

const INTENTS: IntentType[] = [
  "GO_ONLINE", "ACCEPT_ORDER", "REJECT_ORDER", "CANCEL_RIDE", "START_NAVIGATION", "MARK_PICKED_UP", "CALL_CUSTOMER",
  "MARK_DELIVERED", "RECORD_CASH", "NEXT_ORDER", "QUERY_EARNINGS", "QUERY_DISTANCE", "REPORT_HAZARD", "EMERGENCY", "UNKNOWN",
];

interface Body {
  transcript?: string;
  awaitingConfirm?: boolean;
  status?: string;
  history?: { role: string; text: string }[]; // recent conversation turns, for context
}

// Clear, unambiguous commands whose keyword == intent regardless of ride state. When
// the rule interpreter is already confident about one of these, we skip the LLM
// entirely — instant, and there's nothing for the model to add. Everything else
// (state-sensitive actions, free/contextual phrasing) still goes to the model.
const FAST_INTENTS = new Set<IntentType>([
  "ACCEPT_ORDER", "REJECT_ORDER", "GO_ONLINE", "NEXT_ORDER", "CANCEL_RIDE",
  "REPORT_HAZARD", "QUERY_EARNINGS", "QUERY_DISTANCE",
  // EMERGENCY and CALL_CUSTOMER are deliberately NOT fast: their cues are bare
  // substrings ("accident", "danger", "call") and the mic is always on, so an
  // aside like "there was an accident near Domlur" must go to the model (which has
  // ride context and the final say) — never fire SOS / dial straight from a keyword.
]);

// POST /api/interpret — turn a (multilingual) transcript into a structured intent
// BY MEANING. A rules-fast path answers clear commands instantly; anything else goes
// to the India-tuned Sarvam model (with conversation history, so it's context-aware),
// then Gemini, then rules. Keys never leave the server; failures fall back safely.
export async function POST(request: Request) {
  // Bound the payload (mirrors the cap on /api/stt): `history` is client-supplied and
  // parsed in full, so reject an oversized body before JSON.parse.
  const len = Number(request.headers.get("content-length") || 0);
  if (len > 64 * 1024) return jsonError("Payload too large", 413);
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return jsonError("Invalid JSON body", 400);
  }
  const transcript = (body.transcript ?? "").trim().slice(0, 500);
  if (!transcript) return jsonError("Missing 'transcript'", 400);
  // Clamp history to a few short turns regardless of what the client sent.
  body.history = Array.isArray(body.history)
    ? body.history.slice(-6).map((h) => ({ role: String(h?.role ?? "").slice(0, 12), text: String(h?.text ?? "").slice(0, 200) }))
    : [];

  const rules = interpret(transcript, { awaitingConfirm: body.awaitingConfirm });
  // A plain pass (no confirm bias) tells us whether an actual COMMAND keyword is
  // present in the phrase. This drives two things: `keyword` (acted on even when STT
  // confidence is low — a command buried in background chatter must still fire), and
  // the "bare no" guard below (a negation with no command never triggers an action).
  const plain = body.awaitingConfirm ? interpret(transcript) : rules;
  const keyword = plain.intent !== "UNKNOWN";
  const answer = terseAnswer(transcript);

  // (0) DEFER — "not yet / still waiting / hold on" — beats everything and never acts.
  // Decided by rules, model never consulted, in or out of a read-back.
  if (rules.isDefer) {
    return NextResponse.json({ intent: "UNKNOWN", isDefer: true, keyword: false, source: "defer", transcript });
  }
  // (1) A yes/no read-back is DECIDED BY RULES, never the model. The LLM has mapped a
  // bare "no" back onto the pending action; rules check NO before YES, so "no" (or any
  // non-yes) can never be read as a confirmation. This is the cash-confirm fix.
  if (body.awaitingConfirm && (rules.isNo || rules.isYes)) {
    return NextResponse.json({ ...rules, keyword, source: "confirm-rule", transcript });
  }
  // (2) A clear, terse "no" that carries NO command never executes anything — in any
  // state. Stops "no" at the drop (or anywhere) from being mapped to the likely action.
  if (answer === "no" && !keyword) {
    return NextResponse.json({ intent: "UNKNOWN", amount: 0, isNo: true, keyword: false, source: "answer-no", transcript });
  }

  const sarvam = process.env.SARVAM_API_KEY?.trim();
  const gemini = process.env.GEMINI_API_KEY?.trim();

  // Fast path: a clearly-keyworded, unambiguous intent → skip the LLM round-trip.
  // (Only matters when a model is configured; keyless already returns rules.)
  if ((sarvam || gemini) && !body.awaitingConfirm && FAST_INTENTS.has(rules.intent)) {
    return NextResponse.json({ ...rules, keyword, source: "rules-fast", transcript });
  }

  // If the model whiffs (UNKNOWN) but a command keyword IS present in the phrase,
  // fall back to the rule intent rather than asking the rider to repeat — the whole
  // point of issue 4: "if the correct text is included in the phrase, consider it."
  const orRules = (m: Interpretation): Interpretation =>
    m.intent === "UNKNOWN" && keyword && !m.isDefer ? { ...plain, isYes: m.isYes, isNo: m.isNo } : m;

  if (sarvam) {
    try {
      const s = await interpretWithSarvam(transcript, body, sarvam);
      if (s) return NextResponse.json({ ...orRules(s), keyword, source: "sarvam", transcript });
    } catch (e) {
      console.error("[interpret] sarvam failed, trying next:", e);
    }
  }
  if (gemini) {
    try {
      const g = await interpretWithGemini(transcript, body, gemini);
      if (g) return NextResponse.json({ ...orRules(g), keyword, source: "gemini", transcript });
    } catch (e) {
      console.error("[interpret] gemini failed, falling back to rules:", e);
    }
  }
  return NextResponse.json({ ...rules, keyword, source: "rules", transcript });
}

// Recent conversation as a short text block, so the model can resolve context
// ("call them", "how far now", continuations) instead of treating each line fresh.
function historyLine(body: Body): string {
  const h = (body.history ?? []).slice(-6);
  if (!h.length) return "";
  const lines = h.map((t) => `${t.role === "vox" ? "VOX" : "Rider"}: ${String(t.text).slice(0, 120)}`).join("\n");
  return `\nRecent conversation (for context):\n${lines}`;
}

const SYSTEM = `You map an Indian delivery rider's spoken command to ONE intent by MEANING.
The rider may speak English, Hindi, Kannada, Tamil, Telugu, or any Indian language, or mix them (Hinglish, Kannada-English, etc.) — understand intent, not exact words.
Intents: ${JSON.stringify(INTENTS)}.
Guidance: GO_ONLINE = the rider wants to start receiving rides ("go online", "start"). ACCEPT_ORDER / REJECT_ORDER = take or decline the current ride request. QUERY_EARNINGS = asking how much they've earned/made. QUERY_DISTANCE = asking how far the pickup or drop is. CANCEL_RIDE = cancel the current request.
Use the recent conversation (if given) to resolve context — follow-ups, pronouns ("call them", "how far now"), and corrections ("no, I meant…"). Riders speak casually and don't use fixed keywords; infer intent from meaning and the current ride state.
For cash, extract the rupee amount as a number. If the rider is answering a yes/no confirmation, set isYes or isNo.
If the rider is saying they are NOT ready yet — "not yet", "still waiting", "hold on", "haven't collected/picked up/delivered", "give me a minute" — set isDefer:true and intent UNKNOWN. Defer means WAIT; it is NOT a yes, a no, or a command.
Reply with ONLY compact JSON: {"intent":"...","amount":<number>,"isYes":<bool>,"isNo":<bool>,"isDefer":<bool>}. Omit fields that don't apply. Use UNKNOWN if genuinely unclear.`;

function ctxLine(body: Body): string {
  const likely = likelyActions(body.status);
  const likelyStr = likely.length ? ` Given this state, the most likely commands right now are: ${likely.join(", ")} — prefer these when the wording is ambiguous (e.g. after DELIVERED, "collect"/"collect maadide"/"cash togondidini" means RECORD_CASH, not pickup).` : "";
  return `Current order status: ${body.status ?? "unknown"}.${likelyStr}${body.awaitingConfirm ? " The rider is answering a yes/no read-back for a cash amount." : ""}`;
}

function parseModelJson(text: string, transcript: string): Interpretation {
  const match = text.match(/\{[\s\S]*\}/);
  const parsed = match ? (JSON.parse(match[0]) as Partial<Interpretation>) : {};
  const intent = (INTENTS.includes(parsed.intent as IntentType) ? parsed.intent : "UNKNOWN") as IntentType;
  const amount =
    typeof parsed.amount === "number" && Number.isFinite(parsed.amount) ? Math.round(parsed.amount) : extractAmount(transcript);
  return { intent, amount, isYes: parsed.isYes === true, isNo: parsed.isNo === true, isDefer: parsed.isDefer === true, transcript };
}

async function withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    return await fn(c.signal);
  } finally {
    clearTimeout(t);
  }
}

async function interpretWithSarvam(transcript: string, body: Body, key: string): Promise<Interpretation | null> {
  return withTimeout(async (signal) => {
    const res = await fetch("https://api.sarvam.ai/v1/chat/completions", {
      method: "POST",
      headers: { "api-subscription-key": key, "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        model: "sarvam-105b",
        temperature: 0,
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: `${ctxLine(body)}${historyLine(body)}\nRider just said: "${transcript}"` },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const text: string | undefined = data?.choices?.[0]?.message?.content;
    return text ? parseModelJson(text, transcript) : null;
  }, 7000);
}

async function interpretWithGemini(transcript: string, body: Body, key: string): Promise<Interpretation | null> {
  return withTimeout(async (signal) => {
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${SYSTEM}\n${ctxLine(body)}${historyLine(body)}\nRider just said: "${transcript}"` }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0 },
        }),
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const text: string | undefined = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    return text ? parseModelJson(text, transcript) : null;
  }, 6000);
}
