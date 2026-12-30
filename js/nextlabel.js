/* "Next: ..." never lies over the music (2026-12-30): on a tightly cropped chart the label at the bottom right covered the end of
   the last line. Once a page is on the stage with the label showing, the part of the page under it (and 4 px round it) is looked
   at, drawn small into one scratch canvas, and the label goes to the first of bottom right, bottom left and bottom middle with
   nothing under it. With music under all three it stands bottom right for 6 seconds and fades; a tap in the middle of the page
   shows it again. Off the page (beside or below the sheet) is always free. A page without the label is not looked at. */
import {$} from './util.js';

const PLACES = ['', 'left', 'mid'];                       // bottom right, bottom left, bottom middle (css/app.css #nextup)
const ROUND = 4, DARKER = 40, SPECKS = 5;                 // px round the label; how much darker than the paper is ink; fewer such dots are dirt
export const SHOW = {ms:6000};                            // an object so a loop can shorten it
let tok = 0, fadeT = 0, scratch = null;

/* The label back to bottom right and showing, and a look still waiting is dropped: before anything else is put up. */
export function resetNext(){
  tok++; clearTimeout(fadeT);
  $('#nextup').classList.remove('left', 'mid', 'placing', 'brief', 'faded');
}
/* After a page was put up: finds the label its place, one frame later, so the turn never waits for it. */
export function placeNext(){
  const nu = $('#nextup'); if(nu.hidden) return;
  const my = tok;
  nu.classList.add('placing');                            // not seen until its place is known
  requestAnimationFrame(() => setTimeout(() => { if(my === tok) place(nu); }, 0));
}
function place(nu){
  const sheets = [...document.querySelectorAll('#stage .sheet')];
  const free = PLACES.find(p => {
    nu.classList.remove('left', 'mid'); if(p) nu.classList.add(p);
    return !covers(nu.getBoundingClientRect(), sheets);
  });
  nu.classList.remove('placing');
  if(free !== undefined) return;
  nu.classList.remove('left', 'mid'); nu.classList.add('brief');
  nextAgain();
}
/* Shows a label that has music under it for a while again (the tap in the middle of the page). */
export function nextAgain(){
  const nu = $('#nextup'); if(nu.hidden || !nu.classList.contains('brief')) return;
  clearTimeout(fadeT); nu.classList.remove('faded');
  fadeT = setTimeout(() => nu.classList.add('faded'), SHOW.ms);
}
/* Is there ink on any page under this box (screen px)? A canvas that cannot be read counts as free. */
function covers(box, sheets){
  return sheets.some(sh => {
    const r = sh.getBoundingClientRect();
    const x0 = Math.max(box.left - ROUND, r.left), y0 = Math.max(box.top - ROUND, r.top);
    const w = Math.floor(Math.min(box.right + ROUND, r.right) - x0), h = Math.floor(Math.min(box.bottom + ROUND, r.bottom) - y0);
    if(w < 1 || h < 1) return false;
    try{ return inked(sh, r, x0 - r.left, y0 - r.top, w, h); }catch(e){ return false; }
  });
}
const TW = 48, TH = 64;                                   // the whole page very small, to know how bright its paper is
function inked(sheet, r, x, y, w, h){
  const layers = [...sheet.querySelectorAll('canvas:not(.sharp)')];      // the page, then the marks over it
  scratch = scratch || document.createElement('canvas');
  const cw = Math.max(w, TW); scratch.width = cw; scratch.height = h + TH;
  const c = scratch.getContext('2d', {willReadFrequently:true});
  c.fillStyle = '#fff'; c.fillRect(0, 0, cw, h + TH);
  for(const cv of layers){
    const k = cv.width / r.width, l = cv.height / r.height;
    c.drawImage(cv, x * k, y * l, w * k, h * l, 0, 0, w, h);
  }
  c.drawImage(layers[0], 0, h, TW, TH);
  const d = c.getImageData(0, 0, cw, h + TH).data;
  const lum = (px, py) => { const i = (py * cw + px) * 4; return .299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2]; };
  const all = [];
  for(let py = h; py < h + TH; py++) for(let px = 0; px < TW; px++) all.push(lum(px, py));
  const paper = all.sort((a, b) => a - b)[all.length >> 1], cut = paper - Math.max(DARKER, paper * .2);
  for(let py = 0, n = 0; py < h; py++) for(let px = 0; px < w; px++) if(lum(px, py) < cut && ++n >= SPECKS) return true;
  return false;
}
