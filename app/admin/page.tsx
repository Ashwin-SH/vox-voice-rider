import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { listTenants } from "@/lib/tenantConfig";
import { verifySession, ADMIN_COOKIE } from "@/lib/adminAuth";
import AdminSettings from "../components/AdminSettings";

export const dynamic = "force-dynamic";

// The VOX admin product: each company's admin configures VOX for their drivers.
// Gated — an unauthenticated visitor is sent to the sign-in screen first.
export default async function AdminPage() {
  const session = verifySession((await cookies()).get(ADMIN_COOKIE)?.value);
  if (!session) redirect("/admin/login");
  return <AdminSettings tenants={listTenants()} />;
}
