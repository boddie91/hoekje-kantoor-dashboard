'use strict';
/* Inkoopboeking in Exact zelf invullen (v0.17). Draait in het frame FinInvoiceEntry.aspx van Exact (via frame.executeJavaScript).
   Veldnamen komen uit de meting van 19-12-2026 (Instellingen › Exact-scherm meten). Klikt NOOIT op Opslaan: de gebruiker controleert.
   Zoekvelden van Exact (leverancier, grootboek, btw-code) zoeken na het invullen zelf op; we wachten tot het
   bijbehorende _ref-veld gevuld is. */
module.exports = (d) => `(async (d) => {
  const wacht = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);
  const meldingen = [];
  const nl = (n) => Number(n).toFixed(2).replace('.', ',');
  const leesNL = (s) => { const x = parseFloat(String(s || '').replace(/\\./g, '').replace(',', '.')); return isFinite(x) ? x : 0; };

  async function zet(id, waarde) {
    const el = $(id);
    if (!el) { meldingen.push('Veld ' + id + ' niet gevonden'); return false; }
    el.focus();
    el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    el.value = waarde;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Unidentified' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (document.activeElement === el) el.blur();
    else { el.dispatchEvent(new FocusEvent('blur')); el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); }
    await wacht(150);
    return true;
  }
  // Zoekveld (…_alt): invullen en wachten tot Exact het gevonden item toont in …_ref.
  async function zoek(id, waarde, wat) {
    if (!(await zet(id, waarde))) return false;
    const ref = $(id.replace(/_alt$/, '_ref'));
    for (let i = 0; i < 40; i++) {
      if (!ref || (ref.value || '').trim() || (ref.textContent || '').trim()) return true;
      await wacht(150);
    }
    meldingen.push(wat + ' "' + waarde + '" niet gevonden in Exact – kies zelf');
    return false;
  }

  // Nooit een boeking overschrijven waar al iets in staat.
  if (($('Account_Account_alt') && $('Account_Account_alt').value.trim()) || ($('grd_r0_AmountFCDisplay') && $('grd_r0_AmountFCDisplay').value.trim()))
    return { fout: 'Deze boeking in Exact is al (deels) ingevuld. Open een nieuwe, lege inkoopboeking.' };

  // 1. Leverancier eerst: Exact vult daarna soms zelf een standaardregel in, die we hieronder overschrijven.
  if (d.leverancier) { await zoek('Account_Account_alt', d.leverancier, 'Leverancier'); await wacht(1200); }
  // 2. Kop
  if (d.factuurdatum) { await zet('EntryDate', d.factuurdatum); await wacht(600); }
  if (d.omschrijving) await zet('DescriptionHeader', d.omschrijving);
  if (d.referentie) await zet('YourRef', d.referentie);
  // 3. Regels per grootboek
  for (let i = 0; i < d.regels.length; i++) {
    const r = d.regels[i], p = 'grd_r' + i + '_';
    if (!$(p + 'GLAccount_alt')) {
      const knop = $('grd_addnew');
      if (knop) knop.click();
      for (let j = 0; j < 30 && !$(p + 'GLAccount_alt'); j++) await wacht(150);
      if (!$(p + 'GLAccount_alt')) { meldingen.push('Regel ' + (i + 1) + ' kon niet worden toegevoegd'); break; }
    }
    await zoek(p + 'GLAccount_alt', r.grootboek, 'Grootboek');
    await wacht(800); // Exact zet na het grootboek soms zelf een standaard-btw-code; die eerst laten landen
    await zet(p + 'Description', d.omschrijving);
    if (r.btw) await zoek(p + 'VATCode_alt', r.btw, 'Btw-code');
    await wacht(400);
    await zet(p + 'AmountFCDisplay', nl(r.bedrag));
    await wacht(700);
  }
  // Controle: heeft Exact een btw-code of bedrag later nog veranderd? Dan opnieuw zetten (bedrag opnieuw = btw opnieuw berekenen).
  await wacht(1000);
  for (let i = 0; i < d.regels.length; i++) {
    const r = d.regels[i], p = 'grd_r' + i + '_';
    const code = $(p + 'VATCode_alt'), bedrag = $(p + 'AmountFCDisplay');
    let opnieuw = false;
    if (r.btw && code && code.value.trim() !== r.btw) { await zoek(p + 'VATCode_alt', r.btw, 'Btw-code'); await wacht(400); opnieuw = true; }
    if (bedrag && Math.abs(leesNL(bedrag.value) - r.bedrag) > 0.005) opnieuw = true;
    if (opnieuw) { await zet(p + 'AmountFCDisplay', nl(r.bedrag)); await wacht(700); }
  }
  // 4. Factuurbedrag (incl. btw) in de kop = regels + btw die Exact zelf heeft berekend, als het nog leeg is.
  await wacht(800);
  let netto = 0, btw = 0;
  for (let i = 0; $('grd_r' + i + '_AmountFCDisplay'); i++) {
    netto += leesNL($('grd_r' + i + '_AmountFCDisplay').value);
    btw += leesNL($('grd_r' + i + '_AmountVAT') && $('grd_r' + i + '_AmountVAT').value);
  }
  const kop = $('AmountFCHeader');
  const berekend = Math.round((netto + btw) * 100) / 100;
  // Kop = het bedrag dat op de factuur staat (incl. btw). Zo laat Exact zelf zien of de btw klopt.
  const factuurbedrag = d.totaalIncl || berekend;
  if (kop && !leesNL(kop.value) && netto) await zet('AmountFCHeader', nl(factuurbedrag));
  const verschil = d.totaalIncl ? Math.round((d.totaalIncl - berekend) * 100) / 100 : null;
  if (verschil && Math.abs(verschil) >= 0.02) meldingen.push('Exact komt op € ' + nl(berekend) + ' (btw € ' + nl(btw) + '), de factuur op € ' + nl(d.totaalIncl) + ': controleer de btw-codes');
  return { meldingen, regels: d.regels.length, factuurbedrag, uitFactuur: !!d.totaalIncl, btw: Math.round(btw * 100) / 100 };
})(${JSON.stringify(d)})`;
