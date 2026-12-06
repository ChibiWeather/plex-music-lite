/* Plex Music Lite: a simple, flat music player for Plex Media Server.
   No build step. Talks to plex.tv (sign-in, server list) and your Plex server(s) directly. */
'use strict';

const APP = 'Plex Music Lite', VER = '0.1.0';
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
  const w = window.open(authUrl, '_blank');
  return waitForPin(pin, authUrl, w);
}

// Polls plex.tv until the PIN is linked. Survives the app being reloaded (iOS home-screen apps often are).
async function waitForPin(pin, authUrl, w) {
  $('#main').innerHTML = `<div class="notice" style="margin:10vh auto"><h1>Waiting for Plex…</h1>
    <p>Finish signing in on the Plex page, then come back here.</p>
    ${authUrl ? `<p><a class="btn ghost" href="${esc(authUrl)}" target="_blank" rel="noopener">Open Plex sign-in again</a></p>` : ''}
    <button class="btn ghost" data-act="cancelSignIn">Cancel</button></div>`;
  const until = pin.at ? pin.at + 15 * 60 * 1000 : Date.now() + 15 * 60 * 1000;
  while (Date.now() < until && store.get('pendingPin')) {
    let p; try { p = await tv(`/api/v2/pins/${pin.id}`, { token: null }); } catch { p = null; }
    if (p && p.authToken) {
      S.token = p.authToken; store.set('token', S.token); store.del('pendingPin');
      try { w && w.close(); } catch {}
      location.hash = S.selected.length ? '#/stations' : '#/settings';
      return route();
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  if (store.get('pendingPin')) { store.del('pendingPin'); renderLogin('Sign-in timed out. Try again.'); }
}

function renderLogin(msg = '') {
  $('#nav').hidden = true;
  $('#main').style.marginLeft = '0';
  $('#main').innerHTML = `<div class="notice" style="margin:10vh auto">
    <h1>Plex Music Lite</h1>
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

async function tryUri(uri, token, timeout) {
  await getJSON(`${uri}/identity?${qs({ 'X-Plex-Token': token })}`, {}, timeout);
  return uri;
}

async function connect(serverId) {
  if (S.conn[serverId]) return S.conn[serverId];
  const saved = store.get('conn', {})[serverId];
  if (saved) {
    try { await tryUri(saved.uri, saved.token, 4000); return (S.conn[serverId] = saved); } catch {}
  }
  const servers = await loadServers();
  const srv = servers.find(s => s.clientIdentifier === serverId);
  if (!srv) throw new Error('Server not found on your Plex account');
  const secure = location.protocol === 'https:';
  const conns = (srv.connections || []).filter(c => !(secure && c.protocol === 'http'));
  const groups = [conns.filter(c => c.local && !c.relay), conns.filter(c => !c.local && !c.relay), conns.filter(c => c.relay)];
  for (const g of groups) {
    if (!g.length) continue;
    try {
      const uri = await Promise.any(g.map(c => tryUri(c.uri, srv.accessToken, 6000)));
      const info = { uri, token: srv.accessToken, name: srv.name };
      S.conn[serverId] = info;
      const all = store.get('conn', {}); all[serverId] = info; store.set('conn', all);
      return info;
    } catch {}
  }
  throw new Error(`Can't reach server "${srv.name}". Is it online?`);
}

async function pms(serverId, path, params = {}) {
  const c = await connect(serverId);
  const sep = path.includes('?') ? '&' : '?';
  const j = await getJSON(`${c.uri}${path}${sep}${qs({ ...plexParams(c.token), ...params })}`);
  return j.MediaContainer || {};
}
const tag = (serverId, items) => (items || []).map(m => ({ ...m, _s: serverId }));

function img(m, thumb, size = 300) {
  const c = S.conn[m._s]; if (!c || !thumb) return '';
  return `${c.uri}/photo/:/transcode?${qs({ width: size, height: size, minSize: 1, upscale: 1, url: thumb, 'X-Plex-Token': c.token })}`;
}

/* ---------- data ---------- */
async function eachLib(fn) {
  const out = await Promise.allSettled(S.selected.map(l => fn(l)));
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


/* ---------- stations (= folders on the Plex server) ---------- */
const folderPath = (libKey, parent) => `/library/sections/${libKey}/folder${parent ? '?' + qs({ parent }) : ''}`;
async function listFolder(sid, path) {
  const mc = await pms(sid, path);
  const all = [...(mc.Directory || []), ...(mc.Metadata || [])];
  return {
    folders: all.filter(m => m.type !== 'track' && String(m.key || '').includes('/folder')).map(f => ({ sid, path: f.key, title: f.title })),
    tracks: tag(sid, all.filter(m => m.type === 'track')),
  };
}
const stationId = st => `${st.sid}|${st.path}`;
const stationArt = st => { const a = store.get('stationArt', {})[stationId(st)]; return a ? img({ _s: st.sid }, a, 300) : ''; };
function rememberStationArt(st, thumb) {
  if (!st || !thumb) return; const all = store.get('stationArt', {});
  if (all[stationId(st)] !== thumb) { all[stationId(st)] = thumb; store.set('stationArt', all); }
}
const getRootStations = () => cached('rootStations', () => eachLib(async l => {
  const { folders } = await listFolder(l.serverId, folderPath(l.key));
  return folders.map(f => ({ ...f, lib: l.title }));
}));

let screenStations = [];
const hue = s => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
function stationTiles(list) {
  screenStations = list;
  const cur = S.station && stationId(S.station);
  return `<div class="grid stations">${list.map((st, i) => {
    const art = stationArt(st);
    return `<div class="station${stationId(st) === cur ? ' on' : ''}" data-station="${i}">
      <div class="art" style="background:${art ? `#222 url('${esc(art)}') center/cover` : `linear-gradient(135deg,hsl(${hue(st.title)},55%,38%),hsl(${(hue(st.title) + 50) % 360},55%,22%))`}">
        ${art ? '' : `<span class="letter">${esc((st.title || '?')[0].toUpperCase())}</span>`}
        <span class="playbadge">${stationId(st) === cur ? '♪' : '▶'}</span></div>
      <div class="row"><div class="t ellipsis" title="${esc(st.title)}">${esc(st.title)}</div>
      <button class="open" data-open="${i}" title="Open folder" aria-label="Open ${esc(st.title)}">›</button></div></div>`;
  }).join('') || '<div class="empty">No folders found.</div>'}</div>`;
}

let stationRun = 0;
async function playStation(st) {
  const run = ++stationRun;
  S.station = st; store.set('station', st);
  location.hash = '#/now';
  player.setStatus(`Tuning in to ${st.title}…`);
  const pending = [st.path]; let buffer = [], started = false, total = 0;
  while (pending.length && run === stationRun && total < 5000) {
    const batch = pending.splice(0, 8);
    const res = await Promise.allSettled(batch.map(p => listFolder(st.sid, p)));
    if (run !== stationRun) return;
    for (const r of res) if (r.status === 'fulfilled') { pending.push(...r.value.folders.map(f => f.path)); buffer.push(...r.value.tracks); }
    total += buffer.length;
    if (!started && (buffer.length >= 40 || !pending.length) && buffer.length) { player.play(buffer, 0, true, st); started = true; buffer = []; }
    else if (started && buffer.length) { player.addShuffled(buffer); buffer = []; }
  }
  if (!started) player.setStatus(`No songs found in ${st.title}.`);
}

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
      ${withArt ? `<img loading="lazy" src="${esc(img(t, t.parentThumb || t.thumb, 100))}" alt="">` : `<span class="n">${t.index || i + 1}</span>`}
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
  async stations() {
    loading(); const data = await getRootStations();
    const libs = [...new Set(data.items.map(s => s.lib))];
    main().innerHTML = `<h1>Stations</h1><p class="muted" style="margin-top:-6px">Tap a folder to play it on shuffle. Tap › to see the folders inside.</p>
      ${errBox(data.errs)}${stationTiles(data.items)}`;
    if (libs.length > 1) { /* group labels */
      document.querySelectorAll('.station').forEach((el, i) => { el.title = data.items[i].lib; });
    }
  },
  async folder(sid, path) {
    loading(); const { folders, tracks } = await listFolder(sid, path);
    const here = { sid, path, title: S.cache['ftitle|' + path] || 'Folder' };
    folders.forEach(f => { S.cache['ftitle|' + f.path] = f.title; });
    main().innerHTML = `${back()}<div class="toolbar" style="justify-content:space-between"><h1 style="margin:0">${esc(here.title)}</h1>
      <button class="btn" data-act="playHere">▶ Play this station</button></div>
      ${folders.length ? stationTiles(folders) : ''}
      ${tracks.length ? `<h2>Songs</h2>${trackRows(tracks, { withArt: true })}` : ''}
      ${!folders.length && !tracks.length ? '<div class="empty">This folder is empty.</div>' : ''}`;
    setList(tracks);
    actions.playHere = () => playStation(here);
  },
  async now() {
    const t = player.current();
    if (!t) { main().innerHTML = `<div class="empty" style="text-align:center;padding-top:20vh">${esc(player.status() || 'Nothing playing yet.')}<br><br><a class="btn" href="#/stations">Pick a station</a></div>`; return; }
    const art = img(t, t.parentThumb || t.thumb, 900);
    const roots = (S.cache.rootStations && S.cache.rootStations.items) || [];
    main().innerHTML = `<div class="now">
      <div class="now-bg" style="background-image:url('${esc(art)}')"></div>
      <div class="now-station">${S.station ? '📻 ' + esc(S.station.title) : 'Now playing'}</div>
      <img class="now-art" src="${esc(art)}" alt="">
      <div class="now-title ellipsis">${esc(t.title)}</div>
      <div class="now-artist ellipsis">${esc(t.originalTitle || t.grandparentTitle || '')}</div>
      <div class="now-album ellipsis muted">${esc(t.parentTitle || '')}${t.parentYear ? ' · ' + t.parentYear : ''}</div>
      <div class="np-seek now-seek"><span class="tc">0:00</span><input class="seek2" type="range" min="0" max="1000" value="0" aria-label="Seek"><span class="td">0:00</span></div>
      <div class="now-controls">
        <button data-act="toggleShuffle" class="sm ${player.shuffled() ? 'on' : ''}" aria-label="Shuffle">🔀</button>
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
    listView({ title: 'Artists', data, kind: 'artist', sorts: [['title', 'A–Z']] });
  },
  async albums() {
    loading(); const data = await getAlbums();
    listView({ title: 'Albums', data, kind: 'album', sorts: [['title', 'Album A–Z'], ['artist', 'Artist'], ['year', 'Newest year']] });
  },
  async artist(sid, rk) {
    loading();
    const [meta, kids] = await Promise.all([pms(sid, `/library/metadata/${rk}`), pms(sid, `/library/metadata/${rk}/children`)]);
    const a = tag(sid, meta.Metadata)[0] || {}; const albums = tag(sid, kids.Metadata).sort((x, y) => (y.year || 0) - (x.year || 0));
    main().innerHTML = `${back()}<div class="hero round"><img src="${esc(img(a, a.thumb, 400))}" alt="">
      <div class="meta"><div class="muted">Artist</div><h1>${esc(a.title)}</h1><div class="muted">${albums.length} albums</div>
      <div class="actions"><button class="btn" data-act="playArtist">▶ Play all</button><button class="btn ghost" data-act="shuffleArtist">🔀 Shuffle</button></div></div></div>
      <h2>Albums</h2><div class="grid">${albums.map(m => card(m, 'album')).join('') || '<div class="empty">No albums.</div>'}</div>`;
    const leaves = async () => tag(sid, (await pms(sid, `/library/metadata/${rk}/allLeaves`)).Metadata);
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
      <div class="actions"><button class="btn" data-act="playAll">▶ Play</button><button class="btn ghost" data-act="shuffleAll">🔀 Shuffle</button></div></div></div>
      ${trackRows(tracks, { showArtist: tracks.some(t => t.originalTitle) })}`;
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
      <div class="actions"><button class="btn" data-act="playAll">▶ Play</button><button class="btn ghost" data-act="shuffleAll">🔀 Shuffle</button></div></div></div>
      ${trackRows(tracks, { withArt: true })}`;
    setList(tracks);
  },
  async search() {
    const q = S.cache.lastQuery || '';
    main().innerHTML = `<h1>Search</h1><div class="toolbar"><input class="field grow" id="q" type="search" placeholder="Artists, albums, songs…" value="${esc(q)}" autofocus></div><div id="results"></div>`;
    let timer; const run = () => { clearTimeout(timer); timer = setTimeout(() => doSearch($('#q').value.trim()), 300); };
    $('#q').oninput = run; $('#q').focus(); if (q) doSearch(q);
  },
  async settings() {
    loading('Finding your Plex servers…');
    let servers; try { servers = await loadServers(true); } catch (e) { if (e.status === 401) return signOut(); throw e; }
    main().innerHTML = `<h1>Servers &amp; libraries</h1>
      <p class="muted">Tick the music libraries you want. Everything else in the app only shows these.</p>
      <div id="srvList">${servers.map(s => `<div class="server" data-sid="${esc(s.clientIdentifier)}">
        <h3>${esc(s.name)} ${s.owned ? '' : '<span class="muted" style="font-weight:400">(shared with you)</span>'}</h3>
        <div class="libs muted">Connecting…</div></div>`).join('') || '<div class="empty">No Plex servers found on this account.</div>'}</div>
      <div class="toolbar" style="margin-top:20px"><button class="btn" data-act="saveLibs">Save</button>
      <button class="btn ghost" data-act="signOut">Sign out</button></div>`;
    for (const s of servers) {
      const box = $(`.server[data-sid="${CSS.escape(s.clientIdentifier)}"] .libs`);
      connect(s.clientIdentifier).then(() => pms(s.clientIdentifier, '/library/sections')).then(mc => {
        const libs = (mc.Directory || []).filter(d => d.type === 'artist');
        box.classList.remove('muted');
        box.innerHTML = libs.length ? libs.map(l => {
          const on = S.selected.some(x => x.serverId === s.clientIdentifier && x.key === l.key);
          return `<label><input type="checkbox" data-key="${esc(l.key)}" data-title="${esc(l.title)}" data-sname="${esc(s.name)}" ${on ? 'checked' : ''}> ${esc(l.title)}</label>`;
        }).join('') : '<span class="muted">No music libraries on this server.</span>';
      }).catch(e => { box.innerHTML = `<span class="err">${esc(e.message)}</span>`; });
    }
  },
};

async function doSearch(q) {
  S.cache.lastQuery = q; const out = $('#results'); if (!out) return;
  if (!q) { out.innerHTML = ''; return; }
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
  if (!name) { location.hash = S.selected.length ? '#/stations' : '#/settings'; return; }
  if (!views[name]) { location.hash = '#/stations'; return; }
  if (!S.selected.length && name !== 'settings') {
    location.hash = '#/settings'; return;
  }
  const tabFor = { artist: 'search', album: 'search', playlist: 'search', folder: 'stations' };
  document.body.classList.toggle('on-now', name === 'now');
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.tab === (tabFor[name] || name)));
  const key = location.hash;
  try {
    await views[name](...args.map(decodeURIComponent));
    if (location.hash === key) window.scrollTo(0, S.scroll[key] || 0);
  } catch (e) {
    if (e.status === 401) return signOut();
    main().innerHTML = `<div class="notice"><h1>Something went wrong</h1><p class="err">${esc(e.message)}</p>
      <button class="btn ghost" data-act="retry">Try again</button></div>`;
  }
}
let lastHash = location.hash;
window.addEventListener('hashchange', () => { S.scroll[lastHash] = window.scrollY; lastHash = location.hash; route(); });

/* ---------- player ---------- */
const player = (() => {
  const audio = new Audio(); audio.preload = 'auto';
  let queue = [], order = [], pos = -1, shuffle = false, triedTranscode = false, status = '';
  const cur = () => (pos >= 0 ? queue[order[pos]] : null);

  function streamUrl(t, transcode) {
    const c = S.conn[t._s];
    if (!transcode) {
      const part = t.Media && t.Media[0] && t.Media[0].Part && t.Media[0].Part[0];
      if (part) return `${c.uri}${part.key}?${qs({ 'X-Plex-Token': c.token, 'X-Plex-Client-Identifier': clientId })}`;
    }
    return `${c.uri}/music/:/transcode/universal/start.mp3?${qs({
      path: `/library/metadata/${t.ratingKey}`, mediaIndex: 0, partIndex: 0, protocol: 'http',
      directPlay: 0, directStream: 0, hasMDE: 1, session: uuid(), ...plexParams(c.token) })}`;
  }
  function buildOrder(start) {
    order = queue.map((_, i) => i);
    if (shuffle) {
      order.splice(start, 1);
      for (let i = order.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [order[i], order[j]] = [order[j], order[i]]; }
      order.unshift(start); pos = 0;
    } else pos = start;
  }
  async function load() {
    const t = cur(); if (!t) return;
    triedTranscode = false;
    await connect(t._s);
    audio.src = streamUrl(t); audio.play().catch(() => {});
    if (S.station) rememberStationArt(S.station, t.parentThumb || t.thumb);
    ui();
    if (location.hash === '#/now') views.now();
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.title, artist: t.originalTitle || t.grandparentTitle, album: t.parentTitle,
        artwork: [{ src: img(t, t.parentThumb || t.thumb, 512), sizes: '512x512' }] });
    }
  }
  function ui() {
    const t = cur(); $('#player').hidden = !t; if (!t) return;
    $('#npTitle').textContent = t.title;
    $('#npArtist').textContent = [t.originalTitle || t.grandparentTitle, t.parentTitle].filter(Boolean).join(' · ');
    $('#npArt').src = img(t, t.parentThumb || t.thumb, 120);
    $('#ppBtn').textContent = audio.paused ? '▶' : '⏸';
    if ($('.pp2')) $('.pp2').textContent = audio.paused ? '▶' : '⏸';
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
        ${p === pos ? '<span>▶</span>' : `<button data-qrm="${p}" title="Remove">✕</button>`}</li>`;
    }).join('') || '<li class="muted">Queue is empty.</li>';
  }
  function scrobble(t) {
    const c = S.conn[t._s]; if (!c) return;
    fetch(`${c.uri}/:/scrobble?${qs({ key: t.ratingKey, identifier: 'com.plexapp.plugins.library', ...plexParams(c.token) })}`).catch(() => {});
  }
  const api = {
    current: cur,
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
      const curIdx = order[pos]; shuffle = !shuffle; buildOrder(curIdx); ui();
    },
    jump(p) { pos = p; load(); },
    addShuffled(tracks) {
      for (const t of tracks) {
        queue.push(t); const at = pos + 1 + (Math.random() * (order.length - pos) | 0);
        order.splice(at, 0, queue.length - 1);
      }
      if (!$('#queue').hidden) drawQueue();
    },
    setStatus(s) { status = s; if (location.hash === '#/now' && !cur()) views.now(); },
    status: () => status,
    paused: () => audio.paused,
    shuffled: () => shuffle,
    seekFrac(f) { if (audio.duration) audio.currentTime = f * audio.duration; },
    remove(p) { order.splice(p, 1); drawQueue(); },
    clear() { order = pos >= 0 ? [order[pos]] : []; pos = order.length ? 0 : -1; drawQueue(); },
    stop() { audio.pause(); audio.removeAttribute('src'); queue = []; order = []; pos = -1; ui(); },
    drawQueue, ui,
  };
  audio.addEventListener('play', ui); audio.addEventListener('pause', ui);
  audio.addEventListener('ended', () => { const t = cur(); if (t) scrobble(t); api.next(); });
  audio.addEventListener('error', () => {
    const t = cur(); if (!t || !audio.src) return;
    if (!triedTranscode) { triedTranscode = true; audio.src = streamUrl(t, true); audio.play().catch(() => {}); }
    else api.next();
  });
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
  cancelSignIn: () => { store.del('pendingPin'); renderLogin(); },
  back: () => history.length > 1 ? history.back() : (location.hash = '#/stations'),
  retry: route,
  prev: () => player.prev(), next: () => player.next(), playPause: () => player.toggle(),
  toggleShuffle: () => player.toggleShuffle(),
  toggleQueue: () => { const q = $('#queue'); q.hidden = !q.hidden; if (!q.hidden) player.drawQueue(); },
  clearQueue: () => player.clear(),
  saveLibs() {
    S.station = null; S.selected = [...document.querySelectorAll('#srvList input[type=checkbox]:checked')].map(cb => ({
      serverId: cb.closest('.server').dataset.sid, key: cb.dataset.key, title: cb.dataset.title, serverName: cb.dataset.sname }));
    store.set('libs', S.selected); S.cache = {};
    location.hash = S.selected.length ? '#/stations' : '#/settings';
  },
};

document.addEventListener('click', e => {
  const qrm = e.target.closest('[data-qrm]'); if (qrm) { e.stopPropagation(); return player.remove(+qrm.dataset.qrm); }
  const qp = e.target.closest('[data-qpos]'); if (qp) return player.jump(+qp.dataset.qpos);
  const a = e.target.closest('[data-act]'); if (a && actions[a.dataset.act]) { e.preventDefault(); return actions[a.dataset.act](); }
  const op = e.target.closest('[data-open]'); if (op) { const st = screenStations[+op.dataset.open]; S.cache['ftitle|' + st.path] = st.title; location.hash = `#/folder/${encodeURIComponent(st.sid)}/${encodeURIComponent(st.path)}`; return; }
  const stn = e.target.closest('[data-station]'); if (stn) return playStation(screenStations[+stn.dataset.station]);
  const ch = e.target.closest('[data-chip]'); if (ch) return playStation(S.cache.rootStations.items[+ch.dataset.chip]);
  const np = e.target.closest('#npArt, .np-info'); if (np) { location.hash = '#/now'; return; }
  const g = e.target.closest('[data-go]'); if (g) { location.hash = g.dataset.go; return; }
  const p = e.target.closest('[data-play]'); if (p) return player.play(screenList, +p.dataset.play);
});

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
// hide broken cover images instead of showing the broken-image icon
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.removeAttribute('src'); }, true);
route();
