import { getVoiceConfig } from "@/lib/config";
import CustomerTracking from "../components/CustomerTracking";

// /track — the customer surface: voice-first booking + live tracking. Reached from the
// landing page's "I'm a Customer" role. Env read at request time (keyless-safe).
export const dynamic = "force-dynamic";

export default function TrackPage() {
  const { hasSarvam } = getVoiceConfig();
  return <CustomerTracking hasSarvam={hasSarvam} />;
}
