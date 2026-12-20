const { app, BrowserWindow, session, shell, ipcMain, net, dialog, nativeImage, safeStorage, clipboard, Tray, Menu, Notification } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const REPO = 'boddie91/hoekje-kantoor-dashboard';
const PARTITION = 'persist:hoekje';
app.setAppUserModelId('nl.hoekje.kantoor');
if (!app.requestSingleInstanceLock()) app.quit();

/* ---------- Logboek (voor hulp bij problemen) ---------- */
const DATADIR = path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'HoekjeKantoor');
const LOG = path.join(DATADIR, 'app-log.txt');
try { fs.mkdirSync(DATADIR, { recursive: true }); if (fs.existsSync(LOG) && fs.statSync(LOG).size > 2e6) fs.unlinkSync(LOG); } catch (e) {}
function log(...a) {
  const line = new Date().toISOString() + ' ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n';
  try { fs.appendFileSync(LOG, line); } catch (e) {}
}
// Adressen zonder zoekgedeelte loggen (geen inloggegevens of tokens).
const short = (u) => { try { const x = new URL(u); return x.origin + x.pathname; } catch (e) { return String(u).slice(0, 120); } };

/* ---------- Automatisch bijwerken vanaf GitHub ----------
   Vergelijkt de bestanden in de map app/ van de repository met de bestanden
   van deze installatie (via de Git-controlegetallen). Gewijzigde bestanden
   worden eerst volledig gedownload en gecontroleerd, en pas daarna vervangen.
   Ze worden actief na het opnieuw starten van de app. */
const STATE = path.join(DATADIR, 'update.json');
const gitSha = (buf) => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
let updateBusy = false;
let updateReady = false;

async function checkUpdate() {
  if (updateBusy) return 'bezig';
  updateBusy = true;
  try {
    // net.fetch gebruikt het netwerk van Chromium (zelfde instellingen als de websites in de app).
    const res = await net.fetch(`https://api.github.com/repos/${REPO}/contents/app?ref=main`, {
      headers: { 'User-Agent': 'HoekjeKantoor', Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) { log('update: controle mislukt', res.status); return 'mislukt'; }
    const list = (await res.json()).filter((f) => f.type === 'file' && /^[\w.-]+$/.test(f.name));
    let state = {};
    try { state = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) {}
    const changed = [];
    for (const f of list) {
      const local = path.join(__dirname, f.name);
      const localSha = fs.existsSync(local) ? gitSha(fs.readFileSync(local)) : null;
      if (localSha !== f.sha) changed.push(f);
    }
    if (!changed.length) { log('update: al de nieuwste versie'); return updateReady ? 'klaar' : 'actueel'; }
    const files = [];
    for (const f of changed) {
      const r = await net.fetch(f.download_url, { headers: { 'User-Agent': 'HoekjeKantoor' } });
      if (!r.ok) throw new Error('download ' + f.name + ' ' + r.status);
      const b = Buffer.from(await r.arrayBuffer());
      if (gitSha(b) !== f.sha) throw new Error('controle mislukt voor ' + f.name);
      files.push([f, b]);
    }
    for (const [f, b] of files) fs.writeFileSync(path.join(__dirname, f.name + '.nieuw'), b);
    for (const [f] of files) {
      fs.renameSync(path.join(__dirname, f.name + '.nieuw'), path.join(__dirname, f.name));
      state[f.name] = f.sha;
    }
    state.bijgewerkt = new Date().toISOString();
    fs.writeFileSync(STATE, JSON.stringify(state, null, 1));
    log('update: bijgewerkt', changed.map((f) => f.name));
    updateReady = true;
    if (win && !win.isDestroyed()) win.webContents.send('update-klaar');
    // Staat het venster verborgen (achtergrond), dan meteen stil herstarten met de nieuwe versie.
    if (win && !win.isDestroyed() && !win.isVisible()) { log('update: stil herstarten op de achtergrond'); herstart(true); }
    return 'klaar';
  } catch (e) {
    log('update: fout', e.message, e.cause ? String(e.cause.code || e.cause.message || e.cause) : '');
    return 'mislukt';
  } finally {
    updateBusy = false;
  }
}

ipcMain.handle('zoek-update', () => checkUpdate());
ipcMain.handle('versie', () => app.getVersion());
function herstart(verborgen) {
  const args = process.argv.slice(1).filter((a) => a !== '--verborgen');
  app.relaunch({ args: verborgen ? [...args, '--verborgen'] : args });
  app.exit(0);
}
ipcMain.on('herstart', () => herstart(false));

/* ---------- Op de achtergrond blijven draaien (v0.20) ----------
   Start met Windows (verborgen) en blijft na het sluiten van het venster in het systeemvak, zodat facturen
   ook klaargezet worden als het dashboard niet open staat. Instelling in achtergrond.json; standaard aan. */
const ACHTERGROND_FILE = path.join(DATADIR, 'achtergrond.json');
let achtergrond = { aan: true, uitlegGezien: false };
try { achtergrond = Object.assign(achtergrond, JSON.parse(fs.readFileSync(ACHTERGROND_FILE, 'utf8'))); } catch (e) {}
const bewaarAchtergrond = () => { try { fs.writeFileSync(ACHTERGROND_FILE, JSON.stringify(achtergrond)); } catch (e) {} };
function zetOpstarten() {
  if (process.platform !== 'win32') return;
  try { app.setLoginItemSettings({ openAtLogin: !!achtergrond.aan, args: ['--verborgen'] }); } catch (e) { log('opstarten: fout', e.message); }
}
let tray = null;
let stoppen = false;
function toonVenster() {
  if (!win || win.isDestroyed()) return;
  if (!win.isVisible()) { win.show(); win.maximize(); }
  if (win.isMinimized()) win.restore();
  win.focus();
}
function maakTray() {
  if (tray || process.platform !== 'win32') return;
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icon.ico')));
  tray.setToolTip('Hoekje kantoor');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Dashboard openen', click: toonVenster },
    { type: 'separator' },
    { label: 'Afsluiten (stopt ook het klaarzetten)', click: () => { stoppen = true; app.quit(); } },
  ]));
  tray.on('click', toonVenster);
}
ipcMain.handle('achtergrond', (e, aan) => {
  if (!win || e.sender !== win.webContents) return null;
  if (typeof aan === 'boolean') { achtergrond.aan = aan; bewaarAchtergrond(); zetOpstarten(); }
  return { aan: achtergrond.aan };
});
// Melding van Windows, bijv. "2 nieuwe facturen klaar voor Exact" (alleen als het venster niet zichtbaar is).
ipcMain.on('melding', (e, titel, tekst) => {
  if (!win || e.sender !== win.webContents || (win.isVisible() && win.isFocused()) || !Notification.isSupported()) return;
  const n = new Notification({ title: String(titel).slice(0, 80), body: String(tekst).slice(0, 200), icon: path.join(__dirname, 'icon.ico') });
  n.on('click', toonVenster);
  n.show();
});
ipcMain.on('tray-tekst', (e, tekst) => { if (tray) tray.setToolTip(('Hoekje kantoor' + (tekst ? ' – ' + tekst : '')).slice(0, 120)); });

/* ---------- Factuur bekijken of printen in een eigen venster (ingebouwde pdf-viewer) ---------- */
function pdfVenster(p, zichtbaar) {
  const w = new BrowserWindow({ show: zichtbaar, width: 900, height: 1100, title: path.basename(p), autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.ico'), webPreferences: { plugins: true, partition: 'persist:factuur' } });
  w.loadURL(pathToFileURL(p).href);
  return w;
}
ipcMain.on('pdf-bekijk', (e, p) => { if (isPdf(p)) pdfVenster(p, true); });
ipcMain.on('pdf-print', (e, p) => {
  if (!isPdf(p)) return;
  const w = pdfVenster(p, false);
  w.webContents.once('did-finish-load', () => setTimeout(() => {
    w.webContents.print({ silent: false, printBackground: true }, (ok, fout) => {
      if (!ok && fout && fout !== 'cancelled') log('printen: fout', fout);
      w.destroy();
    });
  }, 1500));
});

/* ---------- Betalen: pdf's lezen en betaalbestanden bewaren ---------- */
let pdfjs = null;
async function loadPdfjs() {
  if (pdfjs) return pdfjs;
  // pdf.js verwacht deze browseronderdelen; voor alleen tekst lezen volstaat een eenvoudige versie.
  if (!globalThis.DOMMatrix) globalThis.DOMMatrix = class DOMMatrix { constructor(i) { const a = Array.isArray(i) ? i : [1, 0, 0, 1, 0, 0]; [this.a, this.b, this.c, this.d, this.e, this.f] = a; } };
  if (!globalThis.Path2D) globalThis.Path2D = class Path2D {};
  pdfjs = await import(pathToFileURL(path.join(__dirname, 'pdf.min.mjs')).href);
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(__dirname, 'pdf.worker.min.mjs')).href;
  return pdfjs;
}
// Tekst per regel opbouwen op basis van de positie op de pagina (zoals een mens hem leest).
function regels(items) {
  const rows = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const x = it.transform[4], y = it.transform[5], h = Math.abs(it.transform[3]) || 8;
    let row = rows.find((r) => Math.abs(r.y - y) < Math.max(2, h * 0.4));
    if (!row) { row = { y, items: [] }; rows.push(row); }
    row.items.push({ x, s: it.str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => r.items.sort((a, b) => a.x - b.x).map((i) => i.s.trim()).join('  ')).join('\n');
}
const isPdf = (p) => typeof p === 'string' && /\.pdf$/i.test(p) && fs.existsSync(p);
const isOwnFile = (p) => typeof p === 'string' && /\.(pdf|xml)$/i.test(p) && fs.existsSync(p);

ipcMain.handle('pdf-tekst', async (e, file) => {
  if (!isPdf(file)) return { fout: 'Geen pdf-bestand' };
  try {
    const lib = await loadPdfjs();
    const data = new Uint8Array(fs.readFileSync(file));
    const taak = lib.getDocument({ data, isEvalSupported: false, verbosity: 0 });
    try {
      const doc = await taak.promise;
      let tekst = '';
      for (let p = 1; p <= Math.min(doc.numPages, 4); p++) {
        const tc = await (await doc.getPage(p)).getTextContent();
        tekst += regels(tc.items) + '\n';
      }
      return { tekst };
    } finally {
      try { await taak.destroy(); } catch (e) {}
    }
  } catch (err) {
    log('pdf: fout', path.basename(file), err.message);
    return { fout: err.message };
  }
});

ipcMain.handle('recente-pdfs', () => {
  const dir = app.getPath('downloads');
  const grens = Date.now() - 30 * 24 * 3600 * 1000;
  try {
    return fs.readdirSync(dir)
      .filter((n) => /\.pdf$/i.test(n))
      .map((n) => { const p = path.join(dir, n); const s = fs.statSync(p); return { naam: n, pad: p, tijd: s.mtimeMs, grootte: s.size }; })
      .filter((x) => x.tijd > grens)
      .sort((a, b) => b.tijd - a.tijd)
      .slice(0, 40);
  } catch (err) { return []; }
});

ipcMain.handle('kies-pdfs', async () => {
  const r = await dialog.showOpenDialog(win, { title: "Facturen kiezen", defaultPath: app.getPath('downloads'), properties: ['openFile', 'multiSelections'], filters: [{ name: "Pdf's", extensions: ['pdf'] }] });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('bewaar-betaalbestand', (e, xml, naam) => {
  const veilig = String(naam).replace(/[^\w.-]/g, '_');
  if (!/\.xml$/.test(veilig) || typeof xml !== 'string') return { fout: 'Ongeldig bestand' };
  const p = path.join(app.getPath('downloads'), veilig);
  fs.writeFileSync(p, xml, 'utf8');
  log('betaalbestand bewaard', veilig);
  return { pad: p };
});

ipcMain.handle('pdf-base64', (e, p) => {
  if (!isPdf(p) || path.dirname(p) !== app.getPath('downloads')) return null;
  return fs.readFileSync(p).toString('base64');
});
ipcMain.on('toon-bestand', (e, p) => { if (isOwnFile(p)) shell.showItemInFolder(p); });
ipcMain.on('open-bestand', (e, p) => { if (isPdf(p)) shell.openPath(p); });
// Factuur in het dashboard zelf tonen (ingebouwde pdf-viewer in een <webview>).
ipcMain.handle('pdf-url', (e, p) => (isPdf(p) ? pathToFileURL(p).href : null));
ipcMain.on('sleep-bestand', (e, p) => {
  if (!isOwnFile(p)) return;
  e.sender.startDrag({ file: p, icon: nativeImage.createFromPath(path.join(__dirname, 'icon.ico')).resize({ width: 32, height: 32 }) });
});

/* ---------- Microsoft-koppeling: facturen uit de mailbox (Microsoft Graph) ----------
   Inloggen met PKCE (geen geheim nodig). Sinds v0.9 ook Mail.ReadWrite, uitsluitend om concept-mails in Concepten
   te zetten. Het dashboard verstuurt nooit zelf mail (er is geen Mail.Send).
   De vernieuwingssleutel wordt versleuteld met Windows (safeStorage) bewaard. */
const MS_FILE = path.join(DATADIR, 'microsoft.bin');
const MS_REDIRECT = 'https://login.microsoftonline.com/common/oauth2/nativeclient';
const MS_SCOPE_OUD = 'offline_access User.Read Mail.Read';
const MS_SCOPE = 'offline_access User.Read Mail.ReadWrite';
const MS_AUTH = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
let ms = { clientId: '', refresh: '', access: '', verloopt: 0, email: '', scope: '' };
function msLaad() {
  try {
    const buf = fs.readFileSync(MS_FILE);
    const j = JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8'));
    ms = Object.assign(ms, j, { access: '', verloopt: 0 });
  } catch (e) {}
}
function msBewaar() {
  const j = JSON.stringify({ clientId: ms.clientId, refresh: ms.refresh, email: ms.email, scope: ms.scope });
  try { fs.writeFileSync(MS_FILE, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(j) : Buffer.from(j)); } catch (e) { log('microsoft: bewaren mislukt', e.message); }
}
async function msToken(params) {
  // Vernieuwen met de rechten waarvoor je toestemming gaf; een oudere koppeling heeft alleen Mail.Read.
  const body = new URLSearchParams(Object.assign({ client_id: ms.clientId, scope: ms.scope || MS_SCOPE_OUD }, params));
  const r = await net.fetch(MS_AUTH + '/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description ? String(j.error_description).split('\r')[0] : 'Inloggen bij Microsoft mislukt (' + r.status + ')');
  ms.access = j.access_token;
  ms.verloopt = Date.now() + (j.expires_in || 3600) * 1000 - 60000;
  if (j.refresh_token) ms.refresh = j.refresh_token;
  msBewaar();
}
async function msAccess() {
  if (ms.access && Date.now() < ms.verloopt) return ms.access;
  if (!ms.refresh) throw new Error('Niet gekoppeld met Microsoft.');
  await msToken({ grant_type: 'refresh_token', refresh_token: ms.refresh });
  return ms.access;
}
async function graph(pad, opts = {}) {
  const url = pad.startsWith('https://') ? pad : 'https://graph.microsoft.com/v1.0' + pad;
  const headers = { Authorization: 'Bearer ' + (await msAccess()) };
  if (opts.body) headers['Content-Type'] = 'application/json';
  Object.assign(headers, opts.headers || {});
  const r = await net.fetch(url, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (!r.ok) {
    let code = '';
    try { const j = await r.json(); code = (j.error && j.error.code) || ''; } catch (e) {}
    const err = new Error('Microsoft gaf een fout (' + r.status + (code ? ', ' + code : '') + ')');
    err.status = r.status;
    throw err;
  }
  return opts.bytes ? Buffer.from(await r.arrayBuffer()) : r.json();
}
function msInloggen(clientId) {
  return new Promise((resolve) => {
    ms.clientId = String(clientId || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(ms.clientId)) return resolve({ fout: 'De toepassings-id klopt niet. Het is een code van 36 tekens met streepjes.' });
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const state = crypto.randomBytes(12).toString('hex');
    const url = MS_AUTH + '/authorize?' + new URLSearchParams({
      client_id: ms.clientId, response_type: 'code', redirect_uri: MS_REDIRECT, response_mode: 'query',
      scope: MS_SCOPE, code_challenge: challenge, code_challenge_method: 'S256', state, prompt: 'select_account',
    });
    const w = new BrowserWindow({ width: 520, height: 720, parent: win, modal: true, title: 'Koppelen met Microsoft', autoHideMenuBar: true, webPreferences: { partition: PARTITION } });
    let klaar = false;
    const check = async (e, u) => {
      u = (e && e.url) || u || '';
      if (klaar || !String(u).startsWith(MS_REDIRECT)) return;
      klaar = true;
      if (e && e.preventDefault) e.preventDefault();
      const q = new URL(u).searchParams;
      w.close();
      if (q.get('error')) return resolve({ fout: q.get('error_description') || 'Koppelen geannuleerd.' });
      if (q.get('state') !== state) return resolve({ fout: 'Koppelen mislukt (controle).' });
      try {
        ms.scope = MS_SCOPE;
        await msToken({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: MS_REDIRECT, code_verifier: verifier });
        const me = await graph('/me?$select=mail,userPrincipalName');
        ms.email = me.mail || me.userPrincipalName || '';
        msBewaar();
        log('microsoft: gekoppeld');
        resolve({ email: ms.email });
      } catch (err) { resolve({ fout: err.message }); }
    };
    w.webContents.on('will-redirect', check);
    w.webContents.on('will-navigate', check);
    w.webContents.on('did-redirect-navigation', (e, u) => check(e, u));
    w.webContents.on('did-navigate', (e, u) => check(null, u));
    w.on('closed', () => { if (!klaar) resolve({ fout: 'Koppelen geannuleerd.' }); });
    w.loadURL(url);
  });
}
ipcMain.handle('ms-status', () => { msLaad(); return { gekoppeld: !!ms.refresh, email: ms.email, clientId: ms.clientId, concepten: /Mail\.ReadWrite/.test(ms.scope || '') }; });
ipcMain.handle('ms-koppel', (e, clientId) => msInloggen(clientId));
ipcMain.handle('ms-ontkoppel', () => { ms = { clientId: ms.clientId, refresh: '', access: '', verloopt: 0, email: '', scope: '' }; msBewaar(); return true; });

const MAILPDF = path.join(DATADIR, 'mail-pdf');
ipcMain.handle('mail-facturen', async (e, dagen) => {
  try {
    msLaad();
    fs.mkdirSync(MAILPDF, { recursive: true });
    const sinds = new Date(Date.now() - Math.max(1, Math.min(120, +dagen || 30)) * 864e5).toISOString();
    let url = '/me/messages?' + new URLSearchParams({
      $filter: `receivedDateTime ge ${sinds} and hasAttachments eq true`,
      $orderby: 'receivedDateTime desc', $select: 'id,subject,from,receivedDateTime', $top: '50',
    });
    const mails = [];
    for (let p = 0; url && p < 6; p++) { const j = await graph(url); mails.push(...(j.value || [])); url = j['@odata.nextLink']; }
    const uit = [];
    for (const m of mails) {
      const atts = await graph(`/me/messages/${m.id}/attachments?$select=id,name,contentType,size`);
      for (const a of atts.value || []) {
        if (a['@odata.type'] !== '#microsoft.graph.fileAttachment' || !(/pdf/i.test(a.contentType || '') || /\.pdf$/i.test(a.name || ''))) continue;
        const sleutel = crypto.createHash('sha1').update(m.id + '|' + a.id).digest('hex').slice(0, 16);
        const naam = (a.name || 'factuur.pdf').replace(/[\\/:*?"<>|]/g, '_');
        const pad = path.join(MAILPDF, sleutel + '-' + naam);
        if (!fs.existsSync(pad)) fs.writeFileSync(pad, await graph(`/me/messages/${m.id}/attachments/${a.id}/$value`, { bytes: true }));
        uit.push({ pad, naam, sleutel, mailId: m.id, van: (m.from && m.from.emailAddress && (m.from.emailAddress.name || m.from.emailAddress.address)) || '', vanAdres: (m.from && m.from.emailAddress && m.from.emailAddress.address) || '', onderwerp: m.subject || '', datum: m.receivedDateTime });
      }
    }
    log('microsoft: mails bekeken', mails.length, 'pdf-bijlagen', uit.length);
    return { bijlagen: uit, mails: mails.length };
  } catch (err) {
    log('microsoft: fout', err.message);
    return { fout: err.message };
  }
});

/* ---------- Transacties koppelen: alle mails in een periode (v0.9) ----------
   Geeft per mail afzender, onderwerp, datum, link en de pdf-bijlagen terug. De lijst met bijlagen per mail wordt
   bewaard in mail-bijlagen.json, zodat een tweede keer zoeken veel sneller gaat. */
const BIJLAGEN_CACHE = path.join(DATADIR, 'mail-bijlagen.json');
ipcMain.handle('mail-periode', async (e, van, tot) => {
  try {
    msLaad();
    fs.mkdirSync(MAILPDF, { recursive: true });
    const d1 = new Date(van), d2 = new Date(tot);
    if (isNaN(d1) || isNaN(d2) || d2 < d1) return { fout: 'Ongeldige periode.' };
    let cache = {};
    try { cache = JSON.parse(fs.readFileSync(BIJLAGEN_CACHE, 'utf8')); } catch (err) {}
    let url = '/me/messages?' + new URLSearchParams({
      $filter: `receivedDateTime ge ${d1.toISOString()} and receivedDateTime le ${d2.toISOString()}`,
      $orderby: 'receivedDateTime desc', $select: 'id,subject,from,receivedDateTime,hasAttachments,webLink,bodyPreview', $top: '100',
    });
    const mails = [];
    for (let p = 0; url && p < 25; p++) { const j = await graph(url); mails.push(...(j.value || [])); url = j['@odata.nextLink']; }
    const metBijlage = mails.filter((m) => m.hasAttachments);
    let klaar = 0;
    const voortgang = () => { try { e.sender.send('mail-voortgang', { klaar, totaal: metBijlage.length }); } catch (err) {} };
    const verwerk = async (m) => {
      if (!cache[m.id]) {
        const atts = await graph(`/me/messages/${m.id}/attachments?$select=id,name,contentType,size`);
        cache[m.id] = (atts.value || [])
          .filter((a) => a['@odata.type'] === '#microsoft.graph.fileAttachment' && (/pdf/i.test(a.contentType || '') || /\.pdf$/i.test(a.name || '')))
          .map((a) => ({ id: a.id, naam: (a.name || 'factuur.pdf').replace(/[\\/:*?"<>|]/g, '_'), sleutel: crypto.createHash('sha1').update(m.id + '|' + a.id).digest('hex').slice(0, 16) }));
      }
      for (const a of cache[m.id]) {
        a.pad = path.join(MAILPDF, a.sleutel + '-' + a.naam);
        if (!fs.existsSync(a.pad)) fs.writeFileSync(a.pad, await graph(`/me/messages/${m.id}/attachments/${a.id}/$value`, { bytes: true }));
      }
      klaar++;
      if (klaar % 5 === 0) voortgang();
    };
    // Zes tegelijk, zodat het niet te lang duurt maar Microsoft niet gaat remmen.
    const rij = metBijlage.slice();
    await Promise.all(Array.from({ length: 6 }, async () => { while (rij.length) { const m = rij.shift(); try { await verwerk(m); } catch (err) { log('mail-periode: bijlage', err.message); klaar++; } } }));
    try { fs.writeFileSync(BIJLAGEN_CACHE, JSON.stringify(cache)); } catch (err) {}
    const uit = mails.map((m) => ({
      id: m.id, onderwerp: m.subject || '', datum: m.receivedDateTime, link: m.webLink || '', preview: (m.bodyPreview || '').slice(0, 300),
      van: (m.from && m.from.emailAddress && (m.from.emailAddress.name || m.from.emailAddress.address)) || '',
      vanAdres: (m.from && m.from.emailAddress && m.from.emailAddress.address) || '',
      pdfs: (cache[m.id] || []).filter((a) => a.pad && fs.existsSync(a.pad)).map((a) => ({ pad: a.pad, naam: a.naam, sleutel: a.sleutel })),
    }));
    log('mail-periode: mails', mails.length, 'met bijlage', metBijlage.length);
    return { mails: uit, eigen: ms.email || '' };
  } catch (err) {
    log('mail-periode: fout', err.message);
    return { fout: err.message };
  }
});

// Tekst van één mail (om het bedrag te zoeken als de factuur in de mail zelf staat).
ipcMain.handle('mail-tekst', async (e, id) => {
  try {
    msLaad();
    if (!/^[\w=+\-/]+$/.test(String(id || ''))) return { fout: 'Ongeldige mail' };
    const m = await graph(`/me/messages/${encodeURIComponent(id)}?$select=body`, { headers: { Prefer: 'outlook.body-content-type="text"' } });
    return { tekst: String((m.body && m.body.content) || '').slice(0, 30000) };
  } catch (err) { return { fout: err.message }; }
});

// Een mail als pdf (voor facturen die in de mail zelf staan), via een onzichtbaar venster zonder scripts.
const escHtml = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
async function mailAlsPdf(id) {
  const pad = path.join(MAILPDF, 'mail-' + crypto.createHash('sha1').update(id).digest('hex').slice(0, 16) + '.pdf');
  if (fs.existsSync(pad)) return pad;
  const m = await graph(`/me/messages/${encodeURIComponent(id)}?$select=subject,from,receivedDateTime,body`);
  const van = m.from && m.from.emailAddress ? `${m.from.emailAddress.name || ''} &lt;${escHtml(m.from.emailAddress.address)}&gt;` : '';
  const kop = `<div style="font:13px Segoe UI,Arial;border-bottom:1px solid #999;padding:0 0 8px;margin:0 0 12px">
    <b>${escHtml(m.subject)}</b><br>Van: ${van}<br>Ontvangen: ${new Date(m.receivedDateTime).toLocaleString('nl-NL')}</div>`;
  const body = m.body && m.body.contentType === 'html' ? m.body.content : `<pre style="white-space:pre-wrap;font:13px Segoe UI,Arial">${escHtml(m.body && m.body.content)}</pre>`;
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:24px">${kop}${body}</body>`;
  const w = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { javascript: false, partition: 'mailpdf', sandbox: true } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await new Promise((r) => setTimeout(r, 800)); // plaatjes laten laden
    fs.writeFileSync(pad, await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { marginType: 'default' } }));
  } finally { w.destroy(); }
  return pad;
}

// Een mail rechts in Betalen tonen: als los html-bestand zonder scripts (CSP + javascript uit in de webview).
// Links openen als pop-up (base target), ingesloten plaatjes (cid:) worden meegenomen.
const MAILHTML = path.join(DATADIR, 'mail-html');
ipcMain.handle('mail-weergave', async (e, id) => {
  if (!win || e.sender !== win.webContents) return { fout: 'Niet toegestaan' };
  try {
    if (!/^[\w=+\-/]+$/.test(String(id || ''))) return { fout: 'Ongeldige mail' };
    msLaad();
    fs.mkdirSync(MAILHTML, { recursive: true });
    const pad = path.join(MAILHTML, crypto.createHash('sha1').update(id).digest('hex').slice(0, 16) + '.html');
    const m = await graph(`/me/messages/${encodeURIComponent(id)}?$select=subject,from,toRecipients,receivedDateTime,body,webLink,hasAttachments`);
    let body = m.body && m.body.contentType === 'html' ? String(m.body.content || '') : `<pre style="white-space:pre-wrap;font:14px Segoe UI,Arial">${escHtml(m.body && m.body.content)}</pre>`;
    let bijlagen = [];
    if (m.hasAttachments || /cid:/i.test(body)) {
      try {
        const a = await graph(`/me/messages/${encodeURIComponent(id)}/attachments`);
        for (const x of a.value || []) {
          if (x.isInline && x.contentId && x.contentBytes && x.size < 3e6 && /^image\//.test(x.contentType || '')) {
            const cid = String(x.contentId).replace(/^<|>$/g, '');
            body = body.split('cid:' + cid).join(`data:${x.contentType};base64,${x.contentBytes}`);
          } else if (!x.isInline) bijlagen.push(x.name || 'bijlage');
        }
      } catch (err) { log('mail-weergave: bijlagen', err.message); }
    }
    const adres = (r) => (r && r.emailAddress ? `${escHtml(r.emailAddress.name || '')} &lt;${escHtml(r.emailAddress.address)}&gt;` : '');
    const kop = `<div style="font:13px/1.5 Segoe UI,Arial,sans-serif;color:#222;background:#f4f1ea;border-bottom:1px solid #ccc;padding:12px 16px;margin:-16px -16px 16px">
      <div style="font-size:16px;font-weight:600;margin-bottom:4px">${escHtml(m.subject || '(geen onderwerp)')}</div>
      <div>Van: ${adres(m.from)}</div>
      <div>Aan: ${(m.toRecipients || []).map(adres).join(', ')}</div>
      <div>Ontvangen: ${escHtml(new Date(m.receivedDateTime).toLocaleString('nl-NL'))}</div>
      ${bijlagen.length ? `<div>Bijlagen: ${bijlagen.map(escHtml).join(', ')}</div>` : ''}</div>`;
    const csp = "default-src 'none'; img-src https: data:; style-src 'unsafe-inline' https:; font-src https: data:";
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"></head><body style="margin:16px;background:#fff">${kop}${body}</body></html>`;
    fs.writeFileSync(pad, html);
    return { url: pathToFileURL(pad).href, link: m.webLink || '', onderwerp: m.subject || '' };
  } catch (err) {
    log('mail-weergave: fout', err.message);
    return { fout: /404|not found/i.test(err.message) ? 'Deze mail is niet meer te vinden (verwijderd of verplaatst?).' : err.message };
  }
});

// Alle gevonden facturen samenvoegen tot één pdf in Downloads en die openen, om in één keer af te drukken.
ipcMain.handle('facturen-pdf', async (e, items, naam) => {
  try {
    const { PDFDocument } = require('./pdf-lib.min.js');
    const doel = await PDFDocument.create();
    const mislukt = [];
    let n = 0;
    for (const it of Array.isArray(items) ? items : []) {
      try {
        let pad = it.pad;
        if (it.mailId) { msLaad(); pad = await mailAlsPdf(it.mailId); }
        if (!isPdf(pad)) throw new Error('geen pdf');
        const bron = await PDFDocument.load(fs.readFileSync(pad), { ignoreEncryption: true });
        const paginas = await doel.copyPages(bron, bron.getPageIndices());
        paginas.forEach((p) => doel.addPage(p));
        n++;
      } catch (err) { mislukt.push(it.label || it.pad || 'mail'); log('facturen-pdf: overgeslagen', err.message); }
    }
    if (!n) return { fout: 'Er kon geen enkele factuur worden samengevoegd.' };
    const dir = app.getPath('downloads');
    const basis = String(naam || 'Facturen').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
    let p = path.join(dir, basis + '.pdf');
    for (let i = 1; fs.existsSync(p); i++) p = path.join(dir, `${basis} (${i}).pdf`);
    fs.writeFileSync(p, await doel.save());
    log('facturen-pdf: samengevoegd', n, 'mislukt', mislukt.length);
    shell.openPath(p);
    return { pad: p, aantal: n, mislukt };
  } catch (err) {
    log('facturen-pdf: fout', err.message);
    return { fout: err.message };
  }
});

// Mails waarvan de factuur in een betaalbestand is gezet de categorie "Verwerkt in betaalbestand" geven (v0.18).
const CATEGORIE_BETAALD = 'Verwerkt in betaalbestand';
ipcMain.handle('mail-categorie', async (e, ids) => {
  if (!win || e.sender !== win.webContents) return { fout: 'niet toegestaan' };
  const lijst = [...new Set((Array.isArray(ids) ? ids : []).filter((x) => typeof x === 'string' && /^[A-Za-z0-9_=+\/-]{20,300}$/.test(x)))];
  if (!lijst.length) return { aantal: 0 };
  try {
    msLaad();
    if (!ms.refresh) return { fout: 'niet gekoppeld' };
    if (!/Mail\.ReadWrite/.test(ms.scope || '')) return { fout: 'herkoppelen' };
    let n = 0;
    for (const id of lijst) {
      try {
        const pad = '/me/messages/' + encodeURIComponent(id);
        const m = await graph(pad + '?$select=categories');
        const cats = Array.isArray(m.categories) ? m.categories : [];
        if (!cats.includes(CATEGORIE_BETAALD)) await graph(pad, { method: 'PATCH', body: { categories: [...cats, CATEGORIE_BETAALD] } });
        n++;
      } catch (err) { log('mail-categorie: overgeslagen', err.message); }
    }
    log('mail-categorie:', n, 'van', lijst.length);
    return { aantal: n, totaal: lijst.length };
  } catch (err) {
    log('mail-categorie: fout', err.message);
    return { fout: err.status === 403 || err.status === 401 ? 'herkoppelen' : err.message };
  }
});

// Concept-mail in de map Concepten zetten. Nooit versturen.
ipcMain.handle('mail-concept', async (e, d) => {
  try {
    msLaad();
    if (!/Mail\.ReadWrite/.test(ms.scope || '')) return { fout: 'herkoppelen' };
    const aan = String((d && d.aan) || '').trim();
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(aan)) return { fout: 'Ongeldig e-mailadres.' };
    const m = await graph('/me/messages', { method: 'POST', body: {
      subject: String(d.onderwerp || '').slice(0, 250),
      body: { contentType: 'Text', content: String(d.tekst || '').slice(0, 20000) },
      toRecipients: [{ emailAddress: { address: aan } }],
    } });
    log('mail-concept: gemaakt');
    return { ok: true, link: m.webLink || '' };
  } catch (err) {
    log('mail-concept: fout', err.message);
    return { fout: err.status === 403 || err.status === 401 ? 'herkoppelen' : err.message };
  }
});

// Gevonden facturen samen in één map in Downloads zetten (bijv. voor Exact of de boekhouder).
ipcMain.handle('kopieer-facturen', (e, map, items) => {
  try {
    const naam = String(map || 'Facturen').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80).trim() || 'Facturen';
    const doel = path.join(app.getPath('downloads'), naam);
    fs.mkdirSync(doel, { recursive: true });
    let n = 0;
    for (const it of Array.isArray(items) ? items : []) {
      if (!isPdf(it.pad)) continue;
      const bron = path.resolve(it.pad);
      if (!bron.startsWith(path.resolve(MAILPDF)) && path.dirname(bron) !== app.getPath('downloads')) continue;
      let doelNaam = String(it.naam || path.basename(bron)).replace(/[\\/:*?"<>|]/g, '_').slice(0, 140);
      if (!/\.pdf$/i.test(doelNaam)) doelNaam += '.pdf';
      fs.copyFileSync(bron, path.join(doel, doelNaam));
      n++;
    }
    shell.openPath(doel);
    return { aantal: n, map: doel };
  } catch (err) { return { fout: err.message }; }
});

/* ---------- Klembord (v0.10): downloads en bestanden bovenaan het dashboard ---------- */
const GEVAARLIJK = /\.(exe|msi|bat|cmd|com|scr|ps1|vbs|vbe|js|jse|wsf|wsh|hta|lnk|jar|reg|cpl|msc|pif)$/i;
const bestaandBestand = (p) => { try { return typeof p === 'string' && path.isAbsolute(p) && fs.statSync(p).isFile(); } catch (e) { return false; } };
ipcMain.handle('kb-bestaat', (e, paden) => (Array.isArray(paden) ? paden.filter(bestaandBestand) : []));
ipcMain.on('kb-sleep', (e, p) => {
  if (!bestaandBestand(p)) return;
  e.sender.startDrag({ file: p, icon: nativeImage.createFromPath(path.join(__dirname, 'icon.ico')).resize({ width: 32, height: 32 }) });
});
ipcMain.handle('kb-kopieer', (e, p) => {
  if (!bestaandBestand(p)) return false;
  // Windows: als bestand op het klembord, zodat je het met Ctrl+V in een map of mail plakt.
  if (process.platform === 'win32') clipboard.writeBuffer('FileNameW', Buffer.from(path.resolve(p) + '\0', 'ucs2'));
  else clipboard.writeText(p);
  return true;
});
ipcMain.handle('kb-dropbox', async (e, p) => {
  if (!bestaandBestand(p)) return { fout: 'Het bestand bestaat niet meer.' };
  const db = dropboxMap();
  const map = db ? path.join(db, 'Hoekje kantoor') : app.getPath('documents');
  try { fs.mkdirSync(map, { recursive: true }); } catch (err) {}
  const r = await dialog.showSaveDialog(win, { title: db ? 'Opslaan in Dropbox' : 'Opslaan (Dropbox niet gevonden)', defaultPath: path.join(map, path.basename(p)), buttonLabel: 'Opslaan' });
  if (r.canceled || !r.filePath) return { geannuleerd: true };
  fs.copyFileSync(p, r.filePath);
  log('klembord: opgeslagen', path.basename(r.filePath));
  return { pad: r.filePath, dropbox: !!(db && path.resolve(r.filePath).startsWith(path.resolve(db))) };
});
ipcMain.on('kb-open', (e, p) => { if (bestaandBestand(p) && !GEVAARLIJK.test(p)) shell.openPath(p); });
ipcMain.on('kb-toon', (e, p) => { if (bestaandBestand(p)) shell.showItemInFolder(p); });
ipcMain.handle('kb-lees', (e, p) => {
  if (!bestaandBestand(p) || !/\.(csv|txt)$/i.test(p) || fs.statSync(p).size > 5e6) return null;
  return fs.readFileSync(p);
});
/* ---------- Boeking voor Exact: uitkomst van de Grootboek Sorteerder als pdf (zie exact.js) ---------- */
const EXACT_MAP = path.join(DATADIR, 'Boekingen voor Exact');
let laatsteBoeking = null;
// Inkoopboeking in Exact zelf invullen (zie exact-invullen.js). Gebruikt de laatste boeking uit de Grootboek Sorteerder.
ipcMain.handle('exact-invullen', async (e, data) => {
  if (!win || e.sender !== win.webContents) return { fout: 'niet toegestaan' };
  const boeking = data ? require('./exact.js').schoon(data) : laatsteBoeking;
  if (!boeking || !boeking.regels.length) return { fout: 'Er is nog geen gesorteerde factuur.' };
  const { webContents } = require('electron');
  let frame = null;
  for (const wc of webContents.getAllWebContents()) {
    if (wc.getType() !== 'webview' || !/exactonline\./i.test(wc.getURL())) continue;
    frame = wc.mainFrame.framesInSubtree.find((f) => /\/FinInvoiceEntry\.aspx/i.test(f.url));
    if (frame) break;
  }
  if (!frame) return { fout: 'Open in Exact eerst een nieuwe, lege inkoopboeking.' };
  try {
    const r = await frame.executeJavaScript(require('./exact-invullen.js')(boeking), true);
    log('exact-invullen:', r && r.fout ? 'geweigerd' : 'ingevuld', r && r.meldingen ? r.meldingen.length + ' meldingen' : '');
    return r || { fout: 'Geen antwoord van Exact.' };
  } catch (err) {
    log('exact-invullen: fout', err.message);
    return { fout: err.message };
  }
});
ipcMain.handle('exact-bestanden', async (e, data) => {
  try {
    const ex = require('./exact.js');
    const b = ex.schoon(data);
    if (!b.regels.length) return { fout: 'Geen regels.' };
    fs.mkdirSync(EXACT_MAP, { recursive: true });
    // Alleen de boeking van de factuur die nu open is bewaren; oudere bestanden opruimen.
    for (const f of fs.readdirSync(EXACT_MAP)) { try { fs.unlinkSync(path.join(EXACT_MAP, f)); } catch (err) {} }
    const basis = ('Boeking ' + (b.omschrijving || 'factuur')).replace(/[\\/:*?"<>|]/g, '_').slice(0, 80).trim();
    const pdf = path.join(EXACT_MAP, basis + '.pdf');
    fs.writeFileSync(pdf, await ex.maakPdf(b));
    laatsteBoeking = b;
    log('exact-bestanden: gemaakt', b.regels.length, 'regels');
    return { pdf, ...b };
  } catch (err) {
    log('exact-bestanden: fout', err.message);
    return { fout: err.message };
  }
});
ipcMain.on('exact-sleep', (e, p) => {
  if (typeof p !== 'string' || path.dirname(p) !== EXACT_MAP || !bestaandBestand(p)) return;
  e.sender.startDrag({ file: p, icon: nativeImage.createFromPath(path.join(__dirname, 'icon.ico')).resize({ width: 32, height: 32 }) });
});
// Exact-scherm meten: velden en knoppen van alle Exact-frames, naar Dropbox (Hoekje kantoor/Diagnose) of Downloads.
ipcMain.handle('exact-meten', async (e) => {
  if (!win || e.sender !== win.webContents) return { fout: 'niet toegestaan' };
  const { webContents } = require('electron');
  const script = require('./exact-meten.js');
  const schermen = [];
  for (const wc of webContents.getAllWebContents()) {
    if (wc.getType() !== 'webview' || !/exactonline\./i.test(wc.getURL())) continue;
    const frames = [];
    for (const f of wc.mainFrame.framesInSubtree) {
      try { const r = await f.executeJavaScript(script); if (r && (r.velden.length || r.knoppen.length)) frames.push(r); } catch (err) { frames.push({ url: short(f.url), fout: err.message }); }
    }
    schermen.push({ webview: short(wc.getURL()), frames });
  }
  if (!schermen.length) return { fout: 'Er is geen Exact-scherm open in het dashboard.' };
  const json = JSON.stringify({ versie: app.getVersion(), tijd: new Date().toISOString(), schermen }, null, 1);
  const db = dropboxMap();
  const dir = db ? path.join(db, 'Hoekje kantoor', 'Diagnose') : app.getPath('downloads');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, 'exact-scherm-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.json');
  fs.writeFileSync(p, json);
  log('exact-meten: bewaard', schermen.length, 'scherm(en)');
  return { pad: p, dropbox: !!db, aantal: schermen.reduce((n, s) => n + s.frames.reduce((m, f) => m + (f.velden ? f.velden.length : 0), 0), 0) };
});
ipcMain.handle('kb-pdf64', (e, p) => (bestaandBestand(p) && /\.pdf$/i.test(p) && fs.statSync(p).size < 30e6 ? fs.readFileSync(p).toString('base64') : null));

/* ---------- Reservekopie van de boekingsregels in Dropbox ---------- */
function dropboxMap() {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(process.env.LOCALAPPDATA || '', 'Dropbox', 'info.json'), 'utf8'));
    const p = (info.personal && info.personal.path) || (info.business && info.business.path);
    if (p && fs.existsSync(p)) return p;
  } catch (e) {}
  const p = path.join(app.getPath('home'), 'Dropbox');
  return fs.existsSync(p) ? p : null;
}
const KOPIE_MAPPEN = { grootboek: ['Grootboek boekingsregels', 'boekingsregels'], betalen: ['Betalen', 'betalen'] };
const KOPIE_MAP = (soort = 'grootboek') => { const d = dropboxMap(); const k = KOPIE_MAPPEN[soort]; return d && k ? path.join(d, 'Hoekje kantoor', k[0]) : null; };
ipcMain.handle('reservekopie', (e, json, soort = 'grootboek') => {
  const dir = KOPIE_MAP(soort);
  if (!dir) return { fout: 'Geen Dropbox-map gevonden op deze computer.' };
  try {
    const data = JSON.parse(json);
    if (soort === 'grootboek' && (!Array.isArray(data) || !data.length)) return { fout: 'Geen regels om te bewaren.' };
    const naam = KOPIE_MAPPEN[soort][1];
    fs.mkdirSync(dir, { recursive: true });
    const tekst = JSON.stringify(data, null, 1);
    fs.writeFileSync(path.join(dir, `${naam}-laatste.json`), tekst, 'utf8');
    const d = new Date();
    const dag = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    fs.writeFileSync(path.join(dir, `${naam}-${dag}.json`), tekst, 'utf8');
    // Dagkopieën van de laatste 90 dagen bewaren.
    const re = new RegExp('^' + naam + '-\\d{4}-\\d{2}-\\d{2}\\.json$');
    const oud = fs.readdirSync(dir).filter((n) => re.test(n)).sort();
    while (oud.length > 90) fs.unlinkSync(path.join(dir, oud.shift()));
    return { pad: dir, tijd: d.toISOString() };
  } catch (err) {
    log('reservekopie: fout', soort, err.message);
    return { fout: err.message };
  }
});
ipcMain.handle('lees-reservekopie', (e, soort) => {
  const dir = KOPIE_MAP(soort);
  if (!dir) return null;
  const p = path.join(dir, `${KOPIE_MAPPEN[soort][1]}-laatste.json`);
  try { return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null; } catch (err) { return null; }
});
ipcMain.on('toon-reservekopie', () => { const d = dropboxMap(); const dir = d && path.join(d, 'Hoekje kantoor'); if (dir && fs.existsSync(dir)) shell.openPath(dir); });

/* ---------- User-agent: gewone Chrome, zonder 'Electron' ---------- */
const cleanUA = (ua) => ua.replace(/\s(Electron|hoekje-kantoor|HoekjeKantoor|Hoekje kantoor)\/\S+/gi, '');

let win;
function createWindow() {
  const verborgen = process.argv.includes('--verborgen');
  win = new BrowserWindow({
    show: !verborgen,
    width: 1440,
    height: 900,
    title: 'Hoekje kantoor',
    backgroundColor: '#EEF1F5',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  if (!verborgen) win.maximize();
  win.on('close', (ev) => {
    if (stoppen || !achtergrond.aan) return;
    ev.preventDefault();
    win.hide();
    if (!achtergrond.uitlegGezien && Notification.isSupported()) {
      achtergrond.uitlegGezien = true; bewaarAchtergrond();
      new Notification({ title: 'Hoekje kantoor draait op de achtergrond', body: 'Nieuwe facturen worden klaargezet. Openen of afsluiten via het pictogram rechtsonder bij de klok.', icon: path.join(__dirname, 'icon.ico') }).show();
    }
  });
  win.on('show', () => { if (!win.isDestroyed()) win.webContents.send('venster-getoond'); });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.once('did-finish-load', () => { if (updateReady) win.webContents.send('update-klaar'); });
}

app.on('second-instance', toonVenster);
app.on('before-quit', () => { stoppen = true; });

app.whenReady().then(() => {
  const ua = cleanUA(app.userAgentFallback);
  app.userAgentFallback = ua;
  log('START versie', app.getVersion(), 'electron', process.versions.electron);
  for (const ses of [session.defaultSession, session.fromPartition(PARTITION)]) {
    ses.setUserAgent(ua);
    ses.setPermissionRequestHandler((wc, permission, cb) => {
      const ok = permission !== 'notifications';
      log('toestemming', permission, ok ? 'ja' : 'nee', short(wc.getURL()));
      cb(ok);
    });
    ses.setPermissionCheckHandler((wc, permission) => permission !== 'notifications');
  }
  // Downloads uit de websites: zonder opslaan-venster naar Downloads. Een pdf uit Outlook gaat ook naar de Grootboek Sorteerder.
  session.fromPartition(PARTITION).on('will-download', (ev, item, wc) => {
    const dir = app.getPath('downloads');
    const naam = item.getFilename().replace(/[\\/:*?"<>|]/g, '_') || 'download';
    const ext = path.extname(naam);
    let p = path.join(dir, naam);
    for (let i = 1; fs.existsSync(p); i++) p = path.join(dir, `${path.basename(naam, ext)} (${i})${ext}`);
    item.setSavePath(p);
    let bron = '';
    try { bron = wc ? wc.getURL() : ''; } catch (e) {}
    item.once('done', (e, state) => {
      log('download', state, path.basename(p), short(bron));
      if (state === 'completed' && win && !win.isDestroyed()) {
        let host = '';
        try { host = new URL(bron).hostname.replace(/^www\./, ''); } catch (err) {}
        win.webContents.send('download-klaar', { pad: p, naam: path.basename(p), grootte: item.getTotalBytes(), bron: host, tijd: Date.now() });
      }
      if (state === 'completed' && /\.pdf$/i.test(p) && /outlook\.(live|office|office365)\.com/i.test(bron) && win && !win.isDestroyed()) {
        win.webContents.send('pdf-gedownload', { pad: p, naam: path.basename(p) });
      }
    });
  });
  createWindow();
  maakTray();
  zetOpstarten();
  setTimeout(checkUpdate, 8000);
  setInterval(checkUpdate, 3 * 60 * 60 * 1000);
});

/* ---------- Inloggegevens onthouden (v0.14, zie inloggen-preload.js) ----------
   Versleuteld met Windows (safeStorage) in inloggegevens.bin, alleen op deze computer. Zonder versleuteling wordt niets bewaard.
   De site (origin) komt altijd van het frame dat het bericht stuurt, nooit uit het bericht zelf.
   Het dashboard zelf krijgt alleen sites en gebruikersnamen te zien, nooit wachtwoorden. */
const WW_FILE = path.join(DATADIR, 'inloggegevens.bin');
const WW_PRELOAD = path.join(__dirname, 'inloggen-preload.js');
let ww = null;
function wwLaad() {
  if (ww) return ww;
  ww = { logins: [], nooit: [] };
  try {
    if (fs.existsSync(WW_FILE) && safeStorage.isEncryptionAvailable()) ww = Object.assign(ww, JSON.parse(safeStorage.decryptString(fs.readFileSync(WW_FILE))));
  } catch (e) { log('inloggegevens: lezen mislukt', e.message); }
  return ww;
}
function wwBewaar() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  try { fs.writeFileSync(WW_FILE, safeStorage.encryptString(JSON.stringify(ww))); return true; } catch (e) { log('inloggegevens: bewaren mislukt', e.message); return false; }
}
function wwSite(e) {
  // Alleen websites (https) in een <webview> of pop-up, niet het dashboard zelf.
  if (!e.senderFrame || (win && e.sender === win.webContents)) return null;
  const o = e.senderFrame.origin;
  return /^https:\/\/[^/]+$/.test(o) ? o : null;
}
const wwGebruiker = new Map(); // site -> gebruikersnaam van de vorige stap (bijv. Microsoft: eerst e-mail, dan wachtwoord)
const wwAanbod = new Map(); // id -> { site, gebruiker, wachtwoord }
ipcMain.handle('ww-vraag', (e) => {
  const site = wwSite(e);
  if (!site) return null;
  const l = wwLaad().logins.filter((x) => x.site === site).sort((a, b) => (b.gebruikt || 0) - (a.gebruikt || 0))[0];
  return l ? { gebruiker: l.gebruiker, wachtwoord: l.wachtwoord } : null;
});
ipcMain.on('ww-gebruiker', (e, g) => {
  const site = wwSite(e);
  if (site && typeof g === 'string' && g.length < 200) wwGebruiker.set(site, g);
});
ipcMain.on('ww-gezien', (e, d) => {
  const site = wwSite(e);
  if (!site || !d || typeof d.wachtwoord !== 'string' || !d.wachtwoord || d.wachtwoord.length > 500) return;
  const data = wwLaad();
  if (data.nooit.includes(site)) return;
  const gebruiker = String(d.gebruiker || wwGebruiker.get(site) || '').slice(0, 200);
  const bestaand = data.logins.find((x) => x.site === site && x.gebruiker.toLowerCase() === gebruiker.toLowerCase());
  if (bestaand && bestaand.wachtwoord === d.wachtwoord) { bestaand.gebruikt = Date.now(); wwBewaar(); return; }
  if (!win || win.isDestroyed()) return;
  wwAanbod.clear(); // alleen de laatste vraag
  const id = crypto.randomBytes(8).toString('hex');
  wwAanbod.set(id, { site, gebruiker, wachtwoord: d.wachtwoord });
  win.webContents.send('ww-aanbod', { id, site: new URL(site).host, gebruiker, bijwerken: !!bestaand });
});
ipcMain.handle('ww-antwoord', (e, id, keuze) => {
  if (!win || e.sender !== win.webContents) return { fout: 'niet toegestaan' };
  const a = wwAanbod.get(id);
  wwAanbod.delete(id);
  if (!a) return { fout: 'verlopen' };
  const data = wwLaad();
  if (keuze === 'nooit') { if (!data.nooit.includes(a.site)) data.nooit.push(a.site); }
  else if (keuze === 'opslaan') {
    if (!safeStorage.isEncryptionAvailable()) return { fout: 'Windows kan het wachtwoord niet versleutelen; er is niets bewaard.' };
    data.logins = data.logins.filter((x) => !(x.site === a.site && x.gebruiker.toLowerCase() === a.gebruiker.toLowerCase()));
    data.logins.push({ site: a.site, gebruiker: a.gebruiker, wachtwoord: a.wachtwoord, gebruikt: Date.now() });
    log('inloggegevens: bewaard voor', a.site);
  } else return { ok: true };
  return wwBewaar() ? { ok: true } : { fout: 'Bewaren is mislukt.' };
});
ipcMain.handle('ww-lijst', (e) => {
  if (!win || e.sender !== win.webContents) return null;
  const d = wwLaad();
  return { logins: d.logins.map((x) => ({ site: x.site, gebruiker: x.gebruiker })), nooit: d.nooit.slice(), kan: safeStorage.isEncryptionAvailable() };
});
ipcMain.handle('ww-verwijder', (e, site, gebruiker) => {
  if (!win || e.sender !== win.webContents) return null;
  const d = wwLaad();
  if (gebruiker === null) d.nooit = d.nooit.filter((x) => x !== site);
  else d.logins = d.logins.filter((x) => !(x.site === site && x.gebruiker === gebruiker));
  wwBewaar();
  return true;
});

app.on('web-contents-created', (e, contents) => {
  // Elke website in een <webview> krijgt het script voor het invullen en onthouden van inloggegevens.
  contents.on('will-attach-webview', (ev, wp) => { wp.preload = WW_PRELOAD; });
  const type = contents.getType();
  if (type !== 'webview' && type !== 'window') return;
  const tag = type + '#' + contents.id;
  contents.on('did-start-navigation', (ev) => { if (ev.isMainFrame) log(tag, 'navigeert', short(ev.url)); });
  contents.on('did-fail-load', (ev, code, desc, url, isMain) => { if (isMain && code !== -3) log(tag, 'MISLUKT', code, desc, short(url)); });
  contents.on('render-process-gone', (ev, d) => log(tag, 'GECRASHT', d.reason));
  contents.on('console-message', (ev) => {
    if (ev.level === 'error') log(tag, 'console-fout', String(ev.message).slice(0, 300));
  });
  contents.on('certificate-error', (ev, url, error) => log(tag, 'CERTIFICAAT', error, short(url)));
  if (type !== 'webview') return;
  contents.setWindowOpenHandler(({ url }) => {
    log(tag, 'pop-up', short(url));
    // Webpagina's, pdf's (blob:/data:) en lege vensters openen in de app zelf, met de ingebouwde pdf-viewer.
    // Alleen andere soorten links (mailto:, tel:, …) gaan naar Windows.
    if (!/^(https?:|blob:|data:|about:blank)/i.test(url)) { shell.openExternal(url); return { action: 'deny' }; }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: { autoHideMenuBar: true, width: 1100, height: 800, icon: path.join(__dirname, 'icon.ico'), webPreferences: { partition: PARTITION, plugins: true, preload: WW_PRELOAD } },
    };
  });
});

app.on('window-all-closed', () => app.quit());
