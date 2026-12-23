(() => {
  'use strict';

  // Cross-browser API surface: Firefox exposes `browser` (always Promise),
  // Chrome MV3 exposes `chrome` with Promise support — pick whichever exists.
  const browserAPI = globalThis.browser || globalThis.chrome;

  document.documentElement.dataset.ytmlPlus = 'loaded';
  const ROOT_ID = 'ytml-plus-root';
  const HOST_CLASS = 'ytml-plus-host';
  const POLL_MS = 800;
  const IS_YTM = location.hostname === 'music.youtube.com';
  const IS_YT = location.hostname === 'www.youtube.com';

  const STORE_LYRICS = 'ytmlCacheV5'; // {key: {data, ts, sig, manual}} — bumped: v4 may hold wrong-song matches
  const STORE_OFFSETS = 'ytmlOffsets'; // {key: seconds}
  const STORE_NOSYNC = 'ytmlNosync'; // {key: true} — per-song "show lyrics statically"
  const STORE_PREFS = 'ytmlPrefs'; // see `prefs`
  const STORE_OWN = 'ytmlOwn'; // {key: {data, ts, off}} — lyrics the user synced; never expire
  const STORE_CAP = 250;
  const TTL_LYRICS = 30 * 24 * 3600e3;
  const TTL_NONE = 3 * 24 * 3600e3;
  const MAX_FETCH_RETRIES = 4;
  const MAX_REQUERIES = 2; // repeat lookups per song when better metadata shows up
  const META_WAIT_MS = 1200; // how long a lookup waits for YouTube's own track metadata
  const AUTOOPEN_ONCE = true;
  const PREFETCH_AFTER_MS = 5000; // skipping through the queue should not look every song up
  const NUDGE_S = 0.5;
  const WAIT_MIN_S = 5; // shortest instrumental break worth counting down
  const SIZE_MIN = 60;
  const SIZE_MAX = 200;

  const LYRICS_LABELS = [
    'lyrics', 'şarkı sözleri', 'sarki sozleri', 'sözler', 'letras', 'letra',
    'paroles', 'testo', 'liedtext', 'текст', '歌詞', '가사', 'lirik',
    'songtekst', 'lời bài hát', 'dalszöveg', 'teksti', 'stihovi',
  ];

  const SEL = {
    page: ['ytmusic-player-page'],
    title: ['ytmusic-player-bar .title', 'ytmusic-player-bar yt-formatted-string.title'],
    byline: ['ytmusic-player-bar .byline', 'ytmusic-player-bar .subtitle'],
    timeInfo: ['ytmusic-player-bar .time-info', 'ytmusic-player-bar span.time-info'],
    tabs: 'tp-yt-paper-tabs',
    tab: 'tp-yt-paper-tab, [role="tab"]',
    shelf: 'ytmusic-description-shelf-renderer',
    panel: 'ytmusic-tab-renderer',
  };

  let panel = null;
  let root = null;
  let trackKey = null;
  let appliedKey = null;
  let dead = false;
  let scheduled = false; // hoisted — sniffed/schedule run during init (replay)
  let lyrics = null;
  let lineEls = [];
  let activeIdx = -1;
  let suppressUntil = 0;
  let jumpBtn = null;
  let fsBtn = null;
  let syncChip = null;
  let toastEl = null;
  let fsWrap = null;
  let fsStage = null;
  let fsBarEl = null;
  let fsArtEl = null;
  let fsTitleEl = null;
  let fsArtistEl = null;
  let fsAlbumEl = null;
  let fsPlayEl = null;
  let fsFillEl = null;
  let fsCurEl = null;
  let fsDurEl = null;
  let fsPaused = null;
  let ytPanelEl = null; // youtube.com: floating card on document.body
  let ytCtrlBtn = null; // youtube.com: .ytp-right-controls toggle button
  let ytCardHidden = false; // session toggle from the in-player button
  const ytDismissed = new Set(); // videoId keys hidden via the card's × button
  const ytForced = new Set(); // videoId keys force-opened on non-music videos
  let ytProbeKey = null; // last track.key we asked the sniffer to probe for segMap
  let wantLineAnim = false; // arm the line-stagger animation only per track
  let animTimer = null;
  let moreBtn = null; // opens the "more actions" menu
  let menuEl = null;
  let tapEl = null; // tap-to-sync editor overlay
  let tap = null; // its state, see openTap()
  let waits = []; // instrumental breaks of the rendered lyrics: {el, row, from, to}
  let curWait = null;
  let trRun = 0; // bumped to abandon a translation in progress
  let barEl = null; // header row hosting find/pip/fullscreen (+ YT close)
  let ytCloseBtn = null; // youtube.com card's × button
  let searchBtn = null; // manual lyrics search toggle
  let findEl = null; // search overlay
  let findKey = null; // track key the search dialog was opened for
  let findDur = 0; // duration captured with it — curDur moves on transitions
  let findTitle = null;
  let findArtist = null;
  let findList = null;
  let pipBtn = null;
  let nsyncBtn = null; // per-song sync on/off toggle
  let pipWin = null; // Document-PiP window while lyrics float
  let pipOpening = false; // re-entrancy guard for togglePip's await path
  let pipPh = null; // placeholder shown in the panel while PiP is open
  let pipCss = null; // cached styles.css text for the PiP document
  let curTitle = '';
  let curArtist = '';
  let curDur = 0;
  let toastTimer = null;
  let jumpRaf = false;
  let fullscreen = false;
  let cursorTimer = null;
  let currentOffset = 0;
  let trackChangedAt = 0; // last track-key transition, for stale-time detection
  let lastVideoTime = -1; // last observed video.currentTime
  let lastTimeChange = 0; // when currentTime last advanced
  const cache = new Map(); // key -> lyrics obj | 'none' | 'pending'
  const fetchRetries = new Map(); // key -> count
  const retryAfter = new Map(); // key -> timestamp
  const inflight = new Set(); // keys with a storage/provider lookup running
  const settled = new Set(); // keys whose lookup finished (or that the user picked by hand)
  const askedSig = new Map(); // key -> metadata signature the settled result was queried with
  const requeries = new Map(); // key -> count
  const manual = new Set(); // keys whose lyrics the user picked by hand
  const checked = new Set(); // keys whose match was compared with YouTube's own lyrics
  const offsets = new Map(); // key -> seconds
  const nosync = new Set(); // track.key set — synced lyrics rendered as static text
  const own = new Map(); // key -> {data, ts, off} — see STORE_OWN
  const rejects = new Map(); // key -> results the user turned down
  const drafts = new Map(); // key -> {text, lines, stamps} of an unfinished sync
  const prefetched = new Set(); // videoIds looked up ahead of time
  const missed = new Map(); // key -> metadata signature the providers had nothing for
  const trCache = new Map(); // `${language}\n${line}` -> translation
  const translators = new Map(); // `${from}>${to}` -> Promise<Translator>, shared while it downloads
  const prefs = {
    fill: false, autoOpen: true, yt: true,
    sizePanel: 100, sizeFs: 100, sizePip: 100, // text size in percent, per view
    translate: '', // target language code, '' = off
  };
  let playerSnap = null; // latest MAIN-world player snapshot (videoId/title/artist/duration)
  let currentMeta = null; // sniffed Innertube metadata for the playing videoId
  let lastResult = null; // last applied lyrics result (pre-segmap transform)
  let segMapApplied = false;
  const sniffedMeta = new Map(); // videoId -> meta (title/artist/album/isVideo/segMap/counterpartId/art)
  const sniffedLyrics = new Map(); // videoId -> {text, source}
  const autoOpened = new Set();
  const userNavigated = new Set();
  let storageMiss = new Set(); // keys known absent in storage

  // Debug flag must be reachable from the ISOLATED world — window.* set in the
  // DevTools console lives in the MAIN world and never crosses the boundary.
  // localStorage is shared, so `localStorage.ytmlDebug='1'` is the switch.
  const dbg = (...a) => {
    try {
      if (window.__ytmlDebug || localStorage.getItem('ytmlDebug') === '1') console.log('[ytml+]', ...a);
    } catch { /* noop */ }
  };
  const dbgSeen = new Set();
  const dbgOnce = (tag, ...a) => {
    if (dbgSeen.has(tag)) return;
    dbgSeen.add(tag);
    dbg(...a);
  };

  // ---- MAIN-world bridges (player-bridge.js + sniffer.js) ----
  // CustomEvents on `document` cross the MAIN/ISOLATED boundary. Everything
  // they provide is additive: without them the extension keeps working off
  // DOM/mediaSession fallbacks. Details travel as JSON strings: Firefox blocks
  // page scripts from reading objects created in this isolated world.
  const eventDetail = e => {
    try {
      return JSON.parse(e.detail);
    } catch {
      return null;
    }
  };

  document.addEventListener('ytml-player-snapshot', e => {
    const d = eventDetail(e);
    if (d && d.videoId) {
      // Detect the track change on the first bridge frame, not the next poll.
      // Skip while an ad is showing — getVideoData() can return the ad
      // creative's id, and clearing lyrics for it leaves a stale status up
      // for the whole break (the tick loop already freezes on ads anyway).
      if (playerSnap && playerSnap.videoId !== d.videoId && !d.ad) {
        // update() is debounced — clear the previous song's lines right now
        // rather than letting them sit under the new song's clock.
        trackChangedAt = performance.now(); // earliest, most accurate marker
        if (appliedKey && appliedKey !== `v:${d.videoId}`) {
          appliedKey = null;
          lyrics = null;
          lineEls = [];
          renderStatus('Loading lyrics…');
        }
        schedule();
      }
      const moved = playerSnap && playerSnap.videoId !== d.videoId && !d.ad;
      playerSnap = d;
      // Looked up ahead of time: no reason to wait for the debounce.
      const ready = cache.get(`v:${d.videoId}`);
      if (moved && ready && ready !== 'pending') setTimeout(update, 0);
    }
  });

  document.addEventListener('ytml-sniffed', e => {
    const d = eventDetail(e);
    if (!d) return;
    try {
    if (d.type === 'meta' && d.meta && d.meta.id) {
      sniffedMeta.set(d.meta.id, d.meta);
      if (playerSnap && playerSnap.videoId === d.meta.id) {
        currentMeta = d.meta;
        // segMap may arrive after lyrics rendered — re-apply with corrected
        // times, but only if the applied result AND the live track key both
        // belong to this video (trackKey lags the snap across transitions).
        if (trackKey === `v:${d.meta.id}` && appliedKey === trackKey && !segMapApplied && lastResult && lastResult.synced && lastResult.source !== 'user' && d.meta.isVideo && d.meta.segMap && d.meta.segMap.length) {
          applyResult(lastResult);
        }
      }
      schedule();
    } else if (d.type === 'lyrics' && d.videoId) {
      sniffedLyrics.set(d.videoId, { text: d.text, source: d.source });
      // Native lyrics can land while providers are still fetching (or after
      // they missed) — show them now; a provider result upgrades on arrival.
      // Key by the video they were sniffed FOR, not trackKey: right after
      // auto-advance trackKey still holds the previous song until update()
      // runs, and storing under it would poison that song's cache (and its
      // persisted storage entry) with the next song's lyrics.
      if (d.text && playerSnap && playerSnap.videoId === d.videoId && trackKey) {
        const lyrKey = `v:${d.videoId}`;
        const cur = cache.get(lyrKey);
        if (cur === 'none' || cur === 'pending' || cur === undefined) {
          const ytm = ytmLyricsResult(d.text, d.source);
          if (ytm) {
            cache.set(lyrKey, ytm);
            // Interim until the providers have answered — persisting it now
            // would pin the plain text for the whole cache TTL.
            if (cur === 'none') persistLyrics(lyrKey, ytm);
            if (lyrKey === trackKey) appliedKey = null;
          }
        }
        checkAgainstNative(d.videoId);
      }
      schedule();
    } else if (d.type === 'probe') {
      dbg('yt: probe', d);
    }
    } catch (err) {
      dbg('sniffed handler error', err);
    }
  });
  // Sniffer runs at document_start, before us — ask it to replay its captures.
  try {
    document.dispatchEvent(new Event('ytml-sniff-replay'));
  } catch { /* noop */ }

  function bridgeCmd(op, t) {
    try {
      document.dispatchEvent(new CustomEvent('ytml-cmd', { detail: JSON.stringify({ op, t }) }));
      return true;
    } catch {
      return false;
    }
  }

  function seekTo(t) {
    if (playerSnap) bridgeCmd('seek', t);
    else {
      const v = getVideo();
      if (v) v.currentTime = t;
    }
  }

  // segmentMap maps the counterpart (song) timeline onto the playing video's
  // timeline: intro/outro/cut differences between a music video and its audio
  // track. Outside mapped regions we extrapolate the nearest segment's offset.
  function songToVideo(t, segs) {
    let best = null;
    let bestGap = Infinity;
    for (const s of segs) {
      if (t >= s.c && t < s.c + s.d) return s.p + (t - s.c);
      const gap = t < s.c ? s.c - t : t - (s.c + s.d);
      if (gap < bestGap) {
        bestGap = gap;
        best = s;
      }
    }
    return best ? t + (best.p - best.c) : t;
  }

  function applySegMap(res, segs) {
    const mapT = t => (typeof t === 'number' ? songToVideo(t, segs) : t);
    return Object.assign({}, res, {
      lines: res.lines.map(l => ({
        ...l,
        time: mapT(l.time),
        end: l.end == null ? l.end : mapT(l.end),
        words: l.words ? l.words.map(w => ({ ...w, time: mapT(w.time), end: w.end == null ? w.end : mapT(w.end) })) : l.words,
      })),
    });
  }

  function ytmLyricsResult(text, source) {
    if (!text) return null;
    const lines = text.split('\n').map(s => ({ text: s.trim() })).filter(l => l.text);
    if (lines.length < 2) return null;
    return { synced: false, lines, source: 'ytm', attribution: source || 'Source: YouTube Music' };
  }

  function firstSel(list, within = document) {
    for (const s of list) {
      const el = within.querySelector(s);
      if (el) return el;
    }
    return null;
  }

  function getVideo() {
    const vids = [...document.querySelectorAll('video')];
    // During a gapless swap more than one media element can exist; the one
    // whose clock tracks the bridge's logical position is the live one. A
    // frozen ended element keeps winning `duration > 0` checks otherwise.
    if (vids.length > 1 && playerSnap && isFinite(playerSnap.currentTime) && isFinite(playerSnap.t)) {
      const expected = playerSnap.currentTime + (playerSnap.playing ? (Date.now() - playerSnap.t) / 1000 : 0);
      vids.sort((a, b) => Math.abs((a.currentTime || 0) - expected) - Math.abs((b.currentTime || 0) - expected));
      return vids[0];
    }
    const preferred =
      document.querySelector('video.html5-main-video') ||
      document.querySelector('ytmusic-player video') ||
      document.querySelector('#movie_player video');
    if (preferred && preferred.duration > 0) return preferred;
    for (const v of vids) if (v.duration > 0) return v;
    return preferred || vids[0] || null;
  }

  function parseTime(s) {
    const p = s.split(':').map(Number);
    return p.some(isNaN) ? 0 : p.reduce((a, b) => a * 60 + b, 0);
  }

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }

  function artworkUrl() {
    // Sniffed counterpart art is the square album cover — for a playing video
    // it's preferable to the video's own 16:9 frame.
    let url = '';
    if (currentMeta) {
      const cp = currentMeta.isVideo && currentMeta.counterpartId ? sniffedMeta.get(currentMeta.counterpartId) : null;
      url = (cp && cp.art) || currentMeta.art || '';
    }
    if (!url) {
      const md = navigator.mediaSession && navigator.mediaSession.metadata;
      url = md && md.artwork && md.artwork.length ? md.artwork[md.artwork.length - 1].src : '';
    }
    if (!url) {
      const thumb = document.querySelector('ytmusic-player-bar img');
      url = thumb ? thumb.src : '';
    }
    if (!url && IS_YT && playerSnap && playerSnap.videoId) {
      url = `https://i.ytimg.com/vi/${playerSnap.videoId}/hqdefault.jpg`;
    }
    return url.replace(/=w\d+-h\d+/, '=w600-h600');
  }

  function clickYtmButton(candidates) {
    for (const s of candidates) {
      const b = document.querySelector(s);
      if (b) {
        b.click();
        return true;
      }
    }
    return false;
  }

  // youtube.com: "Artist - Title (Official Video)" patterns + "- Topic"
  // channels. Music-section rows from the sniffer win when present.
  function parseYtTitle(vt, author) {
    const isTopic = /-\s*Topic$/i.test(author || '');
    const chanArtist = (author || '').replace(/\s+-\s+Topic$/i, '').replace(/VEVO$/i, '').trim();
    const s = (vt || '')
      .replace(/[([][^\])]*(official|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|8k|remaster(?:ed)?|explicit|clean|mono|stereo|m\/?v|prod\.?|feat\.?|ft\.?|featuring)[^\])]*[\])]/gi, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    // bare "prod. X" / "feat. X" tails also pollute YouTube titles
    const clean = t => (t || '')
      .replace(/\s+(prod\.?|produced by|prod by)\b.*$/i, '')
      .replace(/\s+(feat\.?|ft\.?|featuring)\b.*$/i, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    const parts = s.split(/\s+[-–—]\s+/).filter(Boolean);
    // "- Topic" channels are authoritative for the artist; the title may put
    // the artist on either side of the dash, so drop that part wherever it is.
    if (isTopic && chanArtist) {
      const rest = parts.filter(p => p.toLowerCase() !== chanArtist.toLowerCase());
      return { title: clean(rest.join(' - ')) || s || (vt || ''), artist: chanArtist };
    }
    if (parts.length >= 2 && parts[0] && parts.slice(1).join('').trim()) {
      return { title: clean(parts.slice(1).join(' - ')) || parts.slice(1).join(' - ').trim(), artist: parts[0].trim() };
    }
    return { title: clean(s) || (vt || ''), artist: chanArtist };
  }

  // Same normalization the providers' matchers use — the metadata signature a
  // 'none' was queried with, so a later-better-resolved track can re-query.
  function normText(s) {
    return (s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/\(.*?\)|\[.*?\]/g, ' ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  }
  // Did `now` resolve better than what the result was asked with? A verified
  // artist never gets replaced by a guessed one.
  const sigImproved = (asked, now) =>
    !!asked && asked !== now && !(asked.endsWith('|1') && !now.endsWith('|1'));
  const trackSig = t => `${normText(t.title)}|${normText(t.artist)}|${t.artistTrusted ? 1 : 0}`;

  function getTrack() {
    if (IS_YT) {
      const snap = playerSnap;
      if (!snap || !snap.videoId) return null;
      const meta = sniffedMeta.get(snap.videoId);
      const music = meta && meta.music;
      const parsed = parseYtTitle(snap.title, snap.artist);
      // A song entry (square artwork) in the queue metadata is catalogue data.
      const song = meta && meta.title && meta.artist && !meta.isVideo ? meta : null;
      const title = (music && music.song) || (song && song.title) || parsed.title;
      let artist = (music && music.artist) || (song && song.artist) || parsed.artist;
      if (!title) return null;
      const isMusic =
        !!(music && (music.song || music.artist)) ||
        snap.category === 'Music' ||
        (meta && meta.ytCategory === 'Music') ||
        String(snap.mvType || (meta && meta.mvType) || '').includes('MUSIC') ||
        /-\s*Topic$/i.test(snap.artist || '');
      const dur = Math.round(snap.duration || (meta && meta.durationMs / 1000) || 0);
      if (!dur) return null;
      // Structured "Music in this video" rows carry the canonical artist;
      // title-parsed/channel names are only hints for provider matching.
      let artistTrusted = !!((music && music.artist) || song);
      if (artist && /\s*[-–]\s*Topic$/i.test(artist)) {
        artist = artist.replace(/\s*[-–]\s*Topic$/i, '');
        artistTrusted = true;
      }
      return {
        title,
        artist,
        album: (music && music.album) || '',
        duration: dur,
        key: `v:${snap.videoId}`,
        videoId: snap.videoId,
        meta,
        isMusic,
        artistTrusted,
        rawTitle: snap.title,
        channel: snap.artist,
      };
    }

    const titleEl = firstSel(SEL.title);
    const domTitle = titleEl ? titleEl.textContent.trim() : '';
    const byline = firstSel(SEL.byline);
    const domArtist = byline ? byline.textContent.split('•')[0].trim() : '';
    const md = navigator.mediaSession && navigator.mediaSession.metadata;
    const snap = playerSnap;
    const meta = snap && snap.videoId ? sniffedMeta.get(snap.videoId) : null;

    // On auto-advance the DOM player-bar title lags behind snap.videoId,
    // while snap is atomic — its title arrives with the videoId. Prefer
    // videoId-exact sources so a mid-transition update never fetches the
    // previous song's lyrics under the new key.
    const title = (meta && meta.title) || (snap && snap.title) || domTitle || (md && md.title) || '';
    if (!title) return null;

    let artist = (meta && meta.artist) || (snap && snap.artist) || domArtist || (md && md.artist) || '';
    const album = (meta && meta.album) || (md && md.title === title ? md.album || '' : '');
    const videoId = snap && snap.videoId ? snap.videoId : null;
    // A queue-metadata byline on a *song* entry (square artwork → !isVideo) is
    // the canonical artist; video/channel names are hints, not proof. "- Topic"
    // channels strip to the canonical artist.
    let artistTrusted = !!(meta && meta.artist && !meta.isVideo);
    if (artist && /\s*[-–]\s*Topic$/i.test(artist)) {
      artist = artist.replace(/\s*[-–]\s*Topic$/i, '');
      artistTrusted = true;
    }

    // Duration: meta/snap travel atomically with the videoId, while the DOM
    // time display lags on auto-advance — a stale duration feeds the provider
    // query and can persist a bad match under the new key.
    let dur = (meta && meta.durationMs && Math.round(meta.durationMs / 1000)) || 0;
    if (!dur && snap && snap.duration) dur = Math.round(snap.duration);
    if (!dur) {
      const timeInfo = firstSel(SEL.timeInfo);
      const spans = timeInfo
        ? [...timeInfo.textContent.matchAll(/(?:\d+:)?\d{1,2}:\d{2}/g)].map(x => parseTime(x[0]))
        : [];
      dur = spans.length ? spans[spans.length - 1] : 0;
    }
    if (!dur) {
      const v = getVideo();
      dur = v && isFinite(v.duration) ? Math.round(v.duration) : 0;
    }
    if (!dur) return null;

    // videoId keys are stabler than title/artist/duration strings — and correct:
    // a song's offset/cache lives with the exact version that played.
    const key = videoId ? `v:${videoId}` : `${title}::${artist}::${dur}`;
    return { title, artist, album, duration: dur, key, videoId, meta, artistTrusted };
  }

  // Full per-song state wipe on track change — anything that can hold a
  // stale scroll/highlight/overlay from the previous song resets here so the
  // new track always starts from a clean slate.
  function resetTrackState() {
    suppressUntil = 0;
    jumpRaf = false;
    fsPaused = null;
    activeIdx = -1;
    clearTimeout(animTimer);
    clearTimeout(toastTimer);
    if (root) {
      root.classList.remove('ytml-anim');
      root.scrollTop = 0;
    }
    if (toastEl) toastEl.classList.remove('ytml-visible');
    if (findEl) findEl.classList.remove('ytml-visible');
    closeMenu();
    if (jumpBtn) jumpBtn.classList.remove('ytml-visible');
  }

  function getPage() {
    return firstSel(SEL.page);
  }

  function isHeaderSelected(h) {
    return h.getAttribute('aria-selected') === 'true' ||
      h.classList.contains('iron-selected') ||
      h.classList.contains('selected') ||
      h.hasAttribute('selected') ||
      h.selected === true;
  }

  function isLyricsLabel(el) {
    const t = (el.textContent || '').toLocaleLowerCase('tr');
    return LYRICS_LABELS.some(l => t.includes(l));
  }

  function findLyricsHeader() {
    const page = getPage();
    if (!page) return null;
    return [...page.querySelectorAll(SEL.tab)].find(isLyricsLabel) || null;
  }

  function forceEnableLyricsTab() {
    const h = findLyricsHeader();
    if (!h) return false;
    const disabled =
      h.disabled === true ||
      h.hasAttribute('disabled') ||
      h.getAttribute('aria-disabled') === 'true' ||
      h.style.pointerEvents === 'none';
    if (!disabled) return false;
    try { h.disabled = false; } catch { /* polymer prop */ }
    h.removeAttribute('disabled');
    h.removeAttribute('aria-disabled');
    if (h.style.pointerEvents === 'none') h.style.pointerEvents = '';
    h.dataset.ytmlForced = '1';
    return true;
  }

  function forcedLyricsSelected() {
    const h = findLyricsHeader();
    return !!(h && h.dataset.ytmlForced === '1' && isHeaderSelected(h));
  }

  function lyricsTabSelected() {
    const h = findLyricsHeader();
    return !!(h && isHeaderSelected(h));
  }

  // Does YouTube Music itself show lyrics text in the tab right now?
  function nativeShelfHasText() {
    const page = getPage();
    const shelf = page && page.querySelector(SEL.shelf);
    return !!(shelf && shelf.textContent.trim().length > 20);
  }

  function manualSelectLyrics(h) {
    const tabs = h.closest(SEL.tabs);
    const all = tabs ? [...tabs.querySelectorAll(SEL.tab)] : [h];
    for (const o of all) {
      if (o === h) continue;
      o.removeAttribute('aria-selected');
      o.removeAttribute('iron-selected');
      o.classList.remove('iron-selected', 'selected');
    }
    h.setAttribute('aria-selected', 'true');
    h.setAttribute('iron-selected', '');
    h.classList.add('iron-selected', 'selected');
    schedule();
  }

  // youtube.com: the card lives INSIDE #movie_player — the video element is
  // letterboxed into the left ~80% via `object-fit: contain` and the panel
  // takes the right slice. A left-edge grip adjusts the split, persisted as a
  // fraction. Nothing outside the player is touched.
  const YT_SPLIT_KEY = 'ytmlYtSplit'; // lyrics width as a fraction of the player
  function ytSplitFrac() {
    const f = Number(localStorage.getItem(YT_SPLIT_KEY));
    return f >= 0.14 && f <= 0.45 ? f : 0.2;
  }

  // Scale for the video to fill what the lyrics column leaves free. Its box
  // differs per mode and aspect ratio (pillarboxed in theater mode, 4:3
  // uploads, …), which CSS alone cannot see.
  let ytFitted = null; // the <video> being watched
  const ytFit = new ResizeObserver(fitYtVideo);
  function fitYtVideo() {
    const mp = ytPanelEl && ytPanelEl.parentNode;
    const v = mp && mp.querySelector('video.html5-main-video');
    if (!v) return;
    if (v !== ytFitted) {
      ytFit.disconnect();
      ytFitted = v;
      for (const el of [mp, v, ytPanelEl]) ytFit.observe(el);
    }
    const room = mp.clientWidth - ytPanelEl.offsetWidth;
    if (v.offsetWidth > 0 && room > 0) mp.style.setProperty('--ytml-vs', Math.min(1, room / v.offsetWidth).toFixed(4));
  }

  function getYtPanel() {
    if (location.pathname !== '/watch') return null;
    const mp = document.getElementById('movie_player') ||
      document.querySelector('.html5-video-player');
    if (!mp) {
      dbg('yt: movie_player not found');
      return null;
    }
    if (!ytPanelEl) {
      ytPanelEl = document.createElement('div');
      ytPanelEl.id = 'ytml-ytpanel';

      const grip = document.createElement('div');
      grip.id = 'ytml-ytgrip';
      grip.title = 'Drag to resize';
      grip.setAttribute('role', 'separator');
      grip.setAttribute('aria-orientation', 'vertical');
      grip.addEventListener('pointerdown', e => {
        e.preventDefault();
        const host = ytPanelEl && ytPanelEl.parentNode;
        if (!host) return;
        const rect = host.getBoundingClientRect();
        const move = ev => {
          const frac = Math.min(0.45, Math.max(0.14, (rect.right - ev.clientX) / rect.width));
          host.style.setProperty('--ytml-lyrics-f', frac.toFixed(3));
          try { localStorage.setItem(YT_SPLIT_KEY, frac.toFixed(3)); } catch { /* noop */ }
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          document.body.classList.remove('ytml-colresize');
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        document.body.classList.add('ytml-colresize');
      });
      ytPanelEl.appendChild(grip);

      ytCloseBtn = document.createElement('button');
      ytCloseBtn.id = 'ytml-ytclose';
      ytCloseBtn.type = 'button';
      ytCloseBtn.innerHTML = ICON_CLOSE;
      ytCloseBtn.title = 'Hide lyrics for this video';
      ytCloseBtn.setAttribute('aria-label', 'Hide lyrics for this video');
      ytCloseBtn.classList.add('ytml-visible');
      ytCloseBtn.addEventListener('click', () => {
        if (trackKey) {
          ytDismissed.add(trackKey);
          ytForced.delete(trackKey);
        }
        teardown();
      });
      ytPanelEl.appendChild(ytCloseBtn);
    }
    if (ytPanelEl.parentNode !== mp) {
      mp.appendChild(ytPanelEl);
      dbg('yt: card injected into player');
    }
    mp.classList.add('ytml-split');
    mp.style.setProperty('--ytml-lyrics-f', ytSplitFrac().toFixed(3));
    fitYtVideo();
    return ytPanelEl;
  }

  // YouTube's own right-hand control cluster (settings/cc/fullscreen row).
  // The player bar re-renders itself, so the button is re-pinned each poll.
  function ensureYtCtrlBtn() {
    const host = document.querySelector('.ytp-right-controls');
    if (!host) return;
    if (!ytCtrlBtn) {
      ytCtrlBtn = document.createElement('button');
      ytCtrlBtn.className = 'ytp-button ytml-yt-ctrl';
      ytCtrlBtn.type = 'button';
      ytCtrlBtn.title = 'Lyrics';
      ytCtrlBtn.setAttribute('aria-label', 'Toggle lyrics panel');
      ytCtrlBtn.setAttribute('aria-pressed', 'true');
      ytCtrlBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="100%" height="100%" style="display:block">' +
        '<path fill="currentColor" d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z"/></svg>';
      ytCtrlBtn.addEventListener('click', () => {
        const t = getTrack();
        if (t && !t.isMusic) {
          if (ytForced.has(t.key)) { ytForced.delete(t.key); teardown(); }
          else { ytForced.add(t.key); ytCardHidden = false; update(); }
        } else {
          ytCardHidden = !ytCardHidden;
          if (ytCardHidden) teardown();
          else update();
        }
        refreshYtCtrlBtn(t);
      });
    }
    if (ytCtrlBtn.parentNode !== host) host.prepend(ytCtrlBtn);
  }

  // non-music video: the button force-opens the panel for that video only —
  // detection misses happen, and "No lyrics found" is better than nothing.
  function refreshYtCtrlBtn(t) {
    if (!ytCtrlBtn) return;
    const active = t && !t.isMusic ? ytForced.has(t.key) : !ytCardHidden;
    ytCtrlBtn.classList.toggle('ytml-off', !active);
    ytCtrlBtn.setAttribute('aria-pressed', String(active));
  }

  function findPanel() {
    if (IS_YT) return getYtPanel();

    const page = getPage();
    if (!page) return null;

    const tabs = page.querySelector(SEL.tabs);
    const headers = tabs ? [...tabs.querySelectorAll(SEL.tab)] : [];
    const sel = headers.find(isHeaderSelected);

    if (sel && !isLyricsLabel(sel)) return null;
    if (!sel && !page.querySelector(SEL.shelf)) return null;

    const p = page.querySelector(SEL.panel);
    return p && p.getClientRects().length ? p : null;
  }

  function exitFullscreen() {
    if (!fullscreen) return;
    fullscreen = false;
    document.body.classList.remove('ytml-fs', 'ytml-idlecur');
    clearTimeout(cursorTimer);
    fsPaused = null;
    if (panel && panel.isConnected && root) {
      root.classList.remove('ytml-anim');
      (pipWin && pipWin.document ? pipWin.document.body : panel).appendChild(root);
      placeControls();
      if (fsWrap) fsWrap.remove();
      if (dispSynced() && activeIdx >= 0) {
        requestAnimationFrame(() => scrollToActive(activeIdx, 'auto'));
      }
      applyTextSize();
    } else {
      if (fsWrap) fsWrap.remove();
      if (root && root.isConnected) root.remove();
      placeControls();
    }
  }

  function teardown() {
    exitFullscreen();
    if (pipWin) {
      try { pipWin.close(); } catch { /* noop */ }
      pipWin = null;
    }
    hidePipPlaceholder();
    if (root && root.isConnected) root.remove();
    if (barEl && barEl.isConnected) barEl.remove();
    if (jumpBtn && jumpBtn.isConnected) jumpBtn.remove();
    if (fsBtn && fsBtn.isConnected) fsBtn.remove();
    if (searchBtn && searchBtn.isConnected) searchBtn.remove();
    if (pipBtn && pipBtn.isConnected) pipBtn.remove();
    if (nsyncBtn && nsyncBtn.isConnected) nsyncBtn.remove();
    if (findEl) {
      findEl.classList.remove('ytml-visible');
      if (findEl.isConnected) findEl.remove();
    }
    if (moreBtn && moreBtn.isConnected) moreBtn.remove();
    closeMenu();
    if (menuEl) menuEl.remove();
    closeTap();
    if (syncChip && syncChip.isConnected) syncChip.remove();
    if (toastEl && toastEl.isConnected) toastEl.remove();
    ytFit.disconnect();
    ytFitted = null;
    if (ytPanelEl && ytPanelEl.isConnected) ytPanelEl.remove();
    ytPanelEl = null;
    // The card's × lives inside barEl once attached — it is recreated per
    // ytPanelEl, so drop it here or stale copies pile up in the bar.
    if (ytCloseBtn) {
      ytCloseBtn.remove();
      ytCloseBtn = null;
    }
    for (const el of document.querySelectorAll('.ytml-split')) {
      el.classList.remove('ytml-split');
      el.style.removeProperty('--ytml-lyrics-f');
      el.style.removeProperty('--ytml-vs');
    }
    if (panel) panel.classList.remove(HOST_CLASS);
    panel = null;
    lyrics = null;
    lineEls = [];
    activeIdx = -1;
    appliedKey = null;
    lastResult = null;
    segMapApplied = false;
  }

  function controlsParent() {
    return fullscreen ? document.body : panel;
  }

  function attachRoot(measuredHeight) {
    root = document.getElementById(ROOT_ID) || document.createElement('div');
    root.id = ROOT_ID;
    if (!root.dataset.bound) {
      root.addEventListener('wheel', onUserScroll, { passive: true });
      root.addEventListener('touchmove', onUserScroll, { passive: true });
      root.addEventListener('mousedown', onUserScroll, { passive: true });
      root.addEventListener('keydown', onRootKey);
      root.addEventListener('scroll', onScroll, { passive: true });
      root.dataset.bound = '1';
    }
    root.tabIndex = 0;
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'Lyrics');
    ensureBar();
    if (pipWin && pipWin.document) {
      // lyrics float in PiP — keep them there across re-attach cycles
      pipWin.document.body.appendChild(root);
      showPipPlaceholder();
    } else {
      panel.appendChild(root);
    }
    ensureControls();
    const vh = window.innerHeight;
    const h = panel === ytPanelEl
      ? Math.min(560, Math.max(300, Math.round(vh * 0.52)))
      : measuredHeight > 160 && measuredHeight < vh * 1.5
        ? measuredHeight
        : Math.max(280, vh - 240);
    root.style.height = h + 'px';
    applyTextSize();
    appliedKey = null;
  }

  function ensureControls() {
    const parent = controlsParent();
    if (!parent) return;
    ensureBar();
    ensureJumpButton();
    ensureFsButton();
    ensureFindButton();
    ensurePipButton();
    ensureNsyncButton();
    ensureMoreButton();
    ensureSyncChip();
    ensureToast();
  }

  // Header row inside the panel: action buttons live in normal flow — no
  // overlay hit-testing games, and lyrics never sit under them. In
  // fullscreen they move to document.body and take the fixed-position rules.
  function ensureBar() {
    if (!barEl) {
      barEl = document.createElement('div');
      barEl.id = 'ytml-bar';
      barEl.setAttribute('role', 'toolbar');
      barEl.setAttribute('aria-label', 'Lyrics actions');
    }
    if (panel && barEl.parentNode !== panel) panel.insertBefore(barEl, panel.firstChild);
    if (ytCloseBtn && barEl.parentNode === ytPanelEl && ytCloseBtn.parentNode !== barEl) {
      barEl.appendChild(ytCloseBtn);
    }
  }

  function barParent() {
    return fullscreen ? document.body : barEl || controlsParent();
  }

  function placeControls() {
    const parent = controlsParent();
    if (!parent) return;
    const bar = barParent();
    for (const el of [fsBtn, searchBtn, pipBtn, nsyncBtn, moreBtn]) {
      if (el && bar && el.parentNode !== bar) bar.appendChild(el);
    }
    for (const el of [jumpBtn, syncChip, toastEl, findEl, menuEl, tap && tapEl]) {
      if (el && el.parentNode !== parent) parent.appendChild(el);
    }
  }

  function ensureUI() {
    const p = findPanel();
    if (!p) return null;
    if (p !== panel) {
      if (IS_YT) {
        // teardown() removes ytPanelEl itself — on YT the panel IS ours, so
        // just swap hosts; everything inside the card already belongs to us.
        exitFullscreen();
        if (panel) panel.classList.remove(HOST_CLASS);
      } else {
        teardown();
      }
      panel = p;
      const ph = panel.clientHeight;
      panel.classList.add(HOST_CLASS);
      attachRoot(ph);
    } else if (!root || !root.isConnected) {
      attachRoot(panel.clientHeight);
    }
    return root;
  }

  const onUserScroll = () => {
    suppressUntil = Infinity;
  };

  function onRootKey(e) {
    if (e.target !== root) return;
    if ([' ', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) {
      suppressUntil = Infinity;
    }
  }

  function onScroll() {
    if (jumpRaf) return;
    jumpRaf = true;
    requestAnimationFrame(() => {
      jumpRaf = false;
      updateJumpButton();
    });
  }

  function ensureJumpButton() {
    if (!jumpBtn) {
      jumpBtn = document.createElement('button');
      jumpBtn.id = 'ytml-plus-jump';
      jumpBtn.type = 'button';
      jumpBtn.textContent = 'Back to lyric';
      jumpBtn.setAttribute('aria-label', 'Scroll back to the current lyric line');
      jumpBtn.addEventListener('click', () => {
        suppressUntil = 0;
        if (lyrics && dispSynced() && activeIdx >= 0) scrollToActive(activeIdx);
      });
    }
    controlsParent().appendChild(jumpBtn);
    updateJumpButton();
  }

  function updateJumpButton() {
    if (!jumpBtn) return;
    // Root lives in the PiP document while it floats — the pill would pop up
    // in the main panel over the placeholder, useless and confusing.
    if (pipWin) {
      jumpBtn.classList.remove('ytml-visible');
      return;
    }
    const el = root && root.isConnected && lyrics && dispSynced() && activeIdx >= 0
      ? lineEls[activeIdx]
      : null;
    if (!el) {
      jumpBtn.classList.remove('ytml-visible');
      return;
    }
    const above = el.offsetTop + el.clientHeight < root.scrollTop + 48;
    const below = el.offsetTop > root.scrollTop + root.clientHeight - 48;
    if (!above && !below) {
      suppressUntil = 0;
      jumpBtn.classList.remove('ytml-visible');
      return;
    }
    jumpBtn.textContent = above ? '↑ Back to lyric' : '↓ Back to lyric';
    jumpBtn.classList.add('ytml-visible');
  }

  function ensureFsButton() {
    if (!fsBtn) {
      fsBtn = document.createElement('button');
      fsBtn.id = 'ytml-plus-fs';
      fsBtn.type = 'button';
      fsBtn.innerHTML = ICON_FS;
      fsBtn.setAttribute('aria-label', 'Toggle fullscreen lyrics');
      fsBtn.title = 'Fullscreen lyrics (Alt+L)';
      fsBtn.addEventListener('click', () => (fullscreen ? exitFullscreen() : enterFullscreen()));
    }
    const bar = barParent();
    if (bar) bar.appendChild(fsBtn);
  }

  // ---- Manual lyrics search (override) ----
  // Always visible while a panel is up: it is the fix path for "No lyrics
  // found" and wrong matches, so it must not be gated on lyrics existing.
  function ensureFindButton() {
    if (!searchBtn) {
      searchBtn = document.createElement('button');
      searchBtn.id = 'ytml-plus-find';
      searchBtn.type = 'button';
      searchBtn.innerHTML = ICON_SEARCH;
      searchBtn.title = 'Search lyrics manually (Alt+S)';
      searchBtn.setAttribute('aria-label', 'Search lyrics manually');
      searchBtn.classList.add('ytml-visible');
      searchBtn.addEventListener('click', toggleFind);
    }
    const bar = barParent();
    if (bar) bar.appendChild(searchBtn);
  }

  function toggleFind() {
    if (!findEl) buildFind();
    if (findEl.classList.contains('ytml-visible')) {
      closeFind();
      return;
    }
    findKey = trackKey;
    findDur = curDur;
    findTitle.value = curTitle;
    findArtist.value = curArtist;
    findList.innerHTML = '';
    closeMenu();
    placeControls();
    findEl.classList.add('ytml-visible');
    findTitle.focus();
    findTitle.select();
  }

  function closeFind() {
    if (!findEl) return;
    if (findEl.contains(document.activeElement)) document.activeElement.blur();
    findEl.classList.remove('ytml-visible');
  }

  function buildFind() {
    findEl = document.createElement('div');
    findEl.id = 'ytml-find';
    findEl.setAttribute('role', 'dialog');
    findEl.setAttribute('aria-label', 'Search lyrics');
    const row = document.createElement('div');
    row.className = 'ytml-find-row';
    findTitle = document.createElement('input');
    findTitle.placeholder = 'Song title';
    findTitle.setAttribute('aria-label', 'Song title');
    findArtist = document.createElement('input');
    findArtist.placeholder = 'Artist';
    findArtist.setAttribute('aria-label', 'Artist');
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'ytml-find-go';
    go.textContent = 'Search';
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'ytml-find-x';
    x.textContent = '×';
    x.setAttribute('aria-label', 'Close search');
    row.append(findTitle, findArtist, go, x);
    findList = document.createElement('div');
    findList.className = 'ytml-find-list';
    findEl.append(row, findList);
    go.addEventListener('click', runFind);
    x.addEventListener('click', closeFind);
    for (const inp of [findTitle, findArtist]) {
      inp.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          runFind();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closeFind();
        }
      });
    }
    controlsParent().appendChild(findEl);
  }

  async function runFind() {
    const title = findTitle.value.trim();
    const artist = findArtist.value.trim();
    if (!title && !artist) return;
    findList.innerHTML = '';
    const loading = document.createElement('div');
    loading.className = 'ytml-find-empty';
    loading.textContent = 'Searching…';
    findList.appendChild(loading);
    let res = null;
    try {
      res = await browserAPI.runtime.sendMessage({
        type: 'searchLyrics',
        track: { title, artist, duration: findDur },
      });
    } catch { /* noop */ }
    const items = (res && res.items) || [];
    findList.innerHTML = '';
    if (!items.length) {
      const d = document.createElement('div');
      d.className = 'ytml-find-empty';
      d.textContent = 'No matches — try different words';
      findList.appendChild(d);
      return;
    }
    for (const it of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ytml-find-item';
      const t = document.createElement('span');
      t.className = 'ytml-find-item-title';
      t.textContent = `${it.title || '?'} — ${it.artist || '?'}`;
      const meta = document.createElement('span');
      meta.className = 'ytml-find-item-meta';
      const bits = [];
      if (it.album) bits.push(it.album);
      if (it.duration) bits.push(fmtTime(it.duration));
      bits.push(it.kind === 'karaoke' ? 'karaoke' : it.kind === 'synced' ? 'synced' : 'plain');
      bits.push(it.source);
      meta.textContent = bits.join(' · ');
      b.append(t, meta);
      b.addEventListener('click', () => pickFind(it));
      findList.appendChild(b);
    }
  }

  function pickFind(it) {
    closeFind();
    // The search ran for the song that was playing when the dialog opened —
    // store the pick under that key even if playback moved on since. Only
    // apply it to the panel if that song is still the one playing.
    const key = findKey || trackKey;
    if (!it.res || !key) return;
    rejects.delete(key);
    toast(adoptLyrics(key, it.res)
      ? `Lyrics: ${it.title} — ${it.artist}`
      : `Saved lyrics for ${it.title} — ${it.artist}`);
  }

  // Make `res` this song's lyrics from now on, by the user's choice. Returns
  // whether that song is the one playing.
  function adoptLyrics(key, res) {
    cache.set(key, res);
    settled.add(key); // a lookup still in flight must not replace the pick
    manual.add(key);
    // Timing tweaks belonged to the lyrics being replaced.
    if (offsets.delete(key)) persistOffsets();
    if (nosync.delete(key)) persistNosync();
    if (key === trackKey) currentOffset = 0;
    if (res.source === 'user') {
      own.set(key, { data: res, ts: Date.now() });
      persistOwn(key);
    } else {
      if (own.has(key) && !own.get(key).off) {
        own.get(key).off = true; // kept, so the menu can bring it back
        persistOwn(key);
      }
      persistLyrics(key, res);
    }
    const liveKey = playerSnap && playerSnap.videoId ? `v:${playerSnap.videoId}` : trackKey;
    if (key !== liveKey) return false;
    if (root && root.isConnected && trackKey === key) {
      appliedKey = key;
      applyResult(res);
    } else {
      appliedKey = null;
      schedule();
    }
    return true;
  }

  // ---- "More" menu ----
  function ensureMoreButton() {
    if (!moreBtn) {
      moreBtn = document.createElement('button');
      moreBtn.id = 'ytml-plus-more';
      moreBtn.type = 'button';
      moreBtn.innerHTML = ICON_MORE;
      moreBtn.title = 'More: timing, text size, translation, sync, export';
      moreBtn.setAttribute('aria-label', 'More lyrics actions');
      moreBtn.setAttribute('aria-expanded', 'false');
      moreBtn.classList.add('ytml-visible');
      moreBtn.addEventListener('click', toggleMenu);
    }
    const bar = barParent();
    if (bar) bar.appendChild(moreBtn);
  }

  const menuOpen = () => !!(menuEl && menuEl.classList.contains('ytml-visible'));

  function toggleMenu() {
    if (menuOpen()) {
      closeMenu();
      return;
    }
    if (!menuEl) buildMenu();
    closeFind();
    placeControls();
    menuEl.classList.add('ytml-visible');
    moreBtn.setAttribute('aria-expanded', 'true');
    updateMenu();
  }

  function closeMenu() {
    if (!menuOpen()) return;
    menuEl.classList.remove('ytml-visible');
    if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
  }

  const menu = {}; // controls whose state updateMenu() refreshes

  function buildMenu() {
    menuEl = document.createElement('div');
    menuEl.id = 'ytml-menu';
    menuEl.setAttribute('role', 'group');
    menuEl.setAttribute('aria-label', 'Lyrics actions');
    const stepper = (label, down, value, up) => {
      const row = document.createElement('div');
      row.className = 'ytml-menu-row';
      const name = document.createElement('span');
      name.textContent = label;
      row.append(name, down, value, up);
      return row;
    };

    menu.earlier = mkButton('−0.5s', () => nudge(-NUDGE_S), 'Show lyrics earlier (Alt+,)');
    menu.offset = mkButton('0.0s', () => setOffset(0, true), 'Reset timing');
    menu.later = mkButton('+0.5s', () => nudge(NUDGE_S), 'Show lyrics later (Alt+.)');
    const resize = by => savePrefsAndSize({ [sizePref()]: by ? clampSize(prefs[sizePref()] + by) : 100 });
    menu.smaller = mkButton('A−', () => resize(-10), 'Smaller text');
    menu.size = mkButton('100%', () => resize(0), 'Reset text size');
    menu.bigger = mkButton('A+', () => resize(10), 'Bigger text');
    menuEl.append(
      stepper('Timing', menu.earlier, menu.offset, menu.later),
      stepper('Text size', menu.smaller, menu.size, menu.bigger),
    );

    if (CAN_TRANSLATE) {
      const row = document.createElement('label');
      row.className = 'ytml-menu-row';
      const name = document.createElement('span');
      name.textContent = 'Translate';
      menu.lang = document.createElement('select');
      menu.lang.append(new Option('Off', ''), ...trLanguages().map(c => new Option(langName(c), c)));
      menu.lang.addEventListener('change', () => {
        savePrefs({ translate: menu.lang.value });
        translateLyrics(true);
      });
      row.append(name, menu.lang);
      menuEl.appendChild(row);
    }

    const item = (label, cb) => {
      const b = mkButton(label, cb);
      b.className = 'ytml-menu-item';
      menuEl.appendChild(b);
      return b;
    };
    menu.other = item('Wrong lyrics — try another match', nextMatch);
    menu.useOwn = item('Use my synced lyrics', () => {
      const mine = own.get(trackKey);
      closeMenu();
      if (mine) adoptLyrics(trackKey, mine.data);
    });
    menu.sync = item('Sync lyrics yourself', openTap);
    menu.copy = item('Copy lyrics', copyLyrics);
    menu.save = item('Download .lrc', downloadLyrics);
    menu.del = item('', () => {
      // Hand-made work: ask once more before throwing it away.
      if (menu.del.dataset.sure !== '1') {
        menu.del.dataset.sure = '1';
        menu.del.textContent = 'Click again to delete for good';
        return;
      }
      closeMenu();
      deleteOwn(trackKey);
    });
    // YouTube listens for single-letter hotkeys on the document.
    for (const type of ['keydown', 'keyup', 'keypress']) {
      menuEl.addEventListener(type, e => { if (e.key !== 'Escape') e.stopPropagation(); });
    }
    menuEl.addEventListener('dblclick', e => e.stopPropagation());
  }

  function savePrefsAndSize(patch) {
    savePrefs(patch);
    applyTextSize();
  }

  function updateMenu() {
    if (!menuOpen()) return;
    const has = !!(lyrics && lyrics.lines && lyrics.lines.length);
    const sync = dispSynced();
    const mine = trackKey ? own.get(trackKey) : null;
    menu.earlier.disabled = menu.later.disabled = !sync;
    menu.offset.disabled = !sync || Math.abs(currentOffset) < 0.05;
    menu.offset.textContent = `${currentOffset > 0 ? '+' : currentOffset < 0 ? '−' : ''}${Math.abs(currentOffset).toFixed(1)}s`;
    const size = clampSize(prefs[sizePref()]);
    menu.size.textContent = size + '%';
    menu.size.disabled = size === 100;
    menu.smaller.disabled = size <= SIZE_MIN;
    menu.bigger.disabled = size >= SIZE_MAX;
    if (menu.lang) menu.lang.value = prefs.translate;
    menu.other.hidden = !has || lyrics.source === 'user';
    menu.useOwn.hidden = !(mine && mine.off);
    menu.sync.disabled = !trackKey;
    menu.copy.disabled = menu.save.disabled = !has;
    menu.save.textContent = has && !lyrics.synced ? 'Download .txt' : 'Download .lrc';
    menu.del.hidden = !mine;
    menu.del.dataset.sure = '';
    menu.del.textContent = 'Delete my synced lyrics';
  }

  // ---- Wrong song: next candidate ----
  let matching = false;
  async function nextMatch() {
    closeMenu();
    const key = trackKey;
    const track = getTrack();
    if (matching || !lastResult) return;
    if (!track || track.key !== key) { // an ad before the next song
      toast('Try again once the song is playing');
      return;
    }
    matching = true;
    const text = res => res.lines.map(l => l.text).join('\n');
    const turned = rejects.get(key) || [];
    if (!turned.some(r => text(r) === text(lastResult))) turned.push(lastResult);
    rejects.set(key, turned);
    toast('Looking for another match…');
    try {
      const native = sniffedLyrics.get(track.videoId);
      const { meta, ...plain } = track;
      const res = await browserAPI.runtime.sendMessage({
        type: 'otherLyrics',
        track: { ...plain, reference: (native && native.text) || '' },
        rejected: turned.map(text),
      });
      if (trackKey !== key) return;
      if (!res || !res.ok) {
        toast('Lyrics services are not reachable — try again in a moment');
        return;
      }
      const yt = native && ytmLyricsResult(native.text, native.source);
      if (res.data) {
        adoptLyrics(key, res.data);
        const m = res.data.match;
        toast(m ? `Now showing: ${m.title} — ${m.artist}` : 'Now showing another match');
      } else if (yt && res.native) {
        adoptLyrics(key, yt);
        toast('Now showing YouTube Music’s own lyrics');
      } else if (turned.length > 1) {
        rejects.delete(key);
        adoptLyrics(key, turned[0]);
        toast('No more matches — back to the first one');
      } else {
        rejects.delete(key);
        toast('No other match found — try different words');
        if (!findEl || !findEl.classList.contains('ytml-visible')) toggleFind();
      }
    } catch {
      toast('Lyrics services are not reachable — try again in a moment');
    } finally {
      matching = false;
    }
  }

  // ---- Copy & download ----
  // [mm:ss.xx], rounded as a whole so 59.999 becomes 01:00.00, not 00:60.00.
  function lrcTime(sec) {
    const cs = Math.max(0, Math.round(sec * 100));
    const two = n => String(n).padStart(2, '0');
    return `[${two(Math.floor(cs / 6000))}:${two(Math.floor(cs / 100) % 60)}.${two(cs % 100)}]`;
  }

  // Provider timings are for the song itself, not for the music video they may
  // be stretched onto here — a file is only useful with the former.
  function lyricsAsLrc() {
    const src = lastResult || lyrics;
    const track = getTrack() || {};
    const head = [['ti', track.title], ['ar', track.artist], ['al', track.album], ['length', track.duration && fmtTime(track.duration)]]
      .filter(([, v]) => v).map(([k, v]) => `[${k}:${v}]`);
    return [...head, ...src.lines.map(l => lrcTime(l.time + currentOffset) + l.text)].join('\n') + '\n';
  }

  const lyricsAsText = () => lyrics.lines.map(l => l.text).join('\n').trim() + '\n';

  async function copyLyrics() {
    if (!lyrics || !lyrics.lines.length) return;
    closeMenu();
    try {
      await navigator.clipboard.writeText(lyricsAsText());
      toast('Lyrics copied');
    } catch {
      toast('Could not copy — click the page once and try again');
    }
  }

  function downloadLyrics() {
    if (!lyrics || !lyrics.lines.length) return;
    closeMenu();
    const track = getTrack() || {};
    const name = [track.artist, track.title].filter(Boolean).join(' - ')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'lyrics';
    const url = URL.createObjectURL(new Blob([lyrics.synced ? lyricsAsLrc() : lyricsAsText()], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}.${lyrics.synced ? 'lrc' : 'txt'}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // ---- Translation (the browser's built-in, on-device translator) ----
  const CAN_TRANSLATE = 'Translator' in globalThis;
  const baseLang = c => (c || '').toLowerCase().split('-')[0].replace(/^iw$/, 'he').replace(/^nb$/, 'no');

  function trLanguages() {
    const mine = baseLang(navigator.language);
    const all = ['en', 'tr', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'ru', 'uk', 'ar', 'hi', 'id', 'vi', 'ja', 'ko', 'zh'];
    return [mine, ...all.filter(c => c !== mine)].filter(Boolean);
  }

  function langName(code) {
    try {
      return new Intl.DisplayNames([code], { type: 'language' }).of(code);
    } catch {
      return code;
    }
  }

  function paintTranslations() {
    const to = prefs.translate;
    let changed = false;
    lineEls.forEach((el, i) => {
      const text = lyrics && lyrics.lines[i] ? lyrics.lines[i].text : '';
      const tr = to && text ? trCache.get(`${to}\n${text}`) : '';
      let sub = el.querySelector('.ytml-tr');
      if (!tr || tr === text) {
        if (sub) {
          sub.remove();
          changed = true;
        }
        return;
      }
      if (!sub) {
        sub = document.createElement('div');
        sub.className = 'ytml-tr';
        el.appendChild(sub);
      }
      if (sub.textContent !== tr) {
        sub.textContent = tr;
        changed = true;
      }
    });
    if (changed) recenter();
  }

  async function translateLyrics(byHand) {
    const run = ++trRun;
    if (!CAN_TRANSLATE) return;
    paintTranslations();
    const to = prefs.translate;
    if (!to || !lyrics || !lyrics.lines.length) return;
    const all = lyrics.lines.map(l => l.text).filter(t => /\p{L}/u.test(t));
    const todo = [...new Set(all)].filter(t => !trCache.has(`${to}\n${t}`));
    if (!todo.length) return;
    const say = msg => { if (byHand) toast(msg); };
    try {
      const guess = await browserAPI.i18n.detectLanguage(all.join('\n'));
      const top = guess && guess.languages && guess.languages[0];
      const from = baseLang(top && top.language);
      if (run !== trRun) return;
      if (!from || from === 'und') return say('Could not tell which language this is');
      if (from === to) return say(`These lyrics are already in ${langName(to)}`);
      const pair = `${from}>${to}`;
      if (!translators.has(pair)) {
        const opts = { sourceLanguage: from, targetLanguage: to };
        const state = await Translator.availability(opts);
        if (state === 'unavailable') return say(`This browser cannot translate ${langName(from)} → ${langName(to)}`);
        // The browser only downloads a language after a click or key press.
        if (state !== 'available' && !navigator.userActivation.isActive) {
          if (run === trRun) toast('Translation needs a one-time download — pick the language again under ⋮');
          return;
        }
        if (state !== 'available') toast('Downloading the translator…');
        translators.set(pair, Translator.create({
          ...opts,
          monitor: m => m.addEventListener('downloadprogress', e => {
            if (state !== 'available') toast(`Downloading the translator… ${Math.round(e.loaded * 100)}%`);
          }),
        }));
        translators.get(pair).catch(() => translators.delete(pair));
      }
      const tr = await translators.get(pair);
      for (let i = 0; i < todo.length; i++) {
        if (run !== trRun || dead) return;
        trCache.set(`${to}\n${todo[i]}`, (await tr.translate(todo[i])).trim());
        if (i % 8 === 7 && run === trRun) paintTranslations();
      }
      if (run === trRun) paintTranslations();
      if (trCache.size > 5000) trCache.clear(); // what is on screen stays painted
    } catch (e) {
      dbg('translate failed', e && e.message);
      if (run === trRun) say('Translation failed — try again');
    }
  }

  // ---- Sync lyrics yourself ----
  // Text in, then one tap per line while the song plays. `tap` = {key, track,
  // stage: 'text' | 'tap' | 'done' | 'share', text, lines, stamps}; a stamp is
  // the video time its line starts at.
  function openTap() {
    const track = getTrack();
    closeMenu();
    if (!trackKey || !track || track.key !== trackKey) {
      toast('Try again once the song is playing');
      return;
    }
    closeFind();
    exitFullscreen();
    const draft = drafts.get(trackKey);
    const shown = lyrics && lyrics.lines ? lyrics.lines.map(l => l.text).filter(Boolean).join('\n') : '';
    tap = {
      key: trackKey, stage: 'text', text: draft ? draft.text : shown, shown,
      lines: draft ? draft.lines : [], stamps: draft ? draft.stamps : [],
      track: {
        // Uploads carry "(Official Video)" and the like, a catalogue should not.
        title: parseYtTitle(track.title, track.artist).title,
        artist: track.artist, album: track.album, duration: track.duration,
        isVideo: IS_YT ? !track.artistTrusted : !!(track.meta && track.meta.isVideo),
      },
    };
    if (!tapEl) {
      tapEl = document.createElement('div');
      tapEl.id = 'ytml-tap';
      tapEl.setAttribute('role', 'dialog');
      tapEl.setAttribute('aria-label', 'Sync lyrics yourself');
      for (const type of ['keydown', 'keyup', 'keypress', 'dblclick']) {
        tapEl.addEventListener(type, e => {
          if (e.key === 'Escape' && type === 'keydown') closeTap();
          e.stopPropagation();
        });
      }
    }
    placeControls();
    renderTap();
  }

  function closeTap() {
    if (!tap) return;
    const stamps = tap.lost || tap.stamps;
    const typed = tap.stage === 'text' && tap.text.trim() && tap.text !== tap.shown;
    if (typed || tap.stage === 'tap') drafts.set(tap.key, { text: tap.text, lines: tap.lines, stamps });
    tap = null;
    if (tapEl) tapEl.remove();
  }

  // Pasted text may already be an .lrc file — the tags are not lyrics.
  const cleanTapLines = text => text.split('\n')
    .map(l => l.replace(/\[\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?\]/g, '').replace(/^\s*\[[a-z#]+:.*\]\s*$/i, '').trim())
    .filter(Boolean);

  function renderTap() {
    const el = (tag, cls, text) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text) n.textContent = text;
      return n;
    };
    const buttons = (...b) => {
      const row = el('div', 'ytml-actions');
      row.append(...b.filter(Boolean));
      return row;
    };
    const head = el('div', 'ytml-tap-head');
    const x = mkButton('×', closeTap, 'Close');
    x.setAttribute('aria-label', 'Close');
    head.append(el('b', '', tap.stage === 'share' ? 'Share on LRCLIB' : 'Sync lyrics yourself'), x);
    tapEl.replaceChildren(head);

    if (tap.stage === 'text') {
      const area = el('textarea');
      area.value = tap.text;
      area.placeholder = 'Paste the lyrics here, one line per row';
      area.setAttribute('aria-label', 'Lyrics text');
      area.addEventListener('input', () => { tap.text = area.value; });
      const start = resume => {
        const lines = cleanTapLines(area.value);
        if (lines.length < 2) {
          toast('Paste the lyrics first — at least two lines');
          return;
        }
        tap.text = area.value;
        tap.lines = lines;
        if (!resume) tap.stamps = [];
        tap.lost = null;
        drafts.delete(tap.key);
        tap.stage = 'tap';
        seekTo(resume ? Math.max(0, tap.stamps[tap.stamps.length - 1] + 0.05) : 0);
        tap.movedAt = performance.now();
        const v = getVideo();
        if (!playerSnap && v) v.play();
        renderTap();
      };
      const unchanged = () => tap.stamps.length && cleanTapLines(area.value).join('\n') === tap.lines.join('\n');
      const go = mkButton(tap.stamps.length ? 'Start over' : 'Start', () => start(false));
      const cont = tap.stamps.length ? mkButton(`Continue at line ${tap.stamps.length + 1}`, () => start(true)) : null;
      if (cont) area.addEventListener('input', () => { cont.hidden = !unchanged(); });
      tapEl.append(
        el('p', '', 'The song starts from the beginning. Press Space (or the Tap button) the moment each line begins.'),
        area, buttons(cont, go));
      if (!tap.text) area.focus();
      return;
    }

    if (tap.stage === 'tap') {
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      const list = el('div', 'ytml-tap-list');
      tap.rows = tap.lines.map(l => el('div', '', l));
      list.append(...tap.rows);
      tap.info = el('p');
      tap.info.setAttribute('role', 'status');
      const hit = mkButton('Tap (Space)', () => {});
      hit.classList.add('ytml-tap-hit');
      hit.addEventListener('pointerdown', e => { // a click lands a finger-lift late
        e.preventDefault();
        stampLine();
      });
      tap.undo = mkButton('', undoStamp);
      tap.finish = mkButton('Finish here', finishTap, 'Save the lines tapped so far and drop the rest');
      tapEl.append(tap.info, list, buttons(
        hit,
        tap.undo,
        mkButton('Play / pause', () => { if (playerSnap) bridgeCmd('play-pause'); else { const v = getVideo(); if (v) v.paused ? v.play() : v.pause(); } }),
        tap.finish));
      showTapLine();
      return;
    }

    if (tap.stage === 'done') {
      tapEl.append(
        el('p', '', `Saved — ${tap.lines.length} lines. They will show up by themselves whenever this song plays.`),
        el('p', 'ytml-dim', 'Slightly off? Use Timing under ⋮. To let everyone use them, share them on LRCLIB, the free lyrics library this extension reads from.'),
        buttons(
          mkButton('Share on LRCLIB…', () => { tap.stage = 'share'; renderTap(); }),
          mkButton('Redo', () => { tap.stage = 'text'; tap.stamps = []; renderTap(); }),
          mkButton('Done', closeTap)));
      return;
    }

    // stage 'share'
    const fields = {};
    const form = el('div', 'ytml-tap-form');
    for (const [k, label, value] of [
      ['trackName', 'Title', tap.track.title], ['artistName', 'Artist', tap.track.artist], ['albumName', 'Album (or single name)', tap.track.album],
    ]) {
      const row = el('label', '', label);
      fields[k] = el('input');
      fields[k].value = value || '';
      row.appendChild(fields[k]);
      form.appendChild(row);
    }
    const note = el('p', 'ytml-dim', '');
    note.setAttribute('role', 'status');
    const send = mkButton('Publish', async () => {
      const record = Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.value.trim()]));
      if (Object.values(record).some(v => !v)) {
        note.textContent = 'Title, artist and album are all needed.';
        return;
      }
      const mine = tap;
      send.disabled = true;
      note.textContent = 'Publishing… LRCLIB asks for a short calculation first; it usually takes under a minute.';
      let res = null;
      try {
        res = await browserAPI.runtime.sendMessage({
          type: 'publishLyrics',
          record: {
            ...record,
            duration: mine.track.duration,
            plainLyrics: mine.lines.join('\n'),
            syncedLyrics: mine.lines.map((l, i) => lrcTime(mine.stamps[i]) + ' ' + l).join('\n'),
          },
        });
      } catch { /* background went away */ }
      if (res && res.ok) {
        if (tap === mine) closeTap();
        toast('Published on LRCLIB — thank you!');
      } else {
        send.disabled = false;
        note.textContent = `Not published: ${(res && res.error) || 'no answer'}. Your own copy is safe.`;
      }
    });
    tapEl.append(
      el('p', '', 'This puts the text and your timings on lrclib.net for everyone, without your name. It cannot be taken back from here.'),
      tap.track.isVideo ? el('p', 'ytml-dim', 'You timed a music video. If its intro is longer than the song’s, these timings will be off for people playing the song itself.') : '',
      form, note, buttons(send, mkButton('Back', () => { tap.stage = 'done'; renderTap(); })));
  }

  function showTapLine(msg) {
    const at = tap.stamps.length;
    tap.rows.forEach((r, i) => {
      r.className = i < at ? 'ytml-tapped' : i === at ? 'ytml-next' : '';
    });
    const list = tap.rows[0].parentNode;
    const row = tap.rows[Math.min(at, tap.rows.length - 1)];
    list.scrollTo({ top: row.offsetTop - list.clientHeight / 3, behavior: 'smooth' });
    tap.info.textContent = msg || `Line ${at + 1} of ${tap.lines.length} — tap when it begins`;
    tap.finish.disabled = at < 2;
    tap.undo.textContent = tap.lost ? `Restore ${tap.lost.length} lines (⌫)` : 'Undo (⌫)';
    tap.undo.disabled = !tap.lost && !at;
  }

  function stampLine() {
    if (!tap || tap.stage !== 'tap' || (playerSnap && playerSnap.ad)) return;
    const v = getVideo();
    const t = v ? liveTime(v) : -1;
    const last = tap.stamps[tap.stamps.length - 1];
    if (t < 0 || (last !== undefined && t <= last)) return;
    tap.stamps.push(Math.round(t * 100) / 100);
    tap.lost = null;
    if (tap.stamps.length === tap.lines.length) finishTap();
    else showTapLine();
  }

  // Step back one line and rewind a little, but never past the line before it.
  function undoStamp() {
    if (!tap || tap.stage !== 'tap') return;
    if (tap.lost) {
      tap.stamps = tap.lost;
      tap.lost = null;
      seekTo(tap.stamps[tap.stamps.length - 1] + 0.05);
      tap.movedAt = performance.now();
      showTapLine();
      return;
    }
    if (!tap.stamps.length) return;
    const t = tap.stamps.pop();
    const prev = tap.stamps[tap.stamps.length - 1];
    seekTo(Math.max(0, prev === undefined ? 0 : prev + 0.05, t - 3));
    tap.movedAt = performance.now();
    showTapLine();
  }

  function tapTick(v) {
    if (!v || (playerSnap && playerSnap.ad) || trackKey !== tap.key) return;
    const t = liveTime(v);
    if (t < 0 || v.seeking || performance.now() - tap.movedAt < 1500) return;
    // Rewound with the seek bar: the lines ahead get tapped again. Until the
    // next tap, undo brings them back — a jump to the start may be an accident.
    if (tap.stamps.length && t < tap.stamps[tap.stamps.length - 1] - 0.3) {
      if (!tap.lost) tap.lost = [...tap.stamps];
      while (tap.stamps.length && t < tap.stamps[tap.stamps.length - 1] - 0.3) tap.stamps.pop();
      showTapLine();
    }
    // Hold the song before the queue moves on and takes the unfinished work along.
    const dur = curDur || v.duration;
    if (!v.paused && dur && dur - t < 1) {
      v.pause();
      showTapLine('End of the song — undo, rewind, or finish here');
    }
  }

  function finishTap() {
    if (!tap || tap.stage !== 'tap' || tap.stamps.length < 2) return;
    tap.lines = tap.lines.slice(0, tap.stamps.length);
    tap.text = tap.lines.join('\n');
    drafts.delete(tap.key);
    tap.stage = 'done';
    adoptLyrics(tap.key, {
      synced: true, source: 'user',
      lines: tap.lines.map((text, i) => ({ time: tap.stamps[i], text })),
    });
    renderTap();
  }

  const tapHeld = new Set(); // keys whose press was a tap: their release is ours too
  function onTapKey(e) {
    if (e.type === 'keyup' && tapHeld.delete(e.code)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (!tap || tap.stage !== 'tap' || e.altKey || e.ctrlKey || e.metaKey) return;
    const hit = [' ', 'Enter', 'ArrowDown'].includes(e.key);
    const undo = ['Backspace', 'ArrowUp'].includes(e.key);
    if (!hit && !undo && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type !== 'keydown') return;
    tapHeld.add(e.code);
    if (e.repeat) return;
    if (hit) stampLine();
    else if (undo) undoStamp();
    else closeTap();
  }

  function deleteOwn(key) {
    if (!key || !own.has(key)) return;
    const active = !own.get(key).off;
    own.delete(key);
    persistOwn(key);
    if (active) { // back to a regular lookup
      cache.delete(key);
      settled.delete(key);
      manual.delete(key);
      checked.delete(key);
      if (appliedKey === key) appliedKey = null;
      schedule();
    }
    toast('Your synced lyrics were deleted');
  }

  // ---- Keyboard shortcuts ----
  function openLyricsTab() {
    const h = IS_YTM ? findLyricsHeader() : null;
    if (h && h.getClientRects().length && !isHeaderSelected(h)) h.click();
  }

  function onShortcut(e) {
    if (dead) return;
    if (e.key === 'Escape' && menuOpen()) {
      closeMenu();
      e.stopImmediatePropagation();
      return;
    }
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
    if (e.getModifierState && e.getModifierState('AltGraph')) return;
    const at = e.composedPath()[0];
    if (at && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName || ''))) return;
    // Option+letter types a symbol on a Mac — fall back to the physical key.
    const code = { Comma: ',', Period: '.' }[e.code] || (/^Key[A-Z]$/.test(e.code) ? e.code[3].toLowerCase() : '');
    const key = /^[a-z,.]$/i.test(e.key) ? e.key.toLowerCase() : code;
    const live = !!(root && root.isConnected);
    const actions = {
      l: () => (live ? (fullscreen ? exitFullscreen() : enterFullscreen()) : openLyricsTab()),
      p: () => (live ? togglePip() : openLyricsTab()),
      s: () => (live ? toggleFind() : openLyricsTab()),
      ',': () => nudge(-NUDGE_S),
      '.': () => nudge(NUDGE_S),
    };
    if (!Object.hasOwn(actions, key)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    actions[key]();
  }

  // ---- Bar icons (Material-style SVGs — unicode glyphs were illegible) ----
  const ICON_FS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>';
  const ICON_SEARCH = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z"/></svg>';
  const ICON_PIP = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M19 11h-8v6h8v-6zm-6 4h4v-2h-4v2zm8-12H3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h18a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 16H3V5h18v14z"/></svg>';
  const ICON_SYNC = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12 4V1L8 5l4 4V6a6 6 0 0 1 6 6 6 6 0 0 1-.59 2.66l1.46 1.46A8 8 0 0 0 20 12a8 8 0 0 0-8-8zm0 14a6 6 0 0 1-6-6 6 6 0 0 1 .59-2.66l-1.46-1.46A8 8 0 0 0 4 12a8 8 0 0 0 8 8v3l4-4-4-4v3z"/></svg>';
  const ICON_MORE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/></svg>';
  const ICON_CLOSE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';

  // ---- Document Picture-in-Picture ----
  const PIP_CSS =
    'html,body{height:100%}' +
    'body.ytml-pip{margin:0;background:#0a0a0d;overflow:hidden}' +
    'body.ytml-pip #ytml-plus-root{height:100vh!important;max-height:none!important;width:auto!important;padding-top:40px;padding-left:24px;padding-right:24px}' +
    'body.ytml-pip #ytml-plus-root .ytml-line{font-size:calc(19px * var(--ytml-fz, 1))}';

  function ensurePipButton() {
    if (!('documentPictureInPicture' in window)) return;
    if (!pipBtn) {
      pipBtn = document.createElement('button');
      pipBtn.id = 'ytml-plus-pip';
      pipBtn.type = 'button';
      pipBtn.innerHTML = ICON_PIP;
      pipBtn.title = 'Floating lyrics window (Alt+P)';
      pipBtn.setAttribute('aria-label', 'Open lyrics in a floating window');
      pipBtn.addEventListener('click', togglePip);
      // Warm the stylesheet cache early: requestWindow() needs transient user
      // activation, so the click path should not sit behind a message first.
      if (!pipCss && contextAlive()) {
        try {
          browserAPI.runtime.sendMessage({ type: 'pipCss' })
            .then(res => { if (res && res.ok) pipCss = res.css; })
            .catch(() => { /* noop */ });
        } catch { /* context invalidated between check and call */ }
      }
    }
    const bar = barParent();
    if (bar) bar.appendChild(pipBtn);
  }

  // Per-song "don't follow timings" switch: manually-picked lyrics that don't
  // match the video are more readable as static text than as a wrong karaoke.
  function ensureNsyncButton() {
    if (!nsyncBtn) {
      nsyncBtn = document.createElement('button');
      nsyncBtn.id = 'ytml-plus-nsync';
      nsyncBtn.type = 'button';
      nsyncBtn.innerHTML = ICON_SYNC;
      nsyncBtn.title = 'Toggle lyric line sync for this song';
      nsyncBtn.setAttribute('aria-label', 'Toggle lyric line sync for this song');
      nsyncBtn.addEventListener('click', toggleNsync);
    }
    const bar = barParent();
    if (bar) bar.appendChild(nsyncBtn);
    updateNsyncBtn();
  }

  function updateNsyncBtn() {
    if (!nsyncBtn) return;
    nsyncBtn.classList.toggle('ytml-visible', !!(lyrics && lyrics.synced));
    nsyncBtn.classList.toggle('ytml-off', !!(trackKey && nosync.has(trackKey)));
  }

  function toggleNsync() {
    if (!trackKey || !lyrics || !lyrics.synced) return;
    const off = !nosync.has(trackKey);
    if (off) nosync.add(trackKey);
    else nosync.delete(trackKey);
    persistNosync();
    const st = root ? root.scrollTop : 0;
    renderLines();
    if (root) root.scrollTop = st;
    updateJumpButton();
    updateFsVisibility();
    updateSyncChip();
    toast(off ? 'Lyrics shown without sync' : 'Line sync back on');
  }

  async function togglePip() {
    if (pipWin) {
      try { pipWin.close(); } catch { /* noop */ }
      return;
    }
    if (pipOpening || !root || !('documentPictureInPicture' in window)) return;
    if (fullscreen) exitFullscreen();
    pipOpening = true;
    try {
      if (!pipCss) {
        const res = await browserAPI.runtime.sendMessage({ type: 'pipCss' });
        if (!res || !res.ok) throw new Error('css fetch failed');
        pipCss = res.css;
      }
      const w = await documentPictureInPicture.requestWindow({ width: 360, height: 460 });
      pipWin = w;
      const style = w.document.createElement('style');
      style.textContent = pipCss + '\n' + PIP_CSS;
      w.document.head.appendChild(style);
      w.document.body.className = 'ytml-pip';
      w.document.documentElement.classList.toggle('ytml-nofill', !prefs.fill);
      w.document.body.appendChild(root);
      applyTextSize();
      w.document.addEventListener('keydown', onShortcut, true);
      showPipPlaceholder();
      if (pipBtn) pipBtn.classList.add('ytml-on');
      // Only the tracked window may trigger the restore — a superseded
      // window's pagehide must not steal root back from a live one.
      w.addEventListener('pagehide', () => { if (pipWin === w) onPipClosed(); });
    } catch (e) {
      if (pipWin) {
        try { pipWin.close(); } catch { /* noop */ }
        pipWin = null;
      }
      if (pipBtn) pipBtn.classList.remove('ytml-on');
      dbg('pip failed', e && e.message);
    } finally {
      pipOpening = false;
    }
    updateFsVisibility();
  }

  function onPipClosed() {
    pipWin = null;
    hidePipPlaceholder();
    if (pipBtn) pipBtn.classList.remove('ytml-on');
    if (root && panel && panel.isConnected && !fullscreen) {
      panel.appendChild(root);
      placeControls();
      applyTextSize();
      if (dispSynced() && activeIdx >= 0) {
        requestAnimationFrame(() => scrollToActive(activeIdx, 'auto'));
      }
    }
    updateFsVisibility();
  }

  function showPipPlaceholder() {
    if (!panel) return;
    hidePipPlaceholder();
    pipPh = document.createElement('div');
    pipPh.id = 'ytml-pip-ph';
    pipPh.className = 'ytml-status';
    pipPh.textContent = 'Lyrics in Picture-in-Picture — close the floating window to bring them back';
    panel.appendChild(pipPh);
  }

  function hidePipPlaceholder() {
    if (pipPh && pipPh.isConnected) pipPh.remove();
    pipPh = null;
  }

  function ensureSyncChip() {
    if (!syncChip) {
      syncChip = document.createElement('button');
      syncChip.id = 'ytml-plus-sync';
      syncChip.type = 'button';
      syncChip.title = 'Right-click a lyric line to re-sync it to this moment · click to reset the offset';
      syncChip.setAttribute('aria-label', 'Lyrics timing offset; activate to reset');
      syncChip.addEventListener('click', () => setOffset(0, true));
    }
    controlsParent().appendChild(syncChip);
    updateSyncChip();
  }

  function ensureToast() {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'ytml-plus-toast';
      toastEl.setAttribute('role', 'status');
    }
    controlsParent().appendChild(toastEl);
  }

  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('ytml-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('ytml-visible'), 2200);
  }

  function offsetFor(key) {
    return offsets.get(key) || 0;
  }

  // Display-effective sync: the provider may say "synced" while the user
  // disabled line tracking for this song (manually-picked lyrics that don't
  // line up are better shown as plain readable text).
  function dispSynced() {
    return !!(lyrics && lyrics.synced && !(trackKey && nosync.has(trackKey)));
  }

  function updateSyncChip() {
    if (!syncChip) return;
    const o = currentOffset;
    if (Math.abs(o) < 0.05 || (trackKey && nosync.has(trackKey))) {
      syncChip.classList.remove('ytml-visible');
      return;
    }
    syncChip.textContent = `↺ sync ${o > 0 ? '+' : ''}${o.toFixed(1)}s`;
    syncChip.classList.add('ytml-visible');
  }

  function setOffset(o, announce) {
    currentOffset = o;
    if (trackKey) {
      if (Math.abs(o) < 0.05) offsets.delete(trackKey);
      else offsets.set(trackKey, Math.round(o * 100) / 100);
      persistOffsets();
    }
    updateSyncChip();
    updateMenu();
    if (announce) toast(Math.abs(o) < 0.05 ? 'Sync offset reset' : `Lyrics shifted ${o > 0 ? '+' : ''}${o.toFixed(1)}s`);
  }

  function nudge(by) {
    if (!trackKey || !dispSynced()) return;
    setOffset(Math.round((currentOffset + by) * 100) / 100, true);
  }

  let offsetsLoaded = false;
  async function loadOffsets() {
    if (offsetsLoaded) return;
    offsetsLoaded = true;
    try {
      await browserAPI.storage.local.remove(['ytmlCache', 'ytmlCacheV2', 'ytmlCacheV3', 'ytmlCacheV4']); // stale caches: unverified or loosely matched lyrics
    } catch { /* storage unavailable */ }
    try {
      const obj = (await browserAPI.storage.local.get(STORE_OFFSETS))[STORE_OFFSETS];
      if (obj && typeof obj === 'object') {
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === 'number') offsets.set(k, v);
        }
      }
      const ns = (await browserAPI.storage.local.get(STORE_NOSYNC))[STORE_NOSYNC];
      if (ns && typeof ns === 'object') {
        for (const k of Object.keys(ns)) if (ns[k]) nosync.add(k);
      }
    } catch { /* storage unavailable */ }
    if (trackKey) {
      currentOffset = offsetFor(trackKey);
      updateSyncChip();
    }
  }

  let offsetsWriteTimer = null;
  function persistOffsets() {
    clearTimeout(offsetsWriteTimer);
    offsetsWriteTimer = setTimeout(async () => {
      try {
        const obj = Object.fromEntries(offsets);
        const keys = Object.keys(obj);
        if (keys.length > 500) {
          for (const k of keys.slice(0, keys.length - 500)) delete obj[k];
        }
        await browserAPI.storage.local.set({ [STORE_OFFSETS]: obj });
      } catch { /* storage unavailable */ }
    }, 400);
  }

  let nosyncWriteTimer = null;
  function persistNosync() {
    clearTimeout(nosyncWriteTimer);
    nosyncWriteTimer = setTimeout(async () => {
      try {
        const obj = {};
        for (const k of nosync) obj[k] = true;
        const keys = Object.keys(obj);
        if (keys.length > 500) {
          for (const k of keys.slice(0, keys.length - 500)) delete obj[k];
        }
        await browserAPI.storage.local.set({ [STORE_NOSYNC]: obj });
      } catch { /* storage unavailable */ }
    }, 400);
  }

  const ownReady = browserAPI.storage.local.get(STORE_OWN).then(res => {
    for (const [k, v] of Object.entries(res[STORE_OWN] || {})) if (v && v.data && !own.has(k)) own.set(k, v);
  }).catch(() => { /* storage unavailable */ });

  // One key at a time on top of what is stored: another tab may have saved
  // its own song meanwhile.
  let ownWrites = Promise.resolve();
  function persistOwn(key) {
    ownWrites = ownWrites.then(async () => {
      const all = (await browserAPI.storage.local.get(STORE_OWN))[STORE_OWN] || {};
      if (own.has(key)) all[key] = own.get(key);
      else delete all[key];
      await browserAPI.storage.local.set({ [STORE_OWN]: all });
    }).catch(() => toast('Could not save — browser storage is unavailable'));
  }

  let prefWrites = Promise.resolve();
  function savePrefs(patch) {
    Object.assign(prefs, patch);
    prefWrites = prefWrites.then(async () => {
      const cur = (await browserAPI.storage.local.get(STORE_PREFS))[STORE_PREFS];
      await browserAPI.storage.local.set({ [STORE_PREFS]: Object.assign({}, cur, patch) });
    }).catch(() => { /* storage unavailable */ });
  }

  const clampSize = v => Math.min(SIZE_MAX, Math.max(SIZE_MIN, Number(v) || 100));
  const sizePref = () => (pipWin ? 'sizePip' : fullscreen ? 'sizeFs' : 'sizePanel');

  // Set on the root itself so it travels with it into the floating window.
  function applyTextSize() {
    if (!root) return;
    const v = String(clampSize(prefs[sizePref()]) / 100);
    if (root.style.getPropertyValue('--ytml-fz') !== v) {
      root.style.setProperty('--ytml-fz', v);
      recenter();
    }
    updateMenu();
  }

  function recenter() {
    if (!root || !dispSynced() || Date.now() < suppressUntil) return;
    requestAnimationFrame(() => scrollToActive(activeIdx, 'auto'));
  }

  let prefsLoaded = false;
  let prefsReady = false; // stored prefs applied — `prefs` holds defaults until then
  async function loadPrefs() {
    if (prefsLoaded) return;
    prefsLoaded = true;
    try {
      const obj = (await browserAPI.storage.local.get(STORE_PREFS))[STORE_PREFS];
      if (obj && typeof obj === 'object') Object.assign(prefs, obj);
    } catch { /* storage unavailable */ }
    prefsReady = true;
    applyPrefFill();
    applyTextSize();
    translateLyrics(false);
  }

  function applyPrefFill() {
    document.documentElement.classList.toggle('ytml-nofill', !prefs.fill);
    if (pipWin && pipWin.document) {
      pipWin.document.documentElement.classList.toggle('ytml-nofill', !prefs.fill);
    }
  }

  try {
    browserAPI.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[STORE_PREFS]) {
        const was = prefs.translate;
        Object.assign(prefs, changes[STORE_PREFS].newValue || {});
        applyPrefFill();
        applyTextSize();
        if (prefs.translate !== was) translateLyrics(false);
      }
    });
  } catch { /* api unavailable */ }

  async function storedLyrics(key) {
    await ownReady;
    const mine = own.get(key);
    if (mine && !mine.off) return { data: mine.data, manual: true };
    if (storageMiss.has(key)) return undefined;
    try {
      const all = (await browserAPI.storage.local.get(STORE_LYRICS))[STORE_LYRICS] || {};
      const entry = all[key];
      if (!entry) {
        storageMiss.add(key);
        return undefined;
      }
      // YouTube Music's own plain text means the providers had nothing — a miss.
      const ttl = entry.data && entry.data.source !== 'ytm' ? TTL_LYRICS : TTL_NONE;
      if (Date.now() - (entry.ts || 0) > ttl) return undefined;
      return entry;
    } catch {
      return undefined;
    }
  }

  let storeWriteTimer = null;
  const pendingStoreWrites = new Map();
  function persistLyrics(key, data) {
    pendingStoreWrites.set(key, { data, ts: Date.now(), sig: askedSig.get(key), manual: manual.has(key) });
    storageMiss.delete(key);
    clearTimeout(storeWriteTimer);
    storeWriteTimer = setTimeout(async () => {
      try {
        const all = (await browserAPI.storage.local.get(STORE_LYRICS))[STORE_LYRICS] || {};
        for (const [k, v] of pendingStoreWrites) all[k] = v;
        pendingStoreWrites.clear();
        const keys = Object.keys(all);
        if (keys.length > STORE_CAP) {
          keys
            .sort((a, b) => (all[a].ts || 0) - (all[b].ts || 0))
            .slice(0, keys.length - STORE_CAP)
            .forEach(k => delete all[k]);
        }
        await browserAPI.storage.local.set({ [STORE_LYRICS]: all });
      } catch { /* storage unavailable */ }
    }, 400);
  }

  function renderStatus(text, actions = []) {
    if (!root) return;
    // update() calls this on every poll — rebuilding would swallow clicks.
    const shown = root.children.length === 1 && root.firstChild.dataset.status === text;
    if (!shown) {
      root.innerHTML = '';
      const el = document.createElement('div');
      el.className = 'ytml-status';
      el.dataset.status = text;
      el.textContent = text;
      if (actions.length) {
        const row = document.createElement('div');
        row.className = 'ytml-actions';
        row.append(...actions.map(([label, cb]) => mkButton(label, cb)));
        el.appendChild(row);
      }
      root.appendChild(el);
    }
    lyrics = null;
    lineEls = [];
    activeIdx = -1;
    updateJumpButton();
    updateFsVisibility();
  }

  function mkButton(label, cb, title) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ytml-btn';
    b.textContent = label;
    if (title) b.title = title;
    b.addEventListener('click', cb);
    return b;
  }

  function wordSpan(text, time, end) {
    const ws = document.createElement('span');
    ws.className = 'ytml-w';
    ws.textContent = text;
    ws.dataset.t = time;
    ws.dataset.e = end == null ? '' : end;
    return ws;
  }

  function renderLines() {
    root.innerHTML = '';
    root.scrollTop = 0; // innerHTML rebuild keeps the previous song's scroll
    lineEls = [];
    activeIdx = -1;
    waits = [];
    curWait = null;
    const sync = dispSynced();
    if (sync) addWait(-1);
    lyrics.lines.forEach((line, i) => {
      const el = document.createElement('div');
      if (!line.text && !sync) {
        el.className = 'ytml-gap';
      } else {
        el.className = 'ytml-line ' + (sync ? 'ytml-d3' : 'ytml-static');
        if (line.bg) el.classList.add('ytml-bg');
        el.style.setProperty('--i', Math.min(i, 30));
        if (sync && line.text) {
          if (line.words && line.words.length) {
            for (const w of line.words) {
              el.appendChild(wordSpan(w.text, w.time, w.end));
              el.appendChild(document.createTextNode(' '));
            }
          } else {
            // No word timings — spread the line's window across its words
            // proportionally to length, so the fill sweeps word by word.
            const next = lyrics.lines[i + 1];
            const end = line.end == null ? (next ? next.time : line.time + 4) : line.end;
            const span = Math.max(end - line.time, 0.4);
            const tokens = line.text.split(/(\s+)/);
            const totalChars = tokens.reduce((a, t) => a + (t.trim() ? t.length : 0), 0) || 1;
            let t = line.time;
            for (const tok of tokens) {
              if (!tok.trim()) {
                el.appendChild(document.createTextNode(tok));
                continue;
              }
              const dur = (tok.length / totalChars) * span;
              el.appendChild(wordSpan(tok, t, t + dur));
              t += dur;
            }
          }
          el.dataset.words = '1';
        } else {
          el.textContent = line.text || '♪';
        }
        if (sync) {
          el.setAttribute('role', 'button');
          el.tabIndex = 0;
          el.title = 'Seek to this line · right-click to re-sync';
          el.addEventListener('click', () => {
            seekTo(line.time + currentOffset + 0.02);
            suppressUntil = 0;
          });
          el.addEventListener('keydown', e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              el.click();
            }
          });
          el.addEventListener('contextmenu', e => {
            e.preventDefault();
            const v = getVideo();
            if (!v) return;
            // liveTime, not the raw element clock — during a transition the
            // element can still carry the previous song's tail position.
            const lt = liveTime(v);
            if (lt < 0) return;
            setOffset(lt - line.time, true);
          });
        }
      }
      lineEls.push(el);
      root.appendChild(el);
      if (sync) addWait(i);
    });
    const credit = document.createElement('div');
    credit.className = 'ytml-credit';
    if (lyrics.source === 'lrclib') {
      credit.innerHTML =
        'Lyrics: <a href="https://lrclib.net" target="_blank" rel="noopener noreferrer">LRCLIB</a>' +
        (lyrics.synced ? ' · synced' : ' · not synced');
    } else if (lyrics.source === 'lrccx') {
      credit.innerHTML =
        'Lyrics: <a href="https://lrc.cx" target="_blank" rel="noopener noreferrer">lrc.cx</a>' +
        (lyrics.wordSync ? ' · karaoke' : ' · synced');
    } else if (lyrics.source === 'user') {
      credit.textContent = 'Synced by you';
    } else {
      credit.textContent = lyrics.attribution || 'Source: YouTube Music';
    }
    if (lyrics.synced && !sync) credit.appendChild(document.createTextNode(' · sync off'));
    if (sync) {
      credit.appendChild(document.createTextNode(' · right-click a line to re-sync'));
    }
    root.appendChild(credit);
    updateMenu();
    translateLyrics(false);
  }

  // Register the instrumental break after line `i` (-1 = the intro), if there
  // is one worth counting down. Only real evidence counts: an empty line, or a
  // line whose end is known. Plain LRC does not say when a line stops.
  function addWait(i) {
    const { lines } = lyrics;
    const cur = lines[i];
    const next = lines[i + 1];
    if (cur && !cur.text) {
      // Several empty lines in a row are one break; each takes the count over.
      let first = i;
      while (first > 0 && !lines[first - 1].text) first--;
      const sung = lines.slice(i + 1).find(l => l.text);
      if (!sung || sung.time - lines[first].time < WAIT_MIN_S) return;
      pushWait(lineEls[i], false, cur.time, sung.time);
      return;
    }
    const from = cur ? cur.end : 0;
    if (from == null || !next || !next.text || next.time - from < WAIT_MIN_S) return;
    const el = document.createElement('div');
    el.className = 'ytml-wait';
    el.textContent = '♪';
    root.appendChild(el);
    pushWait(el, true, from, next.time);
  }

  function pushWait(el, row, from, to) {
    const num = document.createElement('span');
    num.className = 'ytml-wait-n';
    el.appendChild(num);
    waits.push({ el, num, row, from, to });
  }

  function updateWait(t) {
    let w = null;
    for (const x of waits) if (t >= x.from && t < x.to) w = x;
    if (w !== curWait) {
      if (curWait) {
        curWait.el.classList.remove('ytml-waiting');
        curWait.num.textContent = '';
      }
      curWait = w;
      if (w) {
        w.el.classList.add('ytml-waiting');
        if (w.row && Date.now() >= suppressUntil) centerOn(w.el, 'smooth');
      }
    }
    if (!w) return;
    const left = String(Math.ceil(w.to - t));
    if (w.num.textContent !== left) w.num.textContent = left;
  }

  function maybeAutoOpen(key) {
    if (!prefs.autoOpen || !AUTOOPEN_ONCE || autoOpened.has(key) || userNavigated.has(key)) return;
    const h = findLyricsHeader();
    if (!h || isHeaderSelected(h)) return;
    autoOpened.add(key);
    dbg('auto-opening lyrics tab');
    try {
      h.click();
    } catch { /* fall through to manual select */ }
    setTimeout(() => {
      if (!dead && !isHeaderSelected(h) && !userNavigated.has(key)) manualSelectLyrics(h);
    }, 300);
  }

  // While another tab is selected there is no panel to render into, so the
  // regular lookup never runs. Auto-open has to look the song up first to know
  // whether synced lyrics exist. Needs the bridge's videoId: DOM metadata can
  // describe an ad.
  function autoOpenLookup(track, cached) {
    if (!IS_YTM || !prefsReady || !prefs.autoOpen || !track.videoId) return;
    if (autoOpened.has(track.key) || userNavigated.has(track.key) || nosync.has(track.key)) return;
    const h = findLyricsHeader();
    if (!h || isHeaderSelected(h) || !h.getClientRects().length) return;
    if (cached && cached.synced) maybeAutoOpen(track.key);
    else if (!settled.has(track.key)) requestLyrics(track);
  }

  function applyResult(res) {
    if (!res || res === 'none') {
      lastResult = null;
      teardown();
      return;
    }
    if (res.instrumental) {
      lastResult = null;
      lyrics = null;
      renderStatus('♪ Instrumental');
      return;
    }
    lastResult = res;
    lyrics = res;
    dbg('apply:', trackKey, res.lines.length, 'lines,', res.synced ? 'synced' : 'plain', '· src:', res.source);
    // Provider lyrics are timed to the song version; when a music video is
    // playing, its segmentMap corrects for intro/outro/cut differences.
    // Lyrics synced by the user were timed against this very video.
    if (res.synced && res.source !== 'user' && currentMeta && currentMeta.isVideo && currentMeta.segMap && currentMeta.segMap.length) {
      lyrics = applySegMap(res, currentMeta.segMap);
      segMapApplied = true;
      dbg('segMap applied:', currentMeta.segMap.length, 'segments');
    }
    renderLines();
    if (wantLineAnim && root) {
      wantLineAnim = false;
      root.classList.add('ytml-anim');
      clearTimeout(animTimer);
      // enough for the longest staggered line to finish, then disarm — the
      // class must not survive into a reparent or lines re-animate there.
      animTimer = setTimeout(() => {
        if (root) root.classList.remove('ytml-anim');
      }, lyrics.lines.length * 28 + 700);
    }
    if (dispSynced()) {
      const v = getVideo();
      if (v) {
        const lt = liveTime(v);
        const t = lt < 0 ? -1 : lt - currentOffset;
        setActive(binarySearch(lyrics.lines, t));
        scrollToActive(activeIdx, 'auto');
      }
      maybeAutoOpen(trackKey);
    }
    updateJumpButton();
    updateSyncChip();
    updateFsVisibility();
    applyTint();
  }

  function updateFsVisibility() {
    const has = !!(lyrics && lyrics.lines && lyrics.lines.length);
    if (fsBtn) fsBtn.classList.toggle('ytml-visible', has);
    if (pipBtn) pipBtn.classList.toggle('ytml-visible', has || !!pipWin);
    updateNsyncBtn();
  }

  function nativeFallback(track) {
    // Prefer lyrics sniffed from YouTube Music's own /browse response. Look up
    // by THIS track's id — the bridge's videoId can already be the next song
    // while an in-flight fetch resolves (trackKey lags the snap).
    const sniffed = track ? sniffedLyrics.get(track.videoId) : null;
    if (sniffed && sniffed.text) return ytmLyricsResult(sniffed.text, sniffed.source);

    const page = getPage();
    const shelf = page && page.querySelector(SEL.shelf);
    if (!shelf) return null;
    // The shelf renders the *currently playing* song and YTM rebuilds the tab
    // panel asynchronously — around a transition it can still show the previous
    // song's lyrics. Only trust it while getTrack() still resolves this track
    // (works for both bridge-keyed and DOM-keyed tracks) AND fresh player-page
    // DOM was added around this track's start.
    if (!track) return null;
    const cur = getTrack();
    if (!cur || cur.key !== track.key) return null;
    if (pageDomAt < trackChangedAt - 800) return null;
    const desc = shelf.querySelector('.description') || shelf.querySelector('#description') || shelf;
    const text = (desc.innerText || '').trim();
    if (!text || text.split('\n').filter(l => l.trim()).length < 2) return null;
    const attr = shelf.querySelector('.footer') || shelf.querySelector('.attribution');
    return {
      synced: false,
      lines: text.split('\n').map(t => ({ text: t.trim() })),
      source: 'ytm',
      attribution: attr ? attr.innerText.trim() : 'Source: YouTube Music',
    };
  }

  function applyTint() {
    if (!root) return;
    const url = artworkUrl().replace(/=w600-h600/, '=w64-h64');
    if (!url) {
      root.style.removeProperty('--ytml-tint');
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 6;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, 6, 6);
        const d = ctx.getImageData(0, 0, 6, 6).data;
        let r = 0, g = 0, b = 0;
        const n = d.length / 4;
        for (let i = 0; i < d.length; i += 4) {
          r += d[i];
          g += d[i + 1];
          b += d[i + 2];
        }
        const rgb = `${(r / n) | 0}, ${(g / n) | 0}, ${(b / n) | 0}`;
        if (root && root.isConnected) root.style.setProperty('--ytml-tint', `rgba(${rgb}, 0.22)`);
        if (fsWrap) fsWrap.style.setProperty('--ytml-tint', `rgba(${rgb}, 0.5)`);
      } catch { /* canvas tainted by CORS; default tint stays */ }
    };
    img.src = url;
  }

  function requestLyrics(track) {
    if (inflight.has(track.key) || Date.now() < (retryAfter.get(track.key) || 0)) return;
    inflight.add(track.key);
    fetchTrack(track).then(() => {
      inflight.delete(track.key);
      if (!dead) update();
    });
  }

  // Right after a track change only the player's own title/channel are known;
  // the queue metadata (verified artist, album) follows within a second.
  async function withMeta(track) {
    const until = performance.now() + META_WAIT_MS;
    while (track.videoId && !track.artistTrusted && !sniffedMeta.has(track.videoId) && performance.now() < until) {
      await new Promise(r => setTimeout(r, 100));
    }
    const now = getTrack();
    return now && now.key === track.key ? now : track;
  }

  // YouTube's own lyrics for this video arrive on their own schedule. When they
  // turn out to be a different text than the match on screen, the match is the
  // wrong song: look again with them as reference, or fall back to them.
  async function checkAgainstNative(videoId) {
    const key = `v:${videoId}`;
    const native = sniffedLyrics.get(videoId);
    const data = cache.get(key);
    if (!native || !native.text || !data || !data.lines || data.source === 'ytm' || data.instrumental) return;
    if (!settled.has(key) || manual.has(key) || checked.has(key)) return;
    checked.add(key);
    try {
      const b = data.lines.map(l => l.text).join('\n');
      const verdict = await browserAPI.runtime.sendMessage({ type: 'checkLyrics', a: native.text, b });
      if (!verdict || verdict.same !== false) return;
      const track = getTrack();
      let better = null;
      if (track && track.key === key) {
        const res = await browserAPI.runtime.sendMessage({ type: 'fetchLyrics', track: { ...track, reference: native.text } });
        better = res && res.data;
      }
      if (manual.has(key)) return;
      better = better || ytmLyricsResult(native.text, native.source);
      if (!better) return;
      dbg('wrong match replaced:', key, '→', better.source);
      cache.set(key, better);
      persistLyrics(key, better);
      if (appliedKey === key) appliedKey = null;
      schedule();
    } catch { /* background unavailable — keep what we have */ }
  }

  async function fetchTrack(track) {
    // Sniffed native lyrics may already be cached as an interim — keep them.
    if (!cache.has(track.key)) cache.set(track.key, 'pending');
    try {
      const stored = await storedLyrics(track.key);
      if (settled.has(track.key)) return;
      if (stored && stored.manual) manual.add(track.key);
      if (stored && (stored.manual || !sigImproved(stored.sig, trackSig(track)) || !track.artistTrusted)) {
        settled.add(track.key);
        if (stored.sig) askedSig.set(track.key, stored.sig);
        cache.set(track.key, stored.data || nativeFallback(track) || 'none');
        if (appliedKey === track.key) appliedKey = null;
        checkAgainstNative(track.videoId);
        return;
      }
      track = await withMeta(track);
      const native = sniffedLyrics.get(track.videoId);
      const res = missed.get(track.key) === trackSig(track) ? { ok: true, data: null } : await browserAPI.runtime.sendMessage({
        type: 'fetchLyrics',
        track: { ...track, reference: (native && native.text) || '' },
      });
      if (settled.has(track.key)) return; // picked by hand meanwhile
      if (res && res.ok) {
        settled.add(track.key);
        askedSig.set(track.key, trackSig(track));
        if (native && native.text) checked.add(track.key);
        // Everything nativeFallback reads is keyed/checked by track.videoId, so
        // a mid-fetch track change still caches the right song under track.key.
        const data = res.data || nativeFallback(track) || null;
        const val = data || 'none';
        cache.set(track.key, val);
        // Persist misses only for trustworthy metadata — a degraded-field miss
        // (channel-name artist, meta not yet sniffed) stays session-only so a
        // better-formed later query isn't locked out for the miss TTL.
        if (data || track.artistTrusted !== false) persistLyrics(track.key, data);
        // A real result upgrades whatever interim/native lyrics are showing.
        if (appliedKey === track.key) appliedKey = null;
        const m = res.data && res.data.match;
        dbg(`match: asked "${track.title}" · "${track.artist}" ${track.duration}s trusted=${!!track.artistTrusted} → ` +
          (m ? `"${m.title}" · "${m.artist}" ${m.duration || '?'}s cost=${m.cost} (${res.data.source})` : 'nothing'));
        checkAgainstNative(track.videoId);
      } else {
        // Keep lyrics the sniffer cached while the provider fetch was in
        // flight — only delete the 'pending' marker we set ourselves.
        if (cache.get(track.key) === 'pending') cache.delete(track.key);
        const tries = (fetchRetries.get(track.key) || 0) + 1;
        fetchRetries.set(track.key, tries);
        if (tries >= MAX_FETCH_RETRIES) {
          settled.add(track.key);
          if (!cache.has(track.key)) {
            cache.set(track.key, 'none');
            askedSig.set(track.key, trackSig(track));
          }
          dbg('gave up fetching', track.key);
        } else {
          retryAfter.set(track.key, Date.now() + Math.min(3000 * 2 ** (tries - 1), 30000));
        }
      }
    } catch {
      if (cache.get(track.key) === 'pending') cache.delete(track.key);
      retryAfter.set(track.key, Date.now() + 8000);
    }
  }

  // Look the queued song up while the current one plays, so its lyrics are there
  // the moment it starts. Under the same conditions as a regular lookup: lyrics
  // on screen, or auto-open on.
  async function prefetchNext() {
    const id = playerSnap && playerSnap.nextId;
    if (dead || !IS_YTM || !id || playerSnap.ad || prefetched.has(id) || !prefsReady) return;
    if (!settled.has(trackKey) || performance.now() - trackChangedAt < PREFETCH_AFTER_MS) return;
    if (!panel && !prefs.autoOpen) return;
    const meta = sniffedMeta.get(id);
    const key = `v:${id}`;
    if (!meta || !meta.title || !meta.artist || !meta.durationMs || inflight.has(key) || settled.has(key)) return;
    prefetched.add(id);
    inflight.add(key); // the regular lookup waits for this one instead of repeating it
    try {
      if (await storedLyrics(key)) return;
      const track = {
        title: meta.title, artist: meta.artist, album: meta.album || '',
        duration: Math.round(meta.durationMs / 1000), key, videoId: id, artistTrusted: !meta.isVideo,
      };
      const res = await browserAPI.runtime.sendMessage({ type: 'fetchLyrics', track });
      // A miss stays open: YouTube's own lyrics can still turn up when it plays.
      if (res && res.ok && !res.data) missed.set(key, trackSig(track));
      if (!res || !res.ok || !res.data || settled.has(key)) return;
      cache.set(key, res.data);
      settled.add(key);
      askedSig.set(key, trackSig(track));
      persistLyrics(key, res.data);
      dbg('prefetched:', key, '|', track.title, '·', track.artist);
    } catch { /* the regular lookup will try again */ } finally {
      inflight.delete(key);
      schedule();
    }
  }

  async function update() {
    if (dead) return;
    if (!contextAlive()) {
      die();
      return;
    }
    // A stalled bridge (player rebuilt, getVideoData empty) stops emitting but
    // leaves its last snapshot standing — expire it so a frozen videoId can't
    // keep the old song's key alive against the new media element.
    if (playerSnap && Date.now() - playerSnap.t > 5000) playerSnap = null;
    // Freeze during ads on both hosts — getVideoData() can carry the ad
    // creative's id, and resolving it as a track would wipe the panel and
    // send provider lookups for ad metadata.
    // The bridge has no snapshot yet during a pre-roll, so check the DOM too.
    if ((playerSnap && playerSnap.ad) || document.querySelector('#movie_player.ad-showing')) {
      dbgOnce('adfreeze', 'ad freeze');
      return;
    }
    if (IS_YT) {
      // Stay invisible outside watch pages and when disabled.
      if (!prefs.yt || location.pathname !== '/watch') {
        dbgOnce('inact:' + location.pathname + ':' + prefs.yt, 'yt: inactive', { yt: prefs.yt, path: location.pathname });
        teardown();
        return;
      }
      ensureYtCtrlBtn();
    }
    const track = getTrack();
    if (!track) {
      // Snap already moved to a new videoId but the track isn't resolvable
      // yet (no duration) — the old song's lines must not linger meanwhile.
      // trackKey deliberately stays put: when the track resolves, the normal
      // track-change branch still has to run its full reset for this key.
      if (playerSnap && playerSnap.videoId && trackKey && trackKey !== `v:${playerSnap.videoId}`) {
        trackChangedAt = performance.now();
        resetTrackState();
        appliedKey = null;
        lyrics = null;
        lineEls = [];
        if (root) renderStatus('Loading lyrics…');
      }
      if (IS_YT) dbgOnce('nt:' + (playerSnap && playerSnap.videoId), 'yt: no track', { snap: !!playerSnap });
      return;
    }
    if (IS_YT) refreshYtCtrlBtn(track);
    if (IS_YT && !track.isMusic && !ytForced.has(track.key)) {
      dbgOnce('nm:' + track.key, 'yt: not music —', { cat: playerSnap && playerSnap.category, mvt: playerSnap && playerSnap.mvType, author: playerSnap && playerSnap.artist, music: track.meta && track.meta.music });
      teardown();
      return;
    }
    if (IS_YT && (ytCardHidden || ytDismissed.has(track.key))) {
      teardown();
      return;
    }
    // Ask the MAIN-world sniffer for a WEB_REMIX /next — the counterpart
    // segmentMap corrects song-timed lyrics onto a music video's timeline.
    // On YTM this matters on auto-advance: the queue prefetches the next
    // track without a /next request, so meta (and segMap) never gets sniffed.
    const needProbe = track.videoId && ytProbeKey !== track.key &&
      (IS_YT || !track.meta || (track.meta.isVideo && !(track.meta.segMap && track.meta.segMap.length)));
    if (needProbe) {
      ytProbeKey = track.key;
      try {
        document.dispatchEvent(new CustomEvent('ytml-probe', { detail: JSON.stringify({ videoId: track.videoId }) }));
      } catch { /* noop */ }
    }
    forceEnableLyricsTab();

    // Track change wipes ALL per-song state before ANY cached-lyrics branch —
    // an early return below must never run against the previous song's key:
    // async sniffed/meta handlers, manual search and cache writes all hang
    // off trackKey, so it has to move first or results land under the old key.
    if (track.key !== trackKey) {
      dbg('track:', trackKey, '→', track.key, '|', track.title, '·', track.artist, `(${track.duration}s)`);
      trackKey = track.key;
      resetTrackState();
      appliedKey = null;
      currentMeta = track.meta || null;
      lastResult = null;
      segMapApplied = false;
      wantLineAnim = true;
      lyrics = null;
      lineEls = [];
      curTitle = track.title || '';
      curArtist = track.artist || '';
      curDur = track.duration || 0;
      currentOffset = offsetFor(track.key);
      trackChangedAt = performance.now();
      updateSyncChip();
      updateMenu();
      if (fullscreen) updateFsMeta();
      if (tap && tap.key !== trackKey && tap.stage !== 'share') {
        const { key } = tap;
        closeTap();
        if (drafts.has(key)) toast('Song changed — your sync is kept as a draft until you close the tab');
      }
    }

    // The result was queried with whatever metadata was available at the time.
    // If that has since improved (queue meta landed, real artist resolved), take
    // another shot — a wrong match is as stale as a miss.
    if (settled.has(track.key) && !manual.has(track.key) &&
        sigImproved(askedSig.get(track.key), trackSig(track)) &&
        (requeries.get(track.key) || 0) < MAX_REQUERIES) {
      requeries.set(track.key, (requeries.get(track.key) || 0) + 1);
      askedSig.delete(track.key);
      settled.delete(track.key);
      checked.delete(track.key);
      if (cache.get(track.key) === 'none') cache.delete(track.key);
    }
    const cached = cache.get(track.key);
    if (cached === 'none') {
      if ((IS_YT || forcedLyricsSelected() || (lyricsTabSelected() && !nativeShelfHasText())) && ensureUI()) {
        renderStatus('No lyrics found for this song', [
          ['Search', () => { if (!findEl || !findEl.classList.contains('ytml-visible')) toggleFind(); }],
          ['Sync lyrics yourself', openTap],
        ]);
        return;
      } else {
        teardown();
        return;
      }
    }
    if (!ensureUI()) {
      teardown();
      autoOpenLookup(track, cached);
      return;
    }
    // Runs for sniffed interim lyrics too: they must not stop the providers
    // from being asked for a synced version.
    if (!settled.has(track.key)) requestLyrics(track);
    if (cached === undefined || cached === 'pending') {
      // While a fetch is in flight the previous song's lyrics must not stay
      // on screen syncing to the new song's clock.
      if (appliedKey !== track.key) renderStatus('Loading lyrics…');
      return;
    }
    if (appliedKey !== track.key) {
      appliedKey = track.key;
      applyResult(cached);
    }
  }

  function binarySearch(lines, t) {
    let lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].time <= t) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  function setActive(idx) {
    if (idx === activeIdx) return;
    if (activeIdx >= 0 && lineEls[activeIdx]) lineEls[activeIdx].style.removeProperty('--p');
    activeIdx = idx;
    lineEls.forEach((el, i) => {
      el.classList.remove('ytml-active', 'ytml-d1', 'ytml-d2', 'ytml-d3');
      el.classList.add(i === idx ? 'ytml-active' : `ytml-d${Math.min(Math.abs(i - idx), 3)}`);
      if (i !== idx) el.style.removeProperty('--p');
    });
  }

  function paintProgress(el, p) {
    const q = Math.round(p * 200) / 200;
    if (el._p !== q) {
      el._p = q;
      el.style.setProperty('--p', q);
    }
  }

  function paintWords(el, t) {
    const kids = el.children;
    for (const ws of kids) {
      if (!ws.dataset || ws.dataset.t === undefined) continue;
      const start = Number(ws.dataset.t);
      const end = ws.dataset.e === '' ? start + 0.4 : Number(ws.dataset.e);
      paintProgress(ws, Math.min(1, Math.max(0, (t - start) / Math.max(end - start, 0.08))));
    }
  }

  // Best-known playback position in seconds, or -1 for "before the first
  // line". During auto-advance the media element's clock/duration still
  // belong to the previous song for a while — occasionally they never
  // recover — while the bridge's logical position flips atomically with
  // videoId. The element wins when it agrees with the bridge (it seeks
  // instantly); otherwise the bridge position keeps sync alive.
  function liveTime(v) {
    const now = performance.now();
    let expected = null;
    if (playerSnap && !playerSnap.ad && isFinite(playerSnap.currentTime) &&
        isFinite(playerSnap.t) && Date.now() - playerSnap.t < 3000 &&
        trackKey === `v:${playerSnap.videoId}` &&
        // videoId and currentTime are sampled from different sources — during
        // a swap a snapshot can carry the new id with the old tail's clock.
        !(isFinite(playerSnap.duration) && playerSnap.currentTime > playerSnap.duration + 0.5)) {
      expected = playerSnap.currentTime + (playerSnap.playing ? (Date.now() - playerSnap.t) / 1000 : 0);
    }
    if (v && isFinite(v.currentTime)) {
      if (v.currentTime !== lastVideoTime) {
        lastVideoTime = v.currentTime;
        lastTimeChange = now;
      }
      // currentTime can only exceed the loaded media's duration while the
      // element still carries the previous track's tail across a transition.
      const pastEnd = isFinite(v.duration) && v.duration > 0 && v.currentTime > v.duration + 0.5;
      // A position frozen right after a track change is the old tail too —
      // a live position keeps moving. (Window-bounded so a paused song is
      // never mistaken for it.)
      const frozenTail = v.currentTime > 0 && trackChangedAt && now - trackChangedAt < 4000 && now - lastTimeChange > 700;
      // Element far from the bridge position = not the live media (old
      // tail, or a fresh element stuck at 0 while the song plays). Seek
      // events re-emit the snap immediately, so live seeks never diverge.
      const offSnap = expected != null && !v.seeking && Math.abs(v.currentTime - expected) > 4;
      if (!pastEnd && !frozenTail && !offSnap) return v.currentTime;
      dbgOnce('stale:' + trackKey, 'stale element time', v.currentTime.toFixed(1), 'vs logical', expected == null ? 'n/a' : expected.toFixed(1));
    }
    return expected != null ? expected : -1;
  }

  function scrollToActive(idx, behavior = 'smooth') {
    if (!root) return;
    // idx=-1 = intro before the first line: a stale scroll position (e.g. an
    // apply that ran while currentTime still reported the previous song's
    // tail) must scroll back to the top instead of staying put.
    if (idx < 0) {
      root.scrollTo({ top: 0, behavior });
      return;
    }
    if (lineEls[idx]) centerOn(lineEls[idx], behavior);
  }

  function centerOn(el, behavior) {
    const top = el.offsetTop - root.clientHeight / 2 + el.clientHeight / 2;
    root.scrollTo({ top: Math.max(0, top), behavior });
  }

  function tick() {
    try {
      const v = getVideo();
      if (fullscreen && v && fsFillEl) {
        const lt = liveTime(v);
        const dur = curDur || (isFinite(v.duration) ? v.duration : 0);
        fsFillEl.style.transform = `scaleX(${dur ? Math.max(0, lt) / dur : 0})`;
        fsCurEl.textContent = fmtTime(Math.max(0, lt));
        fsDurEl.textContent = fmtTime(dur);
        if (v.paused !== fsPaused) {
          fsPaused = v.paused;
          fsPlayEl.innerHTML = v.paused ? SVG_PLAY : SVG_PAUSE;
        }
      }
      if (tap && tap.stage === 'tap') tapTick(v);
      // appliedKey lags the snap across a track change — while it still
      // points at the previous song, don't let its lines highlight/scroll
      // against the new song's clock (update() re-renders within ~250ms).
      const liveKey = playerSnap && playerSnap.videoId ? `v:${playerSnap.videoId}` : trackKey;
      if (root && root.isConnected && lyrics && dispSynced() && appliedKey === liveKey && !document.hidden && v && !(playerSnap && playerSnap.ad)) {
        const lt = liveTime(v);
        const t = lt < 0 ? -1 : lt - currentOffset;
        const idx = binarySearch(lyrics.lines, t);
        if (idx !== activeIdx) {
          setActive(idx);
          if (Date.now() >= suppressUntil) scrollToActive(idx);
          updateJumpButton();
        }
        updateWait(t);
        const el = idx >= 0 ? lineEls[idx] : null;
        if (el && prefs.fill) {
          if (el.dataset.words) {
            paintWords(el, t);
          } else {
            const cur = lyrics.lines[idx];
            const nxt = lyrics.lines[idx + 1];
            const end = nxt ? nxt.time : cur.time + 4;
            paintProgress(el, Math.min(1, Math.max(0, (t - cur.time) / Math.max(end - cur.time, 0.5))));
          }
        }
      }
    } finally {
      if (!dead) requestAnimationFrame(tick);
    }
  }

  const SVG_PLAY = '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
  const SVG_PAUSE = '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
  const SVG_PREV = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M6 6h2v12H6zM18 6l-8.5 6L18 18z"/></svg>';
  const SVG_NEXT = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M16 6h-2v12h2zM6 6l8.5 6L6 18z"/></svg>';
  const PREV_SELS = ['ytmusic-player-bar .previous-button', '.previous-button'];
  const NEXT_SELS = ['ytmusic-player-bar .next-button', '.next-button'];

  function buildFsUI() {
    if (fsWrap) return;
    fsWrap = document.createElement('div');
    fsWrap.id = 'ytml-fswrap';

    const side = document.createElement('div');
    side.id = 'ytml-fs-side';
    fsArtEl = document.createElement('img');
    fsArtEl.id = 'ytml-fs-art';
    fsArtEl.alt = '';
    fsArtEl.draggable = false;
    fsTitleEl = document.createElement('div');
    fsTitleEl.id = 'ytml-fs-title';
    fsArtistEl = document.createElement('div');
    fsArtistEl.id = 'ytml-fs-artist';
    fsAlbumEl = document.createElement('div');
    fsAlbumEl.id = 'ytml-fs-album';
    side.append(fsArtEl, fsTitleEl, fsArtistEl, fsAlbumEl);

    fsStage = document.createElement('div');
    fsStage.id = 'ytml-fs-stage';

    fsBarEl = document.createElement('div');
    fsBarEl.id = 'ytml-fs-bar';

    const mkBtn = (label, svg, cb) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ytml-fs-cbtn';
      b.innerHTML = svg;
      b.setAttribute('aria-label', label);
      b.addEventListener('click', cb);
      return b;
    };
    const prev = mkBtn('Previous track', SVG_PREV, () => {
      if (!(playerSnap && bridgeCmd('previous'))) clickYtmButton(PREV_SELS);
    });
    fsPlayEl = mkBtn('Play / pause', SVG_PAUSE, () => {
      if (playerSnap) bridgeCmd('play-pause');
      else {
        const v = getVideo();
        if (v) v.paused ? v.play() : v.pause();
      }
    });
    fsPlayEl.id = 'ytml-fs-play';
    const next = mkBtn('Next track', SVG_NEXT, () => {
      if (!(playerSnap && bridgeCmd('next'))) clickYtmButton(NEXT_SELS);
    });

    fsCurEl = document.createElement('span');
    fsCurEl.className = 'ytml-fs-time';
    fsCurEl.textContent = '0:00';
    fsDurEl = document.createElement('span');
    fsDurEl.className = 'ytml-fs-time';
    fsDurEl.textContent = '0:00';

    const trackBox = document.createElement('div');
    trackBox.className = 'ytml-fs-trackbox';
    trackBox.setAttribute('role', 'slider');
    trackBox.setAttribute('aria-label', 'Seek');
    const rail = document.createElement('div');
    rail.className = 'ytml-fs-rail';
    fsFillEl = document.createElement('div');
    fsFillEl.id = 'ytml-fs-fill';
    rail.appendChild(fsFillEl);
    trackBox.appendChild(rail);

    const seekFromEvent = e => {
      const v = getVideo();
      if (!v || !isFinite(v.duration) || !v.duration) return;
      const r = rail.getBoundingClientRect();
      const frac = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      if (playerSnap) bridgeCmd('seek', frac * v.duration);
      else v.currentTime = frac * v.duration;
    };
    trackBox.addEventListener('pointerdown', e => {
      e.preventDefault();
      trackBox.setPointerCapture(e.pointerId);
      seekFromEvent(e);
      const move = ev => seekFromEvent(ev);
      trackBox.addEventListener('pointermove', move);
      trackBox.addEventListener('pointerup', () => trackBox.removeEventListener('pointermove', move), { once: true });
      trackBox.addEventListener('pointercancel', () => trackBox.removeEventListener('pointermove', move), { once: true });
    });

    fsBarEl.append(prev, fsPlayEl, next, fsCurEl, trackBox, fsDurEl);
    fsStage.appendChild(fsBarEl);
    fsWrap.append(side, fsStage);
  }

  function updateFsMeta() {
    if (!fsWrap) return;
    const t = getTrack();
    if (!t) return;
    fsTitleEl.textContent = t.title;
    fsArtistEl.textContent = t.artist;
    const byline = firstSel(SEL.byline);
    const parts = byline ? byline.textContent.split('•').map(s => s.trim()).filter(Boolean) : [];
    const alb = t.album || (currentMeta && currentMeta.album) || '';
    const rest = parts.slice(1).filter(p => !alb || p !== alb);
    fsAlbumEl.textContent = [alb, ...rest].filter(Boolean).join(' · ') || parts.slice(1).join(' · ');
    const url = artworkUrl();
    if (url && fsArtEl.getAttribute('src') !== url) fsArtEl.src = url;
    applyTint();
  }

  function enterFullscreen() {
    if (!root || !lyrics || !lyrics.lines || !lyrics.lines.length) return;
    if (pipWin) {
      try { pipWin.close(); } catch { /* noop */ }
    }
    fullscreen = true;
    buildFsUI();
    root.classList.remove('ytml-anim');
    fsStage.insertBefore(root, fsBarEl);
    document.body.appendChild(fsWrap);
    document.body.classList.add('ytml-fs');
    closeTap();
    updateFsMeta();
    placeControls();
    applyTextSize();
    wakeCursor();
    if (dispSynced() && activeIdx >= 0) {
      requestAnimationFrame(() => scrollToActive(activeIdx, 'auto'));
    }
  }

  function wakeCursor() {
    document.body.classList.remove('ytml-idlecur');
    clearTimeout(cursorTimer);
    if (fullscreen) {
      cursorTimer = setTimeout(() => document.body.classList.add('ytml-idlecur'), 2600);
    }
  }

  let poll = null;
  let observer = null;
  let pageDomAt = 0;

  function contextAlive() {
    try {
      return !!browserAPI.runtime.id;
    } catch {
      return false;
    }
  }

  function die() {
    dead = true;
    teardown();
    if (observer) observer.disconnect();
    if (poll) clearInterval(poll);
  }

  function schedule() {
    if (scheduled || dead) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      update();
    }, 250);
  }

  observer = new MutationObserver(muts => {
    for (const m of muts) {
      if (m.type === 'attributes') {
        const t = m.target;
        if (IS_YTM && t && t.closest && t.closest('ytmusic-player-page')) return schedule();
        continue;
      }
      if (root && !root.isConnected && !fullscreen) return schedule();
      // On youtube.com the 800ms poll covers #secondary appearing; skip the
      // ancestor walk — YouTube's DOM churn makes it wasteful.
      if (!IS_YTM) continue;
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if ((n.id && String(n.id).startsWith('ytml')) || (n.closest && n.closest('[id^="ytml"], [class*="ytml"]'))) continue;
        if (n.closest && n.closest('ytmusic-player-page')) {
          pageDomAt = performance.now();
          return schedule();
        }
      }
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden', 'selected', 'iron-selected', 'aria-selected', 'class'],
  });

  document.addEventListener('click', e => {
    if (dead) return;
    const t = e.target;
    if (!t || !t.closest) return;
    if (!t.closest('ytmusic-player-page tp-yt-paper-tabs')) return;
    const header = t.closest('tp-yt-paper-tab, [role="tab"]');
    if (header && !isLyricsLabel(header)) {
      if (trackKey) userNavigated.add(trackKey);
      teardown();
      return;
    }
    if (header && header.dataset.ytmlForced === '1' && !isHeaderSelected(header)) {
      setTimeout(() => {
        if (!dead && !isHeaderSelected(header)) manualSelectLyrics(header);
      }, 300);
    }
    schedule();
  }, true);

  // Window + capture: ahead of YouTube's own hotkeys on the same keys.
  window.addEventListener('keydown', onTapKey, true);
  window.addEventListener('keyup', onTapKey, true);
  window.addEventListener('keydown', onShortcut, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && fullscreen) exitFullscreen();
  });
  document.addEventListener('pointerdown', e => {
    if (menuEl && !menuEl.contains(e.target) && !(moreBtn && moreBtn.contains(e.target))) closeMenu();
  }, true);

  document.addEventListener('mousemove', () => {
    if (fullscreen) wakeCursor();
  }, { passive: true });

  window.addEventListener('resize', () => {
    if (!root || !panel || fullscreen) return;
    const ph = panel.clientHeight;
    const vh = window.innerHeight;
    root.style.height = (panel === ytPanelEl
      ? Math.min(560, Math.max(300, Math.round(vh * 0.52)))
      : ph > 160 && ph < vh * 1.5 ? ph : Math.max(280, vh - 240)) + 'px';
  });

  loadOffsets();
  loadPrefs();
  poll = setInterval(() => {
    update();
    prefetchNext();
  }, POLL_MS);
  requestAnimationFrame(tick);
  update();
})();
