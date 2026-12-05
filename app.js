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
      location.hash = S.selected.length ? '#/artists' : '#/settings';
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
  if (!name) { location.hash = S.selected.length ? '#/artists' : '#/settings'; return; }
  if (!views[name]) { location.hash = '#/artists'; return; }
  if (!S.selected.length && name !== 'settings') {
    location.hash = '#/settings'; return;
  }
  const tabFor = { artist: 'artists', album: 'albums', playlist: 'playlists' };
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
  let queue = [], order = [], pos = -1, shuffle = false, triedTranscode = false;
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
    ui();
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
    play(tracks, start = 0, shuf = false) {
      if (!tracks || !tracks.length) return;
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
  back: () => history.length > 1 ? history.back() : (location.hash = '#/artists'),
  retry: route,
  prev: () => player.prev(), next: () => player.next(), playPause: () => player.toggle(),
  toggleShuffle: () => player.toggleShuffle(),
  toggleQueue: () => { const q = $('#queue'); q.hidden = !q.hidden; if (!q.hidden) player.drawQueue(); },
  clearQueue: () => player.clear(),
  saveLibs() {
    S.selected = [...document.querySelectorAll('#srvList input[type=checkbox]:checked')].map(cb => ({
      serverId: cb.closest('.server').dataset.sid, key: cb.dataset.key, title: cb.dataset.title, serverName: cb.dataset.sname }));
    store.set('libs', S.selected); S.cache = {};
    location.hash = S.selected.length ? '#/artists' : '#/settings';
  },
};

document.addEventListener('click', e => {
  const qrm = e.target.closest('[data-qrm]'); if (qrm) { e.stopPropagation(); return player.remove(+qrm.dataset.qrm); }
  const qp = e.target.closest('[data-qpos]'); if (qp) return player.jump(+qp.dataset.qpos);
  const a = e.target.closest('[data-act]'); if (a && actions[a.dataset.act]) { e.preventDefault(); return actions[a.dataset.act](); }
  const g = e.target.closest('[data-go]'); if (g) { location.hash = g.dataset.go; return; }
  const p = e.target.closest('[data-play]'); if (p) return player.play(screenList, +p.dataset.play);
});

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
// hide broken cover images instead of showing the broken-image icon
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.removeAttribute('src'); }, true);
route();
