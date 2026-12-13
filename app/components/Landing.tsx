"use client";

import { useEffect, useState } from "react";
import { Mic, Bike, Building2, MapPin, ArrowRight } from "lucide-react";
import { cn } from "./ui";

// VOX onboarding — the front door. Two steps on a mobile hero + bottom-sheet:
//   1. pick your language   2. Driver or Admin?
// Driver -> the live driver app. Admin -> /admin. Built on Mico's design system.

interface Lang { code: string; label: string; native: string }
const LANGS: Lang[] = [
  { code: "en-IN", label: "English", native: "English" },
  { code: "hi-IN", label: "Hindi", native: "हिंदी" },
  { code: "kn-IN", label: "Kannada", native: "ಕನ್ನಡ" },
  { code: "ta-IN", label: "Tamil", native: "தமிழ்" },
  { code: "te-IN", label: "Telugu", native: "తెలుగు" },
  { code: "mr-IN", label: "Marathi", native: "मराठी" },
];

export default function Landing({
  onEnter,
  initialLangCode,
  initialStep,
}: {
  onEnter: (lang: string, locked: boolean) => void;
  initialLangCode?: string;
  initialStep?: "lang" | "role";
}) {
  const savedLang = LANGS.find((l) => l.code === initialLangCode) ?? LANGS[0];
  // A returning rider (language already saved) opens straight on the role picker,
  // but the front door — Driver / Customer / Admin — always shows on load.
  const [step, setStep] = useState<"lang" | "role">(initialStep ?? "lang");
  const [lang, setLang] = useState<Lang>(savedLang);
  const [locked, setLocked] = useState(Boolean(initialLangCode));

  // The picker now renders on first paint (before the client knows a language was
  // saved), so a returning user mounts on the language step. When the saved-language
  // signal arrives, jump straight to the role step — but never pull a fresh user who
  // is mid-choosing back to language.
  useEffect(() => {
    if (initialStep === "role" && initialLangCode) {
      setLang(savedLang);
      setLocked(true);
      setStep("role");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialStep, initialLangCode]);

  const chooseLang = (l: Lang) => { setLang(l); setLocked(true); setStep("role"); };
  const skipLang = () => { setLang(LANGS[0]); setLocked(false); setStep("role"); };

  return (
    <div className="fixed inset-0 z-[90] bg-[#070709] flex justify-center overflow-auto">
      <div className="w-full max-w-[440px] min-h-[100dvh] flex flex-col bg-canvas overflow-hidden relative shadow-vox-lg">
        {/* hero — rebranded: deep midnight-violet with a glow, a logo mark, a mic focal,
            and a little delivery rider scooting across the road at the bottom. */}
        <div className="relative flex flex-col min-h-[47dvh] px-5 pt-4 pb-9 text-white overflow-hidden"
          style={{ background: "radial-gradient(135% 105% at 50% -12%, #3A2A78 0%, #241B54 38%, #140E33 72%, #0C0A22 100%)" }}>
          {/* faint grid texture */}
          <div className="absolute inset-0 opacity-[0.06] pointer-events-none"
            style={{ backgroundImage: "linear-gradient(#fff 1px, transparent 1px), linear-gradient(90deg,#fff 1px, transparent 1px)", backgroundSize: "30px 30px" }} />
          {/* violet glow */}
          <div className="absolute -top-24 left-1/2 -translate-x-1/2 h-72 w-72 rounded-full pointer-events-none"
            style={{ background: "radial-gradient(circle, rgba(124,92,255,0.55) 0%, transparent 70%)" }} />

          {/* top bar: logo mark + label */}
          <div className="relative z-10 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="grid place-items-center h-8 w-8 rounded-[11px] bg-primary-500 shadow-[0_6px_18px_rgba(124,92,255,0.6)]">
                <Mic size={16} strokeWidth={2.6} className="text-white" />
              </span>
              <span className="text-[16px] font-black tracking-tight">VOX</span>
            </div>
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-white/55">Voice OS</span>
          </div>

          {/* center: mic focal + wordmark */}
          <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-3.5">
            <div className="relative grid place-items-center h-[72px] w-[72px]">
              <span className="absolute h-[64px] w-[64px] rounded-full bg-primary-400/35" style={{ animation: "voxsonar 1.8s ease-out infinite" }} />
              <span className="absolute h-[64px] w-[64px] rounded-full bg-primary-400/35" style={{ animation: "voxsonar 1.8s ease-out .9s infinite" }} />
              <div className="relative z-10 grid place-items-center h-[62px] w-[62px] rounded-full bg-white/10 border border-white/25 shadow-[0_10px_34px_rgba(124,92,255,0.45)]">
                <Mic size={26} strokeWidth={2.2} />
              </div>
            </div>
            <div className="text-center">
              <div className="text-[37px] font-black tracking-[-0.045em] leading-none">VOX</div>
              <div className="text-[13.5px] font-medium text-white/75 mt-2">India runs on voice.</div>
            </div>
          </div>

          {/* road + rider crossing left → right */}
          <div className="relative z-10 h-12 -mx-5 mt-1">
            <div className="absolute bottom-0 inset-x-0 h-8" style={{ background: "linear-gradient(180deg, transparent, rgba(0,0,0,0.28))" }} />
            {/* moving dashed lane line */}
            <div className="absolute bottom-[13px] inset-x-0 h-[2px]"
              style={{ backgroundImage: "repeating-linear-gradient(90deg, rgba(255,255,255,0.4) 0 14px, transparent 14px 28px)", backgroundSize: "28px 2px", animation: "voxroad .5s linear infinite" }} />
            {/* the rider */}
            <div className="absolute bottom-[7px]" style={{ animation: "voxride 5.5s linear infinite" }}>
              <RiderGlyph />
            </div>
          </div>
        </div>

        {/* bottom sheet */}
        <div className="flex-1 bg-paper rounded-t-sheet -mt-8 px-5 pt-3.5 pb-7 relative z-10 shadow-[0_-10px_30px_rgba(0,0,0,0.5)]">
          <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-line" />
          <div className="flex gap-1.5 justify-center mb-[18px]">
            <span className={cn("h-[7px] rounded-full transition-all", step === "lang" ? "w-[22px] bg-primary-500" : "w-[7px] bg-line")} />
            <span className={cn("h-[7px] rounded-full transition-all", step === "role" ? "w-[22px] bg-primary-500" : "w-[7px] bg-line")} />
          </div>

          {step === "lang" ? (
            <div style={{ animation: "voxrise 240ms ease" }}>
              <h1 className="text-[22px] font-extrabold text-ink tracking-tight">Choose your language</h1>
              <p className="text-[13.5px] text-ink-600 mt-1.5 mb-[18px] leading-relaxed">
                VOX replies in your language — and understands any of them, even mixed. You can change it anytime.
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                {LANGS.map((l) => (
                  <button key={l.code} onClick={() => chooseLang(l)}
                    className="flex flex-col items-start gap-0.5 px-4 py-[15px] rounded-2xl border-[1.5px] border-line bg-paper
                               hover:border-primary-200 active:scale-[0.97] transition-all cursor-pointer">
                    <span className="text-[19px] font-extrabold text-ink">{l.native}</span>
                    <span className="text-xs font-semibold text-ink-400">{l.label}</span>
                  </button>
                ))}
              </div>
              <button onClick={skipLang} className="w-full mt-4 py-3 text-[13.5px] font-semibold text-ink-400 hover:text-ink-600 transition-colors cursor-pointer">
                Skip — English, or auto-match what I speak →
              </button>
            </div>
          ) : (
            <div style={{ animation: "voxrise 240ms ease" }}>
              <h1 className="text-[22px] font-extrabold text-ink tracking-tight">How will you use VOX?</h1>
              <p className="text-[13.5px] text-ink-600 mt-1.5 mb-[18px]">Pick your role to continue.</p>

              <RoleRow icon={<Bike size={24} />} title="I'm a Driver" sub="Run your rides hands-free, by voice." onClick={() => onEnter(lang.code, locked)} />
              <RoleRow icon={<MapPin size={24} />} title="I'm a Customer" sub="Track your delivery live — partner, ETA & route." href="/track" />
              <RoleRow icon={<Building2 size={24} />} title="I'm an Admin" sub="Set up VOX for your fleet — commands & rules." href="/admin" />

              <button onClick={() => setStep("lang")} className="w-full mt-4 py-3 text-[13.5px] font-semibold text-ink-400 hover:text-ink-600 transition-colors cursor-pointer">
                ← Change language · {lang.native}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function RoleRow({ icon, title, sub, onClick, href }: { icon: React.ReactNode; title: string; sub: string; onClick?: () => void; href?: string }) {
  const cls = "flex items-center gap-3.5 w-full p-4 rounded-[18px] border-[1.5px] border-line bg-paper mb-3 cursor-pointer transition-shadow hover:shadow-vox no-underline";
  const inner = (
    <>
      <span className="grid place-items-center h-12 w-12 rounded-[14px] bg-primary-500/15 text-primary-400 shrink-0">{icon}</span>
      <span className="flex-1 text-left">
        <span className="block text-[16.5px] font-extrabold text-ink">{title}</span>
        <span className="block text-[13px] text-ink-600 mt-0.5">{sub}</span>
      </span>
      <ArrowRight size={20} className="text-primary-500" />
    </>
  );
  return href ? <a href={href} className={cls}>{inner}</a> : <button onClick={onClick} className={cls}>{inner}</button>;
}

// A tiny delivery rider on a scooter (facing right), with a VOX-violet delivery box and
// speed lines. Pure SVG so it stays crisp and keyless — on theme for a gig-rider product.
function RiderGlyph() {
  return (
    <svg width="60" height="40" viewBox="0 0 60 40" fill="none" aria-hidden="true">
      {/* speed lines */}
      <g stroke="rgba(255,255,255,0.5)" strokeWidth="1.6" strokeLinecap="round">
        <line x1="0" y1="15" x2="7" y2="15" />
        <line x1="2" y1="21" x2="10" y2="21" />
      </g>
      {/* delivery box */}
      <rect x="12" y="11" width="11" height="10" rx="2" fill="#7C5CFF" stroke="#fff" strokeWidth="1.3" />
      <line x1="17.5" y1="11" x2="17.5" y2="21" stroke="#fff" strokeWidth="0.8" opacity="0.6" />
      {/* scooter deck → front shield */}
      <path d="M18 30 L35 30 Q38 30 39 27 L43 18" stroke="#fff" strokeWidth="2.3" strokeLinecap="round" fill="none" />
      <path d="M43 18 L47 16.5" stroke="#fff" strokeWidth="2.3" strokeLinecap="round" />
      {/* rider: leg, torso, arm, helmet */}
      <path d="M28 30 L30 23" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M28 27 L32 17" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      <path d="M32 18 L41 17" stroke="#fff" strokeWidth="2.3" strokeLinecap="round" />
      <circle cx="34" cy="11.5" r="4.4" fill="#fff" />
      {/* wheels */}
      <circle cx="19" cy="32" r="5.6" fill="#140E33" stroke="#fff" strokeWidth="2.2" />
      <circle cx="19" cy="32" r="1.3" fill="#fff" />
      <circle cx="43" cy="32" r="5.6" fill="#140E33" stroke="#fff" strokeWidth="2.2" />
      <circle cx="43" cy="32" r="1.3" fill="#fff" />
    </svg>
  );
}
