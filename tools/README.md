# Moving your MobileSheets library into ChartShark

`msb_convert.py` turns a MobileSheets backup (`.msb` file) into a backup zip that ChartShark can restore. Your songs, setlists and pen/highlighter marks come across.

## Run it

You need Python 3 on your computer. In Terminal, in this folder:

1. Once only: `pip3 install pypdf` (GitHub installs `pypdf==6.21.4` in `.github/workflows/browser.yml`)
2. Then one command (use your own backup's file name):

```
python3 tools/msb_convert.py MobileSheets_YYYY-MM-DD.msb setlist-stand-from-mobilesheets.zip
```

## What it prints

A short report when it finishes:

- `songs`, `setlists` and `annotated_pages`: how many songs, setlists and pages with marks it converted.
- `skipped`: entries with no PDF (for example "Set 2" placeholders). They are left out.
- `trimmed`: songs where only some pages of the PDF were used; the extra pages are dropped.
- `textboxes` and `stamps`: marks it found but could not convert yet. Text boxes and stamps are not carried over.

## Load it into the app

1. Get `setlist-stand-from-mobilesheets.zip` onto your tablet (Drive, AirDrop, email, USB).
2. Open ChartShark, tap the menu (☰, top left), then **Restore from backup**, and pick the zip.

## Keep your music private

This repo is public. Never commit the `.msb` file, the zip, or any PDF. Keep them in your own folder outside the repo (`.gitignore` also blocks them).

## Browser tests in Safari's engine (WebKit)

The browser tests use Chromium. To run them in WebKit (the engine behind Safari on the iPad):

1. Once only: `node node_modules/playwright/cli.js install webkit` (about 90 MB).
2. Add `SS_BROWSER=webkit` to the usual command, for example `SS_BROWSER=webkit node tools/smoke.mjs` or `SS_BROWSER=webkit node tools/loops.mjs --only roundtrip`. Unset, nothing changes (Chromium). The one-browser-at-a-time rule still applies.

What is different under WebKit (all in `tools/loops/browser.mjs` and `tools/loops/harness.mjs`):

- Each browser context is a persistent profile in the temp folder (deleted when it closes). A normal Playwright WebKit context is private, and a private WebKit session cannot store a PDF (a Blob) in IndexedDB, so no song could be added.
- The test wipe deletes the database from a bare page (`css/app.css`): the app keeps it open, and WebKit drops a delete that was blocked when the page then reloads.
- Skipped, with a one-line `SKIP ... (WebKit: ...)` message and a list at the end of the run: smoke steps 16 and 17 (touch drag; Playwright's WebKit can tap but not drag with a finger), and the loops that use Chromium's DevTools protocol to count reloads or slow the network (`update`, `kill switch`, `offline h`).

## Chart update files (`make-chart-update.mjs`)

Builds the file the app's Menu -> Import -> Import chart updates reads: cleaned-up charts, each to become the New version of a song.

    node tools/make-chart-update.mjs --backup <backup.zip> --out <file.zip> [--add-new] <pdf>...

- Each PDF is matched to ONE song of the backup by its file name ("Song (version) - Artist.pdf", read like Add PDFs reads it, compared case- and accent-blind). Archived songs are never matched.
- One line per PDF: `MATCHED`, `LEFT OUT` (no song, several songs, or a second PDF for a song already taken) or, with `--add-new`, `NEW SONG` (it goes in with a target no library has, so the app offers it as a new song, unticked).
- The PDFs go into the zip byte for byte. Write the output to `Claude outputs/`, never into the repo.

## The drop-off's lock (`dropoff/`)

"Send charts with a code" keeps scrambled charts in a Firebase database for a day. `dropoff/firestore.rules` is the text pasted into Firebase (console -> Firestore -> Rules -> Publish).

    node tools/dropoff/lock-test.mjs            # against Google's own emulator (needs Java; downloaded once, checked by its SHA-256)
    node tools/dropoff/lock-test.mjs --live     # against the real database, with throwaway deliveries it deletes again
    node tools/dropoff/lock-test.mjs --print    # the text to paste

`dropoff/cases.mjs` is the one table of requests; the "drop fake" loop runs it against the stand-in (`loops/fake-firestore.mjs`) too.

## CI annotations

`tools/ci/run-and-annotate.mjs` wraps the slow tools on GitHub. On a failure its first `::error` annotation holds every `FAIL` line the tool printed (up to 40, each with its `      | ` continuation lines) and ends with the final `N of M loops FAILED` line; the second holds the last lines of output. `tools/loops.mjs` also prints a `failed loops:` recap. Check it with `node tools/ci/annotate-selftest.mjs` (no browser, about 5 seconds; the checks workflow runs it).
