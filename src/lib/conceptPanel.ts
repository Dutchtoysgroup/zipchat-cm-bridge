import { config } from "./config";
import type { ConceptState } from "./concept";

/**
 * Antwoorden in het formaat van het Custom Panel van Agent Inbox
 * (developers.cm.com/mobile-service-cloud/docs/custom-panel):
 * de lijst is `{ data: [{ id, ...tekstvelden }] }`, de details
 * `{ data: [{ display_as: "details", data: { label: waarde } }] }`.
 * Waarden mogen HTML bevatten (de documentatie gebruikt <a href>), dus tekst
 * van de klant of van Claude gaat altijd ge-escapet het paneel in.
 */

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const PREVIEW = 160;

export function copyUrl(token: string): string {
  return `${config.sso.dashboardUrl}/concept/${encodeURIComponent(token)}`;
}

function preview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW ? `${flat.slice(0, PREVIEW - 1)}…` : flat;
}

export function listResponse(state: ConceptState) {
  switch (state.status) {
    case "klaar":
      return {
        data: [
          {
            id: state.token,
            description: preview(state.concept.text),
            Taal: state.concept.language,
            Gesprek: state.concept.subject ?? "",
          },
        ],
      };
    case "bezig":
      return {
        data: [
          {
            id: state.token,
            description: "Concept wordt geschreven. Open het gesprek over een paar seconden opnieuw.",
            Gesprek: state.subject ?? "",
          },
        ],
      };
    case "beantwoord":
      // Laatste bericht is van EXIT Toys: niets te beantwoorden.
      return { data: [] };
    case "geen-gesprek":
      return { data: [] };
    case "fout":
      return { data: [{ id: "fout", description: `Geen concept: ${state.error}` }] };
  }
}

export function detailsResponse(state: ConceptState) {
  if (state.status === "klaar") {
    const c = state.concept;
    return {
      data: [
        {
          display_as: "details",
          data: {
            Kopiëren: `<a href='${escapeHtml(copyUrl(state.token))}' target='_blank' rel='noopener'>Open met kopieerknop</a>`,
            Taal: escapeHtml(c.language),
            Concept: escapeHtml(c.text).replace(/\n/g, "<br>"),
            Gesprek: escapeHtml(c.subject ?? ""),
            Gemaakt: new Date(c.createdAt).toLocaleString("nl-NL", { timeZone: "Europe/Amsterdam" }),
            "Let op": "Concept van AI. Lees het na voor je het verstuurt.",
          },
        },
      ],
    };
  }
  const melding =
    state.status === "bezig"
      ? "Concept wordt nog geschreven. Probeer het over een paar seconden opnieuw."
      : state.status === "beantwoord"
        ? "Het laatste bericht in dit gesprek is al van EXIT Toys."
        : state.status === "geen-gesprek"
          ? "Geen gesprek met deze klant gevonden."
          : `Geen concept: ${escapeHtml(state.error)}`;
  return { data: [{ display_as: "details", data: { Concept: melding } }] };
}
