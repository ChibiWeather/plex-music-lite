/* Chibimonk: a simple, flat music player for Plex Media Server.
   No build step. Talks to plex.tv (sign-in, server list) and your Plex server(s) directly. */
'use strict';

const APP = 'Chibimonk', VER = '1.3.0';
const PLEX_TV = localStorage.getItem('pml.tvBase') || 'https://plex.tv';

/* ---------- small helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const qs = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== '')).toString();
const fmt = ms => { if (!ms && ms !== 0) return ''; const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const sortKey = m => (m.titleSort || m.title || '').toLowerCase();
const store = {
  get(k, d) { try { const v = localStorage.getItem('pml.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('pml.' + k, JSON.stringify(v)); },
  del(k) { localStorage.removeItem('pml.' + k); },
};
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));

/* ---------- skins ---------- */
const SKINS = {
  collab:   { name: 'Collab Edition', hello: 'limited edition player · acorn dj inside', bg: 'linear-gradient(135deg,#a8e6da,#ffc2d9)', fg: '#2d2a3e', ac: '#ff6fa5', bar: '#bfeee4', font: 'ui-rounded,system-ui,sans-serif', sample: '✦♪' },
  woodland: { name: 'Woodland', hello: 'what are we listening to?', bg: '#f7ead3', fg: '#5a3520', ac: '#d9822b', bar: '#5a3520', font: 'ui-rounded,system-ui,sans-serif', sample: 'Aa ♪' },
  matrix:   { name: 'Matrix', hello: '> signal found. pick a track', bg: '#000', fg: '#00ff41', ac: '#00ff41', bar: '#000000', font: 'ui-monospace,Menlo,monospace', sample: '01♪' },
  medieval: { name: 'Medieval', hello: 'what tune shall the minstrels play?', bg: '#f1e4c3', fg: '#8e1b1b', ac: '#b0812a', icon: '#f3d9a0', bar: '#3a2312', font: 'Palatino,Georgia,serif', sample: 'Ꝥ ⚜' },
  retro:    { name: 'Retro 80s', hello: 'press play. feel the neon.', bg: 'linear-gradient(180deg,#2a0b4a,#ff2fb3)', fg: '#fff', ac: '#2de2ff', bar: '#12061f', font: 'system-ui,sans-serif', sample: '◢◤' },
  ocean:    { name: 'Ocean', hello: 'drift away for a while', bg: 'linear-gradient(180deg,#1f7a8c,#0b2a33)', fg: '#e3f6f5', ac: '#4fd1c5', bar: '#082029', font: 'ui-rounded,system-ui,sans-serif', sample: '〰' },
  space:    { name: 'Space', hello: 'tune in to the stars', bg: 'radial-gradient(circle at 30% 30%,#3b2a7a,#0b0b1e)', fg: '#ece8ff', ac: '#b18cff', bar: '#070716', font: 'system-ui,sans-serif', sample: '✦ ☾' },
  minimal:  { name: 'Minimal', hello: 'what are we listening to?', bg: '#ffffff', fg: '#1d1d1f', ac: '#2f80ed', icon: '#4a90e2', bar: '#f5f5f7', font: '-apple-system,system-ui,sans-serif', sample: 'Aa' },
};
const skin = () => SKINS[store.get('skin')] ? store.get('skin') : 'collab';
// 1.3.0: everyone gets the new Collab Edition look once; any skin can still be picked in Settings
if (!store.get('collabIntro')) { store.set('collabIntro', 1); store.set('skin', 'collab'); }
// skins that use Keith's chibi chipmunk art (every other skin uses object art only)
const CHIBI_SKINS = ['woodland', 'collab'];
function setSkin(k) {
  if (!SKINS[k]) return; store.set('skin', k);
  document.documentElement.dataset.skin = k;
  const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = SKINS[k].bar;
}
setSkin(skin());
// Matrix skin: faint falling characters behind the Home title (stops when you leave Home; off with "reduce motion")
function startRain(cv) {
  if (!cv || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const ctx = cv.getContext('2d'), chars = 'アイウエオカキクケコサシスセソ0123456789ABCDEF♪'.split('');
  const fs = 14; let w, h, cols, drops, last = 0;
  const size = () => { w = cv.width = cv.offsetWidth; h = cv.height = cv.offsetHeight; cols = Math.ceil(w / fs); drops = Array.from({ length: cols }, () => Math.random() * -20); };
  size();
  const frame = ts => {
    if (!cv.isConnected) return;
    if (ts - last > 70) {
      last = ts;
      if (cv.offsetWidth !== w) size();
      ctx.fillStyle = 'rgba(0,0,0,.12)'; ctx.fillRect(0, 0, w, h);
      ctx.font = fs + 'px ui-monospace,Menlo,monospace';
      drops.forEach((y, i) => {
        ctx.fillStyle = Math.random() < .08 ? '#c8ffd8' : '#00ff41';
        ctx.fillText(chars[Math.random() * chars.length | 0], i * fs, y * fs);
        drops[i] = y * fs > h && Math.random() > .96 ? 0 : y + 1;
      });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

let clientId = store.get('clientId');
if (!clientId) { clientId = uuid(); store.set('clientId', clientId); }

const S = {
  token: store.get('token'),
  servers: [],                       // plex.tv resources that are servers
  conn: {},                          // serverId -> {uri, token, name}
  selected: store.get('libs', []),   // [{serverId, key, title, serverName}]
  cache: {},                         // in-memory list cache
  scroll: {},
};

function plexParams(token) {
  return {
    'X-Plex-Product': APP, 'X-Plex-Version': VER, 'X-Plex-Client-Identifier': clientId,
    'X-Plex-Platform': 'Web', 'X-Plex-Device': 'Browser', 'X-Plex-Device-Name': APP,
    'X-Plex-Token': token,
  };
}

async function getJSON(url, opts = {}, timeout = 15000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { ...opts, headers: { Accept: 'application/json' }, signal: ctl.signal });
    if (r.status === 401) throw Object.assign(new Error('Not authorized'), { status: 401 });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const txt = await r.text();
    return txt ? JSON.parse(txt) : {};
  } finally { clearTimeout(t); }
}

const tv = (path, { method = 'GET', token = S.token } = {}) =>
  getJSON(`${PLEX_TV}${path}${path.includes('?') ? '&' : '?'}${qs(plexParams(token))}`, { method });

/* ---------- sign in (PIN flow) ---------- */
async function signIn() {
  const pin = await tv('/api/v2/pins?strong=true', { method: 'POST', token: null });
  store.set('pendingPin', { id: pin.id, code: pin.code, at: Date.now() });
  const authUrl = 'https://app.plex.tv/auth#?' + qs({ clientID: clientId, code: pin.code, 'context[device][product]': APP });
  const w = openSignIn(authUrl);
  return waitForPin(pin, authUrl, w);
}

// In the iPhone/iPad app, Plex sign-in opens in an in-app browser sheet; on the web, a new tab.
const nativeBrowser = () => window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser;
function openSignIn(url) {
  const B = nativeBrowser();
  if (B) { B.open({ url, presentationStyle: 'popover' }).catch(() => {}); return { close: () => B.close().catch(() => {}) }; }
  return window.open(url, '_blank');
}

// Polls plex.tv until the PIN is linked. Survives the app being reloaded (iOS home-screen apps often are).
async function waitForPin(pin, authUrl, w) {
  $('#main').innerHTML = `<div class="notice" style="margin:10vh auto"><h1>Waiting for Plex…</h1>
    <p>Finish signing in on the Plex page, then come back here.</p>
    ${authUrl ? `<p><a class="btn ghost" id="reopenSignIn" href="${esc(authUrl)}" target="_blank" rel="noopener">Open Plex sign-in again</a></p>` : ''}
    <button class="btn ghost" data-act="cancelSignIn">Cancel</button></div>`;
  const ro = $('#reopenSignIn'); if (ro && nativeBrowser()) ro.addEventListener('click', e => { e.preventDefault(); w = openSignIn(authUrl); });
  const until = pin.at ? pin.at + 15 * 60 * 1000 : Date.now() + 15 * 60 * 1000;
  // iOS can freeze a request while the Plex sheet covers the app, so each check has a hard timeout,
  // and closing the sheet or coming back to the app checks again straight away.
  let wake = null;
  const kick = () => { if (wake) { const f = wake; wake = null; f(); } };
  const onVis = () => { if (document.visibilityState === 'visible') kick(); };
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('focus', kick);
  const B = nativeBrowser(); let bl = null;
  if (B && B.addListener) { try { bl = await B.addListener('browserFinished', kick); } catch {} }
  const done = () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('focus', kick); try { bl && bl.remove(); } catch {} };
  while (Date.now() < until && store.get('pendingPin')) {
    let p; try { p = await withTimeout(tv(`/api/v2/pins/${pin.id}`, { token: null }), 6000); } catch { p = null; }
    if (!store.get('pendingPin')) break;
    if (p && p.authToken) {
      done();
      S.token = p.authToken; store.set('token', S.token); store.del('pendingPin');
      try { w && w.close(); } catch {}
      location.hash = '#/home';
      return route();
    }
    await new Promise(r => { wake = r; setTimeout(kick, 2000); });
  }
  done();
  if (store.get('pendingPin')) { store.del('pendingPin'); renderLogin('Sign-in timed out. Try again.'); }
}

function renderLogin(msg = '') {
  $('#nav').hidden = true;
  $('#main').style.marginLeft = '0';
  $('#main').innerHTML = `<div class="notice" style="margin:10vh auto">
    <h1>Chibimonk</h1>
    <p>Sign in with your Plex account, then pick which servers and music libraries to use.</p>
    ${msg ? `<p class="err">${esc(msg)}</p>` : ''}
    <button class="btn" data-act="signIn">Sign in with Plex</button></div>`;
}

function signOut() {
  store.del('token'); store.del('libs'); store.del('conn');
  S.token = null; S.selected = []; S.conn = {}; S.cache = {}; S.servers = [];
  player.stop(); location.hash = ''; renderLogin();
}

/* ---------- servers & connections ---------- */
async function loadServers(force) {
  if (S.servers.length && !force) return S.servers;
  const res = await tv('/api/v2/resources?includeHttps=1&includeRelay=1&includeIPv6=1');
  S.servers = (res || []).filter(r => (r.provides || '').split(',').includes('server'));
  return S.servers;
}

// Hard timeout that works even if the browser never settles the request (seen on iOS Safari)
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label || 'timed out')), ms))]);

async function tryUri(uri, token, timeout) {
  await withTimeout(getJSON(`${uri}/identity?${qs({ 'X-Plex-Token': token })}`, {}, timeout), timeout + 500, 'timed out');
  return uri;
}

const connecting = {};
function connect(serverId, onProgress) {
  if (S.conn[serverId]) return Promise.resolve(S.conn[serverId]);
  if (!connecting[serverId]) connecting[serverId] = quickConnect(serverId).catch(() => doConnect(serverId, onProgress)).finally(() => { delete connecting[serverId]; });
  return connecting[serverId];
}

function describe(c) {
  const kind = c.relay ? 'Plex relay' : c.local ? 'home network' : 'internet';
  return `${kind} · ${c.protocol}://${c.address}:${c.port}`;
}

// Re-use the address that worked last time without asking plex.tv first
async function quickConnect(serverId) {
  const saved = store.get('conn', {})[serverId];
  if (!saved) throw new Error('none');
  await tryUri(saved.uri, saved.token, 3500);
  return (S.conn[serverId] = saved);
}

async function doConnect(serverId, onProgress = () => {}) {
  const servers = await loadServers();
  const srv = servers.find(s => s.clientIdentifier === serverId);
  if (!srv) throw new Error('Server not found on your Plex account');
  const save = uri => {
    const info = { uri, token: srv.accessToken, name: srv.name };
    S.conn[serverId] = info;
    const all = store.get('conn', {}); all[serverId] = info; store.set('conn', all);
    return info;
  };
  const manual = store.get('manual', {})[serverId];
  const saved = store.get('conn', {})[serverId];
  const secure = location.protocol === 'https:';
  let cands = (srv.connections || []).map(c => ({ ...c, label: describe(c) }));
  if (manual) cands.unshift({ uri: manual, label: 'address you entered · ' + manual, manual: true });
  if (saved && !cands.some(c => c.uri === saved.uri)) cands.unshift({ uri: saved.uri, label: 'last working address' });
  const blocked = secure ? cands.filter(c => c.protocol === 'http' || /^http:/.test(c.uri)) : [];
  cands = cands.filter(c => !blocked.includes(c));
  const report = cands.map(c => ({ label: c.label, state: 'trying…' }));
  blocked.forEach(c => report.push({ label: c.label, state: 'skipped: insecure (http) address, Safari blocks it from an https page' }));
  onProgress(report);
  if (!cands.length) { const e = new Error(`No secure address for "${srv.name}".`); e.report = report; e.httpOnly = blocked.length > 0; throw e; }

  // Try every address at once. Prefer a direct one; only settle for the relay if nothing direct works.
  let relayWin = null;
  const attempts = cands.map((c, i) => tryUri(c.uri, srv.accessToken, c.relay ? 12000 : 9000)
    .then(uri => { report[i].state = 'OK'; onProgress(report); if (c.relay) { relayWin = uri; throw new Error('relay'); } return uri; },
          err => { report[i].state = 'failed: ' + (err.name === 'AbortError' ? 'timed out' : err.message === 'Load failed' || err.message === 'Failed to fetch' ? 'unreachable' : err.message); onProgress(report); throw err; }));
  try { return save(await Promise.any(attempts)); }
  catch {
    if (relayWin) return save(relayWin);
    const e = new Error(`Can't reach "${srv.name}" from this device.`); e.report = report; e.httpOnly = blocked.length > 0; throw e;
  }
}

async function pms(serverId, path, params = {}) {
  const c = await connect(serverId);
  const sep = path.includes('?') ? '&' : '?';
  const j = await getJSON(`${c.uri}${path}${sep}${qs({ ...plexParams(c.token), ...params })}`);
  return j.MediaContainer || {};
}
const tag = (serverId, items) => (items || []).map(m => ({ ...m, _s: serverId }));

const ART_BIG = 600;                               // one size for Now Playing + lock screen, so it's fetched once
function img(m, thumb, size = 300) {
  if (m && m._cover) return m._cover;              // downloaded / device files keep their own cover
  const c = S.conn[m._s]; if (!c || !thumb) return '';
  return `${c.uri}/photo/:/transcode?${qs({ width: size, height: size, minSize: 1, upscale: 1, url: thumb, 'X-Plex-Token': c.token })}`;
}

/* ---------- data ---------- */
// Every audio library is either mixed into "music" or gets its own section on Home ("shelf")
const isBookLib = t => /audio\s*-?\s*books?|h[öo]rb[üu]ch/i.test(t || '');
const SHELF_WORDS = /audio\s*-?\s*books?|h[öo]rb[üu]ch|podcast|language|lesson|learn|course|spoken|lecture|sleep|meditat|kids|stor(y|ies)/i;
const defaultRole = t => /music/i.test(t || '') && !SHELF_WORDS.test(t || '') ? 'music' : 'shelf';
const libId = l => `${l.serverId}|${l.key}`;
const roleOf = l => store.get('roles', {})[libId(l)] || defaultRole(l.title);
// S.selected = every audio library we know about that isn't hidden
function computeSelected() {
  S.selected = store.get('allLibs', []).filter(l => roleOf(l) !== 'hide');
  store.set('libs', S.selected);
}
function libsChanged() {
  S.cache = {}; store.del('stations2'); computeSelected();
}
// Looks at every server on the account and remembers all audio libraries (offline servers keep their last list)
let libsRefresh = null;
function refreshAllLibs() {
  if (libsRefresh) return libsRefresh;
  libsRefresh = (async () => {
    const servers = await loadServers();
    const prev = store.get('allLibs', []);
    const res = await Promise.allSettled(servers.map(async sv => {
      const mc = await withTimeout(pms(sv.clientIdentifier, '/library/sections'), 20000, 'timed out');
      return (mc.Directory || []).filter(d => d.type === 'artist').map(d => ({ serverId: sv.clientIdentifier, key: d.key, title: d.title, serverName: sv.name }));
    }));
    let all = [];
    res.forEach((r, i) => { all = all.concat(r.status === 'fulfilled' ? r.value : prev.filter(l => l.serverId === servers[i].clientIdentifier)); });
    const changed = JSON.stringify(all) !== JSON.stringify(prev);
    store.set('allLibs', all); computeSelected();
    return changed;
  })().finally(() => { setTimeout(() => { libsRefresh = null; }, 60000); });
  return libsRefresh;
}
const musicLibs = () => S.selected.filter(l => roleOf(l) === 'music');
const shelfLibs = () => S.selected.filter(l => roleOf(l) === 'shelf');
async function eachLib(fn, libs = musicLibs()) {
  const out = await Promise.allSettled(libs.map(l => fn(l)));
  const errs = out.filter(o => o.status === 'rejected').map(o => o.reason.message);
  return { items: out.filter(o => o.status === 'fulfilled').flatMap(o => o.value), errs };
}
async function cached(key, loader) {
  if (!S.cache[key]) S.cache[key] = await loader();
  return S.cache[key];
}
const getArtists = () => cached('artists', () => eachLib(async l =>
  tag(l.serverId, (await pms(l.serverId, `/library/sections/${l.key}/all`, { type: 8 })).Metadata)));
const getAlbums = () => cached('albums', () => eachLib(async l =>
  tag(l.serverId, (await pms(l.serverId, `/library/sections/${l.key}/all`, { type: 9 })).Metadata)));
const getPlaylists = () => cached('playlists', async () => {
  const ids = [...new Set(S.selected.map(l => l.serverId))];
  const out = await Promise.allSettled(ids.map(async id => tag(id, (await pms(id, '/playlists', { playlistType: 'audio' })).Metadata)));
  return { items: out.filter(o => o.status === 'fulfilled').flatMap(o => o.value), errs: out.filter(o => o.status === 'rejected').map(o => o.reason.message) };
});


/* ---------- stations (= your Plex music playlists) ---------- */
const stationId = st => `${st.sid}|${st.rk}`;
const stationArt = st => st.thumb ? img({ _s: st.sid }, st.thumb, 200) : '';
function rememberStationArt() {}

async function fetchRootStations() {
  const ids = [...new Set(S.selected.map(l => l.serverId))];
  const out = await Promise.allSettled(ids.map(async sid =>
    ((await pms(sid, '/playlists', { playlistType: 'audio' })).Metadata || []).map(p => ({
      sid, rk: p.ratingKey, title: p.title, thumb: p.composite || p.thumb, count: p.leafCount || 0, smart: !!p.smart }))));
  const items = out.filter(o => o.status === 'fulfilled').flatMap(o => o.value)
    .sort((x, y) => x.title.localeCompare(y.title, undefined, { sensitivity: 'base' }));
  return { items, errs: out.filter(o => o.status === 'rejected').map(o => o.reason.message) };
}
// Shows the remembered list instantly, then refreshes it quietly in the background
async function getRootStations() {
  if (S.cache.rootStations) return S.cache.rootStations;
  const saved = store.get('stations2');
  if (saved && saved.items && saved.items.length) {
    S.cache.rootStations = saved;
    fetchRootStations().then(fresh => {
      if (!fresh.items.length) return;
      const changed = JSON.stringify(fresh.items) !== JSON.stringify(saved.items);
      S.cache.rootStations = fresh; store.set('stations2', { items: fresh.items, errs: [] }); voice.playlists(fresh.items);
      if (changed && location.hash === '#/stations') views.stations();
    }).catch(() => {});
    return saved;
  }
  const fresh = await fetchRootStations();
  S.cache.rootStations = fresh; store.set('stations2', { items: fresh.items, errs: [] }); voice.playlists(fresh.items);
  return fresh;
}

let screenStations = [], screenAlbums = [];
function stationTiles(list) {
  screenStations = list;
  const cur = S.station && stationId(S.station);
  return `<ul class="slist">${list.map((st, i) => {
    const art = stationArt(st); const on = stationId(st) === cur;
    return `<li class="srow${on ? ' on' : ''}" data-station="${i}" data-azkey="${esc(st.title)}">
      ${art ? `<img class="sart" src="${esc(art)}" alt="" loading="lazy">` : `<div class="sart ph">♪</div>`}
      <div class="sname">${esc(st.title)}<div class="smeta">${on ? '<span class="snow">▶ playing</span>' : st.count + ' songs'}</div></div></li>`;
  }).join('') || '<div class="empty">No music playlists on your selected servers yet. Make one in Plex and it shows up here.</div>'}</ul>`;
}

let stationRun = 0;
async function playStation(st) {
  const run = ++stationRun;
  S.station = st; store.set('station', st);
  location.hash = '#/now';
  player.setStatus(`Tuning in to ${st.title}…`);
  try {
    const tracks = tag(st.sid, (await pms(st.sid, `/playlists/${st.rk}/items`)).Metadata);
    if (run !== stationRun) return;
    if (tracks.length) player.play(tracks, 0, true, st); else player.setStatus(`${st.title} is empty.`);
  } catch (e) { if (run === stationRun) player.setStatus(`Couldn't load ${st.title}: ${e.message}`); }
}

const artistOf = t => (t.originalTitle || t.grandparentTitle || '').toLowerCase();
// Re-orders a shuffled list so the same artist doesn't come up again within the next few songs.
// Artists with more songs left are picked a bit more often, so a big artist gets spread out instead of piling up at the end.
function spreadArtists(list, artist) {
  const rest = list.slice(), out = [], left = new Map();
  for (const x of rest) { const a = artist(x); left.set(a, (left.get(a) || 0) + 1); }
  const gap = Math.min(4, left.size - 1);
  while (rest.length) {
    const recent = new Set(out.slice(-Math.max(gap, 0)).map(artist));
    const ok = []; for (let i = 0; i < rest.length && ok.length < 40; i++) if (!recent.has(artist(rest[i]))) ok.push(i);
    let k = 0;
    if (ok.length) { let sum = 0; for (const i of ok) sum += left.get(artist(rest[i])); let r = Math.random() * sum;
      k = ok[ok.length - 1]; for (const i of ok) { r -= left.get(artist(rest[i])); if (r < 0) { k = i; break; } } }
    const [x] = rest.splice(k, 1); out.push(x); left.set(artist(x), left.get(artist(x)) - 1);
  }
  return out;
}

/* ---------- audiobooks: any music-type library named like "Audiobooks" ---------- */
async function shuffleEverything() {
  S.station = { sid: '', rk: 'all', title: 'shuffle all' }; stationRun++;
  location.hash = '#/now'; player.setStatus('Mixing everything…');
  const per = Math.ceil(1200 / Math.max(1, musicLibs().length));
  const { items: pool } = await eachLib(async l => tag(l.serverId, (await pms(l.serverId, `/library/sections/${l.key}/all`,
    { type: 10, sort: 'random', 'X-Plex-Container-Start': 0, 'X-Plex-Container-Size': per })).Metadata));
  // A big pool of random songs, then only a few per artist, so artists with lots of songs don't take over the mix
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const artists = new Set(pool.map(artistOf)), cap = Math.max(2, Math.ceil(400 / Math.max(1, artists.size)));
  const seen = new Map(), items = [];
  for (const t of pool) { const a = artistOf(t), n = seen.get(a) || 0; if (n < cap && items.length < 400) { seen.set(a, n + 1); items.push(t); } }
  if (items.length) player.play(items, 0, true, S.station); else player.setStatus('No songs found.');
}

/* ---------- home: random album artwork ---------- */
async function randomAlbums(n = 24) {
  const per = Math.max(6, Math.ceil(n / Math.max(1, S.selected.length)));
  const { items } = await eachLib(async l => tag(l.serverId, (await pms(l.serverId, `/library/sections/${l.key}/all`,
    { type: 9, sort: 'random', 'X-Plex-Container-Start': 0, 'X-Plex-Container-Size': per })).Metadata));
  for (let i = items.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [items[i], items[j]] = [items[j], items[i]]; }
  return items.filter(a => a.thumb).slice(0, n);
}


const pageHead = (artKey, title, sub = '') => `<div class="pagehead"><img src="${artUrl(artKey)}" alt=""><div><h1>${esc(title)}</h1>${sub ? `<div class="muted">${sub}</div>` : ''}</div></div>`;
/* ---------- A–Z jump bar (sticky, for long lists) ---------- */
const AZ = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const letterOf = t => { const c = (t || '').trim().charAt(0).toUpperCase(); return /[A-Z]/.test(c) ? c : '#'; };
const azBar = have => `<nav class="azbar" aria-label="Jump to letter">${AZ.map(L =>
  `<button data-az="${L}" class="${have && !have.has(L) ? 'off' : ''}">${L}</button>`).join('')}</nav>`;
// marks the first item of each letter with data-azmark, returns the set of letters present
function markLetters(container, getTitle) {
  const have = new Set(); container.querySelectorAll('[data-azkey]').forEach(el => {
    const L = letterOf(el.dataset.azkey); if (!have.has(L)) { have.add(L); el.dataset.azmark = L; } });
  return have;
}
function syncBar(have) { document.querySelectorAll('.azbar [data-az]').forEach(b => b.classList.toggle('off', !have.has(b.dataset.az))); }
function jumpTo(L) {
  if (azHandler) return azHandler(L);
  let el = $(`[data-azmark="${L}"]`);
  if (!el) { const i = AZ.indexOf(L); for (let j = i + 1; j < AZ.length && !el; j++) el = $(`[data-azmark="${AZ[j]}"]`); }
  if (!el) return;
  const bar = $('.azbar'); const off = (bar ? bar.offsetHeight : 0) + 10;
  window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - off, behavior: 'auto' });
}
let azHandler = null; // set by views that need custom jumping (songs)

/* ---------- rendering ---------- */
const main = () => $('#main');
const loading = (t = 'Loading…') => { main().innerHTML = `<div class="spinner">${esc(t)}</div>`; };
const errBox = errs => errs && errs.length ? `<p class="err">${errs.map(esc).join('<br>')}</p>` : '';
const back = () => `<button class="back" data-act="back">← Back</button>`;

function card(m, kind) {
  const isArtist = kind === 'artist';
  const sub = isArtist ? '' : kind === 'album' ? `${esc(m.parentTitle)}${m.year ? ' · ' + m.year : ''}` : '';
  return `<div class="card${isArtist ? ' round' : ''}" data-go="#/${kind}/${esc(m._s)}/${esc(m.ratingKey)}">
    <img class="art" loading="lazy" src="${esc(img(m, m.thumb))}" alt="" onerror="this.removeAttribute('src')">
    <div class="t ellipsis" title="${esc(m.title)}">${esc(m.title)}</div>
    ${sub ? `<div class="s ellipsis muted">${sub}</div>` : ''}</div>`;
}

function trackRows(tracks, { withArt = false, showArtist = false } = {}) {
  const cur = player.current();
  return `<ol class="tracks">${tracks.map((t, i) => `
    <li class="${withArt ? 'withart' : ''} ${cur && cur.ratingKey === t.ratingKey && cur._s === t._s ? 'playing' : ''}" data-play="${i}">
      ${withArt ? `<img loading="lazy" src="${esc(img(t, t.parentThumb || t.thumb, 100) || artUrl('cover', true))}" alt="" data-fallback="${artUrl('cover', true)}">` : `<span class="n">${t.index || i + 1}</span>`}
      <div class="ellipsis"><div class="ellipsis">${esc(t.title)}</div>${showArtist || withArt ? `<div class="sub ellipsis">${esc(t.originalTitle || t.grandparentTitle)}${withArt && t.parentTitle ? ' · ' + esc(t.parentTitle) : ''}</div>` : ''}</div>
      <span class="d">${fmt(t.duration)}</span></li>`).join('')}</ol>`;
}

// Filterable grid used by Artists and Albums
function listView({ title, data, kind, sorts }) {
  const prev = S.cache['ui_' + kind] || { q: '', sort: sorts[0][0] };
  main().innerHTML = `<h1>${title} <span class="muted" style="font-size:15px" id="cnt"></span></h1>
    <div class="toolbar">
      <input class="field grow" id="filter" placeholder="Filter ${title.toLowerCase()}…" value="${esc(prev.q)}">
      ${sorts.length > 1 ? `<select class="field" id="sort">${sorts.map(([v, l]) => `<option value="${v}" ${v === prev.sort ? 'selected' : ''}>${l}</option>`).join('')}</select>` : ''}
    </div>${errBox(data.errs)}<div class="grid" id="grid"></div>`;
  const draw = () => {
    const q = $('#filter').value.trim().toLowerCase();
    const sort = $('#sort') ? $('#sort').value : sorts[0][0];
    S.cache['ui_' + kind] = { q, sort };
    let items = data.items.filter(m => !q || (m.title || '').toLowerCase().includes(q) || (m.parentTitle || '').toLowerCase().includes(q));
    const by = {
      title: (a, b) => sortKey(a).localeCompare(sortKey(b)),
      artist: (a, b) => (a.parentTitle || '').localeCompare(b.parentTitle || '') || (a.year || 0) - (b.year || 0),
      year: (a, b) => (b.year || 0) - (a.year || 0),
    }[sort];
    items = items.slice().sort(by);
    $('#cnt').textContent = items.length;
    $('#grid').innerHTML = items.length ? items.map(m => card(m, kind)).join('') : `<div class="empty">Nothing here.</div>`;
  };
  $('#filter').oninput = draw; if ($('#sort')) $('#sort').onchange = draw;
  draw();
}

const views = {
  async home() {
    if (isOffline()) return views.downloads();
    const t = player.current();
    const shelves = shelfLibs();
    if (!S.cache.libsChecked) { S.cache.libsChecked = 1; refreshAllLibs().then(ch => { if (ch && location.hash === '#/home') { const keep = S.cache.homeAlbums; libsChanged(); S.cache.libsChecked = 1; S.cache.homeAlbums = keep; views.home(); } }).catch(() => {}); }
    const row = (href, icon, name, hint, act) => `<a ${act ? `href="#" data-act="${act}"` : `href="${href}"`}><span class="hname">${name}</span><span class="muted hhint">${hint}</span><span class="hgo">›</span></a>`;
    main().innerHTML = `<div class="home">
      ${skin() === 'collab' ? collabHead() : `<div class="hometitle">${skin() === 'matrix' ? '<canvas class="rain"></canvas>' : ''}<div class="ht-name">Chibimonk</div><div class="ht-sub">${esc(SKINS[skin()].hello)} <span class="cursor">▍</span></div></div>`}
      ${skin() === 'collab' ? '<div class="dap-screen">' + dapStatus() : ''}
      <div class="home-menu">
        ${row('', 'shuffle', 'shuffle all', 'everything, mixed', 'shuffleEverything')}
        ${row('#/artists', 'artists', 'artists', '')}
        ${row('#/stations', 'stations', 'playlists', '')}
        ${row('#/songs', 'songs', 'songs', '')}
        ${shelves.map((l, i) => row(`#/shelf/${i}`, shelfIcon(l.title), esc(l.title.toLowerCase()), '')).join('')}
        <a href="#/downloads"><span class="hname">downloads</span><span class="muted hhint" id="dlhint">${offline.count() ? offline.count() + ' songs' : 'save music for offline'}</span><span class="hgo">›</span></a>
        ${t ? row('#/now', 'now', 'playing', esc(t.title)) : ''}
      </div>${skin() === 'collab' ? '</div>' : ''}
      </div>`;
    if (skin() === 'matrix') startRain($('.rain'));
  },
  async songs() {
    main().innerHTML = `${pageHead('songs', 'Songs')}<div class="toolbar"><input class="field grow" id="sfilter" type="search" placeholder="filter songs…" value="${esc(S.cache.songQ || '')}"></div>
      ${azBar()}<div id="songList"></div><div id="more" class="spinner"></div>`;
    const per = 150; const libs = musicLibs();
    let q = S.cache.songQ || '', busy = false, all = [], pos = {}, done = {}, gen = 0;
    const counts = {}; // per library: [{key:'A', size}] from Plex, used to jump to a letter
    const load = async () => {
      if (busy || libs.every(l => done[libId(l)])) return; busy = true; $('#more').textContent = 'loading…';
      const my = gen;
      const { items } = await eachLib(async l => {
        const id = libId(l); if (done[id]) return [];
        const got = tag(l.serverId, (await pms(l.serverId, `/library/sections/${l.key}/all`,
          { type: 10, sort: 'titleSort', title: q || null, 'X-Plex-Container-Start': pos[id] || 0, 'X-Plex-Container-Size': per })).Metadata);
        pos[id] = (pos[id] || 0) + per; if (got.length < per) done[id] = true; return got;
      }, libs);
      busy = false;
      if (my !== gen || !$('#songList')) return;
      all = all.concat(items).sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
      $('#songList').innerHTML = trackRows(all, { withArt: true }); setList(all);
      $('#songList').querySelectorAll('.tracks li').forEach((li, i) => { li.dataset.azkey = all[i].titleSort || all[i].title; });
      markLetters($('#songList'));
      $('#more').textContent = libs.every(l => done[libId(l)]) ? (all.length ? '' : 'no songs found') : '';
    };
    const reset = startAt => { gen++; busy = false; all = []; pos = { ...(startAt || {}) }; done = {}; $('#songList').innerHTML = ''; window.scrollTo(0, 0); load(); };
    let tm; $('#sfilter').oninput = () => { clearTimeout(tm); tm = setTimeout(() => { q = S.cache.songQ = $('#sfilter').value.trim(); reset(); }, 300); };
    azHandler = async L => {
      if (q) { q = S.cache.songQ = ''; $('#sfilter').value = ''; }
      const startAt = {};
      await Promise.all(libs.map(async l => {
        const id = libId(l);
        if (!counts[id]) counts[id] = (await pms(l.serverId, `/library/sections/${l.key}/firstCharacter`, { type: 10 }).catch(() => ({}))).Directory || [];
        let n = 0; for (const d of counts[id]) { const k = letterOf(d.key || d.title); if (AZ.indexOf(k) >= AZ.indexOf(L)) break; n += +d.size || 0; }
        startAt[id] = n;
      }));
      reset(startAt);
    };
    const io = new IntersectionObserver(e => { if (e[0].isIntersecting) load(); }, { rootMargin: '600px' });
    io.observe($('#more')); load();
  },
  async shelf(i) {
    loading(); const lib = shelfLibs()[+i]; if (!lib) { location.hash = '#/home'; return; }
    const { items, errs } = await eachLib(async l => tag(l.serverId, (await pms(l.serverId, `/library/sections/${l.key}/all`, { type: 9, sort: 'titleSort' })).Metadata), [lib]);
    items.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    const icon = shelfIcon(lib.title);
    // A podcast-style library with a single show: list its episodes right here
    if (items.length === 1) {
      const show = items[0];
      const eps = tag(show._s, (await pms(show._s, `/library/metadata/${show.ratingKey}/children`)).Metadata);
      main().innerHTML = `${back()}${pageHead(icon, lib.title, `${eps.length} episodes`)}
        <div class="toolbar"><input class="field grow" id="shf" type="search" placeholder="filter…">
        <button class="btn" data-act="playAll">▶ Play</button></div>${azBar()}${errBox(errs)}<div id="shlist"></div>`;
      const draw = () => { const q = $('#shf').value.trim().toLowerCase();
        const list = eps.filter(t => !q || (t.title || '').toLowerCase().includes(q));
        $('#shlist').innerHTML = trackRows(list, { withArt: false }); setList(list);
        $('#shlist').querySelectorAll('.tracks li').forEach((li, j) => { li.dataset.azkey = list[j].titleSort || list[j].title; });
        syncBar(markLetters($('#shlist'))); };
      $('#shf').oninput = draw; draw(); return;
    }
    main().innerHTML = `${back()}${pageHead(icon, lib.title, `${items.length} items`)}<div class="toolbar"><input class="field grow" id="shf" type="search" placeholder="filter…"></div>
      ${azBar()}${errBox(errs)}<div class="grid" id="shgrid"></div>`;
    const draw = () => { const q = $('#shf').value.trim().toLowerCase();
      const list = items.filter(b => !q || (b.title + ' ' + (b.parentTitle || '')).toLowerCase().includes(q));
      $('#shgrid').innerHTML = list.map(b => card(b, 'album').replace('<div class="card', `<div data-azkey="${esc(b.titleSort || b.title)}" class="card`)).join('') || '<div class="empty">Nothing here.</div>';
      syncBar(markLetters($('#shgrid'))); };
    $('#shf').oninput = draw; draw();
  },
  async stations() {
    loading(); const data = await getRootStations();
    main().innerHTML = `${pageHead('stations', 'Playlists', `${data.items.length} playlists`)}${azBar()}${errBox(data.errs)}${stationTiles(data.items)}`;
    syncBar(markLetters(main()));
  },
  async now() {
    const t = player.current();
    if (!t) { main().innerHTML = `<div class="empty" style="text-align:center;padding-top:20vh">${esc(player.status() || 'Nothing playing yet.')}<br><br>${isOffline() ? '<a class="btn" href="#/home">Play downloads</a>' : '<a class="btn" href="#/stations">Pick a station</a>'}</div>`; return; }
    const art = img(t, t.parentThumb || t.thumb, ART_BIG) || artUrl('cover');
    const roots = (S.cache.rootStations && S.cache.rootStations.items) || [];
    const collab = skin() === 'collab';
    main().innerHTML = `<div class="now">
      <div class="now-bg" style="background-image:url('${esc(art)}')"></div>
      ${collab ? dapStatus(S.station ? S.station.title : 'now playing') : ''}
      <div class="now-station">${S.station ? esc(S.station.title) : 'none'}</div>
      ${collab ? `<div class="now-stage${player.paused() ? ' paused' : ''}"><div class="now-disc"></div>` : ''}
      <img class="now-art" src="${esc(art)}" alt="" data-fallback="${artUrl('cover')}">
      ${collab ? `<img class="now-sticker" src="art/${stickerFor(t)}.webp" alt="" draggable="false"></div>` : ''}
      <div class="now-title ellipsis">${esc(t.title)}</div>
      <div class="now-artist ellipsis">${esc(t.originalTitle || t.grandparentTitle || '')}</div>
      <div class="now-album ellipsis muted">${esc(t.parentTitle || '')}${t.parentYear ? ' · ' + t.parentYear : ''}</div>
      <div class="np-seek now-seek"><span class="tc">0:00</span><input class="seek2" type="range" min="0" max="1000" value="0" aria-label="Seek"><span class="td">0:00</span></div>
      <div class="now-controls">
        <button data-act="toggleShuffle" class="sm ${player.shuffled() ? 'on' : ''}" aria-label="Shuffle"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h3.5c2 0 3.2 1 4.3 2.6l2.4 4.8C14.3 16 15.5 17 17.5 17H21M17.5 4L21 7l-3.5 3M17.5 14l3.5 3-3.5 3M3 17h3.5c1.4 0 2.4-.5 3.2-1.4M14.3 8.4C15.1 7.5 16.1 7 17.5 7H21"/></svg></button>
        <button data-act="prev" aria-label="Previous">⏮</button>
        <button data-act="playPause" class="big pp2" aria-label="Play/Pause">${player.paused() ? '▶' : '⏸'}</button>
        <button data-act="next" aria-label="Next">⏭</button>
        <button data-act="toggleQueue" class="sm" aria-label="Up next">☰</button>
      </div>
      ${roots.length ? `<div class="switcher"><div class="muted" style="font-size:13px;margin-bottom:6px">Switch station</div>
        <div class="chips">${roots.map((st, i) => `<button class="chip${S.station && stationId(st) === stationId(S.station) ? ' on' : ''}" data-chip="${i}">${esc(st.title)}</button>`).join('')}</div></div>` : ''}
    </div>`;
    const seek2 = $('.seek2'); seek2.oninput = () => { seek2.dataset.drag = 1; };
    seek2.onchange = () => { player.seekFrac(seek2.value / 1000); delete seek2.dataset.drag; };
  },
  async artists() {
    loading(); const data = await getArtists();
    const all = data.items.slice().sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    main().innerHTML = `<div class="pagehead"><img src="${artUrl('artists')}" alt=""><div><h1>Artists</h1><div class="muted" id="cnt"></div></div></div>
      <div class="toolbar"><input class="field grow" id="filter" type="search" placeholder="filter artists…" value="${esc(S.cache.artistQ || '')}"></div>
      ${azBar()}${errBox(data.errs)}<ul class="alist" id="alist"></ul>`;
    const draw = () => {
      const q = (S.cache.artistQ = $('#filter').value.trim()).toLowerCase();
      const list = all.filter(a => !q || (a.title || '').toLowerCase().includes(q));
      let last = '';
      $('#cnt').textContent = `${list.length} artists`;
      $('#alist').innerHTML = list.map(a => {
        const letter = letterOf(a.titleSort || a.title);
        const head = letter !== last ? `<li class="aletter" data-azmark="${letter}">${(last = letter)}</li>` : '';
        return `${head}<li data-go="#/artist/${esc(a._s)}/${esc(a.ratingKey)}">${esc(a.title)}</li>`;
      }).join('') || '<li class="empty">No artists.</li>';
      syncBar(new Set([...document.querySelectorAll('#alist [data-azmark]')].map(e => e.dataset.azmark)));
    };
    $('#filter').oninput = draw; draw();
  },
  async albums() {
    loading(); const data = await getAlbums();
    listView({ title: 'Albums', data, kind: 'album', sorts: [['title', 'Album A–Z'], ['artist', 'Artist'], ['year', 'Newest year']] });
  },
  async artist(sid, rk) {
    loading();
    const [meta, kids] = await Promise.all([pms(sid, `/library/metadata/${rk}`), pms(sid, `/library/metadata/${rk}/children`)]);
    const a = tag(sid, meta.Metadata)[0] || {}; const albums = tag(sid, kids.Metadata).sort((x, y) => (y.year || 0) - (x.year || 0));
    const leaves = async () => tag(sid, (await pms(sid, `/library/metadata/${rk}/allLeaves`)).Metadata);
    main().innerHTML = `${back()}<div class="hero"><img class="munkhero" src="${artUrl('artists')}" alt="">
      <div class="meta"><div class="muted">Artist</div><h1>${esc(a.title)}</h1><div class="muted">${albums.length} albums</div>
      <div class="actions"><button class="btn" data-act="playArtist">▶ Play all</button><button class="btn ghost" data-act="shuffleArtist">⤮ Shuffle</button>${dlButton(`artist|${sid}|${rk}`, { kind: 'artist', title: a.title || 'Artist', sub: 'artist' }, () => leaves())}</div></div></div>
      <h2>Albums</h2><div class="grid">${albums.map(m => card(m, 'album')).join('') || '<div class="empty">No albums.</div>'}</div>`;
    main().dataset.ctx = '';
    actions.playArtist = async () => player.play(await leaves(), 0);
    actions.shuffleArtist = async () => player.play(await leaves(), 0, true);
  },
  async album(sid, rk) {
    loading();
    const [meta, kids] = await Promise.all([pms(sid, `/library/metadata/${rk}`), pms(sid, `/library/metadata/${rk}/children`)]);
    const a = tag(sid, meta.Metadata)[0] || {}; const tracks = tag(sid, kids.Metadata);
    const total = tracks.reduce((s, t) => s + (t.duration || 0), 0);
    main().innerHTML = `${back()}<div class="hero"><img src="${esc(img(a, a.thumb, 400))}" alt="">
      <div class="meta"><div class="muted">Album</div><h1>${esc(a.title)}</h1>
      <div><a href="#/artist/${esc(sid)}/${esc(a.parentRatingKey)}"><b>${esc(a.parentTitle)}</b></a>
      <span class="muted">${a.year ? ' · ' + a.year : ''} · ${tracks.length} songs · ${Math.round(total / 60000)} min</span></div>
      <div class="actions"><button class="btn" data-act="playAll">▶ Play</button><button class="btn ghost" data-act="shuffleAll">⤮ Shuffle</button>${dlButton(`album|${sid}|${rk}`, { kind: 'album', title: a.title || 'Album', sub: a.parentTitle || 'album' }, () => tracks)}</div></div></div>
      <div class="dlstatus"></div>${trackRows(tracks, { showArtist: tracks.some(t => t.originalTitle) })}`;
    setList(tracks);
  },
  async playlists() {
    loading(); const data = await getPlaylists();
    const items = data.items.slice().sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    main().innerHTML = `<h1>Playlists</h1>${errBox(data.errs)}
      <ul class="rows">${items.map(p => `<li data-go="#/playlist/${esc(p._s)}/${esc(p.ratingKey)}">
        <img loading="lazy" src="${esc(img(p, p.composite || p.thumb, 120))}" alt="">
        <div class="ellipsis"><div><b>${esc(p.title)}</b></div><div class="muted">${p.leafCount || 0} songs${p.smart ? ' · smart' : ''}</div></div></li>`).join('')
      || '<div class="empty">No music playlists on the selected servers.</div>'}</ul>`;
  },
  async playlist(sid, rk) {
    loading();
    const [meta, items] = await Promise.all([pms(sid, `/playlists/${rk}`), pms(sid, `/playlists/${rk}/items`)]);
    const p = tag(sid, meta.Metadata)[0] || {}; const tracks = tag(sid, items.Metadata);
    main().innerHTML = `${back()}<div class="hero"><img src="${esc(img(p, p.composite || p.thumb, 400))}" alt="">
      <div class="meta"><div class="muted">Playlist</div><h1>${esc(p.title)}</h1><div class="muted">${tracks.length} songs</div>
      <div class="actions"><button class="btn" data-act="playAll">▶ Play</button><button class="btn ghost" data-act="shuffleAll">⤮ Shuffle</button>${dlButton(`playlist|${sid}|${rk}`, { kind: 'playlist', title: p.title || 'Playlist', sub: 'playlist' }, () => tracks)}</div></div></div>
      <div class="dlstatus"></div>${trackRows(tracks, { withArt: true })}`;
    setList(tracks);
  },
  async search() {
    const q = S.cache.lastQuery || '';
    main().innerHTML = `${pageHead('search', 'Search')}<div class="toolbar"><input class="field grow" id="q" type="search" placeholder="Artists, albums, songs…" value="${esc(q)}" autofocus></div><div id="results"></div>`;
    let timer; const run = () => { clearTimeout(timer); timer = setTimeout(() => doSearch($('#q').value.trim()), 300); };
    $('#q').oninput = run; $('#q').focus(); if (q) doSearch(q);
  },
  /* downloads page; also the home screen while offline */
  async downloads() {
    await offline.ready();
    const off = isOffline(), n = offline.count(), sets = offline.sets();
    let space = '';
    try { if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); if (e.quota) space = `about ${fmtBytes(Math.max(0, e.quota - e.usage))} free for this app`; } } catch {}
    const setRow = s => { const st = offline.setStatus(s.id);
      return `<li data-go="#/dlset/${encodeURIComponent(s.id)}"><div class="ellipsis grow1"><div class="ellipsis"><b>${esc(s.title)}</b></div>
        <div class="muted ellipsis" style="font-size:13px">${esc(s.sub || s.kind)} · ${st.have}${st.total !== st.have ? '/' + st.total : ''} song${st.total === 1 ? '' : 's'}</div></div>
        <button class="rm" data-rmset="${esc(s.id)}" aria-label="Remove">✕</button></li>`; };
    main().innerHTML = `${off ? `<div class="hometitle"><div class="ht-name">Chibimonk</div><div class="ht-sub">${navigator.onLine === false ? 'no signal' : 'offline mode'} · playing what's on this device</div></div>`
      : `${back()}${pageHead('songs', 'Downloads')}`}
      <div class="switchrow" data-act="toggleOffline"><div><b>Offline mode</b><div class="muted" style="font-size:13px">${navigator.onLine === false ? 'No connection right now, so only downloads play.' : 'Only play music saved on this device (saves data).'}</div></div>
        <span class="switch${off ? ' on' : ''}" role="switch" aria-checked="${off}"></span></div>
      <div class="dlstatus">${esc(dlStatusText())}</div>
      <div class="home-menu">
        ${n ? `<a href="#" data-act="shuffleDownloads"><span class="hname">shuffle downloads</span><span class="muted hhint">${n} songs</span><span class="hgo">›</span></a>
        <a href="#/dlsongs"><span class="hname">songs</span><span class="muted hhint"></span><span class="hgo">›</span></a>` : ''}
        ${off ? '' : `<a href="#/dlall"><span class="hname">download everything</span><span class="muted hhint">whole music library</span><span class="hgo">›</span></a>`}
        <a href="#" data-act="pickFiles"><span class="hname">add files from this device</span><span class="muted hhint">mp3, m4a, flac…</span><span class="hgo">›</span></a>
      </div>
      <input type="file" id="filePick" accept="audio/*,.mp3,.m4a,.aac,.flac,.wav,.ogg,.opus,.aiff" multiple hidden>
      ${sets.length ? `<h2>saved</h2><ul class="rows dlsets">${sets.map(setRow).join('')}</ul>` : `<p class="muted" style="margin-top:18px">${off ? 'Nothing is downloaded yet. Connect to the internet, then tap ⬇ Download on an album, playlist or artist.' : 'Tap ⬇ Download on any album, playlist or artist page, or download everything. Downloaded songs play with no signal.'}</p>`}
      <div class="toolbar" style="margin-top:18px">
        <label class="muted" style="font-size:14px">Download quality <select class="field" id="dlq">
          <option value="original" ${store.get('dlQuality', 'original') === 'original' ? 'selected' : ''}>original files</option>
          <option value="small" ${store.get('dlQuality', 'original') === 'small' ? 'selected' : ''}>smaller MP3 copies</option></select></label>
      </div>
      <p class="muted mono" style="font-size:13px">${fmtBytes(offline.totalBytes())} used${space ? ' · ' + space : ''}${n ? ` · <button class="linkish" data-act="removeAllDownloads">remove all downloads</button>` : ''}</p>`;
    $('#dlq').onchange = e => store.set('dlQuality', e.target.value);
    $('#filePick').onchange = async e => {
      const files = [...e.target.files]; if (!files.length) return;
      const st = $('.dlstatus');
      try { const added = await offline.importFiles(files, (i, of, name) => { if (st) st.textContent = `Adding ${i} of ${of}: ${name}`; });
        if (location.hash.startsWith('#/downloads') || location.hash === '#/home') { await route(); const s2 = $('.dlstatus'); if (s2) s2.textContent = `Added ${added} song${added === 1 ? '' : 's'}.`; } }
      catch (err) { if (st) st.textContent = /quota/i.test(err.name + err.message) ? 'Not enough room on this device.' : `Couldn't add files: ${err.message}`; }
    };
  },
  async dlset(id) {
    await offline.ready();
    const s = offline.set(id); if (!s) { location.hash = '#/downloads'; return; }
    const tracks = offline.setTracks(id);
    const cover = tracks.find(t => t._cover);
    main().innerHTML = `${back()}<div class="hero">${cover ? `<img src="${esc(cover._cover)}" alt="">` : `<img class="munkhero" src="${artUrl('cover')}" alt="">`}
      <div class="meta"><div class="muted">Downloaded</div><h1>${esc(s.title)}</h1><div class="muted">${esc(s.sub || '')} · ${tracks.length} songs</div>
      <div class="actions"><button class="btn" data-act="playAll">▶ Play</button><button class="btn ghost" data-act="shuffleAll">⤮ Shuffle</button></div></div></div>
      <div class="dlstatus"></div>${trackRows(tracks, { withArt: true })}`;
    setList(tracks);
  },
  async dlsongs() {
    await offline.ready();
    const all = offline.tracks().sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    main().innerHTML = `${back()}${pageHead('songs', 'Downloaded songs', `${all.length} songs`)}<div class="toolbar"><input class="field grow" id="dsf" type="search" placeholder="filter…"></div>${azBar()}<div id="dslist"></div>`;
    const draw = () => { const q = $('#dsf').value.trim().toLowerCase();
      const list = all.filter(t => !q || [t.title, t.grandparentTitle, t.originalTitle, t.parentTitle].join(' ').toLowerCase().includes(q));
      $('#dslist').innerHTML = trackRows(list, { withArt: true }); setList(list);
      $('#dslist').querySelectorAll('.tracks li').forEach((li, j) => { li.dataset.azkey = list[j].titleSort || list[j].title; });
      syncBar(markLetters($('#dslist'))); };
    $('#dsf').oninput = draw; draw();
  },
  // "download everything": counts the music libraries first and shows how much room it needs
  async dlall() {
    loading('Counting your music…');
    const libs = musicLibs(); const tracks = []; const errs = [];
    await Promise.all(libs.map(async l => {
      try { for (let start = 0; ; start += 1000) {
        const got = tag(l.serverId, (await pms(l.serverId, `/library/sections/${l.key}/all`, { type: 10, 'X-Plex-Container-Start': start, 'X-Plex-Container-Size': 1000 })).Metadata);
        tracks.push(...got); if (got.length < 1000) break; } } catch (e) { errs.push(`${l.title}: ${e.message}`); }
    }));
    await offline.ready();
    const todo = tracks.filter(t => !offline.has(t));
    const size = todo.reduce((n, t) => n + ((t.Media && t.Media[0] && t.Media[0].Part && t.Media[0].Part[0] && t.Media[0].Part[0].size) || 0), 0);
    const mins = todo.reduce((n, t) => n + (t.duration || 0), 0) / 60000;
    let free = 0; try { const e = await navigator.storage.estimate(); free = Math.max(0, (e.quota || 0) - (e.usage || 0)); } catch {}
    const small = store.get('dlQuality', 'original') === 'small';
    const need = small ? mins * 60 * 320000 / 8 : size;   // smaller copies: at most ~320 kbps MP3
    main().innerHTML = `${back()}${pageHead('songs', 'Download everything')}${errBox(errs)}
      <div class="notice"><p><b>${todo.length} songs</b> to download${tracks.length !== todo.length ? ` (${tracks.length - todo.length} already saved)` : ''}.</p>
      <p>Needs about <b>${fmtBytes(need)}</b>${small ? ' as smaller MP3 copies (often less)' : ' as original files'}.${free ? ` This app has about <b>${fmtBytes(free)}</b> of room on this device.` : ''}</p>
      ${free && need > free ? `<p class="err">That's more than there's room for. Downloads stop when the space runs out${small ? '' : '; smaller MP3 copies take much less room'}.</p>` : ''}
      <p class="muted" style="font-size:13px">Keep the app open while it downloads: iPhone and iPad pause web downloads in the background. It picks up where it left off next time you open the app.</p>
      <div class="toolbar"><button class="btn" id="goAll" ${todo.length ? '' : 'disabled'}>⬇ Download ${todo.length} songs</button>
      ${small ? '' : '<button class="btn ghost" id="goSmall">Use smaller copies</button>'}</div></div>`;
    $('#goAll').onclick = async () => { $('#goAll').disabled = true; await offline.add({ id: 'all', kind: 'library', title: 'Everything', sub: 'whole music library' }, todo.concat(tracks.filter(t => offline.has(t)))); location.hash = '#/downloads'; };
    if ($('#goSmall')) $('#goSmall').onclick = () => { store.set('dlQuality', 'small'); views.dlall(); };
  },
  async settings() {
    loading('Finding your Plex servers…');
    let servers; try { servers = await loadServers(true); } catch (e) { if (e.status === 401) return signOut(); throw e; }
    main().innerHTML = `<h1>Settings</h1>
      <h2>skin</h2><div class="skins">${Object.entries(SKINS).map(([k, v]) => `<button class="skin${skin() === k ? ' on' : ''}" data-pickskin="${k}">
        <span class="sw" style="background:${v.bg};border-color:${v.ac}"><img src="${CHIBI_SKINS.includes(k) ? 'art/acorn-sm.webp' : `art/skins/${k}/home-sm.webp`}" alt=""></span><span>${esc(v.name)}</span></button>`).join('')}</div>
      <h2>servers &amp; libraries</h2>
      <p class="muted">Changes apply right away. Only libraries named "Music" are mixed into music; everything else gets its own spot on home.</p>
      <div id="srvList">${servers.map(s => `<div class="server" data-sid="${esc(s.clientIdentifier)}">
        <h3>${esc(s.name)} ${s.owned ? '' : '<span class="muted" style="font-weight:400">(shared with you)</span>'}</h3>
        <div class="libs muted">Connecting…</div></div>`).join('') || '<div class="empty">No Plex servers found on this account.</div>'}</div>
      <div class="toolbar" style="margin-top:20px"><a class="btn" href="#/home">Done</a>
      <button class="btn ghost" data-act="signOut">Sign out</button></div>
      <p class="muted" style="font-family:var(--mono);font-size:13px;margin-top:28px">version ${VER} · <button class="linkish" data-act="forceUpdate">check for update</button></p>`;
    servers.forEach(s => connectBox(s));
  },
};

function connectBox(s) {
  const box = $(`.server[data-sid="${CSS.escape(s.clientIdentifier)}"] .libs`); if (!box) return;
  const showReport = (report, title) => `<div class="muted">${esc(title)}</div><ul class="conn-report">${report.map(r =>
    `<li><span class="${r.state === 'OK' ? 'ok' : r.state.startsWith('trying') ? '' : 'err'}">${esc(r.state)}</span> <span class="muted">${esc(r.label)}</span></li>`).join('')}</ul>`;
  box.classList.add('muted'); box.innerHTML = 'Connecting…';
  connect(s.clientIdentifier, report => { if (!S.conn[s.clientIdentifier]) box.innerHTML = showReport(report, 'Connecting…'); })
    .then(() => pms(s.clientIdentifier, '/library/sections')).then(mc => {
      const libs = (mc.Directory || []).filter(d => d.type === 'artist');
      // keep the master list in sync with what this server has
      const all = store.get('allLibs', []).filter(x => x.serverId !== s.clientIdentifier)
        .concat(libs.map(d => ({ serverId: s.clientIdentifier, key: d.key, title: d.title, serverName: s.name })));
      if (JSON.stringify(all) !== JSON.stringify(store.get('allLibs', []))) { store.set('allLibs', all); libsChanged(); }
      box.classList.remove('muted');
      box.innerHTML = libs.length ? libs.map(l => {
        const role = roleOf({ serverId: s.clientIdentifier, key: l.key, title: l.title });
        return `<div class="librow"><span class="ellipsis">${esc(l.title)}</span>
          <select class="field rolesel" data-sid="${esc(s.clientIdentifier)}" data-key="${esc(l.key)}" data-title="${esc(l.title)}" data-sname="${esc(s.name)}">
            <option value="music" ${role === 'music' ? 'selected' : ''}>mix into music</option>
            <option value="shelf" ${role === 'shelf' ? 'selected' : ''}>show on home</option>
            <option value="hide" ${role === 'hide' ? 'selected' : ''}>hide</option></select></div>`;
      }).join('') : '<span class="muted">No music libraries on this server.</span>';
    }).catch(e => {
      box.classList.remove('muted');
      const sid = esc(s.clientIdentifier);
      box.innerHTML = `<p class="err" style="margin:4px 0 8px">${esc(e.message)}</p>
        ${e.report ? showReport(e.report, 'What I tried:') : ''}
        <div class="help muted">
          <b>Things that usually fix it</b>
          <ol>
            <li>On the Plex server: Settings → Remote Access → make sure it says <i>Fully accessible outside your network</i>.</li>
            <li>Settings → Network → <i>Secure connections</i> = <b>Preferred</b>${e.httpOnly ? ' (your server only offered insecure addresses, so this is likely the problem)' : ''}.</li>
            <li>If your Wi-Fi router blocks "plex.direct" addresses (DNS rebinding protection), try on mobile data, or allow plex.direct in the router.</li>
          </ol>
        </div>
        <div class="toolbar" style="margin:10px 0 0">
          <button class="btn ghost" data-retry="${sid}">Retry</button>
          <input class="field grow" data-manual-for="${sid}" placeholder="Or type the server address, e.g. https://…plex.direct:32400">
          <button class="btn ghost" data-manual-save="${sid}">Use address</button>
        </div>`;
    });
}

async function doSearch(q) {
  S.cache.lastQuery = q; const out = $('#results'); if (!out) return;
  if (!q) { out.innerHTML = ''; return; }
  if (isOffline()) {                             // no signal: search what's downloaded
    await offline.ready(); const ql = q.toLowerCase();
    const tracks = offline.tracks().filter(t => [t.title, t.grandparentTitle, t.originalTitle, t.parentTitle].join(' ').toLowerCase().includes(ql)).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    out.innerHTML = `<p class="muted" style="font-size:13px">Offline: searching downloads only.</p>` + (tracks.length ? trackRows(tracks, { withArt: true }) : '<div class="empty">No downloaded songs match.</div>');
    return setList(tracks);
  }
  out.innerHTML = '<div class="spinner">Searching…</div>';
  const { items: hubs, errs } = await eachLib(async l =>
    ((await pms(l.serverId, '/hubs/search', { query: q, sectionId: l.key, limit: 30 })).Hub || [])
      .map(h => ({ type: h.type, items: tag(l.serverId, h.Metadata) })));
  if (S.cache.lastQuery !== q) return;
  const pick = t => hubs.filter(h => h.type === t).flatMap(h => h.items);
  const artists = pick('artist'), albums = pick('album'), tracks = pick('track');
  out.innerHTML = errBox(errs) +
    (artists.length ? `<h2>Artists</h2><div class="grid">${artists.map(m => card(m, 'artist')).join('')}</div>` : '') +
    (albums.length ? `<h2>Albums</h2><div class="grid">${albums.map(m => card(m, 'album')).join('')}</div>` : '') +
    (tracks.length ? `<h2>Songs</h2>${trackRows(tracks, { withArt: true })}` : '') +
    (!artists.length && !albums.length && !tracks.length ? '<div class="empty">No matches.</div>' : '');
  setList(tracks);
}

// The track list currently on screen (for click-to-play and Play/Shuffle buttons)
let screenList = [];
function setList(tracks) {
  screenList = tracks;
  actions.playAll = () => player.play(screenList, 0);
  actions.shuffleAll = () => player.play(screenList, 0, true);
}


/* ---------- downloads: music saved on this device (IndexedDB), offline mode, files from the device ---------- */
const fmtBytes = n => n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? Math.round(n / 1e6) + ' MB' : Math.max(0, Math.round((n || 0) / 1e3)) + ' KB';
const isOffline = () => store.get('offlineMode', false) || navigator.onLine === false;
const offline = (() => {
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('chibimonk', 1);
    r.onupgradeneeded = () => { const d = r.result; ['tracks', 'sets', 'covers', 'queue'].forEach(n => { if (!d.objectStoreNames.contains(n)) d.createObjectStore(n, { keyPath: 'id' }); }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (name, mode, fn) => { const d = await db(); return new Promise((res, rej) => {
    const t = d.transaction(name, mode); let out; const req = fn(t.objectStore(name));
    if (req) req.onsuccess = () => { out = req.result; };
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('aborted')); }); };
  const get = (n, id) => tx(n, 'readonly', s => s.get(id));
  const put = (n, v) => tx(n, 'readwrite', s => s.put(v));
  const del = (n, id) => tx(n, 'readwrite', s => s.delete(id));
  const all = n => tx(n, 'readonly', s => s.getAll());
  const clear = n => tx(n, 'readwrite', s => s.clear());

  const idx = new Map();        // track id -> { meta, bytes, coverKey }
  const covers = new Map();     // cover key -> object URL
  let sets = [];                // [{ id, kind, title, sub, ids, at }]
  let q = [];                   // download queue [{ id, meta }]
  let running = false, current = null, curBytes = 0, doneCount = 0, failed = 0, note = '';
  const keyOf = t => `${t._s}|${t.ratingKey}`;
  const slim = t => ({ _s: t._s, ratingKey: t.ratingKey, title: t.title, titleSort: t.titleSort, grandparentTitle: t.grandparentTitle,
    originalTitle: t.originalTitle, parentTitle: t.parentTitle, parentRatingKey: t.parentRatingKey, parentYear: t.parentYear,
    index: t.index, parentIndex: t.parentIndex, duration: t.duration, parentThumb: t.parentThumb, thumb: t.thumb, Media: t.Media });
  const view = id => { const r = idx.get(id); return r ? { ...r.meta, _cover: covers.get(r.coverKey) || '' } : null; };

  let ready = (async () => {
    try {
      for (const c of await all('covers')) if (c.blob) covers.set(c.id, URL.createObjectURL(c.blob));
      for (const r of await all('tracks')) idx.set(r.id, { meta: r.meta, bytes: r.bytes, coverKey: r.coverKey });
      sets = await all('sets');
      q = (await all('queue')).sort((a, b) => a.at - b.at);
    } catch (e) { note = 'Downloads are not available in this browser (' + e.message + ').'; }
    changed();
    if (q.length) run();
  })();

  // views listen for this to refresh their download buttons and progress line
  let tick = 0;
  function changed() { if (tick) return; tick = requestAnimationFrame(() => { tick = 0; document.dispatchEvent(new Event('offline-change')); }); }

  const totalBytes = () => { let n = 0; for (const r of idx.values()) n += r.bytes || 0; return n; };
  const setStatus = id => {
    const s = sets.find(x => x.id === id); if (!s) return { state: 'none' };
    const have = s.ids.filter(i => idx.has(i)).length;
    return { state: have === s.ids.length ? 'done' : 'partial', have, total: s.ids.length };
  };

  async function saveCover(t) {
    const thumb = t.parentThumb || t.thumb; if (!thumb) return null;
    const key = `${t._s}|${thumb}`; if (covers.has(key)) return key;
    try {
      const r = await withTimeout(fetch(img(t, thumb, 600)), 20000); if (!r.ok) return null;
      const blob = await r.blob(); await put('covers', { id: key, blob }); covers.set(key, URL.createObjectURL(blob)); return key;
    } catch { return null; }
  }
  async function saveTrack(t) {
    await withTimeout(connect(t._s), 20000);
    const small = store.get('dlQuality', 'original') === 'small';
    const tc = small || player.needsTranscode(t);
    const ctl = new AbortController(); let idle = setTimeout(() => ctl.abort(), 45000);
    const r = await fetch(player.streamUrl(t, tc), { signal: ctl.signal });
    if (!r.ok) { clearTimeout(idle); throw new Error('HTTP ' + r.status); }
    const reader = r.body.getReader(), chunks = []; curBytes = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      chunks.push(value); curBytes += value.length; changed();
      clearTimeout(idle); idle = setTimeout(() => ctl.abort(), 45000);
    }
    clearTimeout(idle);
    const m = t.Media && t.Media[0];
    const type = tc ? 'audio/mpeg' : (player.mimeOf(m && m.container) || r.headers.get('content-type') || 'audio/mpeg');
    const audio = new Blob(chunks, { type });
    const coverKey = await saveCover(t);
    const id = keyOf(t), meta = slim(t);
    await put('tracks', { id, meta, audio, coverKey, bytes: audio.size, at: Date.now() });
    idx.set(id, { meta, bytes: audio.size, coverKey });
  }

  async function run() {
    if (running) return; running = true; note = '';
    try {
      while (q.length && navigator.onLine !== false) {
        const job = q[0]; current = job; changed();
        if (!idx.has(job.id)) {
          try { await saveTrack(job.meta); }
          catch (e) {
            if (e && (e.name === 'QuotaExceededError' || /quota|space/i.test(e.message || ''))) {
              note = 'This device ran out of room for downloads. Remove some, or switch to smaller copies, then tap resume.'; break;
            }
            job.tries = (job.tries || 0) + 1;
            if (job.tries < 3) { q.push(q.shift()); await new Promise(r => setTimeout(r, 3000)); continue; }
            failed++;
          }
        }
        q.shift(); doneCount++; del('queue', job.id).catch(() => {}); changed();
      }
    } finally { running = false; current = null; curBytes = 0; if (!q.length) { doneCount = 0; } changed(); }
  }

  let askedPersist = false;
  async function add(info, tracks) {
    await ready;
    if (!askedPersist && navigator.storage && navigator.storage.persist) { askedPersist = true; navigator.storage.persist().catch(() => {}); }
    tracks = tracks.filter(t => t && t.ratingKey);
    const ids = tracks.map(keyOf);
    const old = sets.find(s => s.id === info.id);
    const set = { ...info, ids: [...new Set([...(old ? old.ids : []), ...ids])], at: old ? old.at : Date.now() };
    sets = sets.filter(s => s.id !== info.id).concat(set); await put('sets', set);
    const queued = new Set(q.map(j => j.id)), now = Date.now(), jobs = [];
    tracks.forEach((t, i) => { const id = ids[i]; if (!idx.has(id) && !queued.has(id)) { queued.add(id); jobs.push({ id, meta: slim(t), at: now + i }); } });
    q.push(...jobs);
    await tx('queue', 'readwrite', s => { jobs.forEach(j => s.put(j)); });
    changed(); run();
  }
  // removes a download set and every song no other set still uses
  async function removeSet(id) {
    await ready;
    sets = sets.filter(s => s.id !== id); await del('sets', id);
    const keep = new Set(sets.flatMap(s => s.ids));
    const gone = [...idx.keys()].filter(k => !keep.has(k));
    const qGone = q.filter(j => !keep.has(j.id)); q = q.filter(j => keep.has(j.id));
    await tx('tracks', 'readwrite', s => { gone.forEach(k => s.delete(k)); });
    await tx('queue', 'readwrite', s => { qGone.forEach(j => s.delete(j.id)); });
    gone.forEach(k => idx.delete(k));
    const usedCovers = new Set([...idx.values()].map(r => r.coverKey));
    for (const [k, u] of covers) if (!usedCovers.has(k)) { URL.revokeObjectURL(u); covers.delete(k); del('covers', k).catch(() => {}); }
    changed();
  }
  async function removeAll() {
    await ready; q = []; sets = []; idx.clear();
    for (const u of covers.values()) URL.revokeObjectURL(u); covers.clear();
    await Promise.all(['tracks', 'sets', 'covers', 'queue'].map(clear)); changed();
  }
  let lastUrl = null;
  async function audioUrl(t) {
    const r = await get('tracks', keyOf(t)); if (!r || !r.audio) return null;
    if (lastUrl) URL.revokeObjectURL(lastUrl);
    return (lastUrl = URL.createObjectURL(r.audio));
  }

  /* files picked from the device (Files app on iPhone/iPad, any folder on a computer) */
  const ascii = u => String.fromCharCode(...u);
  function decodeText(d) {
    const enc = d[0]; let b = d.subarray(1); let s;
    try {
      if (enc === 0) s = new TextDecoder('iso-8859-1').decode(b);
      else if (enc === 1) s = new TextDecoder(b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : 'utf-16le').decode(b[0] === 0xfe || b[0] === 0xff ? b.subarray(2) : b);
      else if (enc === 2) s = new TextDecoder('utf-16be').decode(b);
      else s = new TextDecoder('utf-8').decode(b);
    } catch { s = ''; }
    return s.replace(/\0+$/, '').split('\0')[0].trim();
  }
  // Reads title/artist/album/track/cover from an MP3's ID3v2 tag (other files use the file name)
  async function readTags(file) {
    const h = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (h[0] !== 0x49 || h[1] !== 0x44 || h[2] !== 0x33 || h[3] < 3) return {};
    const ver = h[3], syn = (a, i) => (a[i] << 21) | (a[i + 1] << 14) | (a[i + 2] << 7) | a[i + 3], be = (a, i) => ((a[i] << 24) | (a[i + 1] << 16) | (a[i + 2] << 8) | a[i + 3]) >>> 0;
    const b = new Uint8Array(await file.slice(10, 10 + syn(h, 6)).arrayBuffer());
    const out = {}; let p = 0;
    if (h[5] & 0x40) p = ver === 4 ? syn(b, 0) : be(b, 0) + 4;
    while (p + 10 <= b.length) {
      const id = ascii(b.subarray(p, p + 4)); if (!/^[A-Z0-9]{4}$/.test(id)) break;
      const size = ver === 4 ? syn(b, p + 4) : be(b, p + 4);
      const d = b.subarray(p + 10, p + 10 + size); p += 10 + size;
      if (!size) continue;
      if (id === 'TIT2') out.title = decodeText(d);
      else if (id === 'TPE1') out.artist = decodeText(d);
      else if (id === 'TALB') out.album = decodeText(d);
      else if (id === 'TRCK') out.track = parseInt(decodeText(d), 10) || undefined;
      else if (id === 'APIC' && !out.cover) {
        const enc = d[0]; let i = d.indexOf(0, 1); const mime = ascii(d.subarray(1, i)) || 'image/jpeg'; i += 2;
        if (enc === 1 || enc === 2) { while (i + 1 < d.length && !(d[i] === 0 && d[i + 1] === 0)) i += 2; i += 2; } else { while (i < d.length && d[i] !== 0) i++; i++; }
        if (i < d.length) out.cover = new Blob([d.slice(i)], { type: mime.includes('/') ? mime : 'image/' + mime.toLowerCase() });
      }
    }
    return out;
  }
  const durationOf = blob => new Promise(res => {
    const a = new Audio(), u = URL.createObjectURL(blob); let t;
    const end = v => { clearTimeout(t); URL.revokeObjectURL(u); res(v); };
    a.preload = 'metadata'; a.onloadedmetadata = () => end(isFinite(a.duration) ? Math.round(a.duration * 1000) : 0); a.onerror = () => end(0);
    t = setTimeout(() => end(0), 5000); a.src = u;
  });
  const EXT_MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/mp4', mp4: 'audio/mp4', flac: 'audio/flac', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', aif: 'audio/aiff', aiff: 'audio/aiff' };
  async function importFiles(files, onProgress = () => {}) {
    await ready;
    const ids = []; let n = 0;
    for (const f of files) {
      onProgress(++n, files.length, f.name);
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      if (!(f.type || '').startsWith('audio/') && !EXT_MIME[ext]) continue;
      const tags = await readTags(f).catch(() => ({}));
      let title = tags.title, artist = tags.artist;
      const base = f.name.replace(/\.[^.]+$/, '');
      if (!title) { const parts = base.split(' - '); if (parts.length > 1) { artist = artist || parts[0].trim(); title = parts.slice(1).join(' - ').trim(); } else title = base; }
      const rk = uuid(), id = 'local|' + rk;
      const audio = f.slice(0, f.size, f.type || EXT_MIME[ext] || 'audio/mpeg');
      let coverKey = null;
      if (tags.cover) { coverKey = 'local|' + (tags.album || rk); if (!covers.has(coverKey)) { await put('covers', { id: coverKey, blob: tags.cover }); covers.set(coverKey, URL.createObjectURL(tags.cover)); } }
      const meta = { _s: 'local', ratingKey: rk, title, grandparentTitle: artist || '', parentTitle: tags.album || '', index: tags.track, duration: await durationOf(audio) };
      await put('tracks', { id, meta, audio, coverKey, bytes: f.size, at: Date.now() });
      idx.set(id, { meta, bytes: f.size, coverKey }); ids.push(id);
    }
    if (ids.length) {
      const old = sets.find(s => s.id === 'local');
      const set = { id: 'local', kind: 'local', title: 'From this device', sub: 'files you added', ids: [...(old ? old.ids : []), ...ids], at: old ? old.at : Date.now() };
      sets = sets.filter(s => s.id !== 'local').concat(set); await put('sets', set);
    }
    changed(); return ids.length;
  }

  return {
    ready: () => ready, has: t => !!t && idx.has(keyOf(t)), count: () => idx.size, totalBytes, view,
    tracks: () => [...idx.keys()].map(view), sets: () => sets.slice().sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })),
    set: id => sets.find(s => s.id === id), setTracks: id => { const s = sets.find(x => x.id === id); return s ? s.ids.map(view).filter(Boolean) : []; },
    setStatus, add, removeSet, removeAll, audioUrl, importFiles, run,
    progress: () => ({ running, left: q.length, done: doneCount, failed, current: current && current.meta, curBytes, note }),
  };
})();

/* the download button on album / playlist / artist pages */
const dlCtx = {};
function dlLabel(id) {
  const st = offline.setStatus(id);
  if (st.state === 'done') return '✓ Downloaded';
  if (st.state === 'partial') return `⬇ ${st.have}/${st.total}`;
  return '⬇ Download';
}
const dlButton = (id, info, getTracks) => { dlCtx[id] = { info: { id, ...info }, getTracks }; return `<button class="btn ghost dlbtn" data-dl="${esc(id)}">${dlLabel(id)}</button>`; };
async function onDownloadTap(b) {
  const id = b.dataset.dl, ctx = dlCtx[id]; if (!ctx) return;
  if (offline.setStatus(id).state === 'done') {
    if (!b.dataset.confirm) { b.dataset.confirm = 1; b.textContent = 'Tap again to remove'; setTimeout(() => { delete b.dataset.confirm; b.textContent = dlLabel(id); }, 3000); return; }
    delete b.dataset.confirm; return offline.removeSet(id);
  }
  b.textContent = 'Starting…';
  try { await offline.add(ctx.info, await ctx.getTracks()); } catch (e) { b.textContent = 'Failed: ' + e.message; }
}
function dlStatusText() {
  const p = offline.progress();
  if (p.note) return p.note;
  if (!p.left) return p.failed ? `${p.failed} songs couldn't be downloaded.` : '';
  if (navigator.onLine === false) return `${p.left} songs waiting for a connection.`;
  return `Downloading ${p.done + 1} of ${p.done + p.left}${p.current ? ': ' + p.current.title : ''}${p.curBytes ? ' · ' + fmtBytes(p.curBytes) : ''}`;
}
document.addEventListener('offline-change', () => {
  document.querySelectorAll('[data-dl]').forEach(b => { if (!b.dataset.confirm) b.textContent = dlLabel(b.dataset.dl); });
  document.querySelectorAll('.dlstatus').forEach(el => { el.textContent = dlStatusText(); });
  const h = $('#dlhint'); if (h) h.textContent = offline.count() ? `${offline.count()} songs` : 'save music for offline';
});

/* ---------- chibi menu icons (original, drawn here) ---------- */
const chibi = (body, size = 28) => `<svg class="chibi" viewBox="0 0 32 32" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const face = (x1, x2, y) => `<circle cx="${x1}" cy="${y}" r="1.9" fill="#2a2420" stroke="none"/><circle cx="${x2}" cy="${y}" r="1.9" fill="#2a2420" stroke="none"/>
  <circle cx="${x1 + .6}" cy="${y - .7}" r=".65" fill="#fff" stroke="none"/><circle cx="${x2 + .6}" cy="${y - .7}" r=".65" fill="#fff" stroke="none"/>
  <path d="M${(x1 + x2) / 2 - 1.3} ${y + 2.6} q1.3 1.2 2.6 0" stroke="#2a2420" stroke-width="1.4"/>
  <ellipse class="blush" cx="${x1 - 2.4}" cy="${y + 2.5}" rx="1.8" ry="1.1"/><ellipse class="blush" cx="${x2 + 2.4}" cy="${y + 2.5}" rx="1.8" ry="1.1"/>`;
const F = c => `fill="${c}"`;
const SHAPES = {
  home: `<path d="M4 16L16 5l12 11" /><rect x="7" y="13.5" width="18" height="14" rx="5" ${F('var(--c-home)')}/>${face(12.5, 19.5, 19.5)}`,
  stations: `<path d="M11 11l9-6"/><circle cx="21" cy="4.5" r="1.8" fill="currentColor" stroke="none"/><rect x="4" y="11" width="24" height="16" rx="7" ${F('var(--c-pl)')}/>${face(12, 20, 18)}`,
  artists: `<path d="M5 29c1-6 5-8 11-8s10 2 11 8" ${F('var(--c-art)')}/><circle cx="16" cy="12" r="8.5" ${F('var(--c-art)')}/><path d="M8 10c2-5 14-5 16 0" stroke-width="2.4"/>${face(12.5, 19.5, 13)}`,
  songs: `<path d="M17 21V5l9 3v4l-9-3"/><ellipse cx="11.5" cy="22" rx="7.5" ry="6.5" ${F('var(--c-song)')}/>${face(8.8, 14.2, 21.5)}`,
  shuffle: `<rect x="5" y="5" width="22" height="22" rx="7" ${F('var(--c-shuf)')} transform="rotate(-8 16 16)"/><circle cx="10" cy="9.5" r="1.1" fill="currentColor" stroke="none"/><circle cx="22" cy="23" r="1.1" fill="currentColor" stroke="none"/>${face(12.5, 19.5, 15)}`,
  books: `<path d="M16 9c-3-2-8-2.5-12-1.5v18c4-1 9-.5 12 1.5 3-2 8-2.5 12-1.5v-18c-4-1-9-.5-12 1.5z" ${F('var(--c-book)')}/><path d="M16 9v18"/>${face(9.5, 22.5, 16)}`,
  talk: `<path d="M6 6h20a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3H14l-6 5v-5H6a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z" ${F('var(--c-talk)')}/>${face(12.5, 19.5, 13.5)}`,
  search: `<circle cx="14" cy="14" r="9.5" ${F('var(--c-search)')}/><path d="M21.2 21.2L28 28" stroke-width="3"/>${face(11, 17, 13)}`,
  now: `<path d="M6 19a10 10 0 0 1 20 0"/><circle cx="16" cy="21" r="7" ${F('var(--c-now)')}/><rect x="3.5" y="17" width="5.5" height="10" rx="2.75" ${F('var(--c-now)')}/><rect x="23" y="17" width="5.5" height="10" rx="2.75" ${F('var(--c-now)')}/>${face(13, 19, 20.5)}`,
  settings: `<rect x="6" y="5" width="20" height="22" rx="7" ${F('var(--c-set)')}/><circle cx="10.5" cy="9.5" r="1" fill="currentColor" stroke="none"/><circle cx="14" cy="9.5" r="1" fill="currentColor" stroke="none"/>${face(12.5, 19.5, 17)}`,
};
const ICONS = Object.fromEntries(Object.entries(SHAPES).map(([k, v]) => [k, chibi(v)]));
// Keith's chipmunk art (art/*.webp) for menus
const ART = { shuffle: 'acorn', artists: 'vinyl', stations: 'lantern', songs: 'radio', books: 'story', talk: 'story', language: 'armchair',
  home: 'acorn', search: 'tutor', now: 'radio', settings: 'vinyl', cover: 'radio' };
const pic = (k, cls = 'munk') => `<img class="${cls}" src="${artUrl(k, true)}" alt="" draggable="false">`;
const BIG = k => pic(k);
const shelfIcon = t => /language|lesson|learn|course|vocab|spanish|french|japanese|russian|german/i.test(t || '') ? 'language' : 'books';

// Home mascot: an original little mochi with headphones
const MASCOT = `<svg class="mascot" viewBox="0 0 120 110" width="104" height="96" fill="none" stroke="#2a2420" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
  <path d="M22 62a38 38 0 0 1 76 0" stroke="#3a3330" stroke-width="5"/>
  <path d="M20 70c0-24 18-40 40-40s40 16 40 40c0 18-16 30-40 30S20 88 20 70z" fill="#f6efe6"/>
  <rect x="11" y="56" width="16" height="26" rx="8" fill="#d4a24c"/><rect x="93" y="56" width="16" height="26" rx="8" fill="#d4a24c"/>
  <ellipse cx="46" cy="68" rx="5" ry="6" fill="#2a2420" stroke="none"/><ellipse cx="74" cy="68" rx="5" ry="6" fill="#2a2420" stroke="none"/>
  <circle cx="48" cy="65.5" r="1.9" fill="#fff" stroke="none"/><circle cx="76" cy="65.5" r="1.9" fill="#fff" stroke="none"/>
  <ellipse cx="36" cy="79" rx="6" ry="3.5" fill="#f0a3ae" stroke="none" opacity=".7"/><ellipse cx="84" cy="79" rx="6" ry="3.5" fill="#f0a3ae" stroke="none" opacity=".7"/>
  <path d="M55 78q5 5 10 0" stroke-width="2.6"/>
  <g class="m-note"><path d="M102 22v-14l10 3" stroke="#d4a24c" stroke-width="3"/><circle cx="98" cy="23" r="4.5" fill="#d4a24c" stroke="none"/></g>
</svg>`;
/* ---------- skin art: chipmunks only in Woodland; every other skin uses Keith's object art (art/skins/<skin>/) ---------- */
const SKIN_ART_KEY = { home: 'home', shuffle: 'home', artists: 'artists', stations: 'playlists', songs: 'playing', now: 'playing',
  books: 'books', talk: 'books', language: 'search', search: 'search', cover: 'nocover' };
// the Settings tab has no picture in the art set, so it gets a plain sliders icon in the skin's colour
const settingsIcon = c => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="128" height="128" fill="none" stroke="${c}" stroke-width="4" stroke-linecap="round"><path d="M12 18h40M12 32h40M12 46h40"/><circle cx="24" cy="18" r="5" fill="${c}"/><circle cx="42" cy="32" r="5" fill="${c}"/><circle cx="28" cy="46" r="5" fill="${c}"/></svg>`);
// the picture for a menu/page/fallback slot in the current skin
function artUrl(key, small) {
  const sk = skin();
  if (CHIBI_SKINS.includes(sk)) return `art/${ART[key] || 'acorn'}${small ? '-sm' : ''}.webp`;
  if (key === 'settings') return settingsIcon(SKINS[sk].icon || SKINS[sk].ac);
  return `art/skins/${sk}/${SKIN_ART_KEY[key] || 'nocover'}${small ? '-sm' : ''}.webp`;
}
function paintSkinArt() {
  document.querySelectorAll('#nav a[data-tab]').forEach(a => { const ic = a.querySelector('.ic'); if (ic && ART[a.dataset.tab]) ic.innerHTML = pic(a.dataset.tab, 'munk nav-munk'); });
  const np = $('#npArt'); if (np) { np.dataset.fallback = artUrl('cover', true); if (!np.getAttribute('src') || /^art\/|^data:image\/svg/.test(np.getAttribute('src'))) player.ui(); }
}

/* ---------- Collab Edition skin: the app dressed up like a limited-edition music player ---------- */
const sparkle = (x, y, r, c) => `<path d="M${x} ${y - r}C${x + r * .18} ${y - r * .18} ${x + r * .18} ${y - r * .18} ${x + r} ${y}C${x + r * .18} ${y + r * .18} ${x + r * .18} ${y + r * .18} ${x} ${y + r}C${x - r * .18} ${y + r * .18} ${x - r * .18} ${y + r * .18} ${x - r} ${y}C${x - r * .18} ${y - r * .18} ${x - r * .18} ${y - r * .18} ${x} ${y - r}Z" fill="${c}"/>`;
const SPARKLES = `<svg class="dap-sparkles" viewBox="0 0 300 120" preserveAspectRatio="none" aria-hidden="true">${sparkle(14, 16, 8, '#ffd36e')}${sparkle(178, 20, 6, '#ff8fbb')}${sparkle(196, 104, 5, '#ffd36e')}${sparkle(286, 108, 7, '#fff')}${sparkle(150, 64, 3, '#fff')}</svg>`;
// little status line like on a real player: hi-res tag, clock, battery
function dapStatus(label) {
  const d = new Date(), hm = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `<div class="dap-status"><span class="dap-tag">HI-RES</span><span class="dap-label ellipsis">${esc(label || 'menu')}</span><span class="dap-clock">${esc(hm)}</span><span class="dap-bat" aria-hidden="true"><i></i></span></div>`;
}
function collabHead() {
  return `<div class="dap-head">${SPARKLES}
    <div class="dap-text"><div class="dap-badge">LIMITED EDITION</div>
      <div class="dap-name">Chibimonk <span class="dap-x">×</span> Acorn&nbsp;DJ</div>
      <div class="dap-sub">${esc(SKINS.collab.hello)}</div></div>
    <img class="dap-mascot" src="art/acorn.webp" alt="" draggable="false"></div>`;
}
// a different chibi chipmunk peeks out next to each song's cover
const STICKERS = ['acorn', 'vinyl', 'lantern', 'radio'];
const stickerFor = t => STICKERS[[...String(t.ratingKey || t.title || '')].reduce((a, c) => a + c.charCodeAt(0), 0) % STICKERS.length];

/* ---------- router ---------- */
async function route() {
  if (!S.token) {
    const pp = store.get('pendingPin');
    if (pp && Date.now() - pp.at < 15 * 60 * 1000) {
      $('#nav').hidden = true; $('#main').style.marginLeft = '0';
      return waitForPin(pp, 'https://app.plex.tv/auth#?' + qs({ clientID: clientId, code: pp.code, 'context[device][product]': APP }));
    }
    return renderLogin();
  }
  $('#nav').hidden = false; $('#main').style.marginLeft = '';
  const [, name = '', ...args] = (location.hash || '').split('/');
  if (!name) { location.hash = S.selected.length ? '#/home' : '#/settings'; return; }
  if (!views[name]) { location.hash = '#/home'; return; }
  const OFFLINE_OK = ['home', 'downloads', 'dlset', 'dlsongs', 'now', 'search', 'settings'];
  if (isOffline() && !OFFLINE_OK.includes(name)) { location.hash = '#/home'; return; }
  if (!isOffline() && !store.get('allLibs', []).length && name !== 'settings') {
    loading('Finding your libraries…');
    try { await refreshAllLibs(); } catch {}
  }
  if (!S.selected.length && !isOffline() && !['settings', 'downloads', 'dlset', 'dlsongs', 'now'].includes(name)) {
    location.hash = '#/settings'; return;
  }
  const tabFor = { artist: 'home', artists: 'home', album: 'home', playlist: 'home', stations: 'home', songs: 'home', shelf: 'home', albums: 'home', downloads: 'home', dlset: 'home', dlsongs: 'home', dlall: 'home' };
  document.body.classList.toggle('on-now', name === 'now');
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.tab === (tabFor[name] || name)));
  const key = location.hash;
  azHandler = null;
  try {
    await views[name](...args.map(decodeURIComponent));
    if (location.hash === key) window.scrollTo(0, S.scroll[key] || 0);
  } catch (e) {
    if (e.status === 401) return signOut();
    main().innerHTML = `<div class="notice"><h1>Something went wrong</h1><p class="err">${esc(e.message)}</p>
      <div class="toolbar"><button class="btn ghost" data-act="retry">Try again</button>${offline.count() ? '<button class="btn ghost" data-act="toggleOffline">Play downloads (offline mode)</button>' : ''}</div></div>`;
  }
}
let lastHash = location.hash;
window.addEventListener('hashchange', () => { S.scroll[lastHash] = window.scrollY; lastHash = location.hash; route(); });

/* ---------- player ---------- */
const player = (() => {
  const audio = new Audio(); audio.preload = 'auto';
  let queue = [], order = [], pos = -1, shuffle = false, triedTranscode = false, status = '';
  const cur = () => (pos >= 0 ? queue[order[pos]] : null);

  /* Spotty signal (driving): the current song and the next few are downloaded to the device ahead of time,
     and a dropout resumes from the same spot (saved copy first, else retry/reconnect) instead of skipping songs. */
  const AHEAD = 3, MAX_BYTES = 450e6, BIG = 150e6;
  const pre = new Map();                      // key -> { state: loading|ready|failed, url, bytes, tries, retryAt, ctl }
  const keyOf = t => `${t._s}|${t.ratingKey}`;
  let prefetching = false, prefetchTimer = null, base = 0, retries = 0, retryTimer = null, stallTimer = null, usingSaved = false;
  const MIME = { mp3: 'audio/mpeg', flac: 'audio/flac', mp4: 'audio/mp4', m4a: 'audio/mp4', aac: 'audio/mp4', alac: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg' };
  const partOf = t => t.Media && t.Media[0] && t.Media[0].Part && t.Media[0].Part[0];
  function needsTranscode(t) {
    const m = t.Media && t.Media[0], mime = m && MIME[(m.container || '').toLowerCase()];
    if (!partOf(t)) return true;
    return !!mime && !audio.canPlayType(mime);
  }
  const savedFor = t => { const e = t && pre.get(keyOf(t)); return e && e.state === 'ready' ? e : null; };
  const canStream = t => t && t._s !== 'local' && !isOffline();
  // plays the downloaded copy of a song; returns false if there isn't one
  async function playDownloaded(t, at = 0) {
    if (!offline.has(t)) return false;
    const u = await offline.audioUrl(t).catch(() => null); if (!u || cur() !== t) return !!u;
    usingSaved = true; setSrc(u, at); return true;
  }
  function upcoming() {                       // current song + the next AHEAD in play order (shuffle included)
    const out = []; for (let p = Math.max(pos, 0); p < order.length && out.length <= AHEAD; p++) { const t = queue[order[p]]; if (t) out.push(t); }
    return out;
  }
  function prune(keep) {
    const ks = new Set(keep.map(keyOf));
    for (const [k, e] of pre) if (!ks.has(k)) { try { e.ctl && e.ctl.abort(); } catch {} if (e.url) URL.revokeObjectURL(e.url); pre.delete(k); }
  }
  // Fetch the covers of the current and next songs ahead of time so artwork shows the moment a song starts
  const artReady = new Map();
  function preloadArt() {
    for (const t of upcoming()) {
      const th = t.parentThumb || t.thumb; if (!th || t._cover) continue;
      for (const u of [img(t, th, ART_BIG), img(t, th, 120)]) {
        if (!u || artReady.has(u)) continue;
        const im = new Image(); im.decoding = 'async'; im.src = u; artReady.set(u, im);
      }
    }
    while (artReady.size > 24) artReady.delete(artReady.keys().next().value);
  }
  const savedBytes = () => [...pre.values()].reduce((n, e) => n + (e.bytes || 0), 0);
  async function prefetch() {
    if (prefetching) return; prefetching = true;
    try {
      for (;;) {
        const want = upcoming(); prune(want);
        const now = Date.now();
        const t = want.find(x => { if (offline.has(x) || !canStream(x)) return false; const e = pre.get(keyOf(x)); return !e || (e.state === 'failed' && e.retryAt < now && e.tries < 6); });
        if (!t || savedBytes() > MAX_BYTES || isOffline()) break;
        await download(t);
      }
    } finally { prefetching = false; }
    if (!$('#queue').hidden) drawQueue();
  }
  async function download(t) {
    const k = keyOf(t), old = pre.get(k), e = { state: 'loading', tries: (old ? old.tries : 0) + 1 };
    pre.set(k, e);
    try {
      const c = await withTimeout(connect(t._s), 20000);
      const part = partOf(t), tc = needsTranscode(t) || (part && part.size > BIG);
      const ctl = new AbortController(); e.ctl = ctl;
      let idle = setTimeout(() => ctl.abort(), 30000);
      const r = await fetch(streamUrl(t, tc), { signal: ctl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const reader = r.body.getReader(), chunks = []; let n = 0;
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        chunks.push(value); n += value.length;
        clearTimeout(idle); idle = setTimeout(() => ctl.abort(), 30000);   // gave up only if nothing arrives for 30 s
      }
      clearTimeout(idle);
      if (pre.get(k) !== e) return;           // no longer wanted
      const type = tc ? 'audio/mpeg' : (MIME[((t.Media[0].container) || '').toLowerCase()] || r.headers.get('content-type') || 'audio/mpeg');
      e.url = URL.createObjectURL(new Blob(chunks, { type })); e.bytes = n; e.state = 'ready'; e.ctl = null;
      if (!$('#queue').hidden) drawQueue();
    } catch {
      if (pre.get(k) === e) { e.state = 'failed'; e.ctl = null; e.retryAt = Date.now() + Math.min(60000, 5000 * e.tries); setTimeout(prefetch, Math.min(60000, 5000 * e.tries) + 100); }
    }
  }
  // base = where in the song a resumed (transcoded) stream starts, so positions stay right
  function setSrc(src, at = 0, from = 0) {
    base = from; audio.src = src;
    if (at > 1) audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = at; } catch {} }, { once: true });
    audio.play().catch(() => {});
  }
  // A dropout or stall: use the saved copy if there is one, otherwise reconnect and retry the same spot.
  function recover() {
    const t = cur(); if (!t || retryTimer) return;
    clearTimeout(stallTimer);
    const at = base + (audio.currentTime || 0), saved = savedFor(t);
    if (offline.has(t) && !usingSaved) { usingSaved = true; playDownloaded(t, at); return; }
    if (saved && !usingSaved) { usingSaved = true; return setSrc(saved.url, at); }
    if (!canStream(t)) return skipToPlayable();
    retries++;
    // Long dead zone: if a later song is already on the device, play that rather than sit in silence
    if (retries > 2) { for (let p = pos + 1; p < order.length; p++) if (savedFor(queue[order[p]])) { pos = p; return load(); } }
    if (retries > 25) return api.next();
    setStatusLine('Signal lost, retrying…');
    retryTimer = setTimeout(async () => {
      retryTimer = null; if (cur() !== t) return;
      delete S.conn[t._s];                    // the address may have changed (home wifi -> cell)
      try { await withTimeout(connect(t._s), 20000); } catch { return recover(); }
      if (cur() !== t) return;
      const s2 = savedFor(t); if (s2) { usingSaved = true; return setSrc(s2.url, at); }
      const tc = triedTranscode = needsTranscode(t);   // try the original file again; a real format problem still falls back
      usingSaved = false; setSrc(streamUrl(t, tc, tc ? at : 0), tc ? 0 : at, tc ? at : 0);
      prefetch();
    }, Math.min(15000, 1500 * retries));
  }
  function setStatusLine(msg) { const el = $('#npArtist'); if (el && msg) el.textContent = msg; }

  function streamUrl(t, transcode, offset = 0) {
    const c = S.conn[t._s];
    if (!transcode) {
      const part = t.Media && t.Media[0] && t.Media[0].Part && t.Media[0].Part[0];
      if (part) return `${c.uri}${part.key}?${qs({ 'X-Plex-Token': c.token, 'X-Plex-Client-Identifier': clientId })}`;
    }
    return `${c.uri}/music/:/transcode/universal/start.mp3?${qs({
      path: `/library/metadata/${t.ratingKey}`, mediaIndex: 0, partIndex: 0, protocol: 'http',
      directPlay: 0, directStream: 0, hasMDE: 1, session: uuid(), offset: offset > 1 ? Math.floor(offset) : null, ...plexParams(c.token) })}`;
  }
  function buildOrder(start) {
    order = queue.map((_, i) => i);
    if (shuffle) {
      order.splice(start, 1);
      for (let i = order.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [order[i], order[j]] = [order[j], order[i]]; }
      order.unshift(start); order = spreadArtists(order, i => artistOf(queue[i])); pos = 0;
    } else pos = start;
  }
  // offline and this song isn't downloaded: move on to the next one that is
  function skipToPlayable() {
    for (let p = pos + 1; p < order.length; p++) if (offline.has(queue[order[p]])) { pos = p; return load(); }
    audio.pause(); audio.removeAttribute('src'); setStatusLine('Not downloaded, can\'t play offline'); ui(); setStatusLine('Not downloaded, can\'t play offline');
  }
  async function load() {
    const t = cur(); if (!t) return;
    triedTranscode = false; retries = 0; clearTimeout(retryTimer); retryTimer = null; clearTimeout(stallTimer);
    const saved = savedFor(t);
    if (offline.has(t)) { if (!(await playDownloaded(t)) && cur() === t) { if (canStream(t)) { usingSaved = false; triedTranscode = needsTranscode(t); try { await withTimeout(connect(t._s), 20000); setSrc(streamUrl(t, triedTranscode)); } catch { recover(); } } else return skipToPlayable(); } if (cur() !== t) return; }
    else if (!canStream(t)) return skipToPlayable();
    else if (saved) { usingSaved = true; setSrc(saved.url); }
    else {
      usingSaved = false;
      try { await withTimeout(connect(t._s), 20000); } catch {}
      if (cur() !== t) return;
      if (S.conn[t._s]) { triedTranscode = needsTranscode(t); usingSaved = false; setSrc(streamUrl(t, triedTranscode)); }
      else { audio.removeAttribute('src'); recover(); }
    }
    preloadArt();
    clearTimeout(prefetchTimer); prefetchTimer = setTimeout(prefetch, 4000);   // starts sooner, as soon as the song is playing
    if (S.station) rememberStationArt(S.station, t.parentThumb || t.thumb);
    ui();
    if (location.hash === '#/now') views.now();
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.title, artist: t.originalTitle || t.grandparentTitle, album: t.parentTitle,
        artwork: [{ src: img(t, t.parentThumb || t.thumb, ART_BIG), sizes: ART_BIG + 'x' + ART_BIG }] });
    }
  }
  function ui() {
    const t = cur(); $('#player').hidden = !t; if (!t) return;
    $('#npTitle').textContent = t.title;
    $('#npArtist').textContent = [t.originalTitle || t.grandparentTitle, t.parentTitle].filter(Boolean).join(' · ');
    $('#npArt').src = img(t, t.parentThumb || t.thumb, 120) || artUrl('cover', true);
    $('#ppBtn').textContent = audio.paused ? '▶' : '⏸';
    if ($('.pp2')) $('.pp2').textContent = audio.paused ? '▶' : '⏸';
    if ($('.now-stage')) $('.now-stage').classList.toggle('paused', audio.paused);
    document.querySelectorAll('[data-act=toggleShuffle]').forEach(b => b.classList.toggle('on', shuffle));
    $('#shufBtn').classList.toggle('on', shuffle);
    document.querySelectorAll('.tracks li').forEach(li => {
      const tr = screenList[+li.dataset.play]; li.classList.toggle('playing', !!tr && tr.ratingKey === t.ratingKey && tr._s === t._s);
    });
    if (!$('#queue').hidden) drawQueue();
  }
  function drawQueue() {
    $('#queueList').innerHTML = order.map((qi, p) => {
      const t = queue[qi]; if (p < pos) return '';
      return `<li class="${p === pos ? 'cur' : ''}" data-qpos="${p}"><div class="ellipsis"><div class="ellipsis">${esc(t.title)}</div>
        <div class="muted ellipsis" style="font-size:13px">${esc(t.originalTitle || t.grandparentTitle)}</div></div>
        ${offline.has(t) ? '<span class="muted" title="Downloaded" style="font-size:13px">⬇</span>' : savedFor(t) ? '<span class="muted" title="Saved on this device" style="font-size:13px">✓ saved</span>' : ''}
        ${p === pos ? '<span>▶</span>' : `<button data-qrm="${p}" title="Remove">✕</button>`}</li>`;
    }).join('') || '<li class="muted">Queue is empty.</li>';
  }
  function scrobble(t) {
    if (t._s === 'local') return;
    const q = store.get('scrobbleQ', []); q.push({ s: t._s, k: t.ratingKey }); store.set('scrobbleQ', q.slice(-200));
    flushScrobbles();
  }
  // "Played" marks made with no signal are kept and sent when the connection is back
  let flushing = false;
  async function flushScrobbles() {
    if (flushing) return; flushing = true;
    try {
      for (let q = store.get('scrobbleQ', []); q.length; q = store.get('scrobbleQ', [])) {
        const it = q[0], c = S.conn[it.s]; if (!c) break;
        const r = await withTimeout(fetch(`${c.uri}/:/scrobble?${qs({ key: it.k, identifier: 'com.plexapp.plugins.library', ...plexParams(c.token) })}`), 10000);
        if (!r.ok && r.status !== 404) break;
        store.set('scrobbleQ', store.get('scrobbleQ', []).slice(1));
      }
    } catch {} finally { flushing = false; }
  }
  const api = {
    current: cur,
    needsTranscode, streamUrl, mimeOf: c => MIME[(c || '').toLowerCase()],
    play(tracks, start = 0, shuf = false, station = null) {
      if (!tracks || !tracks.length) return;
      if (!station) { S.station = null; stationRun++; }
      status = '';
      queue = tracks.slice(); shuffle = shuf; buildOrder(shuf ? (Math.random() * tracks.length | 0) : start); load();
    },
    next() { if (pos < order.length - 1) { pos++; load(); } else { audio.pause(); ui(); } },
    prev() { if (audio.currentTime > 3 || pos <= 0) { audio.currentTime = 0; } else { pos--; load(); } },
    toggle() { if (!cur()) return; audio.paused ? audio.play() : audio.pause(); },
    toggleShuffle() {
      if (!cur()) { shuffle = !shuffle; return ui(); }
      const curIdx = order[pos]; shuffle = !shuffle; buildOrder(curIdx); ui(); prefetch();
    },
    jump(p) { pos = p; load(); },
    prefetch,
    addShuffled(tracks) {
      for (const t of tracks) {
        queue.push(t); const at = pos + 1 + (Math.random() * (order.length - pos) | 0);
        order.splice(at, 0, queue.length - 1);
      }
      if (!$('#queue').hidden) drawQueue();
      prefetch();
    },
    setStatus(s) { status = s; if (location.hash === '#/now' && !cur()) views.now(); },
    status: () => status,
    paused: () => audio.paused,
    shuffled: () => shuffle,
    seekFrac(f) { if (audio.duration) audio.currentTime = f * audio.duration; },
    remove(p) { order.splice(p, 1); drawQueue(); prefetch(); },
    clear() { order = pos >= 0 ? [order[pos]] : []; pos = order.length ? 0 : -1; drawQueue(); },
    stop() { audio.pause(); audio.removeAttribute('src'); queue = []; order = []; pos = -1; clearTimeout(retryTimer); retryTimer = null; prune([]); ui(); },
    drawQueue, ui,
  };
  audio.addEventListener('play', ui); audio.addEventListener('pause', ui);
  audio.addEventListener('ended', () => {
    const t = cur(); if (!t) return;
    // A stream cut off by a dropout can look like the song ended early: pick up from there instead
    // (only for streams whose length the player can't know; Plex's listed length is often a bit off)
    const len = (t.duration || 0) / 1000, d = audio.duration;
    const reachedEnd = isFinite(d) && d > 0 && audio.currentTime >= d - 2 && (!triedTranscode || base + d >= len - 8);
    if (!usingSaved && !reachedEnd && len > 30 && base + audio.currentTime < len - 8) return recover();
    scrobble(t); api.next();
  });
  audio.addEventListener('error', () => {
    const t = cur(); if (!t || !audio.src) return;
    const code = audio.error && audio.error.code;
    if (usingSaved && code !== 2 && offline.has(t)) {   // downloaded copy won't play: stream it if we can, else move on
      const at = base + audio.currentTime;
      if (!canStream(t) || !S.conn[t._s]) return skipToPlayable();
      usingSaved = false; triedTranscode = true; return setSrc(streamUrl(t, true, at), 0, at);
    }
    if (usingSaved && code !== 2) {          // saved copy won't play: drop it and stream instead
      const e = pre.get(keyOf(t)); if (e) { if (e.url) URL.revokeObjectURL(e.url); e.url = null; e.state = 'failed'; e.tries = 9; }
      usingSaved = false; triedTranscode = true;
      const at = base + audio.currentTime; return S.conn[t._s] ? setSrc(streamUrl(t, true, at), 0, at) : recover();
    }
    if (code === 3 || code === 4) {
      if (!triedTranscode) { triedTranscode = true; const at = base + audio.currentTime; return setSrc(streamUrl(t, true, at), 0, at); }
    }
    recover();                               // network trouble: retry the same song, don't skip it
  });
  // Playback stuck waiting for data for 10 s while it should be playing
  const armStall = () => {
    clearTimeout(stallTimer); const at = audio.currentTime;
    stallTimer = setTimeout(() => { if (!audio.paused && cur() && !audio.ended && audio.currentTime - at < 1 && audio.readyState < 3) recover(); }, 10000);
  };
  audio.addEventListener('waiting', armStall);
  audio.addEventListener('stalled', () => { if (!audio.paused) armStall(); });
  audio.addEventListener('playing', () => { clearTimeout(stallTimer); retries = 0; ui();
    if (prefetchTimer) { clearTimeout(prefetchTimer); prefetchTimer = null; prefetch(); } });
  window.addEventListener('online', () => {
    flushScrobbles(); prefetch();
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; retries = Math.max(retries - 1, 0); recover(); }
  });
  setInterval(() => { if (cur()) prefetch(); }, 30000);
  audio.addEventListener('timeupdate', () => {
    if (!audio.duration) return;
    if (!seeking) $('#seek').value = Math.round(audio.currentTime / audio.duration * 1000);
    $('#tCur').textContent = fmt(audio.currentTime * 1000); $('#tDur').textContent = fmt(audio.duration * 1000);
    const s2 = $('.seek2'); if (s2) { if (!s2.dataset.drag) s2.value = Math.round(audio.currentTime / audio.duration * 1000);
      $('.now .tc').textContent = $('#tCur').textContent; $('.now .td').textContent = $('#tDur').textContent; }
  });
  let seeking = false;
  $('#seek').addEventListener('input', () => { seeking = true; });
  $('#seek').addEventListener('change', () => { if (audio.duration) audio.currentTime = $('#seek').value / 1000 * audio.duration; seeking = false; });
  $('#vol').value = store.get('vol', 100); audio.volume = $('#vol').value / 100;
  $('#vol').addEventListener('input', () => { audio.volume = $('#vol').value / 100; store.set('vol', +$('#vol').value); });
  if ('mediaSession' in navigator) {
    navigator.mediaSession.setActionHandler('play', () => audio.play());
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('nexttrack', () => api.next());
    navigator.mediaSession.setActionHandler('previoustrack', () => api.prev());
  }
  document.addEventListener('keydown', e => {
    if (e.target.matches('input, select, textarea')) return;
    if (e.code === 'Space') { e.preventDefault(); api.toggle(); }
  });
  return api;
})();

/* ---------- actions (click handling) ---------- */
const actions = {
  signIn: () => signIn().catch(e => renderLogin(`Couldn't reach plex.tv: ${e.message}`)),
  signOut,
  forceUpdate,
  shuffleEverything,
  cancelSignIn: () => { store.del('pendingPin'); renderLogin(); },
  back: () => history.length > 1 ? history.back() : (location.hash = '#/home'),
  retry: route,
  prev: () => player.prev(), next: () => player.next(), playPause: () => player.toggle(),
  toggleShuffle: () => player.toggleShuffle(),
  toggleQueue: () => { const q = $('#queue'); q.hidden = !q.hidden; if (!q.hidden) player.drawQueue(); },
  clearQueue: () => player.clear(),
  toggleOffline: () => { store.set('offlineMode', !store.get('offlineMode', false)); if (!isOffline()) offline.run(); location.hash = '#/home'; route(); },
  shuffleDownloads: async () => { await offline.ready(); const all = offline.tracks(); if (all.length) { player.play(all, 0, true); location.hash = '#/now'; } },
  pickFiles: () => { const f = $('#filePick'); if (f) { f.value = ''; f.click(); } },
  removeAllDownloads: () => { const b = document.querySelector('[data-act=removeAllDownloads]');
    if (b && !b.dataset.confirm) { b.dataset.confirm = 1; b.textContent = 'tap again to remove everything'; return; }
    offline.removeAll().then(route); },
};

document.addEventListener('change', e => {
  const sel = e.target.closest('select.rolesel'); if (!sel) return;
  const roles = store.get('roles', {}); roles[`${sel.dataset.sid}|${sel.dataset.key}`] = sel.value; store.set('roles', roles);
  S.station = null; libsChanged();
  sel.classList.add('saved'); setTimeout(() => sel.classList.remove('saved'), 700);
});
document.addEventListener('click', e => {
  const az = e.target.closest('[data-az]'); if (az) { if (!az.classList.contains('off')) jumpTo(az.dataset.az); return; }
  const rt = e.target.closest('[data-retry]'); if (rt) { const s = S.servers.find(x => x.clientIdentifier === rt.dataset.retry); delete S.conn[rt.dataset.retry]; return s && connectBox(s); }
  const ms = e.target.closest('[data-manual-save]'); if (ms) {
    const sid = ms.dataset.manualSave; const v = $(`[data-manual-for="${CSS.escape(sid)}"]`).value.trim().replace(/\/+$/, '');
    const all = store.get('manual', {}); if (v) all[sid] = /^https?:\/\//.test(v) ? v : 'https://' + v; else delete all[sid]; store.set('manual', all);
    delete S.conn[sid]; const s = S.servers.find(x => x.clientIdentifier === sid); return s && connectBox(s);
  }
  const dl = e.target.closest('[data-dl]'); if (dl) return onDownloadTap(dl);
  const rs = e.target.closest('[data-rmset]'); if (rs) { e.stopPropagation();
    if (!rs.dataset.confirm) { rs.dataset.confirm = 1; rs.textContent = 'remove?'; setTimeout(() => { if (rs.isConnected) { delete rs.dataset.confirm; rs.textContent = '✕'; } }, 3000); return; }
    return offline.removeSet(rs.dataset.rmset).then(route); }
  const sk = e.target.closest('[data-pickskin]'); if (sk) { setSkin(sk.dataset.pickskin); paintSkinArt(); document.querySelectorAll('.skin').forEach(b => b.classList.toggle('on', b === sk)); return; }
  const qrm = e.target.closest('[data-qrm]'); if (qrm) { e.stopPropagation(); return player.remove(+qrm.dataset.qrm); }
  const qp = e.target.closest('[data-qpos]'); if (qp) return player.jump(+qp.dataset.qpos);
  const a = e.target.closest('[data-act]'); if (a && actions[a.dataset.act]) { e.preventDefault(); return actions[a.dataset.act](); }
  const op = e.target.closest('[data-open]'); if (op) { const st = screenStations[+op.dataset.open]; location.hash = `#/playlist/${encodeURIComponent(st.sid)}/${encodeURIComponent(st.rk)}`; return; }
  const al = e.target.closest('[data-album]'); if (al) { const a = screenAlbums[+al.dataset.album];
    return pms(a._s, `/library/metadata/${a.ratingKey}/children`).then(mc => { player.play(tag(a._s, mc.Metadata), 0); location.hash = '#/now'; }); }
  const stn = e.target.closest('[data-station]'); if (stn) return playStation(screenStations[+stn.dataset.station]);
  const ch = e.target.closest('[data-chip]'); if (ch) return playStation(S.cache.rootStations.items[+ch.dataset.chip]);
  const np = e.target.closest('#npArt, .np-info'); if (np) { location.hash = '#/now'; return; }
  const g = e.target.closest('[data-go]'); if (g) { location.hash = g.dataset.go; return; }
  const p = e.target.closest('[data-play]'); if (p) return player.play(screenList, +p.dataset.play);
});

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  // When a new version takes over, reload once so the new files are used straight away
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    reg.update();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update(); });
  }).catch(() => {});
}
async function forceUpdate() {
  try {
    const regs = navigator.serviceWorker ? await navigator.serviceWorker.getRegistrations() : [];
    await Promise.all(regs.map(r => r.unregister()));
    if (window.caches) await Promise.all((await caches.keys()).map(k => caches.delete(k)));
  } catch {}
  location.replace(location.pathname + '?v=' + Date.now() + location.hash);
}
if (store.get('allLibs', []).length) computeSelected();
// hide broken cover images instead of showing the broken-image icon
document.addEventListener('error', e => {
  const im = e.target; if (im.tagName !== 'IMG') return;
  if (im.dataset.fallback && !im.src.endsWith(im.dataset.fallback)) im.src = im.dataset.fallback; else im.removeAttribute('src');
}, true);
// signal comes and goes: switch Home between the normal menu and downloads
['online', 'offline'].forEach(ev => window.addEventListener(ev, () => {
  if (!store.get('offlineMode', false) && /^#\/(home|downloads|search)?$/.test(location.hash || '#/')) route();
  if (ev === 'online') offline.run();
}));

/* ---------- Siri and Shortcuts (iPhone/iPad app only) ----------
   The app's ChibiVoice plugin sends "command" events (shuffle, play, playlist, pause, next),
   and gets the playlist names so Siri can say "Play Road Trip in Chibimonk". */
const voice = (() => {
  const C = window.Capacitor;
  if (!(C && C.isNativePlatform && C.isNativePlatform() && C.registerPlugin && (C.PluginHeaders || []).some(h => h.name === 'ChibiVoice'))) return { playlists() {} };
  const P = C.registerPlugin('ChibiVoice');
  let last = '';
  const playlists = items => {
    const list = (items || []).map(st => ({ id: stationId(st), title: st.title || '' })).filter(x => x.title);
    const key = JSON.stringify(list); if (key === last) return; last = key;
    P.setPlaylists({ items: list }).catch(() => {});
  };
  const shuffleAll = () => isOffline() ? actions.shuffleDownloads() : shuffleEverything().catch(e => player.setStatus(`Couldn't mix your music: ${e.message}`));
  const run = c => {
    if (!c || !S.token) return;
    if (c.action === 'pause') { if (player.current() && !player.paused()) player.toggle(); return; }
    if (c.action === 'next') { if (player.current()) player.next(); return; }
    if (c.action === 'play') { if (player.current()) { if (player.paused()) player.toggle(); location.hash = '#/now'; } else shuffleAll(); return; }
    if (c.action === 'shuffle') return shuffleAll();
    if (c.action === 'playlist' && c.id) {
      const known = (S.cache.rootStations && S.cache.rootStations.items) || (store.get('stations2') || {}).items || [];
      const st = known.find(x => stationId(x) === c.id);
      if (st) return playStation(st);
      const i = c.id.indexOf('|');
      return playStation({ sid: c.id.slice(0, i), rk: c.id.slice(i + 1), title: c.title || 'playlist' });
    }
  };
  P.addListener('command', run).catch(() => {});
  const saved = store.get('stations2'); if (saved && saved.items) playlists(saved.items);
  return { playlists };
})();
paintSkinArt();
route();
