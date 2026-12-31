/* Pen, highlighter, eraser and text notes. Everything is stored apart from the PDF, as fractions of the FULL page,
   so marks never move when a crop changes. A canvas carries the crop it is drawn through in cv._crop. */
import {$, esc, toast, armed, disarm, uid, modal} from './util.js';
import {explainError} from './errors.js';
import {putInk, reconcile, liveStrokes, stamp} from './store.js';
import {V, stage, viewer, draw, toolsFit, redrawForTools} from './viewer.js';
import {isPhone} from './device.js';

const FULL = {x:0, y:0, w:1, h:1};
const cropOfCv = cv => cv._crop || FULL;
export const SIZES = {small:.012, medium:.018, large:.028};
const PEN_COLORS = ['#1a1a1a', '#d62828', '#1f5fd6'];
/* Pen line widths, as fractions of the page width (what a stroke's `w` holds). Medium is what the pen always drew.
   Strokes already saved keep whatever width they have. The highlighter is fixed at HL_W. The choice is kept in
   localStorage `ss-pen-w` ('thin' | 'medium' | 'thick'). */
export const PEN_W = {thin:.002, medium:.003, thick:.005};
const HL_W = .02;
let penW = 'medium';
try{ const k = localStorage.getItem('ss-pen-w'); if(k && Object.hasOwn(PEN_W, k)) penW = k; }catch(e){}
const FONT = '600 {px}px Barlow, system-ui, sans-serif';

/* A mark that came damaged (a backup, a sync) is skipped, never allowed to stop the page drawing: a note needs its text,
   a stroke needs a list of points; a point that is not two finite numbers is left out; a colour that is not #rrggbb is
   drawn black. */
const HEX = /^#[0-9a-f]{6}$/i;
const colourOf = c => typeof c === 'string' && HEX.test(c) ? c : '#1a1a1a';
const okPt = p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);
export const drawableNote = s => !!s && s.t === 'text' && typeof s.text === 'string' && Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.size);
export function paint(cv, strokes){
  const c = cv.getContext('2d'), w = cv.width, h = cv.height, cr = cropOfCv(cv), pw = w / cr.w;
  c.clearRect(0, 0, w, h);
  for(const s of Array.isArray(strokes) ? strokes : []){
    if(!s || typeof s !== 'object' || s.deleted) continue;
    c.save();
    try{
      if(s.t === 'text'){
        if(!drawableNote(s)) continue;
        const px = s.size * pw; c.font = FONT.replace('{px}', px); c.fillStyle = colourOf(s.c); c.textBaseline = 'top';
        s.text.split('\n').forEach((ln, i) => c.fillText(ln, (s.x - cr.x) / cr.w * w, (s.y - cr.y) / cr.h * h + i * px * 1.2));
        continue;
      }
      const pts = Array.isArray(s.p) ? s.p.filter(okPt) : [];
      if(!pts.length) continue;
      const X = p => (p[0] - cr.x) / cr.w * w, Y = p => (p[1] - cr.y) / cr.h * h;
      c.lineCap = 'round'; c.lineJoin = 'round';
      c.strokeStyle = colourOf(s.c); c.lineWidth = (Number.isFinite(s.w) && s.w > 0 ? s.w : PEN_W.medium) * pw;
      if(s.t === 'hl'){ c.globalAlpha = .4; c.lineCap = 'butt'; }
      c.beginPath();
      pts.forEach((p, i) => i ? c.lineTo(X(p), Y(p)) : c.moveTo(X(p), Y(p)));
      if(pts.length === 1) c.lineTo(X(pts[0]) + .5, Y(pts[0]));
      c.stroke();
    }catch(e){ /* this mark only */ }
    finally{ c.restore(); }
  }
}
const r4 = n => Math.round(n * 1e4) / 1e4;
function tidy(s){
  const p = [];
  for(const pt of s.p){ const l = p[p.length - 1]; if(!l || Math.hypot(pt[0] - l[0], pt[1] - l[1]) > .0015) p.push([r4(pt[0]), r4(pt[1])]); }
  return {...s, p};
}
function saveInk(id, pn, strokes){ putInk(id, pn, strokes).catch(err => toast(explainError(err, 'Could not save that mark. Your music is safe.'))); }
/* pointer position as fractions of the full page; null when it cannot be measured (a canvas no longer on the
   screen has zero size, and x / 0 would store Infinity, which no printer can draw) */
function ptOn(cv, e){
  const r = cv.getBoundingClientRect(), cr = cropOfCv(cv);
  if(!cv.isConnected || !(r.width > 0) || !(r.height > 0)) return null;
  const p = [cr.x + (e.clientX - r.left) / r.width * cr.w, cr.y + (e.clientY - r.top) / r.height * cr.h];
  return Number.isFinite(p[0]) && Number.isFinite(p[1]) ? p : null;
}
const toScreen = (cv, r, p) => { const cr = cropOfCv(cv); if(!okPt(p)) return [NaN, NaN]; return [(p[0] - cr.x) / cr.w * r.width, (p[1] - cr.y) / cr.h * r.height]; };

/* The gesture in progress: everything it needs is captured at pointerdown (song id, page, its strokes in c.arr,
   the canvas, the tool), so nothing that changes meanwhile (the song or page on screen, the tool) can send the mark
   to another page or throw. The viewer refuses page turns while it is set (inkBusy). A pen-down on a canvas that is not
   the open song's (cv._ink, set by draw()) is ignored: during a song change the old song's page is still on screen while
   V already holds the new song. */
let cur = null, raf = 0;
/* A gesture whose pointer sent nothing for 3 s (the app was switched away, capture was lost) is stale: it no longer
   blocks page turns or a new pen-down. It still saves to its own song and page when it ends. */
const STALE_MS = 3000;
const isStale = c => Date.now() - c.t > STALE_MS;
export const inkBusy = () => !!cur && !isStale(cur);
/* Ends the gesture in progress: a stroke or erase saves what is there, a note drag is put back. */
function endCur(keepNote){
  const c = cur; if(!c) return;
  if(c.kind === 'note'){ cur = null; endNote(c, !(keepNote && c.moved)); } else endStroke();
}
export function inkReset(){ endCur(false); }
/* The canvas the gesture draws on. If the viewer redrew the same page (a resize), the new canvas for it. */
function curCv(c){
  if(c.cv.isConnected || V.id !== c.id) return c.cv;
  const cv = stage.querySelector(`.ink[data-pn="${c.pn}"]`);
  if(cv) c.cv = cv;
  return c.cv;
}
/* Shows c.arr on screen and in V.ink, only while that song is still the one open. */
function showArr(c, arr){
  if(V.id !== c.id) return;
  V.ink.set(c.pn, arr);
  const cv = curCv(c); if(cv.isConnected) paint(cv, arr);
}
function live(){
  if(raf) return;
  raf = requestAnimationFrame(() => { raf = 0; if(cur && cur.s && V.id === cur.id){ const cv = curCv(cur); if(cv.isConnected) paint(cv, cur.arr.concat([cur.s])); } });
}
/* The eraser and a stroke are both LINES, not dots: a line drawn very fast is a few points far apart, and a quick wipe is a
   few places far apart, so each is compared segment by segment. Screen pixels. */
const toSeg = (p, a, b) => {                  // from a point to a segment
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
};
const side = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
/* true when segment a-b comes within `reach` of segment c-d (they cross, or an end of one is that close to the other) */
const near = (a, b, c, d, reach) => (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0)
  || toSeg(a, c, d) < reach || toSeg(b, c, d) < reach || toSeg(c, a, b) < reach || toSeg(d, a, b) < reach;
/* A stroke's good points and the box round them (fractions of the page), worked out once: a page can hold many long strokes. */
const boxes = new WeakMap();
function boxOf(p){
  let b = boxes.get(p);
  if(!b){
    b = {pts:p.filter(okPt), x0:Infinity, y0:Infinity, x1:-Infinity, y1:-Infinity};
    for(const [x, y] of b.pts){ b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y); }
    boxes.set(p, b);
  }
  return b;
}
/* Erases what the eraser went over on its way from where it last was to where it is now (the places the browser gathered in
   between included, as drawing does). */
function eraseAt(e){
  const cv = curCv(cur); if(!cv.isConnected) return;
  const r = cv.getBoundingClientRect(), cr = cropOfCv(cv);
  if(!(r.width > 0) || !(r.height > 0)) return;
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  const path = (evs.length ? evs : [e]).map(ev => [ev.clientX - r.left, ev.clientY - r.top]);
  /* the last place is kept as fractions of the page, and dropped when the page was drawn anew meanwhile (the tablet turned) */
  if(cur.last && cur.last.cv === cv) path.unshift(toScreen(cv, r, cur.last.p));
  const [ex, ey] = path[path.length - 1];
  cur.last = {cv, p:[cr.x + ex / r.width * cr.w, cr.y + ey / r.height * cr.h]};
  if(path.length === 1) path.push(path[0]);
  const xs = path.map(q => q[0]), ys = path.map(q => q[1]), left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const arr = cur.arr;
  const hit = s => {
    if(s.deleted || s.t === 'text' || !Array.isArray(s.p)) return false;
    const reach = 14 + s.w * r.width / cr.w / 2, b = boxOf(s.p);
    const X = x => (x - cr.x) / cr.w * r.width, Y = y => (y - cr.y) / cr.h * r.height;
    if(!(X(b.x0) - reach < right && X(b.x1) + reach > left && Y(b.y0) - reach < bottom && Y(b.y1) + reach > top)) return false;
    const pts = b.pts.map(p => [X(p[0]), Y(p[1])]);
    return pts.some((q, i) => {
      if(!i && pts.length > 1) return false;                // a stroke of one point is a segment from it to itself
      const prev = pts[i - 1] || q;
      if(Math.min(prev[0], q[0]) - reach > right || Math.max(prev[0], q[0]) + reach < left
        || Math.min(prev[1], q[1]) - reach > bottom || Math.max(prev[1], q[1]) + reach < top) return false;
      return path.some((to, j) => j > 0 && near(path[j - 1], to, prev, q, reach));
    });
  };
  if(arr.some(hit)){
    const keep = arr.map(s => hit(s) ? {id:s.id, deleted:true, updated:stamp(s)} : s);     // stamp(): the marker beats the stroke, even one dated ahead
    cur.arr = keep; cur.changed = true; showArr(cur, keep);
  }
}
/* Undo belongs to the song showing: V.hist is emptied whenever the song changes (js/viewer.js), and a gesture that ends
   after its song has gone (a stale one, ended later) saves but leaves no Undo step, so Undo can never change a song that
   is off the screen. */
function undoable(c){ if(c.id === V.id) V.hist.push({id:c.id, pn:c.pn, before:c.before}); }
function endStroke(){
  const c = cur; cur = null;
  if(c.s && c.s.p.length){ c.arr = c.arr.concat([tidy(c.s)]); c.changed = true; }
  if(c.changed){ undoable(c); saveInk(c.id, c.pn, c.arr); }
  showArr(c, c.arr);
}

/* ---------- text notes ---------- */
const measureCtx = document.createElement('canvas').getContext('2d');
/* the box a note covers, in screen pixels relative to the canvas */
function noteBox(cv, r, n){
  const cr = cropOfCv(cv), px = n.size * r.width / cr.w;
  measureCtx.font = FONT.replace('{px}', px);
  const lines = n.text.split('\n'), [x, y] = toScreen(cv, r, [n.x, n.y]);
  return {x0:x - 6, y0:y - 6, x1:x + Math.max(...lines.map(l => measureCtx.measureText(l).width)) + 6, y1:y + lines.length * px * 1.2 + 6};
}
function noteAt(cv, e){
  const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  return liveStrokes(V.ink.get(+cv.dataset.pn)).filter(drawableNote).reverse().find(n => { const b = noteBox(cv, r, n); return x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1; });
}
const nearestSize = f => Object.entries(SIZES).sort((a, b) => Math.abs(a[1] - f) - Math.abs(b[1] - f))[0][0];
/* Resolves to {text, size, c}, 'delete', or null. */
function noteDialog(note, color){
  return new Promise(res => {
    const sizeKey = note ? nearestSize(note.size) : (V.textSize || 'medium'), col = note ? note.c : color;
    const m = modal(`<h2>${note ? 'Edit note' : 'New note'}</h2><textarea rows="3" style="min-height:90px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--ink);padding:10px 12px;font:inherit" aria-label="Note text">${esc(note ? note.text : '')}</textarea>
      <div class="btns" style="justify-content:flex-start;flex-wrap:wrap" id="nSizes">${Object.keys(SIZES).map(k => `<button data-size="${k}" aria-pressed="${k === sizeKey}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div>
      <div class="btns" style="justify-content:flex-start" id="nColors">${PEN_COLORS.map(cc => `<button class="sw" data-color="${cc}" aria-pressed="${cc === col}" aria-label="Colour ${cc}"><i style="background:${cc}"></i></button>`).join('')}</div>
      <div class="btns">${note ? '<button data-del>Delete</button>' : ''}<button data-x>Cancel</button><button class="pri" data-ok>Save</button></div>`);
    let size = sizeKey, c = col; const ta = m.querySelector('textarea'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
    const mark = (box, attr, val) => box.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset[attr] === val));
    m.querySelector('#nSizes').onclick = e => { const b = e.target.closest('[data-size]'); if(b){ size = b.dataset.size; mark(m.querySelector('#nSizes'), 'size', size); } };
    m.querySelector('#nColors').onclick = e => { const b = e.target.closest('[data-color]'); if(b){ c = b.dataset.color; mark(m.querySelector('#nColors'), 'color', c); } };
    const done = v => { m.remove(); res(v); };
    m.querySelector('[data-x]').onclick = () => done(null);
    if(note) m.querySelector('[data-del]').onclick = () => done('delete');
    m.querySelector('[data-ok]').onclick = () => { const text = ta.value.replace(/\s+$/, ''); done(text.trim() ? {text, size:SIZES[size], c, sizeKey:size} : (note ? 'delete' : null)); };
  });
}
/* This page's marks canvas as it is on the stage NOW. A redraw (the tablet turned while a box was open) makes a new one, so a
   canvas taken earlier may be off the screen. A page of the song just left, still on screen, is not the open song's. */
const onStageNow = pn => [...stage.querySelectorAll(`.ink[data-pn="${pn}"]`)].find(x => x._ink === V.ink);
/* Change one page's strokes as a single undoable step. id, ink: the song's and its marks map, which may no longer be the
   song showing: then only that song's page is saved (no Undo step, nothing painted). */
function commit(id, ink, pn, next){
  const before = (ink.get(pn) || []).slice();
  ink.set(pn, next); undoable({id, pn, before}); saveInk(id, pn, next);
  if(ink !== V.ink) return;
  const cv = onStageNow(pn); if(cv) paint(cv, next);
}
async function noteTap(pn, note, pos){
  const id = V.id, opened = V.ink;      // the song the box is for, whatever is showing at Save
  const color = PEN_COLORS.includes(V.color) ? V.color : PEN_COLORS[0];
  const r = await noteDialog(note, color);
  if(!r) return;
  const ink = V.id === id ? V.ink : opened;      // the song may have been left and opened again: its marks as read then
  const arr = ink.get(pn) || [];
  if(note){
    /* an edit or a deletion is stamp()ed over the note as it is now, so it beats that note even when it is dated ahead */
    if(r === 'delete') commit(id, ink, pn, arr.map(s => s.id === note.id ? {id:note.id, deleted:true, updated:stamp(s)} : s));
    else { V.textSize = r.sizeKey; commit(id, ink, pn, arr.map(s => s.id === note.id ? {...s, text:r.text, size:r.size, c:r.c, updated:stamp(s)} : s)); }
  } else {
    V.textSize = r.sizeKey; V.color = r.c;
    commit(id, ink, pn, arr.concat([{id:uid(), t:'text', x:r4(pos[0]), y:r4(pos[1]), text:r.text, size:r.size, c:r.c, updated:Date.now()}]));   // a new note: now
  }
}

let told = false;      // the stylus hint is shown once per page load
/* Each handler returns true when the event belonged to drawing. */
export function inkPointerDown(e){
  const cv = e.target.closest('.sheet')?.querySelector('.ink');
  if(cur && isStale(cur)) endCur(true);          // a stuck gesture: save it, then this pen-down starts a new one
  /* With Annotate off, a STYLUS still draws (a finger only turns pages): with the pen or highlighter last chosen, or the pen
     if the last tool was the eraser or Text. Annotate is for the toolbar: colours, thickness, eraser, Text, Undo. */
  const stylus = !V.annot && e.pointerType === 'pen';
  if((V.annot || stylus) && cv && !cur && (e.pointerType !== 'touch' || V.finger)){
    e.preventDefault();
    if(cv._ink !== V.ink) return true;      // the next song is being put up: this page is leaving (js/viewer.js draw()); nothing is drawn
    try{ stage.setPointerCapture(e.pointerId); }catch(err){}
    const pn = +cv.dataset.pn, pt = ptOn(cv, e);
    if(!pt) return true;
    const arr = (V.ink.get(pn) || []).slice();
    const tool = stylus && V.tool !== 'hl' ? 'pen' : V.tool;
    if(stylus && tool === 'pen' && !PEN_COLORS.includes(V.color)) V.color = PEN_COLORS[0];
    if(stylus && !told){ told = true; toast('The stylus draws. Tap Annotate for Undo, colours and the eraser'); }
    cur = {pid:e.pointerId, t:Date.now(), cv, pn, id:V.id, tool, arr, before:arr.slice(), changed:false, s:null};
    if(cur.tool === 'text'){
      const note = noteAt(cv, e);
      Object.assign(cur, {kind:'note', note, pos:pt, x0:e.clientX, y0:e.clientY, moved:false});
    }
    else if(cur.tool === 'erase') eraseAt(e);
    else { cur.s = {id:uid(), updated:Date.now(), t:cur.tool, c:V.color, w:cur.tool === 'hl' ? HL_W : PEN_W[penW], p:[pt]}; live(); }
    return true;
  }
  return false;
}
export function inkPointerMove(e){
  if(!cur || e.pointerId !== cur.pid) return;
  cur.t = Date.now();
  if(cur.kind === 'note'){
    if(!cur.note) return;
    if(!cur.moved && Math.hypot(e.clientX - cur.x0, e.clientY - cur.y0) < 8) return;
    const p = ptOn(curCv(cur), e); if(!p) return;
    if(!cur.moved){                   // first move: work on a copy so the undo snapshot keeps the old position
      const copy = {...cur.note};
      cur.arr = cur.arr.map(s => s.id === copy.id ? copy : s); cur.note = copy;
    }
    cur.moved = true;
    const start = cur.pos, n = cur.note;
    n.x = r4(Math.min(1, Math.max(0, n.x + p[0] - start[0]))); n.y = r4(Math.min(1, Math.max(0, n.y + p[1] - start[1]))); cur.pos = p;
    showArr(cur, cur.arr);
    return;
  }
  if(cur.tool === 'erase'){ eraseAt(e); return; }
  if(!cur.s) return;
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e], cv = curCv(cur);
  for(const ev of (evs.length ? evs : [e])){ const p = ptOn(cv, ev); if(p) cur.s.p.push(p); }
  live();
}
function endNote(c, cancelled){
  if(cancelled){ showArr(c, c.before); return; }
  if(c.note && c.moved){            // moved: the note object was edited in place, so save it as one step
    const next = c.arr.map(s => s.id === c.note.id ? {...s, updated:stamp(s)} : s);       // the copy still has the note's old `updated`
    undoable(c); saveInk(c.id, c.pn, next); showArr(c, next);
  } else if(V.id === c.id && !V.busy && curCv(c).isConnected){   // a tap: the note dialog, only while that page is shown and no turn is leaving it
    const orig = c.note && c.before.find(s => s.id === c.note.id);
    noteTap(c.pn, orig || null, c.pos);
  }
}
export function inkPointerUp(e){
  if(cur && e.pointerId === cur.pid){
    if(cur.kind === 'note'){ const c = cur; cur = null; endNote(c, false); }
    else { if(cur.tool === 'erase') eraseAt(e); endStroke(); }       // a quick wipe can end away from the last move
    return true;
  }
  return false;
}
export function inkPointerCancel(e){
  if(cur && e.pointerId === cur.pid){
    if(cur.kind === 'note'){ const c = cur; cur = null; endNote(c, true); } else endStroke();
  }
}

export function setAnnot(on){
  if(on && isPhone()) return;                               // no Annotate on a phone (js/device.js)
  if(!on){ inkReset(); widthMenu(false); disarm($('#tClear')); }
  V.annot = on;
  $('#tools').hidden = !on;
  $('#vAnn').setAttribute('aria-pressed', on);
  viewer.classList.toggle('annot', on);
  if(on){ viewer.classList.remove('hide'); V.fingerHint = false; V.penSeen = false; }     // the "tap Finger draws" hint is shown once per Annotate session, and the stylus not yet seen in it (js/viewer.js)
  if(toolsFit()) redrawForTools();                          // the music ends above the tool bar while it shows
}
function markTool(){
  for(const b of document.querySelectorAll('#tools [data-tool]'))
    b.setAttribute('aria-pressed', b.dataset.tool === V.tool && (V.tool === 'erase' || V.tool === 'text' || b.dataset.color === V.color));
  /* ONE thickness button, always in the bar (no other button moves when a tool is picked), showing the chosen thickness;
     it belongs to the pens, so it is dimmed and not pressable for the highlighter, the eraser and Text */
  const tw = $('#tWidth');
  tw.disabled = V.tool !== 'pen'; tw.dataset.cur = penW; tw.setAttribute('aria-label', 'Line thickness: ' + penW);
  for(const b of document.querySelectorAll('#tools [data-width]')) b.setAttribute('aria-pressed', b.dataset.width === penW);
  if(tw.disabled) widthMenu(false);
}
/* the small row of three thicknesses that opens above the thickness button */
export function widthMenu(open){
  const m = $('#wdMenu'), tw = $('#tWidth');
  m.hidden = !open; tw.setAttribute('aria-expanded', open);
}
export function initInk(){
  /* Backstop: a pointerup or pointercancel that never reached the stage (it bubbles here after the stage's own
     handler) still ends the gesture, so page turns, refused while inkBusy(), can never stay blocked. */
  addEventListener('pointerup', e => { if(cur && e.pointerId === cur.pid) inkPointerUp(e); });
  addEventListener('pointercancel', e => { if(cur && e.pointerId === cur.pid) inkPointerCancel(e); });
  /* a tap anywhere else closes the thickness row */
  addEventListener('pointerdown', e => { if(!$('#wdMenu').hidden && !e.target.closest('.wdwrap')) widthMenu(false); }, true);
  $('#tools').addEventListener('click', e => {
    if(e.target.closest('#tWidth')){ widthMenu($('#wdMenu').hidden); return; }
    const w = e.target.closest('[data-width]');
    if(w){
      if(!Object.hasOwn(PEN_W, w.dataset.width)) return;
      penW = w.dataset.width; try{ localStorage.setItem('ss-pen-w', penW); }catch(err){}
      markTool(); widthMenu(false); return;
    }
    const b = e.target.closest('[data-tool]'); if(!b) return;
    if(b.dataset.tool === 'text'){
      if(V.tool === 'text') V.tool = V.prevTool || 'pen'; else { V.prevTool = V.tool; V.tool = 'text'; if(!PEN_COLORS.includes(V.color)) V.color = PEN_COLORS[0]; }
      markTool(); return;
    }
    if(V.tool === 'text' && b.dataset.tool === 'pen'){ V.color = b.dataset.color; markTool(); return; }   // in text mode the pen colours choose the note colour
    V.tool = b.dataset.tool; if(b.dataset.color) V.color = b.dataset.color; markTool();
  });
  /* Undo and Clear wait for the pen: the stroke in progress saves its own snapshot of the page when it ends, which
     would silently put back what they changed. A stale gesture is ended (saved) first. */
  document.addEventListener('visibilitychange', () => { if(document.visibilityState === 'hidden') inkReset(); });
  $('#tUndo').onclick = () => {
    if(inkBusy()) return;
    inkReset();
    const h = V.hist.pop();
    if(!h || h.id !== V.id || !V.doc){ V.hist = []; toast('Nothing to undo'); return; }     // never a song that is not showing
    const steps = [h];                                      // one Clear page on a two-page spread is one step: its entries share `group`
    while(h.group && V.hist.length && V.hist[V.hist.length - 1].group === h.group) steps.push(V.hist.pop());
    let off = 0;                                            // the lowest undone page that is not on the stage
    for(const s of steps){
      const back = reconcile(V.ink.get(s.pn) || [], s.before);
      saveInk(s.id, s.pn, back); V.ink.set(s.pn, back);
      const cv = onStageNow(s.pn);
      if(cv) paint(cv, back); else off = Math.min(off || s.pn, s.pn);
    }
    if(off){ V.page = off; draw(); }
  };
  $('#tClear').onclick = e => {
    if(inkBusy()) return;
    inkReset();
    if(!armed(e.currentTarget)) return;
    const group = uid();                                    // the pages this one Clear empties are undone together
    for(const cv of stage.querySelectorAll('.ink')){
      if(cv._ink !== V.ink) continue;       // a page of the song just left, still on screen: not the open song's
      const pn = +cv.dataset.pn, before = V.ink.get(pn) || [];
      if(!liveStrokes(before).length) continue;
      const gone = before.map(s => s.deleted ? s : {id:s.id, deleted:true, updated:stamp(s)});
      V.hist.push({id:V.id, pn, before:before.slice(), group}); V.ink.set(pn, gone); saveInk(V.id, pn, gone); paint(cv, gone);
    }
  };
  $('#tFinger').onclick = () => { V.finger = !V.finger; $('#tFinger').setAttribute('aria-pressed', V.finger); toast(V.finger ? 'Fingers draw; use the arrows to turn pages' : 'Only the stylus draws'); };
  $('#tDone').onclick = () => setAnnot(false);
  $('#vAnn').onclick = () => setAnnot(!V.annot);
  markTool();
}
