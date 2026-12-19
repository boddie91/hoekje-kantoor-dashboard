'use strict';
/* Boeking voor Exact Online (v0.13): de uitkomst van de Grootboek Sorteerder als pdf en als Excel-bestand (.xlsx),
   zodat de gebruiker het naar Exact kan slepen in plaats van over te typen.
   Gegevens: { leverancier, factuurnummer, factuurdatum, netto, nietHerkend, regels: [{ grootboek, naam, btw, bedrag }] } */
const zlib = require('zlib');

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

/* ---------- Excel (.xlsx, zelf ingepakt: geen extra bibliotheek nodig) ---------- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

function zip(bestanden) {
  const delen = [], centraal = [];
  let offset = 0;
  for (const [naam, inhoud] of bestanden) {
    const data = Buffer.from(inhoud, 'utf8');
    const comp = zlib.deflateRawSync(data);
    const nm = Buffer.from(naam, 'utf8');
    const crc = crc32(data);
    const kop = Buffer.alloc(30);
    kop.writeUInt32LE(0x04034b50, 0); kop.writeUInt16LE(20, 4); kop.writeUInt16LE(0x0800, 6); kop.writeUInt16LE(8, 8);
    kop.writeUInt16LE(0, 10); kop.writeUInt16LE(0x21, 12); kop.writeUInt32LE(crc, 14);
    kop.writeUInt32LE(comp.length, 18); kop.writeUInt32LE(data.length, 22); kop.writeUInt16LE(nm.length, 26); kop.writeUInt16LE(0, 28);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(offset, 42);
    delen.push(kop, nm, comp);
    centraal.push(c, nm);
    offset += kop.length + nm.length + comp.length;
  }
  const cd = Buffer.concat(centraal);
  const eind = Buffer.alloc(22);
  eind.writeUInt32LE(0x06054b50, 0); eind.writeUInt16LE(bestanden.length, 8); eind.writeUInt16LE(bestanden.length, 10);
  eind.writeUInt32LE(cd.length, 12); eind.writeUInt32LE(offset, 16);
  return Buffer.concat([...delen, cd, eind]);
}

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function kolom(i) { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; }

function maakXlsx(b) {
  // Stijlen: 0 = gewoon, 1 = vet, 2 = bedrag (#.##0,00), 3 = vet bedrag
  const rijen = [
    [['Leverancier', 1], b.leverancier],
    [['Omschrijving', 1], b.omschrijving],
    [['Referentie', 1], b.referentie],
    [['Factuurdatum', 1], b.factuurdatum],
    [['Netto totaalbedrag', 1], [b.netto, 3]],
    [],
    [['Grootboek', 1], ['Omschrijving', 1], ['Btw-code', 1], ['Bedrag', 1]],
    ...b.regels.map((r) => [r.grootboek, r.naam, r.btw, [r.bedrag, 2]]),
  ];
  if (b.nietHerkend) rijen.push([], [`Let op: ${b.nietHerkend} regel(s) niet herkend; die tellen niet mee.`]);
  const cel = (v, ri, ci) => {
    const [waarde, stijl] = Array.isArray(v) ? v : [v, 0];
    const ref = kolom(ci) + (ri + 1);
    const s = stijl ? ` s="${stijl}"` : '';
    if (typeof waarde === 'number') return `<c r="${ref}"${s}><v>${waarde}</v></c>`;
    if (waarde === '' || waarde == null) return '';
    // Grootboeknummers als tekst, zodat voorloopnullen blijven staan.
    return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${xmlEsc(waarde)}</t></is></c>`;
  };
  const sheetData = rijen.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => cel(v, ri, ci)).join('')}</row>`).join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="20" customWidth="1"/><col min="2" max="2" width="36" customWidth="1"/><col min="3" max="3" width="12" customWidth="1"/><col min="4" max="4" width="14" customWidth="1"/></cols><sheetData>${sheetData}</sheetData></worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="4" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  return zip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Boeking" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/worksheets/sheet1.xml', sheet],
    ['xl/styles.xml', styles],
  ]);
}

module.exports = { schoon, maakPdf, maakXlsx, bedragNL, datumNL };
