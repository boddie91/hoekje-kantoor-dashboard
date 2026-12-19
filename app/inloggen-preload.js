'use strict';
/* Inloggegevens onthouden (v0.14). Draait in elke website in het dashboard (preload van <webview>, alleen hoofdframe).
   - Ziet een inlogformulier: vraagt het hoofdproces om opgeslagen gegevens voor DEZE site en vult ze in (niet zelf inloggen).
   - Na inloggen: stuurt gebruikersnaam + wachtwoord naar het hoofdproces; het dashboard vraagt dan of ze bewaard mogen worden.
   Het hoofdproces bepaalt zelf van welke site een bericht komt; deze pagina kan niet om gegevens van een andere site vragen. */
const { ipcRenderer } = require('electron');

if (location.protocol === 'https:') {
  const zichtbaar = (el) => {
    if (!el || el.disabled || el.readOnly) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  const NAAM_RE = /user|email|e-mail|login|mail|gebruik|account|loginfmt|username|identifier/i;
  const kenmerk = (el) => [el.name, el.id, el.getAttribute('autocomplete'), el.type, el.getAttribute('aria-label'), el.placeholder].join(' ');
  const wwVelden = () => [...document.querySelectorAll('input[type=password]')].filter(zichtbaar);
  const tekstVelden = () => [...document.querySelectorAll('input[type=email], input[type=text], input[type=tel], input:not([type])')].filter(zichtbaar);

  function gebruikerVeld(ww) {
    const velden = tekstVelden();
    if (ww) {
      // Het laatste tekstveld vóór het wachtwoordveld.
      let beste = null;
      for (const v of velden) if (v.compareDocumentPosition(ww) & Node.DOCUMENT_POSITION_FOLLOWING) beste = v;
      return beste;
    }
    // Alleen een gebruikersnaam op deze stap (zoals bij Microsoft): alleen een veld dat er echt naar uitziet.
    return velden.find((v) => v.getAttribute('autocomplete') === 'username' || v.type === 'email' || NAAM_RE.test(kenmerk(v))) || null;
  }

  function zet(el, waarde) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, waarde);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /* ---------- Invullen ---------- */
  const ingevuld = new WeakSet();
  let opgeslagen; // Promise met { gebruiker, wachtwoord } of null
  const vraag = () => (opgeslagen = opgeslagen || ipcRenderer.invoke('ww-vraag').catch(() => null));

  async function vulIn() {
    const ww = wwVelden().find((v) => !ingevuld.has(v) && !v.value);
    const gb = ww ? gebruikerVeld(ww) : gebruikerVeld(null);
    if (!ww && (!gb || ingevuld.has(gb) || gb.value)) return;
    const g = await vraag();
    if (!g) return;
    if (gb && !gb.value && !ingevuld.has(gb) && g.gebruiker) { ingevuld.add(gb); zet(gb, g.gebruiker); }
    if (ww && !ww.value) {
      // Staat er al een andere gebruikersnaam in, dan het wachtwoord niet invullen.
      if (gb && gb.value && g.gebruiker && gb.value.trim().toLowerCase() !== g.gebruiker.trim().toLowerCase()) return;
      ingevuld.add(ww);
      zet(ww, g.wachtwoord);
    }
  }

  /* ---------- Onthouden na inloggen ---------- */
  let laatst = '';
  function bewaar() {
    const ww = wwVelden().find((v) => v.value);
    if (ww) {
      const gb = gebruikerVeld(ww);
      const d = { gebruiker: gb ? gb.value.trim() : '', wachtwoord: ww.value };
      const sleutel = d.gebruiker + '\u0000' + d.wachtwoord;
      if (sleutel === laatst) return;
      laatst = sleutel;
      ipcRenderer.send('ww-gezien', d);
      return;
    }
    const gb = gebruikerVeld(null);
    if (gb && gb.value.trim()) ipcRenderer.send('ww-gebruiker', gb.value.trim());
  }
  const isKnop = (t) => t && t.closest && t.closest('button, input[type=submit], input[type=button], [role=button], a');

  let gepland = false;
  const controleer = () => { if (gepland) return; gepland = true; setTimeout(() => { gepland = false; vulIn(); }, 300); };

  window.addEventListener('DOMContentLoaded', () => {
    controleer();
    new MutationObserver(controleer).observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener('submit', bewaar, true);
    document.addEventListener('pointerdown', (e) => { if (isKnop(e.target)) bewaar(); }, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') bewaar(); }, true);
  });
  // Bij weggaan van de pagina (bijv. inloggen via een script zonder formulier) nog één keer kijken.
  window.addEventListener('pagehide', bewaar);
}
