---
paths:
  - "js/drop*.js"
  - "js/qr.js"
  - "js/scan.js"
  - "js/share.js"
  - "tools/dropoff/**"
  - "tools/loops/drop*.mjs"
  - "tools/loops/fake-firestore.mjs"
  - "tools/loops/fakefirestore.loop.mjs"
---

# Send charts with a code: the drop-off (Jonathan, 2026-12-30)

He asked for "app to app sharing instead of via email and download" and chose the Firebase way. The sender's Ready to send box has **Get a code**; the receiver types the code in Menu -> **Get charts with a code**. What travels is the ordinary share package (the zip `makePackage()` made, never the PDF wrapper), and what arrives goes through the ordinary `importPackage()` with all its checks: the drop-off is one more way to carry a file and is trusted for nothing.

## Never
- Nothing talks to the drop-off except inside a tap on Get a code, Get charts or Stop sharing (and the tidying those start), or when a scan he started finds a ChartShark code.
- The code never leaves the tablet by itself: not in a request, an address, a toast or the Problem log. It is shown on screen (in letters and as a QR code), kept in `ss-codes`, and handed to the share sheet when he taps Send the code. The delivery's id is never logged or shown either.
- Nothing is sent unscrambled. No key, password or token of Firebase in the repo: there is none, the database's rules are the lock.
- The database is its OWN Firebase project, never the Drive sync one or one of his class sites: whoever misuses it can only spoil the drop-off.
- No billing on that project. Without a card Google cannot charge; when a free amount is used up, codes stop for a while (the reads, writes and deletes of a day until the next day, the 10 GB fetched in a month until the next month) and nothing else does. (Cloud Storage and Functions need a card since 2026, so the pieces are Firestore documents.)

## The code and the scrambling (`js/dropcode.js`)
- 8 characters of Crockford's alphabet (no I L O U), 40 random bits, shown `KX4P-7MTR`. `readCode()` takes any case, spaces, dashes, O for 0, I and L for 1, or our whole message pasted.
- PBKDF2-SHA-256 with 600,000 rounds, then HKDF: `id` (the document's name) and `key` (AES-256-GCM). Slow on purpose: guessing online is held back by the free plan's 50,000 reads a day (with 20 live deliveries, about one chance in a million a day of hitting any of them), and this slows down somebody who holds the stored bytes. It does not make that impossible: every code could be tried with some 20,000 hours of one fast graphics card, so never write that nobody could ever read a delivery. Changing the salt, the rounds or the texts breaks codes made by the version before.
- Each piece is tied to its delivery, its place and the number of pieces, so pieces cannot be swapped, left out or recounted. A piece is at most 1,000,000 bytes stored, 100 pieces, so about 100 MB (`MAX_DROP`); above that the box offers only the file.

## The lock (`tools/dropoff/firestore.rules`)
- This file is the text pasted into Firebase (console -> Firestore -> Rules -> Publish). Changing it in the repo changes NOTHING until Jonathan pastes it; `node tools/dropoff/lock-test.mjs --live` tells whether the real one behaves like the file. After a change: `node tools/dropoff/lock-test.mjs` (Google's own emulator, needs Java; GitHub runs it: `dropoff-lock.yml`), the stand-in, `--only "drop fake"`, then ask him to paste.
- A header `drops/<id>` = `{v, parts, made}`, `made` = the server's own time, never changed after. Readable for 24 hours, by exact id only. Pieces go in one after another (each needs the one before), within 2 hours, and come out from the last to the first, then the header: so the pieces stored are always an unbroken run from 0 and nothing can be left behind that nobody can clear. That is why `sendDrop()` uploads in order.
- Anyone may list and delete deliveries over 24 hours old, and nothing else. Every send and get clears up to 5 of them (`sweepOld()`): there is no server of ours to do it.
- Known and accepted: anyone can put junk in (it is an open drop-off) and use up a free amount; `BREAK-GLASS.md` (i) says how to close it. Whoever has a code can also delete that delivery, or put another package in its place.

## The app
- `js/drop.js` is the only file that calls `fetch` for it; the address is `DROP_API` in `js/dropconfig.js`, exactly the source in the Content-Security-Policy. Every request is safe to send twice (the browser itself sends one again when a connection dies before the answer, so a piece that is "already there" is our own); no answer, 429, 5xx and a 409 that is not ALREADY_EXISTS (Firestore's "too much contention") are tried again (`tuning`), pieces more patiently than the rest, so that a short loss of Wi-Fi does not end a send. A piece refused with 403 while sending is tried twice more: the real database did that once to a good piece, minutes after its rules were published (2026-12-30).
- A failed or stopped send takes away what it stored, best effort, and once more after 5 seconds if the first try was refused; what is still left (at most a header with nothing in it, unless the connection was gone) is of no use to anybody without its code, is locked after a day and swept. So a stopped send says "No code was made", never "Nothing was sent".
- `ss-codes` in `localStorage`: the codes sent that still work (50 at most), read defensively, not in backups or sync.
- `readyDialog()` in `js/share.js` always shows now, on a computer too (before, a computer downloaded the zip at once).

## The QR code and Scan (`js/qr.js`, `js/scan.js`; Jonathan, 2026-12-30: "yes scan button inside chart shark")
- "Your code" shows the code as a QR code too; Get charts with a code has **Scan**. A scanned code gets the charts at once, as if Get charts were tapped (his tap on Scan is the tap); the import box still asks before anything is added.
- The QR code says `CHARTSHARK:` and the 8 characters (`qrText()`), never a web address: an iPad's camera app would open an address in Safari, which has another library than the installed app, and plain text would be offered as a web search, which hands the code to a search engine. `readQr()` takes exactly that and nothing else; what another QR code says is never shown, logged or put into the page.
- Always black on white with 4 modules of white, whole pixels per module, in the dark theme too.
- **The live camera can never be the only way.** iPadOS asks for permission again each time the installed app is opened, and WebKit bugs (252465, 282327, 275527; looked up 2026-12-30) leave the picture black or never start it. So: 8 seconds without a picture, or with a picture and no code in it (it may be black), offers Try the camera again; **Take a photo** uses the tablet's own camera app, and typing always works.
- The camera is on only while the box needs it: one `stop()` in `js/scan.js`, reached from every way of closing, a hidden page, a photo, a late permission answer. Never ask for sound. The screen stays on while a QR code is shown or scanned.
- Tests: `--only "scan "` (Chromium with a pretend camera that films the sender's real QR code). A real iPad and Android tablet: only Jonathan can.
