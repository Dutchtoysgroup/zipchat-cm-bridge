import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { oldLoginOpen } from "@/lib/entra";
import { AUDIENCE, cookieAttrs, newState, STATE_COOKIE } from "@/lib/sso";

export const dynamic = "force-dynamic";

/** Door naar admin, die na de aanmelding met een ticket terugstuurt naar /auth/callback. */
export function GET() {
  // De oude route is dicht (OUDE_LOGIN_TOT): de inlogpagina met alleen Microsoft.
  if (!oldLoginOpen()) return NextResponse.redirect(`${config.sso.dashboardUrl}/auth/inloggen`, 302);
  const state = newState();
  const res = NextResponse.redirect(
    `${config.sso.adminUrl}/sso/${AUDIENCE}/start?state=${encodeURIComponent(state)}`,
    302,
  );
  res.headers.append("Set-Cookie", `${STATE_COOKIE}=${state}; ${cookieAttrs(600)}`);
  return res;
}
