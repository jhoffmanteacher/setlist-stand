import {esc, toast, modal, fileName, saveBlob, canShareFile, shareBlob} from './util.js';
import {get, getInk, liveStrokes, songById, cropOf, setRows, isMissing} from './store.js';
import {gigOf} from './gigdate.js';
import {stripActive} from './songpdf.js';
import {drawn} from './drawguard.js';

/* The stored chart of song `id`, for a job that goes on without one that fails (printing, Download all, Share, share import): null
   when none is stored, {unreadable:true} when it will not read, else {buf} (no buf with `bytes` false). A tablet's storage can fail
   once and then answer, so it is tried twice. When the song's own record will not read either, it is the storage as a whole: that
   error is let out. */
export async function storedChart(id, bytes = true){
  for(let again = false;; again = true){
    try{
      const blob = await get('files', id);
      return blob ? {size:blob.size, blob, buf:bytes ? await blob.arrayBuffer() : null} : null;
    }catch(e){
      if(!again){ await new Promise(r => setTimeout(r, 300)); continue; }
      await get('songs', id);
      return {unreadable:true};
    }
  }
}
/* A setlist row whose song has not arrived on this tablet is not printed or sent: the sentence that says so, or ''. */
export function awayLine(st){
  const n = new Set(setRows(st).filter(isMissing).map(it => it.id)).size;
  return n ? `${n} song${n == 1 ? '' : 's'} in this setlist ${n == 1 ? 'is' : 'are'} not on this tablet yet and ${n == 1 ? 'was' : 'were'} left out.` : '';
}

/* A mark's colour for pdf-lib. One that is not #rrggbb (a damaged backup or sync) prints black: it must never fail the whole PDF. */
const hexRgb = h => typeof h === 'string' && /^#[0-9a-f]{6}$/i.test(h)
  ? PDFLib.rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255) : PDFLib.rgb(0, 0, 0);

/* The part of a copied page a reader shows, the way pdf.js (the viewer) works it out: the MediaBox and CropBox each put in
   order (a box may be written corner to corner either way round), the CropBox cut down to the MediaBox, the MediaBox
   alone when there is no CropBox or the two do not overlap. {x, y, width, height}, width and height above 0, or null. */
function viewBox(pg){
  const rect = get => {
    try{
      const a = get(); if(!a || typeof a.size !== 'function' || a.size() !== 4) return null;
      const n = [0, 1, 2, 3].map(i => { const v = a.lookup(i); return v && typeof v.asNumber === 'function' ? v.asNumber() : NaN; });
      if(!n.every(Number.isFinite)) return null;
      const r = [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
      return r[2] > r[0] && r[3] > r[1] ? r : null;
    }catch(e){ return null; }
  };
  const media = rect(() => pg.node.MediaBox()) || [0, 0, 612, 792];     // pdf.js uses Letter when a page has no usable MediaBox
  const crop = rect(() => pg.node.CropBox());
  let v = media;
  if(crop){
    const i = [Math.max(crop[0], media[0]), Math.max(crop[1], media[1]), Math.min(crop[2], media[2]), Math.min(crop[3], media[3])];
    if(i[2] > i[0] && i[3] > i[1]) v = i;
  }
  return {x:v[0], y:v[1], width:v[2] - v[0], height:v[3] - v[1]};
}

/* Where a point of the displayed page (u, v as fractions, origin top-left) sits in the PDF's own coordinates. */
function toPdf(box, rot, u, v){
  const {x, y, width:W, height:H} = box;
  if(rot === 90) return [x + v * W, y + u * H];
  if(rot === 180) return [x + (1 - u) * W, y + v * H];
  if(rot === 270) return [x + (1 - v) * W, y + (1 - u) * H];
  return [x + u * W, y + (1 - v) * H];
}

/* Only finite numbers reach pdf-lib: one NaN or Infinity in a path makes it throw and the whole print fails. */
const finitePt = p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/* Protected pages print as pictures: rendered by pdf.js with the long side this many pixels (about 200 dpi for
   Letter), saved as JPEG at this quality. */
const PIC_PX = 2200, PIC_Q = .9;

/* Opens PDF bytes with pdf.js (util.js has already made getDocument use isEvalSupported:false).
   Returns the document, or {why:'password'} when it needs a real password to open at all, or {why:'broken'}. */
async function openWithPdfjs(buf){
  const task = pdfjsLib.getDocument({data:new Uint8Array(buf)});
  try{ return await task.promise; }
  catch(e){ try{ task.destroy(); }catch(e2){} return {why:e && e.name === 'PasswordException' ? 'password' : 'broken'}; }
}

/* Page pn of a pdf.js document as a JPEG embedded in `out`, sized in points like the page as displayed (rotation
   applied, so the new page needs no /Rotate). Only one canvas exists at a time, and it is emptied before returning. */
async function pictureOf(doc, pn, out){
  const p = await doc.getPage(pn);
  const v1 = p.getViewport({scale:1});
  const vp = p.getViewport({scale:PIC_PX / Math.max(v1.width, v1.height)});
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(vp.width)); cv.height = Math.max(1, Math.round(vp.height));
  try{
    const c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
    await drawn(p, p.render({canvasContext:c, viewport:vp}));
    const jpg = await new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('JPEG failed')), 'image/jpeg', PIC_Q));
    return {img:await out.embedJpg(await jpg.arrayBuffer()), w:v1.width, h:v1.height};
  } finally { cv.width = cv.height = 0; p.cleanup(); }
}

/* One PDF with every song in order, annotations optional. Cropped pages print cropped (the page's CropBox).
   A protected (encrypted) PDF is never copied: pdf-lib cannot decode it and would print blank pages. Without
   opts.pictures such songs are left out and returned in `locked` (song ids, each once); with it, pdf.js renders their
   pages and they print as pictures, marks and crop placed exactly as on copied pages. A file pdf.js cannot open
   either (it needs a real password, or is damaged) is always left out and returned in `left` ({id, why}, each once).
   opts.progress(done, total) is told after each picture page; opts.cancelled() stops early (bytes null). */
export async function buildSetPdf(ids, withInk, opts = {}){
  const {PDFDocument, LineCapStyle, StandardFonts, degrees} = PDFLib;
  const locked = [], left = [], seen = new Map();    // seen: id -> {pics} | {pages} | {why}, for encrypted songs
  let lockedPages = 0, done = 0;
  const out = await PDFDocument.create();
  out.setTitle('Setlist');
  const font = await out.embedFont(StandardFonts.HelveticaBold);
  /* The built-in PDF font only knows Western letters. Musical signs become their plain look-alikes; anything else it can't draw is dropped. */
  const known = new Set(font.getCharacterSet());
  const printable = str => [...str.replace(/♯/g, '#').replace(/♭/g, 'b').replace(/♮/g, 'n')].filter(ch => known.has(ch.codePointAt(0))).join('');
  /* A line's width as drawn: letter by letter, because widthOfTextAtSize takes off kerning that drawText does not apply. */
  const drawnWidth = (str, size) => [...str].reduce((sum, ch) => sum + font.widthOfTextAtSize(ch, size), 0);
  /* Annotations, then the crop, of one output page. box and rot describe the page as pdf-lib sees it. */
  const markPage = async (pg, box, rot, id, song, pn) => {
    /* Marks are stored as fractions of the page AS DISPLAYED (rotation applied), so every point goes through toPdf. */
    const dispW = rot % 180 ? box.height : box.width, dispH = rot % 180 ? box.width : box.height;
    const strokes = withInk ? liveStrokes(await getInk(id, pn)) : [];
    for(const s of strokes){
      if(s.t === 'text'){
        if(!Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.size) || typeof s.text !== 'string') continue;
        const lines = s.text.split('\n').map(printable);
        let px = s.size * dispW, u = s.x;
        /* The screen draws a note in another letter; this one is wider in places. A note that would pass the right edge of
           what is shown (the page, or its crop) is drawn a little smaller, and if need be further left, never past the left. */
        const cr = cropOf(song, pn), left = cr ? cr.x : 0, right = cr ? cr.x + cr.w : 1;
        const wide = lines.reduce((max, ln) => Math.max(max, drawnWidth(ln, px) / dispW), 0);
        if(u < right && u + wide > right){
          const k = Math.max(.7, (right - u) / wide);
          px *= k;
          u = Math.min(u, Math.max(left, right - wide * k));
        }
        lines.forEach((ln, k) => {
          if(!ln) return;
          const [x, y] = toPdf(box, rot, u, s.y + (.85 + 1.2 * k) * px / dispH);     // the baseline of line k
          pg.drawText(ln, {x, y, size:px, font, color:hexRgb(s.c), rotate:degrees(rot)});
        });
        continue;
      }
      const ok = Array.isArray(s.p) ? s.p.filter(finitePt) : [];
      if(!ok.length || !Number.isFinite(s.w)) continue;
      const pts = ok.length === 1 ? [ok[0], [ok[0][0] + .0005, ok[0][1]]] : ok;
      /* drawSvgPath flips y, so the path is written with -Y to land on PDF coordinates (X, Y) */
      const path = pts.map((p, j) => { const [X, Y] = toPdf(box, rot, p[0], p[1]); return (j ? 'L' : 'M') + X.toFixed(2) + ' ' + (-Y).toFixed(2); }).join(' ');
      pg.drawSvgPath(path, {x:0, y:0, borderColor:hexRgb(s.c), borderWidth:s.w * dispW,
        borderOpacity:s.t === 'hl' ? .4 : 1, borderLineCap:s.t === 'hl' ? LineCapStyle.Butt : LineCapStyle.Round});
    }
    const cr = cropOf(song, pn);       // set last: the marks above are placed against the uncropped page
    if(cr){
      const a = toPdf(box, rot, cr.x, cr.y), b = toPdf(box, rot, cr.x + cr.w, cr.y + cr.h);
      pg.setCropBox(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    }
  };
  /* An encrypted song: open it with pdf.js once; render its pages (pictures) or just count them (first look). */
  const protectedSong = async (id, blob) => {
    if(seen.has(id)) return seen.get(id);
    let r;
    const doc = await openWithPdfjs(await blob.arrayBuffer());
    if(doc.why) r = {why:doc.why};
    else try{
      if(!opts.pictures) r = {pages:doc.numPages};
      else {
        const pics = [];
        for(let pn = 1; pn <= doc.numPages; pn++){
          if(opts.cancelled && opts.cancelled()) return null;
          pics.push(await pictureOf(doc, pn, out));
          if(opts.progress) opts.progress(++done, opts.total || doc.numPages);
        }
        r = {pics};
      }
    } catch(e){
      if(!e || !e.heavy) throw e;
      r = {why:'heavy'};                        // left out and named; the other songs still print
    } finally { doc.destroy(); }
    if(r.why) left.push({id, why:r.why}); else { locked.push(id); lockedPages += r.pics ? r.pics.length : r.pages; }
    seen.set(id, r);
    return r;
  };
  /* A song with no stored PDF, or one pdf-lib cannot read or copy, is left out and named (`left`, each once); the rest print. */
  const leaveOut = (id, why) => { if(!left.some(x => x.id === id)) left.push({id, why}); };
  for(const id of ids){
    if(opts.cancelled && opts.cancelled()) return {bytes:null, locked, left, lockedPages, cancelled:true};
    const got = await storedChart(id);
    if(!got || got.unreadable){ leaveOut(id, got ? 'broken' : 'missing'); continue; }
    const blob = got.blob, song = songById(id);
    /* Detected with isEncrypted, not by catching EncryptedPDFError: pdf-lib's bundled build throws it as a plain Error
       (instanceof and .name do not identify it). ignoreEncryption only lets the check run; the file is not copied. */
    let src;
    try{ src = await PDFDocument.load(got.buf, {ignoreEncryption:true}); }
    catch(e){ leaveOut(id, 'broken'); continue; }
    if(src.isEncrypted){
      const r = await protectedSong(id, blob);
      if(!r) return {bytes:null, locked, left, lockedPages, cancelled:true};
      /* a picture page is new output: page size = the pdf.js page at scale 1, no /Rotate, so marks map with rot 0 */
      if(r.pics) for(const [i, pic] of r.pics.entries()){
        const pg = out.addPage([pic.w, pic.h]);
        pg.drawImage(pic.img, {x:0, y:0, width:pic.w, height:pic.h});
        await markPage(pg, {x:0, y:0, width:pic.w, height:pic.h}, 0, id, song, i + 1);
      }
      continue;
    }
    try{ stripActive(src); }catch(e){}          // scripts, links and attached files stay behind (js/songpdf.js); a PDF it cannot go through prints as before
    let pages;
    try{ pages = await out.copyPages(src, src.getPageIndices()); }catch(e){ leaveOut(id, 'broken'); continue; }
    for(let i = 0; i < pages.length; i++){
      const pg = out.addPage(pages[i]);
      const box = viewBox(pg);         // what the viewer shows: marks are fractions of it (a reversed or oversized box must not mirror or shift them)
      const rot = ((pg.getRotation().angle % 360) + 360) % 360;
      await markPage(pg, box, rot, id, song, i + 1);
    }
  }
  return {bytes:out.getPageCount() ? await out.save() : null, locked, left, lockedPages};
}

/* The file a setlist's PDF is saved as: its gig date first when it has one ("2026-10-18 Sf October 18 2026.pdf"). Download PDF and
   Download all (js/downloadall.js, its list files) name files the same way. */
export const setBaseName = st => fileName((gigOf(st) ? gigOf(st) + ' ' : '') + st.name);
export const setFileName = st => setBaseName(st) + '.pdf';

export function printDialog(st, ids){
  const m = modal(`<h2>Download ${esc(st.name)}</h2><p class="hint">Makes one PDF with all ${ids.length} songs in setlist order.</p>
    <label class="opt"><input type="checkbox" id="pInk" checked>Include my annotations</label>
    <div class="btns"><button data-x>Cancel</button><button class="pri" data-ok>Make PDF</button></div>`);
  const box = m.querySelector('.box');
  const name = setFileName(st);
  const save = bytes => {
    const away = awayLine(st);
    const blob = new Blob([bytes], {type:'application/pdf'});
    saveBlob(blob, name);
    if(canShareFile(blob, name)){
      box.innerHTML = `<h2 id="printDone">PDF saved</h2><p class="hint">${esc(name)} is in your downloads.</p>${away ? `<p class="hint">${esc(away)}</p>` : ''}<div class="btns"><button data-share>Share…</button><button class="pri" data-x>Done</button></div>`;
      box.setAttribute('aria-labelledby', 'printDone');
      m.querySelector('[data-x]').onclick = () => m.remove();
      m.querySelector('[data-share]').onclick = () => shareBlob(blob, name);
      box.focus();
    } else { m.remove(); toast(away ? 'PDF saved. ' + away : 'PDF saved'); }
  };
  const titleOf = id => songById(id)?.title || 'A song';
  const WHY = {password:'needs a password, so it can\'t be printed.', broken:'could not be read, so it can\'t be printed.',
    missing:'has no PDF stored on this tablet, so it can\'t be printed.', heavy:'has a page with too much to draw, so it can\'t be printed.'};
  /* Protected songs: say which, and offer to print them as pictures, or the rest without them (never blank pages
     without a word). Songs pdf.js cannot open at all are named on their own lines and always left out. */
  const askLocked = (bytes, locked, left, lockedPages, withInk) => {
    const pics = [...new Set(locked.map(titleOf))];
    const head = pics.length ? (pics.length === 1 ? 'One chart is protected' : pics.length + ' charts are protected')
      : (left.length === 1 ? 'One song' : left.length + ' songs') + ' can\'t be printed';
    box.innerHTML = `<h2 id="printLocked">${head}</h2>
      ${pics.length ? `<ul class="locked">${pics.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
      <p class="hint">These charts are protected, so they print as pictures: the text will not be selectable and the file is larger.</p>` : ''}
      ${left.length ? `<ul class="locked left">${left.map(x => `<li>${esc(titleOf(x.id))} ${WHY[x.why] || WHY.broken}</li>`).join('')}</ul>` : ''}
      <div class="btns"><button data-x>Cancel</button>${bytes ? `<button ${pics.length ? '' : 'class="pri" '}data-without>Print without them</button>` : ''}${pics.length ? '<button class="pri" data-pics>Print them as pictures</button>' : ''}</div>`;
    box.setAttribute('aria-labelledby', 'printLocked');
    m.querySelector('[data-x]').onclick = () => m.remove();
    if(bytes) m.querySelector('[data-without]').onclick = () => save(bytes);
    if(pics.length) m.querySelector('[data-pics]').onclick = () => asPictures(lockedPages, withInk, left);
    box.focus();
  };
  const asPictures = async (total, withInk, knownLeft = []) => {
    const status = n => `Preparing protected pages: ${n} of ${total}`;
    box.innerHTML = `<h2 id="printWork">Making PDF</h2><p class="hint" id="pStatus" role="status">${status(0)}</p><div class="btns"><button data-x>Cancel</button></div>`;
    box.setAttribute('aria-labelledby', 'printWork');
    box.focus();                            // the button that was pressed is gone: keep the keyboard (and Escape) inside the dialog
    m.querySelector('[data-x]').onclick = () => m.remove();
    const line = m.querySelector('#pStatus');
    try{
      const {bytes, left} = await buildSetPdf(ids, withInk, {pictures:true, total, progress:n => { line.textContent = status(n); }, cancelled:() => !m.isConnected});
      if(!m.isConnected) return;            // cancelled while it was working
      /* a chart that opened on the first look but not now (say pdf.js ran out of memory) is never dropped without a word */
      const lost = left.filter(x => !knownLeft.some(k => k.id === x.id));
      if(lost.length) askLocked(bytes, [], lost, 0, withInk);
      else if(bytes) save(bytes); else { m.remove(); toast('Could not make the PDF'); }
    }catch(err){ m.remove(); toast('Could not make the PDF'); }
  };
  m.querySelector('[data-x]').onclick = () => m.remove();
  m.querySelector('[data-ok]').onclick = async ev => {
    const withInk = m.querySelector('#pInk').checked; ev.target.disabled = true; ev.target.textContent = 'Working…';
    try{
      const {bytes, locked, left, lockedPages} = await buildSetPdf(ids, withInk);
      if(!m.isConnected) return;            // cancelled while it was working
      if(locked.length || left.length) askLocked(bytes, locked, left, lockedPages, withInk);
      else if(bytes) save(bytes);
      else { m.remove(); toast('Could not make the PDF'); }
    }catch(err){ m.remove(); toast('Could not make the PDF'); }
  };
}
