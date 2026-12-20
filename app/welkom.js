'use strict';
/* Welkom terug (v0.20): na minstens 2 uur weg (venster dicht, verborgen of computer uit) een overzicht van wat er
   nieuw is: te betalen facturen, facturen klaar voor Exact, wat vandaag moet, en waar je gebleven was.
   Ook het activiteitenlogboek ("hier was je gebleven") staat hier. Gegevens: localStorage hoekje-kantoor-welkom. */

const WK_STORE = 'hoekje-kantoor-welkom';
function wkLoad() {
  try { return Object.assign({ gezien: 0, scherm: 'overzicht', activiteit: [] }, JSON.parse(localStorage.getItem(WK_STORE) || '{}')); }
  catch (e) { return { gezien: 0, scherm: 'overzicht', activiteit: [] }; }
}
let WK = wkLoad();
function wkSave() { try { localStorage.setItem(WK_STORE, JSON.stringify(WK)); } catch (e) {} }
const WK_WEG = 2 * 3600e3; // zo lang weg voordat het welkom verschijnt

// Belangrijke handelingen onthouden, voor "hier was je gebleven".
function activiteit(tekst, scherm) {
  WK.activiteit.unshift({ tijd: Date.now(), tekst: String(tekst).slice(0, 140), scherm: scherm || '' });
  WK.activiteit = WK.activiteit.slice(0, 30);
  wkSave();
}
const WK_NAMEN = { overzicht: 'het overzicht', betalen: 'Betalen', transacties: 'Transacties koppelen', instellingen: 'Instellingen', exact: 'Exact Online', outlook: 'Outlook', grootboek: 'de Grootboek Sorteerder' };
function welkomScherm(id) { if (id && id !== WK.scherm) { WK.scherm = id; wkSave(); } }

// Bijhouden wanneer het venster voor het laatst zichtbaar was.
function wkZichtbaar() { return document.visibilityState === 'visible'; }
setInterval(() => { if (wkZichtbaar()) { WK.gezien = Date.now(); wkSave(); } }, 60e3);
document.addEventListener('visibilitychange', () => { if (!wkZichtbaar()) { WK.gezien = Date.now(); wkSave(); } });

const wkTijd = (t) => {
  const d = new Date(t), nu = new Date();
  const tijd = d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === nu.toDateString()) return 'vandaag ' + tijd;
  const gisteren = new Date(nu); gisteren.setDate(nu.getDate() - 1);
  if (d.toDateString() === gisteren.toDateString()) return 'gisteren ' + tijd;
  return d.toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + tijd;
};
const wkGroet = () => { const u = new Date().getHours(); return u < 6 ? 'Goedenacht' : u < 12 ? 'Goedemorgen' : u < 18 ? 'Goedemiddag' : 'Goedenavond'; };

function wkBlok(titel, regels, knop) {
  return el('section', { class: 'wk-blok' }, el('h3', {}, titel), el('ul', {}, ...regels.map((r) => el('li', {}, r))), knop || '');
}

function toonWelkom(sinds) {
  const dlg = $('#welkom');
  if (!dlg || dlg.open) return;
  const inhoud = $('#welkomInhoud');
  inhoud.innerHTML = '';
  const naar = (fn) => () => { dlg.close(); fn(); };
  let iets = false;

  // Nieuw te betalen
  if (typeof B !== 'undefined') {
    const alle = B.rijen.filter((r) => !r.incasso && !r.alBetaald);
    const nieuw = alle.filter((r) => (r.toegevoegd || 0) > sinds);
    if (nieuw.length || alle.length) {
      iets = true;
      const regels = nieuw.slice(0, 5).map((r) => `${r.naam || r.bestand} · ${euro(r.bedrag)}${r.datum ? ' · uiterlijk ' + nlDatum(r.datum) : ''}`);
      if (nieuw.length > 5) regels.push(`en nog ${nieuw.length - 5}`);
      const laat = alle.filter((r) => r.telaat || (r.datum && r.datum <= iso(vandaag()))).length;
      regels.push(`In totaal ${alle.length} te betalen${laat ? `, waarvan ${laat} vandaag of te laat` : ''}`);
      inhoud.append(wkBlok(nieuw.length ? `${nieuw.length} ${nieuw.length === 1 ? 'nieuwe factuur' : 'nieuwe facturen'} om te betalen` : 'Te betalen', regels,
        el('button', { class: 'btn', onclick: naar(() => open('betalen')) }, 'Naar Betalen')));
    }
  }
  // Klaar voor Exact
  if (typeof KZ !== 'undefined') {
    const klaar = KZ.items.filter((x) => x.status !== 'ingevuld');
    const nieuw = klaar.filter((x) => (x.toegevoegd || 0) > sinds);
    if (klaar.length) {
      iets = true;
      const regels = (nieuw.length ? nieuw : klaar).slice(0, 5).map((x) => {
        const r = x.res || {};
        return `${kzNaam(r)}${r.netto != null ? ' · € ' + bedragNL(r.netto) + ' netto' : ''}${r.nietHerkend ? ` · ${r.nietHerkend} niet herkend` : ''}`;
      });
      if (nieuw.length && klaar.length > nieuw.length) regels.push(`en ${klaar.length - nieuw.length} van eerder`);
      inhoud.append(wkBlok(nieuw.length ? `${nieuw.length} ${nieuw.length === 1 ? 'factuur' : 'facturen'} gesorteerd en klaar voor Exact` : `${klaar.length} ${klaar.length === 1 ? 'factuur' : 'facturen'} klaar voor Exact`, regels,
        el('button', { class: 'btn', onclick: naar(() => { open('grootboek'); const l = $('#klaarLijst'); if (l) l.open = true; }) }, 'Naar de lijst')));
    }
  }
  // Wat vandaag moet (to-do)
  if (typeof T !== 'undefined') {
    const nu = iso(vandaag());
    const regels = [];
    if (typeof autoTaken === 'function') for (const a of autoTaken()) if (a.laat && a.key !== 'betalen') regels.push(a.tekst);
    for (const t of T.taken) if (!t.klaar && t.datum && t.datum <= nu) regels.push(t.tekst + (t.datum < nu ? ' (te laat)' : ''));
    if (regels.length) { iets = true; inhoud.append(wkBlok('Vandaag op je lijst', regels.slice(0, 6))); }
  }
  // Hier was je gebleven
  const recent = WK.activiteit.filter((a) => a.tijd > Date.now() - 14 * 864e5).slice(0, 3);
  const scherm = WK.scherm && WK.scherm !== 'overzicht' ? WK.scherm : '';
  if (recent.length || scherm) {
    iets = true;
    const regels = recent.map((a) => `${wkTijd(a.tijd)}: ${a.tekst}`);
    if (scherm) regels.push(`Je was het laatst bij ${WK_NAMEN[scherm] || 'een website'}`);
    inhoud.append(wkBlok('Hier was je gebleven', regels,
      scherm ? el('button', { class: 'btn', onclick: naar(() => open(scherm)) }, 'Verder waar ik was') : ''));
  }
  if (!iets) return;
  $('#welkomTitel').textContent = `${wkGroet()}, welkom terug`;
  $('#welkomSinds').textContent = sinds ? 'Sinds je vorige bezoek, ' + wkTijd(sinds) : '';
  dlg.showModal();
}

function welkomControleer() {
  const sinds = WK.gezien;
  WK.gezien = Date.now();
  wkSave();
  // Eerst even wachten: Betalen, Klaar voor Exact en de to-do-lijst moeten geladen zijn.
  if (sinds && Date.now() - sinds > WK_WEG) setTimeout(() => toonWelkom(sinds), 1500);
}

(function wkStart() {
  const dlg = $('#welkom');
  if (!dlg) return;
  $('#welkomSluit').onclick = () => dlg.close();
  if (wkZichtbaar()) welkomControleer();
  if (window.hoekje && window.hoekje.opVensterGetoond) window.hoekje.opVensterGetoond(welkomControleer);
})();
