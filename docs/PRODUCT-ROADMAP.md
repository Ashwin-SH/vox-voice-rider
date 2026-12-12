# VOX — Product Roadmap (modeled on Mico Engage's UI architecture)

> Goal: turn VOX from "two demo pages with inline styles" into a **real product**
> that looks and is structured like Mico Engage (ME). The voice **engine already
> exists** (`lib/`); this roadmap is about building the **product layer** around it
> the way ME does.

---

## What ME does (the pattern we adopt)

ME's `tenant-app` is a layered Next.js + **Chakra UI** product:

| Concern | ME uses | We adopt |
|---|---|---|
| UI kit + theme | Chakra UI + `ChakraWrapper`/theme tokens | Chakra UI v3 (React-19) + per-tenant brand theme |
| Layout | `layouts/` (app shell, header, nav) | `RiderLayout`, `AdminLayout`, `AuthLayout` |
| Screens | `components/<Feature>/` + `containers/` | feature-grouped components + screen containers |
| Data fetching | tRPC + react-query | react-query hooks over our `/api/*` |
| Forms | react-hook-form + zod | RHF + zod (OTP, register, config) |
| Client state | zustand `stores/` | `sessionStore`, `rideStore`, `prefsStore` |
| Validation | `schema/` (zod) | `schema/` zod for every form + API body |
| Errors/telemetry | Sentry | error boundary + simple logger (Sentry later) |
| Onboarding/auth | `Onboarding/`, `auth/` | role select → OTP → register flow |

**Why this makes it feel like a product:** consistent theme + layout shell, real
forms with validation, proper loading/empty/error states, and screens composed from
reusable components — not one giant file of inline styles.

---

## Target structure (mirror ME)

```
app/                      # Next App Router — thin route files only
  page.tsx                # landing → language → role
  rider/                  # rider product routes
  admin/                  # admin product routes
  api/                    # existing engine + new auth/admin endpoints
src/
  components/<Feature>/   # RideCard, VoiceHero, TrustPanel, RideStepper,
                          #   Onboarding, auth/, common/, layouts/
  containers/             # screen-level composition (RiderHome, AdminDashboard…)
  layouts/                # AppShell, RiderLayout, AdminLayout, AuthLayout
  hooks/                  # useVoice (exists), useSession, useRide, usePrefs
  providers/              # ChakraProvider+theme, QueryClientProvider, SessionProvider
  stores/                 # zustand: sessionStore, rideStore, prefsStore
  schema/                 # zod: otp, register, tenantConfig
  services/               # typed clients: voxApi, authApi, adminApi
  theme/                  # Chakra theme + brand tokens (per tenant)
lib/                      # DOMAIN (already built): manifest, tenantConfig, engine, db…
```

The existing `lib/` engine is the **domain layer** — untouched. We build the
product layers above it.

---

## Phases

### Phase 0 — Foundation (the "it's a product" base)
- Install **Chakra UI v3** + a **theme** with brand tokens (per-tenant colors).
- **App shell + layouts** (header, nav, content) — `RiderLayout`, `AdminLayout`, `AuthLayout`.
- **Providers**: Chakra, react-query `QueryClientProvider`, `SessionProvider`.
- A small **design system**: Button, Card, Field, Stat, Badge, Toast — reused everywhere.
- Restructure into the folders above.
> Outcome: every screen inherits one consistent, real-product look.

### Phase 1 — Auth & onboarding (ME `auth/` + `Onboarding/`)
- Landing → **language modal** → **role picker** (Rider / Admin).
- **Phone → OTP → verify** (secure demo-OTP), **rider register** (name, gender) — all **react-hook-form + zod**.
- **Session**: signed httpOnly cookie + Redis; `SessionProvider` + `useSession`.
- **Admin add-admin** (super-admin `6361587391` only).
> Outcome: real logins, real onboarding, demo-skippable "Try the voice demo".

### Phase 2 — Rider product (the hero)
- `RiderLayout` + screens via `containers/`:
  - **Rider Home**: go online, next ride card.
  - **Active Ride**: `RideCard` (friendly labels, no raw coords) · `RideStepper` ·
    **`VoiceHero`** (mic + "heard/said" captions) · **`TrustPanel`** (safety block +
    VOX Trace, collapsed by default — the judge moment).
  - **History** + **Profile/Preferences** (prefs in Redis via `usePrefs`).
- Powered by existing `/api/vox` + `useVoice` — no engine change.
> Outcome: looks like a real driver app, voice-first, proof one tap away.

### Phase 3 — Admin product (the moat/product)
- `AdminLayout` + **Dashboard**, **Presets** (modeled on ME `list-use-case-presets`),
  **Riders**, **Admins**, **Settings/Branding** — forms via RHF + zod.
> Outcome: an admin configures VOX for their drivers, like a SaaS console.

### Phase 4 — State & data (ME stores + react-query)
- react-query hooks (`useRide`, `useSession`, `useTenantConfig`).
- zustand stores for client state (`sessionStore`, `rideStore`, `prefsStore`).
- Redis-backed preferences.

### Phase 5 — Quality (ME-grade)
- Loading / empty / **error** states everywhere + an error boundary.
- Reliability: offline/keyless fallback, network-fail-safe, STT re-ask.
- Metrics/analytics panel; i18n (EN/HI/KN); basic telemetry.

---

## 🎯 The finale cut (what to actually build before Sunday)

The Round-1 gate is depth + reliability, and the demo must open voice in one tap. So
build the **slice that fixes the "simulation" look** without betting the core:

1. **Phase 0 lite** — Chakra + theme + `RiderLayout` + design-system basics.
2. **Phase 2 Active Ride screen** — `RideCard` + `RideStepper` + `VoiceHero` +
   `TrustPanel` (collapsed). This alone replaces the confusing `/drive` with a real app.
3. **Metrics panel** (Phase 5 item) — build depth + market.
4. **Login as a demo-skippable shell** (Phase 1 minimum) — only if time; else Sunday.

**Leave for Sunday's 5-hr sprint / post-finale:** full admin product (Phase 3),
history/profile, stores refactor (Phase 4), cloud + real SMS, Sentry.

---

## Principles
- The engine (`lib/`) is done and stays — this is a **UI/product** build.
- Voice reachable in one tap, no login wall (protects Round-1).
- Each phase ships a working app; never break the demo to add structure.
- Build the rider hero first (scored highest); admin is the Round-2/moat layer.
