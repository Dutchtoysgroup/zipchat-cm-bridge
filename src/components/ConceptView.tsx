"use client";

import { useEffect, useState } from "react";

type Status = {
  model: string;
  anthropic: boolean;
  robinApi: boolean;
  panelSecret: boolean;
  eigenPanelSecret: boolean;
  listUrl: string;
  detailsUrl: string;
};

type Proef =
  | { status: "klaar"; concept: { language: string; text: string; subject: string | null; model: string }; copyUrl: string }
  | { status: "bezig" | "beantwoord" | "geen-gesprek" }
  | { status: "fout"; error: string };

const PROEF_MELDING: Record<string, string> = {
  bezig: "Het concept wordt nog geschreven. Probeer het zo nog eens.",
  beantwoord: "Het laatste bericht in het recentste gesprek is al van EXIT Toys; dan toont het paneel niets.",
  "geen-gesprek": "Geen gesprek met dit e-mailadres gevonden in Agent Inbox.",
};

/** Het onderdeel Conceptantwoorden: instellingen voor het Custom Panel en een proef. */
export default function ConceptView() {
  const [s, setS] = useState<Status | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [proef, setProef] = useState<Proef | null>(null);

  useEffect(() => {
    fetch("/api/concept", { cache: "no-store" })
      .then((r) => r.json())
      .then(setS)
      .catch(() => setS(null));
  }, []);

  async function probeer() {
    setBusy(true);
    setProef(null);
    try {
      const r = await fetch("/api/concept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const d = await r.json();
      setProef(d.status ? d : { status: "fout", error: d.error ?? `HTTP ${r.status}` });
    } catch (err) {
      setProef({ status: "fout", error: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  const rij = (label: string, ok: boolean | undefined, uitleg: string) => (
    <tr>
      <td>{label}</td>
      <td>
        <span className={`status ${ok ? "ok" : "fout"}`}>{ok ? "ingesteld" : "ontbreekt"}</span>
      </td>
      <td className="uitleg">{uitleg}</td>
    </tr>
  );

  return (
    <>
      <section className="kader">
        <div className="kader-kop">
          <div>
            <h2>Instellingen</h2>
            <p className="uitleg">App settings van de App Service; de waarden zelf staan nergens op dit scherm.</p>
          </div>
        </div>
        <div className="scroll">
          <table>
            <tbody>
              {rij("ANTHROPIC_API_KEY", s?.anthropic, `Claude schrijft het concept, model ${s?.model ?? "…"}.`)}
              {rij("ROBIN_API_KEY + ROBIN_API_SECRET", s?.robinApi, "Om het gesprek uit Agent Inbox te lezen. Van een Dynamische API in Agent Inbox (Instellingen › Integraties).")}
              {rij(
                "PANEL_SECRET",
                s?.panelSecret,
                s?.panelSecret && !s.eigenPanelSecret
                  ? "Valt nu terug op CM_WEBHOOK_SECRET; een eigen geheim is netter."
                  : "Header die Agent Inbox meestuurt naar het paneel.",
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="kader">
        <div className="kader-kop">
          <div>
            <h2>Custom Panel in Agent Inbox</h2>
            <p className="uitleg">
              Instellingen › Integraties › Custom panel › Toevoegen, en koppel het aan de webshops waar het moet verschijnen.
            </p>
          </div>
        </div>
        <dl className="concept-instellingen">
          <dt>Naam</dt>
          <dd>Conceptantwoord</dd>
          <dt>Lijst-URL</dt>
          <dd>
            <code>{s?.listUrl ?? "…"}</code>
          </dd>
          <dt>Details-URL</dt>
          <dd>
            <code>{s?.detailsUrl ?? "…"}</code>
          </dd>
          <dt>Header</dt>
          <dd>
            <code>X-Bridge-Token</code> met de waarde van <code>PANEL_SECRET</code>
          </dd>
        </dl>
      </section>

      <section className="kader">
        <div className="kader-kop">
          <div>
            <h2>Proberen</h2>
            <p className="uitleg">
              Het concept dat het paneel zou tonen voor het recentste gesprek met dit e-mailadres. Er wordt niets verstuurd.
            </p>
          </div>
        </div>
        <div className="velden">
          <label className="veld">
            E-mailadres klant
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
        </div>
        <div className="rij">
          <button disabled={busy || !email.includes("@")} onClick={probeer}>
            {busy ? "Concept schrijven…" : "Concept maken"}
          </button>
        </div>
        {proef?.status === "klaar" && (
          <div className="concept-proef">
            <p className="uitleg">
              {proef.concept.language} · {proef.concept.subject ?? "zonder onderwerp"} · {proef.concept.model} ·{" "}
              <a href={proef.copyUrl} target="_blank" rel="noopener">
                kopieerpagina
              </a>
            </p>
            <pre>{proef.concept.text}</pre>
          </div>
        )}
        {proef && proef.status !== "klaar" && (
          <p className={`notitie ${proef.status === "fout" ? "fout" : "let-op"}`} role="status">
            {proef.status === "fout" ? proef.error : PROEF_MELDING[proef.status]}
          </p>
        )}
      </section>
    </>
  );
}
