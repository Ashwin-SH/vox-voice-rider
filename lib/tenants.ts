// Tenant resolution + the keyless voice interpreter.
//
// A tenant's manifest is no longer hardcoded — it is BUILT from the admin's saved
// configuration (lib/tenantConfig.ts), so Rapido and Uber run different logic on
// the same engine. Both are ride-hailing, so one shared command interpreter serves
// every tenant (English + romanized + native-script cues, matched by meaning).

import type { TenantManifest, TenantIntent } from "./manifest";
import { getTenantConfig, buildManifest, DEFAULT_CONFIGS, listTenants, TENANT_IDS } from "./tenantConfig";
import { extractAmount } from "./interpret";

export { listTenants, TENANT_IDS };

// Resolve a tenant to its live manifest (admin config → manifest). Async because
// the config lives in the database.
export async function getManifest(tenantId: string): Promise<TenantManifest | null> {
  const cfg = await getTenantConfig(tenantId);
  return cfg ? buildManifest(cfg) : null;
}

export function isKnownTenant(tenantId: string): boolean {
  return tenantId in DEFAULT_CONFIGS;
}

// ---------- Shared ride-hailing interpreter (keyless path) ----------
interface Cue { action: string; words: string[] }
const CUES: Cue[] = [
  { action: "EMERGENCY", words: ["emergency", "sos", "help me", "bachao", "madad", "accident"] },
  { action: "RECORD_CASH", words: ["cash", "paise", "paisa", "rupee", "rupees", "collect", "payment", "received", "ಹಣ", "ದುಡ್ಡು", "ನಗದು", "पैसे", "नकद"] },
  { action: "MARK_DELIVERED", words: ["complete", "trip done", "deliver", "delivered", "finished", "drop", "dropped", "pahuncha", "kottu", "trip complete", "ride complete", "ತಲುಪಿಸಿದೆ", "पूरा", "डिलीवर"] },
  { action: "MARK_PICKED_UP", words: ["picked up", "pick up", "pickup", "passenger", "on board", "uthaya", "tegond", "ಪಿಕಪ್", "पिकअप"] },
  { action: "CALL_CUSTOMER", words: ["call", "phone", "ring", "dial", "baat kar", "customer ko", "ಕರೆ ಮಾಡು", "कॉल करो", "फ़ोन"] },
  { action: "ACCEPT_ORDER", words: ["accept", "le lo", "lelo", "swikar", "howdu", "take it", "except", "sikar", "accept maadi", "ಸ್ವೀಕರಿಸು", "स्वीकार"] },
];

const YES = ["yes", "yeah", "yep", "haan", "haa", "ok", "okay", "sari", "howdu", "theek", "confirm", "correct", "ಹೌದು", "ಸರಿ", "हाँ", "ठीक"];
const norm = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim()} `;

// Map a free (possibly multilingual) utterance to a structured intent. The engine
// then checks it against whatever the tenant's admin enabled — an utterance for a
// disabled command resolves to no matching action and is cleanly declined.
export function interpretForTenant(
  _tenantId: string,
  transcript: string,
  _ctx: { awaitingConfirm?: boolean } = {}
): TenantIntent {
  const t = norm(transcript);
  const isYes = YES.some((w) => t.includes(` ${w} `));
  for (const c of CUES) {
    if (c.words.some((w) => t.includes(w.trim()))) {
      const intent: TenantIntent = { action: c.action, transcript, confirmed: isYes || undefined, params: {} };
      if (c.action === "RECORD_CASH") {
        const amt = extractAmount(t);
        if (amt !== undefined) intent.params = { amount: amt };
      }
      return intent;
    }
  }
  return { action: "UNKNOWN", transcript };
}
