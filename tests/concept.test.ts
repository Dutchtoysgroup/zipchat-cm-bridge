import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  lastExternal,
  pickConversation,
  readToken,
  signToken,
  toPlainText,
  transcript,
} from "@/lib/concept";
import { detailsResponse, escapeHtml, listResponse } from "@/lib/conceptPanel";
import type { RobinConversation } from "@/lib/robinApi";

const klant = (t: string, content: string) => ({
  sentDateTime: t,
  content,
  scope: "External",
  sender: { type: "Relation", name: "Anna Müller" },
});
const exit = (t: string, content: string) => ({
  sentDateTime: t,
  content,
  scope: "External",
  sender: { type: "Agent", name: "Simone" },
});

describe("ondertekend token", () => {
  beforeEach(() => {
    process.env.PANEL_SECRET = "een-geheim-van-minstens-zestien-tekens";
  });
  afterEach(() => {
    delete process.env.PANEL_SECRET;
  });

  it("geeft e-mail en gesprek terug", () => {
    const t = signToken("klant@example.com", "guid-1")!;
    expect(readToken(t)).toEqual({ email: "klant@example.com", guid: "guid-1" });
  });

  it("weigert een aangepast token", () => {
    const t = signToken("klant@example.com", "guid-1")!;
    const [body, sig] = t.split(".");
    const anders = Buffer.from(JSON.stringify({ e: "ander@example.com", g: "guid-1", x: Date.now() + 1e6 })).toString(
      "base64url",
    );
    expect(readToken(`${anders}.${sig}`)).toBeNull();
    expect(readToken(`${body}.x${sig.slice(1)}`)).toBeNull();
  });

  it("weigert een verlopen token", () => {
    const t = signToken("klant@example.com", "guid-1", Date.now() - 25 * 3600_000)!;
    expect(readToken(t)).toBeNull();
  });

  it("weigert alles zonder geheim", () => {
    const t = signToken("klant@example.com", "guid-1")!;
    delete process.env.PANEL_SECRET;
    delete process.env.CM_WEBHOOK_SECRET;
    expect(readToken(t)).toBeNull();
  });
});

describe("gesprek kiezen", () => {
  const oud: RobinConversation = {
    guid: "oud",
    state: "open",
    messages: [klant("2026-12-01T10:00:00Z", "Waar blijft mijn trampoline?")],
  };
  const nieuwArchief: RobinConversation = {
    guid: "archief",
    state: "archived",
    messages: [klant("2026-12-14T10:00:00Z", "Bedankt!")],
  };
  const nieuwOpen: RobinConversation = {
    guid: "nieuw",
    state: "open",
    messages: [klant("2026-12-15T09:00:00Z", "Hallo"), exit("2026-12-15T09:05:00Z", "Hoi!")],
  };

  it("neemt het open gesprek met het recentste bericht", () => {
    expect(pickConversation([oud, nieuwArchief, nieuwOpen])?.guid).toBe("nieuw");
  });

  it("valt terug op het recentste gesprek als er geen open is", () => {
    expect(pickConversation([{ ...oud, state: "archived" }, nieuwArchief])?.guid).toBe("archief");
  });

  it("kiest een gesprek op id", () => {
    expect(pickConversation([oud, nieuwOpen], "oud")?.guid).toBe("oud");
  });

  it("laatste extern bericht slaat interne notities over", () => {
    const c: RobinConversation = {
      guid: "x",
      messages: [
        klant("2026-12-15T09:00:00Z", "Vraag"),
        { sentDateTime: "2026-12-15T09:10:00Z", content: "notitie", scope: "Internal", sender: { type: "Agent" } },
      ],
    };
    expect(lastExternal(c)?.content).toBe("Vraag");
  });
});

describe("tekst", () => {
  it("maakt platte tekst van een e-mail", () => {
    expect(toPlainText("<p>Hallo&nbsp;team,</p><style>p{}</style><div>Mijn order <b>123</b> &amp; meer</div>")).toBe(
      "Hallo team,\nMijn order 123 & meer",
    );
  });

  it("transcript noemt klant, EXIT Toys en notities", () => {
    const t = transcript({
      guid: "x",
      messages: [
        exit("2026-12-15T09:05:00Z", "Hoi!"),
        klant("2026-12-15T09:00:00Z", "Hallo"),
        { sentDateTime: "2026-12-15T09:06:00Z", content: "VIP", scope: "Internal", sender: { name: "Simone" } },
      ],
    });
    expect(t.indexOf("Klant (Anna Müller)")).toBeLessThan(t.indexOf("EXIT Toys (Simone)"));
    expect(t).toContain("Interne notitie (Simone)");
  });
});

describe("paneelformaat", () => {
  const concept = {
    conversationGuid: "g",
    subject: "Levering <trampoline>",
    webStore: "EXIT Toys Duitsland",
    language: "Duits",
    text: "Hallo Anna,\n\n<script>x</script> Danke!",
    model: "claude-opus-5-5",
    createdAt: "2026-12-15T09:00:00Z",
  };

  it("lijst heeft één item met het token als id", () => {
    const r = listResponse({ status: "klaar", concept, token: "tok" });
    expect(r.data).toHaveLength(1);
    expect(r.data[0]).toMatchObject({ id: "tok", Taal: "Duits" });
  });

  it("niets te beantwoorden geeft een lege lijst", () => {
    expect(listResponse({ status: "beantwoord", subject: null }).data).toEqual([]);
  });

  it("details escapen de tekst en houden regeleinden", () => {
    const r = detailsResponse({ status: "klaar", concept, token: "tok" });
    const d = r.data[0].data as Record<string, string>;
    expect(d.Concept).toBe("Hallo Anna,<br><br>&lt;script&gt;x&lt;/script&gt; Danke!");
    expect(d.Gesprek).toBe("Levering &lt;trampoline&gt;");
    expect(d.Kopiëren).toContain("/concept/tok");
  });

  it("escapeHtml dekt quotes", () => {
    expect(escapeHtml(`a'b"c`)).toBe("a&#39;b&quot;c");
  });
});
