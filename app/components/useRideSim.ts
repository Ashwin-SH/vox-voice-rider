"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Order, GeoPoint } from "@/lib/types";
import { distanceMeters } from "@/lib/geo";

// The rider's simulated world: going online, ride requests arriving on their own,
// a marker that moves along the route, and live earnings. This is the DEMO layer —
// it never decides anything safety-critical. Every real state change still goes
// through the engine (/api/intent); the sim just feeds it the rider's current
// simulated GPS, so the geofence stays genuinely enforced.

// Rider's home base (Jayanagar, Bengaluru) — where a pickup leg starts from.
const HOME: GeoPoint = { lat: 12.9308, lng: 77.5838 };

const OFFER_SECONDS = 30; // how long a request stays on offer (room to hear the read-out + reply)
// On going online, wait this long for an ACTUAL customer booking before falling back
// to the pre-seeded demo rides — so a live request from the customer app is received
// first, and the demo rides only fill in if no real one is coming.
const SEED_GRACE_MS = 8000;
// Customer-app bookings use the "ord_0b…" id prefix (POST /api/rides); seeded demo
// rides are "ord_1…"/"ord_f…". This is how the sim prioritises a real request.
const isRealBooking = (id: string) => id.startsWith("ord_0b");
const TICK_MS = 200; // movement update cadence
const SIM_MPS = 30; // floor marker speed (very short legs stay visible, not instant)
const TARGET_LEG_SECONDS = 20; // each leg (pickup / drop) takes ~this long at 1× — long enough that the rider is visibly mid-journey (so the geofence "you're still X m away" is demonstrable), but distance-independent so a long trip isn't a 2-minute wait
const REAL_MPS = 5.5; // ~20 km/h, used only for a believable ETA in minutes
const ARRIVE_M = 25; // snap-to-target distance that counts as "arrived"

export type RidePhase =
  | "OFFLINE"
  | "SEARCHING" // online, waiting for a request
  | "OFFER" // a request is on the table with a countdown
  | "TO_PICKUP"
  | "AT_PICKUP"
  | "TO_DROP"
  | "AT_DROP"
  | "NO_RIDES"; // online but the scenario is exhausted

export interface RideSim {
  online: boolean;
  phase: RidePhase;
  offer: Order | null;
  offerSecsLeft: number;
  rider: GeoPoint;
  navTarget: "pickup" | "drop" | null;
  distanceToTargetM: number | null;
  etaMin: number | null;
  moving: boolean;
  speedMult: number;
  earnings: number;
  rides: number;
  // actions
  goOnline: () => void;
  goOffline: () => void;
  rejectOffer: () => void;
  triggerRequest: () => void;
  setSpeed: (m: number) => void;
  togglePause: () => void;
  jumpToPickup: () => void;
  jumpToDrop: () => void;
  setFarFromDrop: () => void;
  refreshStats: () => void;
  reset: () => Promise<void>;
}

// A point `meters` from `a` in the direction of `b` (small-distance linear approx).
function pointTowards(a: GeoPoint, b: GeoPoint, meters: number): GeoPoint {
  const total = distanceMeters(a, b);
  if (total <= 0) return { ...a };
  const f = Math.min(1, meters / total);
  return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
}

export function useRideSim(opts: {
  activeOrder: Order | null; // the accepted ride in flight (null when none)
  kind: "ride" | "food"; // which scenario pool to offer (per the active platform skin)
  onOffer: (o: Order) => void | Promise<void>; // chime + spoken read-out; resolves when the read-out ends
  onArrive: (where: "pickup" | "drop", o: Order) => void; // spoken arrival cue
  onExpire: () => void; // a request timed out
}): RideSim {
  const { activeOrder, kind, onOffer, onArrive, onExpire } = opts;

  const [online, setOnline] = useState(false);
  const [offer, setOffer] = useState<Order | null>(null);
  const [offerSecsLeft, setOfferSecsLeft] = useState(0);
  const [rider, setRider] = useState<GeoPoint>(HOME);
  const [navTarget, setNavTarget] = useState<"pickup" | "drop" | null>(null);
  const [distanceToTargetM, setDistanceToTargetM] = useState<number | null>(null);
  const [moving, setMoving] = useState(false);
  const [speedMult, setSpeedMult] = useState(1); // 1× ≈ TARGET_LEG_SECONDS per leg; dev can speed up
  const [earnings, setEarnings] = useState(0);
  const [rides, setRides] = useState(0);

  // Latest values for use inside intervals/timeouts without re-subscribing.
  const offerRef = useRef<Order | null>(null);
  offerRef.current = offer;
  const skipRef = useRef<Set<string>>(new Set()); // declined/expired request ids
  const offerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deadlineRef = useRef<number>(0);
  const graceUntilRef = useRef<number>(0); // until this time, hold back seeded demo rides (wait for a real booking)
  const onlineRef = useRef(false);
  onlineRef.current = online;
  const onOfferRef = useRef(onOffer);
  onOfferRef.current = onOffer;
  const onArriveRef = useRef(onArrive);
  onArriveRef.current = onArrive;
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const speedRef = useRef(speedMult);
  speedRef.current = speedMult;
  const legSpeedRef = useRef<number>(SIM_MPS); // per-leg m/s so each leg takes ~TARGET_LEG_SECONDS
  const movingRef = useRef(false);
  movingRef.current = moving;
  const navTargetRef = useRef(navTarget);
  navTargetRef.current = navTarget;
  const riderRef = useRef(rider);
  riderRef.current = rider;
  const activeRef = useRef(activeOrder);
  activeRef.current = activeOrder;

  const refreshStats = useCallback(() => {
    fetch("/api/stats", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) {
          setEarnings(Number(d.earnings) || 0);
          setRides(Number(d.rides) || 0);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshStats();
  }, [refreshStats]);

  // Present the next eligible AVAILABLE request after `delayMs` (a request "arriving").
  const presentNextOffer = useCallback(
    (delayMs: number) => {
      if (offerTimerRef.current) clearTimeout(offerTimerRef.current);
      offerTimerRef.current = setTimeout(async () => {
        if (!onlineRef.current || activeRef.current) return; // went offline / busy
        let list: Order[] = [];
        try {
          const r = await fetch(`/api/orders?status=AVAILABLE&kind=${kindRef.current}`, { cache: "no-store" });
          const d = await r.json();
          list = Array.isArray(d.orders) ? d.orders : [];
        } catch {
          /* leave empty */
        }
        if (!onlineRef.current || activeRef.current) return;
        const avail = list.filter((o) => !skipRef.current.has(o.id));
        const real = avail.filter((o) => isRealBooking(o.id)).sort((a, b) => a.id.localeCompare(b.id));
        const seeds = avail.filter((o) => !isRealBooking(o.id)).sort((a, b) => a.id.localeCompare(b.id));
        // Prefer an ACTUAL customer booking. Hold the pre-seeded demo rides back until
        // the grace window (armed on going online) elapses, so a driver who just came
        // online waits briefly and receives a real request first when one is coming.
        const cand = real[0] ?? (Date.now() >= graceUntilRef.current ? seeds[0] : undefined);
        if (!cand) {
          setOffer(null);
          setOfferSecsLeft(0);
          // Nothing to show yet — pool empty, or only demo rides during the grace wait.
          // Keep listening so a real booking that lands is picked up live.
          if (onlineRef.current && !activeRef.current) presentNextOffer(1500);
          return;
        }
        // Show the offer immediately, but DON'T start the 30s countdown until the
        // spoken read-out has actually been delivered — otherwise slow (live) Sarvam
        // TTS latency eats the rider's decision window before they've even heard it.
        deadlineRef.current = 0; // 0 = read-out pending; the countdown effect holds at full
        setOffer(cand);
        setOfferSecsLeft(OFFER_SECONDS);
        Promise.resolve(onOfferRef.current(cand)).catch(() => {}).then(() => {
          // Arm the window only if this same offer is still on the table.
          if (offerRef.current?.id === cand.id && onlineRef.current && !activeRef.current && deadlineRef.current === 0) {
            deadlineRef.current = Date.now() + OFFER_SECONDS * 1000;
          }
        });
      }, delayMs);
    },
    []
  );

  // Offer countdown — expire → decline and look for the next one.
  useEffect(() => {
    if (!offer) return;
    const id = setInterval(() => {
      if (deadlineRef.current === 0) { setOfferSecsLeft(OFFER_SECONDS); return; } // read-out still playing — hold, don't count
      const left = Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000));
      setOfferSecsLeft(left);
      if (left <= 0) {
        skipRef.current.add(offer.id);
        onExpireRef.current();
        setOffer(null);
        presentNextOffer(900);
      }
    }, 250);
    return () => clearInterval(id);
  }, [offer, presentNextOffer]);

  // While a SEEDED demo ride is on offer (online & idle), keep watching for a real
  // customer booking and preempt the demo ride the instant one lands — so a ride
  // booked from the customer app always reaches the driver, even if it arrives after
  // the demo rides have filled in.
  useEffect(() => {
    if (!online || activeOrder || !offer || isRealBooking(offer.id)) return;
    const id = setInterval(async () => {
      if (!onlineRef.current || activeRef.current) return;
      try {
        const r = await fetch(`/api/orders?status=AVAILABLE&kind=${kindRef.current}`, { cache: "no-store" });
        const d = await r.json();
        const list: Order[] = Array.isArray(d.orders) ? d.orders : [];
        const hasReal = list.some((o) => isRealBooking(o.id) && !skipRef.current.has(o.id));
        if (hasReal && offerRef.current && !isRealBooking(offerRef.current.id)) {
          presentNextOffer(0); // re-pick → prefers the real booking, replacing the seed
        }
      } catch {
        /* ignore */
      }
    }, 2500);
    return () => clearInterval(id);
  }, [online, activeOrder, offer, presentNextOffer]);

  // Platform switched (ride ↔ food) while idle → swap the offer pool and re-present.
  // No-op on mount (offline) and while a ride is active (switching is blocked then).
  useEffect(() => {
    if (!onlineRef.current || activeRef.current) return;
    skipRef.current.clear();
    setOffer(null);
    setOfferSecsLeft(0);
    presentNextOffer(600);
  }, [kind, presentNextOffer]);

  // React to the active ride's status: start the right leg once per status change.
  const legStartedRef = useRef<string>("");
  const arrivedRef = useRef<string>(""); // `${orderId}:${target}` we've already announced
  const prevActiveIdRef = useRef<string | null>(null);
  useEffect(() => {
    const o = activeOrder;
    const prevId = prevActiveIdRef.current;

    if (!o) {
      // Ride ended (or none). If we just finished one, bank it and look for the next.
      navTargetRef.current = null;
      setNavTarget(null);
      setMoving(false);
      setDistanceToTargetM(null);
      legStartedRef.current = "";
      arrivedRef.current = "";
      if (prevId) {
        refreshStats();
        if (onlineRef.current) presentNextOffer(4500); // clears the completion card (3600) first — no mid-animation cut
      }
      prevActiveIdRef.current = null;
      return;
    }
    prevActiveIdRef.current = o.id;
    setOffer(null); // accepting clears the request card

    const leg =
      o.status === "ACCEPTED" || o.status === "NAVIGATING_PICKUP"
        ? "pickup"
        : o.status === "PICKED_UP" || o.status === "NAVIGATING_DROP"
        ? "drop"
        : o.status === "DELIVERED"
        ? "done"
        : "";
    const key = `${o.id}:${leg}`;
    if (leg && key !== legStartedRef.current) {
      legStartedRef.current = key;
      if (leg === "pickup") {
        const start = HOME;
        const dist = distanceMeters(start, { lat: o.pickup_lat, lng: o.pickup_lng });
        legSpeedRef.current = Math.max(SIM_MPS, dist / TARGET_LEG_SECONDS); // ~TARGET_LEG_SECONDS regardless of distance
        setRider(start);
        setNavTarget("pickup");
        setDistanceToTargetM(dist);
        setMoving(true);
      } else if (leg === "drop") {
        const start = { lat: o.pickup_lat, lng: o.pickup_lng };
        const dist = distanceMeters(start, { lat: o.drop_lat, lng: o.drop_lng });
        legSpeedRef.current = Math.max(SIM_MPS, dist / TARGET_LEG_SECONDS);
        setRider(start);
        setNavTarget("drop");
        setDistanceToTargetM(dist);
        setMoving(true);
      } else if (leg === "done") {
        setNavTarget(null);
        setMoving(false);
      }
    }
  }, [activeOrder, presentNextOffer, refreshStats]);

  // Movement tick: step the marker toward the current leg's target.
  useEffect(() => {
    const id = setInterval(() => {
      if (!movingRef.current) return;
      const o = activeRef.current;
      const target = navTargetRef.current;
      if (!o || !target) return;
      const dest: GeoPoint =
        target === "pickup" ? { lat: o.pickup_lat, lng: o.pickup_lng } : { lat: o.drop_lat, lng: o.drop_lng };
      const cur = riderRef.current;
      const remaining = distanceMeters(cur, dest);
      const step = legSpeedRef.current * speedRef.current * (TICK_MS / 1000);
      if (remaining <= ARRIVE_M || remaining <= step) {
        riderRef.current = dest;
        setRider(dest);
        setDistanceToTargetM(0);
        setMoving(false);
        const key = `${o.id}:${target}`;
        if (arrivedRef.current !== key) {
          arrivedRef.current = key; // announce arrival exactly once per leg
          onArriveRef.current(target, o);
        }
        return;
      }
      const next = pointTowards(cur, dest, step);
      riderRef.current = next;
      setRider(next);
      setDistanceToTargetM(Math.round(remaining - step));
    }, TICK_MS);
    return () => clearInterval(id);
  }, []);

  // Clean up the pending offer timer on unmount.
  useEffect(() => () => { if (offerTimerRef.current) clearTimeout(offerTimerRef.current); }, []);

  const goOnline = useCallback(() => {
    setOnline(true);
    onlineRef.current = true;
    skipRef.current.clear(); // fresh offer pool each time online — recover from a prior exhaust ("no rides")
    graceUntilRef.current = Date.now() + SEED_GRACE_MS; // wait for a real request before demo rides
    presentNextOffer(2200);
  }, [presentNextOffer]);

  const goOffline = useCallback(() => {
    setOnline(false);
    onlineRef.current = false;
    if (offerTimerRef.current) clearTimeout(offerTimerRef.current);
    setOffer(null);
    setOfferSecsLeft(0);
  }, []);

  const rejectOffer = useCallback(() => {
    const o = offerRef.current;
    if (o) skipRef.current.add(o.id);
    setOffer(null);
    setOfferSecsLeft(0);
    if (onlineRef.current) presentNextOffer(1200);
  }, [presentNextOffer]);

  const triggerRequest = useCallback(() => {
    if (!onlineRef.current || activeRef.current) return;
    graceUntilRef.current = 0; // dev "force a request now" — don't wait out the grace window
    presentNextOffer(200);
  }, [presentNextOffer]);

  const setSpeed = useCallback((m: number) => setSpeedMult(m), []);
  const togglePause = useCallback(() => setMoving((v) => !v), []);

  const jumpToPickup = useCallback(() => {
    const o = activeRef.current;
    if (!o) return;
    const p = { lat: o.pickup_lat, lng: o.pickup_lng };
    setRider(p);
    setMoving(false);
    setDistanceToTargetM(navTargetRef.current === "pickup" ? 0 : distanceMeters(p, { lat: o.drop_lat, lng: o.drop_lng }));
  }, []);

  const jumpToDrop = useCallback(() => {
    const o = activeRef.current;
    if (!o) return;
    const d = { lat: o.drop_lat, lng: o.drop_lng };
    setRider(d);
    setMoving(false);
    setDistanceToTargetM(0);
  }, []);

  const setFarFromDrop = useCallback(() => {
    const o = activeRef.current;
    if (!o) return;
    // 180 m from the drop, toward the pickup — clearly outside the 100 m geofence.
    const far = pointTowards({ lat: o.drop_lat, lng: o.drop_lng }, { lat: o.pickup_lat, lng: o.pickup_lng }, 180);
    setRider(far);
    setMoving(false);
    setDistanceToTargetM(distanceMeters(far, { lat: o.drop_lat, lng: o.drop_lng }));
  }, []);

  const reset = useCallback(async () => {
    try {
      await fetch("/api/orders/reset", { method: "POST" });
    } catch {
      /* ignore */
    }
    if (offerTimerRef.current) clearTimeout(offerTimerRef.current);
    skipRef.current.clear();
    legStartedRef.current = "";
    prevActiveIdRef.current = null;
    setOnline(false);
    onlineRef.current = false;
    setOffer(null);
    setOfferSecsLeft(0);
    setRider(HOME);
    setNavTarget(null);
    setMoving(false);
    setDistanceToTargetM(null);
    setSpeedMult(1); // 1× ≈ TARGET_LEG_SECONDS per leg — keep the geofence window demoable after a reset (was 4×, which collapsed each leg to ~5s)
    refreshStats();
  }, [refreshStats]);

  // Derived phase label for the UI.
  const phase: RidePhase = !online
    ? "OFFLINE"
    : activeOrder
    ? activeOrder.status === "DELIVERED"
      ? "AT_DROP"
      : navTarget === "drop"
      ? moving
        ? "TO_DROP"
        : "AT_DROP"
      : moving
      ? "TO_PICKUP"
      : "AT_PICKUP"
    : offer
    ? "OFFER"
    : "SEARCHING";

  const etaMin =
    distanceToTargetM != null && distanceToTargetM > 0 ? Math.max(1, Math.ceil(distanceToTargetM / REAL_MPS / 60)) : distanceToTargetM === 0 ? 0 : null;

  return {
    online, phase, offer, offerSecsLeft, rider, navTarget, distanceToTargetM, etaMin, moving, speedMult, earnings, rides,
    goOnline, goOffline, rejectOffer, triggerRequest, setSpeed, togglePause, jumpToPickup, jumpToDrop, setFarFromDrop, refreshStats, reset,
  };
}
