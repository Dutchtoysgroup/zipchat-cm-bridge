import { NextResponse } from "next/server";
import { checkSecret } from "@/lib/auth";
import { conceptConfig, conceptForEmail, readToken } from "@/lib/concept";
import { detailsResponse } from "@/lib/conceptPanel";

export const dynamic = "force-dynamic";

/**
 * Details-URL van het Custom Panel: `/api/panel/concept/details?id=$id`.
 * Het id is het ondertekende token uit de lijst (e-mailadres en gesprek).
 */
export async function GET(req: Request) {
  if (!checkSecret(req, conceptConfig.panelSecret, "x-bridge-token").ok) {
    return NextResponse.json({ data: [], error: "Niet geautoriseerd" }, { status: 401 });
  }
  const id = new URL(req.url).searchParams.get("id") ?? "";
  const t = readToken(id);
  if (!t) {
    return NextResponse.json(detailsResponse({ status: "fout", error: "verlopen of ongeldige link" }));
  }
  const state = await conceptForEmail(t.email, { guid: t.guid });
  return NextResponse.json(detailsResponse(state));
}
