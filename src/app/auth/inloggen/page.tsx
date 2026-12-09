import { redirect } from "next/navigation";
import OverstapMelding from "@/components/OverstapMelding";
import { easyAuthEnabled, microsoftLoginHref, safeNext, showSwitchNotice } from "@/lib/entra";

export const dynamic = "force-dynamic";

/**
 * De inlogpagina: Microsoft (Easy Auth) of de oude route via admin. Alleen
 * zinvol als Easy Auth aanstaat; anders gaat iedereen rechtstreeks naar admin,
 * zoals voorheen.
 */
export default async function Inloggen({ searchParams }: { searchParams: Promise<{ volgende?: string | string[] }> }) {
  if (!easyAuthEnabled()) redirect("/auth/login");
  const { volgende } = await searchParams;
  const microsoft = microsoftLoginHref(safeNext(Array.isArray(volgende) ? volgende[0] : volgende));
  const oud = showSwitchNotice();

  return (
    <div className="los">
      <div className="kader inloggen">
        <img src="/exit-logo.svg" alt="EXIT Toys" />
        <h2>Aanmelden bij het Zipchat-dashboard</h2>
        {oud ? (
          <>
            <OverstapMelding loginHref={microsoft} dismissable={false} />
            <p className="uitleg">
              <a href="/auth/login">Aanmelden via het platformdashboard</a>
            </p>
          </>
        ) : (
          <p style={{ margin: "18px 0 0" }}>
            <a className="knop" href={microsoft}>
              Inloggen met Microsoft
            </a>
          </p>
        )}
      </div>
    </div>
  );
}
