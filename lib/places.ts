// Preset Bengaluru locations + a keyless fare engine.
//
// Why preset (not Google Maps geocoding): it keeps VOX's "one command, no keys, just
// works" promise — no billed Maps key, no network/quota dependency that can fail on
// stage. Distance is the real great-circle (haversine) between known coordinates, so
// the fare is genuinely dynamic per route (never a flat ₹320). Each place carries
// aliases (English + romanized + native scripts) so a customer can *say* the route and
// we match it against this bounded list — reliable, unlike open-ended speech geocoding.

import { distanceMeters } from "./geo";

export interface Place {
  id: string;
  name: string;   // display label
  area: string;   // short subtitle
  lat: number;
  lng: number;
  aliases: string[]; // lowercase spoken forms we match against (en + romanized + native)
}

// Real-ish Bengaluru coordinates, consistent with the seed scenario in lib/db.ts.
export const PLACES: Place[] = [
  { id: "koramangala", name: "Koramangala", area: "South-east", lat: 12.9352, lng: 77.6245,
    aliases: ["koramangala", "koramangla", "ಕೋರಮಂಗಲ", "कोरमंगला"] },
  { id: "hsr", name: "HSR Layout", area: "South-east", lat: 12.9116, lng: 77.6389,
    aliases: ["hsr", "hsr layout", "h s r", "ಎಚ್ಎಸ್ಆರ್", "एचएसआर"] },
  { id: "indiranagar", name: "Indiranagar", area: "East", lat: 12.9719, lng: 77.6412,
    aliases: ["indiranagar", "indira nagar", "ಇಂದಿರಾನಗರ", "इंदिरानगर"] },
  { id: "jayanagar", name: "Jayanagar", area: "South", lat: 12.925, lng: 77.5938,
    aliases: ["jayanagar", "jaya nagar", "ಜಯನಗರ", "जयनगर"] },
  { id: "btm", name: "BTM Layout", area: "South", lat: 12.9166, lng: 77.6101,
    aliases: ["btm", "btm layout", "b t m", "ಬಿಟಿಎಂ", "बीटीएम"] },
  { id: "mgroad", name: "MG Road", area: "Central", lat: 12.9757, lng: 77.6069,
    aliases: ["mg road", "m g road", "emgee road", "ಎಂಜಿ ರೋಡ್", "एमजी रोड"] },
  { id: "domlur", name: "Domlur", area: "East", lat: 12.9609, lng: 77.6387,
    aliases: ["domlur", "domloor", "ಡೊಮ್ಲೂರ್", "डोमलूर"] },
  { id: "marathahalli", name: "Marathahalli", area: "East", lat: 12.9568, lng: 77.7011,
    aliases: ["marathahalli", "marathalli", "ಮಾರತಹಳ್ಳಿ", "मराठाहल्ली"] },
  { id: "whitefield", name: "Whitefield", area: "Far east", lat: 12.9698, lng: 77.7499,
    aliases: ["whitefield", "white field", "ವೈಟ್‌ಫೀಲ್ಡ್", "व्हाइटफील्ड"] },
  { id: "ecity", name: "Electronic City", area: "Far south", lat: 12.8452, lng: 77.6602,
    aliases: ["electronic city", "e city", "ecity", "ಎಲೆಕ್ಟ್ರಾನಿಕ್ ಸಿಟಿ", "इलेक्ट्रॉनिक सिटी"] },
];

export function placeById(id: string): Place | undefined {
  return PLACES.find((p) => p.id === id);
}

export function distanceKm(from: Place, to: Place): number {
  return Math.round((distanceMeters(from, to) / 1000) * 10) / 10;
}

// --- Fare engine (keyless, deterministic) --------------------------------------
// Believable Bengaluru auto/cab pricing: a base fare + a per-km rate, floored at a
// minimum, rounded to the nearest ₹5. Different routes → clearly different fares.
export const FARE = { base: 30, perKm: 14, min: 45, roundTo: 5 };

export function fareFor(km: number): number {
  const raw = Math.max(FARE.min, FARE.base + FARE.perKm * km);
  return Math.round(raw / FARE.roundTo) * FARE.roundTo;
}

// The rider's cut (what VOX would report as earnings) — ~80% of the fare.
export function riderEarnings(fare: number): number {
  return Math.round((fare * 0.8) / 5) * 5;
}

export function etaMinFor(km: number): number {
  return Math.max(3, Math.round((km / 22) * 60)); // ~22 km/h city average
}

export interface Quote {
  from: Place;
  to: Place;
  km: number;
  fare: number;
  etaMin: number;
}

export function quote(from: Place, to: Place): Quote {
  const km = distanceKm(from, to);
  const fare = fareFor(km);
  return { from, to, km, fare, etaMin: etaMinFor(km) };
}

// --- Voice route matching ------------------------------------------------------
// Match a spoken phrase ("book a ride from Koramangala to HSR", "koramangala inda hsr
// ge", "कोरमंगला से एचएसआर") against the bounded place list. Position-based: the two
// distinct places that appear EARLIEST, in order, are source → destination. Because the
// list is small and fixed, this is far more reliable than open speech geocoding.
export function matchRoute(text: string): { from?: Place; to?: Place } {
  const t = ` ${text.toLowerCase().replace(/[.,!?]/g, " ").replace(/\s+/g, " ")} `;
  // earliest index at which each place is mentioned (any alias), -1 if absent
  const hits: { place: Place; idx: number }[] = [];
  for (const p of PLACES) {
    let best = -1;
    for (const a of p.aliases) {
      // Prefer a word-bounded match (" hsr "); fall back to a raw contains so
      // native-script aliases, which don't pad reliably, still match.
      const i1 = t.indexOf(` ${a} `);
      const i = i1 >= 0 ? i1 : t.indexOf(a);
      if (i >= 0 && (best === -1 || i < best)) best = i;
    }
    if (best >= 0) hits.push({ place: p, idx: best });
  }
  hits.sort((a, b) => a.idx - b.idx);
  // de-dupe same place appearing twice
  const ordered: Place[] = [];
  for (const h of hits) if (!ordered.some((p) => p.id === h.place.id)) ordered.push(h.place);

  // Explicit English source marker ("…from Koramangala") overrides position, so
  // "take me to HSR from Koramangala" still reads Koramangala as the pickup.
  const forcedFrom = PLACES.find((p) => p.aliases.some((a) => t.includes(`from ${a}`)));
  if (forcedFrom && ordered.length) {
    const to = ordered.find((p) => p.id !== forcedFrom.id);
    return { from: forcedFrom, to };
  }
  return { from: ordered[0], to: ordered[1] };
}

// Did the customer say a confirmation ("yes / book it / find ride / haan / houdu")?
const CONFIRM_WORDS = ["yes", "yeah", "yep", "confirm", "book it", "book now", "book",
  "find ride", "find a ride", "go ahead", "okay", "haan", "houdu", "sari", "theek hai",
  "done", "ಹೌದು", "ಸರಿ", "हाँ", "ठीक"];
export function isBookConfirm(text: string): boolean {
  // Word-boundary match so short tokens ("ha", "ok") don't fire inside "thanks"/"broke".
  const t = ` ${text.toLowerCase().replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ")} `;
  // A clear "no" is never a confirmation, even if a confirm word trails it.
  if (/\b(no|nahi|beda|cancel|nahin|bedi)\b/.test(t)) return false;
  return CONFIRM_WORDS.some((w) => t.includes(` ${w} `));
}
