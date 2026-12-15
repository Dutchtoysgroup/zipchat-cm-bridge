import { NextResponse } from "next/server";
import { z } from "zod";
import { config } from "@/lib/config";
import { conceptConfig, conceptForEmail } from "@/lib/concept";
import { copyUrl } from "@/lib/conceptPanel";
import { robinApiConfigured } from "@/lib/robinApi";

export const dynamic = "force-dynamic";

/**
 * Voor het dashboard (achter de aanmelding): wat er ingesteld is, en een
 * concept proberen voor een e-mailadres, zoals het paneel in Agent Inbox dat
 * zou tonen.
 */
export async function GET() {
  const base = config.sso.dashboardUrl;
  return NextResponse.json({
    model: conceptConfig.model,
    anthropic: conceptConfig.anthropicConfigured,
    robinApi: robinApiConfigured(),
    panelSecret: !!conceptConfig.panelSecret,
    eigenPanelSecret: !!process.env.PANEL_SECRET?.trim(),
    listUrl: `${base}/api/panel/concept?email=$EmailAddress`,
    detailsUrl: `${base}/api/panel/concept/details?id=$id`,
  });
}

const Body = z.object({ email: z.string().trim().email().max(320) });

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, error: "Geef een geldig e-mailadres" }, { status: 422 });
  const state = await conceptForEmail(parsed.data.email, { waitMs: 60_000 });
  if (state.status === "klaar") {
    return NextResponse.json({ ok: true, status: state.status, concept: state.concept, copyUrl: copyUrl(state.token) });
  }
  return NextResponse.json({ ok: state.status !== "fout", ...state });
}
