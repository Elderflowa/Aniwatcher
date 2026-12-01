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

  return {
    airedCount, startTs, classify, epsOf, sequelsOf, episodeItems, caughtUpCount,
    expandChains, seasonItems, sortItems, filterByGenres, genreCounts, pickTitle, mainMedia,
  };
});
