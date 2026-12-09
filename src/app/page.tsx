import { headers } from "next/headers";
import { easyAuthEnabled, MICROSOFT_LOGOUT_HREF, microsoftLoginHref, ROUTE_HEADER, showSwitchNotice } from "@/lib/entra";
import { USER_HEADER } from "@/lib/sso";
import Dashboard from "./Dashboard";

export const dynamic = "force-dynamic";

/** De middleware heeft al gecontroleerd wie dit is en of die erin mag. */
export default async function Page() {
  const h = await headers();
  const raw = h.get(USER_HEADER);
  const route = h.get(ROUTE_HEADER);
  // De overstapmelding alleen voor wie via de oude route binnenkwam, en alleen
  // als de knop erin ook werkt (Easy Auth staat aan).
  const notice = route === "oud" && easyAuthEnabled() && showSwitchNotice();
  return (
    <Dashboard
      user={raw ? decodeURIComponent(raw) : null}
      entraLogoutHref={route === "entra" ? MICROSOFT_LOGOUT_HREF : null}
      microsoftLoginHref={notice ? microsoftLoginHref("/") : null}
    />
  );
}
