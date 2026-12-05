/* Pinch to zoom on a phone (Jonathan, 2026-12-05: "add zoom for phone view of pdfs").
   A phone shows a whole page small, so two fingers zoom in (up to MAX times) and one finger then moves the page around.
   Pinching back to the page's own size, the "Fit page" button, or any page turn (tap, swipe, pedal, key, a resize) puts
   the whole page back. Only on a phone (js/device.js) and only on a drawn page: a tablet, a break page and Annotate keep
   their own gestures. While zoomed, a drag moves the page and never turns it; a short tap still does what it always did
   (an edge turns, the middle shows or hides the bar).
   The zoom is a CSS transform on #stage (origin top left), so nothing is drawn again while the fingers move; once they
   rest, each page is drawn again, sharper, at the zoomed size (at most BUDGET pixels for all pages on screen), on a canvas
   of its own laid over the kept one. Those canvases are emptied when the zoom ends or the page changes. Nothing is stored.
   The viewer (js/viewer.js) passes its pointer events here first; this file imports nothing from it. */
import {isPhone} from './device.js';
import {release} from './pagecache.js';

export const MAX = 4;
const BUDGET = 12e6, SNAP = 1.08, REST = 300;
const Z = {z:1, x:0, y:0};
const pts = new Map();                 // the touches down on the stage now: pointerId -> {x, y}
let pinch = null, pan = null, opt = null, sharpT = 0, sharpTok = 0;

/* o: {stage, viewer, fit (the Fit page button), annot() (Annotate is on), sharpen(sheet, f) -> Promise of a canvas or null} */
export function initZoom(o){
  opt = o;
  o.fit.addEventListener('click', () => zoomReset());
}
export const zoomed = () => Z.z > 1;
export const zoomState = () => ({...Z});
const canZoom = () => isPhone() && !opt.annot() && !!opt.stage.querySelector('.sheet');
/* a point on the screen, in the stage's own (untransformed) coordinates */
const local = p => ({x:p.x - opt.stage.offsetLeft, y:p.y - opt.stage.offsetTop});

function clamp(){
  const W = opt.stage.clientWidth, H = opt.stage.clientHeight;
  Z.z = Math.min(MAX, Math.max(1, Z.z));
  Z.x = Math.min(0, Math.max(W * (1 - Z.z), Z.x));
  Z.y = Math.min(0, Math.max(H * (1 - Z.z), Z.y));
}
function apply(){
  const on = Z.z > 1;
  opt.stage.style.transform = on ? `translate(${Z.x}px,${Z.y}px) scale(${Z.z})` : '';
  opt.viewer.classList.toggle('zoomed', on);
  opt.fit.hidden = !on;
}
/* The whole page again: the zoom and the sharper pages go. keepTouches: a page turn in the middle of a touch keeps
   counting the fingers that are down. */
export function zoomReset(keepTouches = true){
  clearTimeout(sharpT); sharpTok++;
  for(const cv of opt.stage.querySelectorAll('canvas.sharp')){ cv.remove(); release(cv); }
  Z.z = 1; Z.x = 0; Z.y = 0; pinch = null; pan = null;
  if(!keepTouches) pts.clear();
  apply();
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({x:(a.x + b.x) / 2, y:(a.y + b.y) / 2});
function startPinch(){
  const [a, b] = [...pts.values()];
  pan = null;
  pinch = {d0:Math.max(dist(a, b), 1), m0:local(mid(a, b)), z0:Z.z, x0:Z.x, y0:Z.y};
}
function startPan(id){
  const p = pts.get(id);
  pan = p && Z.z > 1 ? {id, x:p.x, y:p.y, x0:Z.x, y0:Z.y} : null;
}

/* Each returns true when the event is the zoom's and the viewer must not treat it as a tap or a swipe. */
export function zoomDown(e){
  if(e.pointerType !== 'touch') return false;
  if(e.isPrimary) pts.clear();         // a new touch: an earlier one whose pointerup was lost is forgotten
  pts.set(e.pointerId, {x:e.clientX, y:e.clientY});
  if(pts.size === 2 && canZoom()){ clearTimeout(sharpT); startPinch(); return true; }
  if(pts.size > 2 || pinch) return true;
  if(Z.z > 1) startPan(e.pointerId);
  return false;
}
export function zoomMove(e){
  const p = pts.get(e.pointerId); if(!p) return false;
  p.x = e.clientX; p.y = e.clientY;
  if(pinch && pts.size >= 2){
    const [a, b] = [...pts.values()], m = local(mid(a, b));
    Z.z = Math.min(MAX, Math.max(1, pinch.z0 * dist(a, b) / pinch.d0));
    /* the point of the page that was under the fingers stays under them */
    const cx = (pinch.m0.x - pinch.x0) / pinch.z0, cy = (pinch.m0.y - pinch.y0) / pinch.z0;
    Z.x = m.x - cx * Z.z; Z.y = m.y - cy * Z.z;
    clamp(); apply();
    return true;
  }
  if(pan && pan.id === e.pointerId){
    Z.x = pan.x0 + p.x - pan.x; Z.y = pan.y0 + p.y - pan.y;
    clamp(); apply();
    return true;
  }
  return false;
}
export function zoomUp(e){
  if(!pts.has(e.pointerId)) return false;
  pts.delete(e.pointerId);
  if(pinch){
    if(pts.size >= 2){ startPinch(); return true; }
    pinch = null;
    if(Z.z < SNAP) zoomReset();
    else { rest(); if(pts.size === 1) startPan([...pts.keys()][0]); }    // the finger left on the glass moves the page on
    return true;
  }
  if(pan && pan.id === e.pointerId) pan = null;
  return false;
}

/* Once the fingers rest, the pages on screen are drawn again at the zoomed size. */
function rest(){
  clearTimeout(sharpT);
  sharpT = setTimeout(async () => {
    const tok = ++sharpTok;
    if(Z.z <= 1) return;
    const sheets = [...opt.stage.querySelectorAll('.sheet')], dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const area = sheets.reduce((a, s) => a + s.offsetWidth * s.offsetHeight, 0) * dpr * dpr;
    if(!area) return;
    const f = Math.min(Z.z, Math.sqrt(BUDGET / area));
    if(f < 1.15) return;
    for(const sh of sheets){
      const old = sh.querySelector('canvas.sharp');
      if(old && Math.abs(+old.dataset.f - f) < .05) continue;
      let cv = null;
      try{ cv = await opt.sharpen(sh, f); }catch(e){ cv = null; }
      if(tok !== sharpTok || !sh.isConnected || Z.z <= 1){ if(cv) release(cv); return; }
      if(!cv) continue;
      cv.className = 'sharp'; cv.dataset.f = f;
      if(old){ old.replaceWith(cv); release(old); }
      else sh.insertBefore(cv, sh.querySelector('canvas.ink'));
    }
  }, REST);
}
