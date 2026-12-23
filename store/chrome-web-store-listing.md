# Chrome Web Store listing — YTM Lyrics+

## Listing fields

- **Name:** YTM Lyrics+
- **Short description:** Synchronized lyrics in YouTube Music, with click-to-seek playback.
- **Category:** Entertainment
- **Language:** English
- **Screenshot:** Add the screenshot you prepare at 1280 × 800 px (or 640 × 400 px).
- **Privacy policy URL:** Not live yet. The policy is ready at `store/privacy-policy.html`; the reserved Sites URL is `https://ytm-lyrics-plus-privacy.selimtalhaaksoy.chatgpt.site`, but the page has not been deployed.

## Detailed description

Follow along with lyrics while you listen on YouTube Music — karaoke-style.

YTM Lyrics+ adds a focused, zero-configuration lyrics view to the YouTube Music player. Lyrics open automatically for songs that have them — no setup required. Want the Apple Music-style karaoke fill that sweeps the active line word by word? Turn it on in the extension popup; off by default.

**Features**

- Word-by-word karaoke highlighting for supported songs (optional — enable in the popup).
- Line-level synced lyrics; optional progressive fill on the active line.
- Click a lyric line to seek to its timestamp.
- Right-click a line to re-sync lyrics that are slightly off — the offset is remembered per song.
- Nudge the timing by half a second, change the text size, copy the lyrics, or save them as an .lrc file.
- Sync lyrics yourself for songs that have none, and optionally share them on LRCLIB.
- Translation under each line, done on your device by Chrome's built-in translator.
- One click to try another match when the lyrics belong to a different song.
- Automatic timing correction for music videos (intro/outro differences vs. the song version).
- Fullscreen lyrics mode with an auto-hiding cursor.
- Offline-capable: fetched lyrics are cached locally, so replayed songs load instantly.
- Plain lyrics when timed lyrics are unavailable.
- Falls back to lyrics text already available in YouTube Music when no provider has a match.
- Provider attribution shown under the lyrics.

Open a track in YouTube Music — lyrics appear on their own. On regular YouTube (`youtube.com`), a lyrics view docks inside the player next to music videos (toggleable from the extension popup). YouTube support is best-effort — YouTube Music is recommended for the most accurate sync and coverage. YTM Lyrics+ runs only on `music.youtube.com` and `www.youtube.com` and does not require a separate account.

**Privacy:** To find lyrics, the extension sends the current track title and artist to LRCLIB and lrc.cx. It also sends the album name and duration when available. Lyrics you sync yourself are sent to LRCLIB only if you press Publish. Playback position stays in your browser. Lyrics, sync offsets, and popup preferences are stored locally on your device. The extension does not sell this information, use it for ads, or store it on its own server. Read the full privacy policy at the URL provided in the Store listing.

## Store privacy disclosure notes

- Declare that the extension handles current-page website content: current track title and artist, and optionally album name and duration.
- Explain that these details are transmitted to LRCLIB and lrc.cx over HTTPS solely to retrieve lyrics.
- Do not describe the data as never shared: LRCLIB and lrc.cx receive the lookup request.
- Playback position is used locally for line synchronization and is not transmitted.
- User-generated content: lyrics the user syncs are uploaded to LRCLIB (public) only after an explicit Publish action.
- Declare local storage usage: fetched lyrics and per-song sync offsets are cached in `chrome.storage.local` on the user's device; nothing is sent to a developer-operated server.
- Confirm the developer contact displayed in the Store listing matches the Contact section of the privacy policy.

## Permission justifications for review

### `host_permissions`: `https://lrclib.net/*` and `https://api.lrc.cx/*`

The background service worker makes HTTPS requests to LRCLIB’s `/api/get` endpoint and, if there is no exact match, `/api/search`. At the same time it queries lrc.cx’s `/jsonapi` endpoint, which can return word-timed lyrics and is used when LRCLIB has no match. Lookups run when lyrics are shown or, with auto-open enabled (the default), when a song starts on YouTube Music. Both requests send the current track title and artist, with album name and duration when available, solely to retrieve lyrics. The next song in the YouTube Music queue is looked up the same way while the current one plays. When the user publishes lyrics they synced themselves, the worker sends them to LRCLIB’s `/api/request-challenge` and `/api/publish` endpoints. The extension does not contact other API hosts.

### `permissions`: `storage`

Fetched lyrics are cached in `chrome.storage.local` so replayed songs load instantly and work offline, and per-song sync offsets set by the user are remembered. All data stays on the user’s device; nothing is transmitted to a developer-operated server.

### Content script matches: `https://music.youtube.com/*` and `https://www.youtube.com/*`

The content script runs only on YouTube Music and regular YouTube. On YouTube Music it reads the current player’s track metadata, duration, and playback position (including via YouTube Music’s own in-page player API and lyric responses); detects the Lyrics view; displays and synchronizes lyrics; lets the user click a timed line to seek or right-click a line to set a timing offset; and offers an optional fullscreen lyrics view. On youtube.com it shows a lyrics card on watch pages for videos identified as music (YouTube’s own music metadata, category, or music channel), using the same in-page player API; non-music videos are untouched. The playback position remains local to the page. The script does not run on other websites.

## Listing image checklist

- One screenshot prepared by the developer: 1280 × 800 px preferred, or 640 × 400 px.
- Keep the screenshot current with the submitted extension version.
- Store icon files are in `icons/` and are registered in `manifest.json`.
