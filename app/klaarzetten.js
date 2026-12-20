'use strict';
/* Klaar voor Exact (v0.19): facturen van leveranciers uit de Grootboek Sorteerder (bijv. Bidfood, Horesca) worden uit de
   mailbox gehaald en automatisch gesorteerd (window.grootboekSorteerPdf in de Sorteerder, met de nieuwste regels).
   Per factuur: "Zet in Exact", de pdf los om te slepen, en "Openen" om niet-herkende regels in de Sorteerder toe te wijzen.
   Zoekt bij het opstarten en elke 30 minuten. Gegevens: localStorage hoekje-kantoor-klaarzetten. */

const KZ_STORE = 'hoekje-kantoor-klaarzetten';
function kzLoad() {
  try { return Object.assign({ items: [], gezien: {}, laatste: 0 }, JSON.parse(localStorage.getItem(KZ_STORE) || '{}')); }
  catch (e) { return { items: [], gezien: {}, laatste: 0 }; }
}
let KZ = kzLoad();
function kzSave() { try { localStorage.setItem(KZ_STORE, JSON.stringify(KZ)); } catch (e) {} }
let kzBezig = false;
let kzStatus = '';

const KZ_ICON = {
  oog: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  print: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 14h12v7H6z"/></svg>',
};
const kzNaam = (r) => [r.leverancier, r.factuurnummer].filter(Boolean).join(' ') || 'Factuur';

async function kzSorteerder() {
  ensureLoaded('gb');
  for (let i = 0; i < 40; i++) {
    const wv = $('#gbMini webview');
    if (wv && wv.dataset.ready) {
      try { if (await wv.executeJavaScript("typeof window.grootboekSorteerPdf === 'function'")) return wv; } catch (e) {}
    }
    await wacht(500);
  }
  return null;
}
async function kzSorteer(wv, it) {
  const b64 = await window.hoekje.kbPdf64(it.pad);
  if (!b64) return { fout: 'pdf niet gevonden' };
  return wv.executeJavaScript(`window.grootboekSorteerPdf(${JSON.stringify(b64)}, ${JSON.stringify(it.naam)}, ${JSON.stringify(it.afzender || '')})`);
}

async function klaarZoek(handmatig) {
  const api = window.hoekje;
  if (kzBezig || !api || !api.mailFacturen || !api.msStatus) return;
  const st = await api.msStatus();
  if (!st.gekoppeld) { kzStatus = 'Koppel Microsoft bij Instellingen om facturen uit je mail klaar te zetten.'; renderKlaarLijst(); return; }
  kzBezig = true;
  kzStatus = 'Bezig met zoeken in je mail…';
  renderKlaarLijst();
  try {
    const wv = await kzSorteerder();
    if (!wv) { kzStatus = 'De Grootboek Sorteerder is nog niet bijgewerkt of niet geladen. Vernieuw hem en probeer het opnieuw.'; return; }
    const leveranciers = JSON.parse((await wv.executeJavaScript("localStorage.getItem('grootboek-sorteerder-leveranciers')")) || '[]')
      .map((s) => String(s.name || '').toLowerCase()).filter(Boolean);
    const lijktLeverancier = (t) => leveranciers.some((n) => t.includes(n) || ((n.split(/\s+/)[0] || '').length >= 4 && t.includes(n.split(/\s+/)[0])));

    // Eerst de facturen die er al staan opnieuw sorteren: regels kunnen intussen zijn aangevuld.
    for (const it of KZ.items.filter((x) => x.status === 'klaar')) {
      const r = await kzSorteer(wv, it);
      if (r && !r.fout) it.res = r;
    }

    const res = await api.mailFacturen(KZ.laatste ? 14 : 30);
    if (res.fout) { kzStatus = 'Zoeken in de mail lukte niet: ' + res.fout; return; }
    let nieuw = 0;
    for (const b of res.bijlagen || []) {
      if (KZ.gezien[b.sleutel]) continue;
      const afzender = [b.van, b.vanAdres, b.onderwerp].join(' ').toLowerCase();
      if (!lijktLeverancier(afzender)) continue;
      const it = { id: b.sleutel, toegevoegd: Date.now(), pad: b.pad, naam: b.naam, mailId: b.mailId || '', van: b.van, datum: b.datum, afzender, status: 'klaar' };
      const r = await kzSorteer(wv, it);
      KZ.gezien[b.sleutel] = Date.now();
      // Alleen echte facturen van een bekende leverancier (bijv. geen algemene voorwaarden of een overzicht).
      if (!r || (r.fout && r.fout !== 'geen regels herkend')) continue;
      it.res = r.fout ? { leverancier: r.leverancier, regels: [], nietHerkend: 0 } : r;
      if (r.fout) { it.status = 'fout'; it.fout = 'Geen regels herkend – open in de Sorteerder'; }
      // Dezelfde factuur twee keer gemaild: niet dubbel klaarzetten.
      if (it.res.factuurnummer && KZ.items.some((x) => x.res && x.res.factuurnummer === it.res.factuurnummer && x.res.leverancier === it.res.leverancier)) continue;
      KZ.items.unshift(it);
      nieuw++;
    }
    // Opruimen: ingevulde facturen na 7 dagen weg; "gezien" na 120 dagen vergeten.
    const nu = Date.now();
    KZ.items = KZ.items.filter((x) => x.status !== 'ingevuld' || nu - (x.ingevuld || 0) < 7 * 864e5).slice(0, 60);
    for (const k of Object.keys(KZ.gezien)) if (nu - KZ.gezien[k] > 120 * 864e5) delete KZ.gezien[k];
    KZ.laatste = nu;
    kzStatus = 'Laatst gezocht om ' + new Date().toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' }) + (nieuw ? ` · ${nieuw} nieuw` : '');
    if (nieuw && !handmatig) {
      const tekst = `${nieuw} nieuwe ${nieuw === 1 ? 'factuur staat' : 'facturen staan'} klaar voor Exact`;
      toast(tekst);
      api.melding && api.melding('Hoekje kantoor', tekst);
    }
  } catch (e) {
    kzStatus = 'Er ging iets mis bij het klaarzetten.';
  } finally {
    kzBezig = false;
    kzSave();
    renderKlaarLijst();
  }
}

async function kzZetInExact(it, knop) {
  knop.disabled = true;
  knop.textContent = 'Bezig…';
  try {
    // Vlak voor het invullen opnieuw sorteren, met de nieuwste regels.
    const wv = await kzSorteerder();
    if (wv) { const r = await kzSorteer(wv, it); if (r && !r.fout) { it.res = r; kzSave(); } }
    if (it.res.nietHerkend) {
      toast(`${it.res.nietHerkend} ${it.res.nietHerkend === 1 ? 'regel is' : 'regels zijn'} nog niet herkend. Klik op "Openen", wijs ze toe in de Sorteerder en gebruik daarna "Invullen in Exact" in de blauwe balk.`, true);
      return;
    }
    if (await vulExactIn(it.res)) {
      it.status = 'ingevuld'; it.ingevuld = Date.now(); kzSave();
      if (typeof activiteit === 'function') activiteit('In Exact gezet: ' + kzNaam(it.res), 'overzicht');
    }
  } finally { renderKlaarLijst(); }
}
// Na "Invullen in Exact" vanuit de balk: dezelfde factuur in de lijst ook als ingevuld markeren.
function kzMarkeerIngevuld(res) {
  const it = KZ.items.find((x) => x.status !== 'ingevuld' && x.res && x.res.leverancier === res.leverancier && x.res.factuurnummer && x.res.factuurnummer === res.factuurnummer);
  if (it) { it.status = 'ingevuld'; it.ingevuld = Date.now(); kzSave(); renderKlaarLijst(); }
}

function renderKlaarLijst() {
  const box = $('#klaarLijst');
  if (!box) return;
  const open = KZ.items.filter((x) => x.status !== 'ingevuld').length;
  $('#klaarTel').textContent = open;
  if (window.hoekje && window.hoekje.trayTekst) window.hoekje.trayTekst(open ? `${open} ${open === 1 ? 'factuur' : 'facturen'} klaar voor Exact` : '');
  $('#klaarStatus').textContent = kzStatus;
  $('#klaarZoek').disabled = kzBezig;
  $('#klaarToon').hidden = !KZ.items.length;
  const ul = $('#klaarItems');
  ul.innerHTML = '';
  for (const it of KZ.items) {
    const r = it.res || {};
    const sub = [r.factuurdatum, r.netto != null ? '€ ' + bedragNL(r.netto) + ' netto' : '', it.van ? 'mail van ' + it.van : ''].filter(Boolean).join(' · ');
    const pdf = el('div', { class: 'chip-file mini', draggable: 'true', title: 'Sleep de pdf naar Exact (bijlage)' }, 'Pdf');
    pdf.addEventListener('dragstart', (e) => { e.preventDefault(); window.hoekje.kbSleep(it.pad); });
    const knop = el('button', { class: 'btn primary', title: 'Vult de open, lege inkoopboeking in Exact in. Je controleert zelf en klikt zelf op Opslaan.' }, 'Zet in Exact');
    knop.onclick = () => kzZetInExact(it, knop);
    const waarschuwing = it.status === 'fout' ? it.fout : r.nietHerkend ? `${r.nietHerkend} ${r.nietHerkend === 1 ? 'regel' : 'regels'} niet herkend` : '';
    ul.append(el('li', { class: it.status === 'ingevuld' ? 'klaar-li gedaan' : 'klaar-li' },
      el('div', { class: 'grow' },
        el('strong', {}, kzNaam(r)),
        el('span', { class: 'small' }, sub),
        waarschuwing ? el('span', { class: 'small warn' }, waarschuwing) : '',
        it.status === 'ingevuld' ? el('span', { class: 'small ok' }, 'In Exact gezet') : ''),
      it.status === 'klaar' ? knop : '',
      pdf,
      el('button', { class: 'icon', 'aria-label': 'Originele factuur bekijken', title: 'Originele factuur bekijken', html: KZ_ICON.oog, onclick: () => window.hoekje.pdfBekijk(it.pad) }),
      el('button', { class: 'icon', 'aria-label': 'Originele factuur printen', title: 'Originele factuur printen', html: KZ_ICON.print, onclick: () => window.hoekje.pdfPrint(it.pad) }),
      el('button', { class: 'btn', title: 'Openen in de Grootboek Sorteerder', onclick: () => naarGrootboek({ pad: it.pad, naam: it.naam }, true) }, 'Openen'),
      el('button', { class: 'icon', 'aria-label': 'Uit de lijst halen', title: 'Uit de lijst halen', html: KB_ICON.weg,
        onclick: () => { KZ.items = KZ.items.filter((x) => x !== it); kzSave(); renderKlaarLijst(); } })));
  }
  if (!KZ.items.length) ul.append(el('li', { class: 'small' }, 'Geen facturen klaar. Nieuwe facturen van je leveranciers verschijnen hier vanzelf.'));
}

(function kzStart() {
  if (!$('#klaarLijst')) return;
  $('#klaarZoek').onclick = (e) => { e.preventDefault(); klaarZoek(true); };
  $('#klaarToon').onclick = (e) => { e.preventDefault(); open('grootboek'); };
  renderKlaarLijst();
  setTimeout(() => klaarZoek(false), 25000);
  setInterval(() => klaarZoek(false), 30 * 60 * 1000);
})();
