/* The marks side of a share package (pen, highlighter and text notes), for a sender who ticks "Include my pen marks and notes":
   ink/<pid>.json = {pages:{"1":[mark, ...]}}. A mark carries only what is needed to draw it: a pen or highlighter line {t,c,w,p},
   a note {t,x,y,text,size,c}. Never an id, a time, an erase marker or a library id. Sending, checking on receipt and comparing
   all put a mark through the same sendable() first, so "the same marks" means the same on both tablets. Nothing here writes. */
import {get, getInkPages, pageSpan, liveStrokes, cleanMark, inkRecord, sha256} from './store.js';
import {LIMITS} from './backup.js';
import {pdfPageCount} from './util.js';
import {INK_LIMITS, inkShapeProblem} from './syncink.js';

const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);

/* A new object with the drawing fields only, in one fixed order; null when nothing of it can be drawn. */
function portable(s){
  if(!isObj(s) || s.deleted) return null;
  let m;
  if(s.t === 'text') m = {t:'text', x:s.x, y:s.y, text:s.text, size:s.size, c:s.c};
  else m = {t:s.t === 'hl' ? 'hl' : 'pen', c:s.c, w:s.w, p:Array.isArray(s.p) ? s.p.map(pt => Array.isArray(pt) ? [pt[0], pt[1]] : pt) : s.p};
  return cleanMark(m);
}

/* The one test, for sender and receiver, of what travels: the drawing fields, repaired as cleanMark() repairs them (so a line
   with no width gets an ordinary one), and nothing a Drive sync would refuse (it must never get into a library). null when the
   mark cannot travel. */
export function sendable(s){
  const m = portable(s);
  if(!m) return null;
  return inkShapeProblem({updated:0, strokes:[{...m, id:'m', updated:0}]}) ? null : m;
}

/* The live marks of a song in THIS library, on pages 1..song.pages and, when that count is too small, on the further pages its PDF
   really has (marks past the chart's end are on no page of it and do not travel). One read transaction for the song; an old page record is not
   upgraded and saved back. {pages: Map page number -> marks that can travel (pages with none left out); failed: how many cannot;
   over: 'note' (a note too long to send), 'line' (a line of too many points) or null}. */
export async function readMarks(song){
  const pages = new Map();
  let failed = 0, over = null;
  const stored = Number(song.pages) || 0;
  let end = await pageSpan(song);
  if(end > stored) try{ end = Math.max(stored, Math.min(end, await pdfPageCount(await (await get('files', song.id)).arrayBuffer()))); }catch(e){}      // no PDF to ask: every page with marks
  for(const [pn, strokes] of await getInkPages(song.id, end, {keep:false})){
    const list = [];
    for(const s of liveStrokes(strokes)){
      if(s.t === 'text' && typeof s.text === 'string' && s.text.length > INK_LIMITS.text){ over = 'note'; continue; }
      if(s.t !== 'text' && Array.isArray(s.p) && s.p.length > LIMITS.points){ over = over || 'line'; continue; }
      const m = sendable(s);
      if(m) list.push(m); else failed++;
    }
    if(list.length) pages.set(pn, list);
  }
  return {pages, failed, over};
}

/* What one page's marks will weigh once stored, with their ids and times (the receiver writes them like this). */
const STAND_IN_ID = 'x'.repeat(16);                  // no shorter than any id uid() makes
function storedBytes(list){
  const t = Date.now();
  return new TextEncoder().encode(JSON.stringify(inkRecord(list.map(m => ({...m, id:STAND_IN_ID, updated:t}))))).length;
}
/* Is one page more than a receiver takes? `maxPoints`: its marks and their points (cost, below). */
export const pageTooBig = (list, maxBytes, maxPoints) => list.length > LIMITS.strokes || list.reduce((n, m) => n + cost(m), 0) > maxPoints || storedBytes(list) > maxBytes;
/* What marks count against limits.maxPoints: 1 for every mark (a note too) and 1 for each point of a line. checkMarks() charges
   the same, so a package made here is never refused there. */
const cost = m => 1 + (Array.isArray(m && m.p) ? m.p.length : 0);
export const pointCount = pages => [...pages.values()].reduce((n, l) => n + l.reduce((k, m) => k + cost(m), 0), 0);
export const marksBytes = pages => new TextEncoder().encode(JSON.stringify({pages:Object.fromEntries(pages)}));
export const markCount = pages => [...pages.values()].reduce((n, l) => n + l.length, 0);

/* The ink entry of a package (already parsed JSON), for a chart of `count` pages. Everything is somebody else's. `room`
   {points} is what the package may still hold (counted down here, by cost() for every entry, dropped ones too, before any
   work on it); `maxPageBytes` the most one page may weigh stored, `maxPagePoints` the most one page may count, by cost().
   {error} or {tooBig} when the whole package must be refused, else {pages:Map page -> marks rebuilt field by field, dropped}. */
export function checkMarks(data, count, room, maxPageBytes, maxPagePoints){
  if(!isObj(data) || !isObj(data.pages)) return {error:'marks that are not a list of pages'};
  const pages = new Map();
  let dropped = 0;
  for(const key of Object.keys(data.pages)){
    const list = data.pages[key];
    if(!Array.isArray(list)) return {error:'a page of marks that is not a list'};
    if(list.length > LIMITS.strokes) return {error:`more than ${LIMITS.strokes} marks on a page`};
    for(const s of list){
      if(isObj(s) && Array.isArray(s.p) && s.p.length > LIMITS.points) return {error:`a line of more than ${LIMITS.points} points`};
      room.points -= cost(s);
      if(room.points < 0) return {tooBig:'points'};
    }
    if(!/^[1-9]\d{0,5}$/.test(key) || Number(key) > count){ dropped += list.length; continue; }
    const kept = [];
    for(const s of list){
      const m = isObj(s) && ['pen', 'hl', 'text'].includes(s.t) ? sendable(s) : null;
      if(m) kept.push(m); else dropped++;
    }
    if(kept.length && pageTooBig(kept, maxPageBytes, maxPagePoints)) return {tooBig:'page'};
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
