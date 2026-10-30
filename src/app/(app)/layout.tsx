import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { Sidebar, PmRail } from "@/components/pm/Sidebar";
import { AppShell, AgentDock } from "@erp-ui";
import { TopBar } from "@/components/pm/TopBar";
import { getCurrentUser } from "@/lib/auth/session";
import { listShellOrgs } from "@/lib/auth/shell-orgs";
import { loadShellNav } from "@erp-ui/server";
import { SHELL_URL } from "@erp-ui";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) {
    const h = await headers();
    const currentUrl = h.get("x-url");
    redirect(currentUrl ? `/sign-in?next=${encodeURIComponent(currentUrl)}` : "/sign-in");
  }

  // No entitlement claim reaches this module, so the rail shows every live
  // application. Per the suite rule, only a real entitlement answer may shrink
  // it — a missing one must not.
  // Best-effort: an unreachable shell collapses the switcher to a label.
  //
  // White-label chrome and entitlement, both from the shell in one call.
  // Best-effort: brandVars(null) draws the erp.io defaults.
  //
  // Independent of each other, so asked together rather than one after the
  // other — this layout renders on every navigation.
  const [orgs, { brand, modules, parked }] = await Promise.all([listShellOrgs(), loadShellNav({ module: "pm" })]);

  // Beyond the plan's slots: send them to billing. A failed nav yields
  // parked: [] so an outage never locks anyone out.
  if (parked.includes("pm")) redirect(`${SHELL_URL}/settings/org/billing?over=pm`);


  return (
    <AppShell
      brand={brand}
      moduleLabel="Projects"
      rail={<PmRail brand={brand} modules={modules} />}
      sidebar={<Sidebar user={user} orgs={orgs} />}
    >
      <TopBar user={user} />
      <main className="flex-1 overflow-auto">{children}</main>
      {/* The assistant. Inside the frame so it is present on every page of
          this module rather than remembered per page. */}
      <AgentDock moduleKey="pm" />
    </AppShell>
  );
}
