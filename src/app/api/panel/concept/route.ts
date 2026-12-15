import { NextResponse } from "next/server";
import { checkSecret } from "@/lib/auth";
import { conceptConfig, conceptForEmail } from "@/lib/concept";
import { listResponse } from "@/lib/conceptPanel";

export const dynamic = "force-dynamic";

/**
 * Lijst-URL van het Custom Panel "Conceptantwoord" in Agent Inbox:
 * `/api/panel/concept?email=$EmailAddress`, met header X-Bridge-Token
 * (PANEL_SECRET). Eén item: het concept voor het laatste bericht van de klant.
 */
export async function GET(req: Request) {
  if (!checkSecret(req, conceptConfig.panelSecret, "x-bridge-token").ok) {
    return NextResponse.json({ data: [], error: "Niet geautoriseerd" }, { status: 401 });
  }
  const email = new URL(req.url).searchParams.get("email")?.trim() ?? "";
  // Agent Inbox vult de placeholder niet in als de klant geen e-mailadres heeft.
  if (!email || !email.includes("@") || email.startsWith("$")) return NextResponse.json({ data: [] });

  const state = await conceptForEmail(email);
  if (state.status === "fout") console.warn(`[concept] ${state.error}`);
  return NextResponse.json(listResponse(state));
}
