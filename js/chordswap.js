/* Chord swaps (the Chords panel of the Paste chords / Reformat box, js/chordpanel.js): which chords a chart uses, the plain
   chord a fancy one can be played as, and a chart's chord lines with chosen chords put in place of others. No screen, no
   storage. Chords are read with js/chordtext.js; this file only changes the NAMES, never the key.

   chordsIn(rows) -> the different chord names on the 'chords' rows, in the order they first appear.
   simplifyChord(name) -> the plain major or minor chord ("Cmaj7" -> "C", "Am7" -> "Am", "G/B" -> "G", "Dsus4" -> "D"), or null
   when there is nothing to simplify (already plain) or the chord is one a plain one would not stand in for (dim, aug, a 5 power chord).
   swapRows(rows, map) -> the rows with each chord named in `map` replaced, still over the column it sat at. */
import {isChord, isMinor, chordNames, mapChords} from './chordtext.js';

export function chordsIn(rows){
  const seen = new Set();
  for(const r of rows) if(r.kind === 'chords') for(const c of chordNames(r.text)) seen.add(c);
  return [...seen];
}

export function simplifyChord(name){
  if(String(name).length > 40) return null;
  const m = String(name).replace(/\*+$/, '').match(/^([A-G][#b♯♭]?)(.*?)(?:\/[A-G][#b♯♭]?)?$/);
  if(!m || !isChord(name)) return null;
  const rest = m[2];
  if(/^(?:dim|Dim|DIM|aug|Aug|AUG|°|º|\+)/.test(rest) || /^(?:5(?!\d)|\(?(?:no|omit)3)/.test(rest)) return null;   // these have their own sound: left as they are
  const plain = m[1] + (isMinor(rest) ? 'm' : '');                             // m7b5 and "Cm(maj7)" are minor; maj7, M7, 6, 9, sus and add are major
  return plain === name ? null : plain;
}

export function swapRows(rows, map){
  if(!map || !Object.keys(map).length) return rows;
  return rows.map(r => r.kind === 'chords' ? {kind:'chords', text:mapChords(r.text, c => Object.hasOwn(map, c) ? map[c] : c)} : r);
}
