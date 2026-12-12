import { getVoiceConfig } from "@/lib/config";
import { listTenants } from "@/lib/tenantConfig";
import Console from "../components/Console";

export const dynamic = "force-dynamic";

// Driver preview: the voice experience a company's drivers get, running whatever
// that company's admin configured. ?tenant=uber opens straight on that company.
export default async function DrivePage({ searchParams }: { searchParams: Promise<{ tenant?: string }> }) {
  const { tenant } = await searchParams;
  const { hasSarvam, hasGemini, provider } = getVoiceConfig();
  const tenants = listTenants().map((t) => ({ id: t.id, name: t.name, tagline: `${t.role}s · voice-operated`, accent: t.accent, states: [] as string[] }));
  return <Console tenants={tenants} initialTenant={tenant} hasSarvam={hasSarvam} hasGemini={hasGemini} voiceProvider={provider} />;
}
