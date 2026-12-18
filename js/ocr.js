/* Reading the words from a picture-only PDF (a scan or a photo), on the device, with no network (Jonathan, 2026-12-18).
   Tesseract.js and its files live in vendor/tesseract/ and are precached, so this works at a gig. Nothing is loaded from any
   other host: every path below is a relative path in this repo, passed in so Tesseract.js never uses its built-in CDN defaults.

   scanText(bytes, {onProgress, signal, drop}) draws each page with pdf.js at about 300 dpi, recognizes it, turns every recognized word into a text item
   {s, x, y, w, fs} in PDF points (y grows upward, as pdf.js reports it) and gives the pages to itemsToText in js/pdftext.js, the
   same grouping the typed-PDF reader uses (drop = [song, artist] is passed on to it). The PDF bytes are only read; nothing is stored. */

import {} from './util.js';                                   // installs the pdf.js stand-in (no eval) before any PDF opens
import {itemsToText} from './pdftext.js';

export const OCR_LIMITS = {maxPages: 12, dpi: 300, maxSide: 3300, maxPixels: 16e6};
const DIR = 'vendor/tesseract/';
const here = rel => new URL(rel, document.baseURI).href;      // one file of this app, as an address the worker can fetch

/* The smallest WebAssembly module that uses SIMD: the browser accepts it only when it can run SIMD (Safari 16.4 and newer, Chrome 91
   and newer). The two cores are the same engine; the SIMD one is faster. */
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
const hasSimd = () => { try{ return WebAssembly.validate(SIMD_PROBE); }catch(e){ return false; } };

const abortError = () => { try{ return new DOMException('Reading stopped.', 'AbortError'); }catch(e){ const x = new Error('Reading stopped.'); x.name = 'AbortError'; return x; } };

let loading = null;
/* tesseract.min.js adds window.Tesseract; loaded once, from this repo (script-src 'self'). */
function loadLibrary(){
  if(window.Tesseract) return Promise.resolve(window.Tesseract);
  if(!loading) loading = new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = DIR + 'tesseract.min.js';
    s.onload = () => (window.Tesseract ? ok(window.Tesseract) : no(new Error('The text reader did not start.')));
    s.onerror = () => { loading = null; s.remove(); no(new Error('The text reader could not be loaded.')); };
    document.head.appendChild(s);
  });
  return loading;
}

/* How big to draw a page: about 300 dpi, the long side at most 3300 px and under 16 million pixels in all (an iPad's canvas limit). */
export function pageScale(w, h, {dpi, maxSide, maxPixels} = OCR_LIMITS){
  return Math.min(dpi / 72, maxSide / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
}

/* The words Tesseract found on one page as text items in PDF points, y upward. `px` is the size of the canvas it read, `scale` the
   canvas pixels per PDF point, `hPts` the page height in points. A word sits on its line's baseline when Tesseract found one,
   so the words of one line share one y. */
export function wordItems(blocks, scale, hPts){
  const items = [];
  const flat = (blocks || []).flatMap(b => b.paragraphs || []).flatMap(p => p.lines || []);
  for(const ln of flat){
    const base = ln.baseline && ln.baseline.has_baseline !== false && ln.baseline.x1 !== ln.baseline.x0 ? ln.baseline : null;
    const lineH = ln.rowAttributes && ln.rowAttributes.row_height > 0 ? ln.rowAttributes.row_height : ln.bbox.y1 - ln.bbox.y0;
    for(const w of ln.words || []){
      const s = String(w.text || '').trim();
      if(!s || !w.bbox) continue;
      const mid = (w.bbox.x0 + w.bbox.x1) / 2;
      const yPx = base ? base.y0 + (base.y1 - base.y0) * (mid - base.x0) / (base.x1 - base.x0) : w.bbox.y1;
      items.push({s, x: w.bbox.x0 / scale, y: hPts - yPx / scale, w: (w.bbox.x1 - w.bbox.x0) / scale, fs: lineH / scale});
    }
  }
  return items;
}

/* The text of a picture-only PDF: {text, pages}. onProgress({page, pages, fraction, status}) fraction is 0 to 1 over the whole
   job; status is 'loading' until the reader is ready, then 'reading'. signal (an AbortSignal) stops it: the worker is ended and
   an AbortError is thrown. More than OCR_LIMITS.maxPages pages are refused (a plain Error). */
export async function scanText(bytes, {onProgress, signal, drop = null} = {}){
  const tell = (page, pages, fraction, status) => { try{ if(onProgress) onProgress({page, pages, fraction: Math.max(0, Math.min(1, fraction)), status}); }catch(e){} };
  if(signal && signal.aborted) throw abortError();
  if(typeof WebAssembly !== 'object') throw new Error('This browser cannot read the words from a picture.');
  const task = pdfjsLib.getDocument({data: new Uint8Array(bytes.slice(0))});
  let pdf, worker = null, finished = false;
  const cleanup = () => { finished = true; try{ if(worker) worker.terminate(); }catch(e){} worker = null; try{ task.destroy(); }catch(e){} };
  /* a stop, or a worker that dies, must end every wait below: a worker that was ended never answers */
  let stop;
  const stopped = new Promise((_, no) => { stop = no; });
  stopped.catch(() => {});
  const onAbort = () => { try{ if(worker) worker.terminate(); }catch(e){} stop(abortError()); };
  if(signal) signal.addEventListener('abort', onAbort, {once: true});
  const until = p => Promise.race([p, stopped]);
  try{
    pdf = await until(task.promise);
    const pages = pdf.numPages;
    if(pages > OCR_LIMITS.maxPages) throw new Error(`This chart has ${pages} pages. ChartShark can read the words from a picture of up to ${OCR_LIMITS.maxPages} pages at a time.`);
    tell(1, pages, 0, 'loading');
    const T = await until(loadLibrary());
    const pending = T.createWorker('eng', 1, {
      workerPath: here(DIR + 'worker.min.js'),
      corePath: here(DIR + (hasSimd() ? 'tesseract-core-simd-lstm.js' : 'tesseract-core-lstm.js')),
      langPath: here(DIR),
      workerBlobURL: false,
      gzip: true,
      cacheMethod: 'none',
      logger: m => { if(m && m.status === 'recognizing text' && typeof m.progress === 'number') progress = m.progress; },
      errorHandler: () => {},                                // a failed job rejects its own promise; nothing else needs to throw
    });
    let progress = 0;
    pending.then(w => { if(finished) w.terminate(); else { worker = w; w.worker.addEventListener('error', () => stop(new Error('The text reader stopped working.'))); } }, () => {});
    const made = await until(pending.catch(e => { throw new Error(typeof e === 'string' ? e : (e && e.message) || 'The text reader could not start.'); }));
    worker = made;
    const out = [];
    for(let n = 1; n <= pages; n++){
      if(signal && signal.aborted) throw abortError();
      progress = 0;
      tell(n, pages, (n - 1) / pages, 'reading');
      const page = await until(pdf.getPage(n));
      const base = page.getViewport({scale: 1});
      const scale = pageScale(base.width, base.height);
      const vp = page.getViewport({scale});
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      let blob = null;
      try{
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        await until(page.render({canvasContext: ctx, viewport: vp}).promise);
        blob = await until(new Promise((ok, no) => canvas.toBlob(b => (b ? ok(b) : no(new Error('This page could not be drawn to read it.'))), 'image/png')));
      }finally{ canvas.width = canvas.height = 0; page.cleanup(); }
      const ticker = setInterval(() => tell(n, pages, (n - 1 + progress) / pages, 'reading'), 400);
      let res;
      try{ res = await until(made.recognize(blob, {}, {text: false, blocks: true})); }
      finally{ clearInterval(ticker); }
      out.push(wordItems(res.data.blocks, scale, vp.height / scale));
      tell(n, pages, n / pages, 'reading');
    }
    return {text: itemsToText(out, {title: false, drop}), pages};
  }catch(e){
    if(signal && signal.aborted) throw abortError();
    throw e;
  }finally{
    if(signal) signal.removeEventListener('abort', onAbort);
    cleanup();
  }
}
