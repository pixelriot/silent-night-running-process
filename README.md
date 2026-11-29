# Silent Night, Running Process

A small static site for the album *Silent Night, Running Process* (*A Chiptune-Metal-Opera*): ten tracks, covers, lyrics, and a simple player. No framework, no build step. The idea is a link friends can open without a Suno account.

## Audio

The ten songs live in `audio/`, named like this:

```
audio/01.mp3
audio/02.mp3
…
audio/10.mp3
```

The paths and lengths are set in `tracks.json` (`audio`, and `duration` in seconds, so the player can show the length before anything loads). Nothing is downloaded on page load; a song streams when it is played. If a file is missing or fails to load, the player shows **Audio kommt bald** for that track (on desktop; on phones the player shows only the cover, the Lyrics switch and the controls). To replace a song, overwrite its file and update its `duration` (for example `ffprobe -v error -show_entries format=duration -of csv=p=0 audio/01.mp3`).

## Title and copy

Album title and subtitle live in **one place for the page itself**: `tracks.json`, under `album.title` and `album.subtitle` (plus `description`; `premiereLabel` is kept there but no longer shown). The header and the document title are filled from there.

On desktop (900px and wider) the page itself doesn't scroll: the title stays at the top, the track list and the lyrics fill the height between it and the player, and each scrolls on its own.

Lyrics are hidden by default. The **Show Lyrics** switch in the player, left of the controls, shows them (on desktop the track list moves to the left column; with lyrics off it sits centred). The browser remembers the choice.

For link previews, crawlers read only `index.html`. If you rename the album, also update `<title>` and the `og:` / `twitter:` tags in `index.html`. `og:url`, `og:image` and `twitter:image` use the absolute GitHub Pages URL (`https://pixelriot.github.io/silent-night-running-process/`); update them if the repository or account name changes.

Final lyrics (with singer labels, no stage directions) live in `tracks.json`. A working copy of the text files is kept locally in `lyrics/`; it is in `.gitignore` and not part of the repository.


## Opener

The first screen is the textless album cover with the title above it and the subtitle below it, both as HTML text (Syncopate gold title, Outfit SemiBold red subtitle). The title box has a fixed two-line height so the letter decode can't shift the cover. On load, the cover powers on, the title decodes letter by letter, then the subtitle flickers in; the sequence takes about 2.6 s and is skipped by a click or key, which shows the finished opener. After that, click or tap anywhere, or press **Enter** or **Space**, to go to the player and lyrics. With *reduce motion* turned on, the arrival is a short fade. A short info block (`.opener-info`) is reserved for later copy — it stays hidden while empty.

The transition to the main view lives in `intro.js`: the cover freezes with an RGB split and scanlines, a short terminal boot sequence runs (`booting 1mmanu3l.exe…`), then the page prints itself row by row. It takes about 2.4 s. A click or key press during the transition skips it. With *reduce motion* turned on in the system, it becomes a plain cross-fade. The terminal lines are in `bootTerminal()` in `intro.js`.

## Typography

Headings (album title, song titles, subtitles) use self-hosted **Syncopate** (Apache License 2.0; see `fonts/`). UI labels use Outfit, and lyrics use IBM Plex Sans so they stay readable.

## Preview locally

From this folder:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000

Python's built-in server can't serve byte ranges, so jumping around in a song with the seek bar doesn't work in this local preview. GitHub Pages supports it, so seeking works on the live site.

## Deploy on GitHub Pages

This folder is the site root (no `docs/` subfolder needed). The repository is `pixelriot/silent-night-running-process`; Pages serves the `main` branch, folder `/ (root)`. The site is at:

`https://pixelriot.github.io/silent-night-running-process/`

To publish changes, commit and push to `main`; Pages rebuilds in about a minute.

The page sends `noindex`, so it should stay out of search results even when the repo is public.
