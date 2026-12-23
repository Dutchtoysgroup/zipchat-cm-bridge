# Zipchat-dashboard (Zipchat ↔ CM Mobile Service Cloud bridge)

Het Zipchat-dashboard van EXIT Toys. Het eerste onderdeel is de bridge die
hieronder staat beschreven: gesprekken die de Zipchat-AI niet zelf afhandelt,
doorzetten naar een medewerker in Mobile Service Cloud. Er komt meer
Zipchat-functionaliteit bij; de zijbalk heeft daarom per onderdeel een kopje
(`src/app/Dashboard.tsx`). De technische namen (repo, App Service, schema
`app_zipchat_bridge`, app `zipchat` in admin) blijven zoals ze zijn.

**Repo:** https://github.com/Dutchtoysgroup/zipchat-cm-bridge — elke push naar
`main` deployt via GitHub Actions (`.github/workflows/deploy-azure.yml`) naar
productie.

**Live:** https://zipchat.dashboard-exit.com — aanmelden via het
platformdashboard (admin.dashboard-exit.com), net als het contractregister. Wie
erin mag, regel je in admin onder Gebruikers & toegang, kolom Zipchat; zie
[Aanmelden en toegang](#aanmelden-en-toegang). Het azurewebsites-adres
(`dtg-zipchat-cm-bridge-weu.azurewebsites.net`) blijft werken voor CM, Zipchat
en de cron; wie daar het dashboard opent, gaat door naar het vaste adres.

## Waar het draait

Sinds 21 september 2026 op Azure; daarvoor Vercel + Neon.

| Wat | Waar |
|---|---|
| App Service | `dtg-zipchat-cm-bridge-weu` in `Workflow-n8n-RG`, op het plan `asp-n8n-dtg` (gedeeld met n8n), Node 24, start met `node server.js` |
| Database | centraal DTG-dataplatform: `dtg-data-platform-pg` → `dtg_data`, schema **`app_zipchat_bridge`** |
| Database-auth | managed identity van de App Service (`DATABASE_AUTH=entra`); er bestaat geen wachtwoord |
| Netwerk | de database is alleen privé bereikbaar; de App Service komt erbij via VNet-integratie op `vnet-dtg-data-platform-prd/snet-app-integration` |
| Cron (vangnet) | Logic App `cron-zipchat-bridge-poll` in `Workflow-n8n-RG`, elke 5 minuten `GET /api/poll` |
| Env vars | App Service → Configuration → Application settings |

**Schemawijzigingen gaan via de repo `dtg-data-platform`** (migraties V017/V018
maakten rol en schema aan), niet met `npm run db:push`: die zou de tabellen in
`public` zetten en is tegen de centrale server geblokkeerd in `drizzle.config.ts`.
Vanaf een laptop kun je niet bij de database; lezen doe je via het dashboard.

**Bewaartermijn 90 dagen.** De bridge bewaart klantnamen, e-mailadressen en
gespreksinhoud. `/api/poll` ruimt eens per dag op: events ouder dan 90 dagen
weg, naam en e-mail van sessies die al 90 dagen dicht zijn leeg.

Koppelt de Zipchat AI-assistent op de webshop aan **Mobile Service Cloud** van
CM.com, via de **Conversational Router** (de "Twoway router"). Als de AI er niet
uitkomt, vraagt hij naam en e-mailadres en tilt hij het gesprek — inclusief de
volledige geschiedenis — naar een medewerker in Agent Inbox. Antwoorden van die
medewerker komen terug in dezelfde chatwidget.

## Hoe het loopt

Precies zoals HALO (Tobi) het deed: live chat sinds 24 oktober 2026, de
offline-route sinds 30 oktober. Bij elke doorzetting
vraagt de bridge eerst aan Mobile Service Cloud of er iemand online is (dezelfde
presence-check als HALO, `PRESENCE_URL` met `referrer=HALO`; de referrer bepaalt
welke webshop Robin controleert, en een onbekende referrer geeft een ander
antwoord dan HALO):

* **Online → live chat.** Het gesprek gaat via de Conversational Router als chat
  naar Robin. De AI gaat in Zipchat op pauze; de medewerker antwoordt in Robin
  en dat antwoord staat binnen een paar seconden in het chatvenster, als "EXIT
  Toys Klantenservice". Wat de klant daarna typt, gaat via de pollketting en de
  adapter uit `CM_FOLLOWUP_ADAPTER_ID` naar
  Robin. Loopt de klant weg, dan mailt de medewerker hem vanuit Robin. Na 60
  minuten stilte sluit de sessie en gaat het gesprek terug naar de AI; antwoordt
  de medewerker daarna toch nog, dan gaat de AI weer op pauze.
* **Offline → chat met antwoord per e-mail.** Precies zoals de
  offline-overdracht van HALO: het gesprek gaat ook via de Conversational Router
  naar Robin en komt binnen als chat (kanaal CXWebConversations). De medewerker
  antwoordt in Robin en **Robin mailt dat antwoord zelf** naar de klant
  ("Contact with EXIT Toys Nederland", vanaf info@exittoys.nl). Mailt de klant
  terug, dan komt dat in hetzelfde gesprek. De AI blijft in de chat aan.

**Zo ziet het eruit in Robin** (sinds 30 okt 2026, zoals bij HALO): elke beurt
uit de Zipchat-chat is een los chatbericht, met de tijd waarop het gezegd werd.
De klant staat als klant, de AI als **Bot**, net als Tobi. Daarvoor stuurt de
bridge de AI-beurten met richting `ClientTerminated`; Robin zet die op naam van
de Bot (getest 30 okt). Het laatste bericht, ook van de Bot, heeft de gegevens:
land, naam, e-mailadres, reden, en bij live chat de instructie. Eerder stond
alles in één blok met Land/Naam/E-mail bovenaan, en dat las als een
contactformulier.

Elk bericht dat de bridge zo meestuurt, heeft een id dat begint met `5a1c0de0`
en een tijd van vóór de doorzetting. Stuurt de router er een terug naar de
webhook, dan zet de bridge het niet nog eens in het chatvenster.

**De handover maakt het gesprek in Robin aan.** Na de berichten vraagt de
bridge een handover aan (mutationrequest). Pas dan geeft de router het gesprek
aan Robin, met de `CustomerInfo` en de `WebStoreReferrer` erbij. Daardoor:

* is het **e-mailadres aan de klant gekoppeld**, zodat Robin het antwoord kan
  mailen, en staat er "Bot heeft de conversatie doorgestuurd";
* kiest de referrer de **webshop**: live chat met `HALO` (app setting
  `CM_WEBSTORE_REFERRER`) naar **HALO Livechat**, offline zonder referrer
  (`CM_WEBSTORE_REFERRER_OFFLINE`, standaard leeg) naar **EXIT Toys
  Nederland**. Zo deed HALO het ook.

Dat werkt alleen als in de router de regel **Zipchat bridge → Robin uit
staat** (zie
[Wat er aan de CM-kant moet gebeuren](#wat-er-aan-de-cm-kant-moet-gebeuren)).
Van 20 tot 30 okt stond hij aan: dan kreeg Robin de berichten meteen, maakte
het gesprek aan in EXIT Toys Nederland en negeerde de handover. Het
e-mailadres bleef leeg, dus Robin kon niet mailen.

**Offline sluit de bridge daarna de routersessie af** (`POST
…/chats/{chat}/routing/reset`). Zolang de sessie loopt, staat de klant in Robin
groen ("online") en gaat een antwoord alleen als chatbericht, dat bij niemand
aankomt. Met de sessie dicht staat hij grijs en mailt Robin het antwoord;
antwoordt de klant op die mail, dan komt dat in hetzelfde gesprek (getest 30
okt). Bij live chat blijft de sessie open, want daar moet het antwoord in het
chatvenster komen.

**Na de doorzetting nog een bericht (sinds 23 nov 2026).** Klanten schrijven
na een doorzetting per e-mail vaak nog iets: meestal "bedankt", soms een
ordernummer, kortingscode of huisnummer. Riep de bot de tool daarna opnieuw
aan, dan werd dat een tweede gesprek in Robin (17 van de 86 doorzettingen van 1
tot 22 nov, door de klantenservice als "dubbel" gearchiveerd). Binnen
`ESCALATION_REPEAT_WINDOW_MIN` minuten (standaard 10) komt er nu geen tweede
gesprek. De bot reageert gewoon op de klant en zegt bij nieuwe informatie dat
de klant die kan toevoegen door te antwoorden op de bevestigingsmail van de
klantenservice; dat komt wel in hetzelfde gesprek. In het logboek:
`escalate.repeat`.

Het bericht zelf in het bestaande gesprek zetten lukt niet (getest 23 nov):

- **Na de reset** geeft de router 201, maar opent hij een nieuwe routersessie
  die niet naar Robin gaat. Het bericht komt nergens aan.
- **De routersessie langer openhouden** (`ESCALATION_MAIL_FOLLOWUP_SEC`, de
  poller zet dan door en sluit daarna) breekt de bevestigingsmail: Robin wijst
  het gesprek direct toe en stuurt ~9 s na de handover een automatisch bericht.
  Met de sessie open gaat dat als chatbericht in plaats van per mail. De
  bedankjes komen pas na 20–60 s. Daarom staat dit standaard op 0. Komt er
  binnen het venster een antwoord uit Robin, dan sluit de bridge de sessie
  meteen en logt hij `agent_reply.in_window`.

Vraagt een klant later in hetzelfde Zipchat-gesprek opnieuw om een collega, dan
hergebruikt de bridge de gesloten sessie, reset hij de routing en stuurt hij
alleen de nieuwe berichten. In Robin wordt dat een nieuw gesprek.

**Wanneer komt er een live chat? (CM-ticket CMCS-95786, getest 3 nov 2026.)** De
presence-check geeft alleen Online als HALO Livechat open is (nu dinsdag t/m
vrijdag 08:30-17:00, ingesteld in Robin) en er in die webshop iemand op Online
staat, of op service hours binnen de openingstijden. Die medewerker krijgt de chat
met pop-up, als de meldingen in zijn profiel en browser aan staan. Is niemand
beschikbaar, dan wijst Robin het gesprek aan de webshopeigenaar toe.

**Vervolgberichten (getest 2 nov 2026).** Zolang de regel Zipchat bridge → Robin
uit staat, geeft de router een bericht via onze eigen adapter na de handover niet
door aan Robin, ook al antwoordt hij 201. Via de adapter Web Conversations
(`5ff578d6-…`, `CM_FOLLOWUP_ADAPTER_ID`) komt het wel aan: in hetzelfde gesprek, en
een gearchiveerd gesprek gaat er weer door open, zoals bij HALO. Het chat-id en de
`conversationHostId` blijven gelijk, en antwoorden uit Robin komen gewoon bij de
bridge. Dit hangt aan een adapter die ook HALO gebruikte: controleer bij het
opzeggen van HALO of hij blijft bestaan.

Mislukt de handover, dan probeert de bridge het nog één keer. Lukt het dan nog
niet, dan maakt hij offline een Online-gesprek aan; bij live chat krijgt de
sessie de status error.

Op het dashboard staat dit onder **Bemensing** op Automatisch; daar kun je ook
altijd live chat of altijd e-mail vastzetten. Zonder Zipchat-gesprek-id kan er
geen live chat zijn (er is geen venster om het antwoord in te zetten); dan gaat
het altijd per e-mail.

Hieronder de offline-route:

```
Klant ──▶ Zipchat-widget ──▶ AI kan het niet aan
                              │
                              ▼  skill vraagt naam + e-mail
                        POST /api/zipchat/escalate
                              │
                              ▼  presence-check: offline
             Conversational Router (adapter "Zipchat bridge")
                              │  + mutationrequest met CustomerInfo
                              ▼
            Robin: chat in EXIT Toys Nederland
                              │
                 medewerker antwoordt in Robin
                              │
                              ▼
            Robin mailt het antwoord naar de klant
```

### Waarom niet als Online-gesprek

Van 20 tot 30 oktober 2026 werd een offline-doorzetting een Online-gesprek via
de route van Robins eigen widget (`src/lib/robin.ts`). In Robin ziet dat eruit
als het contactformulier, en de klantenservice wilde het zien zoals HALO het
aanleverde. Wat het Robin-datawarehouse liet zien (30 okt):

* HALO-overdrachten, online én offline, hebben kanaal **CXWebConversations**.
  Een offline-overdracht van HALO (`text_msc` met naam en e-mail) landde in
  EXIT Toys Nederland, een live chat in HALO Livechat.
* De doorzettingen van Zipchat via de router (31 aug – 20 okt) zagen er precies
  zo uit.
* Robin mailt een antwoord in zo'n gesprek zelf naar de klant. Klanten mailden
  terug op "Contact with EXIT Toys Nederland" terwijl de webhook van de bridge
  in die periode stuk was. De reden om op 20 oktober over te stappen (antwoorden
  kwamen niet aan) ging dus over het chatvenster, niet over de mail.

De bridge mailt een antwoord in e-mailmodus daarom niet zelf
(`agent_reply.via_robin` in het logboek). Automatische teamberichten
(`CM_SKIP_SENDERS`, standaard `WhatsApp`) zet hij ook bij live chat niet in het
venster.

### Terugval: Online-gesprek

Weigert de router de doorzetting of de handover, dan maakt de bridge alsnog
een Online-gesprek aan; met `ESCALATION_TARGET=robin` doet hij dat altijd. Hoe dat werkt:

* **Geen gedocumenteerde API.** De bridge doet wat Robins eigen widget doet
  (uitgezocht op 20 okt 2026): `POST /Conversation/Start/` met header `apikey`,
  daarna `AddAutoMessage` met de bevestiging, en een korte SignalR-verbinding
  (`selfServiceHub.connectClient`) die meteen weer sluit. Zonder dat laatste
  denkt Robin dat de klant nog op de site zit en zet hij het antwoord in de
  widget in plaats van in de mail. Ook zo mailt Robin het antwoord pas na
  ongeveer 10 minuten; dat is Robins eigen wachttijd.
* **Webshop per land** via de `Referrer`: Robin koppelt het begin van de URL aan
  een webshop. NL/BE → EXIT Toys Nederland, DE/AT → Duitsland, FR → France,
  ES/IT/PL → Spanje/Italië/Polen, DK/SE/UK/IE → International. De afzender van
  de antwoordmail staat per webshop in Robin.
* **De klant leest mee.** Robin citeert het eerste bericht onder elk antwoord.
  Daarom staat er alleen het gesprek in, geen samenvatting van de assistent.
* **Onderwerp** in de taal van het land (`questionSubject` in `src/lib/shops.ts`).

### Voor beide routes

* **Altijd tekst in Robin.** Geeft de assistent geen of een verkeerd
  gespreks-id mee, dan zoekt de bridge het gesprek op het e-mailadres dat de
  klant in de chat typte (recente gesprekken op die bot, `findConversationByEmail`).
  Pas als dat ook niets oplevert, gaat de samenvatting van de assistent mee, in
  de taal van de klant (zo vragen de skills het).
* **Alleen het eigen gesprek.** Een gesprek gaat pas mee als het opgegeven
  e-mailadres erin voorkomt (als lead of in een bericht, `belongsToEmail`).
  Anders zoekt de bridge op e-mailadres, net als bij een verkeerd id.
* **Termijn.** De bot belooft "binnen 4 werkdagen" (app setting
  `RESPONSE_TIME_TEXT`), net als de bevestiging die Robin stuurt. Pas je die in
  Robin aan, zet dan ook deze setting gelijk.
* De pollketting hieronder draait voor live-chatsessies.

### Pollketting en vangnet

* De pollketting wordt gestart door de gebeurtenis zelf: een escalatie
  (`/api/zipchat/escalate`) en een agentantwoord (`/api/cm/webhook`) trappen
  `/api/poll` af, en elk venster start het volgende zolang er sessies open zijn.
  De latency tijdens een gesprek blijft daarmee ~5 seconden.
* De cron (Logic App, elke 5 minuten) is alleen een **vangnet** voor het geval
  de ketting breekt door een deploy of een fout.
* Een tweede venster kan niet naast een lopende ketting starten: `/api/poll`
  neemt een lease (`bridge_settings.poll_lease`) en gaat anders meteen weg
  (`skipped: busy`). Nemen gebeurt in één statement, zodat twee aanvragen
  tegelijk hem niet allebei krijgen. De lease geldt 30 seconden en het venster
  verlengt hem elke 10 seconden, los van hoe lang een ronde duurt. Aan het eind
  geeft het venster hem vrij (alleen als hij nog van hem is) en pas dán start
  het zijn opvolger; die krijgt dus nooit `busy` van zijn voorganger. Crasht
  een venster, dan is de lease binnen 30 seconden verlopen en pakt de cron het
  op.
* Het dashboard ververst elke 15 seconden en stopt zodra het tabblad naar de
  achtergrond gaat.
* De zelfaanroep gaat naar `BRIDGE_PUBLIC_URL`: achter App Service begint
  `req.url` met `http://`, en een omleiding naar https zou de
  Authorization-header kwijtraken.

`POLL_SELF_CHAIN=false` zet de ketting uit en valt terug op alleen de cron —
verhoog dan de frequentie van de Logic App.

### Geen klantbericht kwijt

Zipchat is zelf de wachtrij: wat nog niet bij CM ligt, haalt de poller de
volgende ronde gewoon opnieuw op. Daarom schuift er pas iets op ná een
bevestigde aflevering, en alleen tot het bericht dat is afgeleverd.

* **Cursor op bericht-id** (`bridge_settings.forward_cursor:<sessie>`). Zipchat
  geeft `created_at` in hele seconden en `message_created_at_since` filtert
  inclusief (nagegaan op 13 oktober 2026); op tijd alleen vallen twee berichten
  uit dezelfde seconde weg. De id's lopen op, dus "id groter dan de cursor" is
  precies wat nieuw is. Bij de escalatie staat de cursor op het laatste bericht
  van het transcript, want dat zit al in het ticket.
* **`last_forwarded_at`** is de Zipchat-tijd van het laatst afgeleverde bericht,
  niet de klok van de bridge. Het is alleen nog de ondergrens voor het ophalen.
* **Mislukt een bericht** (time-out, 429, 5xx, 401/403), dan wacht alles erachter,
  zodat de volgorde bij CM klopt. Die sessie wordt opnieuw geprobeerd na 5 s,
  10 s, 20 s, … tot maximaal 5 minuten tussen pogingen.
* **Opgegeven** (`poll.dropped` in het logboek, met de tekst erbij) wordt een
  bericht alleen als CM het weigert (400, 413, 422) of als het na
  `POLL_IDLE_TIMEOUT_MIN` nog steeds niet gelukt is. Anders zou één onbezorgbaar
  bericht het gesprek erachter blijvend ophouden.
* Afleveren is *at-least-once*: geeft CM een time-out terwijl het bericht wél
  aankwam, dan gaat het een tweede keer. Liever dubbel dan kwijt.

## Aan de praat krijgen

```bash
npm install
cp .env.example .env.local   # vullen; leeg laten mag ook
npm run dev
```

Zonder credentials start de bridge in **mock-modus**: het dashboard en alle
testknoppen werken, maar er gaat niets echt naar CM of Zipchat. Dat kan zonder
geheimen alleen dankzij `BRIDGE_DEV_NO_AUTH=true` uit `.env.example`; zie
[Geheimen](#geheimen). Zodra
`ZIPCHAT_API_TOKEN` en `CM_PRODUCT_TOKEN` gevuld zijn, schakelt hij naar live.
Forceren kan met `BRIDGE_MOCK_MODE`.

Zonder `DATABASE_URL` gebruikt de bridge in-memory opslag. Dat is prima lokaal.
Wil je lokaal een echte database, zet dan `DATABASE_URL` op een eigen Postgres
(bijv. `postgresql://localhost:5432/zipchat`) en draai `npm run db:push`.

## Endpoints

| Endpoint | Wie roept aan | Doel |
|---|---|---|
| `POST /api/zipchat/escalate` | de Zipchat custom tool | escalatie starten |
| `POST /api/zipchat/marketing` | Zipchat-tool op de social-media-agent | samenwerkingsaanvraag mailen naar marketing |
| `POST /api/zipchat/verify` | skill "Bestelling opzoeken met e-mailcode" | e-mailcode sturen (`start`) en controleren (`check`) |
| `POST /api/zipchat/order` | dezelfde skill en de skills tracking, retour en klacht | tracking of serviceportaallink, na een goede e-mailcode of een kloppende combinatie van bestelnummer, postcode en huisnummer |
| `POST /api/cm/webhook` | de Conversational Router | agent-antwoord bezorgen |
| `POST /api/cm/handover` | de Conversational Router | handover-status bijwerken |
| `POST /api/cm/event` | de Conversational Router | router-events, sluit de sessie bij RouterSessionEnded |
| `GET /api/poll` | Logic App + pollketting | klantberichten doorsturen, dagelijkse opschoning |
| `GET /api/health` | dashboard | configuratie- en statuscheck |
| `GET /api/sessions` · `GET /api/events` | dashboard | data |
| `POST /api/test` | dashboard | testknoppen |
| `GET /api/panel/concept` · `GET /api/panel/concept/details` | Custom Panel in Agent Inbox | conceptantwoord (zie [Conceptantwoorden](#conceptantwoorden-in-agent-inbox)) |
| `GET /concept/{token}` | medewerker, via de link in het paneel | kopieerpagina, ondertekende link |
| `GET` · `POST /api/concept` | dashboard | instellingen en proef van de conceptantwoorden |

Beveiliging in twee lagen:

- **Machine-endpoints** (`/api/cm/*`, `/api/zipchat/*`, `/api/poll`, `/api/panel/*`) staan open
  voor het internet, maar verwachten een gedeeld geheim in een header:
  `X-Bridge-Secret` voor Zipchat, `X-Bridge-Token` voor CM (en `PANEL_SECRET` voor het
  Custom Panel), en `CRON_SECRET`
  (als `Authorization: Bearer`) voor de poller. Die geheimen verzin je zelf — je krijgt ze niet
  van CM of Zipchat; je genereert een willekeurige string en zet dezelfde waarde
  aan beide kanten neer.
- **Het dashboard en zijn data-endpoints** vragen een persoonlijke aanmelding
  via admin én toegang in de lijst (`src/middleware.ts`), want daar staan
  klantnamen, e-mailadressen en transcripten in. CM en Zipchat kunnen niet
  aanmelden, vandaar de uitzondering hierboven.

### Aanmelden en toegang

Sinds 20 oktober 2026; daarvoor één gedeeld Basic-auth-wachtwoord.

```
/  zonder sessie → /auth/login → admin.dashboard-exit.com/sso/zipchat/start
   → (aanmelden bij admin, via Marketing) → /auth/callback?ticket=…
   → ticket controleren, eenmalig, toegang? → sessiecookie (8 uur) → /
```

* **Wie erin mag:** de vaste accounts in de app setting `VASTE_TOEGANG`
  (Marketing-account-id's, kommagescheiden; nu Sven), plus wie in admin onder
  Gebruikers & toegang, kolom Zipchat, toegang kreeg. Dat laatste staat in
  `app_zipchat_bridge.toegang` met een log in `toegang_log` (migratie V169 in
  `dtg-data-platform`). De vaste lijst kan niemand vanuit een scherm weghalen;
  zo sluit niemand de laatste buiten.
* **Bij elk verzoek opnieuw gecontroleerd.** Trek je in admin iemands toegang
  in, dan is diens volgende verzoek al geweigerd, ook met een geldige cookie.
  Daarom draait de middleware in Node in plaats van de edge-runtime: hij leest
  de database.
* **Admin beheert, de bridge beslist.** Admin stuurt `toegang.lijst` en
  `toegang.zet` ondertekend naar `POST /platform/manage` (kop
  `X-DTG-Platform`, zie `src/lib/sso.ts`). De bridge toetst zelf of die
  persoon toegang heeft, weigert wijzigingen aan vaste accounts en weigert
  dat je je eigen toegang afneemt.
* **Eén geheim:** `ADMIN_SSO_SECRET` hier is `SSO_ZIPCHAT_SECRET` op admin
  (minstens 32 tekens). Het ondertekent het ticket, de beheeracties en de
  sessiecookie, elk met een eigen voorvoegsel, zodat het een het ander niet is.
  Roteren: op beide App Services tegelijk; iedereen moet daarna opnieuw
  aanmelden.
* **Afmelden** wist alleen de sessie van de bridge; de aanmelding bij admin
  blijft staan.

### Inloggen met Microsoft (overstap, december 2026)

Gedeelde regels: `dtg-data-platform`, `docs/entra-login-migratie.md`. Tot en met
16 december werken beide routes; per 17 december logt iedereen in met Microsoft.

* **Easy Auth** op `dtg-zipchat-cm-bridge-weu`, Entra-app *Zipchat Bridge Login*
  met "toewijzing vereist" en groep `Zipchat-Bridge-Access`. Tot 17-12 in modus
  `optioneel` (`python3 infra/entra/easyauth.py zipchat optioneel` in
  `dtg-data-platform`), daarna `verplicht`.
* **Identiteit** uit `X-MS-CLIENT-PRINCIPAL` (`src/lib/entra.ts`), en alleen als
  App Service `WEBSITE_AUTH_ENABLED=True` zet; anders is die kop te vervalsen
  en telt hij niet. Een geldige identiteit = toegang: de groep heeft Entra al
  gecontroleerd. `VASTE_TOEGANG` en de tabel `toegang` gelden alleen nog voor
  de oude route. Wie allebei heeft, telt als Entra-gebruiker.
* **Inlogpagina** `/auth/inloggen`: met Easy Auth aan gaat wie niet is aangemeld
  daarheen, met de knop **Inloggen met Microsoft**
  (`/.auth/login/aad?post_login_redirect_uri=…`) en de oude route via admin.
  Zonder Easy Auth gaat iedereen rechtstreeks naar `/auth/login`, zoals vroeger.
* **Afmelden** van een Entra-sessie gaat ook langs
  `/.auth/logout?post_logout_redirect_uri=/`.
* **Melding** bovenin voor wie via de oude route binnenkwam, en op de
  inlogpagina; wegklikbaar voor de sessie. Tot app setting `OUDE_LOGIN_TOT`
  (ISO-datum, standaard `2026-12-17`), en alleen met Easy Auth aan, want anders
  werkt de knop erin niet.
* **Einde oude route**: vanaf `OUDE_LOGIN_TOT`, 00:00 Nederlandse tijd, sturen
  `/auth/login` en `/auth/callback` door naar `/auth/inloggen` (alleen
  Microsoft) en telt een lopende oude sessie niet meer (`oldLoginOpen()`).
  Uitstellen = de app setting verzetten. Zonder Easy Auth blijft de route open.
* **Beheer van de toegangstabel** (`toegang.lijst`/`toegang.zet` uit admin):
  wie er via de oude route in mag (Marketing-id in `VASTE_TOEGANG` of de
  tabel), of wie op e-mailadres in app setting `BEHEERDERS_EMAIL` staat
  (kommagescheiden, hoofdletterongevoelig, standaard
  `sdijk@dutchtoysgroup.com`). Een Entra-identiteit alleen geeft geen
  beheerrecht. Roberts twee adressen tellen als één.
* **Geen "Bekijk als"**: de bridge heeft geen eigen rollen.

**Open houden als Easy Auth op `verplicht` gaat** (`open_paden` voor `zipchat`
in `infra/entra/dashboards.json`): `/api/cm/*` (CM-webhook, -event, -handover),
`/api/zipchat/*` (Zipchat-tools), `/api/poll` (Logic App en de pollketting,
die zichzelf aanroept), `/platform/*` (beheer vanuit admin, server-naar-server)
en de statische bestanden `/_next/*`, `/fonts/*`, `/favicon.ico`,
`/exit-logo.svg`. `/api/health` hoeft niet: dat voedt alleen het dashboard en
staat achter de aanmelding (App Service heeft geen health check ingesteld).

### Geheimen

Een ontbrekend geheim zet nooit iets open: het endpoint weigert dan elke
aanroep (401), het dashboard geeft 503.

* **Productie start niet** zonder `BRIDGE_SHARED_SECRET` en `CM_WEBHOOK_SECRET`
  (minstens 16 tekens, net als `CRON_SECRET` als die gezet is) en
  `ADMIN_SSO_SECRET` (minstens 32 tekens). `src/instrumentation.ts` controleert dat bij
  het opstarten en stopt het proces met de namen in de log (App Service → Log
  stream). Liever een bridge die niet opkomt dan een die zonder authenticatie
  draait.
* **Lokaal zonder geheimen** kan alleen met `BRIDGE_DEV_NO_AUTH=true` (staat in
  `.env.example`). In een productiebuild is `NODE_ENV` altijd `production` en
  telt die vlag niet.
* `CRON_SECRET` mag leeg blijven; `/api/poll` valt dan terug op
  `BRIDGE_SHARED_SECRET`.

De database draait in **West Europe** (centraal dataplatform): er staan
persoonsgegevens van EU-klanten in.

## Wat er aan de CM-kant moet gebeuren

Maak in de Conversational Router een **TwoWay-adapter** aan en vul het formulier zo:

| Veld | Waarde |
|---|---|
| Name | bijv. `Zipchat bridge` |
| **Is Bot** | **uit** — Zipchat is de bot en staat buiten de router; deze adapter is de kanaalkant |
| Message Endpoint › Url | `https://zipchat.dashboard-exit.com/api/cm/webhook` |
| Message Endpoint › Method | `POST` |
| Message Endpoint › Add header | naam `X-Bridge-Token`, waarde = je `CM_WEBHOOK_SECRET` |
| Hand Over Endpoint › Url | `https://zipchat.dashboard-exit.com/api/cm/handover` |
| Hand Over Endpoint › Body | de standaardwaarde laten staan |
| Hand Over Endpoint › Add header | dezelfde `X-Bridge-Token` |
| Event Endpoint › Url | `https://zipchat.dashboard-exit.com/api/cm/event?token=<CM_WEBHOOK_SECRET>` |

Na opslaan krijg je de adapter-URL in de vorm
`https://api.conversational.cm.com/conversational/twoway/v2/accounts/{technicalLinkId}/adapters/{adapterId}`.
Die twee id's vullen `CM_ACCOUNT_ID` en `CM_ADAPTER_ID`.

Verder nodig:

- in de router (Legacy) bij de regels van **Zipchat bridge**: **Robin →
  Zipchat bridge aan** (antwoorden terug naar de chat) en **Zipchat bridge →
  Robin uit**. Die laatste moet echt uit: anders krijgt Robin de berichten
  vóór de handover, en dan worden e-mailadres en webshop niet overgenomen
  (zie [Hoe het loopt](#hoe-het-loopt)). Na wijzigen opslaan;
- in dezelfde regelset ("Web conversation <> HALO") **Web Conversations →
  HALO Webconversation uit** (sinds 30 nov 2026). De vervolgberichten na een
  live chat gaan via de adapter Web Conversations (`CM_FOLLOWUP_ADAPTER_ID`).
  Met deze regel aan kreeg HALO ze ook en beantwoordde hij ze op de
  achtergrond: zo'n tien losse HALO-gesprekken per maand (kanaal
  CXWebConversations, `client_id: zipchat:…`), terwijl HALO nergens live
  staat. De klant zag die antwoorden niet. Komen vervolgberichten na het
  uitzetten niet meer in Robin aan, zet de regel dan terug;
- een routingregel die naar **Agent Inbox** gaat; het `stateNameId` daarvan
  invullen als `CM_AGENT_STATE_NAME_ID`;
- een **product token** met recht `ConversationalRouter.RouterSession_Update`.
  Te vinden in het CM-platform: profielicoon rechtsboven → **Channels** →
  **Gateway** in het linkermenu. Let op: dit is *niet* hetzelfde als de
  producttokens in HALO — die zijn HALO-scoped, en "MSC Voice" is voor
  voice-handovers, niet voor tekstrouting.

De TwoWay-adapter weigert onbevoegde calls met een kale `401` zonder
`WWW-Authenticate`-header, dus zonder dit token komt er niets door.

### Waarom het Event Endpoint zijn geheim in de URL heeft

Het Message- en Hand Over Endpoint hebben in CM een *Headers*-sectie; het Event
Endpoint niet. Daar is de URL de enige plek waar een geheim kwijt kan, dus
accepteert de bridge op alle CM-endpoints ook een `?token=`-parameter. De
header blijft de voorkeur en wordt als eerste gecontroleerd.

Het geheim komt zo wel in de request-logs van de App Service terecht. Dat is hier
aanvaardbaar: wie die logs kan lezen, kan ook de environment variables lezen.

### Over de body van het Hand Over Endpoint

CM vult die body met placeholders:

```json
{"chatId":"{{$chatId}}","sessionId":"{{$sessionId}}","accountId":"{{$accountId}}",
 "channel":"{{$channel}}","conversationHostId":"{{$conversationHostId}}",
 "conversationClientId":"{{$conversationClientId}}","context":{{$context}}}
```

Let op: daar zit **geen event-type in**. De bridge kan dus niet uit de body zelf
afleiden of er een medewerker is toegewezen of dat de handover juist mislukte;
hij kijkt in `context` en valt anders terug op de neutrale status `handover`.

De volledige payload gaat het logboek in. Bekijk bij de eerste echte handover
wat er in `context` zit — staat daar iets bruikbaars in, dan scherpen we de
herkenning in `isAssigned()` daarop aan.

Een lege placeholder levert ongeldige JSON op (`"context":}`). De bridge
repareert dat en logt anders de ruwe body, in plaats van een 400 terug te geven
waar je niets aan hebt.

### Controleren of CM antwoorden aflevert

Staat in het dashboard "Laatste CM-webhook" op "Geen" terwijl medewerkers in
Robin wel in de chat antwoorden, dan komen die antwoorden niet bij de bridge
en dus ook niet bij de klant. Robin toont ze toch als verzonden. Zo ging het
van 21 september tot 20 oktober 2026: bij de verhuizing naar Azure bleven de
endpoints van de adapter op het oude Vercel-adres staan, dat 404 gaf. Zet na
elke verhuizing of rotatie van `CM_WEBHOOK_SECRET` de drie endpoints hierboven
opnieuw, en kijk daarna of er een `webhook.received` in het logboek verschijnt.

Een antwoord in een gesprek in **e-mailmodus** komt hier ook binnen, maar dat
mailt Robin zelf; de bridge legt het alleen vast (`agent_reply.via_robin`).

### Over het Hand Over Endpoint

CM meldt hier wanneer een gesprek naar een medewerker gaat. De bridge werkt
daarmee de sessie bij en toont de naam van de medewerker in het dashboard.

De bridge zegt standaard **niet** tegen de klant dat er is doorverbonden. Dat is
bewust: een "je bent verbonden"-melding bij een handover die vervolgens niemand
oppakt, is erger dan geen melding. Zet `CM_HANDOVER_NOTIFY_CUSTOMER=true` pas
als je zeker weet dat er altijd iemand oppakt — dan meldt de bridge het
uitsluitend bij een bevestigde toewijzing, nooit bij `noAgentAvailable` of een
wachtrij.

## Wat er aan de Zipchat-kant moet gebeuren

Er is één Zipchat-bot per land, allemaal op dezelfde bridge en dezelfde
CM-adapter. Bovenaan elk ticket staat `Land: DE (exittoys.de)`, zodat in de
gedeelde inbox te zien is wie het oppakt; het dashboard heeft een kolom Land.

| Chat | Webshop | Taal skills | Beheer |
|---|---|---|---|
| `20749` | exittoys.fr | NL-instructies, FR-trefwoorden | met de hand (het origineel) |
| `21984` | exittoys.nl | nl | sync; klantenservice-skills alleen in de websitechat (`chat`), Instagram houdt de influencertool |
| `22036` | exittoys.be | nl | sync |
| `22057` · `22059` | exittoys.dk · .se | da · sv | sync |
| `22062` · `22063` | exittoys.co.uk · .ie | en | sync |
| `22064` | exittoys.pl | pl | sync |
| `22066` · `22067` | exittoys.de · .at | de | sync |
| `22422` · `22421` | exittoys.es · .it | es · it | sync; op 4 nov 2026 opnieuw aangemaakt (vervangen `22060` · `22061`) |

**Skills en promptregels komen uit de repo.** Per taal staan de vijf
klantenservice-skills (doorzetten, verificatie, tracking, retour, klacht) en de
promptregels in `zipchat-tool/skills/<taal>/`; per bot staan land, taal,
webshop-URL, contactadres en postcodeformaat in `zipchat-tool/bots.json`. Het
script zet ze op Zipchat:

```bash
node scripts/zipchat-sync.mjs            # proefdraai: laat zien wat er verandert
node scripts/zipchat-sync.mjs --apply    # doorvoeren (--only 22066 voor één bot)
```

Env: `ZIPCHAT_API_TOKEN`, en voor het aanmaken van ontbrekende variabelen
`MSC_BRIDGE_SECRET` (= `BRIDGE_SHARED_SECRET`). De order-API-sleutels staan alleen
op de bridge; de skills hebben ze niet meer nodig.
Zipchat geeft variabelen nooit terug; een bestaande variabele krijgt alleen een
nieuwe waarde met `--set-variables`. Een wijziging in het dashboard aan een
beheerde skill of aan het blok tussen de `EXIT-regels`-markers in de prompt
wordt bij de volgende sync overschreven: pas de bron aan. De eigen tekst van een
bot boven dat blok blijft van het dashboard.

**Een nieuwe landenbot inrichten.** Zipchat geeft een nieuwe bot sinds 28 oktober
2026 een eigen naam ("EXIT Toys AI") en gegenereerde regels, maar geen skills of
variabelen. Zo gaat hij gelijk lopen met de andere:

1. Zet de bot in `zipchat-tool/bots.json`, met het nieuwe chat-id en in `intro`
   de eigen tekst boven het beheerde blok (wat EXIT Toys is, en de schrijfstijl
   in de taal van het land). `intro` telt alleen zolang de bot nog geen eigen
   tekst heeft.
2. Draai de sync met `--only <chat_id>`, met `MSC_BRIDGE_SECRET` als de echte
   waarde van `BRIDGE_SHARED_SECRET` op de bridge. Variabelen krijgen de waarde
   uit de env, dus nooit met een dummywaarde. De sync maakt de variabelen en
   skills aan, zet het blok in de prompt en zet de gegenereerde regels uit; die
   blijven uitgeschakeld in het dashboard staan.
3. Controleer of `ZIPCHAT_SENDER_ID` lid is van de bot (zie onder).
4. Naam, afbeelding, kleuren, CSS en pop-up kunnen niet via de API: die regel je
   in het dashboard. De waarden staan in `zipchat-tool/widget-instellingen.md`,
   de afbeelding in `zipchat-tool/tobi-avatar.jpg`.
5. Zet het widget-token van de nieuwe bot in de variabele `zipchat` op de webshop.
   Zonder dat verschijnt de chat daar niet.

De bridge hoeft niet aangepast te worden: `src/lib/shops.ts` haalt de bots elk
kwartier op uit `GET /chats`, en het land volgt uit het domein. Alleen een land
dat nog niet in `SERVICE` en `QUESTION` staat, moet daar worden toegevoegd.

Wat je moet weten over de skills:

* De doorzet-skill stuurt `chat_id` vast mee. Daarmee haalt de bridge het
  gesprek bij de juiste bot op en komt het antwoord van de medewerker in het
  juiste chatvenster. Zonder `chat_id` valt de bridge terug op
  `ZIPCHAT_CHAT_ID` (FR).
* De samenvatting voor het ticket is altijd Nederlands; het gesprek zelf gaat in
  de taal van de klant mee.
* `NAAM NIET OPGEGEVEN` blijft in elke taal Nederlands: de bridge herkent alleen
  die tekst als bewust ontbrekende naam.
* Kanalen voor een skill: `chat` is de websitechat (niet `web`, dat weigert de
  API), verder `instagram` of `all channels`.

`ZIPCHAT_SENDER_ID` (`31118`, "EXIT Toys Klantenservice") is de
Zipchat-gebruiker waaronder MSC-antwoorden in de widget verschijnen. Die moet lid
zijn van elke bot, anders kan de bridge het gesprek niet overnemen. Controleren:

```bash
curl -s "https://app.zipchat.ai/api/integrations/backend_api/v1/chats/<chat_id>/users" \
  -H "Authorization: Bearer $ZIPCHAT_API_TOKEN"
```

## Bestellingen met een e-mailcode

Sinds 29 oktober 2026, zoals HALO het deed: bij een vraag over een bestelling
(tracking, retour, klacht) vraagt de bot alleen het e-mailadres. De bridge
mailt een code van 6 cijfers; typt de klant die goed over, dan krijgt de bot
de bestellingen op dat adres en kiest de klant om welke het gaat.

**Terugval zonder e-mailadres** (sinds 1 november 2026): bestelnummer, postcode
en huisnummer zijn samen genoeg voor tracking of de serviceportaallink. De bot
gebruikt deze route als de klant zijn e-mailadres niet weet of niet wil geven,
geen code krijgt, er geen bestellingen op het adres staan, of de klant de drie
gegevens al gaf.

Ook hier controleert de bridge, niet de bot. De skills roepen alleen
`POST /api/zipchat/order {ordernumber, zip, housenumber, info}` aan en hebben geen
order-API-sleutels meer. De bridge vraagt eerst de bestelling op en haalt pas
tracking of de portaallink op als `orders[].number` overeenkomt met het gevraagde
nummer; de bot krijgt alleen die ene bestelling terug.

**Pogingenlimiet** (`src/lib/verify.ts`): postcode en huisnummer zijn te raden,
dus hoogstens 5 pogingen per 24 uur per bestelnummer én per adres, ook bij
gelijktijdige gokken (compare-and-set). Daarna telt ook de goede combinatie niet
meer en biedt de bot de e-mailcode of doorverbinden aan. Schrijfwijze omzeilt het
niet (`1234 AB` = `1234ab`). Een goede combinatie zet beide tellers terug, en een
storing bij de order-API telt niet mee. Iemand die een bestelnummer kent, kan het
zoeken daarop dus een dag blokkeren; de e-mailcode blijft dan werken.

`halo.json` is kieskeurig; `src/lib/exitOrders.ts` vangt dit op:

* `conversationid` moet gevuld zijn; zonder (of leeg) komt er een lege body.
  Elke niet-lege waarde werkt. Weet de bot het id niet, dan stuurt de bridge
  `onbekend`.
* `email=` moet in de URL staan, leeg mag; ontbreekt de sleutel, dan komt `{}`
  terug. De waarde telt niet mee: postcode, huisnummer en bestelnummer moeten
  kloppen, een fout e-mailadres maakt niet uit.
* Niets gevonden is een lege body, `{}` of `{"orders":[]}`.
* `orderid=…&agent=retour|klacht` geeft de portaallink op alleen het nummer.
  Roep `portalLink` dus nooit aan zonder eerst de bestelling te controleren.

FR (`20749`) staat buiten de sync maar gebruikt dezelfde route: de tools 623, 624
en 625 roepen `/api/zipchat/order` aan met `EXIT_BRIDGE_URL` en
`MSC_BRIDGE_SECRET`. De bronteksten daarvan zijn
`zipchat-tool/bestelling-tracking.md`, `retour-aanvragen.md`, `klacht-melden.md`
en `master-prompt-fr.md`; een wijziging daarin PATCH je apart via de Backend API.

Eerst de bridge deployen, dan pas de skills syncen: de oude bridge kent de velden
`ordernumber`, `zip` en `housenumber` niet en weigert de aanroep van de nieuwe
skills. De tests draaien met `npm test`, tegen een nep-`halo.json` die de
eigenaardigheden hierboven nadoet.

```
klant: "waar is mijn pakket?"  →  bot vraagt e-mailadres
POST /api/zipchat/verify {action:start}  →  mail vanuit noreply@exittoys.com
klant typt code  →  POST /api/zipchat/verify {action:check}
                    →  bestellingen op dat adres; adres + code blijven 1 uur geldig
klant kiest bestelling  →  POST /api/zipchat/order {email, code, order_id, info}
                    →  tracking of serviceportaallink
```

* **De bridge controleert, niet de bot.** Bij HALO zat de controle in de flow;
  in Zipchat kan de bot alleen curl draaien en zou hij een stap kunnen
  overslaan. Daarom roept de bridge de order-API's aan (`src/lib/exitOrders.ts`)
  en geeft hij bestellingen pas na een goede code. `/order` weigert elk
  ordernummer dat niet in de lijst van het bevestigde adres staat.
* **Eén code per gesprek.** Na een goede code blijft die code met het adres een
  uur het bewijs (elk gebruik verlengt het uur); `/order` krijgt e-mail + code.
  Tot 30 oktober was dat een token uit het `check`-antwoord, maar Zipchat geeft
  toolantwoorden niet mee naar de volgende beurt: zodra de klant een bestelling
  koos, was het token weg en mailde de bot een nieuwe code (feedback Laura,
  30 okt). Adres en code staan wél in het gesprek, want de klant typte ze.
  Vraagt de bot toch een nieuwe code voor een adres dat nog bevestigd is, dan
  stuurt de bridge niets (`verify.already_verified`) en zegt hij de bot de
  code uit het gesprek te gebruiken.
* **Grenzen** (`src/lib/verify.ts`): code 10 minuten geldig, 5 pogingen (ook
  bij gelijktijdige gokken: de teller gaat met compare-and-set; ook na de
  bevestiging, dan vervalt de code), hoogstens 3 codes per adres per uur en
  niet vaker dan elke 30 seconden. Een mislukte verzending telt niet mee.
* **Opslag** in `bridge_settings`, zonder migratie: `otp:<e-mail>` (gehashte
  code, lopend of bevestigd), `otprate:<e-mail>` en `ordertry:<hash>` (pogingen
  op de terugvalroute, gehasht zodat er geen adressen in staan). De dagelijkse
  opschoning haalt ze na een dag weg.
* **De mail** (`src/lib/verifyMail.ts`) staat in de huisstijl en in de taal
  van de webshop van de bot (9 talen). Het logo gaat als inline bijlage mee,
  zodat het er ook staat als de mailclient afbeeldingen blokkeert.
* **Verzenden** gaat met een eigen Entra-app, "Zipchat noreply" (client-id
  `48a88d19-…`), los van die van het dataplatform. Die heeft geen tenant-brede
  Mail.Send; via Exchange RBAC for Applications mag hij alléén vanuit
  `noreply@exittoys.com` versturen. Klanten zien "EXIT Toys" als afzender.
  Het geheim is 24 maanden geldig (tot oktober 2028); zet het nieuwe in
  `VERIFY_GRAPH_CLIENT_SECRET`.
* **App settings:** `VERIFY_GRAPH_TENANT_ID`, `VERIFY_GRAPH_CLIENT_ID`,
  `VERIFY_GRAPH_CLIENT_SECRET`, `EXIT_ORDER_API_AUTH`, `EXIT_TRACKING_API_AUTH`
  (de `dicode …`-headers uit HALO-tools 16 en 26).
* **Logboek:** `verify.code_sent`, `verify.mail_failed`, `verify.failed`,
  `verify.ok`, `verify.already_verified`, `verify.order_refused`,
  `verify.rate_limited`, en voor de terugvalroute `verify.address_ok`,
  `verify.address_refused` en `verify.address_locked`. E-mailadressen staan er
  afgekort in (`s***@domein`), postcode en huisnummer helemaal niet.
* **Skill:** `zipchat-tool/skills/<taal>/verificatie.md`, via het sync-script
  op alle landenbots, met de variabelen `EXIT_BRIDGE_URL` (`…/api/zipchat`) en
  `MSC_BRIDGE_SECRET`. De tracking-, retour- en klachtskills zijn de terugval en
  gebruiken dezelfde twee variabelen.

## Conceptantwoorden in Agent Inbox

Sinds 15 december 2026. Naast het bestelpaneel staat in Agent Inbox een
**Custom Panel "Conceptantwoord"**: een concept voor het laatste bericht van de
klant, geschreven door Claude (Anthropic), in de taal van de klant. Er wordt
niets verstuurd. De medewerker klikt op het item, kiest *Open met
kopieerknop*, past het concept aan en kopieert het naar Agent Inbox.

Zo werkt het (`src/lib/concept.ts`):

1. Agent Inbox roept bij het openen van een gesprek de lijst-URL aan met het
   e-mailadres van de klant (`$EmailAddress`). Een gesprek-id geeft het Custom
   Panel niet mee.
2. De bridge haalt de gesprekken van dat adres op via de API van Agent Inbox
   (`POST https://api.robinhq.com/conversations`, `src/lib/robinApi.ts`) en
   neemt het open gesprek met het recentste bericht; is er geen open gesprek,
   het recentste. Heeft de klant twee open gesprekken, dan kan het concept dus
   over het andere gaan. Het onderwerp staat erbij.
3. Is het laatste bericht (interne notities tellen niet) van de klant, dan
   schrijft Claude een concept. Is het van EXIT Toys, dan blijft het paneel
   leeg.
4. Het paneel wacht `CONCEPT_WAIT_MS` (standaard 6 s). Duurt het langer, dan
   staat er "wordt geschreven" en maakt de bridge het op de achtergrond af;
   bij de volgende keer openen staat het er.

Concepten staan alleen in het geheugen van de App Service, 24 uur, per gesprek
en laatste bericht. Na een herstart worden ze opnieuw geschreven; er gaat
niets in de database. Het id van het paneelitem en de kopieerlink zijn een
ondertekend token (e-mailadres en gesprek, 24 uur geldig): de kopieerpagina
werkt zonder aanmelding op het dashboard, en niemand kan zelf een link voor
een ander adres maken.

Wat Claude meekrijgt: webshop, onderwerp, kanaal, gekoppelde bestelnummers en
de laatste 20 berichten, met interne notities als context (die citeert hij
niet). Hij verzint geen orderstatus, levertijden of vergoedingen; wat de
medewerker moet opzoeken, staat als `[plaatshouder]` in het concept. Model:
`ANTHROPIC_MODEL`, standaard `claude-opus-5-5`, met de server-side fallback van
Anthropic voor het geval het model weigert.

**Instellen** (in het dashboard onder *Conceptantwoorden › In Agent Inbox* staan
de URL's en wat er nog ontbreekt):

| App setting | Wat |
|---|---|
| `ANTHROPIC_API_KEY` | API-sleutel van Anthropic |
| `ROBIN_API_KEY` · `ROBIN_API_SECRET` | API key en secret van een Dynamische API in Agent Inbox (Instellingen › Integraties › Dynamische API's; endpoints en headers leeg laten); Basic auth, werkt sinds 15 december 2026 |
| `PANEL_SECRET` | zelf verzonnen; valt terug op `CM_WEBHOOK_SECRET` |
| `ANTHROPIC_MODEL` · `CONCEPT_WAIT_MS` · `ROBIN_API_BASE_URL` | optioneel |

In Agent Inbox: Instellingen › Integraties › Custom panel › Toevoegen. In ons
account staat die optie niet (alleen *Dynamische API's* en *SMTP Servers*):
CM-support moet hem aanzetten. Tot die tijd maak je een concept op het
dashboard, onder *Conceptantwoorden*, met het e-mailadres van de klant.

| Veld | Waarde |
|---|---|
| Naam | Conceptantwoord |
| Lijst-URL | `https://zipchat.dashboard-exit.com/api/panel/concept?email=$EmailAddress` |
| Details-URL | `https://zipchat.dashboard-exit.com/api/panel/concept/details?id=$id` |
| Header | `X-Bridge-Token` = de waarde van `PANEL_SECRET` |
| Webshops | waar het paneel moet verschijnen |

Het paneelformaat komt uit
[de documentatie van CM](https://developers.cm.com/mobile-service-cloud/docs/custom-panel):
lijst `{ data: [{ id, ... }] }`, details `{ data: [{ display_as: "details", data }] }`.
Tekst gaat ge-escapet het paneel in; regeleinden als `<br>`.

Wat de API van Agent Inbox wel en niet kan (getest 15 december 2026):

- Zoeken op `emailAddress` werkt en geeft de gesprekken met alle berichten.
  Waarden: `state` `Archived`/`Open`/…, `sender.type` `Relation` (klant),
  `User` of `ExternalCollaborationUser`, `scope` `External`/`Internal`, tijden
  zonder tijdzone.
- Zonder zoekveld komen de gesprekken van **oud naar nieuw** (2018 eerst), 20
  per keer, en een grote `skip` geeft een 500. Een lijst van alle open
  gesprekken (een werklijst zonder e-mailadres) kan dus niet via deze API.

## Samenwerkingsaanvragen naar marketing

De social-media-agent (Zipchat-chat `21984`, exittoys.nl, o.a. Instagram) zet
influencer-, samenwerkings-, pers- en sponsoraanvragen door met de tool in
[`zipchat-tool/influencer-doorzetten.md`](zipchat-tool/influencer-doorzetten.md).
De masterprompt van die agent staat in
[`zipchat-tool/master-prompt-social-nl.md`](zipchat-tool/master-prompt-social-nl.md).

Dit gaat bewust **niet** via CM of Robin: dat is de klantenservice. De tool roept
`POST /api/zipchat/marketing` aan, en de bridge:

1. controleert naam en e-mailadres (zelfde regels als bij de escalatie);
2. haalt het gesprek op bij Zipchat, zodat marketing leest wat de persoon zelf schreef;
3. mailt alles naar `MARKETING_EMAIL_TO` (standaard `marketing@dutchtoysgroup.com`),
   met reply-to op het adres van de persoon, zodat "Beantwoorden" meteen goed gaat.

De AI blijft in het gesprek; er wordt niets gepauzeerd en er komt geen sessie in
het dashboard, alleen events (`marketing.*`) in het logboek.

Verzending loopt via Microsoft Graph, met dezelfde app-registratie als het
dataplatform-dashboard ("Marketing Dashboard"), vanuit de mailbox in
`MS_GRAPH_SENDER`. Die app heeft in Entra géén Graph-rollen; het verzendrecht is
in Exchange alleen voor **marketing@** toegekend. Een andere afzender (getest:
`automation@`) geeft `403 ErrorAccessDenied`. De vier `MS_GRAPH_*`-waarden staan als platte app settings op
zowel `dtg-data-platform-dashboard-weu` als deze App Service: **roteer je het
client secret, werk het dan op beide plekken bij.**

Op de Zipchat-kant heeft de tool twee variabelen: `MARKETING_BRIDGE_URL`
(`https://<deploy>/api/zipchat/marketing`) en `MARKETING_BRIDGE_SECRET` (dezelfde
waarde als `BRIDGE_SHARED_SECRET`).

## Tegen de live router uitgezocht

Deze punten stonden eerst als aanname in de code. Ze zijn nu getest tegen de
echte adapter; de code doet wat hieronder staat.

| Aanname | Werkelijkheid |
|---|---|
| `$type: "Text"` | **Fout.** Moet `"text"` zijn, kleine letters. `"Text"` geeft HTTP 400: CM's deserializer kan `MessageBase` niet instantiëren. |
| kanaal `"Custom"` | **Bestaat niet.** De router accepteert een vaste lijst; een eigen webchat is **`CXWebConversations`**. |
| wij bepalen `chat.id` | **Nee.** Het veld moet gevuld zijn, maar CM negeert de waarde en leidt zijn eigen id af uit `conversationClientId`. Dat id staat in het 201-antwoord en is leidend voor alle callbacks — de bridge legt het vast. |
| `LogicalAccountId` == technicalLinkId | **Onbekend.** Routing control geeft `403` met dit producttoken; zie hieronder. |

Een geslaagde verzending geeft `201` met:

```json
{"chat":{"id":"55818476-…","channel":"CXWebConversations", …},
 "message":"Message(s) accepted"}
```

### Routing control is optioneel en staat nu uit

`PUT …/session/state` geeft `403 Forbidden`: het producttoken uit Channels →
Gateway mist het recht `ConversationalRouter.RouterSession_Update`.

Dat blokkeert niets. De bridge post het transcript naar de adapter en de
routingregels van de router bepalen waar het gesprek landt. Je hebt dit recht
alleen nodig als je de handover expliciet wilt forceren of skill-based wilt
routeren — vraag CM-support er dan om en vul daarna
`CM_AGENT_STATE_NAME_ID` in.

## Bekende beperking

Zipchat biedt geen endpoint om een binnenkomend bericht dóór de AI te laten
beantwoorden. Daarom kan e-mail die bij CM binnenkomt niet door Zipchat worden
afgehandeld. Wil je AI op e-mail, gebruik dan Zipchat's eigen e-mailkanaal als
voordeur; de escalatie hierboven werkt daar identiek.
