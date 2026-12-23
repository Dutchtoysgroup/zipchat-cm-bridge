import { config, type Channel } from "./config";
import type { ApiResult } from "./http";
import { store, type Session } from "@/db";
import * as zipchat from "./zipchat";
import * as cm from "./cm";
import { sendEscalationMail } from "./notify";
import { checkPresence } from "./presence";
import { shopForChat, questionSubject, type Shop } from "./shops";
import * as robin from "./robin";

/* ------------------------------------------------------------- Escaleren */

export type EscalateInput = {
  /** Ontbreekt als de agent het gespreks-id niet kon bepalen. */
  conversationId?: string;
  /** Samenvatting door de agent; vangnet als er geen transcript op te halen is. */
  summary?: string | null;
  name?: string | null;
  email?: string | null;
  reason?: string | null;
  channel?: Channel;
  chatId?: string;
  /** Alleen het testpaneel, achter de aanmelding: elk gesprek mag, ook met een testadres. */
  skipOwnerCheck?: boolean;
};

export type EscalateResult = {
  ok: boolean;
  sessionId?: number;
  cmChatId?: string;
  /** Wat de assistent tegen de klant moet zeggen. Verschilt per modus. */
  message: string;
  mode?: HandoverMode;
  mocked?: boolean;
};

export type HandoverMode = "livechat" | "email";
/** Wat er in het dashboard staat ingesteld. "auto" vraagt het aan MSC zelf. */
export type ModeSetting = HandoverMode | "auto";

export const MODE_KEY = "handover_mode";

/** De instelling uit het dashboard. Standaard "auto", zoals HALO het doet. */
export async function getModeSetting(): Promise<ModeSetting> {
  const v = await store.getSetting(MODE_KEY);
  if (v === "livechat" || v === "email" || v === "auto") return v;
  // Live chat beloven terwijl er niemand zit, is erger dan een mail beloven.
  return "auto";
}

export async function setMode(mode: ModeSetting): Promise<void> {
  await store.setSetting(MODE_KEY, mode);
  const uitleg: Record<ModeSetting, string> = {
    auto: "Modus op AUTOMATISCH — Mobile Service Cloud bepaalt per gesprek of er iemand beschikbaar is",
    livechat: "Modus op LIVE CHAT vastgezet — klanten wordt altijd een medewerker in de chat beloofd",
    email: "Modus op E-MAIL vastgezet — klanten krijgen altijd een antwoord per e-mail beloofd",
  };
  await store.logEvent({ direction: "internal", kind: "settings.mode_changed", summary: uitleg[mode] });
}

/**
 * Bepaalt of er nú live doorverbonden kan worden. In "auto" vragen we het aan
 * Mobile Service Cloud; de handmatige standen negeren dat signaal bewust,
 * zodat je het altijd kunt overrulen.
 */
export async function resolveLiveAvailability(): Promise<{
  setting: ModeSetting;
  live: boolean;
  presence?: { online: boolean; raw: string; ok: boolean; error?: string };
}> {
  const setting = await getModeSetting();
  if (setting === "livechat") return { setting, live: true };
  if (setting === "email") return { setting, live: false };

  const presence = await checkPresence();
  if (!presence.ok) {
    // Bij twijfel geen live chat beloven: een klant die op niemand zit te
    // wachten is erger dan een klant die een antwoord per e-mail krijgt.
    await store.logEvent({
      direction: "internal",
      kind: "presence.failed",
      ok: false,
      summary: `Beschikbaarheid niet op te vragen (${presence.error}) — veiligheidshalve als offline behandeld`,
    });
    return { setting, live: false, presence };
  }
  return { setting, live: presence.online, presence };
}

/**
 * De hoofdflow: Zipchat kan het niet meer aan, dus we tillen het gesprek
 * naar Mobile Service Cloud en houden beide kanten daarna gekoppeld.
 */
export async function escalate(input: EscalateInput): Promise<EscalateResult> {
  // Elke landenbot stuurt zijn eigen chat_id mee. ZIPCHAT_CHAT_ID (de FR-bot)
  // is alleen nog de terugval voor een tool die dat niet doet.
  const chatId = input.chatId ?? config.zipchat.chatId ?? "unknown-chat";
  const shop = await shopForChat(chatId);
  const channel: Channel = input.channel ?? "webchat";
  let hasConversation = !!input.conversationId;
  // Zoals HALO: is er in Mobile Service Cloud iemand online, dan wordt het een
  // live chat in Robin en antwoordt de medewerker in dit chatvenster. Anders
  // gaat het gesprek ook via de router naar Robin, en mailt Robin het antwoord.
  const availability = await resolveLiveAvailability();
  const setting: HandoverMode = availability.live ? "livechat" : "email";
  if (availability.presence) {
    await store.logEvent({
      direction: "internal",
      kind: "presence.checked",
      summary: `Mobile Service Cloud meldt: ${availability.presence.raw || "(leeg)"} → ${availability.live ? "live chat" : "geen live chat"}`,
    });
  }

  // Naam en e-mailadres zijn altijd verplicht, ook bij live chat: loopt de
  // klant weg voordat er antwoord is, dan mailt de medewerker hem vanuit Robin.
  const bezwaar = valideerKlantgegevens(input.name, input.email);
  if (bezwaar) {
    await store.logEvent({
      direction: "zipchat->bridge",
      kind: "escalate.details_needed",
      summary: `Klantgegevens niet bruikbaar: ${input.name ?? "(geen naam)"} / ${input.email ?? "(geen e-mail)"}`,
    });
    return { ok: true, mode: setting, message: `${needDetailsMessage()}\n\n${bezwaar}` };
  }

  // 1. Het gesprek ophalen bij Zipchat. Het transcript is wat de klantenservice
  // leest; zonder transcript staat er in Robin bijna niets.
  let conversationId = input.conversationId;
  let conv: zipchat.ApiConversationResult = conversationId
    ? await zipchat.getConversation(conversationId, { chatId })
    : { ok: true, status: 0, data: null };
  if (conversationId && !conv.ok) {
    await store.logEvent({
      direction: "zipchat->bridge",
      kind: "escalate.transcript_failed",
      ok: false,
      statusCode: conv.status,
      summary: `${conv.error} — gesprek wordt op e-mailadres gezocht`,
      payload: { conversationId },
    });
  }

  // De bridge controleert het id zelf: alleen een gesprek waarin dit
  // e-mailadres voorkomt, gaat mee naar het ticket.
  if (
    conversationId &&
    !input.skipOwnerCheck &&
    conv.data?.messages?.length &&
    !zipchat.belongsToEmail(conv.data, input.email ?? "")
  ) {
    await store.logEvent({
      direction: "zipchat->bridge",
      kind: "escalate.conversation_mismatch",
      ok: false,
      summary: `E-mailadres ${input.email} komt niet voor in gesprek ${conversationId} — gesprek wordt op e-mailadres gezocht`,
      payload: { chatId, conversationId },
    });
    conversationId = undefined;
    hasConversation = false;
    conv = { ok: true, status: 0, data: null };
  }

  // Gaf de assistent geen of een verkeerd gespreks-id mee, of zijn er geen
  // berichten, zoek het gesprek dan op het e-mailadres dat de klant in de chat
  // typte. Zo staat het gesprek ook dan in Robin.
  if (!conv.ok || !conv.data?.messages?.length) {
    const found = input.email ? await zipchat.findConversationByEmail(chatId, input.email) : null;
    await store.logEvent({
      direction: "zipchat->bridge",
      kind: found ? "escalate.conversation_found" : "escalate.conversation_not_found",
      ok: !!found,
      summary: found
        ? `Gesprek ${found.id} gevonden op e-mailadres ${input.email}${conversationId ? ` (de assistent gaf ${conversationId})` : " (de assistent gaf geen id)"}`
        : `Geen gesprek gevonden bij ${input.email ?? "(geen e-mail)"} — de samenvatting van de assistent gaat mee in plaats van het gesprek`,
      payload: { chatId, given: conversationId ?? null },
    });
    if (found) {
      conversationId = found.id;
      conv = { ok: true, status: 200, data: found.conversation };
      hasConversation = true;
    }
  }

  // Zonder gesprek komt er een vervangend id, zodat het ticket er toch komt.
  if (!conversationId || !conv.ok) {
    conversationId = conversationId ?? `zonder-id-${Date.now()}`;
    if (!conv.ok) hasConversation = false;
  }

  const existing = await store.getSessionByZipchatConversation(conversationId);
  if (existing && isRecentMailHandover(existing)) return repeatMailHandover(existing);
  if (existing && (existing.status === "escalating" || existing.status === "active")) {
    await store.logEvent({
      sessionId: existing.id,
      direction: "zipchat->bridge",
      kind: "escalate.duplicate",
      summary: "Gesprek liep al — geen tweede ticket aangemaakt",
    });
    return {
      ok: true,
      sessionId: existing.id,
      cmChatId: existing.cmChatId ?? undefined,
      mode: existing.mode as HandoverMode,
      message:
        existing.mode === "livechat"
          ? "Dit gesprek staat al bij een collega; zeg dat een collega het al heeft opgepakt en zo in dit chatvenster reageert."
          : mailHandoverMessage(),
    };
  }

  const transcriptOk = conv.ok;
  // Live chat kan alleen met een echt Zipchat-gesprek: daar komt het antwoord
  // van de medewerker in. Zonder gesprek wordt het een gesprek per e-mail, en
  // dat moet ook zo in de administratie staan, niet alleen in de belofte.
  const liveChat = setting === "livechat" && hasConversation && transcriptOk;
  const mode: HandoverMode = liveChat ? "livechat" : "email";
  const messages = conv.data?.messages ?? [];
  // Het hele gesprek gaat mee naar het ticket, niet alleen de samenvatting van
  // de assistent: de medewerker moet kunnen lezen wat de klant echt zei.
  const transcript = zipchat.formatTranscript(messages);
  const name = input.name ?? conv.data?.lead?.name ?? null;
  const email = input.email ?? conv.data?.lead?.email ?? null;

  // 2. Sessie vastleggen.

  const clientId = `zipchat:${conversationId}`;
  const cmChat = cm.buildChat({ conversationClientId: clientId, clientName: name, channel: mapChannel(channel) });

  // Alles tot en met het laatste bericht van dit transcript gaat in het ticket
  // mee; de poller begint daarna. Op Zipchats eigen klok en id's, niet op de
  // onze: die lopen niet gelijk.
  const lastInTicket = latestMessage(messages);

  const velden = {
    zipchatChatId: chatId,
    zipchatConversationId: conversationId,
    cmChatId: cmChat.id,
    cmConversationClientId: clientId,
    customerName: name,
    customerEmail: email,
    channel,
    mode,
    status: "escalating",
    reason: input.reason ?? null,
    lastForwardedAt: lastInTicket.at ?? new Date(),
  };
  // De widget houdt een bezoeker in hetzelfde gesprek, dus een tweede vraag aan
  // een collega komt op dezelfde sessie uit. Per gesprek mag er maar één rij
  // zijn. Wat er toen al heen ging, staat achter de oude cursor en gaat niet
  // nog eens mee; createdAt is het moment van doorzetten, en dat is nu.
  const alVerstuurd = existing ? await store.getForwardCursor(existing.id) : null;
  // Zonder reset negeert de router een nieuwe handover op deze chat; met reset
  // komt het gesprek binnen, als nieuw gesprek in Robin (getest 2 nov 2026). Hier
  // en niet later: het routerSessionEnded-event dat erop volgt, sluit de sessie.
  if (existing?.cmChatId) {
    const reset = await cm.resetRouting(existing.cmChatId, "Klant vraagt opnieuw om een collega");
    await store.logEvent({
      sessionId: existing.id,
      direction: "bridge->cm",
      kind: "escalate.session_reset",
      ok: reset.ok,
      statusCode: reset.status,
      summary: reset.ok ? "Routersessie gereset voor een tweede doorzetting" : `Reset mislukt: ${reset.error}`,
    });
    if (!config.mockCm) await new Promise((r) => setTimeout(r, config.cm.resetWaitMs));
  }
  const session = existing
    ? ((await store.updateSession(existing.id, {
        ...velden,
        handoverState: null,
        agentName: null,
        lastAgentReplyAt: null,
        createdAt: new Date(),
      })) ?? existing)
    : await store.createSession(velden);
  if (lastInTicket.id !== null) await store.setForwardCursor(session.id, lastInTicket.id);

  await store.logEvent({
    sessionId: session.id,
    direction: "zipchat->bridge",
    kind: "escalate.received",
    summary: `Escalatie voor ${name ?? "onbekende klant"} (${email ?? "geen e-mail"})${shop ? ` via ${shop.domain}` : ""}`,
    payload: { conversationId, chatId, shop: shop?.domain, reason: input.reason, messages: messages.length, hasConversation },
  });

  // 3. Context + transcript als één openingsbericht naar de router. Bij live
  // chat komt het antwoord in het chatvenster; anders mailt Robin het naar de
  // klant, net als bij de offline-overdracht van HALO. Dan staat er geen
  // instructieregel boven, zoals tot 20 okt: het e-mailadres staat eronder, en
  // het is niet zeker dat Robin dit bericht niet in zijn mail citeert.
  const instructie = liveChat
    ? `LIVE CHAT — de klant zit nu in de chat te wachten. Antwoord hier; je bericht komt direct in het chatvenster. Is de klant weg, mail hem dan vanuit Robin op ${email ?? "zijn e-mailadres"}.`
    : null;

  // Regels onder elkaar; Robin toont het bericht als platte tekst. Alle landen
  // komen in dezelfde inbox; het land vertelt wie het oppakt.
  const gegevens = [
    shop ? `Land: ${shop.country} (${shop.domain})` : null,
    name ? `Naam: ${name}` : null,
    email ? `E-mail: ${email}` : null,
    input.reason ? `Reden: ${input.reason}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const waarschuwing =
    hasConversation && !transcriptOk
      ? "LET OP: gespreksgeschiedenis kon niet opgehaald worden bij Zipchat."
      : hasConversation && !transcript
        ? "LET OP: Zipchat gaf geen berichten terug voor dit gesprek."
        : null;

  // Zoals HALO het aan Robin geeft: het gesprek als losse chatberichten van
  // klant en bot, en als laatste een bericht van de bot met de gegevens. Eén
  // blok met Land/Naam/E-mail bovenaan oogde in Robin als een contactformulier
  // (feedback klantenservice, 30 okt 2026). Zonder gesprek staat de vraag in
  // dat laatste bericht, in de woorden van de assistent.
  const context = [
    instructie,
    `Doorgezet naar de klantenservice door de AI-assistent (kanaal: ${channel}).`,
    gegevens || null,
    !transcript && input.summary ? `Vraag van de klant: ${input.summary}` : null,
    waarschuwing,
  ]
    .filter(Boolean)
    .join("\n\n");

  // Een Online-gesprek in Robin, zoals het contactformulier (src/lib/robin.ts).
  // Robin mailt het antwoord dan ook zelf, maar de klantenservice ziet het als
  // contactformulier en niet als chat zoals bij HALO (feedback 30 okt 2026).
  // Daarom alleen als ESCALATION_TARGET=robin, of als de router weigert.
  const online = !liveChat && email
    ? () =>
        escalateViaRobin({
          sessionId: session.id,
          conversationId,
          chatId,
          hasConversation,
          shop,
          name: name ?? "NAAM NIET OPGEGEVEN",
          email,
          summary: input.summary ?? null,
          waarschuwing,
          transcript,
        })
    : null;

  if (online && config.escalationTarget === "robin") {
    const viaRobin = await online();
    if (viaRobin) return viaRobin;
    // Lukt Robin niet, dan alsnog via de router: liever een chatticket dan geen ticket.
  }

  // 3b. Live chat: de AI op pauze, zodat hij niet door de medewerker heen praat.
  // Zipchat weigert een handmatig bericht zolang de AI het gesprek heeft.
  if (liveChat) await pauseAi(session.id, conversationId, chatId);

  const payload: cm.TwoWayPayload = {
    chat: cmChat,
    conversationMessages: routerHistory(
      messages.filter((m) => alVerstuurd === null || (messageId(m) ?? Infinity) > alVerstuurd),
      context,
      session.createdAt,
    ),
  };

  const sent = await cm.sendToRouter(payload);

  // CM negeert het chat-id dat wij meesturen en hanteert een eigen, uit
  // conversationClientId afgeleid id. Dát is het id waarmee zijn callbacks
  // terugkomen, dus dat moeten we vastleggen.
  const realChatId = cm.chatIdFromAck(sent) ?? cmChat.id;

  await store.logEvent({
    sessionId: session.id,
    direction: "bridge->cm",
    kind: "escalate.to_router",
    ok: sent.ok,
    statusCode: sent.status,
    summary: sent.ok
      ? `Transcript naar Conversational Router gestuurd (CM-chat ${realChatId})`
      : `Naar CM sturen mislukt: ${sent.error}`,
    payload,
  });

  if (realChatId !== cmChat.id && sent.ok) {
    await store.updateSession(session.id, { cmChatId: realChatId });
    cmChat.id = realChatId;
  }

  // 5. Handover aanvragen zoals HALO dat doet (dit endpoint werkt met ons
  // producttoken; de routing-control uit de documentatie niet). De router
  // houdt de berichten vast tot deze aanroep, want de regel Zipchat bridge →
  // Robin staat bewust uit. Pas hier maakt Robin het gesprek aan, en dan neemt
  // hij CustomerInfo over (e-mailadres aan de klant gekoppeld) en kiest
  // WebStoreReferrer de webshop. Getest op 30 okt 2026. Met die regel aan
  // (20–30 okt) kreeg Robin de berichten eerder en negeerde hij beide.
  // Live chat gaat naar HALO Livechat, offline zonder referrer naar EXIT Toys
  // Nederland: precies zoals HALO.
  const handover = () =>
    cm.requestHandoverMutation({
      chatId: realChatId,
      name,
      email,
      referrer: liveChat ? config.cm.webStoreReferrer : config.cm.offlineWebStoreReferrer,
    });
  let mut = sent.ok ? await handover() : null;
  if (mut && !mut.ok) mut = await handover();
  if (mut) {
    await store.logEvent({
      sessionId: session.id,
      direction: "bridge->cm",
      kind: "escalate.handover_request",
      ok: mut.ok,
      statusCode: mut.status,
      summary: mut.ok
        ? "Handover aangevraagd bij de router (mutationrequest)"
        : `Handover aanvragen mislukt: ${mut.error}`,
    });
  }

  // Zonder handover komt er niets in Robin. Dan liever een Online-gesprek dan
  // geen gesprek.
  if (!sent.ok || !mut?.ok) {
    if (online && config.escalationTarget === "cm") {
      const viaRobin = await online();
      if (viaRobin) return viaRobin;
    }
    await store.updateSession(session.id, { status: "error" });
    const error = sent.ok ? `handover mislukt: ${mut?.error}` : sent.error;
    return { ok: false, sessionId: session.id, message: `Doorzetten naar CM mislukt: ${error}` };
  }

  // Offline: de routersessie afsluiten, zodat Robin de klant niet als online
  // ziet en het antwoord mailt, zoals bij HALO offline. Met een vervolgvenster
  // doet de poller dat pas na mailFollowUpSec: tot dan komt wat de klant nog
  // schrijft ("bedankt", een ordernummer) in hetzelfde gesprek in Robin.
  if (!liveChat && config.mailFollowUpSec > 0) {
    await store.logEvent({
      sessionId: session.id,
      direction: "internal",
      kind: "escalate.mail_window",
      summary: `Routersessie blijft ${config.mailFollowUpSec} s open voor vervolgberichten; daarna sluit de poller hem en mailt Robin het antwoord`,
    });
  } else if (!liveChat) {
    // Een paar seconden wachten, zodat Robin het gesprek eerst heeft
    // aangemaakt (zo getest).
    if (!config.mockCm) await new Promise((r) => setTimeout(r, config.cm.resetWaitMs));
    const reset = await cm.resetRouting(realChatId, "Offline doorgezet; antwoord per e-mail");
    await store.logEvent({
      sessionId: session.id,
      direction: "bridge->cm",
      kind: "escalate.session_reset",
      ok: reset.ok,
      statusCode: reset.status,
      summary: reset.ok
        ? "Routersessie afgesloten: Robin mailt het antwoord"
        : `Routersessie afsluiten mislukt: ${reset.error}. Robin antwoordt dan mogelijk alleen in de chat`,
    });
  }

  // 5b. Onafhankelijk van CM: de klantenservice per e-mail op de hoogte stellen.
  // Dit pad blijft werken ook als de router onderweg iets laat liggen.
  const mail = await sendEscalationMail({
    name,
    email,
    reason: input.reason,
    summary: input.summary,
    transcript: transcript || null,
    channel,
    shop: shop?.domain,
    sessionId: session.id,
  });
  if (!mail.off) await store.logEvent({
    sessionId: session.id,
    direction: "internal",
    kind: mail.ok ? "escalate.mail_sent" : "escalate.mail_failed",
    ok: mail.ok,
    summary: mail.ok
      ? `Escalatiemail verstuurd naar ${config.mail.to} via ${mail.via}`
      : `Escalatiemail NIET verstuurd: ${mail.error}`,
  });

  // Zipchat's eigen escalatievlag zetten: die kan een notificatie sturen
  // volgens de instellingen in het dashboard, los van onze eigen mail.
  if (hasConversation) {
    const flag = await zipchat.setEscalation(conversationId, false, chatId);
    await store.logEvent({
      sessionId: session.id,
      direction: "bridge->zipchat",
      kind: "escalate.flagged",
      ok: flag.ok,
      statusCode: flag.status,
      summary: flag.ok ? "Gesprek in Zipchat als geëscaleerd gemarkeerd" : `Markeren mislukt: ${flag.error}`,
    });
  }

  // 5c. Router expliciet naar de agent-state duwen (indien geconfigureerd).
  if (config.cm.agentStateNameId) {
    const ctx: Record<string, string> = { channel, source: "zipchat" };
    if (email) ctx.email = email;
    if (name) ctx.name = name;
    const state = await cm.setSessionState(realChatId, config.cm.agentStateNameId, ctx);
    await store.logEvent({
      sessionId: session.id,
      direction: "bridge->cm",
      kind: "escalate.state_change",
      ok: state.ok,
      statusCode: state.status,
      summary: state.ok ? "Routersessie op agent-state gezet" : `State change mislukt: ${state.error}`,
      payload: ctx,
    });
  }

  await store.updateSession(session.id, { status: "active" });

  return {
    ok: true,
    sessionId: session.id,
    cmChatId: realChatId,
    mode,
    mocked: sent.mocked,
    message: liveChat ? liveHandoverMessage() : mailHandoverMessage(),
  };
}

/**
 * Net per e-mail doorgezet? Zegt de klant daarna "bedankt", dan roept de bot de
 * tool vaak nog eens aan. Zonder deze controle werd dat een tweede doorzetting:
 * in Robin een nieuw gesprek met alleen het bedankje, dat de klantenservice als
 * "dubbel" archiveerde (17 van de 86 tussen 1 en 22 nov 2026).
 */
function isRecentMailHandover(session: Session): boolean {
  if (config.repeatWindowMin <= 0 || session.mode !== "email" || !session.cmChatId) return false;
  if (session.status !== "active" && session.status !== "closed") return false;
  return Date.now() - new Date(session.createdAt).getTime() < config.repeatWindowMin * 60_000;
}

/**
 * Staat de routersessie van deze e-mailsessie nog open? Dan zet de poller wat
 * de klant nog schrijft door naar het gesprek in Robin, en sluit hij de sessie
 * pas als het venster om is (mailFollowUpSec). Na die reset komt een
 * vervolgbericht nergens meer aan: CM geeft wel 201, maar opent een nieuwe
 * routersessie die niet naar Robin gaat (getest 23 nov 2026).
 */
function mailRouterOpen(session: Session): boolean {
  return (
    config.mailFollowUpSec > 0 &&
    session.mode === "email" &&
    session.status === "active" &&
    !!session.cmChatId &&
    !session.cmChatId.startsWith("robin:") &&
    !session.zipchatConversationId.startsWith("zonder-id-")
  );
}

/**
 * De bot roept de tool opnieuw aan kort na een doorzetting per e-mail. Er komt
 * geen tweede gesprek in Robin. Staat de routersessie nog open, dan zet de
 * poller de nieuwe berichten door naar het bestaande gesprek; is hij al dicht,
 * dan kan dat niet meer en moet de klant aanvullen via de e-mail.
 */
async function repeatMailHandover(session: Session): Promise<EscalateResult> {
  const open = mailRouterOpen(session);
  const seconden = Math.round((Date.now() - new Date(session.createdAt).getTime()) / 1000);
  await store.logEvent({
    sessionId: session.id,
    direction: "zipchat->bridge",
    kind: "escalate.repeat",
    summary: open
      ? `Al doorgezet ${seconden} s geleden — geen tweede gesprek in Robin; de poller zet nieuwe berichten bij het bestaande gesprek`
      : `Al doorgezet ${seconden} s geleden — geen tweede gesprek in Robin; routersessie al dicht, klant vult aan via de e-mail`,
  });
  return {
    ok: true,
    sessionId: session.id,
    cmChatId: session.cmChatId ?? undefined,
    mode: "email",
    message: repeatHandoverMessage(open),
  };
}

/** De AI op pauze, zodat de medewerker in het chatvenster kan antwoorden. */
async function pauseAi(sessionId: number, conversationId: string, chatId: string): Promise<void> {
  const assigneeId = Number(config.zipchat.senderId);
  const pause = await zipchat.setAssignment(conversationId, Number.isFinite(assigneeId) ? assigneeId : 0, chatId);
  await store.logEvent({
    sessionId,
    direction: "bridge->zipchat",
    kind: "escalate.pause_ai",
    ok: pause.ok,
    statusCode: pause.status,
    summary: pause.ok ? "AI gepauzeerd: de medewerker neemt het chatvenster over" : `AI pauzeren mislukt: ${pause.error}`,
  });
}

/**
 * De berichten voor de router: elke beurt uit Zipchat apart, met de tijd uit
 * Zipchat, en daarna het bericht met de gegevens. Alles krijgt een tijd vóór
 * `escalatedAt`, zodat de bridge het niet als antwoord van een medewerker ziet
 * als de router het terugstuurt. Zipchat geeft hele seconden; een milliseconde
 * erbij per bericht houdt de volgorde in Robin gelijk aan die in de chat.
 */
function routerHistory(messages: zipchat.ZipchatMessage[], context: string, escalatedAt: Date): cm.TwoWayTextMessage[] {
  const out: cm.TwoWayTextMessage[] = [];
  let last = 0;
  for (const m of [...messages].sort(byMessageId)) {
    const text = zipchat.messageText(m).trim();
    if (!text) continue;
    const at = Math.max(parseAt(m.created_at)?.getTime() ?? escalatedAt.getTime() - 2000, last + 1);
    last = at;
    const direction = m.role === "user" ? "ClientOriginated" : "ClientTerminated";
    out.push(cm.historyMessage(text, direction, new Date(at)));
  }
  const contextAt = Math.max(last + 1, escalatedAt.getTime() - 1000);
  out.push(cm.historyMessage(context, "ClientTerminated", new Date(contextAt)));
  return out;
}

/**
 * De doorzetting als Online-gesprek in Robin (src/lib/robin.ts). Geeft null
 * terug als Robin het gesprek niet aannam.
 */
async function escalateViaRobin(p: {
  sessionId: number;
  conversationId: string;
  chatId: string;
  hasConversation: boolean;
  shop: Shop | null;
  name: string;
  email: string;
  summary: string | null;
  waarschuwing: string | null;
  transcript: string;
}): Promise<EscalateResult | null> {
  // De URL van de webshop bepaalt in welke Robin-webshop het gesprek landt.
  const referrer = p.shop ? `https://www.${p.shop.domain}/` : "https://www.exittoys.com/";
  const content = [
    `Doorgezet door de AI-assistent in de chat van ${p.shop?.domain ?? "EXIT Toys"}${p.shop ? ` (${p.shop.country})` : ""}.`,
    // Robin citeert dit bericht in elk antwoord aan de klant; daar hoort het
    // gesprek zelf in, niet een samenvatting (Sven, 20 okt 2026). Alleen als er
    // geen gesprek te vinden was, staat de vraag er in de woorden van de
    // assistent, in de taal van de klant: de klantenservice moet altijd lezen
    // wat er gevraagd werd.
    !p.transcript && p.summary ? `Vraag van de klant:\n${p.summary}` : null,
    !p.transcript && !p.summary ? p.waarschuwing : null,
    p.transcript ? `--- Gesprek ---\n\n${p.transcript}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  const start = await robin.startConversation({
    name: p.name,
    email: p.email,
    subject: questionSubject(p.shop),
    content,
    referrer,
  });
  await store.logEvent({
    sessionId: p.sessionId,
    direction: "bridge->cm",
    kind: "escalate.to_robin",
    ok: start.ok,
    statusCode: start.status,
    summary: start.ok
      ? `Online-gesprek aangemaakt in Robin (${referrer}); Robin mailt het antwoord naar ${p.email}`
      : `Online-gesprek in Robin aanmaken mislukt (${start.error})`,
    payload: { referrer, guid: start.data?.guid },
  });
  if (!start.ok || !start.data) return null;
  const guid = start.data.guid;

  if (start.data.autoReply) {
    const auto = await robin.addAutoMessage(guid, start.data.autoReply);
    if (!auto.ok) {
      await store.logEvent({
        sessionId: p.sessionId,
        direction: "bridge->cm",
        kind: "escalate.robin_autoreply",
        ok: false,
        statusCode: auto.status,
        summary: `Bevestiging niet in het Robin-gesprek gezet: ${auto.error}`,
      });
    }
  }

  // Zonder dit denkt Robin dat de klant nog op de site zit en zet hij het
  // antwoord in de widget in plaats van in de mail.
  const left = await robin.leaveSite(guid);
  await store.logEvent({
    sessionId: p.sessionId,
    direction: "bridge->cm",
    kind: "escalate.robin_left",
    ok: left.ok,
    summary: left.ok
      ? "Bezoeker bij Robin afgemeld: het antwoord gaat per e-mail"
      : `Afmelden bij Robin mislukt (${left.error}); het antwoord kan in de widget blijven hangen tot Robin het alsnog mailt`,
  });

  if (p.hasConversation) {
    const flag = await zipchat.setEscalation(p.conversationId, false, p.chatId);
    await store.logEvent({
      sessionId: p.sessionId,
      direction: "bridge->zipchat",
      kind: "escalate.flagged",
      ok: flag.ok,
      statusCode: flag.status,
      summary: flag.ok ? "Gesprek in Zipchat als geëscaleerd gemarkeerd" : `Markeren mislukt: ${flag.error}`,
    });
  }

  await store.updateSession(p.sessionId, { cmChatId: `robin:${guid}`, status: "active" });
  return { ok: true, sessionId: p.sessionId, mode: "email", mocked: start.mocked, message: mailHandoverMessage() };
}

/* --------------------------------------------- Agent-antwoord naar de klant */

/**
 * Een medewerker antwoordt in Robin. Bij een live chat komt dat antwoord in
 * het Zipchat-venster, zoals bij HALO; de AI staat dan op pauze. Anders
 * mailt Robin het antwoord zelf en legt de bridge het alleen vast.
 */
export async function handleAgentReply(payload: cm.TwoWayPayload): Promise<{ ok: boolean; delivered: number; message: string }> {
  const cmChatId = payload?.chat?.id;
  const clientId = payload?.chat?.conversationClientId;

  let session: Session | null = null;
  if (cmChatId) session = await store.getSessionByCmChatId(cmChatId);
  if (!session && clientId?.startsWith("zipchat:")) {
    session = await store.getSessionByZipchatConversation(clientId.slice("zipchat:".length));
  }

  if (!session) {
    await store.logEvent({
      direction: "cm->bridge",
      kind: "agent_reply.no_session",
      ok: false,
      summary: `Geen sessie gevonden voor CM-chat ${cmChatId ?? "(onbekend)"}`,
      payload,
    });
    return { ok: false, delivered: 0, message: "Onbekende chat — geen gekoppelde Zipchat-sessie." };
  }

  const texts = cm.extractInboundTexts(payload, session.createdAt);
  if (texts.length === 0) {
    await store.logEvent({
      sessionId: session.id,
      direction: "cm->bridge",
      kind: "agent_reply.empty",
      summary: "Payload zonder bruikbare tekst (waarschijnlijk een event)",
      payload,
    });
    return { ok: true, delivered: 0, message: "Geen tekstbericht in payload." };
  }

  // Robin stuurt ook de automatische berichten van een team mee, met de naam
  // van dat team als afzender. Die zijn voor WhatsApp geschreven en horen niet
  // in de mailbox van de klant.
  const sender = cm.agentName(payload);
  if (sender && config.cmSkipSenders.includes(sender.toLowerCase())) {
    await store.logEvent({
      sessionId: session.id,
      direction: "cm->bridge",
      kind: "agent_reply.skipped",
      summary: `Automatisch bericht van "${sender}" niet naar de klant gestuurd: "${truncate(texts.join(" "))}"`,
      payload,
    });
    return { ok: true, delivered: 0, message: `Bericht van ${sender} overgeslagen.` };
  }

  if (session.mode === "livechat") return deliverToWidget(session, texts, sender);

  // Antwoord binnen het vervolgvenster: de routersessie stond nog open, dus
  // Robin zag de klant als online en stuurde dit als chatbericht, niet per
  // mail. Meteen dichtdoen, zodat het volgende antwoord wel gemaild wordt, en
  // de klantenservice waarschuwen via het logboek.
  if (mailRouterOpen(session)) {
    await closeMailWindow(session);
    await store.logEvent({
      sessionId: session.id,
      direction: "cm->bridge",
      kind: "agent_reply.in_window",
      ok: false,
      summary: `Antwoord${sender ? ` van ${sender}` : ""} binnen ${config.mailFollowUpSec} s na de doorzetting, als chatbericht: Robin mailt dit mogelijk niet. Stuur het in Robin opnieuw per e-mail: "${truncate(texts.join(" "))}"`,
      payload: { text: texts },
    });
    await store.updateSession(session.id, { lastAgentReplyAt: new Date(), ...(sender ? { agentName: sender } : {}) });
    return { ok: true, delivered: 0, message: "Antwoord binnen het vervolgvenster; routersessie nu gesloten." };
  }

  // Geen live chat: Robin mailt het antwoord zelf naar het e-mailadres uit de
  // handover, zoals bij de offline-overdracht van HALO. Gezien in het
  // datawarehouse: klanten mailden terug op "Contact with EXIT Toys …" terwijl
  // deze webhook stuk was. De bridge mailt daarom niet ook nog, en zet het
  // antwoord ook niet in de chat: de klant is daar al weg.
  const to = session.customerEmail?.trim();
  await store.logEvent({
    sessionId: session.id,
    direction: "cm->bridge",
    kind: to ? "agent_reply.via_robin" : "agent_reply.no_email",
    ok: !!to,
    summary: to
      ? `Antwoord${sender ? ` van ${sender}` : ""}: Robin mailt het naar ${to}: "${truncate(texts.join(" "))}"`
      : `Geen e-mailadres bij deze sessie; controleer in Robin of het antwoord aankomt: "${truncate(texts.join(" "))}"`,
    payload: { text: texts },
  });

  await store.updateSession(session.id, { lastAgentReplyAt: new Date(), ...(sender ? { agentName: sender } : {}) });
  return { ok: true, delivered: 0, message: "Robin mailt het antwoord naar de klant." };
}

/** Live chat: het antwoord van de medewerker in het Zipchat-venster zetten. */
async function deliverToWidget(
  session: Session,
  texts: string[],
  sender: string | null,
): Promise<{ ok: boolean; delivered: number; message: string }> {
  // Een sessie die intussen dicht is, staat weer bij de AI, en Zipchat weigert
  // dan een handmatig bericht. Dit antwoord komt dus eerst de pauze terugzetten.
  if (session.status === "closed") {
    await pauseAi(session.id, session.zipchatConversationId, session.zipchatChatId);
  }
  let delivered = 0;
  for (const text of texts) {
    const res = await zipchat.sendManualReply(session.zipchatConversationId, text, { chatId: session.zipchatChatId });
    await store.logEvent({
      sessionId: session.id,
      direction: "bridge->zipchat",
      kind: "agent_reply.delivered",
      ok: res.ok,
      statusCode: res.status,
      summary: res.ok
        ? `Antwoord${sender ? ` van ${sender}` : ""} in het chatvenster gezet: "${truncate(text)}"`
        : `Antwoord NIET in het chatvenster gezet (${res.error}). Mail de klant vanuit Robin${session.customerEmail ? ` op ${session.customerEmail}` : ""}: "${truncate(text)}"`,
      payload: { text },
    });
    if (res.ok) delivered++;
  }
  await store.updateSession(session.id, {
    lastAgentReplyAt: new Date(),
    status: "active",
    ...(sender ? { agentName: sender } : {}),
  });
  return { ok: delivered > 0, delivered, message: `${delivered} van ${texts.length} bericht(en) in de chat gezet.` };
}

/* --------------------------------------- Klantberichten pollen (Zipchat heeft geen webhook) */

/**
 * Live-chatsessies met een echt Zipchat-gesprek, en e-mailsessies zolang hun
 * routersessie nog openstaat (mailRouterOpen). Daarna praat de klant in
 * e-mailmodus gewoon door met de AI; die berichten horen niet bij CM. Een
 * sessie zonder gespreks-id heeft niets om op te halen.
 */
async function pollableSessions(): Promise<Session[]> {
  return (await store.listOpenSessions()).filter(
    (s) => (s.mode === "livechat" && !s.zipchatConversationId.startsWith("zonder-id-")) || mailRouterOpen(s),
  );
}

/**
 * Het vervolgvenster na een doorzetting per e-mail is om: de routersessie
 * dicht, zodat Robin de klant niet meer als online ziet en het antwoord mailt.
 * De sessie gaat meteen op closed; het RouterSessionEnded-event dat volgt
 * verandert daar niets meer aan. Lukt de reset niet, dan volgende ronde opnieuw.
 */
async function closeMailWindow(session: Session): Promise<boolean> {
  const reset = await cm.resetRouting(session.cmChatId!, "Offline doorgezet; antwoord per e-mail");
  await store.logEvent({
    sessionId: session.id,
    direction: "bridge->cm",
    kind: "escalate.session_reset",
    ok: reset.ok,
    statusCode: reset.status,
    summary: reset.ok
      ? `Vervolgvenster van ${config.mailFollowUpSec} s om, routersessie afgesloten: Robin mailt het antwoord`
      : `Routersessie afsluiten mislukt: ${reset.error}. Volgende ronde opnieuw`,
  });
  if (!reset.ok) {
    waitLonger(session.id);
    return false;
  }
  await store.updateSession(session.id, { status: "closed" });
  backoff.delete(session.id);
  return true;
}

/** bridge_settings: wanneer /api/poll voor het laatst liep, voor het dashboard. */
export const LAST_POLL_KEY = "poll_last_run";

/**
 * Sessies in e-mailmodus (`email`) worden nooit gepolld: de klant praat
 * gewoon door met de AI. Daardoor sloot de stiltetimer van de poller ze ook
 * nooit en bleven ze voor altijd "actief". Nu sluiten ze na dezelfde stilte
 * als een live chat. Een later antwoord uit CM vindt de sessie nog steeds.
 */
export async function closeIdleEmailSessions(): Promise<number> {
  const cutoff = new Date(Date.now() - config.poll.idleTimeoutMin * 60_000);
  const n = await store.closeIdleSessions("email", cutoff);
  if (n > 0) {
    await store.logEvent({
      direction: "internal",
      kind: "poll.closed_email_sessions",
      summary: `${n} e-mailsessie(s) gesloten na ${config.poll.idleTimeoutMin} min stilte`,
    });
  }
  return n;
}

/** Eén query: moet er überhaupt gepolld worden? Houdt de idle-cron goedkoop. */
export async function countPollable(): Promise<number> {
  return (await pollableSessions()).length;
}

/**
 * Een haperende router bestoken we niet elke ronde: per sessie wachten we
 * steeds langer, tot vijf minuten. Dit staat alleen in het geheugen. Na een
 * herstart begint het opnieuw, en dat kost hooguit een poging te veel, nooit
 * een bericht: wat nog niet bij CM ligt, staat nog gewoon in Zipchat.
 */
const backoff = new Map<number, { failures: number; nextAt: number }>();
const MAX_BACKOFF_MS = 5 * 60_000;

/** Telt een mislukte poging voor deze sessie. Geeft het aantal en de wachttijd terug. */
function waitLonger(sessionId: number): { failures: number; delay: number } {
  const failures = (backoff.get(sessionId)?.failures ?? 0) + 1;
  const delay = Math.min(config.poll.intervalMs * 2 ** (failures - 1), MAX_BACKOFF_MS);
  backoff.set(sessionId, { failures, nextAt: Date.now() + delay });
  return { failures, delay };
}

/**
 * Zipchat is zelf de wachtrij: wat nog niet bij CM ligt, halen we de volgende
 * ronde gewoon opnieuw op. Cursor en watermerk schuiven daarom pas op ná een
 * bevestigde aflevering, en alleen tot het bericht dat afgeleverd is. Lukt
 * een bericht niet, dan wacht alles erachter, zodat de volgorde bij CM klopt.
 */
export async function pollOnce(): Promise<{ checked: number; forwarded: number; closed: number }> {
  const open = await pollableSessions();
  let forwarded = 0;
  let closed = 0;

  for (const session of open) {
    // Wacht deze sessie nog op een nieuwe poging? Dan niets doen, ook niet sluiten.
    if ((backoff.get(session.id)?.nextAt ?? 0) > Date.now()) continue;

    const sinceIso = (session.lastForwardedAt ?? session.createdAt).toISOString();
    const conv = await zipchat.getConversation(session.zipchatConversationId, {
      chatId: session.zipchatChatId,
      sinceIso,
    });
    if (!conv.ok) {
      // Een 404 verandert niet bij de volgende poging; blijven proberen levert
      // alleen een logboek vol ruis op.
      const gone = conv.status === 404;
      await store.logEvent({
        sessionId: session.id,
        direction: "zipchat->bridge",
        kind: gone ? "poll.conversation_gone" : "poll.failed",
        ok: false,
        statusCode: conv.status,
        summary: gone
          ? "Zipchat kent dit gesprek niet (meer) — sessie gesloten, niet opnieuw geprobeerd"
          : conv.error,
      });
      if (gone) {
        await store.updateSession(session.id, { status: "closed" });
        backoff.delete(session.id);
        closed++;
      }
      continue;
    }

    // Zipchat filtert inclusief en kent alleen hele seconden, dus het laatst
    // doorgestuurde bericht en zijn buren uit dezelfde seconde komen terug.
    // De cursor (bericht-id) bepaalt wat er nog niet bij CM ligt.
    const cursor = await store.getForwardCursor(session.id);
    const pending = (conv.data?.messages ?? [])
      .filter((m) => m.role === "user" && !m.manual_reply && isPending(m, cursor, sinceIso))
      .sort(byMessageId);

    let stuck = false;
    for (const m of pending) {
      const text = zipchat.messageText(m);
      const adapterId = config.cm.followUpAdapterId ?? config.cm.adapterId;
      const res = await cm.sendToRouter(
        {
          chat: cm.buildChat({
            conversationClientId: session.cmConversationClientId ?? `zipchat:${session.zipchatConversationId}`,
            clientName: session.customerName,
            channel: mapChannel(session.channel as Channel),
            chatId: session.cmChatId ?? undefined,
          }),
          conversationMessages: [cm.textMessage(text, "ClientOriginated")],
        },
        adapterId,
      );

      if (res.ok) {
        forwarded++;
        await store.logEvent({
          sessionId: session.id,
          direction: "bridge->cm",
          kind: "poll.forwarded",
          statusCode: res.status,
          summary: `Klantbericht doorgestuurd: "${truncate(text)}"`,
          payload: { messageId: m.id, adapterId },
        });
      } else {
        const reason = giveUpReason(m, res.status);
        if (!reason) {
          const { failures, delay } = waitLonger(session.id);
          await store.logEvent({
            sessionId: session.id,
            direction: "bridge->cm",
            kind: "poll.forwarded",
            ok: false,
            statusCode: res.status,
            summary: `Doorsturen mislukt (poging ${failures}, opnieuw over ${Math.ceil(delay / 1000)}s): ${res.error}`,
            payload: { messageId: m.id },
          });
          stuck = true;
          break;
        }
        await store.logEvent({
          sessionId: session.id,
          direction: "bridge->cm",
          kind: "poll.dropped",
          ok: false,
          statusCode: res.status,
          summary: `Klantbericht NIET bij CM aangekomen, opgegeven (${reason}): "${truncate(text)}"`,
          payload: { messageId: m.id, text },
        });
      }

      await markHandled(session.id, m);
    }
    if (!stuck) backoff.delete(session.id);

    // E-mailsessie: na het vervolgvenster de routersessie dicht. Niet als er
    // net nog iets bleef hangen; dat moet eerst aankomen.
    if (session.mode === "email") {
      const verlopen = Date.now() - new Date(session.createdAt).getTime() >= config.mailFollowUpSec * 1000;
      if (verlopen && !stuck && (await closeMailWindow(session))) closed++;
      continue;
    }

    // Stille sessies netjes afsluiten.
    const idleMs = Date.now() - new Date(session.updatedAt).getTime();
    if (pending.length === 0 && idleMs > config.poll.idleTimeoutMin * 60_000) {
      // Eerst terug naar de AI. Blijft de AI op pauze, dan krijgt de klant in
      // dit venster nooit meer antwoord en ziet niemand zijn berichten: de
      // poller kijkt niet meer naar een gesloten sessie. Lukt het niet, dan
      // blijft de sessie open en probeert de volgende ronde het opnieuw.
      const back = await handBackToAi(session);
      if (!back.ok) {
        const { failures, delay } = waitLonger(session.id);
        await store.logEvent({
          sessionId: session.id,
          direction: "bridge->zipchat",
          kind: "session.auto_close_failed",
          ok: false,
          statusCode: back.status,
          summary: `Niet terug naar de AI (poging ${failures}, opnieuw over ${Math.ceil(delay / 1000)}s): ${back.error}`,
        });
        continue;
      }
      await store.updateSession(session.id, { status: "closed" });
      closed++;
      await store.logEvent({
        sessionId: session.id,
        direction: "internal",
        kind: "session.auto_closed",
        summary: `Automatisch gesloten na ${config.poll.idleTimeoutMin} min stilte, gesprek terug naar de AI`,
      });
    }
  }

  return { checked: open.length, forwarded, closed };
}

/** Nog niet bij CM? Op id als we die hebben; alleen op tijd voor sessies van vóór de cursor. */
function isPending(m: zipchat.ZipchatMessage, cursor: number | null, sinceIso: string): boolean {
  const id = messageId(m);
  if (cursor !== null && id !== null) return id > cursor;
  return isAfter(m.created_at, sinceIso);
}

/**
 * Wanneer opnieuw proberen geen zin meer heeft. Een 400, 413 of 422 gaat over
 * dít bericht en wordt bij herhaling niet anders; wachten zou alles erachter
 * ophouden. Al het andere (time-out, 429, 5xx, ook 401/403 van een verlopen
 * token) is tijdelijk, tot het bericht ouder is dan de stilte waarna een
 * sessie toch al dichtgaat.
 */
function giveUpReason(m: zipchat.ZipchatMessage, status: number): string | null {
  if (status === 400 || status === 413 || status === 422) return `CM weigert het, HTTP ${status}`;
  const at = parseAt(m.created_at);
  if (at && Date.now() - at.getTime() > config.poll.idleTimeoutMin * 60_000) {
    return `na ${config.poll.idleTimeoutMin} min nog steeds niet gelukt`;
  }
  return null;
}

/** Cursor en watermerk tot en met dit bericht opschuiven. */
async function markHandled(sessionId: number, m: zipchat.ZipchatMessage): Promise<void> {
  const id = messageId(m);
  if (id !== null) await store.setForwardCursor(sessionId, id);
  const at = parseAt(m.created_at);
  if (at) await store.updateSession(sessionId, { lastForwardedAt: at });
}

/* ---------------------------------------------------------------- Afsluiten */

/** Het gesprek terug naar de AI en de escalatie in Zipchat als opgelost. */
async function handBackToAi(session: Session): Promise<ApiResult<unknown>> {
  const back = await zipchat.setAssignment(session.zipchatConversationId, null, session.zipchatChatId);
  if (back.ok) await zipchat.setEscalation(session.zipchatConversationId, true, session.zipchatChatId);
  return back;
}

export async function closeSession(sessionId: number, backToAi = true) {
  const session = await store.getSessionById(sessionId);
  if (!session) return { ok: false, message: "Sessie niet gevonden." };

  if (backToAi) await handBackToAi(session);
  if (session.cmChatId) await cm.endSession(session.cmChatId);

  await store.updateSession(sessionId, { status: "closed" });
  await store.logEvent({
    sessionId,
    direction: "internal",
    kind: "session.closed",
    summary: backToAi ? "Gesloten, gesprek terug naar de AI" : "Gesloten",
  });
  return { ok: true, message: "Sessie gesloten." };
}

/* ------------------------------------------------------------------ Utils */

/**
 * Overgenomen uit HALO (tool 21). Een bot die een ontbrekende naam invult met
 * "Unbekannt" of "onbekend" levert een ticket op dat bij de klantenservice niet
 * meer van een echte naam te onderscheiden is. Beter blokkeren en opnieuw vragen.
 */
const PLACEHOLDERS = new Set([
  "", "-", "--", ".", "..", "x", "xx", "xxx", "?", "??", "???",
  "unknown", "unbekannt", "unbekannte", "unbekannter", "onbekend", "inconnu",
  "desconocido", "n/a", "na", "n.v.t", "nvt", "keine angabe", "ohne angabe",
  "not provided", "niet opgegeven", "nicht angegeben", "nicht bekannt",
  "none", "null", "nil", "nan", "geen", "geen naam", "geen email", "geen e-mail",
  "kein name", "keine email", "no name", "no email",
  "naam", "name", "vorname", "nachname", "voornaam", "achternaam",
  "firstname", "lastname", "email", "e-mail", "emailadres", "email adres",
  "email address", "e-mail-adresse", "person", "klant", "kunde", "customer",
  "user", "gebruiker", "anoniem", "anonymous", "test", "exit", "exit toys",
]);

/** De enige toegestane uitzondering: de klant weigert zijn naam te geven. */
const NAAM_MARKER = "naam niet opgegeven";

/**
 * Domeinen die per definitie geen echte klant zijn. De eerste groep is door de
 * RFC voor documentatie gereserveerd, de rest zijn adressen die een assistent
 * verzint als hij toch iets moet invullen. Bewust kort gehouden: een te ruime
 * lijst weigert echte klanten, en dat is erger dan een enkel nepadres.
 */
const NEP_DOMEINEN = new Set([
  "example.com", "example.org", "example.net", "example.edu",
  "test.com", "test.nl", "test.fr", "domain.com",
  "unknown.com", "onbekend.nl", "inconnu.fr", "none.com", "email.example",
]);

/** Herkent een adres dat syntactisch klopt maar nergens aankomt. */
function isNepAdres(email: string): boolean {
  const [lokaal, domein] = email.toLowerCase().split("@");
  if (!lokaal || !domein) return true;
  if (NEP_DOMEINEN.has(domein)) return true;
  if (/\.(test|invalid|example|localhost|local)$/.test(domein)) return true;
  if (PLACEHOLDERS.has(kaal(lokaal))) return true;
  if (/^(no-?reply|donotreply|do-not-reply)/.test(lokaal)) return true;
  return false;
}

function kaal(v: string): string {
  return v.replace(/_/g, " ").replace(/\s+/g, " ").trim().replace(/^[.,:;!*\s]+|[.,:;!*\s]+$/g, "").toLowerCase();
}

/**
 * Zijn naam en e-mailadres bruikbaar? Gedeeld door de klantenservice-escalatie
 * en de marketingdoorzetting; alleen de tekst richting de assistent verschilt.
 * Een naam telt ook als de klant hem expliciet weigerde ("NAAM NIET OPGEGEVEN").
 */
export function controleerContact(name?: string | null, email?: string | null): { naamOk: boolean; mailOk: boolean } {
  const n = (name ?? "").trim();
  const e = (email ?? "").trim();
  const nk = kaal(n);
  const ek = kaal(e);

  const naamOk =
    (nk.length >= 2 && !PLACEHOLDERS.has(nk) && !n.includes("@") && !/^\d+$/.test(nk.replace(/ /g, ""))) ||
    nk === NAAM_MARKER;
  const mailOk =
    /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/.test(e) && !PLACEHOLDERS.has(ek) && !isNepAdres(e);
  return { naamOk, mailOk };
}

export function valideerKlantgegevens(name?: string | null, email?: string | null): string | null {
  const { naamOk, mailOk } = controleerContact(name, email);
  if (naamOk && mailOk) return null;

  const mist: string[] = [];
  if (!mailOk) mist.push("een geldig e-mailadres");
  if (!naamOk) mist.push("de naam van de klant");
  return (
    `Nog niet doorgezet. Ontbrekend of ongeldig: ${mist.join(" en ")}. ` +
    "Zeg tegen de klant NIET dat hij is doorverbonden. Vraag het ontbrekende gegeven " +
    "alsnog, in een apart bericht, en roep deze tool daarna opnieuw aan met de echte " +
    "waarde. Vul nooit zelf iets in als 'onbekend', 'unknown' of 'geen'. Wil de klant " +
    "zijn naam na twee keer vragen echt niet geven, gebruik dan exact 'NAAM NIET OPGEGEVEN'."
  );
}

/**
 * Wat de assistent tegen de klant zegt als het gesprek wel is doorgezet maar
 * het antwoord niet in dit chatvenster terug kan komen. De tekst staat hier
 * voluit — de bot moet 'm overnemen, niet zelf iets verzinnen. Er zijn bots in
 * elf talen; de bot vertaalt deze ene zin beter dan wij hem hier elf keer
 * bijhouden.
 */
function mailHandoverMessage(): string {
  // Zelfde termijn als de bevestiging die Robin de klant stuurt.
  const tijd = config.followUp.responseTime?.trim();
  const termijn = tijd ? `binnen ${tijd}` : "zo snel mogelijk";
  return [
    "Geef de klant dit antwoord, getrouw vertaald naar de taal van het gesprek:",
    "",
    `Je vraag is doorgegeven aan een collega van de klantenservice. Je krijgt ${termijn} een antwoord per e-mail, op het adres dat je hebt opgegeven.`,
    "",
    "Beloof niets anders: geen terugbelverzoek, geen medewerker in dit chatvenster.",
  ].join("\n");
}

/** Live chat: wat HALO zei ("U wordt zo geholpen door een van onze collega's!"). */
function liveHandoverMessage(): string {
  return [
    "Geef de klant dit antwoord, getrouw vertaald naar de taal van het gesprek:",
    "",
    "Je wordt zo geholpen door een van onze collega's, hier in dit chatvenster. Houd het venster open.",
    "",
    "Beantwoord de doorgezette vraag daarna niet meer zelf; je collega neemt het over.",
  ].join("\n");
}

/** Al doorgezet: de bot moet gewoon op de klant reageren, niet alles herhalen. */
function repeatHandoverMessage(open: boolean): string {
  const vervolg = open
    ? "Wat de klant daarna nog schreef, komt bij die vraag te staan; er komt geen tweede melding."
    : "Wat de klant nu nog schrijft, komt NIET meer bij de collega aan. Bevat het laatste bericht nieuwe informatie (een ordernummer, adres, foto of extra vraag), zeg dan dat de klant die kan toevoegen door te antwoorden op de e-mail van de klantenservice. Zeg niet dat je het hebt genoteerd of doorgegeven.";
  return [
    `Dit gesprek is net al doorgezet naar de klantenservice. ${vervolg}`,
    "Zeg niet opnieuw dat de vraag is doorgegeven en roep deze tool voor dezelfde vraag niet nog eens aan.",
    "Reageer kort en vriendelijk op het laatste bericht van de klant, in de taal van het gesprek.",
  ].join("\n");
}

/** Wat de bot moet doen als er gegevens ontbreken. */
function needDetailsMessage(): string {
  return [
    "Ik heb nog gegevens nodig om de klant door te zetten naar een collega.",
    "Vraag de klant om zijn naam en e-mailadres, en roep deze tool daarna opnieuw aan met die gegevens erbij.",
    "Zeg nog niet dat het gesprek is doorgezet.",
  ].join("\n");
}

function mapChannel(c: Channel): string {
  const map: Record<Channel, string> = {
    webchat: config.cm.channel,
    email: config.cm.channel,
    sms: "SMS",
    whatsapp: "WhatsApp",
  };
  const v = map[c] ?? config.cm.channel;
  return cm.isValidChannel(v) ? v : config.cm.channel;
}

function isAfter(iso: string | undefined, sinceIso: string): boolean {
  if (!iso) return true;
  return new Date(iso).getTime() > new Date(sinceIso).getTime();
}

function parseAt(iso: string | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Zipchat-id's zijn oplopende gehele getallen (nagegaan op 13 okt 2026). */
function messageId(m: zipchat.ZipchatMessage): number | null {
  const n = typeof m.id === "number" ? m.id : typeof m.id === "string" && m.id.trim() ? Number(m.id) : NaN;
  return Number.isSafeInteger(n) ? n : null;
}

/** Oplopend op id, zodat stoppen bij de eerste fout ook echt de volgorde bewaart. */
function byMessageId(a: zipchat.ZipchatMessage, b: zipchat.ZipchatMessage): number {
  const x = messageId(a);
  const y = messageId(b);
  return x !== null && y !== null ? x - y : 0;
}

/** Hoogste id en laatste tijdstempel van een transcript. */
function latestMessage(messages: zipchat.ZipchatMessage[]): { id: number | null; at: Date | null } {
  let id: number | null = null;
  let at: Date | null = null;
  for (const m of messages) {
    const i = messageId(m);
    if (i !== null && (id === null || i > id)) id = i;
    const t = parseAt(m.created_at);
    if (t && (!at || t > at)) at = t;
  }
  return { id, at };
}

function truncate(s: string, n = 80): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/* --------------------------------------------------- Handover-notificaties */

/**
 * Het Hand Over Endpoint uit de TwoWay-adapterconfiguratie. CM stuurt daar een
 * platte body naartoe, standaard opgebouwd uit deze placeholders:
 *
 *   {"chatId":"{{$chatId}}","sessionId":"{{$sessionId}}","accountId":"{{$accountId}}",
 *    "channel":"{{$channel}}","conversationHostId":"{{$conversationHostId}}",
 *    "conversationClientId":"{{$conversationClientId}}","context":{{$context}}}
 *
 * Er zit geen expliciet event-type in. Wat er precies gebeurde moet dus uit
 * `context` komen — en die vullen wij zelf bij de state change. We loggen de
 * volledige payload zodat de eerste echte handover laat zien wat CM meestuurt.
 */
export async function handleHandover(raw: unknown): Promise<{
  ok: boolean;
  message: string;
  sessionId?: number;
  state?: string;
}> {
  const p = (raw ?? {}) as Record<string, any>;
  const ctx = (p.context ?? {}) as Record<string, any>;

  const chatId: string | undefined = p.chatId ?? p.chat?.id ?? p.ChatId;
  const clientId: string | undefined = p.conversationClientId ?? p.chat?.conversationClientId;
  const cmSessionId: string | undefined = p.sessionId ?? p.chat?.sessionId;

  // Volgorde: expliciet veld in de payload, anders iets uit context, anders
  // gewoon "handover" — het endpoint heet niet voor niets zo.
  const state = String(
    p.eventType ?? p.state ?? p.newState ?? p.NewStateNameId ??
      ctx.state ?? ctx.eventType ?? ctx.reason ?? "handover",
  );
  const agentName: string | null =
    p.agent?.name ?? p.agentName ?? ctx.agentName ?? ctx.agent ?? ctx.userName ?? null;

  let session: Session | null = null;
  if (chatId) session = await store.getSessionByCmChatId(chatId);
  if (!session && clientId?.startsWith("zipchat:")) {
    session = await store.getSessionByZipchatConversation(clientId.slice("zipchat:".length));
  }

  if (!session) {
    await store.logEvent({
      direction: "cm->bridge",
      kind: "handover.no_session",
      ok: false,
      summary: `Handover "${state}" voor onbekende chat ${chatId ?? "(geen id)"}`,
      payload: raw,
    });
    return { ok: false, message: "Onbekende chat — geen gekoppelde Zipchat-sessie.", state };
  }

  const assigned = isAssigned(state);

  await store.updateSession(session.id, {
    handoverState: state,
    ...(agentName ? { agentName } : {}),
    ...(cmSessionId ? { cmSessionId } : {}),
    ...(assigned ? { status: "active" } : {}),
  });

  await store.logEvent({
    sessionId: session.id,
    direction: "cm->bridge",
    kind: `handover.${assigned ? "assigned" : "state"}`,
    summary: assigned
      ? `Medewerker${agentName ? ` ${agentName}` : ""} heeft het gesprek opgepakt (${state})`
      : `Handover-status: ${state}`,
    payload: raw,
  });

  // Bewust terughoudend: alleen melden dat er is doorverbonden als er ook
  // echt iemand is toegewezen én dat expliciet is aangezet.
  if (assigned && config.cm.notifyCustomerOnHandover) {
    const who = agentName ? agentName : "een collega";
    const res = await zipchat.sendManualReply(
      session.zipchatConversationId,
      `Je bent doorverbonden met ${who}. Je kunt hier gewoon verder typen.`,
      { chatId: session.zipchatChatId },
    );
    await store.logEvent({
      sessionId: session.id,
      direction: "bridge->zipchat",
      kind: "handover.customer_notified",
      ok: res.ok,
      statusCode: res.status,
      summary: res.ok ? `Klant gemeld dat ${who} overneemt` : `Melden mislukt: ${res.error}`,
    });
  }

  return { ok: true, sessionId: session.id, state, message: `Handover verwerkt: ${state}` };
}

/* ------------------------------------------------------- Router-events */

/**
 * Het Event Endpoint. Hier komen router-events binnen, waaronder
 * RouterSessionEnded. We loggen alles en sluiten de sessie als de router
 * 'm beëindigt, zodat de poller er niet eindeloos op blijft draaien.
 */
export async function handleRouterEvent(raw: unknown): Promise<{ ok: boolean; message: string; sessionId?: number }> {
  const p = (raw ?? {}) as Record<string, any>;
  const chatId: string | undefined = p.chatId ?? p.chat?.id;
  const clientId: string | undefined = p.conversationClientId ?? p.chat?.conversationClientId;
  const type = String(
    p.eventType ?? p.$type ?? p.type ?? p.conversationEvents?.[0]?.$type ?? "onbekend",
  );

  let session: Session | null = null;
  if (chatId) session = await store.getSessionByCmChatId(chatId);
  if (!session && clientId?.startsWith("zipchat:")) {
    session = await store.getSessionByZipchatConversation(clientId.slice("zipchat:".length));
  }

  const ended = /sessionended|ended|closed|clientleft/i.test(type);

  await store.logEvent({
    sessionId: session?.id ?? null,
    direction: "cm->bridge",
    kind: `event.${ended ? "session_ended" : "received"}`,
    summary: session ? `Router-event: ${type}` : `Router-event ${type} zonder gekoppelde sessie`,
    payload: raw,
  });

  if (session && ended) {
    await closeSession(session.id, true);
    return { ok: true, sessionId: session.id, message: `Sessie gesloten na ${type}.` };
  }

  return { ok: true, sessionId: session?.id, message: `Event ${type} gelogd.` };
}

/** Herkent de states waarin er daadwerkelijk iemand zit. */
/** Herkent de states waarin er daadwerkelijk iemand zit. */
function isAssigned(state: string): boolean {
  const s = state.toLowerCase();
  // Eerst de gevallen waarin er juist NIEMAND zit — die winnen altijd.
  if (/(noagent|unavailable|failed|timeout|queue|wachtrij|ended|closed|rejected)/.test(s)) return false;
  return /(assigned|accepted|answered|pickedup|agent|handover)/.test(s);
}

