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
   'words', 'section' ("[Chorus]", "Verse 2:"), 'tab' (guitar tab, never transposed), 'key' (a later "Key:" line naming another
   key: text is the key that SOUNDS from there, shapes the key of the chords written from there) or 'blank'. capo (0 to 9) is the fret
   the chart says it is played at ({capo: 2}, or a line that is only "Capo 2", "Capo on the 5th fret", "No capo"; those
   lines are not rows); the chords are shapes played at that capo. key is the key of the WRITTEN chords (the shapes): a plain
   "Key: Bb" line next to a capo names the key that SOUNDS (chord sites and ChartShark's own heading write it so), so it is moved
   down by the capo; a {key: } directive and the key of the first chord are taken as they are.
   transposeRows(rows, steps, how) moves every chord by `steps` semitones and keeps each chord over the column it sat at; `how`
   says how the moved notes are named: speller(key, steps), or true for flats and false for sharps.
   A line of chords may start with a label ("[Intro]", "Verse 1:"), which is never moved, and may hold chords written together
   ("G-D-Em-C", "|G|D|", "G///"): chordPieces() cuts those, so every reader here sees the same chords. A lone letter after a
   section's name with no colon names the section ("Verse A", "Chorus B2"), guitar tab with muted strings ("B|--X--X--|", "G---3---")
   and a line that is a tuning ("D-A-D-G-A-D") are not chords. A "Key:" line under the first chords does not name the chart's
   key; a list of chords, a tuning or an intro above it is not "the first chords".
   shapeCost(chord) says how hard a chord shape is to play (0 open, 3 a barre or an odd chord) and bestCapo(rows, key, sound)
   tries the capo at 0 to CAPO_MAX and gives the one whose shapes are easiest while the song sounds the same. */

const ROOT = '[A-G](?:#|b|♯|♭)?';
/* No two of these can read the same letters, so a word that is not a chord is refused at once: a run of digits is taken whole
   ((?!\d) after it; "6/9" is "6" then "/9"; "ma" only before a digit, so "Emma" stays a word). In brackets: one alteration or
   more, side by side or after a comma or slash. Text comes from outside, and every pattern here must stay quick on any of it. */
const ALTER = '(?:[#b♯♭+\\-]?\\d{1,2}(?!\\d)|(?:add|Add|ADD)\\d{1,2}(?!\\d)|(?:sus|Sus|SUS)\\d?(?!\\d)|(?:maj|Maj|MAJ)\\d{0,2}(?!\\d)|(?:ma|Ma|M|△|Δ)\\d{1,2}(?!\\d)|(?:no|omit)[35](?!\\d))';
const SUFFIX = '(?:maj|Maj|MAJ|min|Min|MIN|dim|Dim|DIM|aug|Aug|AUG|sus|Sus|SUS|add|Add|ADD|alt|Alt|ALT|dom|Dom|(?:ma|Ma)(?=\\d)|mi|m|M|(?:no|omit)[35](?!\\d)'
  + `|°|º|ø|Ø|△|Δ|\\+|-|/\\d{1,4}(?!\\d)|[#b♯♭]?\\d{1,4}(?!\\d)|\\(${ALTER}(?:[,/]?${ALTER})*\\))*`;
const CHORD = new RegExp(`^(${ROOT})(${SUFFIX})(?:/(${ROOT}))?(\\*{0,2})$`);
const MAX_CHORD = 40;                                            // a longer word is never one chord, so it is not looked at
const MAX_RUN = 400;                                             // chords written together with no space ("|G|G|C|C|...") may run this long
/* Tokens that sit on a chord line without being chords: bar lines, repeat marks, "N.C.", "x2", arrows, dots. */
const DECOR = /^(?:\|+:?|:?\|+|\/+|[-–—]+|\.+|%|\*+|[x×]|[x×]?\d{1,2}[x×]?|[([{]?[x×]\s?\d{1,2}[)\]}]?|\(\d{1,2}[x×]\)|\(?\d{1,2}|times\)?|\(?repeat\)?|N\.?C\.?|\(N\.?C\.?\)|→|-+>|>|\(|\)|\[|\]|,)$/i;
const LABEL = /^(?!(?:key|tuning|capo|tempo|bpm|form|structure|arrangement)\b)[A-Za-z][A-Za-z\-]{1,15}\d?:$/i;   // "Intro:", "Riff:" in front of the chords (never "Key:", "Tuning:" or "Form:")
/* The label of a list of chords, a tuning or an intro: what stands there is not the song yet, so a "Key:" line under it still
   names the chart's key. */
const PREFACE = /^(?:\[\s*(?:chords(?:\s+used)?|tuning|intro)\b[^\[\]]{0,20}\]:?|(?:chords(?:\s+used)?|tuning|intro)(?:\s*\(?(?:[x×]\s?)?\d{1,2}\s?[x×]?\)?)?\s*:)/i;
export const SECTION_WORDS = 'intro|verse|chorus|pre-chorus|prechorus|bridge|outro|interlude|solo|instrumental|coda|tag|refrain|hook|break|ending|riff|turnaround|vamp';
/* A label in front of the chords of one line: "[Verse 1]" (unless what is in the brackets is chords), or a section's name with
   an optional number, repeat mark and colon: "Intro (x2):". */
const BRACKET_LABEL = /^\s*\[([^\[\]]{1,40})\]:?(?=\s|$)/;
const SECTION_LABEL = new RegExp(`^\\s*(?:${SECTION_WORDS}|pre\\s+chorus)(?:\\s*\\d{1,2})?(?:\\s*\\(?(?:[x×]\\s?\\d{1,2}|\\d{1,2}\\s?[x×])\\)?)?(?:\\s*:)?(?=\\s|$)`, 'i');
const NO_CAPO = /^\s*(?:no\s+capo|capo\s*[:=-]?\s*(?:none|no|off))\s*\.?\s*$/i;                 // "No capo", "Capo: none"
const CAPO = /^\s*capo\s*[:=-]?\s*(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?(?:\s+fret)?\s*\.?\s*$/i;   // "Capo 2", "Capo: 3rd fret", "Capo on the 5th fret"
/* "Key: Em", "Key of E", "Key: Bb maj", "Key: F# minor". `m` is minor and `M` major, so the word is looked at by isMinorWord(). */
const KEY_LINE = /^key\s*(?:of)?\s*[:=-]?\s*([A-G](?:#|b|♯|♭)?)(?:\s*(m|min|minor|maj|major))?$/i;
const isMinorWord = w => w === 'm' || /^min/i.test(w || '');
const SECTION = new RegExp(`^(?:${SECTION_WORDS})\\b[^a-z]{0,12}$`, 'i');
const TAB = /^[A-Ga-g]?[#b]?\s*[|:][-0-9hpbrsx/\\|~^().*\s]{6,}$/;      // tried on a trimmed line

export const isChord = t => t.length <= MAX_CHORD && CHORD.test(t);
/* Whether a chord's suffix makes it minor: "m7", "-7", "min", "ø", "madd9" and "mMaj7" are; "maj7", "M7" and "ma7" are not. */
export const isMinor = suffix => /^(?:Min|MIN|m(?!aj|a\d)|-(?!-)|ø|Ø)/.test(suffix);   // "G---" holds the chord, it is not minor
/* Diminished and half-diminished: these are named from the note below ("C#dim" in C, not "Dbdim"). */
const isDim = suffix => /dim|°|º|ø/i.test(suffix) || (isMinor(suffix) && /7\(?[b-]5/.test(suffix));

/* One token as [marks before, chord, marks after], or null when it is no chord: "(C(add9))," -> "(", "C(add9)", "),". The whole
   token first, so a chord that ends in a bracket keeps it; else the brackets and marks come off one at a time. */
export function splitChord(t){
  if(t.length > MAX_CHORD) return null;
  if(CHORD.test(t)) return ['', t, ''];
  let open = 0; while(open < t.length && '([{|'.includes(t[open])) open++;
  let close = t.length; while(close > open && ')]},.|'.includes(t[close - 1])) close--;
  for(let a = 0; a <= open; a++) for(let b = t.length; b >= close && b > a; b--){
    const core = t.slice(a, b);
    if(CHORD.test(core)) return [t.slice(0, a), core, t.slice(b)];
  }
  return null;
}

/* Guitar tab and tunings hold chord letters and must never be moved. One string of tab starts with its name, a bar line and a
   dash ("E|---------|"; a word processor turns two into a long one). Open strings written together are a tuning only when they are one of the usual ones: "G-D-C-G-D-G"
   is a riff. A string with no bar line is its name, dashes and a fret ("G---3---"). REPEAT: "x2" and "2x" are marks, any other
   digits and x between dashes are frets and muted strings. */
const TAB_STRING = /^[A-Ga-g][#b]?(?:[|:]+[-–—]|[-–—]{2,}\d)/;
const TUNING = /^\(?((?:[A-G][#b]?[-–—,\/]){5}[A-G][#b]?)\)?[.,]?$/;
const TUNINGS = new Set(['EADGBE', 'DADGAD', 'DADGBE', 'DGDGBD', 'DADF#AD', 'EBEG#BE', 'EAEAC#E', 'CGCGCE', 'EbAbDbGbBbEb']);
const isTuning = t => { const m = TUNING.exec(t); return !!m && TUNINGS.has(m[1].replace(/[-–—,\/]/g, '')); };
/* A line that is only a tuning, with or without "Tuning:". Trimmed and short first: the pattern is slow on a long run of spaces. */
const isTuningLine = line => { const t = line.trim(); return t.length <= MAX_CHORD && isTuning(t.replace(/^tuning\s*[:=-]?\s*/i, '')); };
const FRETS = /^[\dxX×]+$/, REPEAT = /^(?:[x×]\d{1,2}|\d{1,2}[x×])$/i, A_DASH = /^[-–—]$/;

/* What can glue chords into one token: bar lines (with repeat dots), dashes, arrows, "~", commas in front of a chord (not the
   one in "C7,9" or "7(b9,#11)"), slashes (two or more, or one at the end; "G/B" stays one chord) and a repeat mark at the end
   ("C(x2)"). Three names or more with single slashes ("G/D/Em/C") are cut in chordPieces. */
const GLUE = /(:*\|[|:]*|->|-|–|—|→|,(?=\(?[A-G])|~|\/{2,}|\/$|\(?[x×]\d{1,2}\)?$|\(\d{1,2}[x×]\)$)/;
/* The pieces of one token of a chord line, in order: [{text, chord}], which put together are the token. null when it holds no
   chord or holds something that is neither a chord nor a mark. A token that is a chord as it stands is one piece. */
export function chordPieces(t){
  if(t.length > MAX_RUN || TAB_STRING.test(t)) return null;
  if(splitChord(t)) return [{text:t, chord:true}];
  const cut = t.split(GLUE);                                     // the glue is at the odd places
  const out = [];
  let chords = 0;
  for(let i = 0; i < cut.length; i += 2){
    let p = cut[i];
    while(cut[i + 1] === '-' && /^\d/.test(cut[i + 2]) && splitChord(`${p}-${cut[i + 2]}`)){ p += '-' + cut[i + 2]; i += 2; }   // "D-7" stays D minor 7
    if(p){
      const chord = !!splitChord(p), names = chord ? [] : p.split('/');
      if(names.length > 2 && names.every(n => splitChord(n))){    // "G/D/Em/C"
        for(const [n, text] of names.entries()){
          if(n) out.push({text:'/', chord:false});
          out.push({text, chord:true});
          chords++;
        }
      } else {
        /* a bare number or x between dashes is guitar tab ("|--3--X--|"), not chords */
        if(!chord && (!DECOR.test(p) || (FRETS.test(p) && !REPEAT.test(p) && (A_DASH.test(cut[i - 1]) || A_DASH.test(cut[i + 1]))))) return null;
        out.push({text:p, chord});
        if(chord) chords++;
      }
    }
    if(cut[i + 1]) out.push({text:cut[i + 1], chord:false});
  }
  /* a very long run with one chord is a string of tab ("E-----...----|"), not chords */
  return chords > (t.length > MAX_CHORD ? 1 : 0) ? out : null;
}

/* How many characters at the start of a line are its label (0: none; a tuning line is all label). A section's name with no
   colon or bracket is a label only in front of two chords, or of one that is more than a letter and a small number: "Verse A",
   "Chorus (B)" and "Verse A1" name the section, "Intro Em7" plays. */
function labelEnd(line){
  if(isTuningLine(line)) return line.length;
  const b = line.match(BRACKET_LABEL);
  if(b && !onlyChords(b[1])) return b[0].length;                // "[G D]" is chords, "[Verse A]" a label
  const s = line.match(SECTION_LABEL);
  if(!s) return 0;
  const end = s[0].length;
  if(s[0].endsWith(':')) return end;
  const names = [];
  for(const m of line.slice(end).matchAll(/\S+/g)){
    for(const p of chordPieces(m[0]) || []) if(p.chord) names.push(splitChord(p.text)[1]);
    if(names.length > 1) return end;
  }
  return names.length && !/^[A-G][1-4]?$/.test(names[0]) ? end : 0;
}

/* The chord names on one chord line, in order: no label, brackets or marks. */
export function chordNames(line){
  const out = [], from = labelEnd(line);
  for(const m of line.matchAll(/\S+/g)){
    if(m.index < from) continue;
    for(const p of chordPieces(m[0]) || []) if(p.chord) out.push(splitChord(p.text)[1]);
  }
  return out;
}

/* A chord line with every chord name given to `change`. Each token keeps the column it started at when there is room, else it
   follows the one before it after one space (a chord that got longer pushes the next one along; it never touches it). */
export function mapChords(line, change){
  const from = labelEnd(line);
  let out = '';
  for(const m of line.matchAll(/\S+/g)){
    const pieces = m.index >= from && chordPieces(m[0]);
    const t = !pieces ? m[0] : pieces.map(p => {
      if(!p.chord) return p.text;
      const [pre, core, post] = splitChord(p.text);
      return pre + change(core) + post;
    }).join('');
    if(out.length < m.index) out = out.padEnd(m.index);
    else if(out.length) out += ' ';
    out += t;
  }
  return out;
}

/* At least one chord, and nothing else but bar lines and repeat marks (and one label like "Riff:" first). */
function onlyChords(text){
  const toks = text.trim().split(/\s+/).filter(Boolean);
  let chords = 0;
  for(let i = 0; i < toks.length; i++){
    const t = toks[i];
    if(chordPieces(t)) chords++;
    else if(DECOR.test(t)) continue;
    else if(i === 0 && LABEL.test(t)) continue;
    else return false;
  }
  return chords > 0;
}
/* A line of chords, with or without a label in front. */
export const isChordLine = line => onlyChords(line.slice(labelEnd(line)));

/* Lines that hold letters like chords and are never said: a tuning, the form of the song, a string of tab ("E |--X--|"). */
const NEVER_SAID = /^\s*(?:tuning\b|(?:form|structure|arrangement)\s*:|[A-G][#b]?\s+\|[|:]*-)/i;
/* A words line that looks like chords with something else on it, so a move of the key leaves it behind: two chords or more, or
   one that is at least half the line. A chord the app cannot read counts ("Cmaj13x9"). "A" and "Am" alone are words, and so is
   one lone letter that is not first on the line ("Part B", "Drop D"). Tab and tunings are never moved, so they are not said. */
const UNKNOWN = /^[A-G][#b]?[^\s\d]{0,6}\d.{0,12}$/;
export function looksLikeChords(line){
  if(NEVER_SAID.test(line)) return false;
  const toks = line.trim().split(/\s+/), hits = [];
  let first = false;                                             // the first thing on the line is a chord
  for(const [i, t] of toks.entries()){
    if(t.length > MAX_RUN || TAB_STRING.test(t) || isTuning(t)) continue;
    const pieces = chordPieces(t);
    if(pieces){ for(const p of pieces) if(p.chord){ hits.push(splitChord(p.text)[1]); first ||= i === 0; } }
    else if(UNKNOWN.test(t.replace(/^[([{|]+/, ''))) hits.push(t);
  }
  if(!hits.some(h => h !== 'A' && h !== 'Am')) return new Set(hits).size > 1;
  if(hits.length === 1 && !first && /^[A-G]$/.test(hits[0])) return false;
  if(hits.length === 1 && toks.length > 1 && /^[A-G](?:[1-4]|8|10|12)$/.test(hits[0])) return false;   // "Part B1", "A4 paper": a name
  return hits.length > 1 || toks.length <= 2;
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
  let capoSeen = false, named = null, chorded = false;           // the first capo found wins; named: the key said above the chords
  let preface = false;                                           // under "Intro:", "Chords:" or "Tuning:" alone on its line
  /* the PDF's letters have no triangle, so a triangle chord is written out ("CΔ7" -> "Cmaj7", "CΔ" -> "Cmaj7") */
  const plain = t => /[△Δ]/.test(t) ? mapChords(t, c => c.replace(/[△Δ](?=\d)/, 'maj').replace(/[△Δ]/, 'maj7')) : t;
  const rows = out.rows, push = (kind, t = '') => {
    if(kind !== 'blank'){
      const line = t.trim(), label = line.match(PREFACE);
      if(kind !== 'chords') preface = !!label && label[0].length === line.length;   // other words, a section or tab end it
      else if(!label){                                           // "Intro: Am F" itself is not the song either
        preface &&= !labelEnd(t) && !LABEL.test(line.split(/\s/, 1)[0]);    // "Verse: C G" is the song
        chorded ||= !preface;
      } else preface = false;
    }
    rows.push({kind, text:kind === 'chords' ? plain(t) : t});
  };
  /* The first key above the chords is the chart's; any other is kept in its place (dropped below when it says the key that is
     on already). `sounds`: a plain "Key:" line names the key that sounds, a {key: } directive the key of the shapes. */
  const sayKey = (v, sounds) => {
    const key = normKey(v);
    if(!key) return;
    if(!named && !chorded) named = {key, sounds}; else rows.push({kind:'key', key, sounds});
  };
  const sayCapo = (n, line) => {                                 // a second capo that says another fret stays as words
    if(!capoSeen){ out.capo = n; capoSeen = true; }
    else if(n !== out.capo) push('words', line);
  };
  for(const raw of cleanText(text).split('\n')){
    const d = raw.trim().match(DIRECTIVE);
    if(d){
      const k = d[1].toLowerCase(), v = (d[2] || '').trim();
      if(k === 'title' || k === 't'){ if(!out.title) out.title = v.slice(0, MAX_HEAD); }
      else if(k === 'artist' || k === 'subtitle' || k === 'st'){ if(!out.artist) out.artist = v.slice(0, MAX_HEAD); }
      else if(k === 'key') sayKey(v, false);
      else if(k === 'capo'){ const n = v.match(/^\d{1,2}$/); if(n && +n[0] <= 9) sayCapo(+n[0], 'Capo ' + +n[0]); }
      else if(k === 'chorus') push('section', v || 'Chorus');    // "sing the chorus again"
      else if(k === 'comment' || k === 'c' || k === 'comment_bold' || k === 'cb' || k === 'comment_italic' || k === 'ci'){ if(v) push('section', v); }
      else if(k === 'start_of_chorus' || k === 'soc') push('section', v || 'Chorus');
      else if(k === 'start_of_verse' || k === 'sov') push('section', v || 'Verse');
      else if(k === 'start_of_bridge' || k === 'sob') push('section', v || 'Bridge');
      continue;                                                  // other directives (end of chorus, capo, tempo...) print nothing
    }
    const line = raw.trimEnd(), t = line.trim();
    if(!t){ push('blank'); continue; }
    /* "[Chorus]" is a section; "[G D Em C]" and "[G-D-Em-C]" are chords (a tuning in brackets is not) */
    if(/^\[[^\]]+\]$/.test(t) && (!isChordLine(t) || isTuningLine(t.slice(1, -1).trim().replace(/\s+/g, '-')))){ push('section', t); continue; }
    if(TAB.test(t)){ push('tab', line); continue; }
    const one = t.replace(/\s+/g, ' ');                        // for the key and capo tests: two \s* in them must not share a long run
    const km = one.match(KEY_LINE);
    if(km){ sayKey(km[1] + (isMinorWord(km[2]) ? 'm' : ''), true); continue; }   // "Key: Em": the heading says the key (moved, when it is)
    const cm = one.match(CAPO);
    if((cm && +cm[1] <= 9) || NO_CAPO.test(one)){ sayCapo(cm ? +cm[1] : 0, line); continue; }   // the capo note is not a row
    if(isChordLine(line)){ push('chords', line); continue; }
    if(SECTION.test(t) || /^[A-Za-z][A-Za-z\- ]{1,20}\d?:$/.test(t) && SECTION.test(t.replace(/:$/, ''))){ push('section', t); continue; }
    const two = line.includes('[') ? splitInline(line) : null;
    if(two){ if(two[1].trim()) preface = false; if(two[0].trim()) push('chords', two[0]); if(two[1].trim()) push('words', two[1]); continue; }
    push('words', line);
  }
  /* "Key: Bb" with "Capo 3" is the sound: the shapes are in G. Compared only now, when the capo is known. */
  const sounding = k => k.sounds ? k.key : moveKey(k.key, out.capo), shapes = k => k.sounds ? moveKey(k.key, -out.capo) : k.key;
  const same = k => `${noteIndex(k.replace(/m$/, ''))}${k.endsWith('m') ? 'm' : ''}`;   // "A#" and "Bb" are one key
  let now = same(sounding(named || {key:firstKey(rows), sounds:false}));   // no key on top: the one the first chord gives
  const said = rows.flatMap(r => {
    if(r.kind !== 'key') return [r];
    const to = sounding(r), was = now;
    now = same(to);
    return now === was ? [] : [{kind:'key', text:to, shapes:shapes(r)}];
  });
  /* blank lines at the start and the end, and runs of more than two, say nothing */
  while(said.length && said[said.length - 1].kind === 'blank') said.pop();
  const kept = said.slice(Math.max(0, said.findIndex(r => r.kind !== 'blank')));   // not one shift() a line: slow on thousands
  out.rows = kept.filter((r, i) => !(r.kind === 'blank' && i > 1 && kept[i - 1].kind === 'blank' && kept[i - 2].kind === 'blank'));
  out.key = normKey(named ? shapes(named) : firstKey(out.rows));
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
    const first = chordNames(r.text)[0];
    if(first){ const m = first.match(CHORD); return m[1] + (isMinor(m[2]) ? 'm' : ''); }
  }
  return '';
}
function normKey(k){
  const m = String(k || '').trim().match(/^([A-G](?:#|b|♯|♭)?)\s*(m|min|minor|maj|major)?(?![A-Za-z0-9])/i);
  if(!m) return '';
  const root = m[1][0].toUpperCase() + norm(m[1].slice(1));
  return noteIndex(root) < 0 ? '' : root + (isMinorWord(m[2]) ? 'm' : '');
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

/* ---------- the names of moved notes ---------- */
const LETTERS = 'CDEFGAB', NATURAL = [0, 2, 4, 5, 7, 9, 11];
/* Semitones above a note -> letters above it: 1 #1 2 b3 3 4 #4 5 b6 6 b7 7. A diminished chord takes the raised name. */
const DEGREE = [0, 0, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6], RAISED = {1:0, 3:1, 6:3, 8:4, 10:5};
/* The note `pc` written `up` letters above the note `from`. A double sharp or flat, E#, B#, Fb and Cb become the plain name. */
function spell(from, pc, up){
  const at = (LETTERS.indexOf(from[0]) + up) % 7, off = (pc - NATURAL[at] + 18) % 12 - 6;
  const name = Math.abs(off) > 1 ? '' : LETTERS[at] + (off > 0 ? '#' : off < 0 ? 'b' : '');
  return !name || /^(?:E#|B#|Fb|Cb)$/.test(name) ? (off < 0 ? FLATS : SHARPS)[pc] : name;
}
/* How to name the chord roots of a chart in `key` moved by `steps`: by their place in the new key (D to C gives Bb, not A#).
   With no key: sharps. */
export function speller(key, steps){
  const to = moveKey(key, steps);
  if(!to) return useFlats(key, steps);
  const minor = to.endsWith('m'), tonic = minor ? to.slice(0, -1) : to;
  return (pc, suffix) => {
    const n = (pc - noteIndex(tonic) + 12) % 12;
    return spell(tonic, pc, isDim(suffix) && n in RAISED ? RAISED[n] : n === 1 && minor ? 1 : DEGREE[n]);
  };
}

/* One chord (brackets and marks round it stay) moved by `steps` semitones. `how`: a speller(), or true for flats. A bass note
   after a slash is named from its own chord's root (E/G#, C/Bb). No move: the chart's own spelling. */
export function moveChord(t, steps, how){
  if(!(steps % 12)) return t;
  const parts = splitChord(t);
  if(!parts) return t;
  const [pre, core, post] = parts, m = core.match(CHORD), by = typeof how === 'function';
  const at = r => ((noteIndex(r) + steps) % 12 + 12) % 12, plain = pc => (how ? FLATS : SHARPS)[pc];
  const root = by ? how(at(m[1]), m[2]) : plain(at(m[1]));
  let bass = '';
  if(m[3]){
    const pc = at(m[3]), n = (pc - noteIndex(root) + 12) % 12;
    bass = '/' + (by ? spell(root, pc, n === 1 && isMinor(m[2]) ? 1 : DEGREE[n]) : plain(pc));
  }
  return pre + root + m[2] + bass + (m[4] || '') + post;
}

export function moveChordLine(line, steps, how){
  return steps % 12 ? mapChords(line, c => moveChord(c, steps, how)) : line;
}

export function transposeRows(rows, steps, how){
  return rows.map(r => {
    if(r.kind === 'key' && typeof how === 'function') how = speller(r.shapes, steps);   // after a key change the new key names the chords
    return r.kind === 'chords' ? {kind:'chords', text:moveChordLine(r.text, steps, how)} : r;
  });
}

/* ---------- the easiest capo ---------- */
/* How hard one chord shape is: 0 for the open shapes (C D E G A, Am Dm Em), 1 for B7, 2 for F, 3 for any other barre or odd
   chord (flat and sharp roots, other minors, dim, aug). The bass after a slash does not count; not a chord is 0. */
export function shapeCost(chord){
  const parts = splitChord(String(chord));
  if(!parts) return 0;
  const m = parts[1].match(CHORD), suffix = m[2], i = noteIndex(m[1]);
  if(/dim|aug|°|º|ø|\+/i.test(suffix)) return 3;
  if(isMinor(suffix)) return [2, 4, 9].includes(i) ? 0 : 3;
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
  const each = [...new Set(rows.flatMap(r => r.kind === 'chords' ? chordNames(r.text) : []))];   // each different chord once, however long the chart
  if(!each.length) return {capo:0, shapes:[], hard:[]};
  let best = null;
  for(let c = 0; c <= CAPO_MAX; c++){
    const shift = sound - c, how = speller(key, shift);
    const shapes = [...new Set(each.map(t => moveChord(t, shift, how)))];
    const score = c * 0.4 + (c > 5 ? 2 : 0) + shapes.reduce((n, s) => n + shapeCost(s), 0);
    if(!best || score < best.score) best = {score, capo:c, shapes};
  }
  return {capo:best.capo, shapes:best.shapes, hard:best.shapes.filter(s => shapeCost(s) >= 2)};
}

/* ---------- a name from the first line ---------- */
/* A whole line that is only a Capo, Key, Tuning or Tempo note: the name line may be under it. */
const NOTE_LINES = [CAPO, NO_CAPO, KEY_LINE,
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
export function nameFromTitle(title, loneBy = true){
  let t = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000).trim();    // the patterns below are slow on a very long title
  if(!t) return {song:'', artist:''};
  t = t.replace(/\s*[@|]\s*[^@|]*$/, '').replace(/\s+-\s+[^-]*(?:\.com|\.net|\.org|guitar|chords?)\s*$/i, '');
  const KIND = /\s*\b(?:(?:ukulele|uke|guitar|bass|piano)\s+)?(?:chords?|tabs?|tablature|lyrics?)\b\s*|\s*\(ver(?:sion)?\s*\d+\)\s*/ig;
  let song = t, artist = '';
  /* the "by" after "chords" or "tab" first ("Stand By Me Chords by Ben E. King", "Brother Chords by Murder By Death"), then a
     " - ", and only then a "by" on its own, in lower case: "Stand By Me" is one name. */
  const dash = t.lastIndexOf(' - ');
  const by = t.match(/^(.*?\b(?:chords?|tabs?|tablature|lyrics?)\b(?:\s*\(ver[^)]*\))?)\s+by\s+(.+)$/i) || (dash < 1 && loneBy ? t.match(/^(.*?)\s+by\s+(.+)$/) : null);
  if(by){ song = by[1]; artist = by[2]; }
  else if(dash > 0){ song = t.slice(0, dash); artist = t.slice(dash + 3); }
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
