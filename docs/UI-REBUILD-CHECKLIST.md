# VOX UI Rebuild — on Mico's design system (Tailwind v4 + Mico tokens)

Goal: replace the hand-rolled inline-style UI with a real product UI built on Mico Voice's
design language (VOX Midnight — dark + violet `#7C5CFF`, large radii, soft shadows, Inter).
Rebuilt screen-by-screen **behind the working engine** — voice / geofence / trace never break.

Status key: `[ ]` todo · `[~]` doing · `[x]` done · `[-]` parked

## Phase 0 — Foundation
- [x] 0.1 Install Tailwind v4 + `@tailwindcss/postcss`, `clsx`, `tailwind-merge`, `lucide-react`
- [x] 0.2 `postcss.config.mjs`; `@import "tailwindcss"` + `@theme` Mico tokens in globals.css
- [x] 0.3 Build passes with Tailwind active (no visual regressions)

## Phase 1 — UI primitives (Mico components)
- [x] 1.1 `cn()` helper
- [x] 1.2 Button (primary/secondary/ghost/danger, sizes)
- [x] 1.3 Card / Sheet / Surface
- [x] 1.4 Badge / Pill / Stat
- [x] 1.5 IconButton + lucide icons

## Phase 2 — Landing (language -> Driver/Admin)
- [x] 2.1 Rebuild on primitives (hero + bottom sheet)

## Phase 3 — Rider app (the main product, `/`)
- [x] 3.1 Host header + status strip
- [x] 3.2 Request card + Active-ride card + stepper
- [x] 3.3 VOX mic bubble states
- [x] 3.4 Live VOX trace entry styling
- [x] 3.5 Map frame + safety banners

## Phase 4 — Admin console (`/admin`)
- [x] 4.1 Rebuild on primitives (dashboard + live driver preview)

## Phase 5 — Cleanup
- [ ] 5.1 Decide `/drive` duplicate (retire -> redirect `/`, or rebuild)
- [ ] 5.2 Remove dead inline-style components
- [ ] 5.3 Final build + tests green + redeploy

---
_Engine, APIs, voice pipeline, geofence, audit trace = untouched throughout._
