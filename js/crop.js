/* The crop editor: the whole current page with a draggable box. The box is stored as fractions of the full page. */
import {$, toast, hideToast, hooks} from './util.js';
import {explainError} from './errors.js';
import {saveSong, cropOf, CROP_MIN, load, songById} from './store.js';
import {STALE} from './saving.js';
import {V, renderPage, paintPage, draw} from './viewer.js';
import {release} from './pagecache.js';
import {contentBox, unionBox} from './autocrop.js';
import {isPhone} from './device.js';
import {clearUndo} from './undo.js';

const MIN = CROP_MIN;                // the box can't get smaller than 8% of the page
let loadTok = 0;
let st = null;                       // {pn, rect, auto?} while the editor is open; auto = the box Auto set, while it is unchanged

const sheet = () => $('#cropSheet'), box = () => $('#cropBox');
/* The bar's one line of words, #cropHint (a status: index.html). It says "Page N of M"; a message about what Auto, Reset or a refused save
   just did replaces it and stays until the next action or page change, then the page line is back. Messages go HERE while the Crop screen
   is open (Jonathan, 2026-12-21): a toast sits at the foot of the screen, right on top of the bar's own buttons. Toasts are for what is
   said after the screen has closed. */
const say = text => { $('#cropHint').textContent = text; };
const pageLine = () => { if(st) say(`Page ${st.pn} of ${V.n}`); };
function place(){
  const r = st.rect, b = box();
  b.style.left = r.x * 100 + '%'; b.style.top = r.y * 100 + '%'; b.style.width = r.w * 100 + '%'; b.style.height = r.h * 100 + '%';
}
export async function openCropper(){
  if(isPhone()) return;                                     // no Crop on a phone (js/device.js)
  if(!V.doc || V.brk) return;
  hideToast();                                              // one still showing from "Cropped page N" would sit on the bar's buttons
  $('#cropper').hidden = false;
  await showPage(V.page);
}
/* Shows page pn in the editor (the arrows in the bar move between pages, so any page of a spread can be cropped).
   keep: the same page shown again at a new size (redo()): the box, whether it is Auto's, and the bar's words stay. */
let shownPn = 1;
async function showPage(pn, keep){
  const cropper = $('#cropper'), stage = $('#cropStage'), token = ++loadTok;
  if(!keep) st = null;
  shownPn = pn;
  const W = stage.clientWidth - 32, H = stage.clientHeight - 32;
  let r;
  try{ r = await renderPage(pn, W, H, null); }catch(e){ if(token === loadTok) close(); return; }
  if(token !== loadTok || cropper.hidden) return;
  const cv = $('#cropCv'); cv.width = r.cv.width; cv.height = r.cv.height;
  cv.getContext('2d').drawImage(r.cv, 0, 0);
  if(keep) drag = null;      // one begun before this redraw is measured against the old size
  const sh = sheet(); sh.style.width = r.cw + 'px'; sh.style.height = r.ch + 'px';
  if(!keep){
    const cur = cropOf(V.song, pn);
    st = {pn, rect:cur ? {...cur} : {x:0, y:0, w:1, h:1}, auto:null};
  }
  place();
  if(!keep) pageLine();
  $('#cropPrev').disabled = pn <= 1; $('#cropNext').disabled = pn >= V.n;
}
/* The tablet was turned, or reset its graphics (the page came back white): the same page is shown again at the new size, 150 ms
   later like the viewer's pages. A drag ends where it is (its finger is measured against the old size). While Auto or Crop whole
   song is looking at pages, it waits. Nothing is saved. */
let again = 0, drag = null;
function redo(reset){
  if($('#cropper').hidden) return;
  drag = null;
  clearTimeout(again);
  again = setTimeout(() => {
    if($('#cropper').hidden) return;
    if(busy){ redo(reset); return; }
    /* the pages kept are as white as this one, and the viewer's own redraw may come later; clearing also empties a page that redraw
       is still drawing, so the viewer draws again */
    if(reset){ V.cache.clear(); draw(); }
    showPage(st ? st.pn : shownPn, !!st);
  }, 150);
}
/* Closing frees the editor's page-sized canvas (iPad Safari takes canvas memory back only from an emptied canvas). */
function close(){
  $('#cropper').hidden = true; st = null; loadTok++;
  say('');                                  // empty until the next page is drawn: "Page N of M" says the page is ready
  const cv = $('#cropCv'); cv.width = 0; cv.height = 0;
}
async function apply(whole){
  if(!st || busy) return;
  if(whole && autoKept() && V.n > 1){                      // Auto, then Crop whole song: the box fits the music on EVERY page
    const all = await everyPage();
    if(!all) return;
    st.rect = all; place();
  }
  const song = V.song, rect = {x:round(st.rect.x), y:round(st.rect.y), w:round(st.rect.w), h:round(st.rect.h)}, pn = st.pn;
  const full = rect.x <= .002 && rect.y <= .002 && rect.w >= .996 && rect.h >= .996;
  const plain = x => !!x && typeof x === 'object' && !Array.isArray(x);
  /* A copy: the viewer's record is changed only once the save went through (a refused save leaves the crop screen open, the page as it was). */
  let crop = plain(song.crop) ? JSON.parse(JSON.stringify(song.crop)) : {all:null, pages:{}};   // a crop that came damaged (a sync, a restore) is replaced by the new one
  if(!plain(crop.pages)) crop.pages = {};
  if(whole){ crop = {all:full ? null : rect, pages:{}}; }
  else if(full && !crop.all) delete crop.pages[pn];
  else crop.pages[pn] = rect;           // also when "no crop" is wanted on a page of a cropped song: the full rect overrides
  if(!await saveCrop(song, crop, 'Could not save the crop. Nothing was changed.')) return;
  close(); V.cache.clear(); draw();
  toast(whole ? 'Cropped the whole song' : `Cropped page ${pn}`);
}
/* Saves a copy of the song with `crop`; V.song (the state's record) takes it, and the new `updated`, only after the write went through.
   A refused save says why and leaves the crop screen open as it was. True when saved. A song another window saved in the meantime is
   read again, so the next tap saves over the newest one. */
let saving = false;                 // a second tap while the first save runs would look like another window to it
/* A song another window gave a new chart, or deleted: the chart on the screen is the old one, so its box must never be saved over
   the newest record. Kept by the song as it was opened; every later tap says the same and writes nothing. */
const outdated = new WeakMap();
const newChart = (s, song) => s.chartAt !== song.chartAt || (!!song.hash && s.hash !== song.hash);      // chartAt: a song opened before it had a hash
async function saveCrop(song, crop, fail){
  if(outdated.has(song)){ say(outdated.get(song)); return false; }
  if(saving) return false;
  saving = true;
  const next = {...song, crop};
  try{ await saveSong(next); clearUndo(); }       // not on the Undo list: Undo must not jump over it (js/undo.js)
  catch(err){                                                      // the screen stays open: the message goes in its bar, not over its buttons
    if(!err || err.name !== 'StaleWrite') say(explainError(err, fail));
    else {
      say(STALE);
      try{
        await load();
        const s = songById(song.id), why = !s ? 'This song was deleted in another window.' : newChart(s, song) ? 'This song has a new chart. Close it and open it again.' : '';
        if(why){ outdated.set(song, why); say(why); }
        else { V.song = s; draw(); }
        hooks.render();
      }catch(e){}
    }
    return false;
  }
  finally{ saving = false; }
  Object.assign(song, next);
  const rec = songById(song.id); if(rec) Object.assign(rec, next);      // the list may have been read again since the song was opened
  return true;
}
const round = n => Math.round(n * 1e4) / 1e4;

/* ---------- Auto (js/autocrop.js finds the music) ---------- */
let busy = false;
const AUTO_PX = 700;                 // pages are looked at this size (CSS px, times the pixel ratio): plenty to find the edges of the music
/* The box around the music of page pn, drawn uncropped for this purpose only (not the viewer's cache); null for a blank page. */
async function findOn(pn){
  const {cv} = await paintPage(V.doc, pn, AUTO_PX, AUTO_PX, {x:0, y:0, w:1, h:1});
  try{ return contentBox(cv.getContext('2d', {willReadFrequently:true}).getImageData(0, 0, cv.width, cv.height), MIN); }
  finally{ release(cv); }
}
/* True while the box is still the one Auto set (a drag after Auto makes it the person's own box). */
function autoKept(){
  const a = st && st.auto, r = st && st.rect, eq = (p, q) => Math.abs(p - q) < 1e-6;
  return !!a && eq(a.x, r.x) && eq(a.y, r.y) && eq(a.w, r.w) && eq(a.h, r.h);
}
function lockBar(on){
  busy = on;
  for(const id of ['#cropAuto', '#cropPage', '#cropSong', '#cropReset', '#cropPrev', '#cropNext']) $(id).disabled = on;
  if(!on && st){ $('#cropPrev').disabled = st.pn <= 1; $('#cropNext').disabled = st.pn >= V.n; }
}
async function auto(){
  if(!st || busy) return;
  const s = st, doc = V.doc;
  lockBar(true); pageLine(); say('Looking for the music\u2026');
  let box;
  try{ box = await findOn(s.pn); }
  catch(err){ if(st === s) say('Could not look at this page. Drag the box instead.'); return; }
  finally{ lockBar(false); }
  if(st !== s || V.doc !== doc) return;                    // the page changed or the editor closed meanwhile
  if(!box){ say('No music found on this page. Drag the box instead.'); return; }
  st.rect = box; st.auto = {...box}; place();
  say(V.n > 1 ? 'Box set around the music. Crop whole song fits every page.' : 'Box set around the music. Adjust it if you like.');
}
/* The box that holds the music of every page (each found like Auto, then joined), so a song-wide crop cuts nothing anywhere.
   Any page that cannot be looked at stops it: null, the crop screen stays open as it was. */
async function everyPage(){
  const s = st, doc = V.doc, n = V.n, hint = $('#cropHint'), was = hint.textContent, boxes = [];
  let failed = false;
  lockBar(true);
  try{
    for(let pn = 1; pn <= n; pn++){
      say(`Checking page ${pn} of ${n}…`);
      boxes.push(pn === s.pn ? s.auto : await findOn(pn));
      if(st !== s || V.doc !== doc) return null;
    }
  }
  catch(err){ failed = st === s; return null; }
  finally{ lockBar(false); if(st === s) say(failed ? 'Could not look at every page. Nothing was changed.' : was); }
  return unionBox(boxes);
}

export function initCrop(){
  $('#cropCancel').onclick = close;
  $('#cropAuto').onclick = auto;
  $('#cropPage').onclick = () => { if(!busy) pageLine(); apply(false); };
  $('#cropSong').onclick = () => { if(!busy) pageLine(); apply(true); };
  $('#cropPrev').onclick = () => st && !busy && showPage(st.pn - 1);
  $('#cropNext').onclick = () => st && !busy && showPage(st.pn + 1);
  $('#cropReset').onclick = async () => {
    if(!st || busy) return;
    pageLine();
    const song = V.song, pn = st.pn; let msg;
    if(outdated.has(song)){ say(outdated.get(song)); return; }      // before "no crop" is said of the old record
    const crop = song.crop && typeof song.crop === 'object' ? JSON.parse(JSON.stringify(song.crop)) : null;      // a copy, see apply()
    if(crop && crop.pages && crop.pages[pn]){ delete crop.pages[pn]; msg = 'Page crop removed'; }
    else if(crop && crop.all){ crop.all = null; msg = 'Song crop removed'; }
    else { st.rect = {x:0, y:0, w:1, h:1}; place(); say('This page has no crop'); return; }
    if(!await saveCrop(song, crop, 'Could not remove the crop. Nothing was changed.')) return;
    close(); V.cache.clear(); draw(); toast(msg);
  };
  addEventListener('keydown', e => { if(e.key === 'Escape' && !$('#cropper').hidden) close(); });   // also while the page is still being drawn (st not set yet): Escape and back close it

  /* dragging: a handle resizes, the box body moves */
  const stageEl = $('#cropStage');
  addEventListener('resize', () => redo(false));
  $('#cropCv').addEventListener('contextrestored', () => redo(true));
  stageEl.addEventListener('pointerdown', e => {
    if(!st || busy) return;
    const h = e.target.closest('.ch'), inBox = e.target.closest('#cropBox');
    if(!h && !inBox) return;
    e.preventDefault(); pageLine();                         // a drag is the next action: the page line comes back
    try{ stageEl.setPointerCapture(e.pointerId); }catch(err){}
    drag = {pid:e.pointerId, mode:h ? h.dataset.h : 'move', x0:e.clientX, y0:e.clientY, r0:{...st.rect}, b:sheet().getBoundingClientRect()};
  });
  stageEl.addEventListener('pointermove', e => {
    if(!drag || e.pointerId !== drag.pid) return;
    const dx = (e.clientX - drag.x0) / drag.b.width, dy = (e.clientY - drag.y0) / drag.b.height, r0 = drag.r0, m = drag.mode;
    let l = r0.x, t = r0.y, r = r0.x + r0.w, b = r0.y + r0.h;
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    if(m === 'move'){
      const nx = clamp(l + dx, 0, 1 - r0.w), ny = clamp(t + dy, 0, 1 - r0.h);
      st.rect = {x:nx, y:ny, w:r0.w, h:r0.h}; place(); return;
    }
    if(m.includes('w')) l = clamp(l + dx, 0, r - MIN);
    if(m.includes('e')) r = clamp(r + dx, l + MIN, 1);
    if(m.includes('n')) t = clamp(t + dy, 0, b - MIN);
    if(m.includes('s')) b = clamp(b + dy, t + MIN, 1);
    st.rect = {x:l, y:t, w:r - l, h:b - t}; place();
  });
  const end = e => { if(drag && e.pointerId === drag.pid) drag = null; };
  stageEl.addEventListener('pointerup', end); stageEl.addEventListener('pointercancel', end);
}
