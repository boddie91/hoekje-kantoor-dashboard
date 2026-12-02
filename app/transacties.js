'use strict';
/* Transacties koppelen (v0.9)
   Rabobank-CSV erin → per afschrijving de factuur zoeken in de mailbox (pdf-bijlagen en mails zelf) →
   ontbrekende facturen opvragen met een concept-mail in Concepten. Het dashboard verstuurt nooit zelf mail. */

const TX_STORE = 'hoekje-kantoor-transacties';
function txLeeg() { return { rijen: [], index: {}, negeer: {}, adres: {}, afzenders: {}, maand: '', mails: [], tekstBedragen: {} }; }
function txLoad() {
  try { return Object.assign(txLeeg(), JSON.parse(localStorage.getItem(TX_STORE) || '{}')); }
  catch (e) { return txLeeg(); }
}
let TX = txLoad();
// v0.11: bedragen worden beter gelezen, dus de pdf's één keer opnieuw lezen.
if (!TX.v011) { TX.index = {}; TX.v011 = true; }
function txSave() {
  try { localStorage.setItem(TX_STORE, JSON.stringify(TX)); }
  catch (e) { TX.index = {}; try { localStorage.setItem(TX_STORE, JSON.stringify(TX)); } catch (e2) {} } // vol: leescache weggooien
  window.dispatchEvent(new Event('hoekje-data'));
}

/* ---------- CSV van de Rabobank ---------- */
function csvRegels(tekst) {
  const uit = [];
  let rij = [], veld = '', q = false;
  for (let i = 0; i < tekst.length; i++) {
    const c = tekst[i];
    if (q) {
      if (c === '"' && tekst[i + 1] === '"') { veld += '"'; i++; }
      else if (c === '"') q = false;
      else veld += c;
    } else if (c === '"') q = true;
    else if (c === ',') { rij.push(veld); veld = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && tekst[i + 1] === '\n') i++;
      rij.push(veld); veld = '';
      if (rij.some((x) => x !== '')) uit.push(rij);
      rij = [];
    } else veld += c;
  }
  rij.push(veld);
  if (rij.some((x) => x !== '')) uit.push(rij);
  return uit;
}
async function leesBestandTekst(file) {
  const buf = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch (e) { return new TextDecoder('windows-1252').decode(buf); }
}
function leesTransacties(tekst) {
  const r = csvRegels(tekst);
  if (r.length < 2) return { fout: 'Het bestand is leeg.' };
  const kop = r.shift().map((k) => k.trim());
  const k = (re) => kop.findIndex((x) => re.test(x));
  const i = { eigen: k(/^IBAN\/BBAN$/i), volg: k(/^Volgnr$/i), datum: k(/^Datum$/i), bedrag: k(/^Bedrag$/i), iban: k(/^Tegenrekening IBAN/i),
    naam: k(/^Naam tegenpartij$/i), code: k(/^Code$/i), kenmerk: k(/^Betalingskenmerk$/i), o1: k(/^Omschrijving-1$/i), o2: k(/^Omschrijving-2$/i), o3: k(/^Omschrijving-3$/i) };
  if (i.datum < 0 || i.bedrag < 0 || i.naam < 0) return { fout: 'Dit lijkt geen transactie-CSV van de Rabobank. Kies in Rabobank bij Downloaden het formaat CSV.' };
  const uit = [];
  for (const c of r) {
    const bedrag = parseBedrag(c[i.bedrag] || '');
    if (!(bedrag < 0)) continue; // alleen afschrijvingen
    const oms = [c[i.o1], c[i.o2], c[i.o3], c[i.kenmerk]].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    uit.push({
      id: (c[i.eigen] || '') + '|' + (c[i.volg] || c[i.datum] + bedrag + c[i.naam]),
      datum: c[i.datum], bedrag: Math.abs(bedrag), iban: ibanSchoon(c[i.iban]), naam: (c[i.naam] || '').trim(),
      oms, code: (c[i.code] || '').toLowerCase(), eigen: ibanSchoon(c[i.eigen]),
    });
  }
  return { rijen: uit };
}

/* ---------- Standaard overslaan ---------- */
// Op naam, niet op rekeningnummer: betaaldiensten (Adyen, Mollie, Stripe) gebruiken één rekening voor veel winkels.
const txKey = (r) => (normNaam(r.naam) ? 'n:' + normNaam(r.naam) : r.iban);
function standaardReden(r) {
  if (TX.negeer[txKey(r)]) return 'Altijd overslaan';
  if (r.code === 'db') return 'Bankkosten';
  if (r.code === 'sb' || !r.naam) return 'Interne boeking';
  if (r.code === 'ba') return 'Pinbetaling';
  if (r.iban && (r.iban === r.eigen || r.iban === ibanSchoon(S.betaalIban))) return 'Eigen rekening';
  if (/belastingdienst/i.test(r.naam)) return 'Belastingdienst';
  if (/^([A-Z]\.\s?){1,5}\s?[A-Za-z]/.test(r.naam)) return 'Betaling aan een persoon';
  return '';
}
function txStatus(r) {
  if (r.afgehandeld) return 'afgehandeld';
  if (r.factuur) return 'gevonden';
  if (standaardReden(r) && !r.toch) return 'overgeslagen';
  if (r.overslaan) return 'overgeslagen';
  if (r.kandidaat) return 'mogelijk';
  if (r.opgevraagd) return 'opgevraagd';
  return r.gezocht ? 'ontbreekt' : 'nieuw';
}

/* ---------- Namen en bedragen vergelijken ---------- */
const TX_STOP = new Set(['horeca', 'groep', 'group', 'stichting', 'nederland', 'zakelijk', 'betreft', 'via', 'rabo', 'betaalverzoek', 'betaalve', 'betaalv', 'betaa',
  'holding', 'services', 'service', 'the', 'van', 'der', 'den', 'het', 'and', 'com', 'www', 'mail', 'info', 'noreply', 'reply', 'factuur', 'facturen', 'invoice',
  'invoices', 'billing', 'administratie', 'email', 'send', 'bounce', 'notifications', 'notification', 'accounts', 'account', 'news', 'nieuwsbrief', 'klantenservice', 'support']);
function naamTokens(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !TX_STOP.has(w) && !/^\d+$/.test(w) && !/^(bv|nv|vof)$/.test(w));
}
function adresTokens(a) {
  const dom = (String(a || '').split('@')[1] || '').toLowerCase().split('.').slice(0, -1);
  return dom.flatMap((d) => d.split('-')).filter((w) => w.length >= 2 && !TX_STOP.has(w) && !/^(e|em|mg|mta|out|mail\d*)$/.test(w));
}
function naamPast(naam, namen, adres) {
  const rt = naamTokens(naam);
  const kt = [...namen.flatMap(naamTokens), ...adresTokens(adres)];
  return rt.some((w) => kt.some((k) => k === w || (Math.min(w.length, k.length) >= 5 && (k.startsWith(w) || w.startsWith(k)))));
}
const isNoreply = (a) => /no-?reply|do-?not-?reply|niet-?beantwoorden|mailer-daemon|notifications?@/i.test(a || '');
const alnum = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function pdfTokens(tekst) {
  const set = new Set();
  for (const m of tekst.matchAll(/[A-Z0-9][A-Z0-9\-/.]{3,24}/gi)) {
    const t = alnum(m[0]);
    if (t.length >= 5 && t.length <= 20 && /\d/.test(t)) set.add(t);
    if (set.size >= 60) break;
  }
  return [...set];
}
// Ook bedragen zonder punt voor de duizendtallen (1725,26) volledig lezen.
const TX_BEDRAG_RE = BEDRAG_RE;
function pdfBedragen(tekst) {
  const set = new Set();
  for (const m of tekst.matchAll(TX_BEDRAG_RE)) { const b = Math.abs(parseBedrag(m[0])); if (b > 0) set.add(b); if (set.size >= 40) break; }
  return [...set];
}
function bedragTeksten(b) {
  const nl = b.toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return [...new Set([nl, nl.replace(/\./g, ''), b.toFixed(2)])];
}
const dagenTussen = (a, b) => (new Date(a) - isoToDate(b)) / 864e5; // mail-datum t.o.v. transactiedatum

/* ---------- Zoeken in de mailbox ---------- */
let txBezig = false;
function txMsg(t, fout) { const m = $('#txMsg'); m.textContent = t || ''; m.classList.toggle('bad-msg', !!fout); }

async function txZoek() {
  if (txBezig) return;
  const st = await api.msStatus();
  if (!st.gekoppeld) { txMsg('Koppel eerst je mailbox: Instellingen › Microsoft-koppeling.', true); return; }
  const rijen = TX.rijen.filter((r) => ['nieuw', 'ontbreekt', 'opgevraagd', 'mogelijk'].includes(txStatus(r)));
  if (!rijen.length) { txMsg('Er is niets meer te zoeken: alle afschrijvingen zijn gekoppeld of overgeslagen.'); return; }
  txBezig = true;
  $('#txZoek').disabled = true;
  try {
    const data = rijen.map((r) => r.datum).sort();
    const van = isoToDate(data[0]); van.setDate(van.getDate() - 70);
    let tot = isoToDate(data[data.length - 1]); tot.setDate(tot.getDate() + 21);
    if (tot > new Date()) tot = new Date();
    txMsg('Mails van ' + nlDatum(iso(van)) + ' tot ' + nlDatum(iso(tot)) + ' ophalen…');
    const res = await api.mailPeriode(van.toISOString(), tot.toISOString());
    if (res.fout) { txMsg('Zoeken in de mail lukte niet: ' + res.fout, true); return; }
    const eigen = String(res.eigen || '').toLowerCase();
    for (const m of res.mails) if (m.vanAdres && m.vanAdres.toLowerCase() !== eigen) TX.afzenders[m.vanAdres.toLowerCase()] = m.van || '';

    // Nieuwe pdf's lezen (eerder gelezen pdf's staan in de leescache).
    const nieuw = res.mails.flatMap((m) => m.pdfs.map((p) => ({ m, p }))).filter((x) => !TX.index[x.p.sleutel]);
    let n = 0;
    for (const { m, p } of nieuw) {
      if (++n % 3 === 1) txMsg(`Bijlagen lezen: ${n} van ${nieuw.length}…`);
      const t = await api.pdfTekst(p.pad);
      const f = t.tekst ? leesFactuur(t.tekst, S.betaalIban) : {};
      TX.index[p.sleutel] = { pad: p.pad, bestand: p.naam, mail: m.id, van: m.van, vanAdres: m.vanAdres, datum: m.datum, onderwerp: m.onderwerp, link: m.link,
        bedrag: f.bedrag || 0, nummer: f.nummer || '', ibans: f.ibans || [], fnaam: f.naam || '', tokens: t.tekst ? pdfTokens(t.tekst) : [], bedragen: t.tekst ? pdfBedragen(t.tekst) : [] };
    }
    // Leescache klein houden: alleen pdf's van mails die er nog zijn of van de laatste 9 maanden.
    const grens = Date.now() - 270 * 864e5;
    for (const [k, v] of Object.entries(TX.index)) if (new Date(v.datum) < grens) delete TX.index[k];

    koppel(rijen, res.mails, eigen);
    bewaarMails(rijen, res.mails, eigen);
    await zoekInMailtekst(rijen);
    for (const r of rijen) r.gezocht = true;
    TX.laatsteZoek = Date.now();
    txSave();
    const tel = telStatus();
    txMsg(`${res.mails.length} mails bekeken. Gevonden: ${tel.gevonden}, mogelijk: ${tel.mogelijk}, ontbreekt: ${tel.ontbreekt + tel.opgevraagd}.`);
  } catch (e) {
    txMsg('Er ging iets mis: ' + e.message, true);
  } finally {
    txBezig = false;
    $('#txZoek').disabled = false;
    renderTx();
  }
}

function koppel(rijen, mails, eigen) {
  const paren = [];
  const pdfs = Object.entries(TX.index).map(([k, v]) => Object.assign({ sleutel: k }, v));
  for (const r of rijen) {
    r.kandidaat = null;
    const omsN = alnum(r.oms);
    const omsTok = (r.oms.match(/[A-Z0-9][A-Z0-9\-/.]{3,24}/gi) || []).map(alnum).filter((x) => x.length >= 5 && /\d/.test(x));
    const nee = r.afgewezen || [];
    for (const v of pdfs) {
      const dt = dagenTussen(v.datum, r.datum);
      if (dt < -70 || dt > 21 || nee.includes(v.sleutel)) continue;
      let s = 0, bedr = false, nr = false;
      if (Math.abs((v.bedrag || 0) - r.bedrag) < 0.005) { s += 50; bedr = true; }
      else if ((v.bedragen || []).some((b) => Math.abs(b - r.bedrag) < 0.005)) { s += 40; bedr = true; }
      const vn = alnum(v.nummer);
      let tok = false;
      if (vn.length >= 4 && omsN.includes(vn)) { s += 60; nr = true; }
      else if (omsTok.some((x) => (v.tokens || []).includes(x))) { s += 25; tok = true; }
      const iban = !!(r.iban && (v.ibans || []).includes(r.iban));
      const naam = naamPast(r.naam, [v.van, v.fnaam], v.vanAdres);
      // Een kenmerk uit de omschrijving dat op de pdf staat, van dezelfde leverancier: ter controle voorleggen.
      if (!bedr && !nr && !(tok && (iban || naam))) continue;
      if (iban) s += 30;
      if (naam) s += 20;
      if (!bedr && !nr) s = Math.min(s, 60);
      s += Math.max(0, 5 - Math.abs(dt) / 14);
      if (s >= 50) paren.push({ r, s, bedr, k: 'p:' + v.sleutel, f: { soort: 'pdf', sleutel: v.sleutel, pad: v.pad, bestand: v.bestand, van: v.van, vanAdres: v.vanAdres, datum: v.datum, link: v.link, nummer: v.nummer, onderwerp: v.onderwerp } });
    }
    // Facturen zonder pdf (bijv. webshops en abonnementen): de mail zelf.
    for (const m of mails) {
      if (!m.vanAdres || m.vanAdres.toLowerCase() === eigen || nee.includes('m:' + m.id)) continue;
      const dt = dagenTussen(m.datum, r.datum);
      if (dt < -70 || dt > 21 || !naamPast(r.naam, [m.van], m.vanAdres)) continue;
      const tekst = m.onderwerp + ' ' + m.preview;
      // Factuurnummer uit de omschrijving in het onderwerp van een mail van dezelfde leverancier.
      if (omsTok.some((x) => alnum(tekst).includes(x))) {
        const f = factuurUitMail({ ...m, pdfs: m.pdfs.map((x) => x.sleutel) });
        if (!nee.includes(f.sleutel)) paren.push({ r, s: 75 + Math.max(0, 5 - Math.abs(dt) / 14), bedr: false, k: (f.soort === 'pdf' ? 'p:' : 'm:') + f.sleutel, f });
        continue;
      }
      if (m.pdfs.length || dt < -45) continue;
      let s = 0;
      if (bedragTeksten(r.bedrag).some((b) => tekst.includes(b))) s = 70;
      else if (/factuur|invoice|nota|rekening|bestelling|order|receipt|ontvangstbewijs|betaling|betaalbewijs|bevestiging/i.test(m.onderwerp)) s = 45;
      else continue;
      s += Math.max(0, 5 - Math.abs(dt) / 14);
      paren.push({ r, s, bedr: true, k: 'm:' + m.id, f: { soort: 'mail', sleutel: m.id, van: m.van, vanAdres: m.vanAdres, datum: m.datum, link: m.link, onderwerp: m.onderwerp } });
    }
  }
  // Beste combinaties eerst; een factuur met hetzelfde bedrag hoort bij één afschrijving.
  paren.sort((a, b) => b.s - a.s);
  const gebruikt = new Set(), klaar = new Set();
  for (const p of paren) {
    if (klaar.has(p.r) || (p.bedr && gebruikt.has(p.k))) continue;
    klaar.add(p.r);
    if (p.bedr) gebruikt.add(p.k);
    if (p.s >= 70) { p.r.factuur = p.f; leerAdres(p.r, p.f.vanAdres); }
    else p.r.kandidaat = p.f;
  }
}
/* Mails van de leveranciers bewaren (voor "Mails van deze leverancier" en het zoeken in de mailtekst). */
function bewaarMails(rijen, mails, eigen) {
  const kaart = new Map((TX.mails || []).map((m) => [m.id, m]));
  for (const m of mails) {
    if (!m.vanAdres || m.vanAdres.toLowerCase() === eigen) continue;
    if (!rijen.some((r) => naamPast(r.naam, [m.van], m.vanAdres))) continue;
    kaart.set(m.id, { id: m.id, van: m.van, vanAdres: m.vanAdres, datum: m.datum, onderwerp: m.onderwerp, link: m.link, pdfs: m.pdfs.map((p) => p.sleutel) });
  }
  TX.mails = [...kaart.values()].sort((a, b) => String(b.datum).localeCompare(String(a.datum))).slice(0, 1500);
}
function mailsVan(r, van = -70, tot = 21) {
  return (TX.mails || []).filter((m) => { const dt = dagenTussen(m.datum, r.datum); return dt >= van && dt <= tot && naamPast(r.naam, [m.van], m.vanAdres); })
    .sort((a, b) => Math.abs(dagenTussen(a.datum, r.datum)) - Math.abs(dagenTussen(b.datum, r.datum)));
}
// Facturen die in de mail zelf staan (geen pdf, of een link naar een portaal): het bedrag in de volledige mailtekst zoeken.
async function zoekInMailtekst(rijen) {
  const open = rijen.filter((r) => !r.factuur);
  const nodig = [];
  for (const r of open) for (const m of mailsVan(r, -45, 21).slice(0, 4)) if (!(m.id in TX.tekstBedragen) && !nodig.includes(m.id)) nodig.push(m.id);
  let n = 0;
  for (const id of nodig.slice(0, 120)) {
    if (++n % 5 === 1) txMsg(`Mailteksten doorzoeken: ${n} van ${Math.min(nodig.length, 120)}…`);
    const t = await api.mailTekst(id);
    if (!t.fout) TX.tekstBedragen[id] = pdfBedragen(t.tekst || '').slice(0, 25);
  }
  const ids = new Set((TX.mails || []).map((m) => m.id));
  for (const k of Object.keys(TX.tekstBedragen)) if (!ids.has(k)) delete TX.tekstBedragen[k];
  const gebruikt = new Set(TX.rijen.filter((r) => r.factuur && r.factuur.soort === 'mail').map((r) => r.factuur.sleutel));
  for (const r of open) {
    const m = mailsVan(r, -45, 21).find((x) => !gebruikt.has(x.id) && (TX.tekstBedragen[x.id] || []).some((b) => Math.abs(b - r.bedrag) < 0.005));
    if (!m) continue;
    gebruikt.add(m.id);
    r.factuur = { soort: 'mail', sleutel: m.id, van: m.van, vanAdres: m.vanAdres, datum: m.datum, link: m.link, onderwerp: m.onderwerp };
    r.kandidaat = null;
    leerAdres(r, m.vanAdres);
  }
}
function factuurUitMail(m) {
  const v = m.pdfs && m.pdfs.length ? TX.index[m.pdfs[0]] : null;
  if (v) return { soort: 'pdf', sleutel: m.pdfs[0], pad: v.pad, bestand: v.bestand, van: m.van, vanAdres: m.vanAdres, datum: m.datum, link: m.link, nummer: v.nummer, onderwerp: m.onderwerp };
  return { soort: 'mail', sleutel: m.id, van: m.van, vanAdres: m.vanAdres, datum: m.datum, link: m.link, onderwerp: m.onderwerp };
}
function mailBedragTekst(m) {
  const v = m.pdfs && m.pdfs.length ? TX.index[m.pdfs[0]] : null;
  if (v && v.bedrag) return euro(v.bedrag);
  const b = TX.tekstBedragen[m.id];
  return b && b.length ? b.slice(0, 3).map(euro).join(', ') : '';
}

function leerAdres(r, adres) { if (adres && !isNoreply(adres)) TX.adres[txKey(r)] = adres; }

/* ---------- E-mailadres van de leverancier ---------- */
function adresVoor(r) {
  if (TX.adres[txKey(r)]) return { adres: TX.adres[txKey(r)], bron: 'eerder gebruikt' };
  const tel = {};
  for (const v of Object.values(TX.index)) if (r.iban && (v.ibans || []).includes(r.iban) && v.vanAdres) tel[v.vanAdres.toLowerCase()] = (tel[v.vanAdres.toLowerCase()] || 0) + 3;
  for (const [a, n] of Object.entries(TX.afzenders)) if (naamPast(r.naam, [n], a)) tel[a] = (tel[a] || 0) + 1;
  const lijst = Object.entries(tel).sort((a, b) => (isNoreply(a[0]) - isNoreply(b[0])) || b[1] - a[1]);
  if (!lijst.length) return { adres: '', bron: '' };
  return { adres: lijst[0][0], bron: isNoreply(lijst[0][0]) ? 'let op: dit adres neemt meestal geen mail aan' : 'uit eerdere mails' };
}

/* ---------- Concept-mails ---------- */
function conceptTekst(groep) {
  const een = groep.length === 1;
  const regels = groep.map((r) => `- ${nlDatum(r.datum)}: ${euro(r.bedrag)}` + (r.oms && r.oms.length < 90 && !/[a-f0-9]{24}/i.test(r.oms) ? ` (omschrijving: ${r.oms})` : ''));
  const naam = (S.mailNaam || S.betaalNaam || '').trim();
  return {
    onderwerp: een ? `Verzoek om factuur bij onze betaling van ${euro(groep[0].bedrag)} op ${nlDatum(groep[0].datum)}` : `Verzoek om ${groep.length} facturen bij onze betalingen`,
    tekst: ['Goedendag,', '',
      een ? 'In onze administratie missen wij de factuur bij de volgende betaling aan u:' : 'In onze administratie missen wij de facturen bij de volgende betalingen aan u:',
      '', ...regels, '',
      `Wilt u ${een ? 'deze factuur' : 'deze facturen'} naar ons mailen? Alvast hartelijk dank.`, '',
      'Met vriendelijke groet,', '', naam].join('\n').trim() + '\n',
  };
}
async function maakConcepten(rijen) {
  const groepen = new Map();
  const zonder = [];
  for (const r of rijen) {
    const a = (r.aan || adresVoor(r).adres || '').trim().toLowerCase();
    if (!a) { zonder.push(r); continue; }
    if (!groepen.has(a)) groepen.set(a, []);
    groepen.get(a).push(r);
  }
  let n = 0;
  for (const [aan, groep] of groepen) {
    const c = conceptTekst(groep);
    const res = await api.mailConcept({ aan, onderwerp: c.onderwerp, tekst: c.tekst });
    if (res.fout === 'herkoppelen') { $('#txKoppel').hidden = false; txMsg('Om concept-mails te maken moet je één keer opnieuw koppelen met Microsoft.', true); break; }
    if (res.fout) { txMsg('Concept-mail aan ' + aan + ' lukte niet: ' + res.fout, true); continue; }
    for (const r of groep) { r.opgevraagd = iso(vandaag()); r.opgevraagdAan = aan; TX.adres[txKey(r)] = aan; }
    n++;
  }
  txSave();
  renderTx();
  if (n) {
    toast(n === 1 ? 'De concept-mail staat in Concepten. Controleer en verstuur hem zelf.' : n + ' concept-mails staan in Concepten. Controleer en verstuur ze zelf.');
    txMsg((n === 1 ? '1 concept-mail' : n + ' concept-mails') + ' klaargezet in Concepten.' + (zonder.length ? ` Bij ${zonder.length} afschrijving(en) ontbreekt nog een e-mailadres.` : ''));
  } else if (zonder.length && !$('#txMsg').classList.contains('bad-msg')) txMsg('Vul eerst een e-mailadres in bij de leverancier.', true);
}

/* ---------- Outlook openen op een mail of op Concepten ---------- */
function openInOutlook(url) {
  open('outlook');
  ensureLoaded('outlook');
  const wv = $('#outlookMini webview');
  if (!wv || !url) return;
  if (wv.dataset.ready) wv.loadURL(url); else wv.src = url;
}
const CONCEPTEN_URL = 'https://outlook.live.com/mail/0/drafts';

/* ---------- Tekenen ---------- */
let txFilter = 'todo';
function telStatus(lijst = maandRijen()) {
  const t = { nieuw: 0, ontbreekt: 0, opgevraagd: 0, mogelijk: 0, gevonden: 0, overgeslagen: 0, afgehandeld: 0 };
  for (const r of lijst) t[txStatus(r)]++;
  return t;
}
const maandVan = (d) => String(d || '').slice(0, 7);
function maandNaam(m) { const [y, mm] = m.split('-').map(Number); return new Date(y, mm - 1, 1).toLocaleDateString('nl-NL', { month: 'long', year: 'numeric' }); }
function maandRijen() { return TX.rijen.filter((r) => !TX.maand || maandVan(r.datum) === TX.maand); }

function renderTx() {
  if (!$('#txRows')) return;
  // Maanden
  const maanden = [...new Set(TX.rijen.map((r) => maandVan(r.datum)))].sort().reverse();
  if (TX.maand && !maanden.includes(TX.maand)) TX.maand = '';
  const sel = $('#txMaand');
  sel.innerHTML = '';
  sel.append(el('option', { value: '' }, 'Alle maanden'), ...maanden.map((m) => el('option', { value: m }, maandNaam(m))));
  sel.value = TX.maand || '';
  sel.hidden = maanden.length < 2;

  const lijst = maandRijen();
  const tel = telStatus(lijst);
  const filters = [
    ['todo', 'Te doen', tel.nieuw + tel.ontbreekt + tel.mogelijk + tel.opgevraagd],
    ['ontbreekt', 'Ontbreekt', tel.ontbreekt + tel.opgevraagd],
    ['mogelijk', 'Controleren', tel.mogelijk],
    ['gevonden', 'Gevonden', tel.gevonden + tel.afgehandeld],
    ['overgeslagen', 'Overgeslagen', tel.overgeslagen],
    ['alles', 'Alles', lijst.length],
  ];
  const fl = $('#txFilters');
  fl.innerHTML = '';
  for (const [k, label, n] of filters) {
    fl.append(el('button', { class: 'chip', 'aria-pressed': String(txFilter === k), onclick: () => { txFilter = k; renderTx(); } }, `${label} (${n})`));
  }

  const past = (r) => {
    const s = txStatus(r);
    if (txFilter === 'alles') return true;
    if (txFilter === 'todo') return ['nieuw', 'ontbreekt', 'mogelijk', 'opgevraagd'].includes(s);
    if (txFilter === 'ontbreekt') return s === 'ontbreekt' || s === 'opgevraagd';
    if (txFilter === 'gevonden') return s === 'gevonden' || s === 'afgehandeld';
    return s === txFilter;
  };
  const rijen = lijst.filter(past).sort((a, b) => b.datum.localeCompare(a.datum) || a.naam.localeCompare(b.naam));
  const tb = $('#txRows');
  tb.innerHTML = '';
  $('#txLeeg').hidden = TX.rijen.length > 0;
  $('#txTable').hidden = !TX.rijen.length;
  $('#txGeen').hidden = !TX.rijen.length || rijen.length > 0;
  for (const r of rijen) tb.append(txRij(r));

  const teVragen = lijst.filter((r) => txStatus(r) === 'ontbreekt');
  $('#txAllesOpvragen').disabled = !teVragen.length;
  $('#txAllesOpvragen').textContent = teVragen.length ? `Concept-mails maken voor ontbrekende facturen (${teVragen.length})` : 'Concept-mails maken voor ontbrekende facturen';
  $('#txMap').disabled = !lijst.some((r) => r.factuur && r.factuur.soort === 'pdf');
  const teDrukken = printItems();
  $('#txPrint').disabled = !teDrukken.length;
  $('#txPrint').textContent = teDrukken.length ? `Alles afdrukken (${teDrukken.length})` : 'Alles afdrukken';
  $('#txZoek').disabled = txBezig || !TX.rijen.length;
  renderNegeer();
}

function knop(tekst, fn, cls = 'btn') { return el('button', { class: cls, type: 'button', onclick: fn }, tekst); }
function txRij(r) {
  const s = txStatus(r);
  const factuurCel = el('td', {});
  const acts = el('div', { class: 'acts' });
  const her = () => { txSave(); renderTx(); };
  const kort = (d) => new Date(d).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' });

  if (s === 'gevonden') {
    const f = r.factuur;
    factuurCel.append(el('div', { class: 'sub ok' }, f.soort === 'pdf' ? '✓ Factuur gevonden' + (f.handmatig ? ' (zelf gekoppeld)' : '') : '✓ Factuur in de mail (geen pdf)'),
      el('div', { class: 'sub' }, [f.soort === 'pdf' ? f.bestand : f.onderwerp, f.van && 'van ' + f.van, f.datum && kort(f.datum)].filter(Boolean).join(' · ')));
    if (f.soort === 'pdf') {
      acts.append(knop('Openen', () => api.openBestand(f.pad)));
      const chip = el('span', { class: 'chip-file mini', draggable: 'true', title: 'Sleep de pdf naar Exact of de Grootboek Sorteerder' }, 'Slepen');
      chip.addEventListener('dragstart', (e) => { e.preventDefault(); api.sleepBestand(f.pad); });
      acts.append(chip);
    }
    if (f.link) acts.append(knop('Mail', () => openInOutlook(f.link)));
    acts.append(knop('Niet juist', () => { r.afgewezen = [...(r.afgewezen || []), f.soort === 'pdf' ? f.sleutel : 'm:' + f.sleutel]; r.factuur = null; r.gezocht = true; her(); }, 'btn ghost'));
  } else if (s === 'mogelijk') {
    const f = r.kandidaat;
    factuurCel.append(el('div', { class: 'sub warn' }, 'Is dit de factuur?'),
      el('div', { class: 'sub' }, [f.soort === 'pdf' ? f.bestand : f.onderwerp, f.van && 'van ' + f.van, f.datum && kort(f.datum)].filter(Boolean).join(' · ')));
    if (f.soort === 'pdf') acts.append(knop('Bekijken', () => api.openBestand(f.pad)));
    else if (f.link) acts.append(knop('Bekijken', () => openInOutlook(f.link)));
    acts.append(knop('Ja, klopt', () => { r.factuur = f; r.kandidaat = null; leerAdres(r, f.vanAdres); her(); }, 'btn primary'),
      knop('Nee', () => { r.afgewezen = [...(r.afgewezen || []), f.soort === 'pdf' ? f.sleutel : 'm:' + f.sleutel]; r.kandidaat = null; her(); }));
  } else if (s === 'ontbreekt' || s === 'opgevraagd' || s === 'nieuw') {
    if (s === 'nieuw') factuurCel.append(el('div', { class: 'sub' }, 'Nog niet gezocht'));
    else if (s === 'opgevraagd') factuurCel.append(el('div', { class: 'sub warn' }, `Opgevraagd op ${nlDatum(r.opgevraagd)} bij ${r.opgevraagdAan || ''}`));
    else factuurCel.append(el('div', { class: 'sub bad' }, 'Geen factuur gevonden'));
    if (s !== 'nieuw') {
      const a = adresVoor(r);
      const inp = el('input', { type: 'email', class: 'mini wide', value: r.aan || a.adres, placeholder: 'E-mailadres leverancier', 'aria-label': 'E-mailadres van ' + r.naam });
      inp.onchange = () => { r.aan = inp.value.trim(); if (r.aan) TX.adres[txKey(r)] = r.aan; txSave(); };
      factuurCel.append(el('div', { class: 'mailrij' }, inp, knop(s === 'opgevraagd' ? 'Opnieuw opvragen' : 'Opvragen', () => { r.aan = inp.value.trim(); maakConcepten([r]); }, 'btn primary')));
      if (!r.aan && a.bron) factuurCel.append(el('div', { class: 'sub' + (isNoreply(a.adres) ? ' bad' : '') }, a.bron));
      const bijna = mailsVan(r).slice(0, 5);
      if (bijna.length) {
        factuurCel.append(el('details', { class: 'bijna' },
          el('summary', {}, `Mails van deze leverancier rond die datum (${bijna.length})`),
          el('ul', {}, ...bijna.map((m) => el('li', {},
            el('span', { class: 'bt' }, (m.pdfs && m.pdfs.length ? '📎 ' : '✉ ') + (m.onderwerp || '(geen onderwerp)'),
              el('span', { class: 'small' }, [new Date(m.datum).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' }), mailBedragTekst(m)].filter(Boolean).join(' · '))),
            m.link ? knop('Bekijken', () => openInOutlook(m.link), 'btn ghost') : null,
            knop('Dit is hem', () => { r.factuur = factuurUitMail(m); r.kandidaat = null; leerAdres(r, m.vanAdres); her(); }))))));
      }
    }
    acts.append(knop('Pdf koppelen', async () => { const p = await api.kiesPdfs(); if (p[0]) koppelPdf(r, p[0]); }),
      el('details', { class: 'meer' }, el('summary', { class: 'btn ghost', 'aria-label': 'Meer acties voor ' + r.naam }, 'Meer ▾'),
        el('div', { class: 'menu' },
          knop('Afgehandeld (heb ik al)', () => { r.afgehandeld = iso(vandaag()); her(); }, 'btn ghost'),
          knop('Deze keer overslaan', () => { r.overslaan = true; her(); }, 'btn ghost'),
          knop('Altijd overslaan: ' + (r.naam || 'deze partij'), () => { TX.negeer[txKey(r)] = r.naam || r.iban; her(); }, 'btn ghost'))));
  } else if (s === 'overgeslagen') {
    factuurCel.append(el('div', { class: 'sub' }, 'Overgeslagen: ' + (r.overslaan ? 'deze keer' : standaardReden(r).toLowerCase())));
    acts.append(knop('Toch zoeken', () => {
      r.overslaan = false; r.toch = true;
      if (TX.negeer[txKey(r)]) delete TX.negeer[txKey(r)];
      her();
    }, 'btn ghost'));
  } else if (s === 'afgehandeld') {
    factuurCel.append(el('div', { class: 'sub ok' }, '✓ Afgehandeld op ' + nlDatum(r.afgehandeld)));
    acts.append(knop('Ongedaan maken', () => { r.afgehandeld = ''; her(); }, 'btn ghost'));
  }

  const tr = el('tr', { class: 'st-' + s },
    el('td', { class: 'nowrap' }, nlDatum(r.datum)),
    el('td', {}, el('strong', {}, r.naam || '(geen naam)'), r.oms ? el('div', { class: 'sub oms', title: r.oms }, r.oms) : null),
    el('td', { class: 'num nowrap' }, euro(r.bedrag)),
    factuurCel,
    el('td', {}, acts));
  // Een pdf op de regel slepen = die factuur koppelen.
  tr.addEventListener('dragover', (e) => { if ([...e.dataTransfer.items].some((i) => i.kind === 'file')) { e.preventDefault(); tr.classList.add('over'); } });
  tr.addEventListener('dragleave', () => tr.classList.remove('over'));
  tr.addEventListener('drop', (e) => {
    e.preventDefault(); tr.classList.remove('over');
    const f = [...e.dataTransfer.files].find((x) => /\.pdf$/i.test(x.name));
    if (f) koppelPdf(r, api.pad(f));
  });
  return tr;
}
async function koppelPdf(r, pad) {
  if (!pad) return;
  const naam = pad.split(/[\\/]/).pop();
  r.factuur = { soort: 'pdf', sleutel: 'h:' + naam, pad, bestand: naam, handmatig: true };
  r.kandidaat = null;
  txSave();
  renderTx();
  toast('Factuur gekoppeld aan ' + (r.naam || 'de afschrijving') + '.');
}

function renderNegeer() {
  const ul = $('#txNegeerLijst');
  const items = Object.entries(TX.negeer);
  $('#txNegeerAantal').textContent = items.length;
  ul.innerHTML = '';
  if (!items.length) { ul.append(el('li', { class: 'small' }, 'Nog niets. Gebruik "Altijd overslaan" bij een afschrijving.')); return; }
  for (const [k, naam] of items.sort((a, b) => String(a[1]).localeCompare(String(b[1])))) {
    ul.append(el('li', {}, el('span', { class: 'fn' }, naam), 
      el('button', { class: 'btn ghost', onclick: () => { delete TX.negeer[k]; txSave(); renderTx(); } }, 'Weer meenemen')));
  }
}

/* ---------- Alle gevonden facturen in één pdf om af te drukken ---------- */
function printItems() {
  const gezien = new Set();
  const uit = [];
  for (const r of maandRijen().filter((x) => x.factuur && !x.afgehandeld).sort((a, b) => a.datum.localeCompare(b.datum) || a.naam.localeCompare(b.naam))) {
    const f = r.factuur;
    const k = f.soort === 'pdf' ? f.pad : 'm:' + f.sleutel;
    if (gezien.has(k)) continue; // bijv. één factuur in twee termijnen betaald
    gezien.add(k);
    uit.push(f.soort === 'pdf' ? { pad: f.pad, label: r.naam } : { mailId: f.sleutel, label: r.naam });
  }
  return uit;
}
async function txAfdrukken() {
  const items = printItems();
  if (!items.length) return;
  const knopEl = $('#txPrint');
  knopEl.disabled = true;
  txMsg(`${items.length} facturen samenvoegen tot één pdf…`);
  const res = await api.facturenPdf(items, 'Facturen ' + (TX.maand ? maandNaam(TX.maand) : 'transacties'));
  knopEl.disabled = false;
  if (res.fout) { txMsg('Samenvoegen lukte niet: ' + res.fout, true); return; }
  txMsg(`${res.aantal} facturen staan in één pdf (${res.pad.split(/[\\/]/).pop()}, in Downloads). Hij gaat nu open: druk af met Ctrl+P.` +
    (res.mislukt.length ? ` Niet gelukt: ${res.mislukt.join(', ')}.` : ''), res.mislukt.length > 0);
}

/* ---------- CSV binnenhalen ---------- */
async function txCsv(file) {
  const tekst = await leesBestandTekst(file);
  const res = leesTransacties(tekst);
  if (res.fout) { txMsg(res.fout, true); return; }
  const bestaand = new Map(TX.rijen.map((r) => [r.id, r]));
  let nieuw = 0;
  for (const r of res.rijen) if (!bestaand.has(r.id)) { TX.rijen.push(r); nieuw++; }
  // Ook Betalen leert ervan: bekende rekeningnummers en leveranciers die incasseren.
  try { if (typeof leesCsv === 'function') leesCsv(tekst); } catch (e) {}
  const maanden = [...new Set(res.rijen.map((r) => maandVan(r.datum)))].sort();
  TX.maand = maanden.length === 1 ? maanden[0] : '';
  txFilter = 'todo';
  txSave();
  renderTx();
  txMsg(`${res.rijen.length} afschrijvingen gelezen${nieuw < res.rijen.length ? ` (${nieuw} nieuw)` : ''}. Bezig met zoeken…`);
  txZoek();
}

/* ---------- Opbouw ---------- */
function initTransacties() {
  if (!api || !api.mailPeriode) return;
  const drop = $('#txDrop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault(); drop.classList.remove('over');
    const f = [...e.dataTransfer.files].find((x) => /\.csv$/i.test(x.name));
    if (f) txCsv(f); else txMsg('Sleep een CSV-bestand van de Rabobank hierheen.', true);
  });
  $('#txCsv').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) txCsv(f); };
  $('#txZoek').onclick = () => txZoek();
  $('#txMaand').onchange = (e) => { TX.maand = e.target.value; txSave(); renderTx(); };
  $('#txAllesOpvragen').onclick = () => maakConcepten(maandRijen().filter((r) => txStatus(r) === 'ontbreekt'));
  $('#txConcepten').onclick = () => openInOutlook(CONCEPTEN_URL);
  $('#txPrint').onclick = () => txAfdrukken();
  $('#txMap').onclick = async () => {
    const items = maandRijen().filter((r) => r.factuur && r.factuur.soort === 'pdf').map((r) => ({
      pad: r.factuur.pad,
      naam: `${r.datum} ${(r.naam || 'factuur').replace(/[^\w &'-]/g, '').slice(0, 40).trim()} ${r.factuur.nummer || euro(r.bedrag).replace('€ ', '')}.pdf`,
    }));
    const res = await api.kopieerFacturen('Facturen ' + (TX.maand ? maandNaam(TX.maand) : 'transacties'), items);
    if (res.fout) toast('Kopiëren lukte niet: ' + res.fout, true);
    else toast(res.aantal + ' facturen staan in de map ' + res.map.split(/[\\/]/).pop() + ' in Downloads.');
  };
  $('#txHerkoppel').onclick = async () => {
    txMsg('Log in bij Microsoft in het venster dat opent…');
    const r = await api.msKoppel(S.msClientId);
    if (r.fout) { txMsg(r.fout, true); return; }
    $('#txKoppel').hidden = true;
    txMsg('Opnieuw gekoppeld. Je kunt nu concept-mails maken.');
  };
  api.opMailVoortgang((d) => { if (txBezig && d.totaal) txMsg(`Bijlagen ophalen: ${d.klaar} van ${d.totaal} mails…`); });
  renderTx();
}
async function transactiesGetoond() {
  renderTx();
  if (!api || !api.msStatus) return;
  const st = await api.msStatus();
  $('#txKoppel').hidden = !st.gekoppeld || st.concepten;
}
initTransacties();
