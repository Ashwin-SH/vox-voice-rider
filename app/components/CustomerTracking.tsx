"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MapPin, Navigation2, PackageCheck, CircleCheck, Phone, Bike, Radio, Mic, ArrowRight, Loader2 } from "lucide-react";
import type { GeoPoint, Order, OrderStatus } from "@/lib/types";
import { distanceMeters } from "@/lib/geo";
import { PLACES, type Place, quote, matchRoute, isBookConfirm } from "@/lib/places";
import RideMap from "./RideMap";
import { useVoice } from "./useVoice";
import { cn } from "./ui";

// The CUSTOMER surface — a full voice-first booking + live-tracking flow.
//   1. Book: say (or tap) a source → destination. We compute a real, distance-based
//      fare (never hardcoded) and read it back. "Find Ride" creates an AVAILABLE order.
//   2. Finding: the order waits in the shared pool; the rider's app offers it.
//   3. Tracking: once the rider accepts, the customer watches the partner approach —
//      synced from the same order the rider is acting on, polled every ~2s.
// Voice is first-class but every step has a visual fallback, so a mishear never blocks.

const POLL_MS = 2000;
const SPEED_MPS = 6.5;
const STORE_KEY = "vox_customer_ride";
const BOOK_LANG = "en-IN"; // STT hint; Sarvam auto-detects, place-matching is multilingual

export default function CustomerTracking({ hasSarvam = false }: { hasSarvam?: boolean }) {
  const [bookedId, setBookedId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try { setBookedId(localStorage.getItem(STORE_KEY)); } catch { /* ignore */ }
    setReady(true);
  }, []);

  const onBooked = useCallback((id: string) => {
    try { localStorage.setItem(STORE_KEY, id); } catch { /* ignore */ }
    setBookedId(id);
  }, []);
  const onEnded = useCallback(() => {
    try { localStorage.removeItem(STORE_KEY); } catch { /* ignore */ }
    setBookedId(null);
  }, []);

  if (!ready) {
    return <Shell><div className="flex-1 grid place-items-center text-ink-400 text-sm">Loading…</div></Shell>;
  }
  return bookedId
    ? <TrackingView orderId={bookedId} hasSarvam={hasSarvam} onEnded={onEnded} />
    : <BookingView hasSarvam={hasSarvam} onBooked={onBooked} />;
}

// ---------------------------------------------------------------- shared shell
function Shell({ children, live }: { children: React.ReactNode; live?: "live" | "off" | null }) {
  return (
    <div className="fixed inset-0 bg-[#070709] flex justify-center overflow-auto">
      <div className="w-full max-w-[440px] min-h-[100dvh] flex flex-col bg-canvas relative shadow-vox-lg">
        <div className="px-5 pt-4 pb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-[15px] font-extrabold tracking-tight text-ink">VOX</span>
            <span className="text-[11px] font-medium text-ink-400">{live ? "Track your ride" : "Book a ride"}</span>
          </div>
          {live && (
            <span className={cn("flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full",
              live === "off" ? "bg-amber-500/15 text-amber-600" : "bg-emerald-500/15 text-emerald-600")}>
              <Radio size={12} className={live === "off" ? "" : "animate-pulse"} />
              {live === "off" ? "Reconnecting…" : "Live"}
            </span>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- booking view
function BookingView({ hasSarvam, onBooked }: { hasSarvam: boolean; onBooked: (id: string) => void }) {
  const voice = useVoice();
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  const [picking, setPicking] = useState<"from" | "to" | null>(null);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState("Say your trip or pick below — e.g. “from Koramangala to HSR Layout”.");

  const fromRef = useRef<Place | null>(null); fromRef.current = from;
  const toRef = useRef<Place | null>(null); toRef.current = to;

  const q = from && to && from.id !== to.id ? quote(from, to) : null;

  const say = useCallback((t: string) => {
    void (hasSarvam ? voice.speakSarvam(t, BOOK_LANG) : voice.speak(t, BOOK_LANG));
  }, [hasSarvam, voice]);

  const readback = useCallback((f: Place, t: Place) => {
    const qq = quote(f, t);
    setHint(`${f.name} → ${t.name} · ₹${qq.fare} · ~${qq.etaMin} min. Say “yes” or tap Find Ride.`);
    say(`Ride from ${f.name} to ${t.name}. Fare ${qq.fare} rupees, about ${qq.etaMin} minutes. Say yes to book, or tap find ride.`);
  }, [say]);

  const book = useCallback(async () => {
    const f = fromRef.current, t = toRef.current;
    if (!f || !t || f.id === t.id || busy) return;
    setBusy(true);
    setHint("Finding you a ride…");
    try {
      const res = await fetch("/api/rides", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromId: f.id, toId: t.id }),
      });
      const d = await res.json();
      if (!res.ok || !d.order?.id) { setHint(d.error ?? "Couldn't book — try again."); setBusy(false); return; }
      say(`Looking for a ride from ${f.name} to ${t.name}.`);
      onBooked(d.order.id);
    } catch {
      setHint("Network error — try again.");
      setBusy(false);
    }
  }, [busy, say, onBooked]);

  const handleSpoken = useCallback((text: string) => {
    const r = matchRoute(text);
    const f0 = fromRef.current, t0 = toRef.current;
    // "yes / book it" when a route is already set → create the ride.
    if (!r.from && f0 && t0 && f0.id !== t0.id && isBookConfirm(text)) { void book(); return; }
    if (r.from && r.to && r.from.id !== r.to.id) { setFrom(r.from); setTo(r.to); readback(r.from, r.to); return; }
    if (r.from && !r.to) {
      if (!f0) { setFrom(r.from); setHint(`From ${r.from.name}. Where to?`); say(`From ${r.from.name}. Where to?`); }
      else if (r.from.id !== f0.id && !t0) { setTo(r.from); readback(f0, r.from); }
      else { setFrom(r.from); setTo(null); setHint(`From ${r.from.name}. Where to?`); say(`From ${r.from.name}. Where to?`); }
      return;
    }
    if (f0 && t0 && isBookConfirm(text)) { void book(); return; }
    setHint("Didn’t catch the places — pick them below or try again.");
    say("I didn't catch the locations. Please pick them on screen, or say your trip again.");
  }, [book, readback, say]);

  const onMic = useCallback(async () => {
    if (listening || busy) return;
    voice.stopSpeaking();
    setListening(true);
    setHint("Listening…");
    try {
      const res = hasSarvam ? await voice.listenSarvam(6000) : await voice.listen(BOOK_LANG);
      const text = (res.transcript ?? "").trim();
      if (!text) { setHint("Didn’t hear anything — try again or pick below."); return; }
      handleSpoken(text);
    } catch {
      setHint("Couldn’t hear you — pick your trip below, or try the mic again.");
    } finally {
      setListening(false);
    }
  }, [listening, busy, hasSarvam, voice, handleSpoken]);

  const choose = (p: Place) => {
    if (picking === "from") { setFrom(p); if (to && to.id === p.id) setTo(null); }
    else if (picking === "to") { setTo(p); if (from && from.id === p.id) setFrom(null); }
    setPicking(null);
    const f = picking === "from" ? p : from;
    const t = picking === "to" ? p : to;
    if (f && t && f.id !== t.id) readback(f, t);
  };

  return (
    <Shell>
      <div className="flex-1 flex flex-col px-5 pb-7">
        <h1 className="text-[22px] font-extrabold text-ink tracking-tight mt-1">Where to?</h1>
        <p className="text-[13px] text-ink-500 mt-1 mb-4 min-h-[34px]">{hint}</p>

        {/* From / To slots */}
        <div className="rounded-2xl border border-line bg-paper overflow-hidden mb-3">
          <Slot label="Pickup" place={from} active={picking === "from"} onClick={() => setPicking(picking === "from" ? null : "from")} />
          <div className="h-px bg-line mx-4" />
          <Slot label="Drop" place={to} active={picking === "to"} onClick={() => setPicking(picking === "to" ? null : "to")} />
        </div>

        {/* Location picker list */}
        {picking && (
          <div className="rounded-2xl border border-line bg-paper mb-3 max-h-[240px] overflow-y-auto" style={{ animation: "voxrise 180ms ease" }}>
            {PLACES.map((p) => {
              const disabled = (picking === "from" ? to : from)?.id === p.id;
              return (
                <button key={p.id} disabled={disabled} onClick={() => choose(p)}
                  className={cn("flex items-center gap-3 w-full px-4 py-2.5 text-left border-b border-line last:border-0 transition-colors",
                    disabled ? "opacity-35 cursor-not-allowed" : "hover:bg-primary-500/8 cursor-pointer")}>
                  <MapPin size={16} className="text-primary-400 shrink-0" />
                  <span className="flex-1">
                    <span className="block text-[14.5px] font-semibold text-ink">{p.name}</span>
                    <span className="block text-[11.5px] text-ink-400">{p.area} Bengaluru</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Fare card */}
        {q && (
          <div className="rounded-2xl border border-line bg-paper p-4 mb-3 flex items-center justify-between" style={{ animation: "voxrise 180ms ease" }}>
            <div>
              <div className="text-[12px] text-ink-400 font-medium">Estimated fare · {q.km} km · ~{q.etaMin} min</div>
              <div className="text-[28px] font-black tracking-tight text-ink leading-tight">₹{q.fare}</div>
              <div className="text-[11px] text-ink-400">Distance-based — no surge</div>
            </div>
            <div className="text-right text-[12px] text-ink-500 font-semibold max-w-[42%]">
              {q.from.name} <span className="text-ink-300">→</span> {q.to.name}
            </div>
          </div>
        )}

        <div className="flex-1" />

        {/* Mic + Find Ride */}
        <div className="flex items-center gap-3 mt-2">
          <button onClick={onMic} disabled={busy} aria-label="Speak your trip"
            className={cn("grid place-items-center h-[52px] w-[52px] rounded-full shrink-0 transition-all cursor-pointer",
              listening ? "bg-primary-500 text-white scale-105 shadow-vox" : "bg-primary-500/15 text-primary-400 hover:bg-primary-500/25")}>
            {listening ? <Mic size={22} className="animate-pulse" /> : <Mic size={22} />}
          </button>
          <button onClick={() => void book()} disabled={!q || busy}
            className={cn("flex-1 flex items-center justify-center gap-2 h-[52px] rounded-full text-[16px] font-extrabold transition-all",
              q && !busy ? "bg-primary-500 text-white hover:bg-primary-600 cursor-pointer active:scale-[0.98]" : "bg-line text-ink-400 cursor-not-allowed")}>
            {busy ? <><Loader2 size={18} className="animate-spin" /> Booking…</> : <>Find Ride <ArrowRight size={18} /></>}
          </button>
        </div>
      </div>
    </Shell>
  );
}

function Slot({ label, place, active, onClick }: { label: string; place: Place | null; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className={cn("flex items-center gap-3 w-full px-4 py-3.5 text-left transition-colors cursor-pointer", active ? "bg-primary-500/8" : "hover:bg-primary-500/5")}>
      <span className={cn("h-2.5 w-2.5 rounded-full shrink-0", label === "Pickup" ? "bg-primary-400" : "bg-emerald-500")} />
      <span className="flex-1">
        <span className="block text-[11px] font-semibold uppercase tracking-wide text-ink-400">{label}</span>
        <span className={cn("block text-[15.5px] font-bold", place ? "text-ink" : "text-ink-300")}>{place ? place.name : "Select location"}</span>
      </span>
    </button>
  );
}

// ---------------------------------------------------------------- tracking view
const STEPS: { status: OrderStatus; label: string; prog: number }[] = [
  { status: "ACCEPTED", label: "Partner assigned", prog: 0.12 },
  { status: "NAVIGATING_PICKUP", label: "Heading to pickup", prog: 0.38 },
  { status: "PICKED_UP", label: "Picked up", prog: 0.5 },
  { status: "NAVIGATING_DROP", label: "On the way to drop", prog: 0.82 },
  { status: "DELIVERED", label: "Reached drop", prog: 1 },
  { status: "PAID", label: "Completed", prog: 1 },
];
const STEP_INDEX = (s: OrderStatus) => STEPS.findIndex((x) => x.status === s);
const lerp = (a: GeoPoint, b: GeoPoint, t: number): GeoPoint => ({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
const posAt = (p: number, o: GeoPoint, pk: GeoPoint, d: GeoPoint): GeoPoint => p <= 0.5 ? lerp(o, pk, p / 0.5) : lerp(pk, d, (p - 0.5) / 0.5);
function prettyRider(id: string | null): string {
  if (!id) return "Assigning a partner…";
  const n = id.replace(/^rider_/, "").replace(/[_-]+/g, " ").trim();
  return n ? n.replace(/\b\w/g, (c) => c.toUpperCase()) : "Your partner";
}

function TrackingView({ orderId, hasSarvam, onEnded }: { orderId: string; hasSarvam: boolean; onEnded: () => void }) {
  const voice = useVoice();
  const [order, setOrder] = useState<Order | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [offline, setOffline] = useState(false);
  const prevStatus = useRef<OrderStatus | null>(null);
  const missCount = useRef(0);

  const say = useCallback((t: string) => { void (hasSarvam ? voice.speakSarvam(t, "en-IN") : voice.speak(t, "en-IN")); }, [hasSarvam, voice]);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch("/api/orders", { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { orders: Order[] };
        if (!alive) return;
        const found = (data.orders ?? []).find((o) => o.id === orderId) ?? null;
        setOffline(false);
        setLoaded(true);
        if (!found) {
          // The order vanished (demo reset). Give it a couple of polls before ending.
          missCount.current += 1;
          if (missCount.current >= 3) onEnded();
          return;
        }
        missCount.current = 0;
        // Spoken sync cues on key transitions.
        const prev = prevStatus.current;
        if (prev && prev !== found.status) {
          if (found.status === "ACCEPTED") say(`Good news — your ride is confirmed. ${prettyRider(found.rider_id)} is on the way.`);
          else if (found.status === "PICKED_UP") say("Your ride has started.");
          else if (found.status === "DELIVERED") say("You've reached your destination.");
        }
        prevStatus.current = found.status;
        setOrder(found);
      } catch {
        if (alive) { setOffline(true); setLoaded(true); }
      }
    };
    void tick();
    const id = setInterval(tick, POLL_MS);
    return () => { alive = false; clearInterval(id); };
  }, [orderId, onEnded, say]);

  const pickup: GeoPoint | null = order ? { lat: order.pickup_lat, lng: order.pickup_lng } : null;
  const drop: GeoPoint | null = order ? { lat: order.drop_lat, lng: order.drop_lng } : null;
  const origin: GeoPoint | null = pickup && drop ? { lat: pickup.lat + (pickup.lat - drop.lat) * 0.5, lng: pickup.lng + (pickup.lng - drop.lng) * 0.5 } : null;

  const waiting = order?.status === "AVAILABLE";
  const targetProg = order && !waiting ? STEPS[Math.max(0, STEP_INDEX(order.status))]?.prog ?? 0 : 0;
  const progRef = useRef(0);
  const [rider, setRider] = useState<GeoPoint | null>(null);

  useEffect(() => {
    if (!origin || !pickup || !drop || waiting) { setRider(null); return; }
    let raf = 0;
    const step = () => {
      const cur = progRef.current;
      const next = cur + (targetProg - cur) * 0.08;
      progRef.current = Math.abs(targetProg - next) < 0.0005 ? targetProg : next;
      setRider(posAt(progRef.current, origin, pickup, drop));
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetProg, waiting, order?.id, origin?.lat, origin?.lng, pickup?.lat, pickup?.lng, drop?.lat, drop?.lng]);

  if (!loaded) return <Shell live="live"><div className="flex-1 grid place-items-center text-ink-400 text-sm">Loading your ride…</div></Shell>;
  if (!order) return <Shell live={offline ? "off" : "live"}><div className="flex-1 grid place-items-center text-ink-400 text-sm">Finding your ride…</div></Shell>;

  // Finding state — booked, waiting for a rider to accept.
  if (waiting) {
    return (
      <Shell live={offline ? "off" : "live"}>
        <div className="flex-1 flex flex-col px-5 pb-7">
          <div className="flex-1 grid place-items-center text-center">
            <div>
              <span className="relative grid place-items-center h-20 w-20 mx-auto mb-5">
                <span className="absolute h-20 w-20 rounded-full bg-primary-500/20" style={{ animation: "voxsonar 1.8s ease-out infinite" }} />
                <span className="relative grid place-items-center h-16 w-16 rounded-full bg-primary-500/15 text-primary-400"><Bike size={30} /></span>
              </span>
              <div className="text-[19px] font-extrabold text-ink">Ride requested ✓</div>
              <p className="text-[13px] text-ink-500 mt-1.5">Sent to nearby partners — matching you now.</p>
            </div>
          </div>
          <div className="rounded-2xl border border-line bg-paper p-4 mb-3">
            <div className="flex items-center gap-2 text-[13px] text-ink-600 mb-2">
              <MapPin size={15} className="text-primary-400" />
              <span className="font-bold text-ink">{order.pickup_name}</span><span className="text-ink-300">→</span>
              <span className="font-bold text-ink">{order.drop_name}</span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-[22px] font-black text-ink">₹{order.cod_amount}</span>
              <span className="text-[12px] text-ink-400">· {order.distance_km} km</span>
            </div>
          </div>
          <button onClick={onEnded} className="w-full py-3 text-[13.5px] font-semibold text-ink-400 hover:text-ink-600 transition-colors cursor-pointer">
            Cancel search
          </button>
        </div>
      </Shell>
    );
  }

  const idx = STEP_INDEX(order.status);
  const navTarget: "pickup" | "drop" = progRef.current < 0.5 ? "pickup" : "drop";
  const target = navTarget === "pickup" ? pickup : drop;
  const remainingM = rider && target ? distanceMeters(rider, target) : 0;
  const etaMin = Math.max(1, Math.round(remainingM / SPEED_MPS / 60));
  const done = order.status === "DELIVERED" || order.status === "PAID";

  return (
    <Shell live={offline ? "off" : "live"}>
      <div className="flex-1 flex flex-col px-5 pb-7">
        <div className="h-[220px] rounded-2xl overflow-hidden border border-line mb-4">
          {rider && <RideMap rider={rider} pickup={pickup} drop={drop} pickupName={order.pickup_name} dropName={order.drop_name} navTarget={navTarget} active />}
        </div>

        <div className="flex items-center justify-between mb-4">
          <div>
            <div className="text-[13px] text-ink-400 font-medium">
              {done ? "Your ride is" : navTarget === "pickup" ? "Partner reaching you in" : "Arriving in"}
            </div>
            <div className="text-[26px] font-black tracking-tight text-ink leading-tight">
              {done ? (order.status === "PAID" ? "Completed" : "Arrived") : `~${etaMin} min`}
            </div>
          </div>
          {!done
            ? <div className="text-right"><div className="text-[13px] text-ink-400 font-medium">Fare</div><div className="text-[20px] font-extrabold text-ink">₹{order.cod_amount}</div></div>
            : <CircleCheck size={40} className="text-emerald-500" />}
        </div>

        <div className="flex items-center gap-3 p-3.5 rounded-2xl border border-line bg-paper mb-4">
          <span className="grid place-items-center h-11 w-11 rounded-full bg-primary-500/15 text-primary-400 shrink-0"><Bike size={22} /></span>
          <div className="flex-1 min-w-0">
            <div className="text-[15px] font-extrabold text-ink truncate">{prettyRider(order.rider_id)}</div>
            <div className="text-[12.5px] text-ink-500">Your ride partner · ₹{order.cod_amount} · {order.distance_km} km</div>
          </div>
          <span className="grid place-items-center h-10 w-10 rounded-full bg-primary-500 text-white shrink-0" aria-label="Call partner"><Phone size={18} /></span>
        </div>

        <div className="rounded-2xl border border-line bg-paper p-4">
          {STEPS.filter((s) => s.status !== "PAID" || order.status === "PAID").map((s) => {
            const sIdx = STEP_INDEX(s.status);
            const reached = idx >= sIdx, current = idx === sIdx;
            return (
              <div key={s.status} className="flex items-center gap-3 py-[7px]">
                <span className={cn("grid place-items-center h-7 w-7 rounded-full shrink-0 transition-colors", reached ? "bg-primary-500 text-white" : "bg-line text-ink-400")}>
                  <StepIcon status={s.status} size={15} />
                </span>
                <span className={cn("text-[14px] transition-colors", current ? "font-extrabold text-ink" : reached ? "font-semibold text-ink-600" : "font-medium text-ink-400")}>{s.label}</span>
                {current && !done && <span className="ml-auto text-[11px] font-bold text-primary-500 bg-primary-500/12 px-2 py-0.5 rounded-full">Now</span>}
              </div>
            );
          })}
        </div>

        {order.status === "PAID" && (
          <button onClick={onEnded} className="w-full mt-4 h-[48px] rounded-full bg-primary-500 text-white text-[15px] font-extrabold hover:bg-primary-600 transition-colors cursor-pointer">
            Book another ride
          </button>
        )}
      </div>
    </Shell>
  );
}

function StepIcon({ status, size }: { status: OrderStatus; size: number }) {
  if (status === "ACCEPTED") return <Bike size={size} />;
  if (status === "NAVIGATING_PICKUP" || status === "NAVIGATING_DROP") return <Navigation2 size={size} />;
  if (status === "PICKED_UP") return <PackageCheck size={size} />;
  return <CircleCheck size={size} />;
}
