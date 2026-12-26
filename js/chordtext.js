/* Chord text (Paste chords): reads chords and words pasted from a web page, and transposes them. No screen, no storage:
   js/pasteimport.js draws the box and js/chordpdf.js makes the PDF from what this file returns.

   What it reads (the three ways chord sites write a chart):
   - chord-over-lyric text, as almost every site shows it and as it comes off the page when copied: a line of chords
     above the line of words they belong to, lined up by column;
   - ChordPro: chords in square brackets inside the words ("[G]Today is [D]gonna be"), and {title: }, {artist: },
     {key: }, {comment: } and the start/end of chorus lines;
   - Ultimate Guitar's own markup, [ch]G[/ch] and [tab]...[/tab], if it is in what was pasted.
   Nothing is fetched: this only sees text the person copied.

   readChart(text) -> {title, artist, key, capo, rows:[{kind, text}]}. kind is 'chords' (a line of chords, columns kept),
   'words', 'section' ("[Chorus]", "Verse 2:"), 'tab' (guitar tab, never transposed) or 'blank'. capo (0 to 9) is the fret
   the chart says it is played at ({capo: 2}, or a line that is only "Capo 2", "Capo on the 5th fret", "No capo"; those
   lines are not rows); the chords are shapes played at that capo. key is the key of the WRITTEN chords (the shapes): a plain
   "Key: Bb" line next to a capo names the key that SOUNDS (chord sites and ChartShark's own heading write it so), so it is moved
   down by the capo; a {key: } directive and the key of the first chord are taken as they are.
   transposeRows(rows, steps, flats) moves every chord by `steps` semitones and keeps each chord over the column it sat at.
   shapeCost(chord) says how hard a chord shape is to play (0 open, 3 a barre or an odd chord) and bestCapo(rows, key, sound)
   tries the capo at 0 to CAPO_MAX and gives the one whose shapes are easiest while the song sounds the same. */

const ROOT = '[A-G](?:#|b|♯|♭)?';
/* No two of these can read the same letters, so a word that is not a chord is refused at once: a run of digits is taken whole
   ((?!\d) after it; "6/9" is "6" then "/9"). Text comes from outside, and every pattern here must stay quick on any of it. */
const SUFFIX = '(?:maj|min|dim|aug|sus|add|alt|mi|m|M|°|ø|\\+|-|/\\d{1,4}(?!\\d)|[#b♯♭]?\\d{1,4}(?!\\d)|\\((?:[#b♯♭]?\\d{1,2}|add\\d{1,2}|sus\\d?|maj\\d{0,2})\\))*';
const CHORD = new RegExp(`^(${ROOT})(${SUFFIX})(?:/(${ROOT}))?(\\*{0,2})$`);
const MAX_CHORD = 40;                                            // a longer word is never a chord, so it is not looked at
/* Tokens that sit on a chord line without being chords: bar lines, repeat marks, "N.C.", "x2", arrows, dots. */
const DECOR = /^(?:\|+:?|:?\|+|\/+|-+|\.+|%|\*+|[x×]|[x×]?\d{1,2}[x×]?|[([{]?[x×]\s?\d{1,2}[)\]}]?|\(\d{1,2}[x×]\)|\(?\d{1,2}|times\)?|\(?repeat\)?|N\.?C\.?|\(N\.?C\.?\)|→|-+>|>|\(|\)|\[|\]|,)$/i;
const LABEL = /^(?!(?:key|tuning|capo|tempo|bpm)\b)[A-Za-z][A-Za-z\-]{1,15}\d?:$/i;   // "Intro:", "Riff:" in front of the chords (never "Key:" or "Tuning:")
const SECTION_WORDS = 'intro|verse|chorus|pre-chorus|prechorus|bridge|outro|interlude|solo|instrumental|coda|tag|refrain|hook|break|ending|riff|turnaround|vamp';
const NO_CAPO = /^\s*(?:no\s+capo|capo\s*[:=-]?\s*(?:none|no|off))\s*\.?\s*$/i;                 // "No capo", "Capo: none"
const CAPO = /^\s*capo\s*[:=-]?\s*(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?(?:\s+fret)?\s*\.?\s*$/i;   // "Capo 2", "Capo: 3rd fret", "Capo on the 5th fret"
const SECTION = new RegExp(`^(?:${SECTION_WORDS})\\b[^a-z]{0,12}$`, 'i');
const TAB = /^[A-Ga-g]?[#b]?\s*[|:][-0-9hpbrsx/\\|~^().*\s]{6,}$/;      // tried on a trimmed line

/* Strip surrounding brackets or punctuation a chord may wear on a chord line: "(G)", "G,". */
const bare = t => t.replace(/^[([{|]+/, '').replace(/[)\]},.|]+$/, '');
export const isChord = t => t.length <= MAX_CHORD && CHORD.test(t);
const isChordToken = t => t.length <= MAX_CHORD && (isChord(t) || (bare(t) !== t && bare(t) !== '' && isChord(bare(t))));

/* A line of chords: at least one chord, and nothing else but bar lines and repeat marks (and one label like "Intro:" first). */
export function isChordLine(line){
  const toks = line.trim().split(/\s+/).filter(Boolean);
  if(!toks.length) return false;
  let chords = 0;
  for(let i = 0; i < toks.length; i++){
    const t = toks[i];
    if(isChordToken(t)) chords++;
    else if(DECOR.test(t)) continue;
    else if(i === 0 && LABEL.test(t)) continue;
    else return false;
  }
  return chords > 0;
}

/* Text as it comes off a web page: tabs to spaces (8 columns), no-break and odd spaces to plain ones, invisible marks out,
   line ends made one kind, Ultimate Guitar's markup taken off. */
export function cleanText(text){
  return String(text ?? '').replace(/(\p{M}{30})\p{M}+/gu, '$1').normalize('NFC')   // no letter has 30 accents; a long pile of them takes normalize() seconds
    .replace(/\r\n?/g, '\n')
    .replace(/[​-‍⁠﻿­]/g, '')
    .replace(/[  -   　]/g, ' ')
    .replace(/\[\/?ch\]/gi, '')
    .replace(/\[\/?tab\]/gi, '')
    .replace(/♯/g, '#').replace(/♭/g, 'b').replace(/♮/g, 'n')       // one spelling (the PDF's letters have no ♯ ♭ ♮), one character for one: columns stay
    .split('\n').map(l => {
      if(!l.includes('\t')) return l.trimEnd();
      let out = '';
      for(const c of l) out += c === '\t' ? ' '.repeat(8 - (out.length % 8)) : c;
      return out.trimEnd();
    }).join('\n');
}

/* "[G]Today is [D]gonna be" -> a chord line and a words line, each chord over the letter it was in front of. A chord that
   would run into the one before it pushes the words along with spaces. Square brackets that hold no chord ("[Chorus]")
   are left as they are. */
function splitInline(line){
  const re = /\[([^\]\s]{1,16})\]/g;
  let chords = '', words = '', last = 0, m, any = false;
  while((m = re.exec(line))){
    if(!isChord(m[1])) continue;
    any = true;
    words += line.slice(last, m.index);
    last = re.lastIndex;
    if(chords.length && chords.length >= words.length) words += ' '.repeat(chords.length - words.length + 1);
    chords = chords.padEnd(words.length) + m[1];
  }
  if(!any) return null;
  words += line.slice(last);
  return [chords, words.trimEnd()];
}

const DIRECTIVE = /^\{\s*([a-z_]+)\s*(?::(.*))?\}$/i;                    // tried on a trimmed line
const MAX_HEAD = 500;                                            // a {title} or {artist} longer than this is cut: no heading is that long

export function readChart(text){
  const out = {title:'', artist:'', key:'', capo:0, rows:[]};
  let capoSeen = false, lineKey = false;                         // the first capo found wins, like the key; lineKey: the key came from a plain "Key:" line
  const rows = out.rows, push = (kind, t = '') => rows.push({kind, text:t});
  for(const raw of cleanText(text).split('\n')){
    const d = raw.trim().match(DIRECTIVE);
    if(d){
      const k = d[1].toLowerCase(), v = (d[2] || '').trim();
      if(k === 'title' || k === 't'){ if(!out.title) out.title = v.slice(0, MAX_HEAD); }
      else if(k === 'artist' || k === 'subtitle' || k === 'st'){ if(!out.artist) out.artist = v.slice(0, MAX_HEAD); }
      else if(k === 'key'){ if(!out.key) out.key = v; }
      else if(k === 'capo'){ const n = v.match(/^\d{1,2}$/); if(n && +n[0] <= 9 && !capoSeen){ out.capo = +n[0]; capoSeen = true; } }
      else if(k === 'comment' || k === 'c' || k === 'comment_bold' || k === 'cb' || k === 'comment_italic' || k === 'ci'){ if(v) push('section', v); }
      else if(k === 'start_of_chorus' || k === 'soc') push('section', v || 'Chorus');
      else if(k === 'start_of_verse' || k === 'sov') push('section', v || 'Verse');
      else if(k === 'start_of_bridge' || k === 'sob') push('section', v || 'Bridge');
      continue;                                                  // other directives (end of chorus, capo, tempo...) print nothing
    }
    const line = raw.trimEnd(), t = line.trim();
    if(!t){ push('blank'); continue; }
    if(/^\[[^\]]+\]$/.test(t) && !isChord(t.slice(1, -1))){ push('section', t); continue; }
    if(TAB.test(t)){ push('tab', line); continue; }
    const one = t.replace(/\s+/g, ' ');                        // for the key and capo tests: two \s* in them must not share a long run
    const km = one.match(/^key\s*(?:of)?\s*[:=-]?\s*([A-G](?:#|b|♯|♭)?m?)$/i);
    if(km){ if(!out.key){ out.key = km[1]; lineKey = true; } continue; }        // "Key: Em": the heading says the key (moved, when it is)
    const cm = one.match(CAPO);
    if((cm && +cm[1] <= 9) || NO_CAPO.test(one)){ if(!capoSeen){ out.capo = cm ? +cm[1] : 0; capoSeen = true; } continue; }   // a capo note is not a row
    if(isChordLine(line)){ push('chords', line); continue; }
    if(SECTION.test(t) || /^[A-Za-z][A-Za-z\- ]{1,20}\d?:$/.test(t) && SECTION.test(t.replace(/:$/, ''))){ push('section', t); continue; }
    const two = line.includes('[') ? splitInline(line) : null;
    if(two){ if(two[0].trim()) push('chords', two[0]); if(two[1].trim()) push('words', two[1]); continue; }
    push('words', line);
  }
  /* blank lines at the start and the end, and runs of more than two, say nothing */
  while(rows.length && rows[rows.length - 1].kind === 'blank') rows.pop();
  const kept = rows.slice(Math.max(0, rows.findIndex(r => r.kind !== 'blank')));   // not one shift() a line: slow on thousands
  out.rows = kept.filter((r, i) => !(r.kind === 'blank' && i > 1 && kept[i - 1].kind === 'blank' && kept[i - 2].kind === 'blank'));
  if(!out.key) out.key = firstKey(out.rows);
  else if(lineKey && out.capo > 0) out.key = moveKey(out.key, -out.capo);      // "Key: Bb" with "Capo 3" is the sound: the shapes are in G
  out.key = normKey(out.key);
  return out;
}

/* ---------- keys and transposing ---------- */
const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const norm = r => r.replace('♯', '#').replace('♭', 'b');
export const noteIndex = r => { const n = norm(r); const i = SHARPS.indexOf(n); return i >= 0 ? i : FLATS.indexOf(n) >= 0 ? FLATS.indexOf(n) : ({'Cb':11, 'Fb':4, 'E#':5, 'B#':0})[n] ?? -1; };
/* Keys written with flats (major, then minor): a chord moved into one of these is spelled with flats. F# rather than Gb. */
const FLAT_KEYS = new Set(['F', 'Bb', 'Eb', 'Ab', 'Db', 'Dm', 'Gm', 'Cm', 'Fm', 'Bbm', 'Ebm']);

/* The key a chart is in: "G", "Em". Its first chord when nothing says. */
function firstKey(rows){
  for(const r of rows){
    if(r.kind !== 'chords') continue;
    for(const t of r.text.trim().split(/\s+/)){
      const m = t.length <= MAX_CHORD && bare(t).match(CHORD);
      if(m) return m[1] + (/^m(?!aj)|^min/.test(m[2]) ? 'm' : '');
    }
  }
  return '';
}
function normKey(k){
  const m = String(k || '').trim().match(/^([A-G](?:#|b|♯|♭)?)\s*(m|min|minor)?(?![A-Za-z0-9])/i);
  if(!m) return '';
  const root = m[1][0].toUpperCase() + norm(m[1].slice(1));
  return noteIndex(root) < 0 ? '' : root + (m[2] ? 'm' : '');
}

/* The key `steps` semitones away, spelled the usual way ("Bb", not "A#"; "F#m" and "C#m", not flats). */
export function moveKey(key, steps){
  const k = normKey(key); if(!k) return '';
  if(steps % 12 === 0) return k;                                 // not moved: the chart's own spelling
  const minor = k.endsWith('m'), i = noteIndex(minor ? k.slice(0, -1) : k), j = ((i + steps) % 12 + 12) % 12;
  const sharp = SHARPS[j] + (minor ? 'm' : ''), flat = FLATS[j] + (minor ? 'm' : '');
  if(sharp === flat) return sharp;
  if(FLAT_KEYS.has(flat)) return flat;
  return sharp;                                                  // F#, and the minor keys C#m, F#m, G#m
}
/* Whether chords moved by `steps` from `key` are written with flats. With no key: flats when the first chord lands on one. */
export function useFlats(key, steps){
  const to = moveKey(key, steps);
  if(to) return FLAT_KEYS.has(to) || to.includes('b');
  return false;
}

const moveNote = (r, steps, flats) => { const i = noteIndex(r); return i < 0 ? r : (flats ? FLATS : SHARPS)[((i + steps) % 12 + 12) % 12]; };
export function moveChord(t, steps, flats){
  if(!steps || t.length > MAX_CHORD) return t;
  const pre = t.match(/^[([{|]*/)[0], post = t.slice(pre.length).match(/[)\]},.|]*$/)[0];
  const core = t.slice(pre.length, t.length - post.length), m = core.match(CHORD);
  if(!m) return t;
  return pre + moveNote(m[1], steps, flats) + m[2] + (m[3] ? '/' + moveNote(m[3], steps, flats) : '') + (m[4] || '') + post;
}

/* One chord line moved: each token keeps the column it started at when there is room, else it follows the one before it
   after one space (a chord that got longer pushes the next one along; it never touches it). */
export function moveChordLine(line, steps, flats){
  if(!steps) return line;
  let out = '';
  for(const m of line.matchAll(/\S+/g)){
    const t = isChordToken(m[0]) ? moveChord(m[0], steps, flats) : m[0];
    if(out.length < m.index) out = out.padEnd(m.index);
    else if(out.length) out += ' ';
    out += t;
  }
  return out;
}

export function transposeRows(rows, steps, flats){
  return rows.map(r => r.kind === 'chords' ? {kind:'chords', text:moveChordLine(r.text, steps, flats)} : r);
}

/* ---------- the easiest capo ---------- */
/* How hard one chord shape is: 0 for the open shapes (C D E G A, Am Dm Em), 1 for B7, 2 for F, 3 for any other barre or odd
   chord (flat and sharp roots, other minors, dim, aug). The bass after a slash does not count; not a chord is 0. */
export function shapeCost(chord){
  const c = String(chord), m = c.length <= MAX_CHORD && bare(c).match(CHORD);
  if(!m) return 0;
  const suffix = m[2], i = noteIndex(m[1]);
  if(/dim|aug|°|ø|\+/.test(suffix)) return 3;
  if(/^m(?!aj)|^min/.test(suffix)) return [2, 4, 9].includes(i) ? 0 : 3;
  if([0, 2, 4, 7, 9].includes(i)) return 0;
  if(i === 5) return 2;
  if(i === 11 && suffix === '7') return 1;
  return 3;
}

export const CAPO_MAX = 7;
/* The capo (0 to CAPO_MAX) whose shapes are easiest. `sound` = semitones from the written chords to the pitch that sounds
   (the capo the chart was written for plus any transposing). For each capo the chords are moved by sound - capo; the score is
   0.4 a fret, 2 more past the fifth fret, plus shapeCost of each different chord. The lowest wins; a tie keeps the lower capo.
   -> {capo, shapes: the different chords as played, hard: those with a cost of 2 or more}. */
export function bestCapo(rows, key, sound){
  const toks = [];
  for(const r of rows) if(r.kind === 'chords') for(const t of r.text.trim().split(/\s+/)) if(t && isChordToken(t)) toks.push(t);
  if(!toks.length) return {capo:0, shapes:[], hard:[]};
  const each = [...new Set(toks)];                               // each different chord once: the same shapes, however long the chart
  let best = null;
  for(let c = 0; c <= CAPO_MAX; c++){
    const shift = sound - c, flats = useFlats(key, shift);
    const shapes = [...new Set(each.map(t => bare(moveChord(t, shift, flats))))];
    const score = c * 0.4 + (c > 5 ? 2 : 0) + shapes.reduce((n, s) => n + shapeCost(s), 0);
    if(!best || score < best.score) best = {score, capo:c, shapes};
  }
  return {capo:best.capo, shapes:best.shapes, hard:best.shapes.filter(s => shapeCost(s) >= 2)};
}

/* ---------- a name from the first line ---------- */
/* A whole line that is only a Capo, Key, Tuning or Tempo note: the name line may be under it. */
const NOTE_LINES = [CAPO, NO_CAPO, /^key\s*(?:of)?\s*[:=-]?\s*[A-G](?:#|b)?\s*(?:m|min|minor|maj|major)?$/i,
  /^(?:tuning\s*[:=].*|tuning\s*-?\s*(?:standard|drop\s*[a-g][#b]?|open\s*[a-g][#b]?|dadgad|half[- ]step(?:\s+down)?|(?:[A-G][#b]?\s*){6})|(?:standard|drop\s*[a-g][#b]?|open\s*[a-g][#b]?|dadgad)\s+tuning)\.?$/i,
  /^(?:tempo\s*[:=].*|(?:tempo|bpm)\s*[:=-]?\s*~?\d{2,3}(?:\s*bpm)?|\d{2,3}\s*bpm)$/i];
/* A left side that is, or starts as, such a note ("Capo 2 - G shapes", "Key: Em - slow"), never a song that merely starts with
   the word ("Key Largo"). */
const NOTE_START = [/^(?:no\s+capo|capo(?:$|\s*[:=]|\s*(?:(?:on|at)\s+)?(?:the\s+)?\d|\s+(?:(?:on|at)\s+)?(?:the\s+)?[ivx]{1,4}\b|\s+(?:none|off)$))/i,
  /^key(?:$|\s*[:=]|\s+(?:of\s+)?[A-G](?:#|b)?\s*(?:m|min|minor|maj|major)?$)/i,
  /^tune[ds]?\s+(?:down|up)(?:\s+(?:a\s+)?(?:half|whole|one|1\/2)(?:[- ]?step)?)?\s*:?$/i,   // "Tuned down - half step"
  /^(?:tuning(?:$|\s*[:=]|\s+(?:standard|drop|open|dadgad|half)\b)|(?:standard|drop\s+[a-g][#b]?|open\s+[a-g][#b]?|dadgad|half[- ]step(?:\s+down)?)\s+tuning\b)/i,
  /^(?:(?:tempo|bpm)(?:$|\s*[:=]|\s*~?\d)|\d+\s*bpm\b)/i];
const SECTION_ONLY = new RegExp(`^(?:${SECTION_WORDS}|pre\\s+chorus)(?:\\s*\\d{1,2}|\\s+(?:one|two|three|four|five|six|seven|eight|nine|ten))?(?:\\s*\\(?(?:[x×]\\s?\\d{1,2}|\\d{1,2}\\s?[x×])\\)?)?\\s*:?$`, 'i');
/* A left side that is only a field's label: "Artist - Kettle Hill", "Strumming pattern - D DU", "Words by: - Sam Reed". */
const LABEL_ONLY = /^(?:song|title|artist|band|by|strumming(?:\s+pattern)?|time\s+signature|difficulty|(?:tabbed|transcribed|written|(?:words|music)(?:\s*(?:and|&|\/)\s*(?:words|music))?)\s+by)\s*:?$/i;
/* "Time - 4/4" and "Level - beginner" are labels too, but "Time - Pink Floyd" is a song: the right side tells. */
const LABEL_PAIR = /^(?:time\s*:?\s+[-–—]\s+\d{1,2}\s*\/|level\s*:?\s+[-–—]\s+(?:\d|beginner|novice|easy|intermediate|advanced|hard|expert)\b)/i;
const ADDRESS = /:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|net|org)\b/i;
const DASH = /\s[-–—](?=\s)/g;                                  // a dash with a space on both sides (no lookbehind: iPadOS 16.0)

/* "Lantern Song - Kettle Hill" at the top of a paste -> {song, artist, line}, or null. Only the first line that is not blank,
   a {directive} or a note can be the name, and only with exactly one spaced dash (a dash without spaces is part of a name).
   `line` is that line as readChart() keeps it. */
export function nameFromFirstLine(text){
  for(const line of cleanText(text).split('\n')){
    const t = line.trim();
    if(t.length > 300) return null;                              // no name, and the patterns below are slow on a very long line
    if(!t || DIRECTIVE.test(t) || NOTE_LINES.some(re => re.test(t))) continue;
    const dashes = t.match(DASH);
    if(!dashes || dashes.length !== 1 || t.length > 120 || t.startsWith('[') || ADDRESS.test(t) || TAB.test(t) || SECTION.test(t) || isChordLine(t) || splitInline(t)) return null;
    const [song, artist] = t.split(/\s[-–—]\s/).map(s => s.trim());
    if([song, artist].some(s => !s || !/[\p{L}\p{N}]/u.test(s) || isChordLine(s))) return null;
    if(SECTION_ONLY.test(song) || LABEL_ONLY.test(song) || LABEL_PAIR.test(t) || NOTE_START.some(re => re.test(song))) return null;
    return {song, artist, line};
  }
  return null;
}

/* ---------- a name from what came with the text ---------- */
/* A web page's title, as a browser shares it: "WONDERWALL CHORDS by Oasis @ Ultimate-Guitar.Com", "Wonderwall Chords - Oasis |
   E-Chords". Gives {song, artist}; the site's name and words like "chords" or "tab" are taken off. Nothing is guessed from
   the chart itself. */
export function nameFromTitle(title){
  let t = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000).trim();    // the patterns below are slow on a very long title
  if(!t) return {song:'', artist:''};
  t = t.replace(/\s*[@|]\s*[^@|]*$/, '').replace(/\s+-\s+[^-]*(?:\.com|\.net|\.org|guitar|chords?)\s*$/i, '');
  const KIND = /\s*\b(?:(?:ukulele|uke|guitar|bass|piano)\s+)?(?:chords?|tabs?|tablature|lyrics?)\b\s*|\s*\(ver(?:sion)?\s*\d+\)\s*/ig;
  let song = t, artist = '';
  /* the "by" after "chords" or "tab" first ("Stand By Me Chords by Ben E. King", "Brother Chords by Murder By Death"), else the first "by" */
  const by = t.match(/^(.*?\b(?:chords?|tabs?|tablature|lyrics?)\b(?:\s*\(ver[^)]*\))?)\s+by\s+(.+)$/i) || t.match(/^(.*?)\s+by\s+(.+)$/i);
  if(by){ song = by[1]; artist = by[2]; }
  else{
    const dash = t.lastIndexOf(' - ');
    if(dash > 0){ song = t.slice(0, dash); artist = t.slice(dash + 3); }
  }
  song = song.replace(KIND, ' ').replace(/\s+/g, ' ').trim();
  artist = artist.replace(KIND, ' ').replace(/\s+/g, ' ').trim();
  if(!song && artist){ song = artist; artist = ''; }
  const fix = s => s && s === s.toUpperCase() && /[A-Z]{2}/.test(s) ? s.toLowerCase().replace(/(^|[\s(-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : s;
  return {song:fix(song), artist:fix(artist)};
}

/* What a browser shares alongside a selection: quotes round it and the page's address on the last line are not the chart. */
export function sharedText(text){
  let t = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  const lines = t.split('\n');
  if(lines.length && /^\s*https?:\/\/\S+\s*$/.test(lines[lines.length - 1])) lines.pop();
  t = lines.join('\n').trim();
  const q = t.match(/^["“]([\s\S]*)["”]$/);
  return q ? q[1] : t;
}
export const isOnlyAddress = text => /^\s*https?:\/\/\S+\s*$/.test(String(text ?? ''));
