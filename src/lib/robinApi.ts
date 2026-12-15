import { requestJson, type ApiResult } from "./http";

/**
 * De REST-API van Agent Inbox (vroeger Robin), alleen om gesprekken te lezen.
 * Gedocumenteerd op developers.cm.com/mobile-service-cloud/docs/conversations-retrieval:
 * `POST https://api.robinhq.com/conversations` met in de body een
 * `emailAddress` (of `conversationId`, `orderNumber`), en terug
 * `{ conversations: [...] }`, elk met de berichten erin.
 *
 * Aanmelden met de API key en API secret van een Dynamische API in Agent Inbox
 * (ROBIN_API_KEY / ROBIN_API_SECRET), als Basic auth. Limiet: 3 per seconde,
 * 180 per minuut.
 */

export type RobinMessage = {
  sentDateTime?: string;
  sender?: { type?: string; name?: string; emailAddress?: string };
  content?: string;
  /** "External" (naar/van de klant) of "Internal" (notitie). */
  scope?: string;
};

export type RobinConversation = {
  guid?: string;
  subject?: string;
  channel?: string;
  /** open, archived, snoozed, hidden */
  state?: string;
  webStore?: string | { name?: string } | null;
  startDateTime?: string;
  linkedOrderNumbers?: string[];
  messages?: RobinMessage[];
};

function opt(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : undefined;
}

export function robinApiConfigured(): boolean {
  return !!(opt("ROBIN_API_KEY") && opt("ROBIN_API_SECRET"));
}

export async function conversationsByEmail(email: string): Promise<ApiResult<RobinConversation[]>> {
  const key = opt("ROBIN_API_KEY");
  const secret = opt("ROBIN_API_SECRET");
  if (!key || !secret) {
    return { ok: false, status: 0, data: null, error: "ROBIN_API_KEY en ROBIN_API_SECRET ontbreken" };
  }
  const base = (opt("ROBIN_API_BASE_URL") ?? "https://api.robinhq.com").replace(/\/+$/, "");
  const res = await requestJson<{ conversations?: RobinConversation[] }>(`${base}/conversations`, {
    method: "POST",
    timeoutMs: 8_000,
    headers: {
      Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ emailAddress: email }),
  });
  if (!res.ok) return { ...res, data: null };
  return { ...res, data: Array.isArray(res.data?.conversations) ? res.data.conversations : [] };
}

export function webStoreName(c: RobinConversation): string | null {
  const w = c.webStore;
  if (!w) return null;
  return typeof w === "string" ? w : (w.name ?? null);
}

/** Tijd van het laatste bericht, of de start van het gesprek. */
export function lastActivity(c: RobinConversation): number {
  let t = Date.parse(c.startDateTime ?? "") || 0;
  for (const m of c.messages ?? []) {
    const s = Date.parse(m.sentDateTime ?? "");
    if (s > t) t = s;
  }
  return t;
}

/** De klant is in de API een "Relation"; de rest is medewerker, bot of systeem. */
export function isFromCustomer(m: RobinMessage): boolean {
  return (m.sender?.type ?? "").toLowerCase() === "relation";
}

export function isInternal(m: RobinMessage): boolean {
  return (m.scope ?? "").toLowerCase() === "internal";
}
