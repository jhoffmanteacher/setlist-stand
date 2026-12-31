// Song-name parsing: a faithful port of split_name()/tcase()/display() from
// tools/msb_convert.py. Parity is checked by `node tools/names-parity.mjs <file.msb>`.
// Python semantics replicated: str.strip()/split() whitespace set, re `\s` and `\d`
// (Unicode), `.` (anything but \n), `$` (end, or before a final \n), re.I (Unicode
// case folding), str.isupper(), and code-point lengths/slicing.

const ARTIST_FROM_FILE = new Map([
  ['High And Dry - Chords', 'Radiohead'],
  ['What Goes On - Pro', 'The Beatles'],
]);
const SMALL = new Set(['a', 'an', 'and', 'the', 'of', 'in', 'on', 'at', 'to', 'for', 'or', 'by', 'as']);

// Python str.isspace() / re `\s` (str patterns) character set.
const WS = '\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const S = `[${WS}]`;           // Python \s
const D = '\\p{Nd}';           // Python \d
const DOT = '[^\\n]';          // Python . (no DOTALL)
const END = '(?=\\n?$)';       // Python $ (no MULTILINE)
const LEAD_RE = new RegExp(`^${S}+`, 'u');
const SPACE_RE = new RegExp(S, 'u');
const SPLIT_RE = new RegExp(`${S}+`, 'u');

// The end is walked back by hand: Python's `\s+$` as a pattern takes seconds on a long run of spaces inside a name.
const pyStrip = (s) => {
  const t = s.replace(LEAD_RE, '');
  let n = t.length;
  while (n && SPACE_RE.test(t[n - 1])) n--;
  return t.slice(0, n);
};
const pySplit = (s) => s.split(SPLIT_RE).filter((w) => w !== '');
const cpLen = (s) => [...s].length;

const RE_PDF = new RegExp(`\\.pdf$`, 'giu');
// Each of these may start only at the start of the text or right after a character that is not a space (kept as $1 where
// the match is replaced), never in the middle of a run of spaces: same answers as Python's, in time that grows with the length.
const INK = `[^${WS}]`;
const HEAD = `((?:${DOT}*?${INK})??)`;      // the shortest start of the line that a tail can follow
const RE_ONE = new RegExp(`(^|${INK})${S}*\\(1\\)${END}`, 'gu');
const RE_SUFFIX = new RegExp(`(^|${INK})${S}*-${S}*(Chords|Pro|Lyrics - Chords)(${S}*${D}+)?${END}`, 'gu');
const RE_CHORDS = new RegExp(`(^|${INK})${S}+chords${END}`, 'giu');
const RE_VERSION = new RegExp(`^${HEAD}${S}+(OLD|updated|Lyrics|${D}+)${END}`, 'u');
const RE_KEY = new RegExp(`^${HEAD}${S}+(in [A-G](?:${S}+and${S}+[A-G])?)${END}`, 'u');
const RE_DASH_KEY = new RegExp(`^${HEAD}${S}+-${S}+([A-G])${END}`, 'u');

const RE_LOWER = /[\p{Lowercase}\p{Lt}]/u;
const RE_UPPER = /\p{Uppercase}/u;
// Python str.isupper(): at least one cased char, and none lowercase/titlecase.
const pyIsUpper = (w) => RE_UPPER.test(w) && !RE_LOWER.test(w);

function tcase(s) {
  const words = pySplit(s);
  return words.map((w, i) => {
    const lw = w.toLowerCase();
    if (i && i < words.length - 1 && SMALL.has(lw)) return lw;
    if (pyIsUpper(w) && cpLen(w) > 1 && w !== 'OLD') return w;
    const cps = [...w];
    return (cps[0] || '').toUpperCase() + cps.slice(1).join('');
  }).join(' ');
}

export function splitName(raw) {
  let t = pyStrip(String(raw ?? ''));
  t = t.replace(RE_PDF, '');
  let artist = ARTIST_FROM_FILE.get(t) || '';
  t = t.replace(RE_ONE, '$1');
  t = t.split('Dont ').join("Don't ");
  t = t.replace(RE_SUFFIX, (_, before, g1, g2) =>
    before + (g2 ? ' ' + pyStrip(g2) : '') + (g1.startsWith('Lyrics') ? ' Lyrics' : ''));
  t = t.replace(RE_CHORDS, '$1');
  const parts = t.split(' - ').map(pyStrip);
  if (parts.length === 2 && !artist && cpLen(parts[1]) > 2) {
    [artist, t] = parts;
  } else if (parts.length === 2) {
    t = parts[0] + ' - ' + parts[1];
  }
  let version = '';
  let m = RE_VERSION.exec(t);
  if (m) { t = m[1]; version = m[2].toLowerCase(); }
  m = RE_KEY.exec(t);
  if (m) { t = m[1]; version = m[2]; }
  m = RE_DASH_KEY.exec(t);
  if (m) { t = m[1]; version = 'in ' + m[2]; }
  t = tcase(t);
  if (artist === 'Cat Stevens Yusuf Islam') artist = 'Cat Stevens';
  return { song: t, artist, version };
}

export function displayName({ song = '', artist = '', version = '' } = {}) {
  return song + (version ? ` (${version})` : '') + (artist ? ` - ${artist}` : '');
}

/* A song, artist or version name as it is MADE here: at most 200 characters (what share import and chart update files take), cut at
   a whole character (never half of an emoji) with the trailing space dropped. Anything else is returned as it is. */
export const MAX_NAME = 200;
export const cutName = v => typeof v === 'string' && v.length > MAX_NAME ? v.slice(0, /[\uD800-\uDBFF]/.test(v[MAX_NAME - 1]) ? MAX_NAME - 1 : MAX_NAME).trimEnd() : v;

/* The order of songs in the library, the Archived list, search results and the song pickers: A to Z by song name.
   The song name is what is compared (the `song` field, the title for a record with no `song`), with extra spaces taken
   out and NOTHING else dropped: "The" and "A" are words like any other ("The Weight" is under T). Upper and lower case and
   accents do not matter (sensitivity 'base'), numbers sort as numbers ("2 Fast" before "10 Years Gone"). Songs with the
   same name go by artist, then version, then id (so the order never depends on the order they are stored in).
   It is applied when a list is DRAWN; nothing is written to a song and the stored order is left alone. */
export const sortKey = song => String(song ?? '').replace(/\s+/g, ' ').trim();
const COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const text = v => String(v ?? '');
export function compareSongs(a, b) {
  return COLLATOR.compare(sortKey(a.song || a.title), sortKey(b.song || b.title))
    || COLLATOR.compare(text(a.artist), text(b.artist))
    || COLLATOR.compare(text(a.version), text(b.version))
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/* The version of a marked song that a share package adds beside the same chart (js/shareimport.js): "<version>, with marks"
   ("With marks" when it has none), then "... 2", "... 3" until no song of the same name and artist has it. */
export const MARKED_TAIL = /(^|, )with marks( \d+)?$/i;
/* `songs`: every song that holds a name already. Returns {add(song, artist, version), next(song, artist, version)}: next() gives the
   free marked version for a song with that version, add() takes a name. The names are kept in compareSongs order and searched by
   halving, so "taken" means exactly what the library's order calls the same, and thousands of songs of one name stay quick.
   A tail the sender's version already has is replaced, never doubled. Never over MAX_NAME long: the sender's own words are cut. */
export function markedNamer(songs) {
  const of = (song, artist, version) => ({song: String(song || ''), artist: String(artist || ''), version: String(version || ''), id: ''});
  const taken = songs.map(s => of(s.song || s.title, s.artist, s.version)).sort(compareSongs), last = new Map();
  const find = x => {
    let lo = 0, hi = taken.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (compareSongs(taken[mid], x) < 0) lo = mid + 1; else hi = mid; }
    return {at: lo, has: lo < taken.length && compareSongs(taken[lo], x) === 0};
  };
  const add = (song, artist, version) => { const x = of(song, artist, version); taken.splice(find(x).at, 0, x); };
  return {add, next(song, artist, version) {
    const own = String(version || '').replace(/\s+/g, ' ').trim().replace(MARKED_TAIL, '').trim();
    const word = own ? ', with marks' : 'With marks';
    const cut = tail => own.slice(0, MAX_NAME - tail.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
    // Only says where to start counting. From the version as it is cut, less what the comparison does not see (accents, case,
    // zero-width and control characters, zeros in front of a number), so versions that come out the same count on together.
    const key = JSON.stringify([song, artist, cut(word)].map(v => sortKey(v).normalize('NFKD')
      .replace(/[\p{M}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').replace(/\p{Nd}+/gu, d => d.replace(/^0+(?=\p{Nd})/u, '')).toLowerCase()));
    for (let n = last.get(key) || 1; ; n++) {
      const tail = word + (n > 1 ? ' ' + n : '');
      const v = cut(tail) + tail;
      if (!find(of(song, artist, v)).has) { last.set(key, n); return v; }
    }
  }};
}

/* The A to Z strip on the Library (js/azstrip.js) reads the same collator as the sort above, so it can never disagree with the list.
   LETTERS: "#" first (a number or a sign sorts before A), then A to Z. */
export const LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
/* The letter a song is listed under: the first character of its song name, compared like the sort (case and accents ignored:
   "Água" is under A, "ébano" under E). Anything that is not A to Z (a digit, a sign, another alphabet) is "#". */
export function songLetter(s) {
  const c = [...sortKey(s.song || s.title)][0] || '';
  return LETTERS.find(L => L !== '#' && COLLATOR.compare(c, L) === 0) || '#';
}
/* The jump target: the first song of a list (already in compareSongs order) whose song name sorts at or after the letter L. A letter
   with no songs gives the next letter's first song; "#" is the top of the list (a name in another alphabet sorts after Z but is
   labelled "#": the strip's "#" still goes to the top, which is the best a 27-button strip can do). */
export function firstAtOrAfter(list, L) {
  if (L === '#') return list[0] || null;
  return list.find(s => COLLATOR.compare(sortKey(s.song || s.title), L) >= 0) || null;
}

/* The search match used by the Library's search box and by the song pickers ("Add songs", "Share songs", "Add songs to a collection").
   Both sides are folded the same way first, so what is typed need not have the marks of the name: accents off, lower case,
   apostrophes, quotes, full stops and commas gone, brackets and dashes a space, one space between words ("dont" finds "Don’t",
   "mr jones" finds "Mr. Jones", "route 66" finds "Route (66)"). #, &, /, + and other alphabets stay. It is still one plain
   "is it in there", not word by word, over the title, song + version, song, artist and version. Typing that folds to nothing ("(", "-")
   is matched as it is. An empty search matches everything. */
const ACUTE = /\u00b4/g;                                          // taken out first: NFKD turns it into a space and an accent
const MARKS = /\p{M}+/gu;
const GONE = /['"`.,\u02b9-\u02bc\u2018-\u201f\u2032-\u2037\u2039\u203a\u00ab\u00bb]+/g;
const SPACED = /[()[\]{}<>\u2329\u232a\u3008-\u3011\u3014-\u301b\-\u2010-\u2015\u2212\u2e3a\u2e3b\u30a0]/g;
const BLANKS = /\s\s+|[^\S ]/g;                                     // only what is not already one space: far quicker
/* The accents already apart go BEFORE NFKD too: it takes seconds to put a long pile of them in order. Plain ASCII has nothing
   to decompose, which is most names. */
const plain = (v) => /^[\x00-\x7f]*$/.test(v) ? v : v.replace(ACUTE, '').replace(MARKS, '').normalize('NFKD').replace(MARKS, '');
const fold = (v) => plain(v).replace(GONE, '').toLowerCase().replace(SPACED, ' ').replace(BLANKS, ' ').trim();
/* A search runs on every letter typed: each song's side is folded once and kept while the song's words are the same. */
const folded = new WeakMap();
export function songMatches(s, q) {
  const typed = String(q ?? '').trim();
  if (!typed) return true;
  const needle = fold(typed);
  if (!needle) return [s.title, s.song, s.artist, s.version].map(text).join(' ').toLowerCase().includes(typed.toLowerCase());
  const song = text(s.song), version = text(s.version), raw = [text(s.title), `${song} ${version}`, song, text(s.artist), version].join(' ');
  let f = folded.get(s);
  if (!f || f.raw !== raw) folded.set(s, f = { raw, is: fold(raw) });
  return f.is.includes(needle);
}
