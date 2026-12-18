/* Read a chart back (Try a capo): the typed text of a stored chart PDF, as plain chord-over-lyric text that js/chordtext.js can
   read again. Only charts with typed text work (a chart made by Paste chords, a PDF printed from a chord site); a scan has no
   text to find, and chars (the letters found) says so: the caller treats under 20 as "no text".
   chartText(bytes, {drop:[song, artist]}) -> {text, chars}. The PDF is only read, never changed.

   - Per page: the text pieces are grouped into lines by their baseline, top to bottom, left to right; each piece goes at the
     column it started at (the width of one letter is the middle value of width / letters over the pieces), so a chord stays
     over the letter it was over. A gap of more than 1.6 line steps is a blank line.
   - Page 1's heading is not text of the chart: the title (the largest letters in the first 3 lines) is dropped, but the
     "Key: X", "Key: X · Capo N" and "Capo N" js/chordpdf.js prints beside it become the lines "Key: X" and "Capo N" first.
   - "N / M" page feet and the lines equal to a `drop` text (the song and artist) are left out. Pages are joined by a blank line. */

import {} from './util.js';                                     // installs the pdf.js stand-in (no eval) before any PDF opens

const KEY_ITEM = /^Key:\s*([A-G](?:#|b|♯|♭)?m?)(?:\s*[·•]\s*Capo\s*(\d{1,2}))?$/;
const CAPO_ITEM = /^Capo\s*(\d{1,2})$/;
const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };

/* The pieces of one page as lines: [{y, items:[{s, x, fs, w}]}], top to bottom. */
function pageLines(tc){
  const items = tc.items.filter(it => it.str && it.str.trim()).map(it => ({s:it.str, x:it.transform[4], y:it.transform[5], fs:Math.hypot(it.transform[0], it.transform[1]) || it.height || 10, w:it.width}));
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for(const it of items){
    const last = lines[lines.length - 1];
    if(last && Math.abs(it.y - last.y) <= 0.4 * Math.max(it.fs, last.fs)){ last.items.push(it); last.fs = Math.max(last.fs, it.fs); }
    else lines.push({y:it.y, fs:it.fs, items:[it]});
  }
  for(const l of lines) l.items.sort((a, b) => a.x - b.x);
  return lines;
}

export async function chartText(bytes, {drop = []} = {}){
  const task = pdfjsLib.getDocument({data:new Uint8Array(bytes.slice(0))});
  const dropped = new Set(drop.map(d => String(d || '').trim().toLowerCase()).filter(Boolean));
  const head = [], pages = [];
  let chars = 0;
  try{
    const doc = await task.promise;
    for(let p = 1; p <= doc.numPages; p++){
      const page = await doc.getPage(p), lines = pageLines(await page.getTextContent());
      page.cleanup();
      for(const l of lines) for(const it of l.items) chars += it.s.replace(/\s/g, '').length;
      if(p === 1){
        /* the Key and Capo pieces beside the title become lines of their own */
        for(const l of lines.slice(0, 3)) l.items = l.items.filter(it => {
          const t = it.s.trim(), k = t.match(KEY_ITEM), c = t.match(CAPO_ITEM);
          if(k){ head.push('Key: ' + k[1]); if(k[2]) head.push('Capo ' + k[2]); return false; }
          if(c){ head.push('Capo ' + c[1]); return false; }
          return true;
        });
      }
      const live = lines.filter(l => l.items.length);
      if(p === 1){
        const big = median(live.flatMap(l => l.items.map(it => it.fs))) * 1.3;
        for(const l of live.slice(0, 3)) if(l.items.some(it => it.fs >= big)) l.skip = true;     // the title
      }
      /* one letter's width, and the column every piece starts at */
      const cw = median(live.flatMap(l => l.items).filter(it => it.s.length >= 2).map(it => it.w / it.s.length))
        || median(live.flatMap(l => l.items.map(it => it.fs * 0.6))) || 6;
      const minX = Math.min(...live.flatMap(l => l.items.map(it => it.x)));
      const step = median(live.slice(1).map((l, i) => live[i].y - l.y));
      const out = [];
      live.forEach((l, i) => {
        let t = '';
        for(const it of l.items){
          const col = Math.round((it.x - minX) / cw);
          if(t.length < col) t = t.padEnd(col);
          else if(t.length > col && t && !t.endsWith(' ') && !it.s.startsWith(' ')) t += ' ';
          t += it.s;
        }
        t = t.replace(/\s+$/, '');
        if(l.skip || /^\d+\s*\/\s*\d+$/.test(t.trim()) || dropped.has(t.trim().toLowerCase())) return;
        if(out.length && i && step && live[i - 1].y - l.y > 1.6 * step) out.push('');
        out.push(t);
      });
      pages.push(out.join('\n').replace(/^\n+/, ''));
    }
  }finally{ task.destroy(); }
  return {text:[...head, '', ...pages.filter(t => t.trim()).join('\n\n').split('\n')].join('\n').replace(/^\n+/, ''), chars};
}
