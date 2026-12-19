'use strict';
/* Exact-scherm meten (v0.16): legt vast welke invoervelden en knoppen het geopende Exact-scherm heeft (in alle frames),
   zodat het dashboard later een inkoopboeking zelf kan invullen. Bewaart GEEN ingevulde waarden, alleen of een veld gevuld is. */
module.exports = `(() => {
  const zichtbaar = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const tekst = (s, n = 80) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, n);
  const label = (el) => {
    if (el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) return tekst(l.textContent); }
    const l = el.closest('label'); if (l) return tekst(l.textContent);
    const td = el.closest('td'); if (td && td.previousElementSibling) return tekst(td.previousElementSibling.textContent);
    return '';
  };
  const kolomkop = (el) => {
    const td = el.closest('td,th'); const tabel = el.closest('table');
    if (!td || !tabel) return '';
    const kop = tabel.querySelector('thead tr, tr');
    const cel = kop && kop.children[td.cellIndex];
    return cel ? tekst(cel.textContent, 40) : '';
  };
  const velden = [...document.querySelectorAll('input, select, textarea, [contenteditable=true]')]
    .filter((el) => el.type !== 'hidden' && zichtbaar(el)).slice(0, 400).map((el) => {
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(), type: el.type || '', id: el.id || '', name: el.getAttribute('name') || '',
        klasse: tekst(el.className, 60), label: label(el), kolom: kolomkop(el), aria: tekst(el.getAttribute('aria-label')),
        placeholder: tekst(el.placeholder), titel: tekst(el.title), gevuld: !!(el.value || '').length,
        opties: el.tagName === 'SELECT' ? [...el.options].slice(0, 30).map((o) => tekst(o.textContent, 40)) : undefined,
        tabelRij: el.closest('tr') ? el.closest('tr').rowIndex : undefined,
        plek: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
      };
    });
  const knoppen = [...document.querySelectorAll('button, input[type=button], input[type=submit], a[onclick], a[href^="javascript"], [role=button]')]
    .filter(zichtbaar).slice(0, 150).map((el) => ({ tag: el.tagName.toLowerCase(), id: el.id || '', name: el.getAttribute('name') || '',
      tekst: tekst(el.textContent || el.value, 50), titel: tekst(el.title), aria: tekst(el.getAttribute('aria-label')) }));
  return { url: location.origin + location.pathname, titel: tekst(document.title), velden, knoppen };
})()`;
