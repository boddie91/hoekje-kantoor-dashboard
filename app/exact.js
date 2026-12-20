'use strict';
/* Boeking voor Exact Online (v0.13): de uitkomst van de Grootboek Sorteerder als pdf (Excel accepteert Exact niet; verwijderd in v0.15),
   zodat de gebruiker het naar Exact kan slepen in plaats van over te typen.
   Gegevens: { leverancier, factuurnummer, factuurdatum, netto, nietHerkend, regels: [{ grootboek, naam, btw, bedrag }] } */

const bedragNL = (n) => (n < 0 ? '-' : '') + Math.abs(n).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');

// "30.10.2026", "30/10/26", "2026-10-30" -> "30-10-2026"
function datumNL(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[3].padStart(2, '0')}-${m[2].padStart(2, '0')}-${m[1]}`;
  m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})$/);
  if (m) return `${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}-${m[3].length === 2 ? '20' + m[3] : m[3]}`;
  return s;
}

function schoon(d) {
  const tekst = (x, max = 200) => String(x == null ? '' : x).replace(/[\u0000-\u001F]/g, ' ').trim().slice(0, max);
  const getal = (x) => (typeof x === 'number' && isFinite(x) ? Math.round(x * 100) / 100 : 0);
  const regels = (Array.isArray(d && d.regels) ? d.regels : []).slice(0, 200).map((r) => ({
    grootboek: tekst(r.grootboek, 20), naam: tekst(r.naam, 80), btw: tekst(r.btw, 10), bedrag: getal(r.bedrag),
  }));
  const leverancier = tekst(d && d.leverancier, 80);
  const referentie = tekst(d && d.factuurnummer, 40);
  return {
    leverancier,
    referentie,
    omschrijving: [leverancier, referentie].filter(Boolean).join(' '),
    factuurdatum: datumNL(tekst(d && d.factuurdatum, 20)),
    netto: getal(d && d.netto),
    totaalIncl: d && typeof d.totaalIncl === 'number' && isFinite(d.totaalIncl) ? Math.round(d.totaalIncl * 100) / 100 : null,
    nietHerkend: Math.max(0, Math.floor(Number(d && d.nietHerkend) || 0)),
    regels,
  };
}

/* ---------- Pdf (pdf-lib, standaardlettertype Helvetica) ---------- */
// Helvetica kent alleen WinAnsi-tekens; de rest wordt een vraagteken in plaats van een fout.
const winAnsi = (s) => String(s).replace(/[^\x20-\x7E\xA0-\xFF€‘’“”–—…•]/g, '?');

async function maakPdf(b) {
  const { PDFDocument, StandardFonts, rgb } = require('./pdf-lib.min.js');
  const doc = await PDFDocument.create();
  doc.setTitle('Boeking ' + b.omschrijving);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const vet = await doc.embedFont(StandardFonts.HelveticaBold);
  const donker = rgb(0.094, 0.125, 0.169), grijs = rgb(0.29, 0.325, 0.38), lijn = rgb(0.85, 0.87, 0.9);
  let page = doc.addPage([595.28, 841.89]);
  const L = 56, R = 539;
  let y = 780;
  const tekst = (s, x, yy, opt = {}) => page.drawText(winAnsi(s), { x, y: yy, size: opt.size || 11, font: opt.vet ? vet : font, color: opt.kleur || donker });
  const rechts = (s, xr, yy, opt = {}) => { const w = (opt.vet ? vet : font).widthOfTextAtSize(winAnsi(s), opt.size || 11); tekst(s, xr - w, yy, opt); };

  tekst('Boeking voor Exact Online', L, y, { size: 18, vet: true }); y -= 34;
  for (const [k, v] of [['Leverancier', b.leverancier], ['Omschrijving', b.omschrijving], ['Referentie', b.referentie],
    ['Factuurdatum', b.factuurdatum], ['Netto totaalbedrag', 'EUR ' + bedragNL(b.netto)]]) {
    tekst(k, L, y, { kleur: grijs }); tekst(v || '-', L + 130, y, { vet: k === 'Netto totaalbedrag' }); y -= 18;
  }
  if (b.nietHerkend) { y -= 4; tekst(`Let op: ${b.nietHerkend} regel(s) niet herkend; die tellen niet mee.`, L, y, { kleur: rgb(0.7, 0.3, 0.3) }); y -= 18; }
  y -= 16;
  const kop = () => {
    tekst('Grootboek', L, y, { vet: true }); tekst('Omschrijving', L + 80, y, { vet: true }); tekst('Btw-code', L + 330, y, { vet: true }); rechts('Bedrag', R, y, { vet: true });
    y -= 8; page.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: 1, color: donker }); y -= 16;
  };
  kop();
  for (const r of b.regels) {
    if (y < 70) { page = doc.addPage([595.28, 841.89]); y = 780; kop(); }
    tekst(r.grootboek, L, y); tekst(r.naam.slice(0, 40), L + 80, y); tekst(r.btw, L + 330, y); rechts(bedragNL(r.bedrag), R, y);
    y -= 6; page.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: 0.5, color: lijn }); y -= 14;
  }
  y -= 4;
  tekst('Totaal netto', L, y, { vet: true }); rechts(bedragNL(b.netto), R, y, { vet: true });
  return Buffer.from(await doc.save());
}

module.exports = { schoon, maakPdf, bedragNL, datumNL };
