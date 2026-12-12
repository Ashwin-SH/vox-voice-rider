# VOX — Finale Build Plan (Sunday 13 Dec)

> **Goal:** maximize the hackathon score. Every item below is mapped to a scoring
> criterion. Build top-to-bottom; if you run out of time, you've still done the
> highest-value things.

---

## North star — what matters most

**Round 1 is the gate everyone faces, and it's weighted hard toward depth + reliability:**
Build depth **50%** · Live reliability **20%** · Voice-first **15%** · User fit **15%**.

**Round 2 (top 15, VC jury):** Problem/market **25%** · Moat/edge **25%** · Tech depth **25%** · Risks **25%**.
**Special awards:** Best UX · Moonshot (most ambitious) · Best Use of Voice.

**The three rules that protect your score:**
1. **The voice experience must open in ONE TAP — no login wall.** Login is a product layer *around* the demo, never a gate in front of it. A mentor must be able to speak a command within 5 seconds.
2. **Depth + reliability beat new features.** A deep, flawless rider demo scores higher than a half-working login system.
3. **You have a 5-hour sprint on Sunday.** Don't risk the core tonight — protect it, polish on Sunday.

---

## The product shape (final)

```
/  →  Language modal  →  "Who are you?"   [ Rider ]   [ Admin ]
                                   │            │
          ┌────────────────────────┘            └───────────────┐
          ▼                                                      ▼
   RIDER  → (login OR "Try the demo" skip)              ADMIN → login (authorized phone)
          → THE DEEP RIDER EXPERIENCE                         → Admin dashboard:
            (voice-first, map, live decisions,                  presets · rules · manage
             safety-block + VOX Trace, metrics)                 riders/admins (multi-tenant)
```

**Hero demo = the deep rider experience** (Round 1: depth + reliability + voice-first).
**Admin + multi-tenant = the moat / product / Best-UX story** (Round 2 + awards).
**Login = a skippable shell** wrapping both. **Do NOT merge the two engines tonight.**

---

## Priority backlog (build in this order)

### 🔴 TIER 0 — Protect the Round-1 gate (depth 50% + reliability 20%) — DO FIRST
| # | Item | Why (criterion) | Effort | Done when |
|---|---|---|---|---|
| 0.1 | **Safety BLOCK + VOX Trace hero beat** ✅ (done in `/drive`) | Build depth + moat | — | "delivered" at 180 m → refused + proof chips + trace |
| 0.2 | **Metrics / impact panel** — taps saved, seconds saved, commands run, **invalid actions = 0** | Build depth (50%) + market | S–M | Live counters visible during the demo |
| 0.3 | **Reliability pass** — one-tap "Try the voice demo" entry (no login); works **keyless + bad wifi + headset mic**; one-tap reset | Live reliability (20%) | S | Runs offline on a fresh machine, no wedge |
| 0.4 | **More commands + edge cases + fallbacks** — e.g. "report hazard", "how much have I earned", duplicate-prevention, STT-retry, network-fail-safe | Build depth (50%) + voice-first | M | 2–3 new commands + visible fallbacks |

### 🟠 TIER 1 — Round-2 product, moat, Best UX
| # | Item | Why | Effort | Done when |
|---|---|---|---|---|
| 1.1 | **Login shell (Rider/Admin), demo-skippable** — language → role → phone → secure demo-OTP → session | Risks (25%) + "real product" + Best UX | L | Can log in as rider/admin; "Try demo" still bypasses it |
| 1.2 | **Secure OTP logic** — hashed, 5-min TTL, single-use, rate-limit + lockout, constant-time, no phone enumeration, httpOnly cookie. Delivery = on-screen (demo); real-SMS adapter pre-wired | Risks (25%) | M | OTP can't be brute-forced/replayed; adapter file exists |
| 1.3 | **Rider register** — phone, name, gender (minimal); **Admin add-admin** (super-admin `6361587391` only) | Tech depth + product | M | New rider registers; only super-admin adds admins |
| 1.4 | **Chakra UI polish** — landing, role picker, auth screens, rider home header, admin dashboard | **Best UX** award + Round-2 | M–L | Looks like a real product, consistent |
| 1.5 | **Admin presets** — pick a ready config, then tune (modeled on Mico Engage `list-use-case-presets`) | Moat + product | M | Admin applies a preset → driver behaviour changes |
| 1.6 | **Storage** — local Docker Postgres + **local Docker Redis** (sessions + preferences). Cloud (Supabase/Upstash) adapter pre-wired | Risks + tech depth | S–M | Prefs persist in Redis; swap path documented |

### 🟢 TIER 2 — Nice-to-have / Sunday sprint / mentor feedback
- Merge the two stacks into one engine (good, risky — post-finale).
- Replicate depth to Uber (free via config — don't spend time).
- Real cloud (Supabase/Upstash) + real SMS (blocked by India DLT registration anyway).
- Design-system cleanup, split `Dashboard.tsx`, API integration tests.

---

## Sequencing

**TONIGHT (protect the 70% that is the Round-1 gate):**
→ Tier 0 in full (0.2 metrics → 0.3 reliability → 0.4 commands). Then, only if solid, start Tier 1.1–1.2 (login, demo-skippable).

**SUNDAY 5-hour sprint (polish + mentor feedback):**
→ Finish Tier 1 (login shell, Chakra polish, presets), rehearse the demo, bake in mentor feedback. Keep Tier 0 frozen and working.

**Rule:** never let a Tier-1 item break a Tier-0 item. If login isn't bulletproof, the "Try demo" path still carries the whole Round-1 demo.

---

## The demo flow (how to present for max score)

1. **Open → one tap "Try the voice demo"** (no login — instant). *(Reliability.)*
2. **Go online, accept a ride by voice**, navigate, pickup — all hands-free. *(Voice-first.)*
3. **Code-switch** mid-ride (Hindi/Kannada) — VOX keeps context. *(User fit + voice.)*
4. **The hero beat:** say "delivered" while 180 m away → **VOX refuses** + shows geofence FAILED · BLOCKED · state UNCHANGED in the trace. *(Build depth + moat.)*
5. **Recover + complete** at the drop, collect cash with a spoken read-back → PAID. *(Depth.)*
6. **Metrics panel** — taps saved, time saved, invalid actions = 0. *(Depth + market.)*
7. **30-second moat moment:** open `/admin`, change a rule, show the driver behaviour change → "same engine, any company, any Bharat app." *(Moat + Moonshot.)*
8. **Mention the product shell** (login, OTP, security) as the real-product + Risks story.

---

## Round-2 pitch + risk answers (prep these)

- **Problem/market:** India's gig + Bharat workforce; hands-busy, low-literacy, vernacular — voice is the only modality that fits. Platform expands TAM to any app.
- **Moat:** "AI interprets; a deterministic engine **decides and PROVES** what's allowed." Guardrails as data + auditable trace + multi-tenant config. Not an STT wrapper.
- **Tech depth:** deterministic engine, geofence, read-backs, CAS DB writes, keyless/offline fallbacks, audit trail.
- **Risks (have a 1-liner each):** STT in noise → confidence floor + re-ask + keyless fallback + headset. Auth/abuse → hashed OTP, rate-limit, lockout, httpOnly sessions. Reliability → offline mode, network-fail-safe (no write on failure). Real SMS → pre-wired adapter; live SMS needs India DLT (a compliance step, not an engineering gap).

---

## Principles / guardrails
- Voice reachable in one tap, no login, always.
- Don't merge the two engines before the finale.
- Depth + reliability on the rider vertical > breadth. Uber is free via config.
- Every new feature must be demo-skippable so it can't break the core.
- Local Docker + demo-OTP = ₹0 and offline-safe; cloud/SMS adapters pre-wired for the "is it real?" answer.

---

## Done = checklist
- [ ] 0.2 metrics panel · [ ] 0.3 one-tap demo + reliability · [ ] 0.4 commands/fallbacks
- [ ] 1.1 login shell (skippable) · [ ] 1.2 secure OTP · [ ] 1.3 register + add-admin
- [ ] 1.4 Chakra polish · [ ] 1.5 presets · [ ] 1.6 Redis prefs
- [ ] Demo rehearsed · [ ] Round-2 risk answers ready
