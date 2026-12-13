import type { IntentType } from "./intents";

export interface Interpretation {
  intent: IntentType;
  amount?: number;
  isYes?: boolean; // answered "yes" to a read-back
  isNo?: boolean; // answered "no" to a read-back
  isDefer?: boolean; // "not yet / still waiting / hold on" — WAIT, don't act
  transcript: string;
}

// Multilingual phrase cues — English + romanized Hindi + romanized Kannada, by
// MEANING not exact wording. This is the keyless best-effort path; when a key is
// present the Gemini interpreter (app/api/interpret) does the real understanding.
// Order matters: more specific intents first.
// Each list carries English + romanized + NATIVE-SCRIPT forms (Kannada / Hindi /
// Tamil / Telugu). The always-on browser recogniser returns native script when the
// rider picks a non-English language, so without these a "ಸ್ವೀಕರಿಸು" / "स्वीकार" never
// matched. Native stems are kept (substring match covers inflections), which is how
// VOX picks the command that matters out of a longer, noisy utterance in any language.
const CUES: { intent: IntentType; words: string[] }[] = [
  { intent: "GO_ONLINE", words: ["go online", "online ho", "start shift", "start working", "duty on", "ready for rides", "i am ready", "i'm ready", "let's go online", "ಆನ್‌ಲೈನ್", "ಶುರು ಮಾಡು", "ऑनलाइन", "शुरू करो", "ஆன்லைன்", "ఆన్‌లైన్"] },
  { intent: "QUERY_EARNINGS", words: ["how much have i earned", "how much did i earn", "how much have i made", "my earnings", "total earnings", "kitna kamaya", "kitne paise kamaye", "kamai", "estu sikthu", "estu duddu banthu", "how much today", "ಎಷ್ಟು ಸಿಕ್ತು", "ಎಷ್ಟು ದುಡ್ಡು", "ಗಳಿಕೆ", "कितना कमाया", "कमाई", "कितने पैसे", "ಎಷ್ಟು ಸಂಪಾದನೆ"] },
  { intent: "QUERY_DISTANCE", words: ["how far", "far is", "how much distance", "kitna door", "kitni door", "door hai", "eshtu doora", "eshtu dura", "estu dura", "how many km", "how many kilometre", "how many kilometer", "distance to", "ಎಷ್ಟು ದೂರ", "कितनी दूर", "कितना दूर", "எவ்வளவு தூரம்", "ఎంత దూరం"] },
  { intent: "CALL_CUSTOMER", words: ["call", "phone", "ring", "dial", "baat kar", "customer ko", "grahak", "kare maadi", "karemaadi", "call maadi", "phone karo", "customer ge call", "ಕರೆ ಮಾಡು", "ಫೋನ್ ಮಾಡು", "कॉल करो", "फ़ोन करो", "बात करो", "அழை", "కాల్ చేయి"] },
  { intent: "MARK_PICKED_UP", words: ["picked up", "pick up", "pickup", "pick ho", "uthaya", "uthaa liya", "le liya", "parcel liya", "tegond", "tagond", "pick aytu", "got the parcel", "collected parcel", "order collected", "got the food", "food ready", "order ready", "reached restaurant", "restaurant talupide", "passenger on", "passenger in", "ಪಿಕಪ್", "ತೆಗೆದುಕೊಂಡೆ", "ಪಾರ್ಸೆಲ್ ಸಿಕ್ತು", "उठा लिया", "पिकअप", "पार्सल लिया", "எடுத்துக்கொண்டேன்", "తీసుకున్నాను"] },
  { intent: "MARK_DELIVERED", words: ["deliver", "delivered", "pahuncha", "pahunchaya", "de diya", "hand over", "handover", "kottu", "kottaytu", "tagandu", "drop kar", "dropped", "delivery done", "delivery complete", "deliver aytu", "reached the drop", "reached drop", "drop reached", "at the drop", "reached the destination", "reached destination", "ಡೆಲಿವರ್", "ತಲುಪಿಸಿದೆ", "ಕೊಟ್ಟೆ", "डिलीवर", "पहुँचा दिया", "दे दिया", "கொடுத்துவிட்டேன்", "అందించాను"] },
  { intent: "RECORD_CASH", words: ["cash", "paise", "paisa", "rupaye", "rupay", "rupee", "rupees", "collected", "mil gaya", "mila", "dudu", "payment", "paid", "received", "ಹಣ", "ದುಡ್ಡು", "ನಗದು", "ಕ್ಯಾಶ್", "पैसे", "नकद", "रुपये", "कैश", "பணம்", "డబ్బు"] },
  { intent: "START_NAVIGATION", words: ["navigate", "navigation", "chalo", "nikal", "raasta dikha", "route", "go to pickup", "start nav", "hogu", "direction", "lead the way", "ದಾರಿ", "ನ್ಯಾವಿಗೇಟ್", "रास्ता", "नेविगेट", "வழி", "దారి"] },
  { intent: "NEXT_ORDER", words: ["next order", "next", "agla order", "agla", "mundina", "aage", "another order", "new order", "ಮುಂದಿನ", "अगला", "अगला ऑर्डर", "அடுத்த", "తరువాత"] },
  { intent: "REPORT_HAZARD", words: ["hazard", "traffic", "jam", "road block", "raasta kharab", "pothole", "block hai", "accident ahead"] },
  { intent: "EMERGENCY", words: ["emergency", "help me", "sos", "bachao", "danger", "accident", "madad"] },
  { intent: "REJECT_ORDER", words: ["reject", "decline", "skip", "not this one", "not interested", "mat lo", "nahi chahiye", "chhod do", "chod do", "pass this", "don't want", "dont want", "reject maadi", "beda", "beda bidu", "bekilla", "bekaagilla", "mat karo", "ignore this",
    // "reject" / "decline" spoken with an Indian accent, STT in native script.
    "ರಿಜೆಕ್ಟ್", "ಜೆಕ್ಟ್", "ಡಿಕ್ಲೈನ್", "ಸ್ಕಿಪ್", "ಬೇಡ", "ತಿರಸ್ಕರಿಸು", "ಬಿಡು", "नहीं चाहिए", "मत लो", "छोड़ दो", "रिजेक्ट", "வேண்டாம்", "వద్దు"] },
  { intent: "CANCEL_RIDE", words: ["cancel", "cancel ride", "cancel the ride", "cancel order", "ride cancel", "cancel maadi", "cancel idu", "band karo", "cancel this", "ಕ್ಯಾನ್ಸಲ್", "ಕ್ಯಾನ್ಸಲ್ ಮಾಡಿ", "ರೈಡ್ ಕ್ಯಾನ್ಸಲ್", "राइड कैंसिल", "कैंसिल करो", "कैंसिल"] },
  { intent: "ACCEPT_ORDER", words: ["accept", "le lo", "lelo", "le lenge", "haan le", "swikar", "howdu", "take it", "accept maadi", "accept karo", "order le", "yes take", "take this", "i'll take it",
    // Common speech-to-text mishears of "accept" (near-homophones) — in this rider
    // context these are always the accept command, never their literal meaning.
    "except", "excerpt", "a sept", "i accept", "ex accept",
    // Kannada "sweekar/sikar" (accept) family — "naanu sikar sithene", "e rider sikar vagithe", etc.
    // (substring match, so "sikar"/"sweekar" already cover -is/-isu/-a suffixes).
    "sikar", "sikkar", "sweekar", "swikaar", "tagotini", "tagothini", "tagonti",
    // Native script: Kannada / Hindi / Tamil / Telugu accept + take.
    "ಸ್ವೀಕರಿಸು", "ಸ್ವೀಕಾರ", "ಒಪ್ಪಿಕೊ", "ತಗೋ", "ತೆಗೆದುಕೊ", "स्वीकार", "ले लो", "ले लिया", "ஏற்றுக்கொள்", "எடுத்துக்கொள்", "అంగీకరించు", "తీసుకో",
    // The ENGLISH word "accept" spoken with an Indian accent — STT writes it in the
    // rider's script (ರೈಡ್ ಅಕ್ಸೆಪ್ಟ್ ಮಾಡಿ, एक्सेप्ट करो…). Match the invariant core
    // cluster ("ksept"/"sept") so the leading vowel (ಅ/ಎ/ಆ, अ/ए) doesn't matter.
    "ಕ್ಸೆಪ್ಟ", "ಯಾಕ್ಸೆಪ್ಟ", "क्सेप्ट", "யாக்செப்ட", "அக்செப்ட", "క్సెప్ట", "యాక్సెప్ట"] },
];

const YES = ["yes", "yeah", "yep", "haan", "haa", "ok", "okay", "sari", "howdu", "theek", "confirm", "record it", "correct", "right", "ho gaya",
  "ಹೌದು", "ಸರಿ", "हाँ", "ठीक है", "सही", "ஆம்", "சரி", "అవును", "సరే"];
const NO = ["no", "nahi", "beda", "cancel", "stop", "galat", "wrong", "mat karo",
  "ಇಲ್ಲ", "ಬೇಡ", "नहीं", "ना", "இல்லை", "வேண்டாம்", "కాదు", "వద్దు"];

// DEFER — "not yet / still waiting / hold on / give me a minute". The rider is asking
// VOX to WAIT, not to act. This is checked BEFORE every command cue, so a phrase like
// "not yet, waiting for pickup" never fires pickup just because the word "pickup" is in
// it. It's distinct from NO (a flat decline): defer means "stay on this step and wait".
// NOTE: punctuation is stripped before matching, so apostrophes are gone ("haven't"
// becomes "haven t") — use the stem "haven". Keep markers SPECIFIC to "not ready yet";
// a bare generic "wait" word (e.g. Kannada "ಇರಿ") collides with completed commands in
// a longer utterance ("wait, okay, delivered"), so those are deliberately left out.
const DEFER = [
  "not yet", "not done", "not reached", "not received", "not collected", "not there", "not now",
  "haven", "have not", "still waiting", "waiting", "wait a", "hold on",
  "one minute", "give me a minute", "two minutes", "in a bit",
  "abhi nahi", "nahi abhi", "abhi tak nahi", "ek minute", "thoda ruko", "nahi hua",
  "innu agilla", "innu illa", "aagilla", "innu baaki",
  "ಇನ್ನೂ ಆಗಿಲ್ಲ", "ಇನ್ನೂ ಇಲ್ಲ", "ಆಗಿಲ್ಲ", "ಇನ್ನೂ ಬಾಕಿ",
  "अभी नहीं", "अभी तक नहीं", "नहीं हुआ", "थोड़ा रुको",
  "இன்னும்", "ఇంకా", "ఇంకా రాలేదు",
];

// Whole-word match (t is space-padded) so short tokens like "ok" don't fire on "broke".
const hasWord = (t: string, words: string[]) => words.some((w) => t.includes(` ${w} `));

const ONES: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

// Extract a rupee amount: prefer digits; fall back to spoken English numbers,
// including the colloquial "three twenty" = 320 and "three hundred twenty" = 320.
export function extractAmount(text: string): number | undefined {
  const d = text.replace(/[,\s]/g, "").match(/(\d{2,6})/);
  if (d) return parseInt(d[1], 10);

  const toks = text.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
  let total = 0;
  let current = 0;
  let matched = false;
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i];
    if (w in ONES) {
      // "three twenty" -> 3 then a tens word -> 3*100 + 20
      if (ONES[w] <= 9 && i + 1 < toks.length && toks[i + 1] in TENS) {
        current += ONES[w] * 100 + TENS[toks[i + 1]];
        i++;
      } else {
        current += ONES[w];
      }
      matched = true;
    } else if (w in TENS) {
      current += TENS[w];
      matched = true;
    } else if (w === "hundred") {
      current = (current || 1) * 100;
      matched = true;
    } else if (w === "thousand") {
      total += (current || 1) * 1000;
      current = 0;
      matched = true;
    }
  }
  const val = total + current;
  return matched && val > 0 ? val : undefined;
}

// Pure, testable: transcript (+ whether we're waiting on a read-back) -> intent.
export function interpret(transcript: string, ctx: { awaitingConfirm?: boolean } = {}): Interpretation {
  // Lowercase + collapse punctuation to spaces, so "Yes." / "Nahi, cancel." match
  // (Sarvam returns punctuated transcripts). Digits are kept, so amounts survive.
  // Keep letters, numbers AND combining marks (\p{M}): Kannada/Devanagari/Tamil/Telugu
  // vowel signs + viramas are marks, so WITHOUT \p{M} native words get shattered
  // ("ಸ್ವೀಕರಿಸು" → "ಸ ವ ಕರ ಸ") and never match. This is why native script failed.
  const t = ` ${transcript.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim()} `;

  // DEFER wins over everything: "not yet / still waiting" must never fire a command,
  // and in a read-back it means "keep waiting", not yes/no. Checked first, in any state.
  if (hasWord(t, DEFER)) return { intent: "UNKNOWN", isDefer: true, transcript };

  if (ctx.awaitingConfirm) {
    if (hasWord(t, NO)) return { intent: "UNKNOWN", isNo: true, transcript };
    if (hasWord(t, YES)) return { intent: "RECORD_CASH", isYes: true, amount: extractAmount(t), transcript };
  }

  for (const c of CUES) {
    if (c.words.some((w) => t.includes(w))) {
      const r: Interpretation = { intent: c.intent, transcript };
      if (c.intent === "RECORD_CASH") r.amount = extractAmount(t);
      return r;
    }
  }
  return { intent: "UNKNOWN", amount: extractAmount(t), transcript };
}

// The sensible next intents for a given order state — passed to the model so it
// can disambiguate (e.g. after DELIVERED, "collect" means cash, not pickup).
export function likelyActions(status?: string): IntentType[] {
  switch (status) {
    case "AVAILABLE": return ["ACCEPT_ORDER", "REJECT_ORDER"];
    case "ACCEPTED": return ["START_NAVIGATION", "MARK_PICKED_UP", "CALL_CUSTOMER"];
    case "NAVIGATING_PICKUP": return ["MARK_PICKED_UP", "CALL_CUSTOMER"];
    case "PICKED_UP": return ["START_NAVIGATION", "MARK_DELIVERED", "CALL_CUSTOMER"];
    case "NAVIGATING_DROP": return ["MARK_DELIVERED", "CALL_CUSTOMER"];
    case "DELIVERED": return ["RECORD_CASH"];
    case "PAID": return ["NEXT_ORDER"];
    default: return [];
  }
}

// A terse answer — one or two words. Gates the HANDS-FREE cash read-back confirm:
// the model has already decided this utterance is a "yes" (isYes) and it works in
// any script, so terseness is the only extra signal needed to require a DELIBERATE,
// standalone yes. A rider's "haan theek hai" / "हाँ ठीक है" said to the customer is
// 3 words → rejected, while a one-word "yes" / "ಹೌದು" / "हाँ" / "ஆம்" / "అవును"
// passes. Script-agnostic on purpose — no per-language lexicon to keep in sync.
export function isTerseConfirm(transcript: string): boolean {
  const words = transcript.trim().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 2;
}

// A short, unambiguous yes/no answer (any of the supported languages). Returns "no"
// when a negation is present (checked FIRST, so "no" is never read as "yes"), "yes"
// for a clear affirmation, else null. Deterministic — used to decide a read-back
// answer ourselves instead of trusting the LLM, which has mapped a bare "no" back to
// the pending action. Terse (≤3 words) so a "no" buried in a long sentence to the
// customer doesn't accidentally cancel.
export function terseAnswer(transcript: string): "yes" | "no" | null {
  const t = ` ${transcript.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim()} `;
  const words = t.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 3) return null;
  if (hasWord(t, NO)) return "no";
  if (hasWord(t, YES)) return "yes";
  return null;
}
