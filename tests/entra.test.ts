import { afterEach, describe, expect, it, vi } from "vitest";
import {
  beheerdersEmail,
  canonicalEmail,
  entraUser,
  isBeheerderEmail,
  microsoftLoginHref,
  oldLoginOpen,
  oudeLoginTot,
  safeNext,
  showSwitchNotice,
} from "@/lib/entra";
import { currentIdentity, mayManage } from "@/lib/toegang";
import { SESSION_COOKIE, signSession } from "@/lib/sso";
import { store } from "@/db";

const ON = { WEBSITE_AUTH_ENABLED: "True" };

function principal(claims: Array<[string, string]>): string {
  return Buffer.from(JSON.stringify({ auth_typ: "aad", claims: claims.map(([typ, val]) => ({ typ, val })) })).toString("base64");
}

function hdrs(values: Record<string, string>): Headers {
  return new Headers(values);
}

const SVEN = principal([
  ["http://schemas.microsoft.com/identity/claims/objectidentifier", "0F8FAD5B-D9CB-469F-A165-70867728950E"],
  ["preferred_username", "SDijk@DutchToysGroup.com"],
  ["name", "Sven Dijk"],
]);

describe("entraUser", () => {
  it("leest oid, e-mail en naam uit X-MS-CLIENT-PRINCIPAL", () => {
    expect(entraUser(hdrs({ "x-ms-client-principal": SVEN }), ON)).toEqual({
      oid: "0f8fad5b-d9cb-469f-a165-70867728950e",
      email: "sdijk@dutchtoysgroup.com",
      name: "Sven Dijk",
    });
  });

  it("vertrouwt de kop niet zonder Easy Auth", () => {
    expect(entraUser(hdrs({ "x-ms-client-principal": SVEN }), {})).toBeNull();
    expect(entraUser(hdrs({ "x-ms-client-principal": SVEN }), { WEBSITE_AUTH_ENABLED: "true" })).toBeNull();
  });

  it("valt voor het e-mailadres terug op X-MS-CLIENT-PRINCIPAL-NAME en het oid-claim", () => {
    const p = principal([["oid", "abc"]]);
    expect(entraUser(hdrs({ "x-ms-client-principal": p, "x-ms-client-principal-name": "Laura@dutchtoysgroup.com" }), ON)).toEqual({
      oid: "abc",
      email: "laura@dutchtoysgroup.com",
      name: "laura@dutchtoysgroup.com",
    });
  });

  it("weigert rommel en een identiteit zonder e-mailadres", () => {
    expect(entraUser(hdrs({}), ON)).toBeNull();
    expect(entraUser(hdrs({ "x-ms-client-principal": "geen-base64-json" }), ON)).toBeNull();
    expect(entraUser(hdrs({ "x-ms-client-principal": Buffer.from("[]").toString("base64") }), ON)).toBeNull();
    expect(entraUser(hdrs({ "x-ms-client-principal": principal([["name", "Iemand"]]) }), ON)).toBeNull();
  });
});

describe("beheerders op e-mailadres", () => {
  it("staat standaard op Sven", () => {
    expect([...beheerdersEmail({})]).toEqual(["sdijk@dutchtoysgroup.com"]);
    expect(isBeheerderEmail("SDIJK@dutchtoysgroup.com", {})).toBe(true);
    expect(isBeheerderEmail("laura@dutchtoysgroup.com", {})).toBe(false);
    expect(isBeheerderEmail(null, {})).toBe(false);
  });

  it("leest BEHEERDERS_EMAIL en behandelt Roberts twee adressen als één", () => {
    const env = { BEHEERDERS_EMAIL: " robert@webresultaten.nl , Laura@dutchtoysgroup.com,geen-adres" };
    expect([...beheerdersEmail(env)].sort()).toEqual(["laura@dutchtoysgroup.com", "robert@dutchtoysgroup.com"]);
    expect(isBeheerderEmail("Robert@DutchToysGroup.com", env)).toBe(true);
    expect(isBeheerderEmail("sdijk@dutchtoysgroup.com", env)).toBe(false);
    expect(canonicalEmail("ROBERT@webresultaten.nl")).toBe("robert@dutchtoysgroup.com");
  });
});

describe("mayManage", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("laat een beheerder op e-mailadres toe, ook zonder bekend Marketing-id", async () => {
    vi.stubEnv("BEHEERDERS_EMAIL", "");
    vi.stubEnv("VASTE_TOEGANG", "");
    expect(await mayManage({ id: "11111111-1111-4111-8111-111111111111", email: "sdijk@dutchtoysgroup.com" })).toBe(true);
    expect(await mayManage({ id: "11111111-1111-4111-8111-111111111111", email: "laura@dutchtoysgroup.com" })).toBe(false);
  });

  it("houdt de oude route: VASTE_TOEGANG en de tabel op Marketing-id", async () => {
    vi.stubEnv("VASTE_TOEGANG", "22222222-2222-4222-8222-222222222222");
    expect(await mayManage({ id: "22222222-2222-4222-8222-222222222222", email: "iemand@example.com" })).toBe(true);
    const id = "33333333-3333-4333-8333-333333333333";
    expect(await mayManage({ id, email: "iemand@example.com" })).toBe(false);
    await store.setAccess(id, true, { id: "22222222-2222-4222-8222-222222222222", name: "Test" });
    expect(await mayManage({ id, email: "iemand@example.com" })).toBe(true);
  });
});

describe("currentIdentity", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("kiest Entra boven de oude sessie, en alleen met Easy Auth aan", async () => {
    const secret = "x".repeat(40);
    const id = "44444444-4444-4444-8444-444444444444";
    vi.stubEnv("ADMIN_SSO_SECRET", secret);
    vi.stubEnv("VASTE_TOEGANG", id);
    const cookie = `${SESSION_COOKIE}=${signSession(secret, { id, name: "Oud", email: "oud@dutchtoysgroup.com" })}`;

    expect(await currentIdentity(hdrs({ cookie, "x-ms-client-principal": SVEN }))).toEqual({
      name: "Oud",
      email: "oud@dutchtoysgroup.com",
      route: "oud",
    });

    vi.stubEnv("WEBSITE_AUTH_ENABLED", "True");
    expect(await currentIdentity(hdrs({ cookie, "x-ms-client-principal": SVEN }))).toEqual({
      name: "Sven Dijk",
      email: "sdijk@dutchtoysgroup.com",
      route: "entra",
    });
    expect(await currentIdentity(hdrs({}))).toBeNull();
  });
});

describe("overstapmelding", () => {
  it("staat tot OUDE_LOGIN_TOT aan, in Nederlandse tijd", () => {
    expect(oudeLoginTot({})).toBe("2026-12-17");
    expect(oudeLoginTot({ OUDE_LOGIN_TOT: "onzin" })).toBe("2026-12-17");
    expect(showSwitchNotice(new Date("2026-12-09T10:00:00Z"), {})).toBe(true);
    expect(showSwitchNotice(new Date("2026-12-16T22:30:00Z"), {})).toBe(true);
    expect(showSwitchNotice(new Date("2026-12-16T23:30:00Z"), {})).toBe(false);
    // De oude route sluit op hetzelfde moment, maar alleen als Easy Auth aanstaat.
    const aan = { WEBSITE_AUTH_ENABLED: "True" };
    expect(oldLoginOpen(new Date("2026-12-16T22:30:00Z"), aan)).toBe(true);
    expect(oldLoginOpen(new Date("2026-12-16T23:30:00Z"), aan)).toBe(false);
    expect(oldLoginOpen(new Date("2026-12-20T12:00:00Z"), {})).toBe(true);
    expect(showSwitchNotice(new Date("2026-12-09T10:00:00Z"), { OUDE_LOGIN_TOT: "2026-12-01" })).toBe(false);
  });
});

describe("adressen", () => {
  it("laat alleen eigen paden door als terugkeeradres", () => {
    expect(safeNext("/?x=1")).toBe("/?x=1");
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil", "/%2F%2Fevil", undefined, ""]) {
      expect(safeNext(bad)).toBe("/");
    }
    expect(microsoftLoginHref("/")).toBe("/.auth/login/aad?post_login_redirect_uri=%2F");
  });
});
