# Hoekje kantoor – dashboard

Eigen Windows-app (Electron) voor de administratie van Café Cafetaria 't Hoekje, Lemelerveld.
Eigenaar: Jasmijn (boddie91). Alle tekst in de interface is Nederlands.
Doel: **zo min mogelijk nadenkwerk** – bij elke wijziging eerst vragen: "bespaart dit haar een beslissing of een handeling?"

Ontwerp (alle schermen, ook wat nog gebouwd moet worden): https://claude.ai/artifact/VzyrRov3dZbHtcycw8pg9M

## Bestanden

| Map / bestand | Wat |
|---|---|
| `app/main.js` | Hoofdproces: venster, sessie, logboek, automatisch bijwerken vanaf GitHub. |
| `app/preload.js` | Brug naar het dashboard (alleen voor bijwerken en versie). |
| `app/index.html`, `app/app.js`, `app/style.css` | Het dashboard zelf (geen framework, geen build-stap). |
| `app/icon.ico` | Pictogram. |
| `app/package.json` | Naam en **versienummer** (verhoog bij elke wijziging). |
| `installeren/Installeren.cmd` + `installeren.ps1` | Eenmalige installatie op een pc: downloadt Electron en deze repo, zet de app in `%LOCALAPPDATA%\HoekjeKantoor\app`, maakt de snelkoppeling op het bureaublad. |

## Hoe bijwerken werkt
- De app vergelijkt bij het opstarten (en elke 3 uur) de bestanden in `app/` op `main` met de eigen bestanden
  (Git-controlegetallen via de GitHub-API). Gewijzigde bestanden worden gedownload, gecontroleerd en vervangen;
  bovenin verschijnt "Opnieuw starten". Een push naar `main` is dus genoeg om de app bij te werken.
- Alleen bestanden direct in `app/` (geen submappen). Een nieuw bestand in `app/` komt ook vanzelf mee.
- Opnieuw installeren is alleen nodig voor een andere Electron-versie (`$electronVersie` in `installeren.ps1`).
- `.gitattributes` zet regeleinde-conversie uit, zodat de controlegetallen kloppen.

## Techniek
- Electron 38 (Chromium). Websites draaien in `<webview>` met partitie `persist:hoekje`, zodat aanmeldingen bewaard blijven.
- User-agent = standaard Chrome zonder "Electron" (anders blijven inlogpagina's van Microsoft en Exact hangen).
- Meldingen van websites worden geweigerd (permission handler).
- Snelheid: websites op het overzicht laden na elkaar (Exact links direct, Outlook na 2,5 s, Grootboek na 6 s, Exact rechts pas als gesplitst scherm aan staat).
  "Groot openen" en de zijbalkknoppen Outlook/Grootboek/Exact vergroten het vak op het overzicht (`.grid[data-focus]`) in plaats van een tweede kopie te laden. Elke `<webview>` is een eigen proces: wees zuinig.
- Instellingen in `localStorage` (`hoekje-kantoor-instellingen`). Later naar Supabase (zelfde project als de Grootboek Sorteerder, `hh_*`-tabellen niet aanraken).
- Logboek: `%LOCALAPPDATA%\HoekjeKantoor\app-log.txt` (navigaties zonder zoekgedeelte, fouten, updates). Geen wachtwoorden of tokens loggen.
- Kleuren: donker `#18202B`, blauw `#2456C8`, groen `#3D6B5C`, rood `#B34D4D`, achtergrond `#EEF1F5`, randen `#D8DEE6`.

## Werken aan de app (voor Claude)
1. Eerst `git pull`: er kan in een andere chat iets veranderd zijn.
2. Wijzig de bestanden in `app/`, verhoog `version` in `app/package.json`, controleer met `node --check`.
3. Commit en push naar `main`. De app haalt het zelf op; de gebruiker klikt alleen op "Opnieuw starten".
4. Vanuit de sandbox is de app nooit echt gestart: wees eerlijk over wat getest is en vraag de gebruiker om te testen.
   Bij problemen: vraag toegang tot `%LOCALAPPDATA%\HoekjeKantoor` en lees `app-log.txt`.

## Gebouwd (v0.7)
Zijbalk, Exact Online met gesplitst scherm, Outlook, Grootboek Sorteerder (https://boddie91.github.io/grootboek-sorteerder/),
rekenmachine, Radio 2/focus-muziek, website-tabbladen (Rabobank, Mijn KPN, Exact, Dropbox, Kassa), instellingenpagina,
versleepbare tegelbreedtes, automatisch bijwerken.

**Betalen (v0.5, `app/betalen.js`)**: factuur-pdf's slepen/kiezen of uit "Nieuw in Downloads" (laatste 30 dagen) →
tekst lezen in het hoofdproces met pdf.js (`pdf.min.mjs` + `pdf.worker.min.mjs`, legacy build 6.2.108, Apache-2.0, zie `LICENSE-pdfjs.txt`;
in Node is een eenvoudige `DOMMatrix`-vervanger nodig) → leverancier, IBAN (mod-97), bedrag, factuurnummer, factuur-/vervaldatum,
termijn, betalingskenmerk en incasso herkennen → uitvoerdatum per factuur (uiterste datum, of factuurdatum + termijn,
of standaardtermijn; N werkdagen eerder; weekend/TARGET-feestdagen overgeslagen) → pain.001.001.03 met één `PmtInf` per
uitvoerdatum, opgeslagen in Downloads; als bestand naar Rabobank te slepen (`startDrag`).
Veiligheid: een rekeningnummer dat niet bekend is (eerder betaald of uit een ingelezen Rabobank-CSV) wordt nooit vanzelf
aangevinkt; facturen die al in een eerder betaalbestand zaten worden gemarkeerd. Eigen rekening (naam, IBAN, BIC) staat
alleen lokaal in de instellingen, **nooit in deze openbare repo**. Gegevens: `localStorage` `hoekje-kantoor-betalen`.
"Bekijken" (v0.12) toont de factuur rechts in het vak van Rabobank (`<webview>` met partitie `persist:factuur` (een niet-bewaarde partitie geeft een leeg vak: de pdf-viewer start daar niet) en de ingebouwde pdf-viewer,
adres via `pdf-url`); Rabobank blijft verborgen open. "Terug naar Rabobank" of "Rabobank ernaast" zet het terug.

**Boeking voor Exact (v0.13, `app/exact.js`)**: het dashboard leest elke 1,5 s `window.grootboekResultaat()` uit de Grootboek Sorteerder
(leverancier, factuurnummer, -datum, netto totaal, subtotalen per grootboek + BTW-code). Bij een wijziging maakt het hoofdproces een pdf
(pdf-lib) in `%LOCALAPPDATA%\HoekjeKantoor\Boekingen voor Exact` (alleen de
laatste boeking). Bovenin het vak van de Sorteerder verschijnen een sleepbare knop (Pdf; `startDrag`). Omschrijving = leverancier +
factuurnummer, referentie = factuurnummer. Exact accepteert geen Excel (v0.15 verwijderd) en vult vanuit de pdf niets automatisch in; de pdf is alleen een bijlage/overzicht.

**Inloggegevens onthouden (v0.14, `app/inloggen-preload.js`)**: elke `<webview>` (en pop-up) krijgt via `will-attach-webview` een preload
die op https-sites inlogformulieren invult (niet zelf inlogt) en na inloggen gebruikersnaam + wachtwoord naar het hoofdproces stuurt.
Het dashboard vraagt bovenaan "Wachtwoord opslaan?" (Opslaan / Niet nu / Nooit voor deze site). Opslag: `inloggegevens.bin` in
`%LOCALAPPDATA%\HoekjeKantoor`, versleuteld met `safeStorage` (zonder versleuteling niets bewaren). De site komt altijd uit
`senderFrame.origin`, nooit uit het bericht; het dashboard zelf krijgt alleen sites en gebruikersnamen (lijst bij Instellingen › Gegevens).
Wachtwoorden nooit loggen, nooit naar Dropbox of Supabase.

**Exact-scherm meten (v0.16, `app/exact-meten.js`)**: voorbereiding op het zelf invullen van een inkoopboeking in Exact.
Instellingen › "Exact-scherm meten" legt van elke Exact-`<webview>` in alle frames (`mainFrame.framesInSubtree`) de zichtbare velden
(id, name, label, kolomkop, plek) en knoppen vast, zonder ingevulde waarden, als JSON in Dropbox › Hoekje kantoor › Diagnose (anders Downloads).

**Invullen in Exact (v0.17, `app/exact-invullen.js`)**: knop "Invullen in Exact" in de balk van de Sorteerder. Zoekt in de Exact-webviews het
frame `FinInvoiceEntry.aspx` (nieuwe inkoopboeking) en vult: `Account_Account_alt` (leverancier, op naam), `EntryDate`, `DescriptionHeader`,
`YourRef`, per grootboek een regel `grd_r{i}_GLAccount_alt` / `_Description` / `_VATCode_alt` / `_AmountFCDisplay` (nieuwe regel met `grd_addnew`),
en daarna `AmountFCHeader` = regels + door Exact berekende btw (alleen als leeg). Zoekvelden: wachten tot `…_ref` gevuld is, anders een melding.
Weigert een boeking waar al iets in staat. Klikt nooit op Opslaan. Veldnamen uit de meting van 19-12-2026; bij wijzigingen in Exact opnieuw meten.

**Mail markeren (v0.18)**: facturen uit de mailbox onthouden het Graph-id van hun mail (`rij.mail.id`). Na "Betaalbestand maken" krijgt die mail
de categorie "Verwerkt in betaalbestand" (`mail-categorie`: GET categories, PATCH met de categorie erbij; vereist Mail.ReadWrite).
Rijen van vóór v0.18 en zelf toegevoegde pdf's hebben geen mail-id.

**Klaar voor Exact (v0.19, `app/klaarzetten.js`)**: bij opstarten (na 25 s) en elke 30 min `mail-facturen` (30 dagen, daarna 14);
pdf-bijlagen waarvan afzender/onderwerp een leveranciersnaam uit de Sorteerder bevat, worden gesorteerd met `window.grootboekSorteerPdf(b64, naam, afzender)`
in de Sorteerder-webview (nieuwste regels uit localStorage, scherm verandert niet). Lijst bovenin het vak van de Sorteerder: "Zet in Exact"
(sorteert eerst opnieuw; weigert bij niet-herkende regels), pdf los slepen (bijlage), "Openen" in de Sorteerder. Ontdubbeld op leverancier + factuurnummer.
Invullen: koppel = `totaalIncl` van de factuur (`extractTotaalIncl`), anders regels + Exact-btw; na het invullen controle per regel op btw-code en bedrag.

**Achtergrond, bekijken/printen, welkom (v0.20)**: `achtergrond.json` (standaard aan): opstarten met Windows (`setLoginItemSettings`,
`--verborgen` = venster niet tonen), venster sluiten = verbergen, pictogram in het systeemvak (openen / afsluiten). Een update terwijl het venster
verborgen is: meteen stil herstarten (`herstart(true)`). Meldingen van Windows bij nieuwe facturen klaar (`melding`, alleen als het venster niet actief is).
Klaar-lijst: oog = pdf in eigen venster (`pdf-bekijk`), printer = verborgen venster + `webContents.print` (`pdf-print`). Op het overzicht alleen
"Klaar voor Exact (n) · Toon lijst"; de lijst zelf als de Sorteerder groot open staat. `app/welkom.js`: na ≥2 uur niet zichtbaar een
welkom-venster (nieuw te betalen, nieuw klaar voor Exact, vandaag op de lijst, hier was je gebleven = `activiteit()` + laatste scherm).
Testen in de sandbox: altijd op een kopie van `app/` en met `checkUpdate` uit, anders overschrijft de updater de werkmap.

**Originele mail in Betalen (v0.22)**: per rij met `r.mail.id` (facturen uit "Zoek facturen in mijn mail", vanaf v0.18) een knop "Mail"
die onder die rij een uitklapvak opent met de originele mail (`mailRij`, meerdere tegelijk mogelijk, hoogte versleepbaar); Rabobank blijft
rechts staan. `mail-weergave` (alleen hoofdvenster) haalt de mail via Graph, zet ingesloten plaatjes (`cid:`) om naar data-url's, noemt de
bijlagen in de kop en schrijft een html-bestand in `mail-html` met CSP zonder scripts en `<base target=_blank>` (links als pop-up). De webview
(`persist:mailweergave`) staat met `javascript=no`. Resultaat per mail gecachet (`mailCache`), zodat hertekenen niet opnieuw ophaalt.
Knop "Openen in Outlook" gebruikt de `webLink`. (v0.21 toonde de mail rechts; vervangen.)

**To-do (v0.8, `app/todo.js`)**: rechterkolom op het overzicht. Eigen taken (tekst + optionele datum, afvinken, verwijderen;
afgeronde taken een week zichtbaar) en automatische taken uit Betalen (facturen te betalen met eerste uitvoerdatum,
betaalbestand nog tekenen, fout in de mailkoppeling) en de reservekopie. Een automatische taak afvinken verbergt hem tot
de situatie verandert (`weg[key] = signatuur`). Op de achtergrond elk uur zoeken in de mail. Opslag `localStorage`
`hoekje-kantoor-todo`, eigen taken gaan mee in de Betalen-reservekopie. Rekenmachine en muziek staan nu naast elkaar.

**Transacties koppelen (v0.9, `app/transacties.js`)**: zijbalk-knop "Transacties koppelen". Rabobank-CSV slepen of kiezen
(alleen afschrijvingen; Betalen leert er ook van via `leesCsv`). Standaard overgeslagen: bankkosten (`db`), interne boeking
(`sb`/geen naam), pin (`ba`), eigen rekening, Belastingdienst, betalingen aan personen (naam met voorletters); "Toch zoeken"
zet terug, "Altijd overslaan" onthoudt de partij (`TX.negeer`, sleutel = genormaliseerde naam, niet IBAN: Adyen/Mollie delen één
rekening). Zoeken: hoofdproces `mail-periode` haalt alle mails van (vroegste afschrijving − 70 d) t/m (laatste + 21 d) op, met
pdf-bijlagen (lijst per mail gecachet in `mail-bijlagen.json`, 6 tegelijk). Pdf's worden gelezen met `leesFactuur` en bewaard
in `TX.index` (bedrag, alle bedragen, factuurnummer, IBAN's, tokens). Score: bedrag 50 (ander bedrag op de pdf 40), factuurnummer
in omschrijving 60 (ander nummer 25), IBAN 30, naam/afzenderdomein 20; ≥70 = gevonden, 50–69 = "Is dit de factuur?".
Mails zonder pdf: afzender past bij de naam + bedrag in onderwerp/voorbeeld (gevonden) of factuurwoord in onderwerp (controleren).
Ontbreekt → e-mailadres uit eerdere koppelingen/afzenders (no-reply krijgt een waarschuwing) → concept-mail per leverancier
(`mail-concept`, POST /me/messages = map Concepten). **Vereist scope Mail.ReadWrite**: oude koppelingen vernieuwen met hun eigen
scope (`ms.scope`), de app toont "Opnieuw koppelen". Geen Mail.Send: versturen kan het dashboard niet. Verder: pdf op een regel
slepen of "Pdf koppelen", "Gevonden facturen in een map zetten" (kopie naar Downloads\Facturen <maand>), "Concepten openen"
(Outlook-vak op het overzicht). To-do: ontbrekende facturen + concept-mails nakijken. Reservekopie: `negeer` en `adres` gaan mee.
Ondertekening: Instellingen › Naam onder concept-mails (anders de rekeninghouder).
v0.11: **Alles afdrukken** (hoofddoel): alle gevonden facturen van de maand op datumvolgorde samengevoegd tot één pdf in
Downloads (`facturen-pdf`, pdf-lib 1.17.1 in `app/pdf-lib.min.js`); facturen die in een mail zelf staan worden eerst een pdf
via een onzichtbaar venster zonder scripts (`printToPDF`). Herkenning verruimd: factuurnummer uit de omschrijving in het
onderwerp van een mail van dezelfde leverancier (gevonden), bedrag in de volledige mailtekst (`mail-tekst`, max. 120 mails per
zoekactie, bedragen gecachet in `TX.tekstBedragen`), kenmerk op de pdf + zelfde leverancier (controleren). Bij een ontbrekende
factuur: uitklapbaar "Mails van deze leverancier rond die datum" met bedrag en knop "Dit is hem". `BEDRAG_RE` leest nu ook
bedragen zonder duizendtalpunt (1725,26 werd 725,26) — geldt ook voor Betalen.

**Klembord (v0.10, `app/klembord.js`)**: brede balk onder de kopbalk, knop "Klembord (n)" om in/uit te klappen. Elke voltooide
download (`download-klaar` uit `will-download`) komt er vanzelf bovenaan op; bestanden uit Verkenner kun je erop slepen.
Per kaart: slepen (`kb-sleep` → startDrag), dubbelklik/naam = openen (geen uitvoerbare bestanden), kopiëren als bestand
(`FileNameW` op het Windows-klembord, plakken met Ctrl+V), opslaan in Dropbox (opslaanvenster in `<Dropbox>\Hoekje kantoor`),
toon in map, weghalen (alleen van het klembord). Slimme knoppen: CSV → "Facturen zoeken" (Transacties koppelen), pdf →
"Grootboek" / "Betalen". Max. 30 items in `localStorage` `hoekje-kantoor-klembord`; verdwenen bestanden vallen er bij het
starten af. Losse drops buiten een sleepvak worden genegeerd (anders opent het venster het bestand).

## Nog te bouwen (stand 2-12-2026, in deze volgorde)
1. ~~Transacties koppelen + concept-mails~~ (v0.9, getest met de oktober-CSV en nagebootste mails; nog niet met de echte mailbox).
   Ideeën daarna: Rabobank-pdf-afschrift i.p.v. CSV; e-mailadres op internet zoeken; één betaling voor meerdere facturen.
2. Facturenoverzicht met status per factuur (ontvangen, gesorteerd, in Dropbox, betaald, op afschrift) + controle tegen het afschrift.
3. Teller op de €-knop voor facturen die deze week vervallen.
4. Facturen archiveren in Dropbox per kwartaal.
5. ~~Klembord~~ (v0.10).
6. Alle Windows-meldingen dempen zolang de app open is.
7. Later/optioneel: koppeling met Exact Online; instellingen naar Supabase.
Geparkeerd (25-11, "nog suboptimaal"): post-its en gekleurde tabs op het overzicht.

Apart project, later: betaalverzoeken aan debiteuren uit de kassa (MplusKASSA) via WhatsApp met één betaallink.
