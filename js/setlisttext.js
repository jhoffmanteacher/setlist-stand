/* Import a setlist from a text file (Menu -> Import -> Setlist from a file; Jonathan, 2026-11-21): one song per line, read,
   matched against the Library, shown in ONE review box, then written as ONE new setlist in ONE putAll(). Nothing but that
   setlist is ever written: no song, PDF, mark or other setlist is touched. A line that matched nothing becomes a PLACEHOLDER in
   its place (Jonathan, 2026-12-12): a break item marked `placeholder:true` that carries the line as its name, never a song; the
   setlist row swaps the real chart in later (js/setlists.js).
   The file comes from outside the app: it is size- and line-limited, decoded carefully, and every piece of it shown on screen
   goes through esc() (or textContent); no line ever becomes an id or a key.
   A typed PDF (Jonathan, 2026-12-12) is read into the same lines by js/setlistpdf.js (sets side by side, tempo notes taken off),
   named by its title line, and goes through the same matching, review box and ONE write. The gig date is read from the PDF's
   title or the file's name (importDate in js/gigdate.js) and shown in the review box, ticked; untick it and no date is saved.

   The first half (decodeText, cleanLine, parseText, matchLine, planText) is plain data in, plain data out, so the loop
   tests it without the screen. */
import {$, esc, modal, toast, hooks} from './util.js';
import {state, putAll, load} from './store.js';
import {joinColls} from './collections.js';
import {freeSetName, unique} from './shareimport.js';
import {explainError} from './errors.js';
import {track} from './undo.js';
import {readSetlistPdf, PDF_LIMITS, SET_HEAD, capoOff} from './setlistpdf.js';
import {importDate, gigLong} from './gigdate.js';
import {packageInPdf} from './sharepdf.js';

export const LIMITS = {maxBytes:1024 * 1024, maxLines:500, maxLine:200};

/* ---------- reading the bytes ----------
   UTF-8 (a byte-order mark taken off), UTF-16 when it has a byte-order mark, otherwise Windows-1252 when the bytes are not
   valid UTF-8. A file with NUL bytes (and no UTF-16 mark), or one that is mostly control characters, is not text.
   Resolves to {text} or {error}. */
export function decodeText(bytes){
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text;
  try{
    if(b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) text = new TextDecoder('utf-8').decode(b.subarray(3));
    else if(b[0] === 0xFF && b[1] === 0xFE) text = new TextDecoder('utf-16le').decode(b.subarray(2));
    else if(b[0] === 0xFE && b[1] === 0xFF) text = new TextDecoder('utf-16be').decode(b.subarray(2));
    else {
      if(b.includes(0)) return {error:'not text'};
      try{ text = new TextDecoder('utf-8', {fatal:true}).decode(b); }
      catch(e){ text = new TextDecoder('windows-1252').decode(b); }
    }
  }catch(e){ return {error:'not text'}; }
  const odd = (text.match(/[\u0000-\u0008\u000e-\u001f\u007f�]/g) || []).length;
  if(text.length && odd / text.length > 0.02) return {error:'not text'};
  return {text};
}

/* ---------- one line ---------- */
/* Control characters, zero-width and direction marks, soft hyphens and byte-order marks go; whitespace becomes one space. */
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f­​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
export const cleanLine = s => String(s).replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
/* A bullet, or a number such as "1.", "1)", "(1)", "1:", "1 -", "#1" or a plain "1 " at the start. */
const BULLET = /^(?:[-*•·‣◦▪●○■□–—+>]+\s*|\(?#?\d{1,3}(?:[.):\]]|\s+[-–—]|\s)\s*)/u;
const stripBullet = s => s.replace(BULLET, '').trim();
const SIGN = /^[-*•·‣◦▪●○■□–—+>]+\s*/u;                        // a bullet with no number
/* "#" begins a comment, except "#1 ", "#2." and the like: a number in front of a song. */
const COMMENT = /^#(?!\d{1,3}[\s.):])/;
/* The number a line starts with, in any of the forms above, and whether only a space follows it ("7 Years", "#9 Dream"):
   that one may be part of the name. "7.", "7)", "7:" and "7 -" are always numbering. */
const NUMBER = /^\(?#?(\d{1,3})(?:[.):\]]| )/;
const SPACE_ONLY = /^(#?)\d{1,3} (?![-–—])/;
/* A break: only dashes, equals signs or asterisks (three or more), or "break", "set break" or "intermission" (any case,
   optionally a number), with any brackets or dashes around it taken off. */
const RULE = /^[-–—=*_~\s]{3,}$/u;
const AROUND = /^[\s[\](){}<>\-–—=*:|]+|[\s[\](){}<>\-–—=*:|]+$/gu;
export function breakName(s){
  if(s.length > 2 * LIMITS.maxLine) return null;               // no break is this long, and the patterns below are slow on a very long one
  if(RULE.test(s) && /[-–—=*]{3,}|(?:[-–—=*]\s*){3,}/u.test(s)) return 'Break';
  const inner = s.replace(AROUND, '');
  if(/^(?:set\s+break|break|intermission)(?:\s*\d{1,3})?$/i.test(inner)) return inner.toLowerCase() === 'break' ? 'Break' : inner;
  return null;
}

/* ---------- matching a line to songs ----------
   Upper and lower case, accents, extra spaces, curly or straight quotes and apostrophes, and different dashes do not matter. */
export const norm = s => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[‘’‚‛′`´]/g, "'").replace(/[“”„‟″]/g, '"')
  .replace(/[‐-―−]/g, '-').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
/* A leading "The", "A" or "An" does not matter on either side ("Tomorrow Man" finds "The Tomorrow Man"); never when it would leave nothing. */
const key = s => { const q = norm(s), r = q.replace(/^(?:the|an|a) /, ''); return r || q; };
const titleOf = s => s.title || [s.song, s.version ? `(${s.version})` : '', s.artist ? `- ${s.artist}` : ''].filter(Boolean).join(' ');
/* The songs a line could mean: the whole line against the full title ("Song (version) - Artist"), else against the song
   name alone, else against "Song (version)" without the artist ("Song (Part 2)"), else, when the line has " - ", the part
   before as the song name and the part after as the artist. */
export function matchLine(line, songs, songKey = key){
  if(line.length > 2 * LIMITS.maxLine) return [];             // longer than any song name (planText never asks)
  const q = key(line); if(!q) return [];
  let hit = songs.filter(s => songKey(titleOf(s)) === q);
  if(!hit.length) hit = songs.filter(s => songKey(s.song || s.title) === q);
  if(!hit.length) hit = songs.filter(s => s.version && songKey(`${s.song || s.title} (${s.version})`) === q);
  if(!hit.length && q.includes(' - ')){
    const parts = norm(line).split(' - '), found = new Set();      // each side loses its own leading The/A/An ("Song - The Artist")
    for(let i = 1; i < parts.length; i++){
      const name = key(parts.slice(0, i).join(' - ')), artist = key(parts.slice(i).join(' - '));
      for(const s of songs) if(songKey(s.song) === name && songKey(s.artist) === artist) found.add(s);
    }
    hit = [...found];
  }
  return hit;
}

/* ---------- the whole file ----------
   Each line becomes {n (line number), text (cleaned, shortened for the screen), kind, ids?, name?}:
   'song' (one song: ids[0]), 'choice' (several: ids), 'break' (name), 'ph' (no match: a placeholder named `name`), 'none'
   (a line too long for a song name: left out). Empty lines and comments ('#') are left out. Resolves to
   {lines, counts} or {error}. A song beats a break ("Break" in the Library is a song).
   A number with only a space after it is numbering only when the line counts; otherwise the whole line is the name
   ("7 Years" is never the song "Years"). A line counts when
   - the number is 1 or "01" to "09", or one lower or higher than another line's (break lines' numbers included);
   - or most of the file is numbered this way: 3 such lines or more, 70% of the lines that are no break, set name or "1." line
     ("1." and "2)" are numbering by themselves and prove nothing about "7 Nation Army");
   - or it proves numbering (a song without the number, none with it) and so does at least one other line.
   Counting, the number comes off, and a whole line that also names another song is a choice of both. A placeholder loses the
   number only when that is sure: it counts by its neighbours and 3 such lines do, or is "0x", or is in the run from 1; or most
   of the file is numbered and 2 lines or more prove it. */
export function planText(text, allSongs){
  const songs = allSongs.filter(s => !s.archived);       // an archived song is never used (Jonathan, 2026-12-12): its line matches the live copy, or becomes a placeholder
  const raw = String(text).split(/\r\n|\r|\n/);
  const rows = [];
  for(let i = 0; i < raw.length; i++){
    const t = cleanLine(raw[i]);
    if(!t || COMMENT.test(t)) continue;
    if(rows.length >= LIMITS.maxLines) return {error:'too many'};
    rows.push({n:i + 1, t});
  }
  /* which numbers are numbering. Sets of numbers, never a search for each line. */
  /* each spelling is looked up in the Library once, and each song's own name is worked out once: long files stay quick */
  const found = new Map(), keys = new Map();
  const songKey = v => { let k = keys.get(v); if(k === undefined) keys.set(v, k = key(v)); return k; };
  const look = q => { let h = found.get(q); if(!h) found.set(q, h = matchLine(q, songs, songKey)); return h; };
  const names = q => look(q).length > 0 || (capoOff(q) !== q && look(capoOff(q)).length > 0);
  const long = t => [...t].length > LIMITS.maxLine;           // longer than any song name
  const numbered = [], songLines = [];                        // songLines: only a space after the number, no break or set name
  let base = 0;                                               // lines that could be numbered that way
  for(const r of rows){
    const bare = stripBullet(r.t), m = NUMBER.exec(r.t), spaced = SPACE_ONLY.test(r.t);
    const named = !breakName(bare || r.t) && !SET_HEAD.test(bare || r.t);
    if(named && (spaced || !m)) base++;
    if(!m) continue;
    r.num = +m[1];
    numbered.push(r);
    if(!spaced) continue;
    r.proves = !long(r.t) && names(bare) && !names(r.t);
    if(named) songLines.push(r);
  }
  const proven = numbered.filter(r => r.proves).length >= 2;
  const nums = new Set(numbered.map(r => r.num));
  const most = songLines.length >= 3 && songLines.length >= 0.7 * base;
  let run = 0; while(nums.has(run + 1)) run++;              // 1, 2, 3 ... up to here
  for(const r of numbered){
    r.zero = /^\(?#?0[1-9]\D/.test(r.t);
    r.near = r.num === 1 || r.zero || nums.has(r.num - 1) || nums.has(r.num + 1);
    r.counts = most || r.near || (proven && !!r.proves);
  }
  const many = songLines.filter(r => r.near).length >= 3;
  for(const r of numbered) r.sure = (r.near && (many || r.zero || (r.num >= 1 && r.num <= run))) || (most && proven);
  const lines = [];
  for(const {n, t, counts, sure} of rows){
    const shown = [...t].length > LIMITS.maxLine ? [...t].slice(0, 60).join('') + '…' : t;
    const ln = {n, text:shown};
    lines.push(ln);
    if(shown !== t){ ln.kind = 'none'; continue; }            // longer than any song name: shown shortened, never matched
    const bare = stripBullet(t), spaced = SPACE_ONLY.exec(t);
    /* the songs one spelling of the line names; without its number first, unless the number may be part of the name */
    const find = (whole, stripped) => {
      const all = () => look(whole.replace(SIGN, '')), cut = () => stripped ? look(stripped) : [];
      if(!spaced){ const h = cut(); return h.length || stripped === whole ? h : all(); }       // "99 Luftballons" after a bullet
      if(counts){ const h = cut(), w = all(); return [...h, ...w.filter(s => !h.includes(s))]; }
      const w = all();
      return w.length || !spaced[1] ? w : cut();                  // "#1 Superstition" alone: the "#" says it is a number
    };
    let hit = find(t, bare);
    if(!hit.length && capoOff(t) !== t) hit = find(capoOff(t), capoOff(bare));
    const brk = hit.length ? null : breakName(bare || t);
    if(hit.length === 1){ ln.kind = 'song'; ln.ids = [hit[0].id]; }
    else if(hit.length > 1){ ln.kind = 'choice'; ln.ids = hit.map(s => s.id); }
    else if(brk){ ln.kind = 'break'; ln.name = brk; }
    else { ln.kind = 'ph'; ln.name = spaced && !sure ? t : bare || t; }      // "7 Nation Army" where the numbering is not sure
  }
  if(!lines.length) return {error:'empty'};
  const c = k => lines.filter(l => l.kind === k).length;
  const counts = {song:c('song'), choice:c('choice'), break:c('break'), ph:c('ph'), none:c('none')};
  if(!counts.song && !counts.choice && !counts.ph) return {error:'no match', counts};
  return {lines, counts};
}

/* The setlist's name: the file name without its extension, cleaned, at most 200 characters; "Imported setlist" when empty. */
export function nameFromFile(name){
  const n = cleanLine(String(name || '').replace(/\.[^.]{0,10}$/, ''));
  return [...n].slice(0, 200).join('').trim() || 'Imported setlist';
}

/* ---------- the screen ---------- */
const plural = (n, w) => `${n} ${w}${n == 1 ? '' : 's'}`;
const MESSAGES = {
  package:'That is a share package, not a setlist. Use Import a share package. Nothing was changed.',
  big:'That file is too big for a setlist (more than 1 MB). Nothing was changed.',
  type:'That is not a text file or a PDF. Save the setlist as a .txt file (one song per line) or a PDF. Nothing was changed.',
  'pdf big':'That PDF is too big for a setlist (more than 20 MB). Nothing was changed.',
  'pdf pages':'That PDF has more than 10 pages, which is too many for a setlist. Nothing was changed.',
  'pdf bad':'That PDF could not be opened (it may be damaged or locked with a password). Nothing was changed.',
  'no text':'That PDF has no typed song names in it (it may be a scan or a photo), so ChartShark cannot read it. Nothing was changed.',
  'not text':'That is not a plain text file. Save the setlist as a .txt file, one song per line. Nothing was changed.',
  empty:'That file has no song names in it. Nothing was changed.',
  'too many':`That file has more than ${LIMITS.maxLines} lines of songs and breaks. Nothing was changed.`,
  'no match':'That file has only breaks in it, no song names. Nothing was changed.',
};
function notice(title, text){
  const m = modal(`<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="btns"><button class="pri" data-x>OK</button></div>`);
  m.querySelector('[data-x]').onclick = () => m.remove();
}
const countLine = c => [plural(c.song, 'song') + ' found', c.choice ? `${c.choice} to choose` : '', c.break ? plural(c.break, 'break') : '',
  c.ph ? `${c.ph} not in your Library (${c.ph == 1 ? 'a placeholder' : 'placeholders'})` : '',
  c.none ? `${plural(c.none, 'line')} too long (left out)` : ''].filter(Boolean).join(', ');

/* The review box. Resolves to {items ([{type:'song', id} | {type:'break', name, placeholder?}], in file order), gig (the date
   found, if its box is still ticked, else null)} or null. */
function review(plan, name, gig){
  return new Promise(res => {
    const byId = new Map(state.songs.map(s => [s.id, s]));
    const label = id => { const s = byId.get(id); return s.title + (s.archived ? ' (archived)' : ''); };
    const row = (l, i) => {
      const line = `<span class="tl-in">${esc(l.text)}</span>`;
      if(l.kind === 'song') return `<li class="tl ok">${line}<span class="tl-out">${esc(label(l.ids[0]))}</span></li>`;
      if(l.kind === 'break') return `<li class="tl brk">${line}<span class="tl-out">Break: ${esc(l.name)}</span></li>`;
      if(l.kind === 'ph') return `<li class="tl ph">${line}<span class="tl-out">Not in your Library: a placeholder</span></li>`;
      if(l.kind === 'none') return `<li class="tl none">${line}<span class="tl-out">Too long for a song name: left out</span></li>`;
      return `<li class="tl choose">${line}<fieldset><legend class="tl-out">Which one?</legend>${l.ids.map((id, k) =>
        `<label class="opt"><input type="radio" name="c${i}" value="${k}">${esc(label(id))}</label>`).join('')}<label class="opt"><input type="radio" name="c${i}" value="out">Leave this line out</label></fieldset></li>`;
    };
    const m = modal(`<h2>Import setlist</h2><p>It will be saved as <b>${esc(name)}</b>.</p>${gig ? `<label class="opt"><input type="checkbox" data-gig checked>Gig date: ${esc(gigLong(gig))}</label>` : ''}<p class="hint" data-counts>${esc(countLine(plan.counts))}.</p>${!plan.counts.song && !plan.counts.choice ? '<p class="warn" data-nomatch>None of these songs are in your Library yet, so every one will be a placeholder. Add their charts later, then tap each placeholder in the setlist to choose its song.</p>' : ''}
      <ol class="tlines">${plan.lines.map(row).join('')}</ol><p class="hint" data-left></p>
      <div class="btns"><button data-x>Cancel</button><button class="pri" data-ok>Add</button></div>`);
    m.classList.add('textimport');
    const ok = m.querySelector('[data-ok]'), left = m.querySelector('[data-left]');
    const answer = i => { const r = m.querySelector(`input[name="c${i}"]:checked`); return r ? r.value : null; };
    const sync = () => {
      const open = plan.lines.filter((l, i) => l.kind === 'choice' && answer(i) === null).length;
      ok.disabled = !!open;
      left.textContent = open ? `Choose a song (or "Leave this line out") for ${plural(open, 'line')} marked "Which one?".` : '';
    };
    sync();
    m.addEventListener('change', sync);
    m.querySelector('[data-x]').onclick = () => { m.remove(); res(null); };
    ok.onclick = () => {
      if(ok.disabled) return;
      const items = [];
      plan.lines.forEach((l, i) => {
        if(l.kind === 'song') items.push({type:'song', id:l.ids[0]});
        else if(l.kind === 'break') items.push({type:'break', name:l.name});
        else if(l.kind === 'ph') items.push({type:'break', name:l.name, placeholder:true});
        else if(l.kind === 'choice'){ const a = answer(i); if(a !== null && a !== 'out') items.push({type:'song', id:l.ids[+a]}); }
      });
      const g = m.querySelector('[data-gig]');
      m.remove(); res({items, gig:g && g.checked ? gig : null});
    };
  });
}

const PDF_MAX = PDF_LIMITS.maxBytes;
const isPdfBytes = b => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2D;   // "%PDF-"

/* One import at a time, from the file being picked until the result is on screen. */
let running = false;
export async function importSetlistText(file, show){
  if(!file) return;
  if(running){ toast('An import is still running. Try again when it has finished.'); return; }
  running = true;
  try{ await run(file, show); }
  finally{ running = false; }
}
async function run(file, show){
  const fail = key => notice("Can't import that setlist", MESSAGES[key]);
  if(await packageInPdf(file)) return fail('package');     // its one page is a cover, not a list of songs
  const pdfNamed = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
  if(file.size > (pdfNamed ? PDF_MAX : LIMITS.maxBytes)) return fail(pdfNamed ? 'pdf big' : 'big');
  if(file.type && !pdfNamed && file.type !== 'text/plain' && !/\.txt$/i.test(file.name || '')) return fail('type');
  let bytes;
  try{ bytes = new Uint8Array(await file.arrayBuffer()); }
  catch(err){ return notice("Can't import that setlist", explainError(err, 'That file could not be read. Nothing was changed.')); }
  const isPdf = isPdfBytes(bytes);                        // the bytes decide, whatever the name says
  if(bytes.length > (isPdf ? PDF_MAX : LIMITS.maxBytes)) return fail(isPdf ? 'pdf big' : 'big');
  if(pdfNamed && !isPdf) return fail('pdf bad');
  let text, title = null;
  if(isPdf){
    const w = modal('<h2>Reading the PDF</h2><p class="hint" role="status">Reading…</p><button data-x hidden></button>');
    let r;
    try{ r = await readSetlistPdf(bytes); } finally{ w.remove(); }
    if(r.error) return fail(r.error);
    text = r.text; title = r.title ? [...cleanLine(r.title)].slice(0, 200).join('').trim() || null : null;
  } else {
    const d = decodeText(bytes);
    if(d.error) return fail(d.error);
    text = d.text;
  }
  const songs = state.songs.filter(s => !s.deleted);
  const plan = planText(text, songs);
  if(plan.error) return fail(plan.error);
  const base = title || nameFromFile(file.name), name = freeSetName({name:base});
  const gig = (title && importDate(title)) || importDate(nameFromFile(file.name));
  const answer = await review(plan, name, gig);
  if(!answer) return;
  const chosen = answer.items;
  const songsIn = chosen.filter(it => it.type === 'song').length, phIn = chosen.filter(it => it.placeholder).length;
  if(!songsIn && !phIn){ toast('No songs were chosen, so no setlist was made.'); return; }
  /* ONE write: the new setlist and nothing else (fresh id and break ids, the collections every new setlist gets, the gig date if ticked) */
  const taken = new Set([...state.songs.map(s => s.id), ...state.sets.map(s => s.id)]);
  const id = unique(taken), t = Date.now(), setName = freeSetName({name:base});       // asked again: a setlist made while the box was open
  const items = chosen.map(it => it.type === 'break' ? {...it, id:unique(taken)} : it);
  const w = modal('<h2>Adding the setlist</h2><p class="hint" role="status">Saving…</p><button data-x hidden></button>');   // Escape (and back) do nothing mid-write
  try{ await track(`Import setlist ${setName.length > 40 ? setName.slice(0, 40) + '\u2026' : setName}`, [{store:'sets', key:id}], () => putAll([{store:'sets', key:id, value:{id, name:setName, items, colls:joinColls(), ...(answer.gig ? {gig:answer.gig} : {}), created:t, updated:t}}])); }
  catch(err){ w.remove(); return notice('Nothing was added', explainError(err, 'The setlist could not be saved. Nothing was changed.')); }
  w.remove();
  try{ await load(); if(show) show(id); hooks.render(); }
  catch(err){ toast('The setlist was added, but the screen did not update. Reload the app to see it.'); return; }
  const out = plan.lines.length - chosen.length;
  toast(`Added the setlist ${setName}: ${plural(songsIn, 'song')}` + (phIn ? `, ${plural(phIn, 'placeholder')}` : '') + (out ? `, ${plural(out, 'line')} left out.` : '.'));
}

/* Menu -> Import -> Setlist from a file (js/appmenu.js) opens the file chooser (in the tap itself). */
export const chooseTextFile = () => $('#setTextFile').click();
