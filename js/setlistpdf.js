/* Read a setlist out of a typed PDF (Menu -> Import -> Setlist from a file; Jonathan, 2026-12-12), for js/setlisttext.js to match,
   review and save exactly as it does a text file. Only the PDF's text is read (pdf.js getTextContent): nothing is drawn, nothing
   is stored, and the PDF is not kept. A scan or a photo has no text, and is refused in one sentence.

   The layout this was made for ("Set List - Ameswell 12-18-26.pdf"): a title line at the top, "SET 1", "SET 2", "SET 3" side
   by side with a column of songs under each, a tempo note in brackets after many names ("(102)", "(6/8 160)", "(116, faster
   solo)"), and an "Alternates" block and a "Legend" below the sets. What it does:
   - Pieces of text on the same baseline and close together are one line ("Miracles (116," + "faster solo" + ")").
   - A heading "Set 1" (a number, a Roman numeral or a word up to ten) or "Encore" starts a section. Every other line belongs to
     the section heading above it whose column is nearest; within a section the lines go top to bottom. A new section starts
     with a "Set break" line, so each set ends with a break, as in a text file.
   - Text above the first heading is the title. What stands above page 1's first heading is often printed on every page: on a
     later page the same line (upper and lower case and digits aside), at the same height and above that page's first heading (or
     first song), is dropped. A heading "Alternates", "Extras", "Spares", "Legend", "Key" or "Notes" that
     sits below every set heading ends the setlist: nothing under it is read. A line starting with "=" (a legend entry) is
     never a song.
   - On page 2 and later, the lines above that page's first heading (all of them, when it has none) go on with the sets of
     the page before, each with the set whose column is nearest. If that page ended in such a block, the block goes on: nothing
     is read until a set heading.
   - A bracketed note with a digit in it at the end of a line is the tempo or feel, and is taken off ("Pam (116)" -> "Pam").
     A note without a digit stays, so a version such as "Yesterday (for duo)" still matches. So does a note with a digit that says
     WHICH song it is (2026-12-21): a word such as Part, Vol, No, Take, Ver, Mix or Chapter, a year (1900 to 2099), or one digit
     alone ("(Part 2)", "(1999 mix)", "(2)"), or "capo" ("(Capo 2)": js/setlisttext.js looks again without it when nothing
     matches). A line that is only a bracket is still never a song.
   - Without any set heading, every line is read top to bottom (left to right on one line): a single column of songs.

   The first half (pieceLines, layout) is plain data in, plain data out, so the loop tests it without the screen. */

import {} from './util.js';                          // installs the pdf.js stand-in (no eval) before any PDF opens

export const PDF_LIMITS = {maxBytes:20 * 1024 * 1024, maxPages:10, maxItems:20000};

const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
export const SET_HEAD = new RegExp(`^(?:set\\s*(?:\\d{1,2}|[ivx]{1,4}|${WORDS.join('|')})|encore)\\s*:?$`, 'i');
const END_HEAD = /^(?:alternates?|alts?|extras?|spares?|backups?|reserves?|legend|key|notes?)\s*:?$/i;
const tidy = s => String(s).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/g, '').replace(/\s+/g, ' ').trim();
/* The number of a set heading ("Set 2", "SET II", "Set two" -> 2; "Encore" -> after every set), or null. */
const ROMAN = {i:1, ii:2, iii:3, iv:4, v:5, vi:6, vii:7, viii:8, ix:9, x:10};
function setNumber(text){
  const t = text.toLowerCase().replace(/[\s:]+$/, '');
  if(/^encore$/.test(t)) return Infinity;
  const m = t.match(/^set\s*(.+)$/); if(!m) return null;
  const w = m[1];
  return /^\d+$/.test(w) ? +w : ROMAN[w] || (WORDS.indexOf(w) + 1) || null;
}
/* A page number ("Page 2", "Page 2 of 3", "2 of 3", "- 2 -", "2/3", or the page's own number alone): never a song. Any other bare number is kept ("1999" is a song). */
const PAGE_NO = /^(?:page\s*\d{1,3}(?:\s*(?:of|\/)\s*\d{1,3})?|\d{1,3}\s*(?:of|\/)\s*\d{1,3}|[-–—]\s*\d{1,3}\s*[-–—])$/i;
/* A line that is only a tempo note ("(120)", "[6/8 160]"), set apart from its song name: never a song. */
const BRACKETED = /^[([][^()[\]]*[)\]]$/;
const noteOnly = t => BRACKETED.test(t) && /\d/.test(t);
/* "Pam (116)", "Vancouver (6/8 175)", "Miracles (116, faster solo)", "Song [104]" -> the name alone. "Song (Part 2)" stays whole. */
const WHICH = /\b(?:parts?|pts?|take|vol|volume|no\.?\s*\d+|number\s*\d+|act|movement|mvt|version|ver|v\d+|mix|chapter|capo|(?:19|20)\d\d)\b|^\s*\d\s*$/i;
/* By hand, not one pattern: the pattern takes seconds on a long line. */
function endNote(u){                                             // {at, note} for the bracketed note that ends a line, or null
  let i = u.length - 2;
  while(i >= 0 && !'()[]'.includes(u[i])) i--;                   // the bracket that opens the note at the end
  return i >= 0 && '(['.includes(u[i]) && ')]'.includes(u[u.length - 1]) ? {at:i, note:u.slice(i + 1, -1)} : null;
}
export const stripNote = s => {
  const u = s.trimEnd(), n = endNote(u);
  return (n && /\d/.test(n.note) && !WHICH.test(n.note) ? u.slice(0, n.at) : s).trim() || s;
};
/* "Pam (capo 2)" -> "Pam": the capo note off the end of a line, for a Library that has only the plain song. */
export const capoOff = s => {
  const u = s.trimEnd(), n = endNote(u);
  return (n && /\bcapo\b/i.test(n.note) ? u.slice(0, n.at).trim() : '') || s;
};

/* The pieces of one page ({str, x, y, w, size}: x and y of the baseline's start, y DOWN the page) as lines ({text, x, y, w, size}),
   top to bottom, left to right. Pieces on the same baseline join when the gap between them is under one font size, with a space
   when the gap is wider than a sixth of it. */
export function pieceLines(pieces){
  const ps = pieces.filter(p => p && typeof p.str === 'string' && p.str.trim() && [p.x, p.y, p.w, p.size].every(Number.isFinite) && p.size > 0)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for(const p of ps){
    const row = rows.find(r => Math.abs(r.y - p.y) < Math.min(r.size, p.size) * 0.4);
    if(row){ row.ps.push(p); row.size = Math.max(row.size, p.size); } else rows.push({y:p.y, size:p.size, ps:[p]});
  }
  const lines = [];
  for(const r of rows){
    r.ps.sort((a, b) => a.x - b.x);
    let cur = null;
    for(const p of r.ps){
      const size = Math.max(p.size, cur ? cur.size : 0), gap = cur ? p.x - (cur.x + cur.w) : Infinity;
      if(cur && gap < size){
        cur.text += (gap > size / 6 && !/\s$/.test(cur.text) && !/^\s/.test(p.str) ? ' ' : '') + p.str;
        cur.w = Math.max(cur.w, p.x + p.w - cur.x); cur.size = size;
      } else lines.push(cur = {text:p.str, x:p.x, y:r.y, w:Math.max(p.w, 0), size:p.size});
    }
  }
  for(const l of lines) l.text = tidy(l.text);
  return lines.filter(l => l.text).sort((a, b) => a.y - b.y || a.x - b.x);
}

const mid = l => l.x + l.w / 2;
/* The set a line belongs to: of those in the nearest column (by the headings' middles), the one whose heading is lowest. */
function nearest(sets, l){
  const d = s => Math.abs(s.mid - mid(l)), best = Math.min(...sets.map(d));
  return sets.filter(s => d(s) <= best + 40).sort((a, b) => b.y - a.y)[0];
}
const byPlace = (a, b) => a.y - b.y || a.x - b.x;
/* A page header: the same words (digits aside: "page 2") at the same height, within one line. A line with no letters must be
   the very same, or every bare number would be alike. Only the first few lines are remembered, so this stays quick. */
const HEADER_LINES = 20;
const headKey = t => { const k = t.toLowerCase().replace(/\d+/g, ''); return /\p{L}/u.test(k) ? k : t.toLowerCase(); };
function withoutHeader(lines, header, top){
  const again = l => header.some(h => Math.abs(h.y - l.y) <= Math.max(h.size, l.size) * 1.2 && headKey(h.text) === headKey(l.text));
  if(top !== Infinity) return lines.filter(l => l.y >= top || !again(l));
  const sorted = [...lines].sort(byPlace), first = sorted.findIndex(l => !again(l));     // no heading: above the first song
  return first < 0 ? [] : sorted.slice(first);
}
const headsTop = heads => Math.min(...heads.map(h => h.y - h.size));      // Infinity with none
const cutAt = ends => ends.length ? Math.min(...ends.map(e => e.y - e.size * 0.5)) : Infinity;
/* The pages' lines (from pieceLines) as {title, lines (strings, ready for planText)} or {error:'no text'}. */
export function layout(pages){
  let title = null;
  const all = [];                                  // the sections in the order they are played
  let before = [];                                 // the sets a later page's lines can go on with: {mid, y, lines}
  let ended = false;                               // the page before ended in Alternates, Notes...: that block goes on
  let header = [];                                 // page 1's lines above its first heading
  for(const [pi, page] of pages.entries()){
    /* a page number, and on a later page the title printed again, are never songs (Jonathan, 2026-12-13) */
    let lines = page.filter(l => l.text && !PAGE_NO.test(l.text) && l.text !== String(pi + 1) && !(pi && !header.length && title !== null && l.text.toLowerCase() === title.toLowerCase()));
    const heads = lines.filter(l => SET_HEAD.test(l.text));
    if(pi && header.length) lines = withoutHeader(lines, header, headsTop(heads));
    else if(!pi && heads.length) header = lines.filter(l => l.y < headsTop(heads)).slice(0, HEADER_LINES);
    /* lines that go on with the page before: each to the end of its set, top to bottom */
    const goOn = ls => {
      const got = new Set();
      for(const l of ls.filter(l => !SET_HEAD.test(l.text) && !END_HEAD.test(l.text)).sort(byPlace)){
        const s = nearest(before, l); s.lines.push(l.text); got.add(s);
      }
      return [...got];
    };
    if(!heads.length){
      if(before.length){
        const ends = lines.filter(l => END_HEAD.test(l.text));             // a block that starts here ends the reading too
        if(!ended) goOn(lines.filter(l => l.y < cutAt(ends)));
        ended = ended || ends.length > 0;
      } else all.push({lines:lines.filter(l => !END_HEAD.test(l.text)).sort(byPlace).map(l => l.text)});        // no headings: every line is a song (no title)
      continue;
    }
    const top = headsTop(heads), lowest = Math.max(...heads.map(h => h.y));
    let carried = [];
    if(before.length){
      const above = lines.filter(l => l.y < top);
      if(!ended) carried = goOn(above.filter(l => l.y < cutAt(above.filter(e => END_HEAD.test(e.text)))));
    } else if(title === null){
      const above = lines.filter(l => l.y < top && !SET_HEAD.test(l.text));
      if(above.length) title = above[0].text;
    }
    const ends = lines.filter(l => END_HEAD.test(l.text) && l.y > lowest), cut = cutAt(ends);
    ended = ends.length > 0;
    const secs = heads.slice().sort((a, b) => a.x - b.x || a.y - b.y).map(h => ({h, mid:mid(h), y:h.y, got:[], lines:[]}));
    for(const l of lines){
      if(SET_HEAD.test(l.text) || END_HEAD.test(l.text) || l.y < top || l.y >= cut) continue;
      const over = secs.filter(s => s.y < l.y);
      if(over.length) nearest(over, l).got.push(l);                  // the same column: the heading nearest above
    }
    for(const s of secs) s.lines = s.got.sort(byPlace).map(l => l.text);
    /* Sets read in their own order when every heading has a number (Set 1 | Set 2 above Set 3 | Encore), else left to right,
       sets stacked in one column top to bottom */
    const nums = secs.map(x => setNumber(x.h.text));
    if(nums.every(n => n !== null)) secs.sort((a, b) => (setNumber(a.h.text) - setNumber(b.h.text)) || a.h.y - b.h.y || a.h.x - b.h.x);
    else secs.sort((a, b) => Math.abs(a.mid - b.mid) < 40 ? a.h.y - b.h.y : a.mid - b.mid);
    all.push(...secs);
    /* a heading of this page comes after any set carried over in the same column */
    before = [...carried.map(s => Object.assign(s, {y:-1})), ...secs];
  }
  const out = [];
  let sections = 0;
  for(const s of all){
    const names = s.lines.filter(t => !t.startsWith('=') && !noteOnly(t)).map(stripNote);
    if(!s.h && !names.length) continue;
    if(s.h && sections++) out.push('Set break');
    out.push(...names);
  }
  if(!out.some(t => t !== 'Set break')) return {error:'no text'};
  while(out[out.length - 1] === 'Set break') out.pop();
  return {title, lines:out};
}

/* ---------- reading the PDF with pdf.js ----------
   Resolves to {title, text} or {error}: 'pdf big', 'pdf pages', 'pdf bad' (not a PDF pdf.js can open, or locked) or 'no text'. */
export async function readSetlistPdf(bytes){
  if(bytes.length > PDF_LIMITS.maxBytes) return {error:'pdf big'};
  let task, doc;
  try{
    task = pdfjsLib.getDocument({data:new Uint8Array(bytes)});
    doc = await task.promise;
    if(doc.numPages > PDF_LIMITS.maxPages) return {error:'pdf pages'};
    const pages = [];
    let count = 0;
    for(let n = 1; n <= doc.numPages; n++){
      const page = await doc.getPage(n), vp = page.getViewport({scale:1});
      const tc = await page.getTextContent();
      const pieces = [];
      for(const it of tc.items){
        if(typeof it.str !== 'string' || !it.str.trim() || !Array.isArray(it.transform)) continue;
        if(++count > PDF_LIMITS.maxItems) return {error:'pdf big'};
        const m = pdfjsLib.Util.transform(vp.transform, it.transform);       // y down the page, the page's rotation applied
        const size = Math.hypot(m[2], m[3]);
        if(Math.abs(m[1]) > Math.abs(m[0]) * 0.1) continue;                  // turned text (a stamp, a margin note): never a song
        pieces.push({str:it.str, x:m[4], y:m[5], w:Math.abs(it.width * vp.scale), size});
      }
      pages.push(pieceLines(pieces));
      page.cleanup();
    }
    const r = layout(pages);
    return r.error ? r : {title:r.title, text:r.lines.join('\n')};
  }catch(err){
    return {error:'pdf bad'};
  }finally{
    if(task) task.destroy();
  }
}
