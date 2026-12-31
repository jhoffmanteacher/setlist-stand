/* Read a chord chart PDF's words and chords as text (Reformat): chords stay over the letters they belong to, so the text can go
   straight into Paste chords. Only the PDF's text layer is read (pdf.js getTextContent): nothing is drawn, stored or changed.
   A scan has no text layer; js/ocr.js reads the picture instead and gives its words to itemsToText below.

   pdfText(bytes, {drop}) -> {text, pages, chars, pageChars, pictures}. pageChars counts each page's letters; pictures[i] is true for a page
   with under 20 letters that draws an image (a scanned page, also inside a typed chart). chars is the number of letters, digits and marks found: a few of them (under 20)
   means the PDF is a picture. Throws when pdf.js cannot open the file. This is the ONE reader of a chart's typed text (Reformat and
   Try a capo both use it). drop = [song, artist] says what the chart's own heading prints again (see itemsToText).
   itemsToText(pages, {title, drop}) -> text. pages = one list per page of pieces of text {s, x, y, w, fs}: the string, its left edge, its
   baseline (y GROWS UP the page, as in a PDF), its width and its text height, all in one unit within a page. What it does:
   - pieces on one baseline make a line; each piece is spread out one character at a time, using the width of a typical letter on
     the page, so words and gaps come out in the columns they were drawn in;
   - a small raised or lowered "7" or "sus4" right after a chord is joined to it (glueTails);
   - the left margin of the page is column 0; a gap bigger than 1.6 line steps becomes a blank line;
   - a line of chords (js/chordtext.js isChordLine, after js/chordfix.js has repaired a scan's misread names) with a line of words
     right under it: each chord is moved to the column of the letter that was under it on the page, and the two lines are kept
     together;
   - on page 1 the biggest text near the top, when it is clearly bigger than the rest, is the title and goes first (not for
     OCR words: itemsToText(pages, {title:false}));
   - on page 1 the "Key: X", "Key: X · Capo N" and "Capo N" pieces that js/chordpdf.js prints beside its title become the lines
     "Key: X" and "Capo N" at the top, so js/chordtext.js readChart finds the key and the capo (with title:false they stay as read);
   - with drop = [song, artist] (the song's own name and artist, which the chart's heading prints again): the title is left out
     when it says the song (also "Song (Version)", "Song - Artist", "Song by Artist"), as are the lines that say only the song or
     the artist ("by Artist" too) and "N / M" page feet. Without drop nothing is left out. */

import {} from './util.js';                          // installs the pdf.js stand-in (no eval) before any PDF opens
import {isChordLine, splitChord} from './chordtext.js';
import {repairChordLine, isJunkLine} from './chordfix.js';

export const PDF_TEXT_LIMITS = {maxItems:60000, maxPages:40};

const median = a => { if(!a.length) return 0; const b = a.slice().sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };
const isChordish = t => isChordLine(t) || repairChordLine(t) !== null;

/* ---------- what is a line of words ---------- */
const SEC_WORDS = 'intro|verse|pre-?chorus|chorus|post-?chorus|bridge|outro|interlude|guitar solo|solo|refrain|instrumental|coda|tag|hook|ending|riff|breakdown|break';
const SEC_ALONE = new RegExp(`^(?:${SEC_WORDS})(?:\\s*\\d+)?(?:\\s*:)?(?:\\s*\\(.{0,20}\\))?$`, 'i');   // tried on a trimmed line
const SEC_CHORDS = new RegExp(`^\\s*(?:${SEC_WORDS})(?:\\s*\\d+)?\\s*:\\s*(.+)$`, 'i');
const KEY_PIECE = /^Key:\s*([A-G](?:#|b|♯|♭)?m?)(?:\s*[·•]\s*Capo\s*(\d{1,2}))?$/;
const CAPO_PIECE = /^Capo\s*(\d{1,2})$/;
const CAPO = /^\s*(?:no\s+)?capo\b/i;
function isTabLine(s){
  const t = s.trim();
  if(t.length < 6) return false;
  const dashes = (t.match(/-/g) || []).length;
  return dashes >= 4 && dashes / t.length > 0.3 && /^[A-Ga-g]?[#b]?(?:\s*:)?[-0-9|hpbrsxX/\\~()^.*\s=<>]+$/.test(t);
}
/* Words that a chord line may sit over: not chords, a section name, a tab, a capo note or junk. */
function isLyricish(line){
  if(!line || !line.trim()) return false;
  if(isChordish(line) || isTabLine(line) || CAPO.test(line) || isJunkLine(line)) return false;
  if(/^\s*\[[^\]]{1,40}\]/.test(line) || SEC_ALONE.test(line.trim())) return false;
  const m = SEC_CHORDS.exec(line);
  return !(m && isChordish(m[1]));
}

/* ---------- pieces -> lines ---------- */
/* The pieces of one page as lines, top to bottom, each with its pieces left to right. */
function groupLines(items){
  const its = items.filter(it => it && typeof it.s === 'string' && it.s.length && Number.isFinite(it.x) && Number.isFinite(it.y))
    .map(it => ({s:it.s, x:it.x, y:it.y, w:Number.isFinite(it.w) && it.w > 0 ? it.w : 0, fs:Number.isFinite(it.fs) && it.fs > 0 ? it.fs : 10}));
  its.sort((a, b) => (b.y - a.y) || (a.x - b.x));
  const lines = [];
  for(const it of its){
    const L = lines[lines.length - 1];
    if(L && Math.abs(L.y - it.y) <= Math.max(1.5, Math.min(L.fs, it.fs) * 0.4)){ L.items.push(it); L.fs = Math.max(L.fs, it.fs); }
    else lines.push({y:it.y, fs:it.fs, items:[it]});
  }
  glueTails(lines);
  return lines;
}

/* A small raised (or lowered) "7" or "sus4" is the end of the chord it starts after, but a baseline of its own makes it a line
   of its own. Such a piece moves into that chord's line with no space (glue). Only beside a chord in a line of chords, so a
   footnote, page number or finger number stays put. A piece from ANOTHER line that also holds words, clearly below the chord,
   is a letter or mark of those words (lyrics set smaller and close under the chords), never a tail. A piece lowered within
   the chord's own line is not asked: "Am" or "Bb" beside it would pass for words.
   Looks at a few lines and pieces each, so a page full of pieces is fast. */
const TAIL_MAX = 12, NEAR_LINES = 6, NEAR_PIECES = 8;
function glueTails(lines){
  const sorted = new Map();                                      // line -> its pieces by right edge
  const byEnd = L => {
    if(!sorted.has(L)) sorted.set(L, L.items.slice().sort((a, b) => (a.x + a.w) - (b.x + b.w)));
    return sorted.get(L);
  };
  const firstFrom = (list, x) => {                               // the first piece in a sorted list that ends at x or later
    let lo = 0, hi = list.length;
    while(lo < hi){ const mid = (lo + hi) >> 1; if(list[mid].x + list[mid].w < x) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const chordLine = new Map();                                   // line -> are its full-size pieces chords
  const isChords = (L, fs) => {
    if(!chordLine.has(L)) chordLine.set(L, isChordish(L.items.filter(it => it.fs >= fs * 0.8 && !it.glued && it.s.trim())
      .sort((a, b) => a.x - b.x).map(it => it.s.trim()).join(' ').replace(/ \//g, '/')));
    return chordLine.get(L);
  };
  const wordLine = new Map();                                    // line -> does it hold words (asked once: a line can be very long)
  const hasWords = L => {
    if(!wordLine.has(L)) wordLine.set(L, L.items.some(o => !o.glued && /\p{L}{2}/u.test(o.s) && !splitChord('C' + o.s.trim())));
    return wordLine.get(L);
  };
  const tails = [], robbed = new Set();                          // robbed: lines a piece moved out of
  lines.forEach((L, i) => { for(const it of L.items){ const t = it.s.trim(); if(t && t.length <= TAIL_MAX) tails.push({it, t, i}); } });
  tails.sort((a, b) => a.it.x - b.it.x);                         // left to right: "maj" is on its chord before the "7" after it
  for(const {it, t, i} of tails){
    let found = null;
    for(let k = Math.max(0, i - NEAR_LINES); !found && k <= Math.min(lines.length - 1, i + NEAR_LINES); k++){
      const list = byEnd(lines[k]);
      const lo = firstFrom(list, it.x - it.fs);                  // pieces that end near where this one starts
      for(let q = lo; q < Math.min(list.length, lo + NEAR_PIECES); q++){
        const base = list[q], size = base.size || base.fs;
        const end = base.x + base.w, half = (base.w / base.s.length || size * 0.5) * 0.5;
        if(end > it.x + it.fs) break;
        const at = base.at === undefined ? base.y : base.at;     // the chord's own baseline (a tail that is a base has moved)
        if(base === it || it.fs >= size * 0.8 || Math.abs(it.y - at) >= size || Math.abs(it.x - end) > half) continue;
        if(k !== i && at - it.y > 1.5 && hasWords(lines[i])) continue;
        const word = base.chord || (/\S*$/.exec(base.s.slice(-40)) || [''])[0];
        if(!word || !splitChord(word + t) || !isChords(lines[k], size)) continue;
        found = {k, base, size, chord:word + t};
        break;
      }
    }
    if(!found) continue;
    const {k, base, size, chord} = found, from = lines[i], to = lines[k];
    it.s = t; it.glued = true; it.chord = chord; it.size = size; it.at = base.at === undefined ? base.y : base.at;
    if(from !== to){
      /* the sorted lists are kept in step: sorting a long line again for every piece would take minutes */
      const was = sorted.get(from), now = byEnd(to);
      if(was) was.splice(was.indexOf(it), 1);
      now.splice(firstFrom(now, it.x + it.w), 0, it);
      from.items.splice(from.items.indexOf(it), 1);
      to.items.push(it);
      robbed.add(from);
    }
  }
  if(!robbed.size) return;                                       // what is left of those: nothing (the line goes), or a footnote
  const kept = lines.filter(L => !robbed.has(L) || L.items.some(it => it.s.trim()));
  for(const L of robbed) L.fs = L.items.reduce((max, it) => Math.max(max, it.fs), 0);
  lines.length = 0;
  for(const L of kept) lines.push(L);
}

/* How far a gap, a margin or a chord's place may push text: a width or a position in the PDF is never a count to loop on as it is
   (words billions of points apart would fill the memory). Past LINE_MAX columns a line's gaps are one space. */
const GAP_MAX = 400, LINE_MAX = 2000;
const cols = (n, len = 0) => Math.min(len < LINE_MAX ? GAP_MAX : 1, Math.max(0, Math.round(n) || 0));

/* One line as text with one x position per character (xs), so a chord's column can be matched to a letter of the words under it. */
function buildLine(L, cw){
  let text = '', end = null, written = 0, tail = false;        // written: text up to the last word; tail: that word was glued on
  const xs = [];
  for(const it of L.items){
    if(/^\s+$/.test(it.s)){                                      // pdf.js often folds a run of spaces into one wide space piece
      let x = it.x, w = it.w;
      if(tail && x < end){ w = x + w - end; x = end; if(w < cw * 0.35) continue; }   // the glued end of a chord sits on these spaces
      let ns = Math.max(1, Math.round((w > 0 ? w : cw) / cw));
      if(end !== null && x - end > cw * 0.35) ns += Math.round((x - end) / cw);
      ns = Math.max(1, cols(ns, text.length));
      for(let q = 0; q < ns; q++){ text += ' '; xs.push(x + q * ((w > 0 ? w : cw) / ns)); }
      end = x + (w > 0 ? w : cw);
      continue;
    }
    tail = !!it.glued;
    if(tail){ text = text.slice(0, written); xs.length = written; }   // no space between a chord and its end
    if(end !== null){
      const gap = it.x - end;
      if(gap > cw * 0.35 && !it.glued){
        const n = Math.max(1, cols(gap / cw, text.length));
        for(let k = 0; k < n; k++){ text += ' '; xs.push(end + k * (gap / n)); }
      }
    }
    let per = it.s.length ? it.w / it.s.length : cw;
    if(!(per > 0)) per = cw;
    for(let j = 0; j < it.s.length; j++){ text += it.s[j]; xs.push(it.x + j * per); }
    end = it.x + (it.w > 0 ? it.w : it.s.length * per);
    written = text.length;
  }
  L.text = text.trimEnd();
  L.xs = xs.slice(0, L.text.length);
  L.x0 = L.items[0].x;
}

/* A page's lines made ready: text, left padding in columns, a blank line before a big gap, the title moved first on page 1. */
function pageLines(items, first, head){
  const lines = groupLines(items);
  if(first && head){                                             // the Key and Capo pieces beside the title become lines of their own
    for(const L of lines.slice(0, 3)){
      L.items = L.items.filter(it => {
        const t = it.s.trim(), k = KEY_PIECE.exec(t), c = CAPO_PIECE.exec(t);
        if(k){ head.push('Key: ' + k[1]); if(k[2]) head.push('Capo ' + k[2]); return false; }
        if(c){ head.push('Capo ' + c[1]); return false; }
        return true;
      });
      L.fs = Math.max(0, ...L.items.map(it => it.fs));
    }
    for(let i = lines.length - 1; i >= 0; i--) if(!lines[i].items.length) lines.splice(i, 1);
  }
  const cws = [];
  for(const L of lines){
    L.items.sort((a, b) => a.x - b.x);
    for(const it of L.items) if(it.w > 0 && it.s.length >= 2 && !it.glued) cws.push(it.w / it.s.length);
  }
  const cw = median(cws) || 6;
  for(const L of lines) buildLine(L, cw);
  const body = lines.filter(L => L.text.trim()).map(L => L.x0);
  const minX = body.length ? Math.min(...body) : 0;
  const pitch = median(lines.slice(1).map((L, i) => lines[i].y - L.y).filter(d => d > 0)) || 12;
  lines.forEach((L, i) => {
    L.pad = cols((L.x0 - minX) / cw);
    L.cw = cw; L.minX = minX;
    L.blankBefore = i > 0 && (lines[i - 1].y - L.y) > pitch * 1.6;
  });
  if(first && lines.length){
    const med = median(lines.map(L => L.fs));
    let big = null;
    for(const L of lines.slice(0, 8)) if(L.fs >= med * 1.3 && (!big || L.fs > big.fs)) big = L;
    if(big){ lines.splice(lines.indexOf(big), 1); lines.unshift(big); big.pad = 0; big.blankBefore = false; big.isTitle = true; }
  }
  return lines;
}

/* ---------- lines -> text ---------- */
function serialize(all){
  const out = [];
  for(let i = 0; i < all.length; i++){
    const L = all[i];
    if(L.pageBreak) continue;
    if(L.blankBefore) out.push('');
    const N = all[i + 1];
    if(!L.isTitle && N && !N.pageBreak && !N.blankBefore && isChordish(L.text) && isLyricish(N.text)){
      const lyr = ' '.repeat(N.pad) + N.text.replace(/^\s+/, '');
      const lead0 = N.text.length - N.text.replace(/^\s+/, '').length;
      let lxs = [];                                              // the x of every column of the words line
      for(let a = 0; a < N.pad; a++) lxs.push(N.minX + a * N.cw);
      lxs = lxs.concat(N.xs.slice(lead0));
      const reach = [];                                          // the furthest right up to each column: halved below, not searched through
      for(const v of lxs) reach.push(reach.length && reach[reach.length - 1] >= v ? reach[reach.length - 1] : v);
      const lastX = lxs.length ? lxs[lxs.length - 1] : N.minX;
      let s = '';
      for(const m of L.text.matchAll(/\S+/g)){
        const x = L.xs[m.index];
        let col = 0, hi = reach.length;                          // the first letter at or just left of the chord's start
        while(col < hi){ const mid = (col + hi) >> 1; if(reach[mid] >= x - N.cw * 0.45) hi = mid; else col = mid + 1; }
        if(col === reach.length) col = lyr.length + cols((x - lastX - N.cw) / N.cw, s.length);
        if(s.length && col < s.length + 1) col = s.length + 1;   // never touching the chord before it
        s = s.padEnd(col) + m[0];
      }
      out.push(s, lyr);
      i++;
      continue;
    }
    out.push(' '.repeat(L.pad) + L.text.replace(/^\s+/, ''));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').trimEnd() + '\n';   // not trim(): a first line may start with spaces
}

/* The text without the "(...)" it ends with, closed or cut short (by hand: the patterns take seconds on a long line). */
function noTail(t){
  const u = t.trimEnd();
  if(u.endsWith(')')){
    const open = u.indexOf('(', u.lastIndexOf(')', u.length - 2) + 1);
    if(open >= 0) t = u.slice(0, open).trimEnd();
  }
  const cut = t.indexOf('(', t.lastIndexOf(')') + 1);
  return cut >= 0 ? t.slice(0, cut).trimEnd() : t;
}

/* Lines the chart's own heading prints again, when drop = [song, artist] is given. */
const flat = t => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
function dropLines(all, drop){
  const song = flat(drop[0]), artist = flat(drop[1]);
  const same = t => flat(t) && drop.some(d => flat(d) === flat(t));
  const titleOk = t => {                                         // "Song", "Song (Version)", "Song Artist", "Song by Artist"
    const names = [song, song + artist, song + 'by' + artist];
    /* as it is (the song's own name may end in brackets), and without "(version)", or one js/chordpdf.js cut short with "..." */
    return !!song && [t, noTail(t)].some(x => names.includes(flat(x)));
  };
  /* Only page 1's heading can repeat the names: its first lines, up to the first chord line (at most 4). A chorus that sings the
     song's name ("Hallelujah") is never left out. A page foot "N / M" is only ever a page's last line. */
  let headEnd = 0;
  while(headEnd < Math.min(4, all.length) && !all[headEnd].pageBreak && !isChordish(all[headEnd].text)) headEnd++;
  const lastOfPage = i => i === all.length - 1 || all[i + 1].pageBreak;
  const out = [];
  let carry = false;
  all.forEach((L, i) => {                                        // the title is the big first line, or just the first line (a scan)
    const t = L.pageBreak ? '' : L.text.trim();
    const gone = !L.pageBreak && ((L.isTitle || i === 0) ? titleOk(t)
      : (i < headEnd && (same(t) || (!!artist && flat(t) === 'by' + artist))) || (lastOfPage(i) && /^\d+\s*\/\s*\d+$/.test(t)));
    if(gone){ carry = carry || !!L.blankBefore; return; }
    if(carry && !L.pageBreak){ L.blankBefore = true; carry = false; }
    out.push(L);
  });
  return out;
}

/* opts.title false: no title is moved first (OCR word heights vary too much for "clearly bigger" to mean a title).
   opts.drop: [song, artist], see the top of the file. */
export function itemsToText(pages, {title = true, drop = null} = {}){
  let all = [];
  const head = [];
  (pages || []).forEach((items, p) => {
    all.push(...pageLines(Array.isArray(items) ? items : [], title && p === 0, title ? head : null));
    if(p < pages.length - 1) all.push({pageBreak:true});
  });
  if(Array.isArray(drop)) all = dropLines(all, drop);
  const body = serialize(all);
  const text = head.length ? head.join('\n') + '\n\n' + (body.trim() ? body : '') : body;
  return text.trim() ? text : '';
}

/* ---------- reading the PDF with pdf.js ---------- */
/* Whether a page draws a picture. A pure black-and-white scan is drawn as a mask, but so is a small bullet or ornament on a
   typed page, so masks count by their pixels (all of them together: a scan can come in thin strips). A repeated mask counts
   once, and paintSolidColorImageMask (one pixel stretched over a box) is never a scan. */
const MASK_PIXELS = 4000;
function drawsPicture({fnArray, argsArray}){
  const O = pdfjsLib.OPS, area = m => (m && m.width * m.height) || 0;
  let mask = 0;
  for(let i = 0; i < fnArray.length; i++){
    const f = fnArray[i], a = argsArray[i];
    if(f === O.paintImageXObject || f === O.paintImageXObjectRepeat || f === O.paintInlineImageXObject || f === O.paintInlineImageXObjectGroup) return true;
    if(f === O.paintImageMaskXObject || f === O.paintImageMaskXObjectRepeat) mask += area(a[0]);
    else if(f === O.paintImageMaskXObjectGroup) for(const m of a[0]) mask += area(m);
  }
  return mask >= MASK_PIXELS;
}

export async function pdfText(bytes, {drop = null} = {}){
  const task = pdfjsLib.getDocument({data:new Uint8Array(bytes.slice(0))});     // a copy: pdf.js takes its bytes away from the caller
  try{
    const doc = await task.promise;
    if(doc.numPages > PDF_TEXT_LIMITS.maxPages) throw new Error('This PDF has too many pages to read.');
    const pages = [];
    let count = 0, chars = 0;
    const pageChars = [], pictures = [];
    for(let n = 1; n <= doc.numPages; n++){
      const page = await doc.getPage(n), vp = page.getViewport({scale:1});
      const tc = await page.getTextContent();
      const items = [];
      for(const it of tc.items){
        if(typeof it.str !== 'string' || !it.str.length || !Array.isArray(it.transform)) continue;
        if(++count > PDF_TEXT_LIMITS.maxItems) throw new Error('This PDF has too much text to read.');
        const m = pdfjsLib.Util.transform(vp.transform, it.transform);          // y down the page, the page's rotation applied
        if(Math.abs(m[1]) > Math.abs(m[0]) * 0.1) continue;                    // turned text (a stamp, a margin note)
        const c = it.str.replace(/\s/g, '').length;
        chars += c; pageChars[n - 1] = (pageChars[n - 1] || 0) + c;
        items.push({s:it.str, x:m[4], y:vp.height - m[5], w:Math.abs(it.width * vp.scale), fs:Math.hypot(m[2], m[3]) || 10});
      }
      /* A page with almost no text is a picture only when it draws an image (a scan); a blank or short typed page is not. */
      if((pageChars[n - 1] || 0) < 20){
        pictures[n - 1] = drawsPicture(await page.getOperatorList());
      }else pictures[n - 1] = false;
      pages.push(items);
      page.cleanup();
    }
    for(let i = 0; i < doc.numPages; i++) pageChars[i] = pageChars[i] || 0;
    return {text:itemsToText(pages, {drop}), pages:doc.numPages, chars, pageChars, pictures};
  }finally{
    task.destroy();
  }
}
