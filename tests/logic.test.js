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
  assert.equal(C.filterByGenres([a, b, c, d], new Set()).length, 4);
  assert.equal(C.filterByGenres([a, b, c, d], new Set(['Comedy'])).length, 2);
  assert.equal(C.filterByGenres([a, b, c, d], new Set(['Comedy', 'Drama'])).length, 3);
  assert.deepEqual(C.genreCounts([a, b, c, d])[0], ['Action', 2]);
}

console.log('all logic tests passed');
