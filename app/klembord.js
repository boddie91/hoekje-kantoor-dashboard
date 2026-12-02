'use strict';
/* Klembord (v0.10): brede balk bovenaan. Elke download verschijnt hier vanzelf; je kunt ook zelf bestanden
   hierheen slepen. Per bestand: slepen, kopiëren (plakken met Ctrl+V), opslaan in Dropbox en weghalen.
   Weghalen haalt het bestand alleen van het klembord; het bestand zelf blijft staan. */

const KB_STORE = 'hoekje-kantoor-klembord';
function kbLoad() {
  try { return Object.assign({ items: [], dicht: false }, JSON.parse(localStorage.getItem(KB_STORE) || '{}')); }
  catch (e) { return { items: [], dicht: false }; }
}
let KB = kbLoad();
function kbSave() { try { localStorage.setItem(KB_STORE, JSON.stringify(KB)); } catch (e) {} }

const KB_ICON = {
  kopie: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>',
  dropbox: '<svg viewBox="0 0 24 24"><path d="M7 4l5 3.2L7 10.4 2 7.2z"/><path d="M17 4l5 3.2-5 3.2-5-3.2z"/><path d="M2 13.6l5-3.2 5 3.2-5 3.2z"/><path d="M22 13.6l-5-3.2-5 3.2 5 3.2z"/><path d="M7 18l5 3 5-3"/></svg>',
  weg: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12"/><path d="M18 6L6 18"/></svg>',
  map: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  vink: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>',
};
function kbSoort(naam) {
  const e = (naam.split('.').pop() || '').toLowerCase();
  if (e === 'pdf') return { label: 'PDF', kleur: '#B34D4D' };
  if (['csv', 'xlsx', 'xls'].includes(e)) return { label: e.toUpperCase(), kleur: '#3D6B5C' };
  if (['xml'].includes(e)) return { label: 'XML', kleur: '#9A6A12' };
  if (['doc', 'docx'].includes(e)) return { label: 'DOC', kleur: '#2456C8' };
  if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(e)) return { label: 'IMG', kleur: '#6B4FA8' };
  if (['zip'].includes(e)) return { label: 'ZIP', kleur: '#4A5361' };
  return { label: (e || '?').slice(0, 4).toUpperCase(), kleur: '#4A5361' };
}
const kbGrootte = (n) => (!n ? '' : n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + ' kB' : (n / 1024 / 1024).toFixed(1).replace('.', ',') + ' MB');
function kbTijd(t) {
  const d = new Date(t), nu = new Date();
  const tijd = d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === nu.toDateString() ? tijd : d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' }) + ' ' + tijd;
}
function kbBronNaam(host) {
  if (!host) return '';
  if (/rabobank/i.test(host)) return 'Rabobank';
  if (/outlook|office|live\.com/i.test(host)) return 'Outlook';
  if (/exactonline/i.test(host)) return 'Exact';
  if (/kpn/i.test(host)) return 'KPN';
  if (/dropbox/i.test(host)) return 'Dropbox';
  return host;
}

function kbToevoegen(d, openklappen = true) {
  KB.items = KB.items.filter((x) => x.pad !== d.pad);
  KB.items.unshift({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), pad: d.pad, naam: d.naam, grootte: d.grootte || 0, bron: d.bron || '', tijd: d.tijd || Date.now() });
  KB.items = KB.items.slice(0, 30);
  if (openklappen) KB.dicht = false;
  kbSave();
  renderKlembord();
  const eerste = $('#kbLijst li');
  if (eerste) { eerste.classList.add('nieuw'); setTimeout(() => eerste.classList.remove('nieuw'), 1600); }
}
function kbWeg(it) { KB.items = KB.items.filter((x) => x.id !== it.id); kbSave(); renderKlembord(); }

/* Slimme knop per soort bestand */
async function kbNaarTransacties(it) {
  const buf = await api.kbLees(it.pad);
  if (!buf) { toast('Het bestand kon niet worden gelezen.', true); return; }
  open('transacties');
  txCsv(new File([buf], it.naam));
}
async function kbNaarBetalen(it) {
  open('betalen');
  await voegToe([it.pad]);
}
function kbActies(it) {
  const e = (it.naam.split('.').pop() || '').toLowerCase();
  const uit = [];
  if (e === 'csv' && typeof txCsv === 'function') uit.push(['Facturen zoeken', () => kbNaarTransacties(it), 'Transacties koppelen: zoek bij deze afschrijvingen de facturen']);
  if (e === 'pdf') {
    uit.push(['Grootboek', () => naarGrootboek({ pad: it.pad, naam: it.naam }, true), 'Openen in de Grootboek Sorteerder']);
    if (typeof voegToe === 'function') uit.push(['Betalen', () => kbNaarBetalen(it), 'Als te betalen factuur toevoegen']);
  }
  return uit;
}

function renderKlembord() {
  const bar = $('#klembord');
  const n = KB.items.length;
  $('#kbTel').textContent = n;
  $('#kbKnop').hidden = !n;
  bar.hidden = !n || KB.dicht;
  $('#kbKnop').setAttribute('aria-expanded', String(!bar.hidden));
  const ul = $('#kbLijst');
  ul.innerHTML = '';
  for (const it of KB.items) {
    const s = kbSoort(it.naam);
    const kaart = el('li', { class: 'kb-item', draggable: 'true', title: 'Sleep naar waar je het nodig hebt · dubbelklik om te openen' });
    kaart.addEventListener('dragstart', (e) => { e.preventDefault(); api.kbSleep(it.pad); });
    kaart.addEventListener('dblclick', () => api.kbOpen(it.pad));
    const icoon = (naam, label, fn, extra = '') => el('button', { class: 'icon kb-i ' + extra, type: 'button', 'aria-label': label + ': ' + it.naam, title: label, html: KB_ICON[naam], onclick: (ev) => { ev.stopPropagation(); fn(ev.currentTarget); } });
    kaart.append(
      el('div', { class: 'kb-boven' },
        el('span', { class: 'kb-soort', style: 'background:' + s.kleur, 'aria-hidden': 'true' }, s.label),
        el('div', { class: 'kb-tekst' },
          el('button', { class: 'kb-naam', type: 'button', title: it.naam + ' (openen)', onclick: () => api.kbOpen(it.pad) }, it.naam),
          el('span', { class: 'small' }, [kbBronNaam(it.bron), kbTijd(it.tijd), kbGrootte(it.grootte)].filter(Boolean).join(' · ')))),
      el('div', { class: 'kb-onder' },
        ...kbActies(it).map(([t, fn, tip]) => el('button', { class: 'btn kb-actie', type: 'button', title: tip, onclick: (ev) => { ev.stopPropagation(); fn(); } }, t)),
        el('span', { class: 'kb-ruimte' }),
        icoon('kopie', 'Kopiëren (plakken met Ctrl+V)', async () => { if (await api.kbKopieer(it.pad)) toast('Gekopieerd. Plak het met Ctrl+V in een map of mail.'); else toast('Het bestand bestaat niet meer.', true); }),
        icoon('dropbox', it.dropbox ? 'Opgeslagen in Dropbox · nog een keer opslaan' : 'Opslaan in Dropbox', async () => {
          const r = await api.kbDropbox(it.pad);
          if (r.fout) toast(r.fout, true);
          else if (r.pad) { it.dropbox = r.dropbox; kbSave(); renderKlembord(); toast((r.dropbox ? 'Opgeslagen in Dropbox: ' : 'Opgeslagen: ') + r.pad.split(/[\\/]/).slice(-2).join('\\')); }
        }, it.dropbox ? 'gedaan' : ''),
        icoon('map', 'Toon in map', () => api.kbToon(it.pad)),
        icoon('weg', 'Van het klembord halen (het bestand blijft bestaan)', () => kbWeg(it))));
    ul.append(kaart);
  }
}

function initKlembord() {
  if (!api || !api.opDownload) return;
  api.opDownload((d) => kbToevoegen(d));
  $('#kbKnop').onclick = () => { KB.dicht = !$('#klembord').hidden; kbSave(); renderKlembord(); };
  $('#kbDicht').onclick = () => { KB.dicht = true; kbSave(); renderKlembord(); };
  let leegArmed = false;
  $('#kbLeeg').onclick = () => {
    if (!leegArmed) { leegArmed = true; $('#kbLeeg').textContent = 'Zeker weten?'; setTimeout(() => { leegArmed = false; $('#kbLeeg').textContent = 'Alles weghalen'; }, 3000); return; }
    KB.items = []; kbSave(); renderKlembord();
  };
  // Zelf bestanden op de balk slepen (bijv. uit Verkenner).
  const bar = $('#klembord');
  bar.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); bar.classList.add('over'); } });
  bar.addEventListener('dragleave', (e) => { if (!bar.contains(e.relatedTarget)) bar.classList.remove('over'); });
  bar.addEventListener('drop', (e) => {
    e.preventDefault(); bar.classList.remove('over');
    for (const f of [...e.dataTransfer.files].reverse()) {
      const p = api.pad(f);
      if (p && !KB.items.some((x) => x.pad === p)) kbToevoegen({ pad: p, naam: f.name, grootte: f.size, bron: '', tijd: Date.now() });
    }
  });
  // Een bestand dat naast een sleepvak valt, mag het dashboard niet vervangen door dat bestand.
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());
  // Bestanden die intussen zijn verwijderd of verplaatst niet meer tonen.
  api.kbBestaat(KB.items.map((x) => x.pad)).then((ok) => { KB.items = KB.items.filter((x) => ok.includes(x.pad)); kbSave(); renderKlembord(); });
  renderKlembord();
}
initKlembord();
