/**
 * Inloggen met Microsoft (Entra) via Easy Auth van App Service, naast de oude
 * route via admin (sso.ts). Gedeelde regels: dtg-data-platform,
 * docs/entra-login-migratie.md. Tot 17-12-2026 staat Easy Auth op
 * "optioneel": /.auth/login/aad werkt, anonieme verzoeken komen gewoon bij de
 * app. Daarna op "verplicht" en gaat de oude route uit.
 *
 * Entra-app "Zipchat Bridge Login" heeft "toewijzing vereist" met groep
 * Zipchat-Bridge-Access: wie via Microsoft binnenkomt, zit in die groep. Een
 * geldige identiteit is dus genoeg om erin te mogen; VASTE_TOEGANG en de tabel
 * toegang gelden alleen nog voor de oude route.
 */

export type EntraUser = { oid: string | null; email: string; name: string };

/** De middleware zegt hierin tegen de pagina langs welke route iemand binnenkwam. */
export const ROUTE_HEADER = "x-bridge-route";
export type LoginRoute = "entra" | "oud";

/**
 * App Service zet WEBSITE_AUTH_ENABLED=True zodra Easy Auth aanstaat, en
 * stript dan X-MS-CLIENT-PRINCIPAL uit binnenkomende verzoeken. Zonder Easy
 * Auth kan iedereen die kop zelf meesturen: dan telt hij niet.
 */
export function easyAuthEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.WEBSITE_AUTH_ENABLED === "True";
}

const OID_CLAIMS = ["http://schemas.microsoft.com/identity/claims/objectidentifier", "oid"];
const EMAIL_CLAIMS = [
  "preferred_username",
  "email",
  "emails",
  "upn",
  "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress",
  "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn",
];
const NAME_CLAIMS = ["name", "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name"];

/** De Entra-identiteit uit X-MS-CLIENT-PRINCIPAL, of null als die er niet is of niet telt. */
export function entraUser(
  headers: Pick<Headers, "get">,
  env: Record<string, string | undefined> = process.env,
): EntraUser | null {
  if (!easyAuthEnabled(env)) return null;
  const raw = headers.get("x-ms-client-principal");
  if (!raw || raw.length > 64 * 1024) return null;
  let block: unknown;
  try {
    block = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
  } catch {
    return null;
  }
  if (!block || typeof block !== "object" || !Array.isArray((block as { claims?: unknown }).claims)) return null;

  const claims = new Map<string, string>();
  for (const c of (block as { claims: unknown[] }).claims) {
    if (!c || typeof c !== "object") continue;
    const { typ, val } = c as { typ?: unknown; val?: unknown };
    if (typeof typ === "string" && typeof val === "string" && val && !claims.has(typ)) claims.set(typ, val);
  }
  const first = (names: string[]) => names.map((n) => claims.get(n)).find((v) => !!v);

  const headerName = headers.get("x-ms-client-principal-name")?.trim();
  const email = (first(EMAIL_CLAIMS) ?? (headerName?.includes("@") ? headerName : undefined))?.trim().toLowerCase();
  if (!email || !email.includes("@")) return null;
  return { oid: first(OID_CLAIMS)?.toLowerCase() ?? null, email, name: first(NAME_CLAIMS)?.trim() || email };
}

/* ------------------------------------------------------- Beheerders */

/**
 * Robert heeft twee adressen; voor de app is dat één persoon. Vergelijken gaat
 * altijd via canonicalEmail, dus zonder hoofdletters en met deze aliassen.
 */
const EMAIL_ALIASES: Record<string, string> = {
  "robert@webresultaten.nl": "robert@dutchtoysgroup.com",
};

export function canonicalEmail(email: string): string {
  const e = email.trim().toLowerCase();
  return EMAIL_ALIASES[e] ?? e;
}

export const DEFAULT_BEHEERDERS_EMAIL = "sdijk@dutchtoysgroup.com";

/**
 * Wie de toegangstabel mag beheren op basis van e-mailadres: de app setting
 * BEHEERDERS_EMAIL (komma-gescheiden, standaard Sven). Het e-mailtegenhanger
 * van VASTE_TOEGANG, voor wie niet meer met een Marketing-account komt.
 */
export function beheerdersEmail(env: Record<string, string | undefined> = process.env): Set<string> {
  const raw = env.BEHEERDERS_EMAIL?.trim() || DEFAULT_BEHEERDERS_EMAIL;
  return new Set(
    raw
      .split(",")
      .map((e) => e.trim())
      .filter((e) => e.includes("@"))
      .map(canonicalEmail),
  );
}

export function isBeheerderEmail(email: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
  return !!email && beheerdersEmail(env).has(canonicalEmail(email));
}

/* ---------------------------------------------------- Overstapmelding */

export const DEFAULT_OUDE_LOGIN_TOT = "2026-12-17";

/** Vanaf deze dag (00:00 Nederlandse tijd) is de oude route dicht (app setting OUDE_LOGIN_TOT, ISO-datum). */
export function oudeLoginTot(env: Record<string, string | undefined> = process.env): string {
  const v = env.OUDE_LOGIN_TOT?.trim().slice(0, 10);
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : DEFAULT_OUDE_LOGIN_TOT;
}

/** Tot OUDE_LOGIN_TOT (Nederlandse tijd) de melding tonen, vanaf die dag niet meer. */
export function showSwitchNotice(now = new Date(), env: Record<string, string | undefined> = process.env): boolean {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(now);
  return today < oudeLoginTot(env);
}

/**
 * Werkt de oude route (via admin, en de sessies daaruit) nog? Vanaf
 * OUDE_LOGIN_TOT niet meer. Zonder Easy Auth blijft hij open, anders kan er
 * niemand meer in.
 */
export function oldLoginOpen(now = new Date(), env: Record<string, string | undefined> = process.env): boolean {
  return !easyAuthEnabled(env) || showSwitchNotice(now, env);
}

/* ----------------------------------------------------------- Adressen */

/** Alleen een eigen pad: geen ander domein, geen protocol-relatieve URL, geen stuurtekens. */
export function safeNext(path: unknown): string {
  if (typeof path !== "string" || path.length >= 2000 || !path.startsWith("/") || path.startsWith("//")) return "/";
  if (/[\\\x00-\x20\x7f]/.test(path)) return "/";
  try {
    const decoded = decodeURIComponent(path);
    if (decoded.startsWith("//") || /[\\\x00-\x1f\x7f]/.test(decoded)) return "/";
  } catch {
    return "/";
  }
  return path;
}

export function microsoftLoginHref(next: string = "/"): string {
  return `/.auth/login/aad?post_login_redirect_uri=${encodeURIComponent(safeNext(next))}`;
}

export const MICROSOFT_LOGOUT_HREF = "/.auth/logout?post_logout_redirect_uri=/";
