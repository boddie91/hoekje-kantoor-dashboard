'use strict';
/* Betalen: facturen inlezen en een SEPA-betaalbestand (pain.001.001.03) maken voor de Rabobank.
   Het dashboard betaalt zelf nooit iets: het bestand wordt in Rabobank geïmporteerd, gecontroleerd en getekend. */

const BET_STORE = 'hoekje-kantoor-betalen';
const api = window.hoekje;

function betLoad() {
  try { return Object.assign({ rijen: [], bekend: {}, betaald: {}, verwerkt: {}, incasso: {}, incassoPrefix: {}, incassoAfzender: {} }, JSON.parse(localStorage.getItem(BET_STORE) || '{}')); }
  catch (e) { return { rijen: [], bekend: {}, betaald: {}, verwerkt: {}, incasso: {} }; }
}
let B = betLoad();
// Eerste versie markeerde onleesbare mailbijlagen als verwerkt: één keer opnieuw laten zoeken.
if (!B.v071) { B.verwerkt = {}; B.laatsteMailZoek = 0; B.v071 = true; }
function betSave() { try { localStorage.setItem(BET_STORE, JSON.stringify(B)); } catch (e) {} window.dispatchEvent(new Event('hoekje-data')); }

/* ---------- Hulpjes ---------- */
const euro = (n) => '€ ' + (Number(n) || 0).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const parseBedrag = (s) => {
  s = String(s).replace(/[€\s]/g, '');
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/\.\d{1,2}$/.test(s)) s = s.replace(/,/g, '');
  const n = parseFloat(s);
  return isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const nlDatum = (s) => { if (!s) return ''; const [y, m, d] = s.split('-'); return `${+d}-${+m}-${y}`; };
const vandaag = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const isoToDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

function ibanSchoon(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
function ibanGeldig(iban) {
  iban = ibanSchoon(iban);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const r = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (c) => c.charCodeAt(0) - 55);
  let rest = 0;
  for (const ch of r) rest = (rest * 10 + +ch) % 97;
  return rest === 1;
}
const ibanMooi = (s) => ibanSchoon(s).replace(/(.{4})/g, '$1 ').trim();

/* ---------- Werkdagen (weekend en dagen waarop banken niet verwerken) ---------- */
function pasen(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(y, month - 1, day);
}
function isWerkdag(d) {
  const w = d.getDay();
  if (w === 0 || w === 6) return false;
  const md = (d.getMonth() + 1) * 100 + d.getDate();
  if ([101, 501, 1225, 1226].includes(md)) return false;
  const p = pasen(d.getFullYear());
  const t = d.getTime();
  const goedeVrijdag = new Date(p); goedeVrijdag.setDate(p.getDate() - 2);
  const paasmaandag = new Date(p); paasmaandag.setDate(p.getDate() + 1);
  return t !== goedeVrijdag.getTime() && t !== paasmaandag.getTime();
}
function vorigeWerkdag(d) { d = new Date(d); while (!isWerkdag(d)) d.setDate(d.getDate() - 1); return d; }
function volgendeWerkdag(d) { d = new Date(d); while (!isWerkdag(d)) d.setDate(d.getDate() + 1); return d; }
function werkdagenTerug(d, n) { d = vorigeWerkdag(d); for (let i = 0; i < n; i++) { d.setDate(d.getDate() - 1); d = vorigeWerkdag(d); } return d; }

/* ---------- Namen vergelijken ---------- */
const normNaam = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\b(b\.?\s?v\.?|n\.?\s?v\.?|v\.?\s?o\.?\s?f\.?|c\.?\s?v\.?|zakelijk|nederland|groep|group|holding)\b/g, ' ').replace(/[^a-z0-9]/g, '');
function eigenWoorden() {
  const w = String(S.betaalNaam || '').toLowerCase().split(/[^a-z]+/).filter((x) => x.length > 3);
  return [...new Set(['hoekje', ...w])];
}
// Incasso volgens het bankafschrift: rekeningnummer of naam van een incassant.
function isIncassant(iban, tekst, nummer, adres) {
  if (iban && B.incasso[ibanSchoon(iban)]) return true;
  if (adres && B.incassoAfzender && B.incassoAfzender[String(adres).toLowerCase()]) return true;
  const pre = /^([A-Z]{3,})\d{4,}/.exec(String(nummer || '').toUpperCase());
  if (pre && B.incassoPrefix[pre[1]]) return true;
  const plat = normNaam(tekst);
  return Object.values(B.incasso).some((n) => { const k = normNaam(n); return k.length >= 5 && plat.includes(k); });
}

/* ---------- Factuur lezen ---------- */
const MAANDEN = { januari: 1, februari: 2, maart: 3, april: 4, mei: 5, juni: 6, juli: 7, augustus: 8, september: 9, oktober: 10, november: 11, december: 12, jan: 1, feb: 2, mrt: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, okt: 10, nov: 11, dec: 12 };
const DATUM_RE = /(\d{1,2})[-./ ](\d{1,2})[-./ ](\d{2,4})|(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\s+(januari|februari|maart|april|mei|juni|juli|augustus|september|oktober|november|december|jan|feb|mrt|apr|jun|jul|aug|sept?|okt|nov|dec)\.?\s+(\d{4})/i;
function leesDatum(s) {
  const m = DATUM_RE.exec(s);
  if (!m) return null;
  let y, mo, d;
  if (m[1]) { d = +m[1]; mo = +m[2]; y = +m[3]; if (y < 100) y += 2000; }
  else if (m[4]) { y = +m[4]; mo = +m[5]; d = +m[6]; }
  else { d = +m[7]; mo = MAANDEN[m[8].toLowerCase()]; y = +m[9]; }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  return iso(new Date(y, mo - 1, d));
}
function naLabel(tekst, labels, lengte = 70) {
  for (const l of labels) {
    const re = new RegExp(l, 'i');
    const m = re.exec(tekst);
    if (m) return tekst.slice(m.index + m[0].length, m.index + m[0].length + lengte);
  }
  return null;
}
// Hele bedragen, ook zonder duizendtalpunt (1725,26 werd eerder als 725,26 gelezen).
const BEDRAG_RE = /-?€?\s?-?(?<![\d.,])(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?!\d)|-?€?\s?-?(?<![\d.,])(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}(?![\d,]|\.\d)/g;

function zoekBedrag(lines) {
  const SOORTEN = [
    [/(nog\s+)?te\s+(betalen|voldoen)|openstaand(\s+bedrag)?|amount\s+due|total\s+due|saldo\s+te\s+betalen/i, 10],
    [/totaal(bedrag)?\s+(van\s+deze\s+factuur|incl)|totaal\s+incl|incl\.?\s*btw|factuurbedrag|totaalbedrag|totaal\s+eur/i, 8],
    [/\btotaal\b|\btotal\b/i, 4],
  ];
  const bedragen = (s) => (s.match(BEDRAG_RE) || []).map((x) => Math.abs(parseBedrag(x))).filter((x) => x > 0);
  const kandidaten = [];
  lines.forEach((ln, i) => {
    for (const [re, basis] of SOORTEN) {
      const m = re.exec(ln);
      if (!m) continue;
      let sc = basis;
      // Alleen woorden vlak rond het label tellen mee (in een tabelkop staan ook andere kolomnamen).
      const rond = ln.slice(Math.max(0, m.index - 12), m.index + m[0].length + 18);
      const incl = /incl/i.test(rond);
      if (/excl|exclusief|subtotaal|grondslag|netto|basisbedrag/i.test(rond) && !incl) sc -= 7;
      if (/\bbtw\b|%|\bvat\b/i.test(rond) && !incl && basis < 10) sc -= 5;
      let na = bedragen(ln.slice(m.index + m[0].length));
      let b = na.length ? na[na.length - 1] : 0;
      if (!b) { const voor = bedragen(ln.slice(0, m.index)); if (voor.length) b = voor[voor.length - 1]; }
      // Kopregel van een tabel ("… Te betalen") met de bedragen eronder: het grootste bedrag van de volgende twee regels.
      if (!b) { const onder = bedragen((lines[i + 1] || '') + '  ' + (lines[i + 2] || '')); if (onder.length) { b = Math.max(...onder); sc -= 1; } }
      if (b) kandidaten.push({ b, sc, i });
      break;
    }
  });
  if (!kandidaten.length) { const alle = bedragen(lines.join(' ')); return alle.length ? Math.max(...alle) : 0; }
  kandidaten.sort((a, b) => b.sc - a.sc || b.b - a.b);
  return kandidaten[0].b;
}

function leesFactuur(tekst, eigenIban) {
  const t = tekst.replace(/ /g, ' ');
  const vlak = t.replace(/\s+/g, ' ');
  const r = { iban: '', bedrag: 0, nummer: '', factuurdatum: '', vervaldatum: '', termijn: 0, kenmerk: '', incasso: false, naam: '' };

  // Rekeningnummers: geldige IBAN's, niet de eigen rekening. Voorkeur voor een IBAN dicht bij "IBAN" of "rekening".
  const ibans = [];
  for (const m of vlak.matchAll(/\b([A-Z]{2}\s?\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,3})?)\b/g)) {
    const i = ibanSchoon(m[1]);
    if (ibanGeldig(i) && i !== ibanSchoon(eigenIban) && !ibans.includes(i)) ibans.push(i);
  }
  r.iban = ibans[0] || '';
  r.ibans = ibans;

  // Bedrag: per regel zoeken naar het te betalen totaal. Regels met excl./btw/subtotaal tellen minder zwaar.
  r.bedrag = zoekBedrag(t.split('\n'));

  zoekNr: for (const re of [/factuur\s*(?:nummer|nr\.?|no\.?)|invoice\s*(?:no\.?|number|nr\.?)|factuurnr\.?|nota\s*(?:nummer|nr\.?)/gi, /factuur|invoice/gi]) {
    for (const m of vlak.matchAll(re)) {
      const rest = vlak.slice(m.index + m[0].length);
      const c = /^\s*[:#.]?\s*([A-Z0-9][A-Z0-9\-/.]{2,24})(\s?[A-Z]{2}\b)?/i.exec(rest);
      if (c && !c[2] && /\d/.test(c[1]) && !DATUM_RE.test(c[1])) { r.nummer = c[1].replace(/[.\-/]$/, ''); break zoekNr; }
    }
  }

  r.factuurdatum = leesDatum(naLabel(vlak, ['factuurdatum', 'datum\\s+factuur', 'invoice\\s+date', '\\bdatum\\s*:', '\\bdatum\\b'], 40) || '') || '';
  r.vervaldatum = leesDatum(naLabel(vlak, ['vervaldatum', 'uiterste\\s+betaaldatum', 'betaal(?:datum|termijn)\\s+tot', 'te\\s+betalen\\s+(?:v[oó]{2}r|uiterlijk(?:\\s+op)?)', 'betalen\\s+v[oó]{2}r', 'uiterlijk\\s+(?:op|v[oó]{2}r)?', 'due\\s+date', 'vervalt\\s+op'], 40) || '') || '';
  const term = /(?:binnen|within)\s+(\d{1,3})\s+(?:dagen|days)|(?:betalingstermijn|betaaltermijn|termijn)\s*:?\s*(\d{1,3})\s*dagen/i.exec(vlak);
  if (term) r.termijn = +(term[1] || term[2]);

  const ken = /betalings?kenmerk\s*:?\s*((?:\d[\s]?){7,16}\d)\b/i.exec(vlak);
  if (ken) r.kenmerk = ken[1].replace(/\s/g, '');
  const ref = /(?:betalings?kenmerk|o\.\s?v\.\s?v\.?|onder\s+vermelding\s+van)\s*:?\s*([A-Z0-9][A-Z0-9+\-/]{3,30})/i.exec(vlak);
  if (ref && !r.kenmerk && /\d/.test(ref[1])) r.referentie = ref[1];

  r.alBetaald = /reeds\s+(?:betaald|voldaan)|is\s+(?:al\s+)?voldaan|al\s+betaald|betaalmethode\s*:?\s*(?:ideal|wero|creditcard|paypal|bancontact|pin)/i.test(vlak);
  r.incasso = (eigenIban && ibanSchoon(vlak).includes(ibanSchoon(eigenIban)) && ibanGeldig(eigenIban)) ||
    /\bincasso|ge[iï]ncasseerd|mandaat(?:kenmerk|referentie)?|van\s+uw\s+(?:rekening|iban)[\s\S]{0,60}(?:afgeschreven|ge[iï]ncasseerd)|zal[\s\S]{0,60}worden\s+afgeschreven|automatisch\s+(?:ge[iï]ncasseerd|afgeschreven|ge[iï]nd)|wordt\s+(?:binnenkort\s+)?(?:automatisch\s+)?(?:van\s+uw\s+rekening\s+)?(?:afgeschreven|ge[iï]ncasseerd)|via\s+(?:automatische\s+)?incasso|incassodatum|sepa[-\s]?incasso/i.test(vlak);

  const tnv = /t\.?\s?n\.?\s?v\.?\s*:?\s*([A-Za-z0-9&'.,\- ]{3,60}?)(?=\s{2,}|\s(?:IBAN|BIC|KvK|o\.v\.v|onder|te\s|$))/i.exec(vlak);
  if (tnv && !eigenWoorden().some((w) => tnv[1].toLowerCase().includes(w))) r.naam = tnv[1].trim();
  if (!r.naam) {
    const eigen = eigenWoorden();
    const eerste = t.split('\n').map((x) => x.trim()).find((x) => /[A-Za-z]{3}/.test(x) && x.length < 60
      && !/factuur|invoice|pagina|datum|postbus|t\.?a\.?v|adres|telefoon|tel\b|kvk|btw|iban|www\.|@|gevestigd|aantal|omschrijving/i.test(x)
      && !/\d{4}\s?[A-Z]{2}\b/.test(x) && !/^[A-Za-zÀ-ÿ.' -]{3,40}\s\d{1,4}\s?[a-zA-Z]?$/.test(x) && !/^(inh|reg|prijs|totaal|bedrag|debiteur|ordernummer|bij\s+betaling|telefax|administratie)\b/i.test(x) && !/^(the\s+)?(nederland|netherlands|deutschland|duitsland|belgi[eë])$/i.test(x)
      && !eigen.some((w) => x.toLowerCase().includes(w)));
    r.naam = eerste || '';
  }
  return r;
}

/* ---------- Uitvoerdatum ---------- */
function bepaalDatum(rij) {
  let tot = null, bron = '';
  if (rij.vervaldatum) { tot = isoToDate(rij.vervaldatum); bron = 'Uiterste betaaldatum op de factuur'; }
  else if (rij.factuurdatum && rij.termijn) { tot = isoToDate(rij.factuurdatum); tot.setDate(tot.getDate() + rij.termijn); bron = `Berekend: factuurdatum + ${rij.termijn} dagen`; }
  else if (rij.factuurdatum) { const n = +S.betaalTermijn || 14; tot = isoToDate(rij.factuurdatum); tot.setDate(tot.getDate() + n); bron = `Standaardtermijn: factuurdatum + ${n} dagen`; }
  const nu = vandaag();
  const vroegst = volgendeWerkdag(nu);
  if (!tot) return { datum: iso(vroegst), bron: 'Geen datum op de factuur gevonden – zo snel mogelijk', telaat: false };
  let d;
  if (S.betaalModus === 'direct') { d = vroegst; bron += ' · zo snel mogelijk'; }
  else if (S.betaalModus === 'op') d = vorigeWerkdag(tot);
  else d = werkdagenTerug(tot, +S.betaalDagen || 0);
  if (tot < nu) return { datum: iso(vroegst), bron: 'Uiterste datum ' + nlDatum(iso(tot)) + ' is al voorbij – zo snel mogelijk', telaat: true };
  if (d < vroegst) d = vroegst;
  return { datum: iso(d), bron, telaat: false };
}

/* ---------- Rijen ---------- */
const sleutel = (r) => ibanSchoon(r.iban) + '|' + (r.nummer || '') + '|' + (Number(r.bedrag) || 0).toFixed(2);
function ibanStatus(r) {
  const i = ibanSchoon(r.iban);
  if (!i) return { tekst: 'Geen rekeningnummer gevonden – vul in', cls: 'bad' };
  if (!ibanGeldig(i)) return { tekst: 'Ongeldig rekeningnummer – controleer', cls: 'bad' };
  if (B.bekend[i]) return { tekst: 'Bekend van eerdere betaling (' + B.bekend[i] + ')', cls: 'ok' };
  return { tekst: 'Nieuw rekeningnummer – controleer dit op de factuur', cls: 'bad' };
}
function magMee(r) { return ibanGeldig(r.iban) && Number(r.bedrag) > 0 && (r.naam || '').trim().length > 1; }

async function voegToe(paden, opties = {}) {
  const msg = $('#betMsg');
  let nieuw = 0;
  const tel = { incasso: 0, betaald: 0, geenFactuur: 0 };
  for (const item of paden) {
    const p = typeof item === 'string' ? item : item.pad;
    const meta = typeof item === 'string' ? null : item;
    if (B.rijen.some((r) => r.pad === p)) continue;
    msg.textContent = 'Bezig met lezen: ' + p.split(/[\\/]/).pop();
    const res = await api.pdfTekst(p);
    const f = res.tekst ? leesFactuur(res.tekst, S.betaalIban) : { iban: '', bedrag: 0, nummer: '', naam: '', factuurdatum: '', vervaldatum: '', termijn: 0, kenmerk: '', incasso: false };
    const rij = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), toegevoegd: Date.now(), pad: p, bestand: meta ? meta.naam : p.split(/[\\/]/).pop(), ...f, leesfout: !!res.fout };
    if (meta) {
      rij.mail = { id: meta.mailId || '', van: meta.van, adres: meta.vanAdres || '', onderwerp: meta.onderwerp, datum: meta.datum };
      if (!res.fout) B.verwerkt[meta.sleutel] = 1; // onleesbaar? volgende keer opnieuw proberen
      if (!B.bekend[ibanSchoon(rij.iban)] && meta.van) rij.naam = meta.van; // afzender is meestal de beste naam
    }
    if (!rij.incasso && isIncassant(rij.iban, res.tekst || '', rij.nummer, meta && meta.vanAdres)) { rij.incasso = true; rij.incassoBank = true; }
    // Uit de mail: alleen echte, nog te betalen facturen klaarzetten.
    if (opties.filter) {
      if (rij.incasso) { tel.incasso++; continue; }
      if (f.alBetaald) { tel.betaald++; continue; }
      if (res.fout) { tel.onleesbaar = (tel.onleesbaar || 0) + 1; continue; }
      if ((!f.iban && !f.bedrag) || !/factuur|invoice|nota|te\s+betalen|creditnota/i.test(res.tekst || '')) { tel.geenFactuur++; continue; }
      if (B.betaald[sleutel(rij)]) { tel.betaald++; continue; }
    }
    if (B.bekend[ibanSchoon(rij.iban)] && !res.fout) rij.naam = B.bekend[ibanSchoon(rij.iban)];
    const d = bepaalDatum(rij);
    rij.datum = d.datum; rij.bron = d.bron; rij.telaat = d.telaat; rij.datumHandmatig = false;
    rij.mee = magMee(rij) && !rij.incasso && !!B.bekend[ibanSchoon(rij.iban)] && !B.betaald[sleutel(rij)];
    B.rijen.push(rij);
    nieuw++;
  }
  const extra = [tel.incasso && tel.incasso + ' incasso overgeslagen', tel.betaald && tel.betaald + ' al betaald', tel.geenFactuur && tel.geenFactuur + ' geen factuur herkend', tel.onleesbaar && tel.onleesbaar + ' niet leesbaar'].filter(Boolean).join(', ');
  msg.textContent = (nieuw ? nieuw + (nieuw === 1 ? ' factuur' : ' facturen') + ' klaargezet. Controleer de gegevens.' : 'Geen nieuwe facturen.') + (extra ? ' (' + extra + ')' : '');
  betSave();
  renderBetalen();
}

function veld(rij, key, attrs = {}) {
  const inp = el('input', Object.assign({ type: 'text', value: rij[key] == null ? '' : rij[key], 'aria-label': attrs.label || key }, attrs.extra || {}));
  inp.onchange = () => {
    let v = inp.value.trim();
    if (key === 'bedrag') { v = parseBedrag(v); inp.value = v ? v.toFixed(2).replace('.', ',') : ''; }
    if (key === 'iban') { v = ibanSchoon(v); inp.value = ibanMooi(v); }
    rij[key] = v;
    rij['zelf_' + key] = true;
    if (key === 'datum') { rij.datumHandmatig = true; rij.bron = 'Zelf ingesteld'; rij.telaat = false; }
    if (!magMee(rij)) rij.mee = false;
    betSave(); renderBetalen();
  };
  return inp;
}

function renderBetalen() {
  const body = $('#betRows');
  body.innerHTML = '';
  for (const r of B.rijen) {
    if (!r.datumHandmatig) { const d = bepaalDatum(r); r.datum = d.datum; r.bron = d.bron; r.telaat = d.telaat; }
    const st = ibanStatus(r);
    const dubbel = B.betaald[sleutel(r)];
    const cb = el('input', { type: 'checkbox', 'aria-label': 'Meenemen in betaalbestand: ' + (r.naam || r.bestand) });
    cb.checked = !!r.mee;
    cb.disabled = !magMee(r);
    cb.onchange = () => { r.mee = cb.checked; betSave(); renderTotaal(); };
    const datum = el('input', { type: 'date', value: r.datum, 'aria-label': 'Uitvoerdatum' });
    datum.onchange = () => { r.datum = datum.value; r.datumHandmatig = true; r.bron = 'Zelf ingesteld'; r.telaat = false; betSave(); renderBetalen(); };
    const notes = [];
    if (r.mail) notes.push(el('span', { class: 'tag' }, 'Uit mail van ' + r.mail.van + ' · ' + new Date(r.mail.datum).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })));
    if (r.leesfout) notes.push(el('span', { class: 'tag bad' }, 'Pdf niet leesbaar – vul zelf in'));
    if (r.incasso) notes.push(el('span', { class: 'tag' }, r.incassoBank ? 'Wordt geïncasseerd volgens je bankafschrift – niet aangevinkt' : 'Lijkt een incasso – niet aangevinkt'));
    if (r.alBetaald) notes.push(el('span', { class: 'tag bad' }, 'Volgens de factuur al betaald'));
    if (dubbel) notes.push(el('span', { class: 'tag bad' }, 'Zat al in betaalbestand van ' + dubbel));
    body.append(el('tr', { class: (r.mee ? 'on' : '') + (r.id === bekekenId ? ' bekeken' : '') },
      el('td', {}, cb),
      el('td', {}, veld(r, 'naam', { label: 'Leverancier' }), el('div', { class: 'sub' }, 'Factuur ', veld(r, 'nummer', { label: 'Factuurnummer', extra: { class: 'mini', placeholder: 'nummer' } })),
        el('div', { class: 'sub' }, r.kenmerk ? 'Betalingskenmerk: ' + r.kenmerk : el('span', {}, 'Omschrijving: ', veld(r, 'omschrijving', { label: 'Omschrijving bij betaling', extra: { class: 'mini wide', value: omschrijving(r) } }))), ...notes),
      el('td', { class: 'num' }, veld(r, 'bedrag', { label: 'Bedrag', extra: { class: 'num', value: r.bedrag ? Number(r.bedrag).toFixed(2).replace('.', ',') : '' } })),
      el('td', {}, datum, el('div', { class: 'sub' + (r.telaat ? ' bad' : '') }, r.bron)),
      el('td', {}, veld(r, 'iban', { label: 'Rekeningnummer', extra: { class: 'mono', value: ibanMooi(r.iban) } }), el('div', { class: 'sub ' + st.cls }, st.tekst)),
      el('td', { class: 'acts' },
        el('button', { class: 'btn', title: 'Factuur rechts tonen', onclick: () => toonFactuur(r) }, 'Bekijken'),
        r.mail && r.mail.id ? el('button', { class: 'btn mailknop' + (mailOpen.has(r.id) ? ' aan' : ''), 'aria-expanded': mailOpen.has(r.id) ? 'true' : 'false', title: 'Originele mail onder deze regel tonen', html: MAIL_OOG + '<span>Mail</span>', onclick: () => wisselMail(r) }) : null,
        el('button', { class: 'btn', title: 'Deze factuur is al betaald: uit de lijst halen en onthouden', onclick: () => markeerBetaald(r) }, 'Al betaald'),
        el('button', { class: 'btn', title: 'Deze leverancier incasseert: nu en voortaan overslaan', onclick: () => markeerIncasso(r) }, 'Incasso'),
        el('button', { class: 'icon', 'aria-label': 'Verwijderen uit de lijst', title: 'Uit de lijst halen', html: ICON.trash, onclick: () => { B.rijen = B.rijen.filter((x) => x !== r); betSave(); renderBetalen(); } }))));
    if (r.mail && r.mail.id && mailOpen.has(r.id)) body.append(mailRij(r));
  }
  $('#betEmpty').hidden = B.rijen.length > 0;
  $('#betTable').hidden = B.rijen.length === 0;
  renderTotaal();
}
function renderTotaal() {
  const mee = B.rijen.filter((r) => r.mee && magMee(r));
  const tot = mee.reduce((s, r) => s + Number(r.bedrag), 0);
  $('#betTotaal').textContent = mee.length + (mee.length === 1 ? ' betaling · ' : ' betalingen · ') + euro(tot);
  $('#betMaak').disabled = !mee.length;
  document.querySelectorAll('#betRows tr').forEach((tr, i) => tr.classList.toggle('on', !!(B.rijen[i] && B.rijen[i].mee)));
}

/* ---------- Zelf aangeven: al betaald of incasso ---------- */
function markeerBetaald(r) {
  B.betaald[sleutel(r)] = nlDatum(iso(new Date())) + ' (zelf aangegeven)';
  if (ibanGeldig(r.iban) && (r.naam || '').trim()) B.bekend[ibanSchoon(r.iban)] = r.naam.trim();
  B.rijen = B.rijen.filter((x) => x !== r);
  betSave(); renderBetalen();
  $('#betMsg').textContent = (r.naam || 'Factuur') + ' staat als betaald genoteerd.';
  betalenReservekopie();
}
function markeerIncasso(r) {
  const naam = (r.naam || (r.mail && r.mail.van) || 'Leverancier').trim();
  if (ibanGeldig(r.iban)) B.incasso[ibanSchoon(r.iban)] = naam;
  if (r.mail && r.mail.adres) B.incassoAfzender[r.mail.adres.toLowerCase()] = naam;
  // Andere facturen van dezelfde leverancier in de lijst ook weghalen.
  B.rijen = B.rijen.filter((x) => x !== r && !isIncassant(x.iban, '', x.nummer, x.mail && x.mail.adres));
  betSave(); renderBetalen(); renderIncasso();
  $('#betMsg').textContent = 'Facturen van ' + naam + ' worden voortaan overgeslagen (incasso).';
  betalenReservekopie();
}
function renderIncasso() {
  const ul = $('#incassoLijst');
  if (!ul) return;
  const items = [];
  for (const [iban, naam] of Object.entries(B.incasso || {})) items.push({ soort: 'iban', sleutel: iban, naam, info: ibanMooi(iban) });
  for (const [adres, naam] of Object.entries(B.incassoAfzender || {})) items.push({ soort: 'adres', sleutel: adres, naam, info: adres });
  items.sort((a, b) => a.naam.localeCompare(b.naam));
  $('#incassoAantal').textContent = items.length;
  ul.innerHTML = '';
  for (const it of items) {
    ul.append(el('li', {},
      el('span', { class: 'fn' }, it.naam), el('span', { class: 'small mono' }, it.info),
      el('button', { class: 'icon', 'aria-label': it.naam + ' niet meer als incasso behandelen', title: 'Niet meer als incasso behandelen', html: ICON.trash, onclick: () => {
        if (it.soort === 'iban') delete B.incasso[it.sleutel]; else delete B.incassoAfzender[it.sleutel];
        betSave(); renderIncasso();
      } })));
  }
}

/* ---------- SEPA-bestand ---------- */
function sepaTekst(s, max) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&/g, '+').replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;').replace(/"/g, '&quot;');
// Omschrijving bij de betaling: factuurnummer, plus een betalingskenmerk als de factuur daarom vraagt.
function omschrijving(r) {
  if (r.omschrijving) return r.omschrijving;
  const delen = [];
  if (r.nummer) delen.push('Factuur ' + r.nummer);
  if (r.referentie && r.referentie !== r.nummer) delen.push(r.referentie);
  if (!delen.length) delen.push('Factuur ' + String(r.bestand || '').replace(/\.pdf$/i, ''));
  return delen.join(' ');
}
function maakXml(rijen) {
  const nu = new Date();
  const stamp = iso(nu).replace(/-/g, '') + String(nu.getHours()).padStart(2, '0') + String(nu.getMinutes()).padStart(2, '0') + String(nu.getSeconds()).padStart(2, '0');
  const msgId = 'HOEKJE-' + stamp;
  const som = (rs) => rs.reduce((s, r) => s + Math.round(Number(r.bedrag) * 100), 0);
  const bedrag = (c) => (c / 100).toFixed(2);
  const naam = sepaTekst(S.betaalNaam, 70);
  const groepen = {};
  for (const r of rijen) (groepen[r.datum] = groepen[r.datum] || []).push(r);
  let n = 0;
  const blokken = Object.keys(groepen).sort().map((datum, gi) => {
    const rs = groepen[datum];
    const tx = rs.map((r) => {
      n++;
      const kenmerk = /^\d{7,16}$/.test(r.kenmerk || '') ? r.kenmerk : '';
      const rmt = kenmerk
        ? `<RmtInf><Strd><CdtrRefInf><Tp><CdOrPrtry><Cd>SCOR</Cd></CdOrPrtry><Issr>CUR</Issr></Tp><Ref>${kenmerk}</Ref></CdtrRefInf></Strd></RmtInf>`
        : `<RmtInf><Ustrd>${xmlEsc(sepaTekst(omschrijving(r), 140))}</Ustrd></RmtInf>`;
      return `
      <CdtTrfTxInf>
        <PmtId><EndToEndId>${xmlEsc(sepaTekst((r.nummer || 'F' + n).replace(/\s/g, ''), 35) || 'NOTPROVIDED')}</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">${bedrag(Math.round(Number(r.bedrag) * 100))}</InstdAmt></Amt>
        <Cdtr><Nm>${xmlEsc(sepaTekst(r.naam, 70))}</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>${ibanSchoon(r.iban)}</IBAN></Id></CdtrAcct>
        ${rmt}
      </CdtTrfTxInf>`;
    }).join('');
    return `
    <PmtInf>
      <PmtInfId>${msgId}-${gi + 1}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <BtchBookg>false</BtchBookg>
      <NbOfTxs>${rs.length}</NbOfTxs>
      <CtrlSum>${bedrag(som(rs))}</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl></PmtTpInf>
      <ReqdExctnDt>${datum}</ReqdExctnDt>
      <Dbtr><Nm>${xmlEsc(naam)}</Nm></Dbtr>
      <DbtrAcct><Id><IBAN>${ibanSchoon(S.betaalIban)}</IBAN></Id></DbtrAcct>
      <DbtrAgt><FinInstnId><BIC>${xmlEsc(sepaTekst(S.betaalBic || 'RABONL2U', 11))}</BIC></FinInstnId></DbtrAgt>
      <ChrgBr>SLEV</ChrgBr>${tx}
    </PmtInf>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${msgId}</MsgId>
      <CreDtTm>${iso(nu)}T${nu.toTimeString().slice(0, 8)}</CreDtTm>
      <NbOfTxs>${rijen.length}</NbOfTxs>
      <CtrlSum>${bedrag(som(rijen))}</CtrlSum>
      <InitgPty><Nm>${xmlEsc(naam)}</Nm></InitgPty>
    </GrpHdr>${blokken}
  </CstmrCdtTrfInitn>
</Document>
`;
}

async function maakBetaalbestand() {
  const msg = $('#betFootMsg');
  msg.innerHTML = '';
  if (!ibanGeldig(S.betaalIban) || !(S.betaalNaam || '').trim()) {
    msg.append(
      !(S.betaalNaam || '').trim() || !S.betaalIban ? 'Eerst nodig: de naam en het rekeningnummer van jullie eigen rekening. ' : 'Het eigen rekeningnummer bij Instellingen klopt niet. ',
      el('button', { class: 'btn', onclick: () => { renderSettings(); show('instellingen'); setTimeout(() => { const i = document.querySelector('[data-key=betaalNaam]'); if (i) { i.scrollIntoView({ block: 'center' }); i.focus(); } }, 50); } }, 'Naar Instellingen'));
    return;
  }
  const rijen = B.rijen.filter((r) => r.mee && magMee(r));
  if (!rijen.length) return;
  const xml = maakXml(rijen);
  const nu = new Date();
  const naam = `Betaalbestand-${iso(nu)}-${String(nu.getHours()).padStart(2, '0')}${String(nu.getMinutes()).padStart(2, '0')}.xml`;
  const res = await api.bewaarBetaalbestand(xml, naam);
  if (!res || res.fout) { msg.textContent = 'Bewaren lukte niet: ' + ((res && res.fout) || 'onbekende fout'); return; }
  const dag = nlDatum(iso(nu));
  for (const r of rijen) {
    B.bekend[ibanSchoon(r.iban)] = (r.naam || '').trim();
    B.betaald[sleutel(r)] = dag;
  }
  B.rijen = B.rijen.filter((r) => !rijen.includes(r));
  B.laatste = { pad: res.pad, naam, aantal: rijen.length, totaal: rijen.reduce((s, r) => s + Number(r.bedrag), 0) };
  if (typeof activiteit === 'function') activiteit(`Betaalbestand gemaakt: ${rijen.length} ${rijen.length === 1 ? 'betaling' : 'betalingen'}, ${euro(B.laatste.totaal)}`, 'betalen');
  betSave();
  betalenReservekopie();
  msg.textContent = '';
  renderBetalen();
  renderKlaar();
  // De mails waar deze facturen uit kwamen in Outlook markeren.
  const mailIds = rijen.map((r) => r.mail && r.mail.id).filter(Boolean);
  if (mailIds.length && api.mailCategorie) {
    const c = await api.mailCategorie(mailIds);
    const tekst = $('#betKlaarTekst');
    if (c.aantal) tekst.textContent += ` · ${c.aantal} ${c.aantal === 1 ? 'mail' : 'mails'} gemarkeerd als "Verwerkt in betaalbestand"`;
    else if (c.fout === 'herkoppelen') tekst.textContent += ' · Mails markeren lukte niet: koppel Microsoft opnieuw bij Instellingen';
    else if (c.fout && c.fout !== 'niet gekoppeld') tekst.textContent += ' · Mails markeren lukte niet';
  }
}
function renderKlaar() {
  const box = $('#betKlaar');
  const l = B.laatste;
  box.hidden = !l;
  if (!l) return;
  $('#betKlaarTekst').textContent = `${l.naam} · ${l.aantal} ${l.aantal === 1 ? 'betaling' : 'betalingen'} · ${euro(l.totaal)} · staat in je map Downloads`;
}

/* ---------- Bekende rekeningnummers uit een Rabobank-CSV ---------- */
function leesCsv(tekst) {
  const regels = tekst.split(/\r?\n/).filter(Boolean);
  const kop = regels.shift().split('","').map((x) => x.replace(/"/g, ''));
  const iI = kop.findIndex((k) => /^Tegenrekening IBAN/i.test(k));
  const iN = kop.findIndex((k) => /^Naam tegenpartij/i.test(k));
  const iB = kop.findIndex((k) => /^Bedrag/i.test(k));
  const iC = kop.findIndex((k) => /^Code$/i.test(k));
  const iInc = kop.findIndex((k) => /^Incassant ID/i.test(k));
  if (iI < 0 || iN < 0) return 0;
  let n = 0;
  for (const r of regels) {
    const c = r.replace(/^"|"$/g, '').split('","');
    const iban = ibanSchoon(c[iI]);
    if (!ibanGeldig(iban) || iban === ibanSchoon(S.betaalIban)) continue;
    if (iB >= 0 && !String(c[iB]).startsWith('-')) continue; // alleen afschrijvingen
    if ((iC >= 0 && /^(ei|eb)$/i.test(c[iC])) || (iInc >= 0 && c[iInc])) {
      B.incasso[iban] = (c[iN] || '').trim();
      // Kenmerken als ESPNH00021872 in de omschrijving: zelfde voorvoegsel op een factuur = incasso
      if (!B.incassoPrefix) B.incassoPrefix = {};
      for (const w of c.join(' ').toUpperCase().match(/\b[A-Z]{3,}\d{4,}\b/g) || []) B.incassoPrefix[/^[A-Z]+/.exec(w)[0]] = B.incasso[iban];
    }
    if (!B.bekend[iban]) { B.bekend[iban] = (c[iN] || '').trim(); n++; }
  }
  betSave();
  return n;
}

/* ---------- Reservekopie in Dropbox ---------- */
let laatsteBetKopie = '';
async function betalenReservekopie() {
  if (!api || !api.reservekopie) return;
  const json = JSON.stringify({ versie: 1, datum: new Date().toISOString(), betaald: B.betaald, bekend: B.bekend, incasso: B.incasso, incassoAfzender: B.incassoAfzender, incassoPrefix: B.incassoPrefix, verwerkt: B.verwerkt, todo: (typeof T !== 'undefined' ? T.taken : undefined), tx: (typeof TX !== 'undefined' ? { negeer: TX.negeer, adres: TX.adres } : undefined) });
  if (json.replace(/"datum":"[^"]*"/, '') === laatsteBetKopie) return;
  const r = await api.reservekopie(json, 'betalen');
  if (!r.fout) laatsteBetKopie = json.replace(/"datum":"[^"]*"/, '');
}
// Nieuwe of gewiste computer: het geheugen van Betalen vanzelf terugzetten uit Dropbox.
async function betalenHerstel() {
  if (!api || !api.leesReservekopie) return;
  const leeg = !Object.keys(B.betaald).length && !Object.keys(B.bekend).length && !Object.keys(B.incasso || {}).length;
  if (!leeg) return;
  const json = await api.leesReservekopie('betalen');
  if (!json) return;
  try {
    const d = JSON.parse(json);
    for (const k of ['betaald', 'bekend', 'incasso', 'incassoAfzender', 'incassoPrefix', 'verwerkt']) if (d[k]) B[k] = Object.assign({}, d[k], B[k]);
    if (d.tx && typeof TX !== 'undefined' && !Object.keys(TX.negeer).length && !Object.keys(TX.adres).length) { TX.negeer = d.tx.negeer || {}; TX.adres = d.tx.adres || {}; txSave(); }
    if (Array.isArray(d.todo) && typeof T !== 'undefined' && T.taken.length <= 4) { T.taken = d.todo; T.gestart = true; todoSave(); renderTodo(); }
    betSave(); renderBetalen(); renderIncasso();
    $('#betMsg').textContent = 'Wat je eerder betaalde en welke leveranciers incasseren is teruggezet uit Dropbox.';
  } catch (e) {}
}

/* ---------- Rabobank naast Betalen ---------- */
const raboTab = () => S.tabs.find((x) => /rabo/i.test(x.name + ' ' + x.url));
let raboGeladen = false;
function laadRabo() {
  if (raboGeladen) return;
  raboGeladen = true;
  const t = raboTab();
  makeWeb($('#betRaboPane'), t ? t.url : '', { address: true });
}
/* ---------- Factuur of mail rechts tonen (in plaats van Rabobank; Rabobank blijft op de achtergrond open) ---------- */
let bekekenId = null;
let bekekenWat = null; // 'pdf' als er rechts een factuur staat
let factuurWv = null;
const MAIL_OOG = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
function rechtsTonen(wat, titel) {
  $('#betPanelTitel').textContent = titel;
  $('#betRaboPane').hidden = wat !== 'rabo';
  $('#betRaboFull').hidden = wat !== 'rabo';
  $('#betPdfPane').hidden = wat !== 'pdf';
  $('#betPdfExtern').hidden = wat !== 'pdf';
  $('#betPdfSluit').hidden = wat === 'rabo';
}
async function toonFactuur(r) {
  const url = api.pdfUrl ? await api.pdfUrl(r.pad) : null;
  if (!url) { $('#betMsg').textContent = 'De pdf is niet meer te vinden: ' + (r.bestand || r.pad); return; }
  const pane = $('#betPdfPane');
  if (!factuurWv) {
    pane.innerHTML = '';
    factuurWv = el('webview', { src: url, partition: 'persist:factuur', plugins: true });
    pane.append(factuurWv);
  } else {
    factuurWv.loadURL(url);
  }
  bekekenId = r.id; bekekenWat = 'pdf';
  rechtsTonen('pdf', 'Factuur ' + (r.naam || r.bestand || ''));
  $('#betPdfExtern').onclick = () => api.openBestand(r.pad);
  renderBetalen();
}
/* ---------- Originele mail uitklappen onder de rij (Rabobank blijft rechts staan) ---------- */
const mailOpen = new Set();      // rij-id's die uitgeklapt zijn
const mailCache = {};            // mail-id → { url, link } of { fout }
function wisselMail(r) {
  if (mailOpen.has(r.id)) mailOpen.delete(r.id); else mailOpen.add(r.id);
  renderBetalen();
}
function mailRij(r) {
  const vak = el('div', { class: 'mail-vak' });
  const outlook = el('button', { class: 'btn', disabled: true }, 'Openen in Outlook');
  const kop = el('div', { class: 'mail-kop' },
    el('button', { class: 'btn', onclick: () => wisselMail(r) }, 'Inklappen'), outlook,
    el('span', { class: 'small' }, 'Originele mail van ' + (r.mail.van || r.naam || '') + (r.mail.onderwerp ? ' – ' + r.mail.onderwerp : '')));
  const toon = (res) => {
    vak.innerHTML = '';
    vak.classList.toggle('klein', !res || !!res.fout);
    if (!res || res.fout) { vak.append(el('p', { class: 'small mail-fout' }, 'Kon de mail niet tonen: ' + ((res && res.fout) || 'onbekende fout'))); return; }
    vak.append(el('webview', { src: res.url, partition: 'persist:mailweergave', webpreferences: 'javascript=no' }));
    outlook.disabled = !res.link;
    outlook.onclick = () => res.link && openInOutlook(res.link);
  };
  const c = mailCache[r.mail.id];
  if (c && !c.fout) toon(c);
  else {
    vak.append(el('p', { class: 'small mail-laden' }, 'Mail ophalen…'));
    api.mailWeergave(r.mail.id).then((res) => { mailCache[r.mail.id] = res; if (vak.isConnected) toon(res); });
  }
  return el('tr', { class: 'mailrij' }, el('td', { colspan: '6' }, el('div', { class: 'mail-uit' }, kop, vak)));
}
function sluitFactuur() {
  if (!bekekenWat) return;
  bekekenId = null; bekekenWat = null;
  rechtsTonen('rabo', 'Rabobank');
  renderBetalen();
}
function betLayout() {
  const c = S.betCols || [1.25, 1];
  $('#betSplit').style.gridTemplateColumns = `${c[0]}fr 10px ${c[1]}fr`;
}
function initBetSplit() {
  betLayout();
  const split = $('#betSplit');
  dragHandle($('#betGutter'),
    (e) => ({ x: e.clientX, w: [split.children[0].getBoundingClientRect().width, split.children[2].getBoundingClientRect().width] }),
    (ev, st) => {
      const tot = st.w[0] + st.w[1];
      const l = Math.max(480, Math.min(tot - 320, st.w[0] + (ev.clientX - st.x)));
      S.betCols = [Math.round(l), Math.round(tot - l)];
      betLayout();
    },
    () => { S.betCols = [1.25, 1]; });
  $('#betRaboFull').onclick = () => { const t = raboTab(); open(t ? 'tab-' + t.id : 'browser'); };
  $('#betPdfSluit').onclick = sluitFactuur;
}

/* ---------- Opbouw ---------- */
async function renderRecent() {
  const lijst = $('#betRecent');
  lijst.innerHTML = '';
  const items = await api.recentePdfs();
  const nieuw = items.filter((x) => !B.rijen.some((r) => r.pad === x.pad));
  if (!nieuw.length) { lijst.append(el('li', { class: 'small' }, "Geen nieuwe pdf's in Downloads van de afgelopen 30 dagen.")); return; }
  for (const x of nieuw.slice(0, 12)) {
    const d = new Date(x.tijd);
    lijst.append(el('li', {}, el('button', { class: 'pick', onclick: () => voegToe([x.pad]).then(renderRecent) },
      el('span', { class: 'plus', 'aria-hidden': 'true' }, '+'),
      el('span', { class: 'fn' }, x.naam),
      el('span', { class: 'small' }, d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })))));
  }
}

/* ---------- Facturen uit de mailbox ---------- */
async function zoekInMail(stil) {
  const msg = $('#betMsg');
  const knop = $('#betMail');
  const st = await api.msStatus();
  if (!st.gekoppeld) {
    if (!stil) msg.textContent = 'Koppel eerst je mailbox: Instellingen › Microsoft-koppeling.';
    return;
  }
  knop.disabled = true;
  msg.textContent = 'Bezig met zoeken in je mail…';
  const res = await api.mailFacturen(S.mailDagen || 30);
  knop.disabled = false;
  if (res.fout) { msg.textContent = 'Zoeken in de mail lukte niet: ' + res.fout; B.mailFout = res.fout; betSave(); return; }
  B.mailFout = '';
  B.laatsteMailZoek = Date.now();
  const nieuw = res.bijlagen.filter((b) => !B.verwerkt[b.sleutel]);
  if (!nieuw.length) { msg.textContent = `${res.mails} mails met bijlagen bekeken, geen nieuwe facturen.`; betSave(); return; }
  await voegToe(nieuw, { filter: true });
}

function initBetalen() {
  if (!api || !api.pdfTekst) return;
  const drop = $('#betDrop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    const files = [...e.dataTransfer.files];
    const csv = files.find((f) => /\.csv$/i.test(f.name));
    if (csv) { const n = leesCsv(await csv.text()); $('#betMsg').textContent = n + ' rekeningnummers van eerdere betalingen onthouden, ' + Object.keys(B.incasso).length + ' leveranciers die incasseren.'; renderBetalen(); }
    const paden = files.filter((f) => /\.pdf$/i.test(f.name)).map((f) => api.pad(f)).filter(Boolean);
    if (paden.length) await voegToe(paden);
    renderRecent();
  });
  $('#betMail').onclick = () => zoekInMail(false);
  $('#betKies').onclick = async () => { const p = await api.kiesPdfs(); if (p.length) { await voegToe(p); renderRecent(); } };
  $('#betCsv').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; const n = leesCsv(await f.text()); $('#betMsg').textContent = n + ' rekeningnummers van eerdere betalingen onthouden, ' + Object.keys(B.incasso).length + ' leveranciers die incasseren.'; e.target.value = ''; renderBetalen(); };
  $('#betMaak').onclick = () => maakBetaalbestand().catch((e) => { $('#betFootMsg').textContent = 'Er ging iets mis: ' + e.message; });
  $('#betAlles').onclick = () => { for (const r of B.rijen) if (magMee(r) && !r.incasso && B.bekend[ibanSchoon(r.iban)] && !B.betaald[sleutel(r)]) r.mee = true; betSave(); renderBetalen(); };
  $('#betSleep').addEventListener('dragstart', (e) => { e.preventDefault(); if (B.laatste) api.sleepBestand(B.laatste.pad); });
  $('#betToon').onclick = () => B.laatste && api.toonBestand(B.laatste.pad);
  $('#betRabo').onclick = () => { sluitFactuur(); laadRabo(); const p = $('#betRaboPanel'); p.classList.add('flash'); setTimeout(() => p.classList.remove('flash'), 1200); };
  $('#betSluit').onclick = () => { B.laatste = null; betSave(); renderKlaar(); };
  initBetSplit();
  betalenHerstel();
  renderBetalen();
  renderKlaar();
  renderIncasso();
  if (!B.v073 && B.rijen.length) herlees();
}
// Na een verbeterde herkenning: bestaande facturen in de lijst opnieuw lezen (zelf ingevulde velden blijven staan).
async function herlees() {
  B.v073 = true;
  for (const r of B.rijen) {
    const res = await api.pdfTekst(r.pad);
    if (!res || !res.tekst) continue;
    const f = leesFactuur(res.tekst, S.betaalIban);
    for (const k of ['bedrag', 'nummer', 'kenmerk', 'referentie', 'vervaldatum', 'factuurdatum', 'termijn', 'alBetaald']) {
      if (!r['zelf_' + k] && f[k]) r[k] = f[k];
    }
  }
  betSave();
  renderBetalen();
  $('#betMsg').textContent = 'De facturen in de lijst zijn opnieuw gelezen met de verbeterde herkenning.';
}
function betalenGetoond() {
  if (!api || !api.recentePdfs) return;
  renderBetalen();
  renderRecent();
  laadRabo();
  // Elk uur hooguit één keer vanzelf in de mail zoeken.
  if (api.mailFacturen && (!B.laatsteMailZoek || Date.now() - B.laatsteMailZoek > 3600e3)) zoekInMail(true);
}
initBetalen();
