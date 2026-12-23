# YTM Lyrics+

Karaoke-style synchronized lyrics for YouTube Music **and youtube.com** — a zero-config extension for **Chrome and Firefox** that upgrades the built-in Lyrics tab with word-by-word highlighting, auto-scroll, click-to-seek, fullscreen mode, and an offline-capable lyrics cache. On regular YouTube it adds a lyrics card next to music videos.

![YTM Lyrics+ — synced lyrics in the player](screenshots/ss-1.png)

*Fullscreen mode — album art with ambient glow, track info, and playback controls. Word-by-word fill in action.*

![YTM Lyrics+ — fullscreen mode](screenshots/ss-2.png)

## Features

- **Word-by-word karaoke** — when Apple Music TTML data is available (via [lrc.cx](https://lrc.cx)), each word lights up as it's sung. Opt-in: enable **Karaoke fill** in the extension popup (off by default; the active line just stays highlighted otherwise).
- **Synced lyrics in the Lyrics tab** — the current line is highlighted and auto-centered while the song plays.
- **Opens itself** — when synced lyrics are found for a song, the Lyrics tab opens automatically (once per song; if you switch away, it stays away — and it can be turned off in the popup).
- **Click a line to seek** — any timed line jumps playback to its timestamp.
- **Right-click to re-sync** — if lyrics are slightly off (different intros on YouTube versions), right-click the line that should be playing. The offset is remembered per song.
- **Per-song sync toggle** — manually-picked lyrics that don't line up? The `⟳` button renders them as plain static text for that song only (no auto-scroll, no highlighting). Remembered per song.
- **Timing buttons** — shift the lyrics by half a second at a time from the `⋮` menu or with `Alt+,` / `Alt+.`; remembered per song.
- **Sync lyrics yourself** — for songs nobody has timed yet: paste the text, then press Space as each line begins. Saved on your device for good (it never expires), and optionally shared on LRCLIB so everyone gets it.
- **Wrong lyrics?** — one click in the `⋮` menu turns the current match down and shows the next candidate.
- **Translation under each line** — uses Chrome's built-in translator, which runs on your device; the first use of a language downloads it once. Not available in Firefox, which has no such API.
- **Text size** — separate sizes for the panel, fullscreen, and the floating window (`⋮` menu or toolbar popup).
- **Copy & download** — copy the text, or save an `.lrc` file (`.txt` when the lyrics have no timings).
- **Instrumental countdown** — a `♪` counts down the seconds until the singing starts again, when the lyrics data marks the break.
- **Next song ready** — the queued song is looked up while the current one plays, so its lyrics are there as it starts.
- **Auto video↔song timing** — when a music video plays on YouTube Music, YouTube's own segment map shifts lyric timestamps to match (intro/outro/cut differences handled automatically; manual re-sync still available on top).
- **Internal player bridge** — metadata, seeking, and prev/next go through YouTube Music's own player API (videoId-accurate), not fragile DOM scraping; DOM selectors remain as graceful fallbacks.
- **Fullscreen lyrics** — a floating button expands into a premium fullscreen view: glowing album art, track info, full playback controls (prev/play/next + seek bar), and an auto-hiding cursor. `Esc` exits.
- **Works offline** — fetched lyrics and your sync offsets are cached in `chrome.storage`, so previously played songs show lyrics instantly — even with no connection.
- **Works when YouTube Music has no lyrics** — if the Lyrics tab is disabled for a song, YTM Lyrics+ enables it and pulls lyrics from LRCLIB or lrc.cx instead.
- **Smart fallbacks** — LRCLIB synced → LRCLIB plain → lrc.cx karaoke (TTML) → lrc.cx synced (LRC) → YouTube Music's own lyrics (restyled) → original UI untouched if nothing is found.
- **Ad-safe metadata** — track info is read from the player bar / player API, and lyric syncing freezes during ads, so ads can't poison the lyrics lookup.
- **Works on youtube.com too** — on regular YouTube, the lyrics view docks inside the player next to music videos (detected via YouTube's own "Music in this video" metadata, the Music category, and `- Topic` channels, not blind guessing). Toggleable from the popup. YouTube support is best-effort — **YouTube Music is recommended** for the most accurate sync and coverage.
- **Ambient design** — album-art tinted background, distance-based line fading, smooth transitions.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| `Alt+L` | Fullscreen lyrics (opens the Lyrics tab first if needed) |
| `Alt+P` | Floating window |
| `Alt+S` | Search lyrics |
| `Alt+,` / `Alt+.` | Lyrics 0.5 s earlier / later |

They work while a YouTube Music or YouTube tab has focus, and are off while you type in a text field.

## Install

### Build (Chrome & Firefox)

The extension is plain JavaScript — no bundler. A single dependency-free Node script produces both store packages:

```bash
npm run build            # dist/chrome + dist/firefox + both zips
npm run build:chrome     # Chrome target only
npm run build:firefox    # Firefox target only
```

Output:

- `dist/chrome/` / `dist/firefox/` — unpacked builds (load these during development)
- `dist/chrome-extension.zip` / `dist/firefox-extension.zip` — store-ready packages (`manifest.json` at the zip root)

`manifest.json` in the repo root is the Chrome manifest and the single source of truth; `scripts/build.js` derives the Firefox manifest from it (`background.scripts` event page instead of a service worker, plus `browser_specific_settings.gecko`). Requires **Firefox ≥128** — the `world: "MAIN"` content-script field that `sniffer.js` and `player-bridge.js` need only exists there.

### Developer mode

**Chrome:** `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select the repo folder (or `dist/chrome`).

**Firefox:** `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → pick `dist/firefox/manifest.json`. (Temporary add-ons are removed on restart; the zip goes through addons.mozilla.org for a permanent install.)

> **Note:** `dist/` is a build snapshot, not a live view of the repo. After changing source files, run `npm run build` (or the per-target variant) again before reloading — or for Chrome-only iteration, load the **repo root** unpacked and skip building entirely. Firefox development always needs a rebuild because its manifest is generated.

### Firefox notes

- Requires **Firefox ≥128** (the `world: "MAIN"` content-script field).
- The **floating-window (PiP) button** appears only where Firefox provides the `documentPictureInPicture` API (verified on Firefox 162); older versions simply don't show it.
- Temporary add-ons via `about:debugging` are removed when Firefox restarts.
- Everything else — synced lyrics, cache, fullscreen, search override, youtube.com support — works the same; the code picks `browser.*`/`chrome.*` automatically.

Then open a song on [music.youtube.com](https://music.youtube.com) — lyrics appear on their own. Music videos on [youtube.com](https://www.youtube.com) get a lyrics card next to the video.

A Chrome Web Store listing is in progress.

## How it works

| File | Role |
|---|---|
| `manifest.json` | MV3 manifest — content scripts on `music.youtube.com` + `www.youtube.com`, `storage` permission, host permissions for `lrclib.net` and `api.lrc.cx` |
| `content.js` | Detects the Lyrics tab, injects the custom UI, tracks playback via `requestAnimationFrame` + binary search, word-level karaoke painting, manual resync, fullscreen, persistent cache, user prefs |
| `player-bridge.js` | MAIN-world bridge — reads YouTube Music's internal `movie_player` API (videoId, title, artist, duration, play state) and executes seek/play/prev/next via `ytml-cmd` events |
| `sniffer.js` | MAIN-world request observer — watches YouTube Music's own `/next` + `/browse` responses for authoritative track metadata, song↔video counterparts + segment maps, and native lyrics; on youtube.com it reads the "Music in this video" info rows |
| `popup.html` / `popup.js` | Toolbar popup — Karaoke fill, Auto-open, and youtube.com toggles, text sizes |
| `background.js` | Service worker — provider chain (LRCLIB `/api/get` + `/api/search`, then lrc.cx `/jsonapi`), TTML/LRC parsers, request timeouts, publishing to LRCLIB |
| `styles.css` | Spotify-style visuals, karaoke fills, fullscreen layout |

Lyrics lookup flow:

1. The content script identifies the current track from a layered chain: player bar DOM (ad-safe) → sniffed Innertube metadata → Media Session → `movie_player` API — keyed by videoId when the player bridge is live. On youtube.com it uses the bridge + sniffed "Music in this video" rows, falling back to `Artist - Title` title parsing — and only runs on videos that look like music.
2. The background worker queries LRCLIB for an exact match, falls back to LRCLIB search, then to lrc.cx (queried in parallel so a miss costs no extra wait; Apple Music catalogue data — preferring word-timed TTML entries, scored by title/artist/duration similarity). A candidate must prove its title and artist: unexplained extra words mean another song, and when the artist is unknown the entries of that name and length have to agree on the words. YouTube Music's own lyrics, once seen, are compared with the match on your device and replace it if they disagree. If better track metadata arrives after a lookup, the song is looked up again. YouTube Music's own lyrics (sniffed or scraped) are the last resort.
3. Results are cached in memory and persisted to `chrome.storage.local` (30-day TTL for lyrics, 3-day for misses, ~250-entry LRU; lyrics you synced yourself are kept separately and never expire), so replayed songs load instantly and work offline.
4. `video.currentTime` drives the active-line highlight and per-word progress; YouTube's song↔video segment map fixes music-video timing automatically, and a per-song manual offset covers the rest.

## Privacy

Only the current track's title, artist, album, and duration are sent to the lyrics providers (LRCLIB and lrc.cx) to find lyrics — when lyrics are being shown, or when a song starts on YouTube Music with auto-open enabled (the default), and only if they are not already cached. Under the same conditions the next song in the YouTube Music queue is looked up a few seconds into the current one. Lyrics you sync yourself stay on your device unless you press Publish; then the text, your timings, and the title, artist, album and duration go to LRCLIB, where they are public. Translation runs inside the browser. Playback position never leaves the page. Cached lyrics, lyrics you synced, and sync offsets are stored locally in your browser. See [store/privacy-policy.html](store/privacy-policy.html) for the full policy.

## Notes

- YouTube Music's DOM is internal and undocumented — selectors are defensive: if a panel can't be identified, the extension silently stays out of the way instead of breaking the page. Set `localStorage.ytmlDebug = '1'` in the console for `[ytml+]` diagnostic logs.
- Word-by-word karaoke requires lrc.cx to have a TTML entry for the song; line-synced LRC is used otherwise, and static lyrics are the last resort.
- Set a custom timing offset by right-clicking a lyric line; click the `↺ sync` chip to reset it.

## Credits

- Lyrics data: [LRCLIB](https://lrclib.net), [lrc.cx](https://lrc.cx)
- Not affiliated with YouTube, YouTube Music, Google, or Apple.
