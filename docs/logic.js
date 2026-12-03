/* Pure catch-up logic (no DOM, no network). Works in the browser and in node (tests). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CatchUp = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Formats that count as "a new season" when they are a sequel.
  const SEQUEL_FORMATS = new Set(['TV', 'TV_SHORT', 'MOVIE', 'OVA', 'ONA']);

  /** Episodes that have aired so far, or null when AniList can't tell us. */
  function airedCount(m) {
    if (!m) return null;
    switch (m.status) {
      case 'FINISHED':
        return m.episodes == null ? null : m.episodes;
      case 'RELEASING':
        return m.nextAiringEpisode ? Math.max(0, m.nextAiringEpisode.episode - 1) : null;
      case 'NOT_YET_RELEASED':
        return 0;
      default:
        return null; // CANCELLED / HIATUS
    }
  }

  function startTs(m) {
    const d = m && m.startDate;
    if (d && d.year) return Date.UTC(d.year, (d.month || 1) - 1, d.day || 1);
    if (m && m.seasonYear) return Date.UTC(m.seasonYear, 0, 1);
    return 0;
  }

  /** 'available' | 'upcoming' | 'skip' */
  function classify(m) {
    if (m.status === 'FINISHED') return 'available';
    if (m.status === 'RELEASING') {
      const a = airedCount(m);
      return a === 0 ? 'upcoming' : 'available';
    }
    if (m.status === 'NOT_YET_RELEASED') return 'upcoming';
    return 'skip';
  }

  function epsOf(m) {
    const a = airedCount(m);
    if (a != null) return a;
    return m.episodes || 0;
  }

  function sequelsOf(media) {
    const edges = (media && media.relations && media.relations.edges) || [];
    return edges
      .filter((e) => e.relationType === 'SEQUEL' && e.node && e.node.type === 'ANIME' && SEQUEL_FORMATS.has(e.node.format))
      .map((e) => e.node);
  }

  /** Shows you're watching/paused that have aired more episodes than you've seen. */
  function episodeItems(entries) {
    const out = [];
    for (const e of entries) {
      if (e.status !== 'CURRENT' && e.status !== 'PAUSED') continue;
      const m = e.media;
      const aired = airedCount(m);
      if (aired == null) continue;
      const progress = e.progress || 0;
      const newEps = aired - progress;
      if (newEps <= 0) continue;
      out.push({
        kind: 'episodes',
        key: 'e' + m.id,
        media: m,
        status: e.status,
        progress,
        score: e.score || 0,
        aired,
        total: m.episodes,
        newEps,
        airing: m.status === 'RELEASING',
        startTs: startTs(m),
        genres: m.genres || [],
        weight: newEps,
      });
    }
    return out;
  }

  /** How many CURRENT shows are fully caught up. */
  function caughtUpCount(entries) {
    let n = 0;
    for (const e of entries) {
      if (e.status !== 'CURRENT') continue;
      const aired = airedCount(e.media);
      if (aired != null && aired - (e.progress || 0) <= 0) n++;
    }
    return n;
  }

  /**
   * Walk sequel chains starting from every COMPLETED entry.
   * nodeMap: { [id]: media-with-relations } for sequels that aren't on the list.
   * Returns { chains, missing } where missing = ids whose own sequels we haven't loaded yet.
   */
  function expandChains(entries, nodeMap) {
    const listMap = new Map(entries.map((e) => [e.media.id, e]));
    const visited = new Set();
    const missing = new Set();
    const chains = [];

    for (const e of entries) {
      if (e.status !== 'COMPLETED') continue;
      const seasons = [];
      const queue = sequelsOf(e.media).slice();
      while (queue.length) {
        const n = queue.shift();
        if (visited.has(n.id)) continue;
        const le = listMap.get(n.id);
        // Anything already on the list (other than planning) is handled by its own entry.
        if (le && le.status !== 'PLANNING') continue;
        visited.add(n.id);
        const full = le ? le.media : nodeMap[n.id] || (n.relations ? n : null);
        if (!full) {
          missing.add(n.id);
          seasons.push({ media: n, planned: false });
          continue;
        }
        seasons.push({ media: full, planned: !!le });
        for (const next of sequelsOf(full)) queue.push(next);
      }
      if (seasons.length) chains.push({ from: e.media, fromEntry: e, seasons });
    }
    return { chains, missing: [...missing] };
  }

  /**
   * Sequels that come after a show you're still watching/paused.
   * Counts later seasons you haven't completed that are out (available) or announced (upcoming).
   * `missing` = ids whose own sequels we haven't loaded yet (so the walk can go further).
   */
  function laterSeasons(entry, entries, nodeMap) {
    const listMap = new Map(entries.map((e) => [e.media.id, e]));
    const seen = new Set([entry.media.id]);
    const missing = [];
    let seasons = 0;
    let movies = 0;
    let upcoming = 0;
    const queue = sequelsOf(entry.media).slice();
    while (queue.length) {
      const n = queue.shift();
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      const le = listMap.get(n.id);
      const full = le ? le.media : (nodeMap && nodeMap[n.id]) || (n.relations ? n : null);
      const done = le && le.status === 'COMPLETED';
      if (!done) {
        const m = full || n;
        const c = classify(m);
        if (c === 'available') { if (m.format === 'MOVIE') movies++; else seasons++; }
        else if (c === 'upcoming') upcoming++;
      }
      if (full) for (const next of sequelsOf(full)) queue.push(next);
      else missing.push(n.id);
    }
    return { available: seasons + movies, seasons, movies, upcoming, missing };
  }

  /* ---------- card helpers (pure, unit tested) ---------- */

  const countWord = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  /**
   * Chips for a card, always in the order: episodes, seasons, movie, announced.
   * A chip only exists when its count is above zero.
   */
  function getChips(item) {
    let eps = 0;
    let seasons = 0;
    let movies = 0;
    let announced = false;
    if (item.kind === 'episodes') {
      eps = item.newEps || 0;
      seasons = item.laterSeasons || 0;
      movies = item.laterMovies || 0;
      announced = (item.laterSoon || 0) > 0;
    } else if (item.kind === 'seasons') {
      for (const s of item.seasons || []) { if (s.media.format === 'MOVIE') movies++; else seasons++; }
      announced = ((item.upcoming || []).length) > 0;
    } else if (item.kind === 'announced') {
      announced = true;
    }
    const chips = [];
    if (eps > 0) chips.push({ type: 'eps', count: eps, text: countWord(eps, 'new episode', 'new episodes') });
    if (seasons > 0) chips.push({ type: 'sea', count: seasons, text: countWord(seasons, 'new season', 'new seasons') });
    if (movies > 0) chips.push({ type: 'mov', count: movies, text: movies === 1 ? 'New movie' : `${movies} new movies` });
    if (announced) chips.push({ type: 'ann', count: 1, text: 'Announced' });
    return chips;
  }

  /**
   * Progress bar segments, sized by flex value: watched | aired but unwatched | not aired yet.
   * Empty list means "no bar" (announced, nothing aired).
   */
  function getProgressSegments(item) {
    if (item.kind === 'seasons') return [{ kind: 'watched', flex: 1 }];
    if (item.kind !== 'episodes') return [];
    const watched = Math.max(0, item.progress || 0);
    const fresh = Math.max(0, item.newEps || 0);
    const unaired = item.total ? Math.max(0, item.total - Math.max(item.aired || 0, 0)) : 0;
    const segs = [];
    if (watched > 0) segs.push({ kind: 'watched', flex: watched });
    if (fresh > 0) segs.push({ kind: 'new', flex: fresh });
    if (unaired > 0) segs.push({ kind: 'unaired', flex: unaired });
    return segs;
  }

  /** Text under the bar: { lead, highlight } where highlight is the "N to catch up" part. */
  function getStatus(item) {
    if (item.kind !== 'episodes') return { lead: '', highlight: '' };
    if (!item.progress) {
      return { lead: `Not started \u00b7 ${item.aired} aired${item.total ? ' of ' + item.total : ''}`, highlight: '' };
    }
    const more = item.total && item.total > item.aired ? ` (${item.total} total)` : '';
    return {
      lead: `Ep ${item.progress} of ${item.aired} aired${more}`,
      highlight: item.newEps > 0 ? `${item.newEps} to catch up` : '',
    };
  }

  /** Turn chains into display items: franchises with new seasons, and announced-only ones. */
  function seasonItems(chains) {
    const seasons = [];
    const announced = [];
    for (const c of chains) {
      const avail = c.seasons.filter((s) => classify(s.media) === 'available');
      const upcoming = c.seasons.filter((s) => classify(s.media) === 'upcoming');
      const genres = new Set(c.from.genres || []);
      for (const s of avail.concat(upcoming)) (s.media.genres || []).forEach((g) => genres.add(g));

      if (avail.length) {
        seasons.push({
          kind: 'seasons',
          key: 's' + c.from.id,
          from: c.from,
          fromEntry: c.fromEntry,
          seasons: avail,
          upcoming,
          count: avail.length,
          airing: avail.some((s) => s.media.status === 'RELEASING'),
          startTs: Math.max(...avail.map((s) => startTs(s.media))),
          genres: [...genres],
          weight: avail.reduce((sum, s) => sum + epsOf(s.media), 0),
        });
      } else if (upcoming.length) {
        const dates = upcoming.map((s) => startTs(s.media)).filter(Boolean);
        announced.push({
          kind: 'announced',
          key: 'a' + c.from.id,
          from: c.from,
          upcoming,
          startTs: dates.length ? Math.min(...dates) : 0,
          genres: [...genres],
        });
      }
    }
    return { seasons, announced };
  }

  function mainMedia(item) {
    return item.media || item.from;
  }

  function pickTitle(t, lang) {
    if (!t) return '?';
    return (lang === 'english' ? t.english || t.romaji : t.romaji || t.english) || '?';
  }

  /** Recency bias: airing first, then newest. */
  function sortItems(items, mode, lang) {
    const a = items.slice();
    if (mode === 'most') {
      a.sort((x, y) => y.weight - x.weight || y.startTs - x.startTs);
    } else if (mode === 'least') {
      a.sort((x, y) => x.weight - y.weight || y.startTs - x.startTs);
    } else if (mode === 'title') {
      a.sort((x, y) => pickTitle(mainMedia(x).title, lang).localeCompare(pickTitle(mainMedia(y).title, lang)));
    } else {
      a.sort((x, y) => Number(y.airing) - Number(x.airing) || y.startTs - x.startTs);
    }
    return a;
  }

  /** Empty selection = show everything. Several genres = match any. */
  function filterByGenres(items, selected) {
    if (!selected || selected.size === 0) return items;
    return items.filter((it) => it.genres.some((g) => selected.has(g)));
  }

  function genreCounts(items) {
    const m = new Map();
    for (const it of items) for (const g of new Set(it.genres)) m.set(g, (m.get(g) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }

  /* ---------- Next Up: a short list of what to watch first ----------
   * score = .35*Quick + .25*Taste + .20*Fresh + .20*Urgency, then a small genre-variety penalty.
   *  Quick   1 - backlog/cap          fewer unseen episodes = easier to start
   *  Taste   your rating / 10         (no rating: how far you stuck with it, log scale)
   *  Fresh   1 within a year of finishing the last season, fading to 0 at four years
   *  Urgency 1 if airing, else 0.3    an airing backlog grows every week
   * Anything over `cap` episodes (about two cours) is left out unless there aren't enough picks. */
  const NEXT = { count: 5, cap: 26, minPerEp: 24, weights: { quick: 0.35, taste: 0.25, fresh: 0.2, urgency: 0.2 } };
  const YEAR_MS = 365.25 * 86400000;

  function backlogOf(item) {
    return item.kind === 'episodes' ? item.newEps : item.weight;
  }

  /** Years since you finished what came before. Mid-show = 0. Unknown dates count as "a couple of years". */
  function yearsSince(item, nowMs) {
    if (item.kind === 'episodes') return 0;
    const start = startTs(item.from);
    if (!start) return 2;
    const end = start + ((item.from && item.from.episodes) || 12) * 7 * 86400000;
    return Math.max(0, (nowMs - end) / YEAR_MS);
  }

  function freshness(years) {
    return years <= 1 ? 1 : Math.max(0, 1 - (years - 1) / 3);
  }

  /** 0..1: your own rating if you gave one, else how far you stuck with it. */
  function tasteOf(item) {
    const entry = item.kind === 'episodes' ? item : item.fromEntry || {};
    const score = entry.score || 0;
    if (score > 0) return { value: Math.min(1, score / 10), score };
    return { value: Math.min(1, Math.log(1 + (entry.progress || 0)) / Math.log(151)), score: 0 };
  }

  function genreKey(item) {
    return (item.genres && item.genres[0]) || '';
  }

  function whyText(p) {
    const b = p.backlog;
    switch (p.top) {
      case 'quick': return b <= 3 ? `Quick win · ${b} ${b === 1 ? 'ep' : 'eps'} to go` : 'Short backlog';
      case 'taste': return p.rating > 0 ? `You rated it ${p.rating}/10` : 'You clearly stuck with this one';
      case 'fresh': return p.item.kind === 'episodes' ? "You're already mid-way through it" : 'Last season is still fresh in your head';
      default: return 'Airing now · the backlog grows weekly';
    }
  }

  /** items: episode + season items. Returns [{ rank, item, backlog, minutes, why }]. */
  function nextUp(items, opts) {
    const o = Object.assign({}, NEXT, opts || {});
    const nowMs = o.now || Date.now();
    const W = o.weights;
    const all = items.filter((it) => (it.kind === 'episodes' || it.kind === 'seasons') && backlogOf(it) > 0);
    let pool = all.filter((it) => backlogOf(it) <= o.cap);
    if (pool.length < o.count) pool = all.filter((it) => backlogOf(it) <= o.cap * 2);

    const scored = pool.map((item) => {
      const b = backlogOf(item);
      const t = tasteOf(item);
      const parts = {
        quick: W.quick * (1 - Math.min(b, o.cap) / o.cap),
        taste: W.taste * t.value,
        fresh: W.fresh * freshness(yearsSince(item, nowMs)),
        urgency: W.urgency * (item.airing ? 1 : 0.3),
      };
      const base = parts.quick + parts.taste + parts.fresh + parts.urgency;
      const top = Object.keys(parts).sort((a, c) => parts[c] - parts[a])[0];
      return { item, backlog: b, minutes: b * o.minPerEp, base, adj: base, top, rating: t.score };
    });

    const picks = [];
    const seen = {};
    while (picks.length < o.count && scored.length) {
      for (const s of scored) s.adj = s.base * Math.pow(0.9, seen[genreKey(s.item)] || 0);
      scored.sort((a, b) => b.adj - a.adj || a.backlog - b.backlog);
      const p = scored.shift();
      seen[genreKey(p.item)] = (seen[genreKey(p.item)] || 0) + 1;
      p.rank = picks.length + 1;
      p.why = whyText(p);
      picks.push(p);
    }
    return picks;
  }

  return {
    airedCount, startTs, classify, epsOf, sequelsOf, episodeItems, caughtUpCount,
    expandChains, laterSeasons, getChips, getProgressSegments, getStatus, seasonItems, sortItems, filterByGenres, genreCounts, pickTitle, mainMedia, nextUp,
  };
});
