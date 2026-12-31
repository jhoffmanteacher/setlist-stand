# Break glass: when the app is broken at a gig

Plain steps for an emergency. Jonathan can say to a Claude session: "follow BREAK-GLASS.md, situation (a)".
Claude runs every command; Jonathan only answers questions and checks the tablet.
The app lives at https://jhoffmanteacher.github.io/setlist-stand/ and keeps a copy of itself on each tablet (the
"service worker"), so it opens without internet. That copy is what can get stuck.

## (a) The last push broke the site
Most problems. The fix is to undo the push; every tablet then updates as usual ("Updated. Tap to reload").
1. `git fetch` and `git log --oneline -5 origin/main`; find the commit that broke it (ask Jonathan if unsure).
2. `git revert --no-edit <sha>` (one revert per bad commit, newest first).
   **Never revert a commit that raised `DB_VERSION` in `js/store.js` (2026-11-21, Collections: version 2)** and never lower it: a
   tablet that has opened its library with the higher number cannot open it with a lower one, so the app would not see the library.
   Fix forward instead, or revert everything else and keep `DB_VERSION` and its stores. `node tools/checks.mjs` fails if it goes down.
3. A conflict is normal when there have been newer updates (it was tried on 2026-12-31). These files may conflict, and for
   them always keep the newer side: `sw.js` (the `VERSION` line, the `HASHES` table and the file list), `CHANGELOG.md`, and
   anything in `docs/` or `.claude/`:
   `git checkout --ours sw.js CHANGELOG.md` (add the docs that conflict), `git add` them, `git revert --continue`.
   (In a revert, `--ours` is the newer side.) A conflict in any other file (`js/`, `css/`, `index.html`): stop and ask, or undo
   the newer updates first, newest first. Never type a VERSION or a hash by hand.
4. `node tools/checks.mjs --bump`, then `node tools/checks.mjs` (all PASS), then commit the bump. If it says "PRECACHE lists
   ... but ... is not on disk", the undone update had added those files: delete just their lines from the `PRECACHE` list in
   `sw.js` and run it again. The CHANGELOG then still tells of the undone update: add a line at the top that it was taken back.
5. `git push origin HEAD:main`.
6. Confirm the deploy (Pages takes a few minutes):
   `node tools/loops.mjs --only live --live https://jhoffmanteacher.github.io/setlist-stand/ --wait 600`
7. On the tablet: open the app, tap "Updated. Tap to reload" when it appears. The banner comes from a small separate
   file (js/boot.js), so it appears even when the broken push left the app blank. An app left open finds the fix by
   itself within about an hour (while no song is open). Closing the app completely (step 8) and opening it again finds
   it at once.
8. No banner at all (the broken push was js/boot.js or index.html itself): close the app completely (iPad: swipe it
   away in the app switcher; Android: close it from Recent apps; and close any browser tab with it), then open it again
   with internet. The fix takes over once no copy of the app is open. If even that does not help: situation (b).

## (b) Tablets are stuck on a broken copy that a normal update does not clear
Only when (a) did not help: the banner never comes, or tapping it still shows the broken app.
The kill switch (`tools/kill-switch/kill-sw.js`) replaces the offline copy with "always use the internet".
1. `cp tools/kill-switch/kill-sw.js sw.js`
2. `git commit -am "Break glass: kill switch armed" --no-verify` and `git push origin HEAD:main --no-verify`.
   `node tools/checks.mjs`, the git hooks and the GitHub test runs FAIL while the kill switch is `sw.js`
   (it has no file list and no VERSION). That is expected; `--no-verify` pushes anyway. Do not "fix" the checks.
3. Confirm it is live: `curl -s https://jhoffmanteacher.github.io/setlist-stand/sw.js | head -3` shows
   `KILL-SWITCH`. GitHub Pages may serve the old file for up to about 10 minutes; wait and try again.

What each tablet does:
- The browser checks `sw.js` the next time the app is opened (or reloaded). Allow up to ~10 minutes for Pages,
  then one open of the app.
- The kill switch deletes the app's offline copy (and anything shared to the app from Android that was not opened yet) and takes over. An open tab reloads ONCE by itself (that
  part is done by `js/boot.js`: if the broken update stopped it too, the tab does not reload; reload the page
  once by hand and it is the plain online app). A song that was open comes back on the same page.
- Nothing the musician saved is touched: songs, PDFs, setlists, markings and notes stay on the tablet.
- While it is armed, Share → ChartShark on Android does not work (it shows an error page from GitHub). Copy and Menu (☰, top left) → Import → Paste chords, and Add PDFs, still work.
- While it is armed the app needs the internet. It will NOT open offline. Do not go to a gig without Wi-Fi
  or data while it is armed: fix the real problem first and go back (below).

Going back (once the real problem is fixed in the code):
4. `git revert --no-edit <the "kill switch armed" commit>` (the real `sw.js` returns).
5. `node tools/checks.mjs --bump`, then the full `node tools/checks.mjs` (must PASS again), commit.
6. `git push origin HEAD:main`, then the live loop from (a) step 6.
7. On each tablet: open the app with internet, tap "Updated. Tap to reload" (or close and reopen the app).
   The offline copy is rebuilt; after that the app opens offline again.

Proof that this works: `node tools/loops.mjs --only "kill switch"` (arms it on a local copy, checks all of the
above, goes back, then starts with no network).

## (c) GitHub Pages is down, or the repo is gone
The menu is the three lines (☰) at the top left. A tablet still running a version from before 2026-12-23 has these
choices under a "Back up / Sync" button on the Library instead.
- The installed app keeps working offline on every tablet. Do not clear the browser's data or uninstall it.
- Make a backup now on each tablet: Menu (☰, top left) → "Back up everything" (save the zip somewhere safe, e.g. Drive).
- The app is plain files with relative paths: any static web host can serve a copy of the repo files
  (`index.html`, `sw.js`, `manifest.webmanifest`, `css/`, `js/`, `vendor/`, `icons/`) from any folder on a DIFFERENT
  host. Not a second folder on jhoffmanteacher.github.io: every site on that address shares the browser's storage, so
  two copies there would share one library and one offline copy.
  A new address is a new app on the tablet: install it there and use Menu (☰, top left) → "Restore from backup".

## (d) A tablet lost its data
- Menu (☰, top left) → "Restore from backup", pick the latest backup zip. It is all or nothing: a damaged zip changes nothing.
- If you use Sync, Google Drive also holds weekly copies: Drive → "ChartShark" (or "Setlist Stand", its name before 2026-11-25) → "Backups". Download the newest zip to the tablet first (the Drive picker inside Restore has failed before), then Restore from backup and pick it from Downloads.
- Without a backup nothing can be recovered: the songs lived only on that tablet. That is why the Library
  nags about backups; back up after every change to the library.

## (e) After an update the page says to close the other ChartShark tab
The update from 2026-11-21 (Collections) changes how the library is stored (database version 2). If ChartShark is also open
in another tab or window that is still running the old version, the new one waits for it and says "Close the other ChartShark
tab". Close that tab (or the other window); the page carries on by itself and nothing is lost. If it never goes: close every
ChartShark tab and the Home Screen app, then open it once. A tab left open on the new version says "Reload this page" when
a still newer update is installed elsewhere: reload it before changing anything.

## (f) Sync did something wrong
Sync copies a change on one tablet to the other, so a mistake can be copied too (a song deleted by accident, a library restored from an old backup).
1. On the tablet that still has the good library: Menu (☰, top left) → "Back up everything". Keep that file safe.
2. Stop it spreading: on both tablets, Menu (☰, top left) → "Google Drive settings" → "Disconnect". Nothing is sent to Google after that, and nothing on the tablet changes.
3. To start clean: in Google Drive on a computer, delete the folder "ChartShark" (or "Setlist Stand", its name before 2026-11-25) (this loses nothing on the tablets: every tablet keeps its own copy). On BOTH tablets restore the same good backup (Menu (☰, top left) → "Restore from backup"), then on one tablet connect and tap Sync, then on the other.
4. Restoring an OLDER backup while Sync is still connected does not hold: the next Sync brings back whatever the other tablet changed since, because the newer change wins. Disconnect first (step 2).
5. Keep the clock of both tablets on "automatic": the newer change wins, and the tablet's clock says which is newer.
6. One song was deleted by mistake and the sync carried it to Drive (since 2026-12-22): its PDF is in Google Drive's bin for about 30 days. In Drive on a computer: Bin (or Trash) → find the PDF by the song's name → Restore, download it, then add it in ChartShark with Add PDFs. Its pen marks are not in that PDF; a backup from before the deletion has both.
7. A song plays an older chart than you expect after a sync: look in the Library with "Show archived" on. A chart that a sync replaced is kept there with its marks.

## (g) The app does not open without internet although it did before
Another website on the same address (jhoffmanteacher.github.io, for example the guitar-class site) can delete Setlist
Stand's offline copy on a tablet. Open ChartShark WITH internet and leave it open on the Library for a minute: it
refills its offline copy by itself (no message, nothing to tap; the refill is all or nothing, so a short visit may
store nothing yet). Then try again without internet. If a new version is waiting ("Updated. Tap to reload"),
tap it, then leave the app open with internet for a minute: the new version fills its offline copy while
it is open (a short visit may not finish it; open it again with internet and wait another minute).

The same sign has a second cause (since 2026-11-24): ChartShark checks every file of its offline copy against a list
of fingerprints before it uses it, so a file that another website put in the copy, or that was damaged, is thrown out and
fetched again, never run. With internet this happens by itself and nothing shows. Without internet the thrown-out file
is missing, so the app may not open until it has been online once. The fix is the same: open it WITH internet and wait a
minute on the Library. The Library's "Problem log" button (it shows once the log has a line) names the file: a line
"offline copy: js/....js: the stored file did not match and was not used". The line is a best effort and can be missing.

## (h) The app opens but the library is empty, or it says the library could not be opened
The music is still on the tablet. Do NOT clear the browser's data, uninstall the app or restore over it in a hurry.
1. Read the red line at the top. "ChartShark could not open your library": close ChartShark completely, open it WITH internet,
   wait a minute, and tap "Updated. Tap to reload" if it shows. That brings a fixed version once one is pushed: situation (a).
2. "1 song or setlist could not be read, so it is not shown": everything else works. That one record is damaged; it is still
   stored. Back up now (Menu (☰, top left) → "Back up everything"): the box names what could not go into the backup.
3. No red line and an empty Library: check that the collection buttons at the top say "All" and tick "Show archived". An address
   other than https://jhoffmanteacher.github.io/setlist-stand/, another browser or a private window has its own, empty library.
4. Still stuck: tell Claude exactly what the line says and send the "Problem log" (the button under the Library, when it shows).
   Restore from a backup (situation (d)) only after that.

## (i) Codes stopped working, or somebody misuses the drop-off
"Send charts with a code" uses a small online database (Firebase, its own project, no card, so it can never cost money). Nothing
else in ChartShark depends on it: libraries, gigs, backups and Sync go on as before, and Share still has Save file and Send file.
1. "The online drop-off has used up its free amount for now": most of the free amounts come back by themselves the next day (about
   midnight in California). Two do not: the space (1 GB in all; it frees up as day-old deliveries are cleared, or with step 2) and
   what is fetched in a month (10 GB; it comes back with the next month). The console's Usage tab under Firestore shows which one it is.
2. It happens again and again, or strangers fill it: https://console.firebase.google.com -> the ChartShark project -> Firestore ->
   Data -> the three dots beside `drops` -> Delete collection. That ends every code still open; no library loses anything.
3. To close it completely: Firestore -> Rules, replace everything with the four lines below, Publish. Codes then stop working at once.
   (The app then says "That code no longer works" to somebody with a code, and "did not work as expected" to somebody sending.)
   `rules_version = '2';`
   `service cloud.firestore { match /databases/{db}/documents {`
   `match /{all=**} { allow read, write: if false; }`
   `} }`
   To open it again, paste the text of `tools/dropoff/firestore.rules` (`node tools/dropoff/lock-test.mjs --print`) and Publish, then
   `node tools/dropoff/lock-test.mjs --live` must pass.
4. Never add a card or a billing account to that project to "fix" it.
