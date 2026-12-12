# VOX → Universal Voice-Action Platform — Build Plan (v1 for review)

> **Status:** DRAFT for Ashwin to verify before any code is written.
> **Goal:** Deliver one of the *best* products at the Scaler × Wispr Flow finale (13 Dec, Bengaluru) — and have a real path to build "something crazy" after.
> **The pivot:** VOX stops being *only* the rider app. It becomes a **plug-and-play voice layer any website can drop in**, where the user speaks and the site's backend safely runs the command — in any Indian language, hands-free.

---

## 0. The thesis (why this wins)

India is a **voice-first, trust-first economy**: people speak → trust → transact. Today, "AI + voice" is a commodity — anyone can wire `mic → STT → LLM → TTS`. The masterclass instructor (Rahul Mathur, DVC) said it plainly: **the STT/LLM pipeline is NOT a moat. The moat is the curated, defensible layer you put on top.**

For VOX that layer is the **Trust Engine**: a deterministic system that *decides what a voice command is allowed to do and proves it* — guardrails, validation, read-back confirmation, and an auditable trace. The AI only *interprets*. The engine *decides, executes, and proves*. That's the thing competitors can't copy by bolting STT onto their app.

**One-liner:** *"VOX is the trust layer for voice. Declare your app's actions once, and anyone can run them hands-free, in their language — every command validated and provable. Today it runs a rider's whole day; tomorrow it runs any app."*

---

## 1. Where we are vs. where we're going

| | **Today (rider app)** | **Target (platform)** |
|---|---|---|
| Actions | Hardcoded rider actions in `lib/stateMachine.ts` | **Declarative action manifest** any site ships |
| Who it works for | One app (rider) | **Any website** that writes a manifest |
| AI role | Interprets + partly decides | **Interprets only** — engine decides |
| Safety | Geofence + read-back baked in | **Guardrails as data**, per action |
| Proof | VOX Trace (partial) | **Full audit trace** per command, multi-tenant |
| Deploy | One Next.js app | **Widget (SDK) + engine service + per-site manifest** |

We are **not throwing anything away.** The rider app stays the flagship demo. We *generalize* what's already there.

---

## 2. Target architecture (production shape)

Three parts. This is the whole product.

```
┌─────────────────────────────────────────────────────────────┐
│  1. VOX WIDGET (embeddable SDK)   <script src="vox.js">      │
│     mic · STT · TTS · always-listen loop · half-duplex       │
│     site-agnostic — same on every website                    │
└───────────────┬─────────────────────────────────────────────┘
                │  speech
                ▼
        STT (Sarvam primary → Web Speech fallback)
                │  raw text
                ▼
        LLM INTERPRET ONLY → structured INTENT (strict JSON)
                │  {action, params}  (must match a declared action)
                ▼
┌─────────────────────────────────────────────────────────────┐
│  2. VOX ENGINE (backend service, multi-tenant)               │
│     a. validate intent against the site's MANIFEST schema    │
│     b. enforce GUARDRAILS (limits, geofence, state, perms)   │
│     c. READ-BACK + confirm for risky actions                 │
│     d. call the site's real API endpoint                     │
│     e. write AUDIT TRACE (heard → intent → rules → result)   │
└───────────────┬─────────────────────────────────────────────┘
                │  HTTP
                ▼
┌─────────────────────────────────────────────────────────────┐
│  3. PER-SITE MANIFEST (the site describes itself to VOX)     │
│     actions + params + guardrails + endpoints                │
└─────────────────────────────────────────────────────────────┘
```

### The manifest is the key idea (makes "any website" real)
A site owner declares, **once**, what VOX is allowed to do — no VOX code changes per site:

```json
{
  "site": "acme-bank",
  "locale": ["hi", "en", "kn"],
  "actions": [
    {
      "name": "transfer_money",
      "utterance_examples": ["send 500 to ravi", "ravi ko paanch sau bhejo"],
      "params": { "amount": "number", "to": "string" },
      "guardrails": {
        "require_confirm": true,
        "max_amount": 50000,
        "read_back": "Send ₹{amount} to {to} — say yes to confirm"
      },
      "execute": { "method": "POST", "endpoint": "/api/transfer" }
    }
  ]
}
```

The **same VOX engine** reads this manifest and safely runs voice commands for a bank, a grocery site, a rider app — each just ships its own manifest. That is the platform.

---

## 3. Robustness ideas (layer by layer)

**STT (hearing)**
- Confidence threshold → if low, re-ask ("sorry, did you say…?") instead of guessing.
- **Provider fallback:** Sarvam primary → Web Speech API (keyless/offline) on timeout. (Half-built already — a real reliability moat.)
- Half-duplex: stop listening while VOX speaks (done). Barge-in: let user interrupt.

**Understanding (interpreting)**
- **Force strict JSON** (function/tool-schema). Reject anything off-schema.
- **Constrain to declared actions only** — the model literally cannot invent an action.
- Fallback intent → "I didn't understand; here's what I can do."

**Decision (the moat — deterministic, zero AI)**
- Guardrails **as data**, per action: limits, geofence, allowed state transitions, rate limits, permissions. Can't be jailbroken by a weird sentence.
- **Read-back + confirm** for money / deletes / sends — always.
- **Idempotency** — same command twice ≠ double action.

**Execution + proof**
- **Audit trace** per command: heard → parsed intent → rules passed/failed → executed → timestamp. This is "VOX Trace" — what makes a bank/fleet trust it.
- Retries with backoff; graceful "couldn't reach server, queued it."

**The 3 benchmarks judges notice (from the masterclass):** texture (natural voice), latency (aim near-duplex), cost. Pick the tradeoff deliberately — don't over-polish voice, nail the use case.

---

## ✅ Milestone 1 — SHIPPED (multi-tenant SaaS: admin + driver, end-to-end)

A real multi-tenant product: each company's **admin** configures VOX for their
drivers; the engine runs what they saved. Built & verified on the Postgres backend.
- **Generic Trust Engine** — `lib/manifest.ts` (`decideGeneric`, pure/testable):
  param schema, state guard, numeric limits, `equalsField`, `maxField`, geofence,
  read-back confirm, effects, admin-tunable confidence floor.
- **Command library ("framework")** — `lib/tenantConfig.ts`: a fixed set of
  ride-hailing voice commands with tunable knobs; `buildManifest(config)` turns an
  admin's saved config into a manifest the engine runs.
- **2 tenants, different admin setups** — **Rapido** (cash ₹2000 cap + match-fare,
  100 m geofence, no accept-confirm) and **Uber** (cashless, 150 m geofence,
  confirm-on-accept). Stored in `tenant_configs`.
- **Admin page** — `/admin` + `/api/tenant-config`: toggles & sliders (no code) for
  branding, which commands drivers get, and each rule. Save persists per tenant.
- **Driver preview** — `/drive`: tap-to-talk voice (Sarvam/browser) + typed commands,
  spoken feedback, voice read-back; runs only what that admin enabled. Live decision
  + VOX Trace. One session + audit trail per tenant.
- **Tests** — 56 pass (config-driven engine + interpreter).
- The flagship rider app at `/` is **untouched**.

Verified live: Rapido geofence BLOCK at 220 m + cash cap block + fare-match re-ask +
PAID; Uber confirm-on-accept + cash command OFF (declined). **Admin edit changes
driver behaviour:** tightening Rapido's pickup geofence 100→40 m immediately blocks a
driver at 71 m who was previously in range.

**Try it:** open `http://localhost:3400/admin`, change a rule, Save, then
`http://localhost:3400/drive` (or the "driver preview" link) and switch company.

## 4. Build roadmap (prioritized — depth beats breadth)

### Tier 0 — Reliability (non-negotiable for the live demo)
- [ ] Flawless `docker compose up` on a fresh machine + chosen port.
- [ ] Keyless/offline fallback verified with no network.
- [ ] **Build the missing hero beat:** safety geofence **BLOCK** + VOX Trace ("180m away → 'delivered' → BLOCKED, here's why"). This is the mic-drop still missing from the R2 video.
- [ ] Headset-mic path for a noisy venue.

### Tier 1 — The platform story (the winning depth)
- [ ] **Refactor rider actions → a declarative action+guardrail registry** (reorg of what's in `lib/stateMachine.ts`, not a rewrite).
- [ ] Engine reads the manifest and drives the rider app from it (prove nothing regressed).
- [ ] **Second surface, same engine** — e.g. a mock checkout or money-transfer form where "send ₹5000" → read-back → confirm → block over limit. Proves "any website" in 20 seconds while keeping the trust story.
- [ ] Lower latency + barge-in + robust multilingual under bad audio.

### Tier 2 — Polish, metrics, distribution
- [ ] Live metrics: taps saved, latency, invalid actions = 0.
- [ ] Deck updated to **platform + distribution** narrative (B2B SDK for Bharat-facing apps: delivery fleets, kirana/B2B commerce, agri, govt services, first-time-user banking; priced per seat/action).
- [ ] "Super-spreader" first-10-users distribution plan (from the masterclass).

### Tier 3 — The "crazy" version (post-hackathon)
- [ ] **One-line embed:** `<script src="vox.js" data-manifest="/vox.json">` — any site live in minutes.
- [ ] **MCP integration pattern** (like the masterclass: Notion/Wispr MCP) — VOX pulls a site's actions/data over MCP instead of a static manifest.
- [ ] **Voice telephony** (Sarvam + Vobiz rented number) — users *call a number* and operate the app with no smartphone/app at all. This is the real Bharat unlock.
- [ ] Manifest marketplace / self-serve console for site owners.

---

## 5. The moat (say this to judges, verbatim-ready)

- **Not** the STT/LLM pipeline (commodity — the instructor said so).
- **The Trust Engine:** AI interprets, a deterministic engine **decides and PROVES** what's allowed. Guardrails as data + audit trace.
- **The manifest standard:** the more sites that write a VOX manifest, the stronger the network — a *cornered resource* that compounds.
- **Lived problem + relentless execution** — the rider vertical proves it works where it's hardest (noisy, low-literacy, multilingual, money on the line).

---

## 6. Open decisions for Ashwin to confirm ⚠️

1. **Scope for the finale:** keep rider as hero + add **one** second surface (recommended), or go broader? (Broader = more risk in one day.)
2. **Second surface choice:** mock bank transfer, grocery checkout, or form-filling? (Which demos the trust story best?)
3. **Manifest now or later:** do the registry refactor *before* the finale (strong platform story, some risk) or *after* (safer demo)?
4. **Telephony (Vobiz):** in scope for the "crazy" version, or park it?
5. **Where this plan lives:** this repo (`docs/`), or a separate planning doc?

---

## 7. What I will NOT do without your go-ahead
- No code changes yet. This is a plan to verify.
- No refactor of `lib/stateMachine.ts` until you pick the Tier-1 scope.
- No new dependencies / providers until you confirm the second-surface choice.

*Sources behind this plan: our architecture discussion + the Scaler × Wispr Flow masterclass (Rahul Mathur, "Build Your Hackathon Prototype LIVE") — frameworks: Proven/Better/New, Cagan's 4 product risks, Double Diamond, cornered-resource moat; tools shown: Codex, Railway, Notion MCP, Wispr note-taker MCP, Sarvam, Vobiz.*
