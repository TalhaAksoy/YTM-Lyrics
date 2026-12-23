'use strict';

// Cross-browser API surface: Firefox exposes `browser` (always Promise),
// Chrome MV3 exposes `chrome` with Promise support — pick whichever exists.
const browserAPI = globalThis.browser || globalThis.chrome;

const LRCLIB = 'https://lrclib.net/api';
const LRCCX = 'https://api.lrc.cx/jsonapi';
const FETCH_TIMEOUT_MS = 9000;
// Roomy enough that karaoke matches (sorted first) cannot crowd out the rest.
const SEARCH_LIMIT = 20;

browserAPI.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return false;
  if (msg.type === 'fetchLyrics') {
    fetchLyrics(msg.track)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, error: 'internal' }));
    return true;
  }
  if (msg.type === 'searchLyrics') {
    searchLyrics(msg.track || {})
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, items: [] }));
    return true;
  }
  if (msg.type === 'otherLyrics') {
    otherLyrics(msg.track || {}, msg.rejected || [])
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, error: 'internal' }));
    return true;
  }
  if (msg.type === 'publishLyrics') {
    publishLyrics(msg.record || {})
      .then(sendResponse)
      .catch(e => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'checkLyrics') {
    sendResponse({ same: sameLyrics(msg.a, msg.b) });
    return false;
  }
  // Content scripts cannot fetch chrome-extension:// URLs (styles.css is not
  // web-accessible) — the PiP window gets its stylesheet through us instead.
  if (msg.type === 'pipCss') {
    fetch(browserAPI.runtime.getURL('styles.css'))
      .then(r => {
        if (!r.ok) throw new Error('styles.css ' + r.status);
        return r.text();
      })
      .then(css => sendResponse({ ok: true, css }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  return false;
});

// Returns { ok: true, data } on a completed lookup (data may be null =
// genuinely not found) or { ok: false, error } on a transient failure that
// should not be cached as "no lyrics".
async function fetchLyrics(track) {
  // Providers race. A LRCLIB hit that clearly is this song resolves the moment
  // it lands; a doubtful one waits for lrc.cx and the better match wins.
  const xp = fromLRCCX(track).then(v => ({ v }), e => ({ e }));
  const l = await fromLRCLIB(track).then(v => ({ v }), e => ({ e }));
  if (l.v && l.v.cost <= SURE_COST) return { ok: true, data: toResult(l.v) };
  const x = await xp;
  const hit = l.v && x.v ? (x.v.cost + PROVIDER_MARGIN < l.v.cost ? x.v : l.v) : l.v || x.v;
  if (hit) return { ok: true, data: toResult(hit) };
  const sawError = !!l.e || !!x.e;
  return sawError ? { ok: false, error: 'fetch-failed' } : { ok: true, data: null };
}

// "Not this song": the best match whose words differ from everything the user
// already turned down.
async function otherLyrics(track, rejected) {
  // Turning down the very text YouTube shows overrules it as a reference.
  const reference = track.reference && isRejected(track.reference, rejected) ? '' : track.reference;
  const res = await fetchLyrics({ ...track, reference, rejected });
  if (res.data) return res;

  // Nothing else proves itself. The user asked for alternatives and sees whose
  // song it is, so a same-titled entry by another artist may be offered too.
  const parts = titleParts(track);
  const lead = splitArtists(track.artist)[0] || '';
  const queries = track.artistTrusted === false && parts.length > 1
    ? [{ title: parts[1], artist: parts[0] }, { title: parts[0], artist: parts[1] }]
    : [{ title: bareTitle(track.title, lead), artist: lead }, { title: bareTitle(track.title, lead) }];
  for (const q of queries) {
    const { items } = await searchLyrics(q);
    const hit = items.find(it =>
      titleCost(norm(q.title), norm(it.title), new Set(clean(it.artist).split(' '))) !== null &&
      !isRejected(linesText(it.res), rejected));
    if (hit) {
      const { title, artist, duration } = hit;
      return { ok: true, data: { ...hit.res, match: { title, artist, duration, cost: 99 } } };
    }
  }
  // `native`: YouTube's own text is still a different one worth showing.
  return { ...res, native: !!reference };
}

const isRejected = (text, rejected) =>
  rejected.some(r => clean(r) === clean(text) || sameLyrics(r, text) === true);

async function fromLRCLIB(track) {
  if (!track.title) return null;
  const search = params => fetchJson(`${LRCLIB}/search?${new URLSearchParams(params)}`);
  const found = [];
  const add = list => { if (Array.isArray(list)) found.push(...list); };
  const pick = () => pickBest(found, track, lrclibCandidate);

  if (track.artistTrusted === false) {
    // Upload titles mix artist, song and noise in any order — free-text search
    // finds the song without guessing which part is which.
    const parts = titleParts(track);
    if (parts.length > 1) add(await search({ q: parts.slice(0, 2).join(' ') }));
    else add(await search({ track_name: parts[0], artist_name: splitArtists(channelOf(track) || track.artist)[0] || '' }));
    const hit = pick();
    if (hit) return hit;
    add(await search({ track_name: parts.length > 1 ? track.title : parts[0] }));
    return pick();
  }

  // LRCLIB 400s on empty param values — only send what we actually have,
  // and never let a failed /get skip the broader /search.
  const getParams = new URLSearchParams({ track_name: track.title });
  if (track.artist) getParams.set('artist_name', track.artist);
  if (track.album) getParams.set('album_name', track.album);
  if (track.duration) getParams.set('duration', String(Math.round(track.duration)));
  let getErr = null;
  const exact = await fetchJson(`${LRCLIB}/get?${getParams}`).catch(e => { getErr = e; return null; });
  if (exact && exact.notfound !== true) add([exact]);
  const direct = pick();
  if (direct && direct.cost <= SURE_COST) return direct;

  const params = { track_name: track.title };
  if (track.artist) params.artist_name = track.artist;
  add(await search(params));
  let hit = pick();
  // "A, B" credits rarely match the catalogue's spelling — the lead artist and
  // the undecorated title do.
  const lead = splitArtists(track.artist)[0];
  const bare = bareTitle(track.title, lead);
  if (!hit && lead && (lead !== track.artist || bare !== track.title)) {
    add(await search({ track_name: bare, artist_name: lead }));
    hit = pick();
  }
  if (hit) return hit;
  // /search came back empty but /get failed transiently — surface the error
  // so the caller retries instead of caching a false "not found".
  if (getErr) throw getErr;
  return null;
}

const lrclibCandidate = item => ({
  title: item.trackName,
  artist: item.artistName,
  album: item.albumName,
  duration: item.duration,
  lyrics: lrclibToLyrics(item),
});

const lrccxCandidate = item => ({
  title: item.title,
  artist: item.artist,
  album: item.album,
  duration: item.duration,
  lyrics: lrccxToLyrics(item),
});

function toResult(hit) {
  const { title, artist, duration } = hit.cand;
  return Object.assign({}, hit.cand.lyrics, { match: { title, artist, duration, cost: hit.cost } });
}

function lrclibToLyrics(data) {
  if (!data) return null;
  if (data.instrumental) return { instrumental: true, synced: false, lines: [], source: 'lrclib' };
  if (data.syncedLyrics) {
    const lines = parseLrc(data.syncedLyrics);
    if (lines.length) return { synced: true, lines, source: 'lrclib' };
  }
  if (data.plainLyrics) {
    const lines = data.plainLyrics.split('\n').map(t => ({ text: t.trim() }));
    if (lines.some(l => l.text)) return { synced: false, lines, source: 'lrclib' };
  }
  return null;
}

// lrc.cx aggregates Apple Music catalogue data: entries can carry `lrc_ttml`
// (word-timed TTML) in addition to line-level `lrc`.
async function fromLRCCX(track) {
  if (!track.title) return null;
  const search = params => fetchJson(`${LRCCX}?${new URLSearchParams(params)}`);
  const found = [];
  const add = list => { if (Array.isArray(list)) found.push(...list); };
  const pick = () => pickBest(found, track, lrccxCandidate);

  if (track.artistTrusted === false) {
    const parts = titleParts(track);
    if (parts.length > 1) {
      // "Artist - Title" and "Title - Artist" uploads are equally common.
      const lists = await Promise.all([
        search({ title: parts[1], artist: parts[0] }),
        search({ title: parts[0], artist: parts[1] }),
      ]);
      lists.forEach(add);
      return pick();
    }
    add(await search({ title: parts[0], artist: channelOf(track) || track.artist || '' }));
    const hit = pick();
    if (hit) return hit;
    add(await search({ title: parts[0] }));
    return pick();
  }

  const params = { title: track.title };
  if (track.artist) params.artist = track.artist;
  if (track.album) params.album = track.album;
  add(await search(params));
  return pick();
}

function lrccxToLyrics(item) {
  if (!item) return null;
  // Placeholder of the Chinese catalogues: "instrumental, please enjoy".
  if (/纯音乐，请/.test(item.lrc || '')) return null;
  if (item.lrc_ttml) {
    const lines = parseTtml(item.lrc_ttml);
    if (lines.length) {
      return { synced: true, wordSync: lines.some(l => l.words), lines, source: 'lrccx' };
    }
  }
  if (item.lrc) {
    // These files open with a title line and credits, timed like lyrics.
    const name = clean(item.title);
    const lines = parseLrc(item.lrc).filter((l, i) =>
      !/^(?:(?:lyrics|composed|written|produced|arranged) by|作词|作曲|编曲|制作人|词|曲)\s*[:：]/i.test(l.text) &&
      !(i === 0 && name && / - /.test(l.text) && clean(l.text).includes(name)));
    if (lines.length) return { synced: true, lines, source: 'lrccx' };
  }
  return null;
}

// Manual override search — user-pickable candidates, each carrying a
// ready-to-apply lyrics result. Fixes missed/wrong matches without settings.
async function searchLyrics(track) {
  const items = [];
  const rank = { karaoke: 0, synced: 1, plain: 2 };
  try {
    // LRCLIB 400s on empty params — artist_name only goes in when present.
    const q = new URLSearchParams();
    if (track.title) q.set('track_name', track.title);
    if (track.artist) q.set('artist_name', track.artist);
    if (!track.title) q.set('q', track.artist || '');
    const list = await fetchJson(`${LRCLIB}/search?${q}`);
    if (Array.isArray(list)) {
      for (const item of list) {
        if (!item || (!item.syncedLyrics && !item.plainLyrics)) continue;
        const res = lrclibToLyrics(item);
        if (!res) continue;
        items.push({
          title: item.trackName || '',
          artist: item.artistName || '',
          album: item.albumName || '',
          duration: typeof item.duration === 'number' ? item.duration : 0,
          kind: item.syncedLyrics ? 'synced' : 'plain',
          source: 'LRCLIB',
          res,
        });
      }
    }
  } catch { /* provider down */ }
  try {
    const q = new URLSearchParams({ title: track.title || '' });
    if (track.artist) q.set('artist', track.artist);
    const list = await fetchJson(`${LRCCX}?${q}`);
    if (Array.isArray(list)) {
      for (const item of list) {
        if (!item || (!item.lrc_ttml && !item.lrc)) continue;
        const res = lrccxToLyrics(item);
        if (!res) continue;
        items.push({
          title: item.title || '',
          artist: item.artist || '',
          album: item.album || '',
          duration: typeof item.duration === 'number' ? item.duration : 0,
          kind: res.wordSync ? 'karaoke' : 'synced',
          source: 'lrc.cx',
          res,
        });
      }
    }
  } catch { /* provider down */ }
  items.sort((a, b) => (rank[a.kind] ?? 3) - (rank[b.kind] ?? 3));
  return { ok: true, items: items.slice(0, SEARCH_LIMIT) };
}

// ---- Matching ----
// A wrong song is worse than no lyrics. Every candidate has to prove its title
// and artist; what is left over (duration, version, sync quality) becomes a
// cost, and the cheapest candidate wins.
const SURE_COST = 8; // at or below: no need to hear the other provider out
const PROVIDER_MARGIN = 8; // lrc.cx has to be this much better than LRCLIB

// Words that may be extra on either side without making it a different song.
const TITLE_DECOR = new Set([
  'remaster', 'remastered', 'version', 'versiyon', 'edit', 'mix', 'deluxe', 'radio', 'single',
  'album', 'explicit', 'feat', 'ft', 'with', 'prod', 'by', 'up', 'down', 'official', 'resmi',
  'audio', 'video', 'videosu', 'klip', 'clip', 'music', 'muzik', 'mv', 'lyric', 'lyrics', 'sarki',
  'sozleri', 'sozlu', 'soz', 'sozler', 'visualizer', 'visualiser', 'hd', 'hq', '4k', '8k', 'mono',
  'stereo', 'clean', 'original', 'orijinal', 'digital', 'tiktok', 'bass', 'boosted', 'ost', 'the',
]);
// Same words, different recording: allowed, but timings will not line up.
const TITLE_VERSIONS = new Set([
  'live', 'canli', 'konser', 'unplugged', 'acoustic', 'akustik', 'remix', 'demo', 'cover',
  'karaoke', 'instrumental', 'enstrumantal', 'extended', 'orchestral', 'nightcore', 'sped',
  'speed', 'slowed', 'reverb', 'bootleg', '8d', '16d', 'mixed', 'alternate',
]);
const ARTIST_DECOR = new Set([
  'the', 'band', 'official', 'resmi', 'topic', 'vevo', 'music', 'muzik', 'grubu', 'channel', 'kanali', 'tv',
]);

const clean = s => fold(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const norm = s => clean((s || '').replace(/\(.*?\)|\[.*?\]/g, ' ')) || clean(s);
const glue = s => s.replace(/ /g, '');
const channelOf = track => (track.channel === undefined ? track.artist : track.channel) || '';

function fold(s) {
  // "ı" has no decomposition, so NFD alone leaves KIRMIZI ≠ Kırmızı.
  return (s || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i');
}

// The song name without brackets, " - Remastered 2009" tails or an
// "Artist - " prefix.
function bareTitle(title, artist) {
  const parts = (title || '')
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .split(/\s+[-–—]\s+/)
    .map(p => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return parts.find(p => !sameArtist(p, artist)) || parts[0] || title;
}

function splitArtists(artist) {
  return (artist || '')
    .split(/\s*[,;/&、・]\s*|\s+(?:feat\.?|ft\.?|featuring|vs\.?|x|ve|and|with)\s+/i)
    .map(a => a.trim())
    .filter(Boolean);
}

// Dash/pipe-separated pieces of an upload title, without packaging words.
function titleParts(track) {
  const raw = track.rawTitle || track.title;
  const parts = raw
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .split(/\s+[-–—]\s+|\s*[|｜]\s*/)
    // Catalogue titles rarely carry the guest: "Starboy ft. Daft Punk".
    .map(p => p.replace(/(\S)\s+(?:feat\.?|ft\.?|featuring)\s.*$/i, '$1'))
    .map(p => p.split(/\s+/).filter(w => {
      const t = clean(w);
      return t && !(TITLE_DECOR.has(t) && !['the', 'up', 'down', 'by', 'with'].includes(t));
    }).join(' '))
    .filter(Boolean);
  return parts.length ? parts : [track.title];
}

function dice(a, b) {
  const grams = s => {
    const set = new Set();
    for (let i = 0; i + 1 < s.length; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const x = grams(a);
  const y = grams(b);
  let n = 0;
  for (const g of x) if (y.has(g)) n++;
  return x.size + y.size ? (2 * n) / (x.size + y.size) : 0;
}

// 0 = same title, higher = weaker, null = a different song. `explained` holds
// words that may be left over because they name the artist.
function titleCost(want, got, explained) {
  if (!want || !got) return null;
  if (glue(want) === glue(got)) return 0;
  const a = want.split(' ');
  const b = got.split(' ');
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const extraOk = t => TITLE_DECOR.has(t) || TITLE_VERSIONS.has(t) || explained.has(t) || /^(19|20)\d\d$/.test(t);
  // An entry named after the artist would otherwise fit all of their songs.
  if (short.every(t => long.includes(t)) && !short.every(t => TITLE_DECOR.has(t) || explained.has(t))) {
    // "Yellow" vs "Yellow Submarine": unexplained words mean another song.
    if (long.every(t => short.includes(t) || extraOk(t))) return 2;
    return null;
  }
  return glue(want).length >= 8 && dice(glue(want), glue(got)) >= 0.86 ? 6 : null;
}

function sameArtist(a, b) {
  const x = clean(a);
  const y = clean(b);
  if (!x || !y) return false;
  const strip = s => s.split(' ').filter(t => !ARTIST_DECOR.has(t)).join('').replace(/(vevo|official)$/, '') || glue(s);
  const gx = strip(x);
  const gy = strip(y);
  return gx === gy || (Math.min(gx.length, gy.length) >= 6 && dice(gx, gy) >= 0.86);
}

const anyArtist = (a, b) =>
  sameArtist(a, b) || splitArtists(a).some(x => splitArtists(b).some(y => sameArtist(x, y)));

// Is the artist named in the upload title, apart from the song name itself?
// "CARTEL" alone does not vouch for the band Cartel and their song "Cartel".
function namedIn(artist, text, song) {
  const hay = ` ${clean(text)} `.replace(` ${song} `, ' | ');
  return [artist, ...splitArtists(artist)].some(a => {
    const n = clean(a);
    return n.length >= 3 && hay.includes(` ${n} `);
  });
}

const versionsOf = s => new Set(clean(s).split(' ').filter(t => TITLE_VERSIONS.has(t)));

// { cost, sureArtist } or null when the candidate is not this song.
function judge(cand, track) {
  const untrusted = track.artistTrusted === false;
  const raw = track.rawTitle || track.title;
  const channel = channelOf(track);
  const gotTitle = norm(cand.title);

  let sureArtist = !track.artist || anyArtist(track.artist, cand.artist);
  if (!sureArtist && untrusted) sureArtist = anyArtist(channel, cand.artist) || namedIn(cand.artist, raw, gotTitle);

  const explained = new Set(clean(`${cand.artist} ${sureArtist ? track.artist : ''}`).split(' '));
  const costs = [titleCost(norm(track.title), gotTitle, explained)];
  if (untrusted) {
    for (const t of clean(channel).split(' ')) explained.add(t);
    costs.push(titleCost(norm(raw), gotTitle, explained));
    // A piece on its own only counts once the artist is accounted for.
    if (sureArtist) {
      const parts = titleParts(track);
      const songs = parts.filter(p => !anyArtist(p, cand.artist));
      for (const p of songs.length ? songs : parts) costs.push(titleCost(norm(p), gotTitle, explained));
    }
  } else {
    costs.push(titleCost(norm(bareTitle(track.title, track.artist)), norm(bareTitle(cand.title, cand.artist)), explained));
  }
  const valid = costs.filter(c => c !== null);
  if (!valid.length) return null;
  let cost = Math.min(...valid);

  const diff = track.duration && typeof cand.duration === 'number' && cand.duration > 0
    ? Math.abs(cand.duration - track.duration)
    : null;
  if (!sureArtist) {
    // Nobody vouches for the artist: same title and same length is the least
    // it takes. pickBest() still wants the candidates to agree on the words.
    if (cost > 0 || diff === null || diff > 2) return null;
    // A known artist that differs is a different artist, unless it is only
    // written in another script (米津玄師 / Kenshi Yonezu).
    if (!untrusted && !scriptsDiffer(track.artist, cand.artist)) return null;
    cost += 25;
  }
  // Music videos carry intros and outros the catalogue entry does not have.
  if (diff === null) cost += 5;
  else if (diff > 2) cost += untrusted ? Math.min(diff, 40) * 0.5 : Math.min(diff, 60);

  const want = versionsOf(raw);
  const got = versionsOf(cand.title);
  for (const v of new Set([...want, ...got])) if (want.has(v) !== got.has(v)) cost += 12;

  const lines = cand.lyrics.lines;
  const lastTime = lines.length ? lines[lines.length - 1].time : null;
  if (track.duration && lastTime > track.duration + 8) cost += 15;
  if (track.album && clean(track.album) === clean(cand.album)) cost -= 1;
  return { cost, sureArtist };
}

function pickBest(list, track, toCandidate) {
  const hits = [];
  for (const item of list) {
    if (!item) continue;
    const cand = toCandidate(item);
    if (!cand.lyrics) continue;
    // YouTube's own lyrics for this exact video, when known, settle it.
    if (track.rejected && isRejected(linesText(cand.lyrics), track.rejected)) continue;
    const same = track.reference && !cand.lyrics.instrumental ? sameLyrics(track.reference, linesText(cand.lyrics)) : null;
    if (same === false) continue;
    let j = judge(cand, track);
    if (!j && same) j = { cost: 10, sureArtist: true };
    if (!j) continue;
    const { lyrics } = cand;
    const quality = lyrics.wordSync ? -8 : lyrics.synced || lyrics.instrumental ? 0 : 20;
    hits.push({ cand, cost: j.cost, sureArtist: j.sureArtist, rank: j.cost + quality });
  }
  hits.sort((a, b) => a.rank - b.rank);
  if (!hits.length || hits.some(h => h.sureArtist)) return hits[0] || null;
  return pickByConsensus(hits);
}

// Only title and length match, so different songs may be in here. Accept the
// lyrics most entries carry; when they are split, or a lone entry has a title
// too generic to mean anything, do not guess.
function pickByConsensus(hits) {
  const groups = [];
  for (const h of hits) {
    const text = linesText(h.cand.lyrics);
    const g = groups.find(x => x.text === text || sameLyrics(x.text, text));
    if (g) g.hits.push(h);
    else groups.push({ text, hits: [h] });
  }
  groups.sort((a, b) => b.hits.length - a.hits.length);
  const { hits: top } = groups[0];
  if (top.length < hits.length * 0.75) return null;
  if (top.length < 3 && glue(norm(top[0].cand.title)).length < 8) return null;
  return top[0];
}

const linesText = lyrics => lyrics.lines.map(l => l.text).join('\n');

function scriptsDiffer(a, b) {
  const latin = s => (s.match(/\p{Script=Latin}/gu) || []).length / ((s.match(/\p{L}/gu) || []).length || 1);
  return Math.abs(latin(a) - latin(b)) > 0.3;
}

// Do two lyric texts belong to the same song? null = cannot tell (too short,
// or written in different scripts, e.g. a romanisation).
function sameLyrics(a, b) {
  const grams = s => {
    const w = clean(s).split(' ');
    const set = new Set();
    for (let i = 0; i + 1 < w.length; i++) set.add(w[i] + ' ' + w[i + 1]);
    return set;
  };
  const x = grams(a);
  const y = grams(b);
  if (Math.min(x.size, y.size) < 15 || scriptsDiffer(a, b)) return null;
  let n = 0;
  for (const g of x) if (y.has(g)) n++;
  const share = n / Math.min(x.size, y.size);
  return share >= 0.35 ? true : share < 0.12 ? false : null;
}

// Answers are reused for a few minutes: stepping through "wrong lyrics" asks
// the same questions again, and LRCLIB only allows about one request a second.
const answers = new Map(); // url -> {at, json}
const ANSWER_TTL_MS = 5 * 60e3;

async function fetchJson(url) {
  const known = answers.get(url);
  if (known && Date.now() - known.at < ANSWER_TTL_MS) return known.json;
  const json = await requestJson(url, true);
  answers.delete(url);
  answers.set(url, { at: Date.now(), json });
  if (answers.size > 40) answers.delete(answers.keys().next().value);
  return json;
}

async function requestJson(url, mayRetry) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (res.status === 404) return null;
    if (res.status === 429 && mayRetry) {
      const wait = Number(res.headers.get('retry-after')) || 1;
      if (wait <= 3) {
        await new Promise(r => setTimeout(r, wait * 1000 + 200));
        return await requestJson(url, false);
      }
    }
    if (!res.ok) throw new Error(`http ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// ---- Publishing to LRCLIB ----
// Anonymous, but every upload has to carry the answer to a proof-of-work
// challenge: a nonce whose SHA-256 together with the prefix is below a target.
async function publishLyrics(record) {
  const post = async (path, headers, body) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      return await fetch(`${LRCLIB}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: body && JSON.stringify(body),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };
  const res = await post('request-challenge', {});
  if (!res.ok) throw new Error(`http ${res.status}`);
  const { prefix, target } = await res.json();
  const nonce = await solveChallenge(prefix, target);
  const { trackName, artistName, albumName, duration, plainLyrics, syncedLyrics } = record;
  const done = await post('publish', { 'X-Publish-Token': `${prefix}:${nonce}` },
    { trackName, artistName, albumName, duration, plainLyrics, syncedLyrics });
  if (done.status === 201 || done.ok) return { ok: true };
  const err = await done.json().catch(() => null);
  throw new Error((err && err.message) || `http ${done.status}`);
}

const SHA_K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const SHA_H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

// SHA-256 of one 64-byte block given as big-endian words; result lands in `out`.
// crypto.subtle is asynchronous per call, which is far too slow for millions.
function sha256Block(w, out) {
  for (let i = 16; i < 64; i++) {
    const x = w[i - 15];
    const y = w[i - 2];
    const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
    const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
  }
  let a = SHA_H[0] | 0, b = SHA_H[1] | 0, c = SHA_H[2] | 0, d = SHA_H[3] | 0;
  let e = SHA_H[4] | 0, f = SHA_H[5] | 0, g = SHA_H[6] | 0, h = SHA_H[7] | 0;
  for (let i = 0; i < 64; i++) {
    const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (h + s1 + ((e & f) ^ (~e & g)) + SHA_K[i] + w[i]) | 0;
    const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0;
    d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  out[0] = a + SHA_H[0]; out[1] = b + SHA_H[1]; out[2] = c + SHA_H[2]; out[3] = d + SHA_H[3];
  out[4] = e + SHA_H[4]; out[5] = f + SHA_H[5]; out[6] = g + SHA_H[6]; out[7] = h + SHA_H[7];
}

async function solveChallenge(prefix, targetHex) {
  const target = new Uint32Array((targetHex.match(/.{8}/g) || []).map(h => parseInt(h, 16)));
  // One block holds 55 bytes of message: prefix plus up to 12 nonce digits.
  if (target.length !== 8 || !/^[\x20-\x7e]{1,43}$/.test(prefix)) throw new Error('unknown challenge format');
  const w = new Int32Array(64);
  const out = new Uint32Array(8);
  const putByte = (i, v) => { w[i >> 2] |= v << (24 - (i & 3) * 8); };
  const deadline = Date.now() + 270e3; // a challenge expires after 5 minutes
  let pause = Date.now() + 40;
  let ping = 0;
  for (let nonce = 0; ; nonce++) {
    const digits = String(nonce);
    const len = prefix.length + digits.length;
    w.fill(0, 0, 16);
    for (let i = 0; i < prefix.length; i++) putByte(i, prefix.charCodeAt(i));
    for (let i = 0; i < digits.length; i++) putByte(prefix.length + i, digits.charCodeAt(i));
    putByte(len, 0x80);
    w[15] = len * 8;
    sha256Block(w, out);
    let i = 0;
    while (i < 8 && out[i] === target[i]) i++;
    if (i === 8 || out[i] < target[i]) return digits;
    if ((nonce & 1023) === 0 && Date.now() > pause) {
      if (Date.now() > deadline) throw new Error('challenge timed out');
      // Let lyric lookups through, and keep the browser from putting the
      // background page to sleep halfway.
      if (Date.now() - ping > 5000) {
        ping = Date.now();
        browserAPI.runtime.getPlatformInfo().catch(() => {});
      }
      await new Promise(r => setTimeout(r, 0));
      pause = Date.now() + 40;
    }
  }
}

function parseLrc(lrc) {
  const tagRe = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const wordRe = /<\d{1,2}:\d{1,2}[.:]\d{1,3}>/g;
  const out = [];
  for (const raw of lrc.split('\n')) {
    const matches = [...raw.matchAll(tagRe)];
    if (!matches.length) continue;
    const text = raw.replace(tagRe, '').replace(wordRe, '').trim();
    for (const m of matches) {
      const frac = m[3] ? parseInt(m[3].padEnd(3, '0'), 10) / 1000 : 0;
      out.push({ time: Number(m[1]) * 60 + Number(m[2]) + frac, text });
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

// Apple Music TTML: <p begin end> lines containing leaf <span begin end>word</span>
// tokens. Background-vocal lines carry ttm:agent="v2" on the <p>. No DOMParser
// in service workers, so this walks the markup with regexes; the format is
// machine-generated and regular enough for that.
function parseTtml(ttml) {
  const lines = [];
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
  const leafSpanRe = /<span\b([^>]*)>([^<]*)<\/span>/g;
  const attr = (s, name) => {
    const m = s.match(new RegExp(`${name}="([^"]*)"`));
    return m ? m[1] : '';
  };
  const unescape = s =>
    s
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&amp;/g, '&');

  for (const pm of ttml.matchAll(pRe)) {
    const attrs = pm[1];
    const inner = pm[2];
    const lineBegin = ttmlTime(attr(attrs, 'begin'));
    const lineEnd = ttmlTime(attr(attrs, 'end'));
    if (lineBegin == null) continue;

    const words = [];
    let text = '';
    let last = 0;
    for (const sm of inner.matchAll(leafSpanRe)) {
      const wBegin = ttmlTime(attr(sm[1], 'begin'));
      const wEnd = ttmlTime(attr(sm[1], 'end'));
      const between = unescape(inner.slice(last, sm.index)).replace(/<[^>]*>/g, '');
      text += between;
      const wText = unescape(sm[2]);
      text += wText;
      last = sm.index + sm[0].length;
      if (wBegin != null && wText.trim()) {
        words.push({ time: wBegin, end: wEnd, text: wText });
      }
    }
    text += unescape(inner.slice(last)).replace(/<[^>]*>/g, '');
    text = text.replace(/\s+/g, ' ').trim();
    if (!text) continue;

    const line = { time: lineBegin, end: lineEnd, text };
    if (words.length > 1) line.words = words;
    if (attr(attrs, 'ttm:agent') === 'v2') line.bg = true;
    lines.push(line);
  }

  lines.sort((a, b) => a.time - b.time);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].end == null) lines[i].end = i + 1 < lines.length ? lines[i + 1].time : lines[i].time + 4;
  }
  return lines;
}

function ttmlTime(s) {
  if (!s) return null;
  const parts = s.split(':');
  const sec = parseFloat(parts[parts.length - 1]);
  if (!isFinite(sec)) return null;
  let t = sec;
  if (parts.length > 1) t += Number(parts[parts.length - 2]) * 60;
  if (parts.length > 2) t += Number(parts[parts.length - 3]) * 3600;
  return t;
}
