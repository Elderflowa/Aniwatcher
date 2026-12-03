(() => {
  'use strict';

  const API = 'https://graphql.anilist.co';
  const CACHE_MS = 15 * 60 * 1000;
  const K = {
    token: 'catchup.token',
    exp: 'catchup.exp',
    cache: 'catchup.cache2',
    lang: 'catchup.lang',
    sort: 'catchup.sort',
    theme: 'catchup.theme',
  };

  const $ = (s) => document.querySelector(s);
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const state = {
    user: null,
    entries: [],
    nodeMap: {},
    fetchedAt: 0,
    view: 'all', // all | next | episodes | seasons
    sort: localStorage.getItem(K.sort) || 'recent',
    lang: localStorage.getItem(K.lang) || 'romaji',
    genres: new Set(),
    computed: null,
  };

  class AuthError extends Error {}

  /* ---------- GraphQL ---------- */

  const MEDIA_FIELDS = `
    id type format status episodes genres season seasonYear siteUrl
    title { romaji english }
    coverImage { large color }
    startDate { year month day }
    nextAiringEpisode { episode airingAt }`;
  const RELATIONS = `relations { edges { relationType node { ${MEDIA_FIELDS} } } }`;

  const VIEWER_Q = `query { Viewer { id name siteUrl avatar { medium } } }`;
  const LIST_Q = `
    query ($userId: Int, $chunk: Int) {
      MediaListCollection(userId: $userId, type: ANIME, chunk: $chunk, perChunk: 100, forceSingleCompletedList: true) {
        hasNextChunk
        lists { entries { status progress score(format: POINT_10_DECIMAL) media { ${MEDIA_FIELDS} ${RELATIONS} } } }
      }
    }`;
  const NODES_Q = `
    query ($ids: [Int]) {
      Page(page: 1, perPage: 50) { media(id_in: $ids, type: ANIME) { ${MEDIA_FIELDS} ${RELATIONS} } }
    }`;

  async function gql(query, variables, token, attempt = 0) {
    const res = await fetch(API, {
      method: 'POST',
      headers: Object.assign(
        { 'Content-Type': 'application/json', Accept: 'application/json' },
        token ? { Authorization: 'Bearer ' + token } : {}
      ),
      body: JSON.stringify({ query, variables }),
    });
    if (res.status === 429 && attempt < 3) {
      const wait = (parseInt(res.headers.get('Retry-After'), 10) || 30) * 1000;
      setStatus(`AniList rate limit hit, waiting ${Math.round(wait / 1000)}s…`);
      await sleep(wait);
      return gql(query, variables, token, attempt + 1);
    }
    let json = null;
    try { json = await res.json(); } catch (_) { /* ignore */ }
    if (res.status === 401 || (json && json.errors && json.errors.some((e) => /invalid token/i.test(e.message || '')))) {
      throw new AuthError('Login expired');
    }
    if (!res.ok || !json || json.errors) {
      const msg = json && json.errors ? json.errors.map((e) => e.message).join('; ') : 'HTTP ' + res.status;
      throw new Error('AniList: ' + msg);
    }
    return json.data;
  }

  /** Only keep sequel edges, the rest is dead weight (also keeps the cache small). */
  function slim(m) {
    if (!m) return m;
    const edges = ((m.relations && m.relations.edges) || []).filter(
      (e) => e.relationType === 'SEQUEL' && e.node && e.node.type === 'ANIME'
    );
    return Object.assign({}, m, { relations: { edges } });
  }

  async function fetchEverything(userId, token) {
    const byId = new Map();
    let chunk = 1;
    let more = true;
    while (more) {
      setStatus(`Loading your list… (part ${chunk})`);
      const col = (await gql(LIST_Q, { userId, chunk }, token)).MediaListCollection;
      for (const l of col.lists) {
        for (const e of l.entries) {
          if (!byId.has(e.media.id)) byId.set(e.media.id, { status: e.status, progress: e.progress, score: e.score, media: slim(e.media) });
        }
      }
      more = col.hasNextChunk;
      chunk++;
    }
    const entries = [...byId.values()];

    // Follow sequel chains: look up sequels that aren't on the list, then their sequels, etc.
    const nodeMap = {};
    for (let round = 1; round <= 8; round++) {
      const need = new Set(CatchUp.expandChains(entries, nodeMap).missing);
      for (const e of entries) {
        if (e.status !== 'CURRENT' && e.status !== 'PAUSED') continue;
        CatchUp.laterSeasons(e, entries, nodeMap).missing.forEach((id) => need.add(id));
      }
      const todo = [...need].filter((id) => !(id in nodeMap));
      if (!todo.length) break;
      setStatus(`Looking up sequels… (round ${round})`);
      for (let i = 0; i < todo.length; i += 50) {
        const ids = todo.slice(i, i + 50);
        const data = await gql(NODES_Q, { ids }, token);
        for (const m of data.Page.media) nodeMap[m.id] = slim(m);
        for (const id of ids) if (!(id in nodeMap)) nodeMap[id] = null; // not returned, don't ask again
      }
    }
    return { entries, nodeMap };
  }

  /* ---------- Auth ---------- */

  function captureToken() {
    const h = new URLSearchParams(location.hash.slice(1));
    const t = h.get('access_token');
    if (!t) return;
    const ttl = parseInt(h.get('expires_in'), 10) || 365 * 24 * 3600;
    localStorage.setItem(K.token, t);
    localStorage.setItem(K.exp, String(Date.now() + ttl * 1000));
    history.replaceState(null, '', location.pathname + location.search);
  }

  function getToken() {
    const t = localStorage.getItem(K.token);
    const exp = Number(localStorage.getItem(K.exp) || 0);
    if (!t || (exp && Date.now() > exp)) return null;
    return t;
  }

  function logout() {
    localStorage.removeItem(K.token);
    localStorage.removeItem(K.exp);
    localStorage.removeItem(K.cache);
  }

  /* ---------- Cache ---------- */

  function readCache(userId) {
    try {
      const c = JSON.parse(localStorage.getItem(K.cache) || 'null');
      return c && c.userId === userId ? c : null;
    } catch (_) { return null; }
  }
  function writeCache(userId) {
    try {
      localStorage.setItem(K.cache, JSON.stringify({ userId, ts: state.fetchedAt, entries: state.entries, nodeMap: state.nodeMap }));
    } catch (_) { /* too big or blocked: fine, just no cache */ }
  }

  /* ---------- Loading ---------- */

  async function load(token, force) {
    setStatus('Logging in…');
    if (!state.user) {
      state.user = (await gql(VIEWER_Q, {}, token)).Viewer;
      renderUser();
    }
    const cached = readCache(state.user.id);
    if (!force && cached && Date.now() - cached.ts < CACHE_MS) {
      state.entries = cached.entries;
      state.nodeMap = cached.nodeMap;
      state.fetchedAt = cached.ts;
    } else {
      const data = await fetchEverything(state.user.id, token);
      state.entries = data.entries;
      state.nodeMap = data.nodeMap;
      state.fetchedAt = Date.now();
      writeCache(state.user.id);
    }
    compute();
    setStatus('');
    render();
  }

  function compute() {
    const episodes = CatchUp.episodeItems(state.entries);
    const entryById = new Map(state.entries.map((e) => [e.media.id, e]));
    for (const it of episodes) {
      const l = CatchUp.laterSeasons(entryById.get(it.media.id), state.entries, state.nodeMap);
      it.laterSeasons = l.seasons;
      it.laterMovies = l.movies;
      it.laterSoon = l.upcoming;
    }
    const { chains } = CatchUp.expandChains(state.entries, state.nodeMap);
    const { seasons, announced } = CatchUp.seasonItems(chains);
    state.computed = {
      episodes,
      seasons,
      announced,
      caughtUp: CatchUp.caughtUpCount(state.entries),
      totalNewEps: episodes.reduce((s, i) => s + i.newEps, 0),
      totalNewSeasons: seasons.reduce((s, i) => s + i.count, 0),
    };
  }

  /* ---------- Rendering ---------- */

  function setStatus(msg) {
    const el = $('#status');
    el.textContent = msg;
    el.classList.toggle('hidden', !msg);
  }

  function showError(e) {
    console.error(e);
    setStatus('');
    const el = $('#error');
    el.textContent = e.message || String(e);
    el.classList.remove('hidden');
  }

  const CHEVRON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

  function renderUser() {
    const u = state.user;
    $('#user').innerHTML =
      `<button id="user-btn" class="btn ghost user-btn" type="button" aria-haspopup="menu" aria-expanded="false">
        ${u.avatar && u.avatar.medium ? `<img src="${esc(u.avatar.medium)}" alt="">` : ''}<span>${esc(u.name)}</span>${CHEVRON}
      </button>
      <div id="user-menu" class="menu hidden" role="menu">
        <a role="menuitem" href="${esc(u.siteUrl)}" target="_blank" rel="noopener">AniList profile</a>
        <button id="logout" role="menuitem" type="button">Log out</button>
      </div>`;
  }

  function toggleMenu(open) {
    const menu = $('#user-menu');
    const btn = $('#user-btn');
    if (!menu || !btn) return;
    const show = open === undefined ? menu.classList.contains('hidden') : open;
    menu.classList.toggle('hidden', !show);
    btn.setAttribute('aria-expanded', String(show));
  }

  // Only these genres get an option (edit this list to change them).
  const MAIN_GENRES = ['Action', 'Comedy', 'Drama', 'Fantasy', 'Romance'];
  const FORMAT_LABEL = { TV: 'TV', TV_SHORT: 'Short', MOVIE: 'Movie', OVA: 'OVA', ONA: 'ONA' };
  const title = (m) => CatchUp.pickTitle(m.title, state.lang);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const clock = (ts) => new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  const fmtMinutes = (m) => {
    const h = Math.floor(m / 60);
    const r = m % 60;
    return h ? `${h}h${r ? ' ' + r + 'm' : ''}` : `${r}m`;
  };

  function seasonLabel(m) {
    if (m.season && m.seasonYear) return m.season[0] + m.season.slice(1).toLowerCase() + ' ' + m.seasonYear;
    if (m.startDate && m.startDate.year) return String(m.startDate.year);
    return 'TBA';
  }

  function nextIn(m) {
    const n = m.nextAiringEpisode;
    if (!n) return '';
    const secs = Math.max(0, n.airingAt - Date.now() / 1000);
    const d = Math.floor(secs / 86400);
    const h = Math.floor((secs % 86400) / 3600);
    const min = Math.floor((secs % 3600) / 60);
    const when = d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${min}m` : `${min}m`;
    return `Ep ${n.episode} in ${when}`;
  }

  function cover(m) {
    const c = m.coverImage || {};
    return `<a class="cover" href="${esc(m.siteUrl)}" target="_blank" rel="noopener" style="background:${esc(c.color || '#2a2f3a')}">
      ${c.large ? `<img loading="lazy" src="${esc(c.large)}" alt="">` : ''}</a>`;
  }

  // Next Up extras: rank marker + why it was picked + rough time to catch up
  const rankMark = (pick) => (pick ? `<span class="rank">${pick.rank}</span>` : '');
  const whyLine = (pick) => (pick ? `<div class="why">${esc(pick.why)} &middot; &asymp; ${esc(fmtMinutes(pick.minutes))}</div>` : '');

  /* ---------- Cards ---------- */

  const SVG = (inner) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
  const CHIP_ICON = {
    eps: SVG('<circle cx="12" cy="12" r="9"/><path d="M10 8.5l5 3.5-5 3.5z"/>'),
    sea: SVG('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>'),
    mov: SVG('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 5v14M16 5v14"/>'),
    ann: SVG('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  };

  function chipsHtml(it) {
    const chips = CatchUp.getChips(it);
    if (!chips.length) return '';
    return `<div class="chips">${chips.map((c) => `<span class="chip ${c.type}">${CHIP_ICON[c.type]}${esc(c.text)}</span>`).join('')}</div>`;
  }

  function barHtml(it) {
    const segs = CatchUp.getProgressSegments(it);
    if (!segs.length) return '';
    const label = it.kind === 'episodes' ? `Watched ${it.progress}, new ${it.newEps}` : 'Finished';
    return `<div class="bar" role="img" aria-label="${esc(label)}">${segs.map((s) => `<span class="${s.kind}" style="flex:${s.flex}"></span>`).join('')}</div>`;
  }

  let detailsSeq = 0;
  function detailsHtml(inner) {
    const id = 'd' + ++detailsSeq;
    return `<div class="more">
      <button type="button" class="more-btn" aria-expanded="false" aria-controls="${id}">Expand for details</button>
      <div id="${id}" class="more-panel hidden">${inner}</div>
    </div>`;
  }

  function episodeCard(it, pick) {
    const m = it.media;
    const st = CatchUp.getStatus(it);
    const next = it.airing ? nextIn(m) : '';
    const meta = [FORMAT_LABEL[m.format] || m.format || '', seasonLabel(m)].filter(Boolean).join(' · ');
    return `<article class="card ${it.airing ? 'is-airing' : ''}">
      ${rankMark(pick)}
      <div class="card-top">
        ${cover(m)}
        <div class="info">
          <h3 class="title"><a href="${esc(m.siteUrl)}" target="_blank" rel="noopener">${esc(title(m))}</a></h3>
          <div class="meta"><span>${esc(meta)}</span>${it.airing ? '<span class="live">Airing</span>' : ''}${it.status === 'PAUSED' ? '<span class="tag">Paused</span>' : ''}</div>
          ${whyLine(pick)}
          ${barHtml(it)}
          <div class="meta">${esc(st.lead)}${st.highlight ? ` &middot; <span class="catchup">${esc(st.highlight)}</span>` : ''}${next ? ` &middot; ${esc(next)}` : ''}</div>
        </div>
      </div>
      ${chipsHtml(it)}
    </article>`;
  }

  function seasonLine(s) {
    const m = s.media;
    let info;
    if (m.status === 'RELEASING') {
      const a = CatchUp.airedCount(m);
      info = `<span class="live">Airing</span> ${a == null ? '' : a + ' of ' + (m.episodes || '?') + ' out'}`;
      const nx = nextIn(m);
      if (nx) info += ` &middot; ${esc(nx)}`;
    } else {
      info = `${m.episodes ? plural(m.episodes, 'ep', 'eps') : 'eps ?'} &middot; complete`;
    }
    return `<li>
      <a href="${esc(m.siteUrl)}" target="_blank" rel="noopener">${esc(title(m))}</a>
      <span class="tag">${esc(FORMAT_LABEL[m.format] || m.format)}</span>
      ${s.planned ? '<span class="note">on your planning list</span>' : ''}
      <span class="info">${info}</span>
    </li>`;
  }

  function seasonCard(it, pick) {
    const fe = it.fromEntry;
    const lines = it.seasons.map(seasonLine);
    const upcoming = it.upcoming.length
      ? `<div class="soon">Also announced: ${it.upcoming.map((s) => `${esc(title(s.media))} (${esc(seasonLabel(s.media))})`).join(', ')}</div>`
      : '';
    return `<article class="card ${it.airing ? 'is-airing' : ''}">
      ${rankMark(pick)}
      <div class="card-top">
        ${cover(it.from)}
        <div class="info">
          <h3 class="title"><a href="${esc(it.from.siteUrl)}" target="_blank" rel="noopener">${esc(title(it.from))}</a></h3>
          <div class="meta"><span>You finished${fe && fe.progress ? ' &middot; ' + fe.progress + ' eps' : ''}</span>${it.airing ? '<span class="live">Airing</span>' : ''}</div>
          ${whyLine(pick)}
          ${barHtml(it)}
        </div>
      </div>
      ${chipsHtml(it)}
      ${detailsHtml(`<ul class="season-list">${lines.join('')}</ul>${upcoming}`)}
    </article>`;
  }

  function announcedCard(it) {
    const first = it.upcoming[0];
    const more = it.upcoming.length - 1;
    const meta = first ? `${title(first.media)} · ${seasonLabel(first.media)}${more > 0 ? ` (+${more} more)` : ''}` : '';
    return `<article class="card">
      <div class="card-top">
        ${cover(it.from)}
        <div class="info">
          <h3 class="title"><a href="${esc(it.from.siteUrl)}" target="_blank" rel="noopener">${esc(title(it.from))}</a></h3>
          <div class="meta"><span>${esc(meta)}</span></div>
        </div>
      </div>
      ${chipsHtml(it)}
    </article>`;
  }

  function render() {
    const c = state.computed;
    if (!c) return;
    $('#error').classList.add('hidden');

    const all = [...c.episodes, ...c.seasons, ...c.announced];
    renderGenres(CatchUp.genreCounts(all));

    $('#tile-eps-n').textContent = c.totalNewEps;
    $('#tile-eps-l').textContent = c.totalNewEps === 1 ? 'new episode' : 'new episodes';
    $('#tile-sea-n').textContent = c.totalNewSeasons;
    $('#tile-sea-l').textContent = c.totalNewSeasons === 1 ? 'new season' : 'new seasons';
    $('#updated').textContent = state.fetchedAt ? `Updated ${clock(state.fetchedAt)}` : '';

    const isNext = state.view === 'next';
    $('#sort').classList.toggle('hidden', isNext);
    $('#genre').classList.toggle('hidden', isNext);
    $('#next-note').classList.toggle('hidden', !isNext);
    fitSelects();

    if (isNext) {
      const picks = CatchUp.nextUp([...c.episodes, ...c.seasons]);
      $('#list').innerHTML = picks.length
        ? picks.map((p) => (p.item.kind === 'episodes' ? episodeCard(p.item, p) : seasonCard(p.item, p))).join('')
        : `<p class="empty">Nothing to jump into, you're all up to date.</p>`;
      $('#soon').classList.add('hidden');
      return;
    }

    const sel = state.genres;
    const pick = (items) => CatchUp.sortItems(CatchUp.filterByGenres(items, sel), state.sort, state.lang);
    const showEps = state.view !== 'seasons';
    const showSeasons = state.view !== 'episodes';

    const main = pick([...(showEps ? c.episodes : []), ...(showSeasons ? c.seasons : [])]);
    $('#list').innerHTML = main.length
      ? main.map((it) => (it.kind === 'episodes' ? episodeCard(it) : seasonCard(it))).join('')
      : `<p class="empty">${all.length ? 'Nothing matches those filters.' : 'Nothing to catch up on, you\'re all up to date.'}</p>`;

    const soon = showSeasons ? CatchUp.filterByGenres(c.announced, sel).sort((a, b) => (a.startTs || Infinity) - (b.startTs || Infinity)) : [];
    $('#soon').classList.toggle('hidden', !soon.length);
    $('#soon-list').innerHTML = soon.map(announcedCard).join('');
  }

  function renderGenres(counts) {
    const have = new Map(counts);
    const shown = MAIN_GENRES.filter((g) => have.has(g));
    // Drop a selected genre that no longer exists
    for (const g of [...state.genres]) if (!shown.includes(g)) state.genres.delete(g);
    const cur = [...state.genres][0] || '';
    $('#genre').innerHTML =
      '<option value="">All genres</option>' +
      shown.map((g) => `<option value="${esc(g)}"${g === cur ? ' selected' : ''}>${esc(g)} (${have.get(g)})</option>`).join('');
  }

  /** Native selects reserve room for their longest option; size each one to what's selected instead. */
  const measure = document.createElement('canvas').getContext('2d');
  function fitSelects() {
    document.querySelectorAll('.pickers select').forEach((sel) => {
      const o = sel.options[sel.selectedIndex];
      if (!o) return;
      const cs = getComputedStyle(sel);
      measure.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      sel.style.width = Math.ceil(measure.measureText(o.text).width) + 46 + 'px';
    });
  }

  /* ---------- Theme ---------- */

  const ICON = (d) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const SUN = ICON('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>');
  const MOON = ICON('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>');

  function paintTheme() {
    const b = $('#theme');
    if (b) b.innerHTML = document.documentElement.dataset.theme === 'light' ? MOON : SUN;
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(K.theme, next); } catch (_) { /* blocked: just not remembered */ }
    paintTheme();
  }

  /* ---------- Screens & events ---------- */

  function showLogin(clientId) {
    $('#app').classList.add('hidden');
    $('#login').classList.remove('hidden');
    const btn = $('#login-btn');
    if (clientId) {
      btn.href = `https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(clientId)}&response_type=token`;
      $('#setup').classList.add('hidden');
      btn.classList.remove('hidden');
    } else {
      btn.classList.add('hidden');
      $('#setup').classList.remove('hidden');
      $('#redirect').textContent = location.origin + location.pathname;
    }
  }

  function showApp() {
    $('#login').classList.add('hidden');
    $('#app').classList.remove('hidden');
  }

  async function refresh(force) {
    const token = getToken();
    if (!token) return boot();
    try {
      await load(token, force);
    } catch (e) {
      if (e instanceof AuthError) { logout(); showLogin((window.APP_CONFIG || {}).clientId); }
      else showError(e);
    }
  }

  function bind() {
    $('#genre').addEventListener('change', (e) => {
      state.genres.clear();
      if (e.target.value) state.genres.add(e.target.value); // one genre at a time
      render();
    });
    const setView = (v) => {
      state.view = v;
      document.querySelectorAll('#views button').forEach((x) => x.classList.toggle('on', x.dataset.view === v));
      render();
    };
    $('#views').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-view]');
      if (b) setView(b.dataset.view);
    });
    // the two summary tiles jump to the matching tab
    document.querySelectorAll('.tile[data-goto]').forEach((t) => t.addEventListener('click', () => setView(t.dataset.goto)));
    // "Expand for details" disclosure buttons (cards are re-rendered, so delegate)
    document.addEventListener('click', (ev) => {
      const b = ev.target.closest('.more-btn');
      if (!b) return;
      const open = b.getAttribute('aria-expanded') !== 'true';
      b.setAttribute('aria-expanded', String(open));
      b.textContent = open ? 'Hide details' : 'Expand for details';
      document.getElementById(b.getAttribute('aria-controls')).classList.toggle('hidden', !open);
    });
    $('#sort').value = state.sort;
    $('#sort').addEventListener('change', (e) => { state.sort = e.target.value; localStorage.setItem(K.sort, state.sort); render(); });
    $('#lang').value = state.lang;
    $('#lang').addEventListener('change', (e) => { state.lang = e.target.value; localStorage.setItem(K.lang, state.lang); render(); });
    $('#theme').addEventListener('click', toggleTheme);
    $('#refresh').addEventListener('click', () => refresh(true));

    // profile menu (its contents are rendered after login, so delegate)
    $('#user').addEventListener('click', (ev) => {
      if (ev.target.closest('#user-btn')) { ev.stopPropagation(); toggleMenu(); return; }
      if (ev.target.closest('#logout')) { logout(); location.reload(); }
    });
    document.addEventListener('click', () => toggleMenu(false));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleMenu(false); });
  }

  async function boot() {
    captureToken();
    bind();
    paintTheme();
    const token = getToken();
    if (!token) return showLogin((window.APP_CONFIG || {}).clientId);
    showApp();
    await refresh(false);
  }

  boot();
})();
