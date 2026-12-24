/* The marks side of a share package (pen, highlighter and text notes), for a sender who ticks "Include my pen marks and notes":
   ink/<pid>.json = {pages:{"1":[mark, ...]}}. A mark carries only what is needed to draw it: a pen or highlighter line {t,c,w,p},
   a note {t,x,y,text,size,c}. Never an id, a time, an erase marker or a library id. Sending, checking on receipt and comparing
   all put a mark through the same portable() first, so "the same marks" means the same on both tablets. Nothing here writes. */
import {getInkPages, liveStrokes, cleanMark, sha256} from './store.js';
import {LIMITS} from './backup.js';
import {INK_LIMITS, inkShapeProblem} from './syncink.js';

const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const PEN_W_DEFAULT = .003;                          // what js/ink.js draws for a line with no usable width (PEN_W.medium)

/* A new object with the drawing fields only, in one fixed order; null when nothing of it can be drawn. */
function portable(s){
  if(!isObj(s) || s.deleted) return null;
  let m;
  if(s.t === 'text') m = {t:'text', x:s.x, y:s.y, text:s.text, size:s.size, c:s.c};
  else m = {t:s.t === 'hl' ? 'hl' : 'pen', c:s.c, w:s.w, p:Array.isArray(s.p) ? s.p.map(pt => Array.isArray(pt) ? [pt[0], pt[1]] : pt) : s.p};
  return cleanMark(m);
}

/* The live marks on pages 1..song.pages of a song in THIS library: Map page number -> marks (pages with none left out).
   One read transaction for the song; an old page record is not upgraded and saved back. */
export async function readMarks(song){
  const out = new Map();
  for(const [pn, strokes] of await getInkPages(song.id, song.pages, {keep:false})){
    const list = liveStrokes(strokes).map(portable).filter(Boolean);
    for(const m of list) if(m.t !== 'text' && !(Number.isFinite(m.w) && m.w > 0)) m.w = PEN_W_DEFAULT;
    if(list.length) out.set(pn, list);
  }
  return out;
}

/* Which of the receiver's limits these marks would break, or null. */
export function overLimit(pages){
  for(const list of pages.values()){
    if(list.length > LIMITS.strokes) return 'strokes';
    for(const m of list){
      if(m.t === 'text' ? m.text.length > INK_LIMITS.text : m.p.length > LIMITS.points) return 'mark';
    }
  }
  return null;
}
export const marksBytes = pages => new TextEncoder().encode(JSON.stringify({pages:Object.fromEntries(pages)}));
export const markCount = pages => [...pages.values()].reduce((n, l) => n + l.length, 0);

/* The ink entry of a package (already parsed JSON), for a chart of `count` pages. Everything is somebody else's:
   {error} when the whole package must be refused, else {pages:Map page -> marks rebuilt field by field, dropped}. */
export function checkMarks(data, count){
  if(!isObj(data) || !isObj(data.pages)) return {error:'marks that are not a list of pages'};
  const pages = new Map();
  let dropped = 0;
  for(const key of Object.keys(data.pages)){
    const list = data.pages[key];
    if(!Array.isArray(list)) return {error:'a page of marks that is not a list'};
    if(list.length > LIMITS.strokes) return {error:`more than ${LIMITS.strokes} marks on a page`};
    for(const s of list) if(isObj(s) && Array.isArray(s.p) && s.p.length > LIMITS.points) return {error:`a line of more than ${LIMITS.points} points`};
    if(!/^[1-9]\d{0,5}$/.test(key) || Number(key) > count){ dropped += list.length; continue; }
    const kept = [];
    for(const s of list){
      const m = isObj(s) && ['pen', 'hl', 'text'].includes(s.t) ? portable(s) : null;
      /* what a Drive sync would refuse must never get into the library */
      if(!m || inkShapeProblem({updated:0, strokes:[{...m, id:'m', updated:0}]})) dropped++; else kept.push(m);
    }
    if(kept.length) pages.set(Number(key), kept);
  }
  return {pages, dropped};
}

/* One short string for "these exact marks", whatever order they are in; '' for none. */
export async function marksPrint(pages){
  if(!pages.size) return '';
  const all = [...pages].sort((a, b) => a[0] - b[0]).map(([pn, list]) => [pn, list.map(m => JSON.stringify(m)).sort()]);
  return sha256(new TextEncoder().encode(JSON.stringify(all)));
}
