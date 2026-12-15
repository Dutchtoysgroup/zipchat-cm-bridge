import { NextResponse, type NextRequest } from "next/server";
import { authDisabled } from "@/lib/authMode";
import { config as appConfig } from "@/lib/config";
import { easyAuthEnabled, ROUTE_HEADER, safeNext } from "@/lib/entra";
import { MIN_SSO_SECRET, ssoSecret, USER_HEADER } from "@/lib/sso";
import { currentIdentity } from "@/lib/toegang";

/**
 * Het dashboard en zijn data-endpoints bevatten klantnamen, e-mailadressen en
 * gesprekstranscripten. Daar kom je alleen in met een persoonlijke aanmelding:
 * met Microsoft via Easy Auth (src/lib/entra.ts), of via admin
 * (src/lib/sso.ts) én toegang in de lijst (src/lib/toegang.ts).
 * Die lijst wordt bij elk verzoek opnieuw gelezen; daarom draait de
 * middleware in Node en niet in de edge-runtime.
 *
 * Open blijven:
 *  - de machine-endpoints: CM en Zipchat kunnen niet aanmelden, en hebben
 *    hun eigen gedeelde geheim;
 *  - /auth (het aanmelden zelf) en /platform (admin, met een handtekening).
 * /.auth/* (Easy Auth) komt hier nooit: App Service handelt dat zelf af.
 * Als Easy Auth op "verplicht" gaat, moeten deze paden daar ook open blijven
 * (open_paden in dtg-data-platform, infra/entra/dashboards.json; zie README).
 */
const MACHINE_PATHS = ["/api/cm/", "/api/zipchat/", "/api/poll", "/platform/", "/api/panel/"];

/**
 * De kopieerpagina van een conceptantwoord: Agent Inbox linkt erheen met een
 * ondertekend token (src/lib/concept.ts). Medewerkers van de klantenservice
 * hoeven dus geen toegang tot het dashboard te hebben.
 */
const SIGNED_PATHS = ["/concept/"];

/**
 * Openbare bestanden: de JS en CSS van Next, de lettertypen en het logo (ook
 * de afgemeld-pagina toont die). `matcher` hieronder slaat ze al over; deze
 * lijst houdt dat zo als iemand de matcher verandert, want anders zou elk
 * bestand een databasevraag kosten en de afgemeld-pagina zonder logo staan.
 */
const PUBLIC_PATHS = ["/_next/static/", "/_next/image", "/fonts/"];
const PUBLIC_FILES = new Set(["/favicon.ico", "/exit-logo.svg"]);

export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (PUBLIC_FILES.has(pathname) || PUBLIC_PATHS.some((p) => pathname.startsWith(p))) return NextResponse.next();
  if (MACHINE_PATHS.some((p) => pathname.startsWith(p))) return NextResponse.next();

  // Het vaste adres is DASHBOARD_URL. Wie via het azurewebsites-adres het
  // dashboard of /auth opent, gaat daarheen: de cookies horen bij één adres.
  // Alleen GET en HEAD; de machine-endpoints hierboven werken op elk adres.
  const ownHost = new URL(appConfig.sso.dashboardUrl).host.toLowerCase();
  const azureHost = process.env.WEBSITE_HOSTNAME?.toLowerCase();
  const host = (req.headers.get("host") ?? "").toLowerCase();
  if (azureHost && azureHost !== ownHost && host === azureHost && (req.method === "GET" || req.method === "HEAD")) {
    return NextResponse.redirect(`${appConfig.sso.dashboardUrl}${pathname}${search}`, 302);
  }
  if (pathname.startsWith("/auth/")) return NextResponse.next();
  if (SIGNED_PATHS.some((p) => pathname.startsWith(p))) return NextResponse.next();

  // Een kop die de browser zelf meestuurt, telt nooit.
  const headers = new Headers(req.headers);
  headers.delete(USER_HEADER);
  headers.delete(ROUTE_HEADER);

  // Zonder SSO alleen door in de expliciete lokale ontwikkelmodus.
  if (authDisabled()) return NextResponse.next({ request: { headers } });
  if (ssoSecret().length < MIN_SSO_SECRET) {
    return new NextResponse("Dashboard niet ingesteld: ADMIN_SSO_SECRET ontbreekt", { status: 503 });
  }

  const user = await currentIdentity(req.headers);
  if (user) {
    headers.set(USER_HEADER, encodeURIComponent(user.name));
    headers.set(ROUTE_HEADER, user.route);
    return NextResponse.next({ request: { headers } });
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ ok: false, error: "Aanmelden vereist" }, { status: 401 });
  }
  // Met Easy Auth aan eerst de keuze (Microsoft of de oude route); zonder
  // rechtstreeks naar admin, zoals altijd.
  if (easyAuthEnabled()) {
    const next = safeNext(`${pathname}${search}`);
    return NextResponse.redirect(`${appConfig.sso.dashboardUrl}/auth/inloggen?volgende=${encodeURIComponent(next)}`, 302);
  }
  return NextResponse.redirect(`${appConfig.sso.dashboardUrl}/auth/login`, 302);
}

export const config = {
  runtime: "nodejs",
  // Zie ook PUBLIC_PATHS.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|fonts/|exit-logo.svg).*)"],
};
