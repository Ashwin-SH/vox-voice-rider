"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, User, Lock, ArrowRight, AlertCircle } from "lucide-react";
import { Button } from "../../components/ui";

// VOX admin sign-in. The admin enters their fleet ID + password; the credentials are
// checked server-side (/api/admin/login) which sets a signed HttpOnly session cookie.
// On success we land on the console. Demo logins: rapido / rapido (or uber / uber).
export default function AdminLoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (r.ok) {
        router.replace("/admin");
        router.refresh();
        return;
      }
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      setErr(j.error ?? "Incorrect ID or password");
    } catch {
      setErr("Something went wrong — please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[#070709] flex justify-center">
      <div className="w-full max-w-[440px] min-h-[100dvh] flex flex-col bg-canvas px-5 shadow-vox-lg">
        {/* brand bar */}
        <div className="flex items-center justify-between pt-5">
          <span className="text-[15px] font-extrabold tracking-tight text-ink">VOX</span>
          <span className="text-[11px] font-medium text-ink-400">Admin console</span>
        </div>

        <div className="flex-1 flex flex-col justify-center pb-10">
          <div className="grid place-items-center h-16 w-16 rounded-[18px] bg-primary-500/15 text-primary-400 mb-5">
            <Building2 size={30} strokeWidth={2} />
          </div>
          <h1 className="text-[26px] font-black tracking-[-0.03em] text-ink">Sign in to VOX</h1>
          <p className="text-[13.5px] text-ink-600 mt-2 mb-7 leading-relaxed">
            Configure VOX for your fleet — the voice commands your drivers get and the rules behind them.
          </p>

          <form onSubmit={submit} className="flex flex-col gap-3">
            <Field icon={<User size={18} />} label="Fleet ID">
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="username"
                placeholder="e.g. rapido"
                className="w-full h-12 bg-paper rounded-xl border-[1.5px] border-line pl-11 pr-3.5 text-[15px] text-ink placeholder:text-ink-400 outline-none focus:border-primary-500 transition-colors"
              />
            </Field>
            <Field icon={<Lock size={18} />} label="Password">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="••••••••"
                className="w-full h-12 bg-paper rounded-xl border-[1.5px] border-line pl-11 pr-3.5 text-[15px] text-ink placeholder:text-ink-400 outline-none focus:border-primary-500 transition-colors"
              />
            </Field>

            {err && (
              <div className="flex items-center gap-2 text-[13px] font-semibold text-danger bg-danger/10 border border-danger/30 rounded-xl px-3.5 py-2.5">
                <AlertCircle size={16} className="shrink-0" />
                {err}
              </div>
            )}

            <Button type="submit" size="lg" block disabled={busy} className="mt-1.5">
              {busy ? "Signing in…" : "Sign in"}
              {!busy && <ArrowRight size={18} />}
            </Button>
          </form>

          <a href="/" className="text-center mt-5 text-[13px] font-semibold text-ink-400 hover:text-ink-600 transition-colors">
            ← Back to VOX
          </a>
        </div>
      </div>
    </div>
  );
}

function Field({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[12.5px] font-semibold text-ink-600 mb-1.5">{label}</span>
      <span className="relative block">
        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-400">{icon}</span>
        {children}
      </span>
    </label>
  );
}
