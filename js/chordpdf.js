/* Chord chart PDF (Paste chords): the rows js/chordtext.js read, drawn as a clean chart with pdf-lib.
   makeChartPdf({song, artist, version, key, capo, rows, size}) -> {bytes, pages, size}. size is the text size in points, or 0
   for "fit": the largest of 16 down to 10 that keeps the widest line on the page without wrapping (10 when none does).

   - A letter page, typewriter letters (Courier, built into every PDF reader, so the chords stay over the right letter);
     chords bold and dark blue, section names bold, words plain; the title, artist and key at the top
     ("Key: G", "Key: G · Capo 2", or "Capo 2" alone when there is no key; the title leaves room for it).
   - A chord line and the words under it are one block: it never splits across pages, and a line too long for the page
     wraps both at the same column (at a space in the words where no chord sits across it).
   - A chord line straight above guitar tab is one block with it: all wrapped at the same column (at a bar line of the tab
     when there is one in the right half), never through a chord name.
   - A section name stays on the page with what follows it (blank lines and further names between them too; two lines of it
     are enough when it is taller than a page); "N / M" at the foot when there is more than one page.
   - No dates or ids are written (updateMetadata off), so the same text and settings give the same bytes: Add PDFs' duplicate
     check then says "already in your library" for a chart pasted twice.
   - ♯ ♭ ♮ are drawn as # b n (as js/print.js does). Any other character the built-in fonts cannot draw becomes "?" (they know
     Western European letters, quotes and dashes). */

export const SIZES = [10, 11, 12, 13, 14, 16, 18, 20];
const PAGE = [612, 792], MARGIN = 40, CHAR = 0.6;               // Courier: every letter is 0.6 of the text size wide
const INK = [0.08, 0.08, 0.1], CHORD = [0.05, 0.2, 0.55], MUTE = [0.38, 0.38, 0.4];

const cols = size => Math.floor((PAGE[0] - 2 * MARGIN) / (size * CHAR));
/* "fit": the largest size whose line length holds every chord and tab line and the words under a chord line. A words line
   on its own (a credit, a comment) wraps instead of shrinking the whole chart. */
export function fitSize(rows){
  const counts = (r, i) => r.kind === 'chords' || r.kind === 'tab' || (r.kind === 'words' && rows[i - 1] && rows[i - 1].kind === 'chords');
  const widest = Math.max(0, ...rows.filter(counts).map(r => r.text.length));
  for(const s of [16, 14, 13, 12, 11, 10]) if(widest <= cols(s)) return s;
  return 10;
}

/* Where to cut a chord line and its words to fit `w` columns: a space in the words with no chord across it, as far right as
   possible but not in the first half; otherwise exactly at `w`. */
function cutAt(chords, words, w){
  const longest = Math.max(chords.length, words.length);
  if(longest <= w) return -1;
  for(let b = w; b > w / 2; b--){
    const wordGap = b >= words.length || words[b] === ' ' || words[b - 1] === ' ';
    const chordFree = b >= chords.length || chords[b] === ' ' || chords[b - 1] === ' ';
    if(wordGap && chordFree) return b;
  }
  return w;
}
const lead = s => s.length - s.trimStart().length;

/* Where to cut a chord line and the tab under it: after a bar line all the strings have, else at `w`; never inside a chord. */
function tabCut(chords, run, w){
  const free = b => b >= chords.length || chords[b] === ' ' || chords[b - 1] === ' ';
  for(let b = w; b > w / 2; b--)
    if(free(b) && run.some(t => t[b - 1] === '|') && run.every(t => b > t.length || t[b - 1] === '|')) return b;
  for(let b = w; b > 0; b--) if(free(b)) return b;
  return w;                                                    // one "chord" wider than the page
}

/* Rows into blocks of output lines: [{lines:[{kind, text}], keep}]; keep = stay with the next block (a section name). */
function blocks(rows, w){
  const out = [];
  for(let i = 0; i < rows.length; i++){
    const r = rows[i], next = rows[i + 1];
    if(r.kind === 'chords' && next && next.kind === 'words'){
      let c = r.text, t = next.text; const lines = [];
      for(;;){
        const b = cutAt(c, t, w);
        if(b < 0){ lines.push({kind:'chords', text:c}, {kind:'words', text:t}); break; }
        lines.push({kind:'chords', text:c.slice(0, b).trimEnd()}, {kind:'words', text:t.slice(0, b).trimEnd()});
        c = c.slice(b); t = t.slice(b);
        const k = Math.min(c.trim() ? lead(c) : Infinity, t.trim() ? lead(t) : Infinity);
        if(k === Infinity) break;
        c = c.slice(k); t = t.slice(k);
      }
      out.push({lines:lines.filter(l => l.text.trim())}); i++;          // a wrapped part with no chords over it takes no chord line
      continue;
    }
    if(r.kind === 'blank'){ out.push({lines:[r]}); continue; }
    const above = r.kind === 'chords' && next && next.kind === 'tab';
    if(r.kind === 'tab' || above){
      /* the strings of a tab are one block, wrapped all at the same column, so they never interleave; a chord line straight
         above them is wrapped with them, so each chord stays over its bar */
      let chords = above ? r.text : '', run = above ? [] : [r.text];
      while(rows[i + 1] && rows[i + 1].kind === 'tab') run.push(rows[++i].text);
      const lines = [], more = () => chords.trim() || run.some(t => t.length);
      while(more()){
        const b = above && (chords.length > w || run.some(t => t.length > w)) ? tabCut(chords, run, w) : w, had = lines.length;
        if(chords.slice(0, b).trim()) lines.push({kind:'chords', text:chords.slice(0, b).trimEnd()});
        if(run.some(t => t.length)) lines.push(...run.map(t => ({kind:'tab', text:t.slice(0, b)})));
        chords = chords.slice(b); run = run.map(t => t.slice(b));
        if(lines.length > had && more()) lines.push({kind:'blank', text:''});      // no run of empty lines before a chord far to the right
      }
      out.push({lines}); continue;
    }
    const lines = []; let t = r.text;
    while(t.length > w){
      let b = t.lastIndexOf(' ', w); if(b <= w / 2) b = w;
      lines.push({kind:r.kind, text:t.slice(0, b).trimEnd()}); t = t.slice(b).trimStart();
    }
    lines.push({kind:r.kind, text:t});
    out.push({lines, keep:r.kind === 'section'});
  }
  return out;
}

export async function makeChartPdf({song = '', artist = '', version = '', key = '', capo = 0, rows = [], size = 0}){
  const {PDFDocument, StandardFonts, rgb} = PDFLib;
  const doc = await PDFDocument.create({updateMetadata:false});
  const f = {
    words: await doc.embedFont(StandardFonts.Courier), bold: await doc.embedFont(StandardFonts.CourierBold),
    head: await doc.embedFont(StandardFonts.HelveticaBold), sub: await doc.embedFont(StandardFonts.Helvetica),
  };
  const known = new Set(f.words.getCharacterSet());
  const safe = s => [...String(s).replace(/♯/g, '#').replace(/♭/g, 'b').replace(/♮/g, 'n')].map(c => known.has(c.codePointAt(0)) ? c : '?').join('');
  const pt = size && SIZES.includes(size) ? size : fitSize(rows), w = cols(pt), lh = pt * 1.25;
  const colour = c => rgb(...c);

  const pages = [];
  let page, y;
  const newPage = () => { page = doc.addPage(PAGE); pages.push(page); y = PAGE[1] - MARGIN; };
  newPage();
  /* the heading, on the first page only */
  /* one line always: smaller down to 12 pt, then cut with "..." (a wrapped title would run over the chart) */
  const ks = 13, kt = [key ? 'Key: ' + safe(key) : '', capo > 0 ? 'Capo ' + capo : ''].filter(Boolean).join(' · ');
  const room = PAGE[0] - 2 * MARGIN - Math.max(90, kt ? f.head.widthOfTextAtSize(kt, ks) + 16 : 0), fits = (t, s, font = f.head) => font.widthOfTextAtSize(t, s) <= room;
  let title = safe(song + (version ? ` (${version})` : '')) || 'Untitled', hs = 22;
  while(hs > 12 && !fits(title, hs)) hs--;
  if(!fits(title, hs)){ while(title.length > 1 && !fits(title + '...', hs)) title = title.slice(0, -1); title = title.trimEnd() + '...'; }
  page.drawText(title, {x:MARGIN, y:y - hs, size:hs, font:f.head, color:colour(INK)});
  if(kt) page.drawText(kt, {x:PAGE[0] - MARGIN - f.head.widthOfTextAtSize(kt, ks), y:y - hs, size:ks, font:f.head, color:colour(CHORD)});
  y -= hs + 6;
  if(artist){
    let a = safe(artist); const wide = t => f.sub.widthOfTextAtSize(t, 13) > PAGE[0] - 2 * MARGIN;
    if(wide(a)){ while(a.length > 1 && wide(a + '...')) a = a.slice(0, -1); a = a.trimEnd() + '...'; }
    page.drawText(a, {x:MARGIN, y:y - 13, size:13, font:f.sub, color:colour(MUTE)}); y -= 19;
  }
  y -= 14;

  const bottom = MARGIN + 14, bl = blocks(rows, w);
  const height = b => b.lines.length * lh, full = PAGE[1] - MARGIN - bottom;
  const blank = b => b.lines[0] && b.lines[0].kind === 'blank';
  let split = -1;                                                // a block too tall for any page: it starts under its name
  for(let i = 0; i < bl.length; i++){
    const b = bl[i];
    let need = height(b);
    if(b.keep){                                                  // with the blank lines and names under it, and what they lead to
      let j = i + 1, above = need;
      while(j < bl.length && above <= full && (bl[j].keep || blank(bl[j]))) above += height(bl[j++]);
      if(bl[j] && above <= full){
        need = above + height(bl[j]);
        if(need > full){ need = above + Math.min(2, bl[j].lines.length) * lh; split = j; }
      }
    }
    if(i !== split && y - need < bottom && y < PAGE[1] - MARGIN - 1){
      if(b.lines[0].kind === 'blank') continue;                  // a blank line never starts a page
      newPage();
    }
    for(const l of b.lines){
      if(y - lh < bottom - 1) newPage();                         // a block taller than a whole page
      y -= lh;
      if(l.kind === 'blank' || !l.text.trim()) continue;
      const font = l.kind === 'chords' || l.kind === 'section' ? f.bold : f.words;
      page.drawText(safe(l.text), {x:MARGIN, y:y + pt * 0.22, size:pt, font, color:colour(l.kind === 'chords' ? CHORD : INK)});
    }
  }
  if(pages.length > 1) pages.forEach((p, i) => {
    const t = `${i + 1} / ${pages.length}`;
    p.drawText(t, {x:(PAGE[0] - f.sub.widthOfTextAtSize(t, 9)) / 2, y:MARGIN - 18, size:9, font:f.sub, color:colour(MUTE)});
  });
  return {bytes:await doc.save(), pages:pages.length, size:pt};
}
