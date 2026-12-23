import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { escalate, setMode } from "@/lib/bridge";
import { forwardToMarketing } from "@/lib/marketing";
import { belongsToEmail } from "@/lib/zipchat";
import { store } from "@/db";

vi.hoisted(() => {
  process.env.ZIPCHAT_API_TOKEN = "test-token";
  process.env.CM_PRODUCT_TOKEN = "test-token";
  process.env.ZIPCHAT_SENDER_ID = "31118";
  process.env.CM_ACCOUNT_ID = "acc";
  process.env.CM_ADAPTER_ID = "eigen-adapter";
  process.env.CM_RESET_WAIT_MS = "0";
  process.env.MS_GRAPH_TENANT_ID = "tenant";
  process.env.MS_GRAPH_CLIENT_ID = "client";
  process.env.MS_GRAPH_CLIENT_SECRET = "test";
  process.env.MS_GRAPH_SENDER = "afzender@voorbeeld.nl";
});

const nu = () => new Date(Date.now() - 5_000).toISOString();
const GESPREKKEN: Record<string, { id: string; messages: unknown[] }> = {
  "500": {
    id: "500",
    messages: [{ id: 1, role: "user", message: "vraag van Jan, mail jan@voorbeeld.nl", created_at: nu() }],
  },
  "502": {
    id: "502",
    messages: [{ id: 3, role: "user", message: "vraag van Anna, mail anna@voorbeeld.nl", created_at: nu() }],
  },
  "501": {
    id: "501",
    messages: [{ id: 2, role: "user", message: "vraag van Piet, mail piet@voorbeeld.nl", created_at: nu() }],
  },
};

let naarRouter: string;
let mails: string;
let zipchatWijzigingen: string[];

const nepFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.hostname === "api.conversational.cm.com") {
    naarRouter += String(init?.body ?? "");
    return json({ chat: { id: "cm-chat" } }, 201);
  }
  if (url.hostname === "login.microsoftonline.com") return json({ access_token: "t", expires_in: 3600 });
  if (url.hostname === "graph.microsoft.com") {
    mails += String(init?.body ?? "");
    return new Response(null, { status: 202 });
  }
  if (init?.method === "PATCH") {
    zipchatWijzigingen.push(url.pathname);
    return json({});
  }
  const id = url.pathname.match(/\/conversations\/([^/]+)$/)?.[1];
  if (id) return GESPREKKEN[id] ? json({ conversation: GESPREKKEN[id] }) : json({}, 404);
  if (url.pathname.endsWith("/conversations")) return json({ conversations: Object.keys(GESPREKKEN).map((c) => ({ id: c })) });
  return json({});
});

beforeEach(async () => {
  vi.stubGlobal("fetch", nepFetch);
  naarRouter = "";
  mails = "";
  zipchatWijzigingen = [];
  await setMode("livechat");
});

afterEach(async () => {
  for (const s of await store.listOpenSessions()) await store.updateSession(s.id, { status: "closed" });
  vi.unstubAllGlobals();
});

describe("het gesprek hoort bij het opgegeven e-mailadres", () => {
  it("neemt het gesprek mee als het adres erin voorkomt", async () => {
    const r = await escalate({ conversationId: "500", chatId: "22036", name: "Jan Jansen", email: "Jan@voorbeeld.nl" });
    expect(r.mode).toBe("livechat");
    expect(naarRouter).toContain("vraag van Jan");
  });

  it("zoekt het gesprek op e-mailadres als het id niet klopt", async () => {
    const r = await escalate({ conversationId: "501", chatId: "22036", name: "Anna Visser", email: "anna@voorbeeld.nl" });
    expect(r.ok).toBe(true);
    expect(naarRouter).toContain("vraag van Anna");
    expect(naarRouter).not.toContain("vraag van Piet");
    expect(zipchatWijzigingen.some((p) => p.includes("/501/"))).toBe(false);
  });

  it("maakt zonder eigen gesprek een ticket met alleen de samenvatting", async () => {
    const r = await escalate({
      conversationId: "501",
      chatId: "22036",
      name: "Kees Klaassen",
      email: "kees@voorbeeld.nl",
      summary: "samenvatting van Kees",
    });
    expect(r.ok).toBe(true);
    expect(r.mode).toBe("email");
    expect(naarRouter).toContain("samenvatting van Kees");
    expect(naarRouter).not.toContain("vraag van Piet");
    expect(zipchatWijzigingen).toEqual([]);
  });

  it("geldt ook voor een samenwerkingsaanvraag", async () => {
    const aanvraag = { chatId: "22036", name: "Jan Jansen", email: "jan@voorbeeld.nl" };
    expect((await forwardToMarketing({ ...aanvraag, conversationId: "501" })).forwarded).toBe(true);
    expect(mails).not.toContain("vraag van Piet");

    expect((await forwardToMarketing({ ...aanvraag, conversationId: "500" })).forwarded).toBe(true);
    expect(mails).toContain("vraag van Jan");
  });

  it("vergelijkt het hele adres", () => {
    const gesprek = (message: string) => ({ id: 1, messages: [{ role: "user", message }] });
    for (const tekst of ["Jan@Voorbeeld.nl", "mijn mail is jan@voorbeeld.nl.", "mail:jan@voorbeeld.nl, dank", "<p>jan@voorbeeld.nl</p>"]) {
      expect(belongsToEmail(gesprek(tekst), "jan@voorbeeld.nl")).toBe(true);
    }
    for (const tekst of ["klaas-jan@voorbeeld.nl", "a.jan@voorbeeld.nl", "jan@voorbeeld.nl.example", "geen adres"]) {
      expect(belongsToEmail(gesprek(tekst), "jan@voorbeeld.nl")).toBe(false);
    }
    expect(belongsToEmail({ id: 1, lead: { email: "jan@voorbeeld.nl" } }, "Jan@voorbeeld.nl ")).toBe(true);
  });
});
