/* Chord swaps (the Chords panel of the Paste chords / Reformat box, js/chordpanel.js): which chords a chart uses, the plain
   chord a fancy one can be played as, and a chart's chord lines with chosen chords put in place of others. No screen, no
   storage. Chords are read with js/chordtext.js; this file only changes the NAMES, never the key.

   chordsIn(rows) -> the different chord names on the 'chords' rows, in the order they first appear.
   simplifyChord(name) -> the plain major or minor chord ("Cmaj7" -> "C", "Am7" -> "Am", "G/B" -> "G", "Dsus4" -> "D"), or null
   when there is nothing to simplify (already plain) or the chord is one a plain one would not stand in for (dim, aug, a 5 power chord).
   swapRows(rows, map) -> the rows with each chord named in `map` replaced, still over the column it sat at. */
import {isChord} from './chordtext.js';

/* "(G)" or "G," on a chord line: the brackets and marks are kept round the new name. */
const WRAP = /^([([{|]*)(.*?)([)\]},.|]*)$/;
const parts = t => { const m = t.match(WRAP); return [m[1], m[2], m[3]]; };
const chordCore = t => { if(t.length > 40) return ''; const c = parts(t)[1]; return c && isChord(c) ? c : ''; };   // longer is never a chord

export function chordsIn(rows){
  const seen = new Set();
  for(const r of rows) if(r.kind === 'chords') for(const t of r.text.split(/\s+/)){ const c = chordCore(t); if(c) seen.add(c); }
  return [...seen];
}

export function simplifyChord(name){
  if(String(name).length > 40) return null;
  const m = String(name).replace(/\*+$/, '').match(/^([A-G][#b♯♭]?)(.*?)(?:\/[A-G][#b♯♭]?)?$/);
  if(!m || !isChord(name)) return null;
  const rest = m[2];
  if(/^(?:dim|aug|°|\+)/.test(rest) || /^5(?!\d)/.test(rest)) return null;     // these have their own sound: left as they are
  const minor = /^(?:min|mi|m(?!aj)|-|ø)/.test(rest);                          // m7b5 and "Cm(maj7)" are minor; maj7, M7, 6, 9, sus and add are major
  const plain = m[1] + (minor ? 'm' : '');
  return plain === name ? null : plain;
}

/* The chord line again with the swaps made. A token keeps the column it started at; a longer name pushes the next one right
   with one space (the same rule js/chordtext.js moveChordLine uses when a transposed chord gets longer). */
function swapLine(line, map){
  let out = '';
  for(const m of line.matchAll(/\S+/g)){
    const [pre, core, post] = m[0].length > 40 ? ['', '', ''] : parts(m[0]);
    const t = core && isChord(core) && Object.hasOwn(map, core) ? pre + map[core] + post : m[0];
    if(out.length < m.index) out = out.padEnd(m.index);
    else if(out.length) out += ' ';
    out += t;
  }
  return out;
}

export function swapRows(rows, map){
  if(!map || !Object.keys(map).length) return rows;
  return rows.map(r => r.kind === 'chords' ? {kind:'chords', text:swapLine(r.text, map)} : r);
}
