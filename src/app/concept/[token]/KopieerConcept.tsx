"use client";

import { useState } from "react";

/** Het concept, aan te passen, met één knop om het naar het klembord te zetten. */
export default function KopieerConcept({ tekst }: { tekst: string }) {
  const [waarde, setWaarde] = useState(tekst);
  const [status, setStatus] = useState<"" | "gekopieerd" | "mislukt">("");

  async function kopieer() {
    let ok = false;
    try {
      await navigator.clipboard.writeText(waarde);
      ok = true;
    } catch {
      // Geen Clipboard API (oude browser, iframe zonder toestemming): de oude manier.
      const veld = document.getElementById("concept") as HTMLTextAreaElement | null;
      if (veld) {
        veld.select();
        ok = document.execCommand("copy");
      }
    }
    setStatus(ok ? "gekopieerd" : "mislukt");
    setTimeout(() => setStatus(""), 2500);
  }

  return (
    <>
      <label className="sr-only" htmlFor="concept">
        Conceptantwoord
      </label>
      <textarea
        id="concept"
        className="concept-tekst"
        value={waarde}
        onChange={(e) => setWaarde(e.target.value)}
        rows={Math.min(22, Math.max(8, waarde.split("\n").length + 2))}
      />
      <div className="rij concept-rij">
        <button onClick={kopieer}>Kopiëren</button>
        {waarde !== tekst && (
          <button className="secundair" onClick={() => setWaarde(tekst)}>
            Terug naar concept
          </button>
        )}
        <span role="status" className="uitleg">
          {status === "gekopieerd" ? "Gekopieerd. Plak het in Agent Inbox." : status === "mislukt" ? "Kopiëren lukte niet; selecteer de tekst en kopieer hem zelf." : ""}
        </span>
      </div>
    </>
  );
}
