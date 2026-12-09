"use client";

import { useEffect, useState } from "react";

const DISMISS_KEY = "zcb-overstapmelding-weg";

/**
 * De melding uit de gedeelde regels (dtg-data-platform,
 * docs/entra-login-migratie.md, regel 6), letterlijk. Alleen voor wie via de
 * oude route binnenkwam en op de inlogpagina; tot en met OUDE_LOGIN_TOT. Op het
 * dashboard wegklikbaar voor de sessie (sessionStorage).
 */
export default function OverstapMelding({ loginHref, dismissable = true }: { loginHref: string; dismissable?: boolean }) {
  // Pas na het laden weten we of hij deze sessie al is weggeklikt; tot dan niets
  // tonen, anders flitst hij even op.
  const [visible, setVisible] = useState(!dismissable);
  useEffect(() => {
    if (!dismissable) return;
    try {
      setVisible(sessionStorage.getItem(DISMISS_KEY) !== "1");
    } catch {
      setVisible(true);
    }
  }, [dismissable]);

  if (!visible) return null;

  function dismiss() {
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* geen opslag: dan alleen voor deze pagina weg */
    }
    setVisible(false);
  }

  return (
    <div className="overstap" role="status">
      <p>
        <strong>Nog één wachtwoord minder.</strong> Per donderdag 17-12 gaat de huidige inlogroute met pensioen.
        Daarna log je in met je Microsoft-account, hetzelfde als voor Outlook en Teams: geen aparte inlog meer, en
        wie erbij mag regelen we op één plek. Wil je niet wachten? Klik op <em>Inloggen met Microsoft</em> en je
        bent er nu al klaar voor.
      </p>
      <div className="overstap-acties">
        <a className="knop" href={loginHref}>
          Inloggen met Microsoft
        </a>
        {dismissable && (
          <button type="button" className="sluit" onClick={dismiss} aria-label="Melding sluiten">
            ×
          </button>
        )}
      </div>
    </div>
  );
}
