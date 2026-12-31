# Third-party software in ChartShark

Everything below is copied into `vendor/` so the app works with no network. Nothing is loaded from another host at runtime.
The full license texts are in `docs/licenses/`; each library's own license notice is also kept in its minified file.

| What | Version | License | Where | Full text |
|---|---|---|---|---|
| pdf.js (Mozilla) | 3.11.174 | Apache-2.0 | `vendor/pdf.min.js`, `vendor/pdf.worker.min.js` | `docs/licenses/pdfjs-LICENSE.txt` |
| pdf-lib (Andrew Dillon) | 1.17.1 | MIT | `vendor/pdf-lib.min.js` | `docs/licenses/pdf-lib-LICENSE.txt` |
| JSZip (Stuart Knightley and others), with pako (MIT) | 3.10.1 | MIT or GPL-3.0 (used under MIT) | `vendor/jszip.min.js` | `docs/licenses/jszip-LICENSE.txt` |
| qr (Paul Miller) | 0.7.2 | MIT or Apache-2.0 (used under MIT) | `vendor/qr/index.js` (makes QR codes), `vendor/qr/decode.js` (reads them), both unmodified from npm | `docs/licenses/qr-LICENSE.txt` |
| Tesseract.js (naptha) | 6.0.1 | Apache-2.0 | `vendor/tesseract/tesseract.min.js`, `vendor/tesseract/worker.min.js` (only the trailing source-map comment line was removed) | `docs/licenses/tesseract-LICENSE.txt` |
| Tesseract.js-core (the Tesseract engine and Leptonica built to WebAssembly) | 6.0.0 | Apache-2.0 (Leptonica: BSD-2-Clause) | `vendor/tesseract/tesseract-core-lstm.js` and `.wasm` | `docs/licenses/tesseract-LICENSE.txt` |
| Tesseract English language data (tessdata_best, 4.0.0_best_int, from @tesseract.js-data/eng) | 1.0.0 | Apache-2.0 | `vendor/tesseract/eng.traineddata` (stored unzipped) | `docs/licenses/tesseract-LICENSE.txt` |
| Barlow (The Barlow Project Authors) | Google Fonts v13 | SIL Open Font License 1.1 | `vendor/fonts/barlow-*.ttf` | `docs/licenses/barlow-OFL.txt` |
| Barlow Condensed (The Barlow Project Authors) | Google Fonts v13 | SIL Open Font License 1.1 | `vendor/fonts/barlowcondensed-*.ttf` | `docs/licenses/barlowcondensed-OFL.txt` |

**pdf.js 3.11.174 is older than CVE-2024-4367 (fixed in 4.2.67):** a hostile PDF could run code when pdf.js is allowed to compile code
(its `isEvalSupported` option). Kept on purpose (Jonathan, 2026-11-24); an upgrade would be its own work order. Two things block it here,
and `node tools/checks.mjs` ("pdf.js eval guard") pins the second one: (1) the page's Content-Security-Policy has no `unsafe-eval` (pinned
as the whole policy in `tools/checks.mjs`); (2) `js/util.js` replaces `window.pdfjsLib` with a stand-in whose `getDocument` passes
`isEvalSupported:false` after the caller's options, and every file that opens a PDF imports `./util.js`. The `hygiene: CSP holds` loop
records what every `getDocument` call receives (a spy under the stand-in) and fails on anything but `false`.

**Tesseract (reading the words from a picture-only chart; Jonathan, 2026-12-18)** is loaded by `js/ocr.js` only when a chart has no text to read, and runs on the device with no network: `js/ocr.js` gives it a worker, a core and a language file under `vendor/tesseract/` by relative path (`workerPath`, `corePath`, `langPath`, `gzip:false`, `cacheMethod:'none'`), so Tesseract.js never reaches for its built-in CDN addresses (they are only defaults, overridden every time). The 8.3 MB folder is precached like every other app file. Only the plain (non-SIMD) core is shipped: it runs on every supported browser, and the SIMD one would add 2.9 MB to every update for a little speed. The language file is stored unzipped so a server that compresses on the way cannot change its bytes.

**qr (the QR code beside a code, and Scan; Jonathan, 2026-12-30)** is loaded by `js/qr.js` and `js/scan.js` with `import()` only when a QR code is drawn or scanned. It asks for nothing from the network. SHA-256 as on npm: `index.js` 3e3d38c37ecc5691b1edcc5b0dd6882b78280dc7f2130168bd7df074d1b21e47, `decode.js` 9d7c0bb9a53cf58db5499b437a92512847d560d2ac20eebfb17b1e3820552f29. Chosen over jsQR 1.4.0 after a test on 96 made-up bad camera pictures (tilted, blurred, noisy, glare): 45 read against 17, in 3 ms against 160. The package's `dom.js` (its own camera code) is not taken.

Rules: add a row here (and the license text) in the same commit that adds any new vendored file. The fonts are used unmodified and
are not sold on their own. Adding any library beyond these needs Jonathan's OK (see `CLAUDE.md`).
