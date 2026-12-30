/* Chord fixes for text that came off a scan or a printed web page (Reformat). No screen, no storage, no DOM: plain text in,
   plain text out, so the loops can test it in Node.

   What it repairs, before js/chordtext.js readChart() reads the text:
   - junk lines a printed web page carries: the site's name and address ("Ultimate Guitar", "www..."), "Page 1 of 3", "1/3", a
     print date and time ("12/18/26, 3:04 PM"), and the fingering of a chord ("x32010", "x 3 2 0 1 0");
   - chord names a scan read wrongly: "Cc" or "c" for C, "=F" or "|F" for F. Only on a line that is a line of chords once
     repaired, and the chords keep the column they started at, so each is still over the letter it belongs to;
   - a quote mark a scan read in place of an apostrophe ("\"cause" for "'cause"), the line's length unchanged.

   repairChord(token) -> the chord name, or null.
   repairChordLine(line) -> {line, fixed} when the line is a line of chords (once repaired), else null.
   fixChartText(text) -> {text, fixed}; fixed = how many chord names were repaired. isJunkLine(line) -> true for a junk line. */

import {isChord, isChordLine, cleanText, SECTION_WORDS} from './chordtext.js';

/* A name a scan misread: the marks a scan puts in front of or after a letter come off, a capital read as "Cc" or "cc" loses its
   twin, and a lower case letter (a scan's "c" for "C") becomes a capital. Words are never turned into chords: a lower case letter
   with anything after it but a number ("am", "em", "bb") stays as it is. Only a name that passes isChord is given. */
export function repairChord(token){
  const tok = String(token ?? '');
  if(tok.length > 40) return null;                               // never a chord (js/chordtext.js), and the marks below are slow on a long one
  if(isChord(tok)) return tok;                                   // already a chord: never changed
  const t = tok.replace(/^[=~'"`.,:;_\-|!]+/, '').replace(/[=~'"`,:;_|!]+$/, '');
  const m = /^([A-Ga-g])(.*)$/.exec(t);
  if(!m) return null;
  let rest = m[2];
  if(rest && rest[0] !== 'b' && rest[0].toLowerCase() === m[1].toLowerCase()) rest = rest.slice(1);
  if(m[1] !== m[1].toUpperCase() && rest && !/^\d/.test(rest)) return null;
  const cand = m[1].toUpperCase() + rest;
  return isChord(cand) ? cand : null;
}

/* ---------- lines of chords ---------- */
/* A section's name with no colon or bracket ("Tag a") is not taken as a label here: the letters after it may be words. */
const SECTION_WORD = new RegExp(`^(?:${SECTION_WORDS})$`, 'i');
/* "(Am)", "G," : the brackets and marks round a name stay where they are. */
const split = s => { const m = /^(\(*)(.*?)([)*.,]*)$/.exec(s); return {pre:m[1], core:m[2], post:m[3]}; };

/* A line of chords once its misread names are repaired, with each name still starting in the column it started in (a name only
   ever gets shorter, so the spaces after it grow). A line with no chord in it as it stands needs every repaired name to be a short
   one (3 letters at most), so a line of words is never taken for chords. -> {line, fixed} or null. */
export function repairChordLine(line){
  if(typeof line !== 'string' || !line.trim()) return null;
  const toks = [...line.matchAll(/\S+/g)];
  let out = '', strict = 0, fixed = 0, shortOnly = true;
  for(let i = 0; i < toks.length; i++){
    const t = toks[i][0];
    let put = t;
    if(isChordLine(t)) strict++;
    else if(isChordLine(i === 0 ? t + ' G' : 'G ' + t) && !(i === 0 && SECTION_WORD.test(t))) { /* a bar line, a repeat mark, or a label like "Intro:" first */ }
    else{
      if(t.length > 40) return null;                             // never a chord
      const p = split(t), name = p.core && repairChord(p.core);
      if(!name) return null;
      fixed++;
      if(t.length > 3) shortOnly = false;
      put = p.pre + name + p.post;
    }
    out = out.length < toks[i].index ? out.padEnd(toks[i].index) : out.length ? out + ' ' : out;
    out += put;
  }
  if(!(strict > 0 || (fixed > 0 && shortOnly))) return null;
  out = out.trimEnd();
  return isChordLine(out) ? {line:out, fixed} : null;
}

/* ---------- junk lines ---------- */
const JUNK = [
  /ultimate[\s-]?guitar/i, /^https?:\/\//i, /^www\./i, /tabs\.ultimate/i,
  /^page\s*\d+\s*(?:of|\/)\s*\d+$/i, /* a bare "N/M" is a time signature here (4/4); page feet are dropped by js/pdftext.js at a page end only */ /^\d{1,2}\/\d{1,2}\/\d{2,4},?\s+\d{1,2}:\d{2}/,
  /^(?:x|\d)(?:\s*(?:x|\d{1,2})){5}$/i,                          // the fingering of a chord: x32010, x 3 2 0 1 0
];
export const isJunkLine = line => { const t = String(line ?? '').trim(); return !!t && JUNK.some(r => r.test(t)); };

/* ---------- quotes ---------- */
/* A scan reads a leading apostrophe as a double quote ("cause). Only a line with a quote left unmatched is touched, and it keeps
   its length, so chord columns stay put. */
function fixQuotes(line){
  if(((line.match(/"/g) || []).length % 2) === 0) return line;
  return line.replace(/(^|[\s(])"(?=(?:cause|cuz|til|till|em|round|bout|fore|tis|twas|n)\b)/gi, "$1'")
    .replace(/(\win)"(?=[\s,.!?;:)]|$)/g, "$1'");
}

export function fixChartText(text){
  let fixed = 0;
  const out = [];
  for(const raw of cleanText(text).split('\n')){
    if(isJunkLine(raw)) continue;
    const r = repairChordLine(raw);
    if(r){ fixed += r.fixed; out.push(r.line); continue; }
    out.push(fixQuotes(raw));
  }
  return {text:out.join('\n'), fixed};
}
