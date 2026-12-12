"use client";

import { useState } from "react";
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

export default function Landing({ onEnter }: { onEnter: (lang: string, locked: boolean) => void }) {
  const [step, setStep] = useState<"lang" | "role">("lang");
  const [lang, setLang] = useState<Lang>(LANGS[0]);
  const [locked, setLocked] = useState(false);

  const chooseLang = (l: Lang) => { setLang(l); setLocked(true); setStep("role"); };
  const skipLang = () => { setLang(LANGS[0]); setLocked(false); setStep("role"); };

  return (
    <div className="fixed inset-0 z-[90] bg-[#070709] flex justify-center overflow-auto">
      <div className="w-full max-w-[440px] min-h-[100dvh] flex flex-col bg-canvas overflow-hidden relative shadow-vox-lg">
        {/* hero */}
        <div className="flex flex-col min-h-[46dvh] px-5 pt-4 pb-14 text-white bg-[linear-gradient(160deg,#7C5CFF_0%,#6A45F5_58%,#5A34E0_100%)]">
          <div className="flex items-center justify-between">
            <span className="text-[15px] font-extrabold tracking-tight">VOX</span>
            <span className="text-[11px] font-medium text-white/70">Voice operating layer</span>
          </div>
          <div className="flex-1 flex flex-col items-center justify-center gap-4">
            <div className="relative grid place-items-center h-[76px] w-[76px]">
              <span className="absolute h-[68px] w-[68px] rounded-full bg-white/25" style={{ animation: "voxsonar 1.8s ease-out infinite" }} />
              <span className="absolute h-[68px] w-[68px] rounded-full bg-white/25" style={{ animation: "voxsonar 1.8s ease-out .8s infinite" }} />
              <div className="relative z-10 grid place-items-center h-[68px] w-[68px] rounded-full bg-white/15 border border-white/35">
                <Mic size={28} strokeWidth={2} />
              </div>
            </div>
            <div className="text-center">
              <div className="text-[34px] font-black tracking-[-0.04em] leading-none">VOX</div>
              <div className="text-[14.5px] font-medium text-white/80 mt-2">India runs on voice.</div>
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
