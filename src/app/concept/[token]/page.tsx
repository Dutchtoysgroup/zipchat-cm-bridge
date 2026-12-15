import type { Metadata } from "next";
import { conceptForEmail, readToken } from "@/lib/concept";
import KopieerConcept from "./KopieerConcept";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Conceptantwoord · Zipchat",
  robots: { index: false, follow: false },
};

/**
 * De kopieerpagina waar het Custom Panel in Agent Inbox naar linkt. Open via
 * een ondertekende link (24 uur geldig, src/lib/concept.ts); aanmelden op het
 * dashboard is niet nodig. Niets versturen: alleen bewerken en kopiëren.
 */
export default async function ConceptPagina({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const t = readToken(decodeURIComponent(token));
  if (!t) return <Melding titel="Link verlopen" tekst="Open het gesprek in Agent Inbox opnieuw voor een nieuwe link." />;

  // Hier mag het langer duren dan in het paneel: de medewerker kijkt naar deze pagina.
  const state = await conceptForEmail(t.email, { guid: t.guid, waitMs: 45_000 });
  if (state.status === "klaar") {
    const c = state.concept;
    return (
      <div className="los">
        <div className="kader concept-kaart">
          <p className="bovenlabel">Conceptantwoord · {c.language}</p>
          <h2>{c.subject || "Gesprek in Agent Inbox"}</h2>
          <p className="uitleg">
            Geschreven door AI. Lees het na en pas het aan voor je het in Agent Inbox verstuurt.
          </p>
          <KopieerConcept tekst={c.text} />
        </div>
      </div>
    );
  }
  if (state.status === "bezig") {
    return <Melding titel="Nog bezig" tekst="Het concept wordt nog geschreven. Ververs deze pagina over een paar seconden." />;
  }
  if (state.status === "beantwoord") {
    return <Melding titel="Al beantwoord" tekst="Het laatste bericht in dit gesprek is al van EXIT Toys." />;
  }
  if (state.status === "geen-gesprek") {
    return <Melding titel="Geen gesprek" tekst="Dit gesprek is niet meer gevonden in Agent Inbox." />;
  }
  return <Melding titel="Geen concept" tekst={state.error} />;
}

function Melding({ titel, tekst }: { titel: string; tekst: string }) {
  return (
    <div className="los">
      <div className="kader">
        <img src="/exit-logo.svg" alt="EXIT Toys" />
        <h2>{titel}</h2>
        <p className="uitleg">{tekst}</p>
      </div>
    </div>
  );
}
