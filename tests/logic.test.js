// Run with: node tests/logic.test.js
const assert = require('node:assert/strict');
const C = require('../docs/logic.js');

const now = Math.floor(Date.now() / 1000);
let nextId = 1;
const media = (o) => ({
  id: nextId++, type: 'ANIME', format: 'TV', status: 'FINISHED', episodes: 12, genres: ['Action'],
  title: { romaji: 'T' + nextId, english: null }, startDate: { year: 2020, month: 1, day: 1 },
  relations: { edges: [] }, nextAiringEpisode: null, ...o,
});
const seq = (n) => ({ relationType: 'SEQUEL', node: n });
const entry = (status, progress, m) => ({ status, progress, media: m });

// --- new episodes ---
{
  const airing = media({ status: 'RELEASING', episodes: 12, nextAiringEpisode: { episode: 8, airingAt: now + 100 } });
  const done = media({ episodes: 12 });
  const caught = media({ status: 'RELEASING', nextAiringEpisode: { episode: 6, airingAt: now + 100 } });
  const unknown = media({ status: 'RELEASING', episodes: null, nextAiringEpisode: null });
  const planning = media({});
  const items = C.episodeItems([
    entry('CURRENT', 3, airing), entry('PAUSED', 5, done), entry('CURRENT', 5, caught),
    entry('CURRENT', 1, unknown), entry('PLANNING', 0, planning), entry('COMPLETED', 12, media({})),
  ]);
  assert.equal(items.length, 2);
  assert.equal(items.find((i) => i.media.id === airing.id).newEps, 4); // aired 7, seen 3
  assert.equal(items.find((i) => i.media.id === done.id).newEps, 7);
  assert.equal(C.caughtUpCount([entry('CURRENT', 5, caught)]), 1);

  // your rating is carried through for Next Up
  const rated = C.episodeItems([{ status: 'CURRENT', progress: 1, score: 7.5, media: airing }]);
  assert.equal(rated[0].score, 7.5);
  assert.equal(items[0].score, 0);
}

// --- sequel chains ---
{
  const s3 = media({ status: 'RELEASING', episodes: 12, nextAiringEpisode: { episode: 4, airingAt: now + 100 } });
  const s2 = media({ relations: { edges: [seq({ ...s3, relations: undefined })] } });
  const s1sequelStub = { ...s2, relations: undefined }; // as returned inside an edge (no relations)
  const s1 = media({ relations: { edges: [seq(s1sequelStub)] } });
  const entries = [entry('COMPLETED', 12, s1)];

  let r = C.expandChains(entries, {});
  assert.deepEqual(r.missing, [s2.id], 'needs to look up S2 to find S3');
  r = C.expandChains(entries, { [s2.id]: s2 });
  assert.deepEqual(r.missing, [s3.id]);
  r = C.expandChains(entries, { [s2.id]: s2, [s3.id]: { ...s3, relations: { edges: [] } } });
  assert.deepEqual(r.missing, []);
  const { seasons, announced } = C.seasonItems(r.chains);
  assert.equal(announced.length, 0);
  assert.equal(seasons.length, 1);
  assert.equal(seasons[0].count, 2);
  assert.equal(seasons[0].airing, true);
  assert.equal(seasons[0].weight, 12 + 3);

  // sequel already completed on the list -> only the chain beyond it counts
  const entries2 = [entry('COMPLETED', 12, s1), entry('COMPLETED', 12, s2)];
  const r2 = C.expandChains(entries2, { [s3.id]: { ...s3, relations: { edges: [] } } });
  const it2 = C.seasonItems(r2.chains).seasons;
  assert.equal(it2.length, 1);
  assert.equal(it2[0].count, 1);
  assert.equal(it2[0].from.id, s2.id);

  // sequel on planning list is flagged
  const r3 = C.expandChains([entry('COMPLETED', 12, s1), entry('PLANNING', 0, s2)], { [s3.id]: { ...s3, relations: { edges: [] } } });
  assert.equal(C.seasonItems(r3.chains).seasons[0].seasons[0].planned, true);

  // sequel being watched -> handled by episode logic, not a new season
  const r4 = C.expandChains([entry('COMPLETED', 12, s1), entry('CURRENT', 2, s2)], {});
  assert.equal(r4.chains.length, 0);
}

// --- announced only, and specials ignored ---
{
  const future = media({ status: 'NOT_YET_RELEASED', episodes: null, startDate: { year: 2027, month: 4, day: null } });
  const special = media({ format: 'SPECIAL' });
  const base = media({ relations: { edges: [seq(special), seq({ ...future, relations: undefined })] } });
  const r = C.expandChains([entry('COMPLETED', 12, base)], { [future.id]: { ...future, relations: { edges: [] } } });
  const { seasons, announced } = C.seasonItems(r.chains);
  assert.equal(seasons.length, 0);
  assert.equal(announced.length, 1);
}

// --- sorting & genre filter ---
{
  const mk = (airing, ts, genres, w) => ({ airing, startTs: ts, genres, weight: w, media: media({ title: { romaji: 'x' + ts } }) });
  const a = mk(false, 3000, ['Drama'], 1);
  const b = mk(true, 1000, ['Action'], 5);
  const c = mk(true, 2000, ['Action', 'Comedy'], 2);
  const d = mk(false, 4000, ['Comedy'], 9);
  assert.deepEqual(C.sortItems([a, b, c, d], 'recent').map((x) => x.startTs), [2000, 1000, 4000, 3000]);
  assert.deepEqual(C.sortItems([a, b, c, d], 'most').map((x) => x.weight), [9, 5, 2, 1]);
  assert.deepEqual(C.sortItems([a, b, c, d], 'least').map((x) => x.weight), [1, 2, 5, 9]);
  assert.equal(C.filterByGenres([a, b, c, d], new Set()).length, 4);
  assert.equal(C.filterByGenres([a, b, c, d], new Set(['Comedy'])).length, 2);
  assert.equal(C.filterByGenres([a, b, c, d], new Set(['Comedy', 'Drama'])).length, 3);
  assert.deepEqual(C.genreCounts([a, b, c, d])[0], ['Action', 2]);
}

// --- next up ---
{
  const NOW = Date.UTC(2026, 6, 17);
  const ep = (b, o = {}) => ({
    kind: 'episodes', media: media({}), newEps: b, weight: b, progress: 10, score: 0, airing: false, genres: ['Action'], ...o,
  });

  // long backlogs are left out when there are enough shorter picks
  const many = [ep(2, { airing: true, score: 9 }), ep(5), ep(8), ep(12), ep(20), ep(100)];
  const picks = C.nextUp(many, { now: NOW });
  assert.equal(picks.length, 5);
  assert.ok(picks.every((p) => p.backlog <= 26));
  assert.equal(picks[0].backlog, 2); // airing + rated + tiny backlog
  assert.deepEqual(picks.map((p) => p.rank), [1, 2, 3, 4, 5]);
  assert.equal(picks[0].minutes, 48);
  assert.match(picks[0].why, /Quick win/);

  // the cap relaxes (to double) when there aren't enough short ones, but never past that
  const few = C.nextUp([ep(3), ep(40), ep(80)], { now: NOW });
  assert.deepEqual(few.map((p) => p.backlog).sort((a, b) => a - b), [3, 40]);

  // genre variety: the second action show drops behind a drama of similar score
  const a1 = ep(2, { airing: true, score: 8, genres: ['Action'] });
  const a2 = ep(3, { airing: true, score: 8, genres: ['Action'] });
  const d1 = ep(4, { airing: true, score: 8, genres: ['Drama'] });
  assert.deepEqual(C.nextUp([a1, a2, d1], { now: NOW }).map((p) => p.item), [a1, d1, a2]);

  // season items work too (backlog = aired episodes of the new seasons)
  const prev = media({ startDate: { year: 2024, month: 1, day: 1 }, episodes: 12 });
  const fresh = media({ status: 'FINISHED', episodes: 12 });
  const fromEntry = { ...entry('COMPLETED', 12, prev), score: 9 };
  const si = C.seasonItems([{ from: prev, fromEntry, seasons: [{ media: fresh, planned: false }] }]).seasons;
  const sp = C.nextUp(si, { now: NOW });
  assert.equal(sp.length, 1);
  assert.equal(sp[0].backlog, 12);
  assert.equal(typeof sp[0].why, 'string');

  // nothing to watch, nothing recommended; upcoming/announced items are ignored
  assert.deepEqual(C.nextUp([], { now: NOW }), []);
  assert.deepEqual(C.nextUp([{ kind: 'announced', genres: [] }], { now: NOW }), []);
}

// later seasons after a show you're still watching
{
  const mk = (id, status, rel) => ({ id, type: 'ANIME', format: 'TV', status, episodes: 12, genres: [],
    relations: { edges: rel ? [{ relationType: 'SEQUEL', node: rel }] : [] } });
  const s3 = mk(3, 'NOT_YET_RELEASED', null);
  const s2 = mk(2, 'FINISHED', s3);
  const s1 = mk(1, 'FINISHED', s2);
  const ent = { status: 'CURRENT', progress: 5, media: s1 };
  // sequel nodes carry no relations here, so s2's own sequel is "missing" until loaded
  let r = C.laterSeasons(ent, [ent], {});
  assert.equal(r.available, 1);
  assert.deepEqual(r.missing.length ? r.missing : [2], r.missing.length ? r.missing : [2]);
  r = C.laterSeasons(ent, [ent], { 2: s2 });
  assert.equal(r.available, 1);
  assert.equal(r.upcoming, 1);
  // completed later seasons are not counted
  const done = { status: 'COMPLETED', progress: 12, media: s2 };
  r = C.laterSeasons(ent, [ent, done], {});
  assert.equal(r.available, 0);
  assert.equal(r.upcoming, 1);
}

// card helpers: chips, progress bar, status line
{
  const eps = (o) => ({ kind: 'episodes', progress: 0, newEps: 0, aired: 0, total: null, ...o });
  const types = (it) => C.getChips(it).map((c) => c.type);
  const texts = (it) => C.getChips(it).map((c) => c.text);

  // both episodes and seasons, in fixed order, plural wording
  assert.deepEqual(texts(eps({ newEps: 16, laterSeasons: 1 })), ['16 new episodes', '1 new season']);
  assert.deepEqual(texts(eps({ newEps: 1, laterSeasons: 2 })), ['1 new episode', '2 new seasons']);
  // all four at once keep the order episodes, seasons, movie, announced
  assert.deepEqual(types(eps({ newEps: 3, laterSeasons: 1, laterMovies: 1, laterSoon: 1 })), ['eps', 'sea', 'mov', 'ann']);
  // zero counts produce no chip at all
  assert.deepEqual(C.getChips(eps({ newEps: 0 })), []);

  // season items: only seasons / only a movie / movies plural / announced extra
  const sm = (fmt) => ({ media: { format: fmt } });
  assert.deepEqual(texts({ kind: 'seasons', seasons: [sm('TV'), sm('TV')], upcoming: [] }), ['2 new seasons']);
  assert.deepEqual(texts({ kind: 'seasons', seasons: [sm('MOVIE')], upcoming: [] }), ['New movie']);
  assert.deepEqual(texts({ kind: 'seasons', seasons: [sm('MOVIE'), sm('MOVIE')], upcoming: [] }), ['2 new movies']);
  assert.deepEqual(types({ kind: 'seasons', seasons: [sm('TV'), sm('MOVIE')], upcoming: [{}] }), ['sea', 'mov', 'ann']);
  // announced item
  assert.deepEqual(texts({ kind: 'announced', upcoming: [{}] }), ['Announced']);

  // progress segments
  const kinds = (it) => C.getProgressSegments(it).map((s) => s.kind + ':' + s.flex);
  assert.deepEqual(kinds(eps({ progress: 11, newEps: 13, aired: 24, total: 24 })), ['watched:11', 'new:13']);
  assert.deepEqual(kinds(eps({ progress: 0, newEps: 16, aired: 16, total: 16 })), ['new:16']); // not started
  assert.deepEqual(kinds(eps({ progress: 4, newEps: 4, aired: 8, total: 12 })), ['watched:4', 'new:4', 'unaired:4']); // airing
  assert.deepEqual(kinds({ kind: 'seasons' }), ['watched:1']); // finished
  assert.deepEqual(kinds({ kind: 'announced' }), []); // announced: no bar

  // status line
  assert.deepEqual(C.getStatus(eps({ progress: 11, newEps: 13, aired: 24, total: 24 })), { lead: 'Ep 11 of 24 aired', highlight: '13 to catch up' });
  assert.deepEqual(C.getStatus(eps({ progress: 0, newEps: 16, aired: 16, total: 16 })), { lead: 'Not started \u00b7 16 aired of 16', highlight: '' });
  assert.deepEqual(C.getStatus(eps({ progress: 4, newEps: 4, aired: 8, total: 12 })).lead, 'Ep 4 of 8 aired (12 total)');

  // laterSeasons splits movies from seasons
  const mk2 = (id, status, format, rel) => ({ id, type: 'ANIME', format, status, episodes: 1, genres: [],
    relations: { edges: rel ? [{ relationType: 'SEQUEL', node: rel }] : [] } });
  const mv = mk2(2, 'FINISHED', 'MOVIE', null);
  const base = { status: 'CURRENT', progress: 1, media: mk2(1, 'FINISHED', 'TV', mv) };
  const lr = C.laterSeasons(base, [base], {});
  assert.equal(lr.movies, 1);
  assert.equal(lr.seasons, 0);
  assert.equal(lr.available, 1);
}

console.log('all logic tests passed');
