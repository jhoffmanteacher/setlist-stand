/*
 * Paste chords and Share to ChartShark.
 *
 * What is closed here:
 * - spellings, brackets, labels, chords written together, the "not moved" message, the names of moved notes, Key lines, key
 *   changes and names from titles (pastechords 6 to 9), in Node against tables written BY HAND, then through the screen with
 *   the STORED PDF read back (pastechords 10);
 * - the chord reader and transposer (js/chordtext.js), in Node, against a table written BY HAND: which lines are chords,
 *   what a chord becomes a number of semitones away, the key names, the song and artist taken from a page title, the capo
 *   a chart says, how hard each chord shape is, and the easiest capo (every capo scored by hand);
 * - Paste chords through the real screen: text typed in, the key moved up two, Add; the PDF that was STORED is read back
 *   with pdf.js and must hold the hand-written transposed chart, line by line, as one write (songs and files only). The
 *   same paste again gives the same bytes, so the duplicate question comes up and Skip writes nothing; Cancel and Escape
 *   write nothing; a reload keeps the song;
 * - Share target: what Android sends (a multipart POST to share-target) goes through the real service worker, which keeps
 *   it in its inbox and opens ./?shared=1; the app then shows shared text in the Paste chords box with the page title as
 *   the name, adds a shared PDF byte for byte through Add PDFs, explains a bare web address, empties the inbox and takes
 *   ?shared off the address. The inbox is never served to a fetch.
 */
import {assert, sleep, idbAll, fileHashes, sha256, snapshot, diff, PDFDocument, JSZip, ROOT} from './harness.mjs';
import {openShareMenu, throwAway} from './harness.mjs';
import {songAct} from './songrow.mjs';
import path from 'node:path';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

const C = await import(pathToFileURL(path.join(ROOT, 'js', 'chordtext.js')).href);
/* The modules of the app under test (--root, and plant-faults' scratch copy), not always the ones beside this file. */
const from = async root => ({C: await import(pathToFileURL(path.join(root, 'js', 'chordtext.js')).href), SW: await import(pathToFileURL(path.join(root, 'js', 'chordswap.js')).href)});

/* ---------- the table, written by hand ---------- */
const CHORD_LINES = [
  ['G  D  Em  C', true], ['Em7            G', true], ['| C  G/B | Am  F | x2', true], ['Intro: Bb  F/A  Gm7', true],
  ['(Am)  Dsus4  A7sus4  N.C.', true], ['C#m7b5  F#7(b9)  Bbmaj7  Ebadd9  Gsus2', true],
  ['A man walks down the street', false], ['Today is gonna be the day', false], ['A', true], ['Am I wrong', false],
  ['[Chorus]', false], ['e|---3---2---0---|', false], ['', false],
  ['C6/9  G*  D', true], ['G  D  Em  C  (repeat)', true], ['Em7 G Dsus4 A7sus4 ×2', true], ['G D Em C  x 2', true], ['| G . . . | C . . . |', true],
  ['|G   |D   |Em  |C   |', true], ['Cmi7 F7  C7/9', true], ['To be or not', false], ['I was a fool', false], ['Go Do it', false], ['Key: Em', false], ['Tuning: E A D G B E', false],
];
const MOVES = [
  ['G', 2, false, 'A'], ['Em7', 2, false, 'F#m7'], ['G/B', 2, false, 'A/C#'], ['Bb', 2, false, 'C'], ['F#m', -2, false, 'Em'],
  ['C', 1, true, 'Db'], ['C', 1, false, 'C#'], ['Dsus4', 5, false, 'Gsus4'], ['A7sus4', 5, false, 'D7sus4'], ['(Am)', 3, false, '(Cm)'],
  ['Ebmaj7', -1, false, 'Dmaj7'], ['C', 5, true, 'F'], ['G', 3, true, 'Bb'], ['C6/9', 2, false, 'D6/9'], ['G*', 2, false, 'A*'], ['B', 1, false, 'C'], ['Cadd9', 0, true, 'Cadd9'],
];
const KEYS = [['F#', 0, 'F#'], ['F#', 5, 'B'], ['C#', 0, 'C#'], ['C#', -1, 'C'], ['G', 2, 'A'], ['G', -6, 'Db'], ['Em', 2, 'F#m'], ['Em', 1, 'Fm'], ['C', 3, 'Eb'], ['D', 4, 'F#'], ['Am', -2, 'Gm'], ['F', 1, 'F#']];
const TITLES = [
  ['WONDERWALL CHORDS by Oasis @ Ultimate-Guitar.Com', 'Wonderwall', 'Oasis'],
  ['Hallelujah (ver 2) Chords by Leonard Cohen @ Ultimate-Guitar.Com', 'Hallelujah', 'Leonard Cohen'],
  ['Wonderwall Chords - Oasis | E-Chords', 'Wonderwall', 'Oasis'],
  ['Free Fallin’ ukulele chords by Tom Petty', 'Free Fallin’', 'Tom Petty'],
  ['STAND BY ME CHORDS by Ben E. King @ Ultimate-Guitar.Com', 'Stand By Me', 'Ben E. King'],
  ['BROTHER CHORDS by Murder By Death @ Ultimate-Guitar.Com', 'Brother', 'Murder By Death'],
  ['', '', ''],
];

function unitLoop(){
  const bad = [];
  for(const [l, want] of CHORD_LINES) if(C.isChordLine(l) !== want) bad.push(`chord line? ${JSON.stringify(l)} -> ${!want}`);
  for(const [ch, n, flats, want] of MOVES){ const got = C.moveChord(ch, n, flats); if(got !== want) bad.push(`${ch} ${n} -> ${got}, not ${want}`); }
  for(const [k, n, want] of KEYS){ const got = C.moveKey(k, n); if(got !== want) bad.push(`key ${k} ${n} -> ${got}, not ${want}`); }
  for(const [t, song, artist] of TITLES){ const got = C.nameFromTitle(t); if(got.song !== song || got.artist !== artist) bad.push(`title ${t} -> ${JSON.stringify(got)}`); }
  /* columns: a chord that grows pushes the next one along, a chord that shrinks keeps its column */
  const col = [['G              D', 2, 'A              E'], ['G/B D', 2, 'A/C# E'], ['F#m   A', -2, 'Em    G']];
  for(const [l, n, want] of col){ const got = C.moveChordLine(l, n, false); if(got !== want) bad.push(`line ${JSON.stringify(l)} ${n} -> ${JSON.stringify(got)}`); }
  /* ChordPro and Ultimate Guitar markup */
  const cp = C.readChart('{title: Wonderwall}\n{artist: Oasis}\n{key: Em}\n{soc}\n[G]Today is [D]gonna be\n{eoc}');
  if(cp.title !== 'Wonderwall' || cp.artist !== 'Oasis' || cp.key !== 'Em') bad.push('ChordPro heading: ' + JSON.stringify(cp));
  const cpRows = cp.rows.map(r => r.kind + ':' + r.text);
  const cpWant = ['section:Chorus', 'chords:G        D', 'words:Today is gonna be'];
  if(JSON.stringify(cpRows) !== JSON.stringify(cpWant)) bad.push('ChordPro rows: ' + JSON.stringify(cpRows));
  const ug = C.readChart('[Verse]\n[ch]G[/ch]       [ch]D[/ch]\nToday is gonna\n[tab]e|--0--|[/tab]');
  const ugRows = ug.rows.map(r => r.kind + ':' + r.text);
  if(JSON.stringify(ugRows) !== JSON.stringify(['section:[Verse]', 'chords:G       D', 'words:Today is gonna', 'tab:e|--0--|'])) bad.push('UG markup rows: ' + JSON.stringify(ugRows));
  /* a sharp key keeps its sharp */
  if(C.readChart('F#  B  C#  D#m').key !== 'F#' || C.readChart('{key: C#}\nC#').key !== 'C#') bad.push('a sharp key lost its sharp');
  /* a flat key with no "b" in its name still spells with flats; a Key: line sets the key and is not a chord line */
  if(!C.useFlats('C', 5) || !C.useFlats('Am', 5)) bad.push('F and Dm do not spell with flats');
  const kt = C.readChart('Key: Em\nTuning: E A D G B E\nG  D');
  if(kt.key !== 'Em' || JSON.stringify(kt.rows.map(r => r.kind)) !== '["words","chords"]') bad.push('Key and Tuning lines: ' + JSON.stringify(kt));
  /* what the iPad Shortcut in docs/SHARE-AND-PASTE.md copies: a {title:} line with the page's title, then the chords */
  const sc = C.readChart('{title: WONDERWALL CHORDS by Oasis @ Ultimate-Guitar.Com}\nEm7  G\nToday is');
  const scName = C.nameFromTitle(sc.title);
  if(scName.song !== 'Wonderwall' || scName.artist !== 'Oasis' || sc.rows.length !== 2) bad.push('the Shortcut\'s text: ' + JSON.stringify({scName, rows: sc.rows}));
  /* the chords Shortcut's script: the app's Copy script (js/importhelp.js) and docs/SHARE-AND-PASTE.md hold the same text */
  const src = fs.readFileSync(path.join(ROOT, 'js', 'importhelp.js'), 'utf8').match(/CHORDS_SCRIPT = `([\s\S]*?)`;/);
  const script = src && src[1].replace(/\\\\n/g, '\\n');
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'SHARE-AND-PASTE.md'), 'utf8').replace(/\n   /g, '\n');
  if(!script || !doc.includes(script)) bad.push('docs/SHARE-AND-PASTE.md does not hold the Copy script of js/importhelp.js word for word');
  /* what a browser shares with a selection */
  if(C.sharedText('“G  D\nHello”\nhttps://example.com/x') !== 'G  D\nHello') bad.push('sharedText: ' + JSON.stringify(C.sharedText('“G  D\nHello”\nhttps://example.com/x')));
  /* a capo note is read and is not a row; a lyric that only mentions a capo stays words */
  const CAPOS = [['Capo 2\nG  D', 2, ['chords']], ['{capo: 4}\nG', 4, ['chords']], ['Capo: 3rd fret\nG', 3, ['chords']], ['Capo on the 5th fret\nG', 5, ['chords']],
    ['No capo\nG', 0, ['chords']], ['I left my capo at home', 0, ['words']]];
  for(const [t, capo, kinds] of CAPOS){ const got = C.readChart(t); if(got.capo !== capo || JSON.stringify(got.rows.map(r => r.kind)) !== JSON.stringify(kinds)) bad.push(`capo ${JSON.stringify(t)} -> ${got.capo} ${JSON.stringify(got.rows.map(r => r.kind))}`); }
  /* "Key: Bb" beside a capo is the key that SOUNDS (a chord site's, and ChartShark's own heading): the key of the written shapes is
     the capo lower. A {key:} directive and a key taken from the first chord are as written. */
  const KEYCAPO = [['Key: Bb\nCapo 3\nG  C', 'G', 3], ['Capo 3\nKey: Bb\nG', 'G', 3], ['{key: G}\n{capo: 3}\nG', 'G', 3], ['Key: Am\nAm  C', 'Am', 0]];
  for(const [t, key, capo] of KEYCAPO){ const got = C.readChart(t); if(got.key !== key || got.capo !== capo) bad.push(`key and capo ${JSON.stringify(t)} -> ${got.key} ${got.capo}`); }
  /* how hard a shape is, by hand: open 0, B7 1, F 2, any other barre or odd chord 3 */
  const COSTS = [['G', 0], ['Em7', 0], ['Cadd9', 0], ['F', 2], ['Fmaj7', 2], ['B7', 1], ['Bm', 3], ['F#m', 3], ['Bb', 3], ['Cm', 3], ['G/B', 0], ['Bdim', 3], ['(Am)', 0]];
  for(const [ch, want] of COSTS){ const got = C.shapeCost(ch); if(got !== want) bad.push(`shapeCost ${ch} -> ${got}, not ${want}`); }
  /* the easiest capo, every capo 0 to 7 scored by hand (0.4 a fret, 2 more past the fifth, plus each different shape) */
  const BEST = [
    ['G  C  D  Em', 'G', 0, 0, ['G', 'C', 'D', 'Em'], []],
    ['Bb  Eb  F  Gm', 'Bb', 0, 3, ['G', 'C', 'D', 'Em'], []],                  // 11, 3.4, 12.8, 1.2, 13.6, 7, 10.4, 7.8
    ['A  D  E  F#m  Bm', 'A', 0, 2, ['G', 'C', 'D', 'Em', 'Am'], []],          // 6, 15.4, 0.8, 16.2, 9.6, 11, 17.4, 7.8
    ['G  C  D', 'G', 2, 0, ['A', 'D', 'E'], []],                              // sounds in A: A D E open at no capo (0) beats G C D at capo 2 (0.8)
    ['Bb  Eb  F  Gm', 'Bb', 2, 0, ['C', 'F', 'G', 'Am'], ['F']],             // 2 at no capo ties capo 5 (2): the lower capo wins
  ];
  for(const [t, key, sound, capo, shapes, hard] of BEST){
    const got = C.bestCapo(C.readChart(t).rows, key, sound);
    if(got.capo !== capo || JSON.stringify(got.shapes) !== JSON.stringify(shapes) || JSON.stringify(got.hard) !== JSON.stringify(hard)) bad.push(`bestCapo ${JSON.stringify(t)} ${sound} -> ${JSON.stringify(got)}`);
  }
  const none = C.bestCapo(C.readChart('Just some words').rows, '', 0);
  if(none.capo !== 0 || none.shapes.length || none.hard.length) bad.push('bestCapo with no chords: ' + JSON.stringify(none));
  assert(!bad.length, bad.length + ' wrong:\n  ' + bad.join('\n  '));
}

/* ---------- chords that end in a bracket, and the other spellings (by hand, every one two semitones up) ---------- */
const SPELLINGS = [
  ['C(add9)', 'D(add9)'], ['Am7(b5)', 'Bm7(b5)'], ['D7(b9)', 'E7(b9)'], ['(C(add9))', '(D(add9))'], ['C(add9),', 'D(add9),'], ['(G)', '(A)'], ['G),', 'A),'],
  ['C7(b9,#11)', 'D7(b9,#11)'], ['C7(#9b13)', 'D7(#9b13)'], ['C7(b9/#11)', 'D7(b9/#11)'], ['G(no3)', 'A(no3)'], ['Am7(11)', 'Bm7(11)'], ['Cm(Maj7)', 'Dm(Maj7)'],
  ['C7(+5)', 'D7(+5)'], ['C7(-5)', 'D7(-5)'], ['FMaj7', 'GMaj7'], ['CMAJ7', 'DMAJ7'], ['CMin7', 'DMin7'], ['CMIN', 'DMIN'], ['CDim', 'DDim'], ['CDIM7', 'DDIM7'],
  ['CAug', 'DAug'], ['CAUG', 'DAUG'], ['CSus4', 'DSus4'], ['CSUS2', 'DSUS2'], ['CAdd9', 'DAdd9'], ['CADD9', 'DADD9'], ['C7Alt', 'D7Alt'], ['C7ALT', 'D7ALT'],
  ['Cdom7', 'Ddom7'], ['CDom7', 'DDom7'], ['Fma7', 'Gma7'], ['FMa9', 'GMa9'], ['Cº7', 'Dº7'], ['CØ7', 'DØ7'], ['C△7', 'D△7'], ['CΔ', 'DΔ'], ['Cno3', 'Dno3'],
  ['Comit3', 'Domit3'], ['Cno5', 'Dno5'], ['C6/9', 'D6/9'], ['G/B', 'A/C#'],
];
/* minor or major by the suffix, seen as the key read from a chart's first chord */
const MINORS = ['-', 'm', 'm7', 'mi7', 'min', 'Min7', 'MIN', '-7', 'ø7', 'Ø7', 'madd9', 'mMaj7', 'm(Maj7)', 'm7b5'];
const MAJORS = ['--', '---', '', '7', 'maj7', 'Maj7', 'MAJ7', 'M7', 'ma7', 'Ma7', 'sus4', 'Dim', 'Add9'];
async function spellingLoop(ctx){
  const {C, SW} = await from(ctx.root);
  const bad = [];
  for(const [from, want] of SPELLINGS){
    const got = C.moveChord(from, 2, false);
    if(got !== want) bad.push(`${from} up two -> ${got}, not ${want}`);
    if(!C.isChordLine(`${from}  G`)) bad.push(`not a chord line: ${from}  G`);
  }
  for(const w of ['Emma', 'Ama', 'Gma', 'Cmaz7', 'C7()', 'G(no4)', 'Dino']) if(C.isChordLine(w)) bad.push(`${w} was taken for a chord`);
  for(const [list, end] of [[MINORS, 'm'], [MAJORS, '']]) for(const x of list){ const k = C.readChart(`C${x}  G`).key; if(k !== 'C' + end) bad.push(`the key of C${x} is ${k || 'nothing'}, not C${end}`); }
  for(const [ch, want] of [['ADim', 3], ['EAug', 3], ['CDIM', 3], ['Gº', 3], ['AMin7', 0], ['CMin7', 3], ['CMaj7', 0], ['G---', 0], ['C-', 3]]) if(C.shapeCost(ch) !== want) bad.push(`shapeCost ${ch} -> ${C.shapeCost(ch)}, not ${want}`);
  for(const [ch, want] of [['CDim', null], ['CAUG', null], ['C°7', null], ['Cº', null], ['G(no3)', null], ['CMin7', 'Cm'], ['CMaj7', 'C'], ['Fma7', 'F'], ['CmMaj7', 'Cm'], ['C(add9)', 'C'], ['Am7(b5)', 'Am']]){
    const got = SW.simplifyChord(ch); if(got !== want) bad.push(`simplify ${ch} -> ${got}, not ${want}`);
  }
  /* the Chords panel, the swaps and Easiest capo see a chord with its bracket */
  const rows = C.readChart('C(add9)  G  D').rows;
  if(SW.chordsIn(rows).join(' ') !== 'C(add9) G D') bad.push('chordsIn: ' + SW.chordsIn(rows).join(' '));
  const swapped = SW.swapRows(rows, {'C(add9)': 'C'})[0].text;
  if(swapped.replace(/ +/g, ' ') !== 'C G D') bad.push('C(add9) was not swapped: ' + swapped);
  const best = C.bestCapo(C.readChart('Bb(add9)  Eb(add9)  F(sus4)').rows, 'Bb', 0);
  if(best.capo !== 1 || best.shapes.join(' ') !== 'A(add9) D(add9) E(sus4)') bad.push('Easiest capo with brackets: ' + JSON.stringify(best));
  /* the PDF's letters have no triangle: it is written out */
  const tri = C.readChart('CΔ7   F△   Dm7').rows.map(r => r.text.replace(/ +/g, ' '))[0];
  if(tri !== 'Cmaj7 Fmaj7 Dm7') bad.push('triangle chords read as ' + tri);
  assert(!bad.length, bad.length + ' wrong:\n  ' + bad.join('\n  '));
}

/* ---------- labels, chords written together, and the lines that are words ---------- */
/* [line, two semitones up] */
const JOINED = [
  ['[Intro] G D Em C', '[Intro] A E F#m D'], ['[Verse 1] G D', '[Verse 1] A E'], ['Verse 1: G D', 'Verse 1: A E'], ['Intro (x2): G D', 'Intro (x2): A E'],
  ['Intro G D Em C', 'Intro A E F#m D'], ['[Part A] G', '[Part A] A'], ['Pre Chorus: C D', 'Pre Chorus: D E'], ['G-D-Em-C', 'A-E-F#m-D'], ['|G|D|Em|C|', '|A|E|F#m|D|'],
  ['G|D', 'A|E'], ['G///  D///  Em///', 'A///  E///  F#m///'], ['G//', 'A//'], ['G/', 'A/'], ['G//D', 'A//E'], ['G->C', 'A->D'], ['G~', 'A~'], ['Em-C', 'F#m-D'],
  ['Intro: G-D-Em-C', 'Intro: A-E-F#m-D'], ['|:G  D  Em  C:|', '|:A  E  F#m D:|'], ['C-7', 'D-7'], ['D-7-G7-C', 'E-7-A7-D'], ['G/B-C', 'A/C#-D'],
  /* a riff is no tuning (and only a line that is nothing but a tuning is one), "x2" is no fret, open strings with spaces are as they were, and these labels do hold one chord */
  ['G-D-C-G-D-G', 'A-E-D-A-E-A'], ['G-D-Em-C-x2', 'A-E-F#m-D-x2'], ['E A D G B E', 'F# B E A C# F#'],
  ['G  D-A-D-G-B-E', 'A  E-B-E-A-C#-F#'], ['Intro Em7', 'Intro F#m7'], ['Solo F#m', 'Solo G#m'], ['Coda C#m', 'Coda D#m'], ['Intro: G', 'Intro: A'], ['[Intro] G', '[Intro] A'],
  /* a long run with no space, a bracketed list, commas, long dashes, arrows, single slashes, a repeat mark at the end */
  ['|G|G|C|C|D|D|G|G|Em|Em|C|C|D|D|G|G7|C|C|G|', '|A|A|D|D|E|E|A|A|F#m|F#m|D|D|E|E|A|A7|D|D|A|'],
  ['[G D Em C]', '[A E F#m D]'], ['[G-D-Em-C]', '[A-E-F#m-D]'], ['[G, D]', '[A, E]'], ['G,D,Em,C', 'A,E,F#m,D'], ['G–D–Em–C', 'A–E–F#m–D'], ['G—D', 'A—E'],
  ['G – D – Em', 'A – E – F#m'], ['G→D', 'A→E'], ['G/D/Em/C', 'A/E/F#m/D'], ['(G-D-Em-C)x2', '(A-E-F#m-D)x2'], ['G-D-Em-C(x2)', 'A-E-F#m-D(x2)'], ['(G D Em C)x2', '(A E F#m D)x2'],
  ['G7(b9,#11)-C7(b9,#11)', 'A7(b9,#11)-D7(b9,#11)'], ['G---  D---', 'A---  E---'],
];
/* a lone letter after a section's name (no colon) names the section; guitar tab with muted or silent strings; the usual tunings */
const LETTER_SECTIONS = ['Verse A', 'Chorus B', 'Bridge D', 'Solo A', 'Verse (B)', 'Verse 2 B'];
const TAB_LINES = ['B|--X--X--|--X--X--|', 'E|---------|  repeat', 'E|----|', 'D||--------|--------||x2 times', 'G---X---X---', 'B|X-X-X-X|', 'G|--X--5--|', 'B|———————|', 'e|———0———2———|', 'G|––––––|', '|--X--|--X--| G'];
const TUNINGS = ['E-A-D-G-B-E', 'D-A-D-G-A-D', 'D-A-D-G-B-E', 'D-G-D-G-B-D', 'D-A-D-F#-A-D', 'E-B-E-G#-B-E', 'E-A-E-A-C#-E', 'C-G-C-G-C-E', 'Eb-Ab-Db-Gb-Bb-Eb'];
const TUNING_LINES = TUNINGS.flatMap(t => [t, 'Tuning: ' + t]);
const NUMBERED_SECTIONS = ['Verse A1', 'Chorus B2', 'Bridge (A1)'];
/* a string with no bar line (a fret, or a very long empty one), and the form of a song */
const BARE_TAB = ['G---3---3---', 'B-----2--3-', 'E-----0--3--', 'E' + '-'.repeat(44) + '|'];
const FORMS = ['Form: A-B-A-C', 'Structure: A B A', 'Arrangement: A-A-B'];
const WORD_LINES = ['C7,9', 'G–7', 'E–A–D–G–B–E', 'E/A/D/G/B/E', ...NUMBERED_SECTIONS, ...BARE_TAB, ...FORMS, 'A man', 'Am I', 'Emma', 'Be a Dad', 'Add a bag', 'Go', 'Ama', 'A man walks down the street', 'Do-do', 'Ding-a-ling', 'C-C-Come on', 'Bad-a-boom',
  'Tag a', 'Solo e', 'Verse 1', 'Intro to the night', 'Chorus of angels', '[Intro] play softly', '[G]Walking home', 'e|-0-|', 'E|-3-|', '1-2-3', 'D.S. al Coda',
  ...LETTER_SECTIONS, ...TAB_LINES, ...TUNING_LINES];
/* left behind by a move, and said so; and ordinary words, which are not */
const MIXED = ['G (hold)', 'G D Em C etc.', 'G  D  then C', 'G  D  (repeat 2x)', '1. G D Em', 'Am  G  *hold*', 'Cmaj13x9 (?)', 'Riff G-D-Em then stop', 'G   D   |   repeat chorus'];
const PLAIN = ['A man walks down the street', 'Am I wrong', 'Am   *hold*', 'I was a fool', 'A day in A life', 'Emma said hello', 'Add a bag', 'B4 you go home', 'Plan A',
  'Today is gonna be the day', 'Go now', 'Oh say can you see', 'Be a Dad', 'Capo 3',
  'Part B', 'Section C', '(Verse B)', 'Vitamin C', 'Drop D', 'Plan B', 'Tuning: E-A-D-G-B-E',
  'Part B1', 'Section A2', 'Vitamin B12', 'A4 paper', 'Tuning: E A D G B E', 'Tuning E A D G B E', 'E |--X--X--|', 'B |--X--X--| x2', ...NUMBERED_SECTIONS];
async function joinedLoop(ctx){
  const {C, SW} = await from(ctx.root);
  const bad = [];
  for(const [l, want] of JOINED){
    if(!C.isChordLine(l)){ bad.push('not a chord line: ' + l); continue; }
    const got = C.moveChordLine(l, 2, false);
    if(got !== want) bad.push(`${JSON.stringify(l)} up two -> ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  }
  for(const l of WORD_LINES) if(C.isChordLine(l)) bad.push('words taken for chords: ' + l);
  /* above a G D line each of these keeps its kind, names no key, moves nothing, adds no shape and says nothing */
  for(const [lines, kinds] of [[LETTER_SECTIONS, ['words']], [NUMBERED_SECTIONS, ['words']], [BARE_TAB, ['words']], [FORMS, ['words']], [TAB_LINES.slice(0, -1), ['words', 'tab']], [TUNING_LINES, ['words']]]) for(const l of lines){
    const c = C.readChart(l + '\nG  D'), moved = C.transposeRows(c.rows, 2, false).map(r => r.text), shapes = C.bestCapo(c.rows, c.key, 0).shapes.join(' ');
    if(!kinds.includes(c.rows[0].kind)) bad.push(`${l} is ${c.rows[0].kind}, not ${kinds.join(' or ')}`);
    if(c.key !== 'G' || moved[0] !== l || moved[1] !== 'A  E' || shapes !== 'G D') bad.push(`${l}: key ${c.key}, up two ${JSON.stringify(moved)}, shapes ${shapes}`);
    if(C.looksLikeChords && C.looksLikeChords(l)) bad.push('"not moved" said for: ' + l);
    if(![LETTER_SECTIONS, NUMBERED_SECTIONS, FORMS].includes(lines) && C.chordNames && C.chordNames(l).length) bad.push(`chords named in ${l}: ${C.chordNames(l)}`);
  }
  for(const [l, want] of [['A', 'chords'], ['e|--3--|', 'tab'], ['G|--0--2--3--|', 'tab'], ['[Chorus]', 'section'], ['Solo', 'section'], ['Verse 2:', 'section'],
    ['[G D Em C]', 'chords'], ['[Verse A]', 'section'], ['[Intro: G D]', 'section'], ['[D-A-D-G-A-D]', 'section'], ['[E A D G B E]', 'section'], ['[x2]', 'section']]){
    const got = C.readChart(l).rows[0].kind; if(got !== want) bad.push(`${l} is ${got}, not ${want}`);
  }
  const names = SW.chordsIn(C.readChart('[Verse A] G-D\n|Em|C|').rows).join(' ');
  if(names !== 'G D Em C') bad.push('chords listed: ' + names);
  const best = C.bestCapo(C.readChart('[Intro] Bb-Eb  |F|Gm|').rows, 'Bb', 0);
  if(best.capo !== 3 || best.shapes.join(' ') !== 'G C D Em') bad.push('Easiest capo: ' + JSON.stringify(best));
  const looks = C.looksLikeChords || (() => false);
  for(const l of MIXED) if(!looks(l)) bad.push('no message for: ' + l);
  for(const l of PLAIN) if(looks(l)) bad.push('a message for ordinary words: ' + l);
  assert(!bad.length, bad.length + ' wrong:\n  ' + bad.join('\n  '));
}

/* ---------- the names of moved chords ---------- */
/* [the chart's key, a line, semitones, the line as it must read] */
const NAMED = [
  ['D', 'D G A C', -2, 'C F G Bb'], ['G', 'G C D Em', -3, 'E A B C#m'], ['G', 'G C D F', -3, 'E A B D'], ['C', 'C F G Am', 3, 'Eb Ab Bb Cm'],
  ['Am', 'Am E7/G# G F', 2, 'Bm F#7/A# A G'], ['F', 'F Bb C Dm', 1, 'F# B C# D#m'], ['C', 'C F G B7 Em', 6, 'F# B C# F7 A#m'],
  ['C', 'C E/G# Am Am/G F#m7b5 B/D#', 1, 'Db F/A Bbm Bbm/Ab Gm7b5 C/E'], ['Bb', 'Bb D7/F# Gm F/A Edim', 2, 'C E7/G# Am G/B F#dim'],
  ['Am', 'Am Am/G Am/F# Am/F', 3, 'Cm Cm/Bb Cm/A Cm/Ab'], ['Dm', 'Dm Bb C A7', 1, 'Ebm B Db Bb7'], ['Em', 'Em F B7', 1, 'Fm Gb C7'],
  ['C', 'C C#dim Dm F#m7b5 G#dim', 3, 'Eb Edim Fm Am7b5 Bdim'], ['D', 'D D/F# C/Bb', 5, 'G G/B F/Eb'],
];
const KEY_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B', 'C#'];
const PITCH = {C:0, 'B#':0, 'C#':1, Db:1, D:2, 'D#':3, Eb:3, E:4, Fb:4, F:5, 'E#':5, 'F#':6, Gb:6, G:7, 'G#':8, Ab:8, A:9, 'A#':10, Bb:10, B:11, Cb:11};
async function namingLoop(ctx){
  const {C} = await from(ctx.root);
  const bad = [];
  const how = (k, n) => C.speller ? C.speller(k, n) : C.useFlats(k, n);
  for(const [key, line, n, want] of NAMED){
    const got = C.moveChordLine(line, n, how(key, n)).replace(/ +/g, ' ');
    if(got !== want) bad.push(`${key}: ${line} by ${n} -> ${got}, not ${want}`);
  }
  /* every major and minor key, every move, every root: the pitch that sounds is right and the name is a plain one */
  let count = 0;
  for(const root of KEY_NAMES) for(const key of [root, root + 'm']) for(let n = -11; n <= 11; n++){
    if(!n) continue;
    const spell = how(key, n);
    for(const [r, pc] of Object.entries(PITCH)) for(const suffix of ['', 'm', 'dim', 'm7b5']) for(const bass of [0, 3, 4, 7, 9]){
      const low = bass ? ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'][(pc + bass) % 12] : '';
      const from = r + suffix + (low ? '/' + low : ''), got = C.moveChord(from, n, spell), m = /^([A-G][#b]?)(m7b5|dim|m|)(?:\/([A-G][#b]?))?$/.exec(got);
      count++;
      const at = p => (p + n + 24) % 12;
      if(!m || m[2] !== suffix || PITCH[m[1]] !== at(pc) || (low && PITCH[m[3]] !== at(pc + bass)) || [m[1], m[3]].some(x => /^(?:E#|B#|Fb|Cb)$/.test(x || ''))){
        if(bad.length < 30) bad.push(`${key}: ${from} by ${n} -> ${got}`);
      }
    }
  }
  /* no move: the chart's own spelling */
  for(const n of [0, 12, -12]) if(C.moveChordLine('A# Cb E#/B#', n, how('F', n)) !== 'A# Cb E#/B#') bad.push(`a move of ${n} respelled the chart`);
  console.log(`  ${count} moved chords checked`);
  assert(!bad.length, bad.length + ' wrong:\n  ' + bad.join('\n  '));
}

/* ---------- Key lines, key changes, a second capo, {chorus}, and names from titles ---------- */
const KEY_LINES = [['Key: E minor', 'Em'], ['Key: E major', 'E'], ['Key: E min', 'Em'], ['Key of E', 'E'], ['Key: Bb maj', 'Bb'], ['Key: F# minor', 'F#m'], ['Key: EM', 'E'],
  ['Key: Em', 'Em'], ['{key: E minor}', 'Em'], ['{key: EM}', 'E'], ['{key: Bb major}', 'Bb'], ['{key: Am}', 'Am']];
/* [text, the chart's key, its rows as kind:text] */
const CHANGES = [
  ['Key: C\nC G\nKey: D\nD A', 'C', ['chords:C G', 'key:D', 'chords:D A']],
  ['Key: C\nC\nKey: C\nKey of C major\nG', 'C', ['chords:C', 'chords:G']],
  ['Capo 3\nKey: Bb\nG\nKey: C\nA', 'G', ['chords:G', 'key:C', 'chords:A']],
  ['{capo: 2}\n{key: G}\nG\n{key: A}\nA\nKey: B\nB', 'G', ['chords:G', 'key:B', 'chords:A', 'chords:B']],
  ['Capo 2\nG\nCapo 2\nCapo 4\nD\n{capo: 5}\nNo capo\nA', 'G', ['chords:G', 'words:Capo 4', 'chords:D', 'words:Capo 5', 'words:No capo', 'chords:A']],
  ['{soc}\nG\n{eoc}\n{chorus}\n{chorus: Final}', 'G', ['section:Chorus', 'chords:G', 'section:Chorus', 'section:Final']],
  /* a first "Key:" line under the chords changes the key from there, or says nothing when it is the key already */
  ['C  G\nKey: A\nA  E', 'C', ['chords:C  G', 'key:A', 'chords:A  E']],
  ['C\nKey: C\nG\nKey: D\nD', 'C', ['chords:C', 'chords:G', 'key:D', 'chords:D']],
  ['Capo 2\nG\nKey: A\nC', 'G', ['chords:G', 'chords:C']],
  ['{capo: 2}\nG\n{key: G}\nC', 'G', ['chords:G', 'chords:C']],
  ['Capo 2\nG\n{key: A}\nC', 'G', ['chords:G', 'key:B', 'chords:C']],
  ['[G]made [D]up\n{key: A}\nE', 'G', ['chords:G    D', 'words:made up', 'key:A', 'chords:E']],
  /* a list of the chords, a tuning or an intro above the "Key:" line is not the first chords of the song */
  ['Chords: Am F C G\nKey: C\nC', 'C', ['chords:Chords: Am F C G', 'chords:C']],
  ['Chords used:\nAm F C G\n\nKey: C\nC', 'C', ['words:Chords used:', 'chords:Am F C G', 'blank:', 'chords:C']],
  ['Tuning:\nE A D G B E\nKey: G\nG', 'G', ['words:Tuning:', 'chords:E A D G B E', 'chords:G']],
  ['INTRO (x2):\n\nAm F\nDm G\nKey: C\nC', 'C', ['words:INTRO (x2):', 'blank:', 'chords:Am F', 'chords:Dm G', 'chords:C']],
  ['[Intro]\nAm F\nKey: C\nC', 'C', ['section:[Intro]', 'chords:Am F', 'chords:C']],
  ['[Intro] Am F\nKey: C\nC', 'C', ['chords:[Intro] Am F', 'chords:C']],
  /* ...and after the song's own chords it is a change of key */
  ['Intro: Am F\nC G\nKey: D\nD', 'Am', ['chords:Intro: Am F', 'chords:C G', 'key:D', 'chords:D']],
  ['Intro:\nAm F\n[Verse]\nC G\nKey: D\nD', 'Am', ['section:Intro:', 'chords:Am F', 'section:[Verse]', 'chords:C G', 'key:D', 'chords:D']],
  ['Intro:\nAm F\nVerse: C G\nKey: D\nD', 'Am', ['section:Intro:', 'chords:Am F', 'chords:Verse: C G', 'key:D', 'chords:D']],
  ['Chords:\nAm\nmade up words\nC\nKey: D\nD', 'Am', ['words:Chords:', 'chords:Am', 'words:made up words', 'chords:C', 'key:D', 'chords:D']],
  ['Intro:\n[Am]made [F]up\nKey: D\nD', 'Am', ['section:Intro:', 'chords:Am   F', 'words:made up', 'key:D', 'chords:D']],
];
/* [a title, song, artist, what a {title:} line gives when that differs] */
const BY_TITLES = [
  ['Stand By Me', 'Stand By Me', ''], ['Day By Day', 'Day By Day', ''], ['Down By The River - Kettle Hill', 'Down By The River', 'Kettle Hill'],
  ['Walk by the Lake - Kettle Hill', 'Walk by the Lake', 'Kettle Hill'], ['Step By Step Chords by The Testers', 'Step By Step', 'The Testers'],
  ['Lantern Song by Kettle Hill', 'Lantern Song', 'Kettle Hill', ['Lantern Song by Kettle Hill', '']], ['Stand by Me Chords by The Testers', 'Stand by Me', 'The Testers'],
];
async function keyLineLoop(ctx){
  const {C} = await from(ctx.root);
  const bad = [];
  for(const [l, want] of KEY_LINES){ const c = C.readChart(l + '\nC  G'); if(c.key !== want || c.rows.length !== 1) bad.push(`${l} -> key ${c.key || 'nothing'} (not ${want}), rows ${c.rows.map(r => r.kind)}`); }
  for(const [t, key, rows] of CHANGES){
    const c = C.readChart(t), got = c.rows.map(r => r.kind + ':' + r.text);
    if(c.key !== key || JSON.stringify(got) !== JSON.stringify(rows)) bad.push(`${JSON.stringify(t)} -> ${c.key} ${JSON.stringify(got)}`);
  }
  for(const [t, song, artist, own = [song, artist]] of BY_TITLES){
    const got = C.nameFromTitle(t), line = C.nameFromTitle(t, false);
    if(got.song !== song || got.artist !== artist) bad.push(`title ${t} -> ${JSON.stringify(got)}`);
    if(line.song !== own[0] || line.artist !== own[1]) bad.push(`{title: ${t}} -> ${JSON.stringify(line)}`);
  }
  assert(!bad.length, bad.length + ' wrong:\n  ' + bad.join('\n  '));
}

/* ---------- all of it through the screen ---------- */
const MOVED_TEXT = `Key: C
[Intro] C G Am F
|C|G|
C(add9)   Am7(b5)   D7(b9)
walking home again
G  D  then C

Key: D
Verse 2: D-A
the lamps are lit
{chorus}`;
const MOVED_PDF = ['Test Chart Key: D', '[Intro] D A Bm G', '|D|A|', 'D(add9) Bm7(b5) E7(b9)', 'walking home again', 'G D then C', 'Key: E', 'Verse 2: E-B', 'the lamps are lit', 'Chorus'];
async function movedLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await s.goto();
    await openBox(page);
    await fill(page, {text: MOVED_TEXT, song: 'Test Chart', artist: '', up: 2});
    await page.waitForFunction(() => /mixed with words|page/.test(document.querySelector('.pastebox [data-sum]').textContent), null, {timeout: 10000});
    await sleep(600);
    const sum = await page.locator('.pastebox [data-sum]').textContent();
    assert(/One line looks like chords mixed with words and was not moved/.test(sum), 'the line that was left behind is not said: ' + sum);
    const names = await page.locator('.pastebox [data-chordgrid] input').evaluateAll(is => is.map(i => i.dataset.name).join(' '));
    assert(names === 'D A Bm G D(add9) Bm7(b5) E7(b9) E B', 'the Chords panel lists ' + names);
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal').waitFor({state: 'detached', timeout: 15000});
    const made = (await songs(page)).find(x => x.song === 'Test Chart');
    const lines = await storedText(page, made.id);
    assert(JSON.stringify(lines) === JSON.stringify(MOVED_PDF), 'the stored chart reads:\n  ' + lines.join('\n  '));

    /* a {title:} line with "by" in the name fills Song whole */
    await openBox(page);
    await fill(page, {text: '{title: Walk by the Lake}\n{artist: The Testers}\n[A]When the night [F#m]has come'});
    const got = [await page.locator('.pastebox [data-k=song]').inputValue(), await page.locator('.pastebox [data-k=artist]').inputValue()];
    assert(got[0] === 'Walk by the Lake' && got[1] === 'The Testers', 'a {title} was cut at "by": ' + JSON.stringify(got));
    await throwAway(page);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- Paste chords through the screen ---------- */
const PASTED = `[Intro]
Em7  G  Dsus4  A7sus4

[Verse 1]
Em7            G
Today is gonna be the day
         Dsus4                 A7sus4
That they're gonna throw it back to you`;
/* The same, two semitones up, as it must read on the stored page (written by hand). */
const WANT = ['Wonderwall Key: F#m', 'Oasis', '[Intro]', 'F#m7 A Esus4 B7sus4', '[Verse 1]', 'F#m7 A', 'Today is gonna be the day',
  'Esus4 B7sus4', "That they're gonna throw it back to you"];

export const TX_PROBE = () => {
  window.__tx = [];
  const tx = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function(names, mode, ...rest){
    window.__tx.push({stores: (typeof names === 'string' ? [names] : Array.from(names)).sort(), mode: mode || 'readonly'});
    return tx.call(this, names, mode, ...rest);
  };
};
export const writes = page => page.evaluate(() => window.__tx.filter(t => t.mode === 'readwrite'));
export const songs = async page => Object.values(await idbAll(page, 'songs')).filter(s => !s.deleted);
export async function storedText(page, id){
  return page.evaluate(async id => {
    const db = await new Promise((ok, no) => { const r = indexedDB.open('setlist-stand'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    const blob = await new Promise(ok => { const q = db.transaction('files').objectStore('files').get(id); q.onsuccess = () => ok(q.result); });
    db.close();
    const doc = await pdfjsLib.getDocument({data: new Uint8Array(await blob.arrayBuffer())}).promise, lines = [];
    for(let p = 1; p <= doc.numPages; p++){
      const tc = await (await doc.getPage(p)).getTextContent();
      /* one line per baseline, top to bottom */
      const rows = new Map();
      for(const it of tc.items){ if(!it.str.trim()) continue; const y = Math.round(it.transform[5]); rows.set(y, [...(rows.get(y) || []), it]); }
      for(const y of [...rows.keys()].sort((a, b) => b - a)) lines.push(rows.get(y).sort((a, b) => a.transform[4] - b.transform[4]).map(i => i.str).join(' ').replace(/\s+/g, ' ').trim());
    }
    doc.destroy();
    return lines;
  }, id);
}
export async function openBox(page){
  await page.click('#tLib');
  await openShareMenu(page, 'paste');
  await page.locator('.modal.pastebox').waitFor();
}
export async function fill(page, {text, song, artist, up = 0}){
  await page.locator('.pastebox [data-text]').fill(text);
  if(song != null) await page.locator('.pastebox [data-k=song]').fill(song);
  if(artist != null) await page.locator('.pastebox [data-k=artist]').fill(artist);
  for(let i = 0; i < up; i++) await page.click('.pastebox [data-up]');
  await page.waitForFunction(() => document.querySelectorAll('.pastebox [data-prev] canvas').length > 0, null, {timeout: 10000});
}

async function pasteLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await page.addInitScript(TX_PROBE);
    await s.goto();
    const start = await snapshot(page);

    /* Cancel and Escape write nothing */
    for(const how of ['cancel', 'escape']){
      await openBox(page);
      await fill(page, {text: PASTED, song: 'Wonderwall', artist: 'Oasis'});
      await page.evaluate(() => { window.__tx.length = 0; });
      await throwAway(page, how);
      await page.locator('.modal').waitFor({state: 'detached'});
      assert(!(await writes(page)).length, `${how}: something was written`);
    }
    assert(!diff(start, await snapshot(page)).length, 'Cancel or Escape changed the library');

    /* the key goes up two; Add */
    await openBox(page);
    await fill(page, {text: PASTED, song: 'Wonderwall', artist: 'Oasis', up: 2});
    const key = await page.locator('.pastebox [data-key]').textContent();
    assert(key === 'F#m (+2)', 'the key reads ' + key);
    await page.evaluate(() => { window.__tx.length = 0; });
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal').waitFor({state: 'detached', timeout: 15000});
    const w = await writes(page);
    assert(w.length === 1 && JSON.stringify(w[0].stores) === '["files","songs"]', 'Add was not ONE write of the song and its PDF: ' + JSON.stringify(w));
    const made = (await songs(page)).filter(x => x.title === 'Wonderwall - Oasis');
    assert(made.length === 1 && made[0].pages === 1 && !made[0].archived, 'the song: ' + JSON.stringify(made));
    const hashes = await fileHashes(page);
    assert(hashes[made[0].id] === made[0].hash, 'the stored PDF does not have the song\'s hash');
    const lines = await storedText(page, made[0].id);
    const got = lines.join('\n'), miss = WANT.filter(l => !lines.includes(l));
    assert(!miss.length, 'the stored chart lacks ' + JSON.stringify(miss) + '; it reads:\n' + got);
    assert(lines.indexOf('F#m7 A') < lines.indexOf('Today is gonna be the day') && lines.indexOf('Esus4 B7sus4') < lines.indexOf("That they're gonna throw it back to you"), 'a chord line is not above its words:\n' + got);

    /* the same paste again: the same bytes, so the duplicate question; Skip writes nothing */
    await openBox(page);
    await fill(page, {text: PASTED, song: 'Wonderwall', artist: 'Oasis', up: 2});
    await page.evaluate(() => { window.__tx.length = 0; });
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal.dupask').waitFor({timeout: 10000});
    await page.click('.modal.dupask [data-dupskip]');
    assert(!(await writes(page)).length, 'Skip on the duplicate question wrote something');
    assert(await page.locator('.modal.pastebox').count() === 1, 'the Paste chords box closed after Skip (the text would be lost)');
    await throwAway(page);

    /* no song name: said, nothing written */
    await openBox(page);
    await fill(page, {text: 'G D\nHello there', song: '', artist: ''});
    await page.evaluate(() => { window.__tx.length = 0; });
    await page.click('.pastebox [data-ok]');
    await page.locator('.pastebox [data-err]:not([hidden])').waitFor();
    assert(!(await writes(page)).length, 'a chart with no name was written');
    await throwAway(page, 'escape');

    /* Easiest capo: a chart in Bb (written at "Capo 1" as A shapes) becomes Capo 3, G shapes; the stored chart says so */
    await openBox(page);
    await fill(page, {text: 'Capo 1\nA          D\nOne two three four\nE      F#m\nFive six seven', song: 'Capo Test', artist: ''});
    assert(await page.locator('.pastebox [data-capo]').inputValue() === '1', 'a "Capo 1" line did not start the box at capo 1');
    assert(await page.locator('.pastebox [data-key]').textContent() === 'Bb', 'the sounding key is not Bb');
    await page.click('.pastebox [data-bestcapo]');
    assert(await page.locator('.pastebox [data-capo]').inputValue() === '3', 'Easiest capo did not pick 3');
    const said = await page.locator('.pastebox [data-capomsg]').textContent();
    assert(said === 'Capo 3: play G shapes. Every chord is an open shape.', 'the capo line reads ' + said);
    await page.waitForFunction(() => document.querySelectorAll('.pastebox [data-prev] canvas').length > 0, null, {timeout: 10000});
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal').waitFor({state: 'detached', timeout: 15000});
    const capoSong = (await songs(page)).find(x => x.title === 'Capo Test');
    const capoLines = capoSong ? await storedText(page, capoSong.id) : [];
    for(const l of ['Capo Test Key: Bb · Capo 3', 'G C', 'D Em']) assert(capoLines.includes(l), `the capo chart lacks ${JSON.stringify(l)}; it reads:\n${capoLines.join('\n')}`);
    assert(!capoLines.some(l => /^Capo 1/.test(l)), 'the "Capo 1" line was printed');

    await page.reload(); await page.waitForSelector('#libList');
    assert((await songs(page)).some(x => x.id === made[0].id), 'the song is gone after a reload');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- Try a capo: a temporary copy of a chart already in the library ---------- */
async function capoLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await page.addInitScript(TX_PROBE);
    await s.goto();
    /* a chart in the library: written at Capo 1 (A D E F#m, which sound Bb Eb F Gm), with a collection */
    await openBox(page);
    await fill(page, {text: 'Capo 1\nA          D\nOne two three four\nE      F#m\nFive six seven', song: 'Capo Source', artist: ''});
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal').waitFor({state: 'detached', timeout: 15000});
    const src0 = (await songs(page)).find(x => x.title === 'Capo Source');
    assert(src0, 'the source chart was not added');
    await page.evaluate(async id => {
      const db = await new Promise((ok, no) => { const r = indexedDB.open('setlist-stand'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
      const song = await new Promise(ok => { const q = db.transaction('songs').objectStore('songs').get(id); q.onsuccess = () => ok(q.result); });
      await new Promise(ok => { const t = db.transaction(['songs', 'colls'], 'readwrite'); t.objectStore('colls').put({id: 'collband', name: 'Band', created: 1, updated: 1}, 'collband'); t.objectStore('songs').put({...song, colls: ['collband']}, id); t.oncomplete = ok; });
      db.close();
    }, src0.id);
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    const src = (await songs(page)).find(x => x.id === src0.id);
    assert(JSON.stringify(src.colls) === '["collband"]', 'the source has no collection: ' + JSON.stringify(src.colls));
    const before = await snapshot(page), hash0 = (await fileHashes(page))[src.id];
    const prevReady = () => page.waitForFunction(() => document.querySelectorAll('.pastebox [data-prev] canvas').length > 0, null, {timeout: 10000});
    const tryIt = async () => { await page.click('#tLib'); await songAct(page, 'capo', src.id); await page.locator('.modal.pastebox').waitFor({timeout: 10000}); await prevReady(); };

    /* the box: its own heading, the chart's own capo (nothing picked for him); Easiest capo, once pressed, moves the version too */
    await tryIt();
    const head = await page.locator('.pastebox h2').textContent();
    assert(head === 'Capo/Transpose: Capo Source', 'the heading reads ' + head);
    assert(await page.locator('.pastebox [data-clip]').isHidden(), 'the Paste button shows in Try a capo');
    assert(await page.locator('.pastebox [data-capo]').inputValue() === '1', 'the box did not open at the chart\'s own capo 1 (capo ' + await page.locator('.pastebox [data-capo]').inputValue() + ')');
    const atOpen = await page.locator('.pastebox [data-capomsg]').textContent();
    assert(atOpen === 'Capo 1: play A shapes.', 'the capo line at open reads ' + atOpen);
    assert(await page.locator('.pastebox [data-k=version]').inputValue() === '', 'the version at open reads ' + await page.locator('.pastebox [data-k=version]').inputValue());
    await page.click('.pastebox [data-bestcapo]');
    assert(await page.locator('.pastebox [data-capo]').inputValue() === '3', 'Easiest capo did not pick 3 (capo ' + await page.locator('.pastebox [data-capo]').inputValue() + ')');
    const said = await page.locator('.pastebox [data-capomsg]').textContent();
    assert(said === 'Capo 3: play G shapes. Every chord is an open shape.', 'the capo line reads ' + said);
    assert(await page.locator('.pastebox [data-k=version]').inputValue() === 'Capo 3', 'the version reads ' + await page.locator('.pastebox [data-k=version]').inputValue());
    assert(await page.locator('.pastebox [data-k=song]').inputValue() === 'Capo Source', 'the song field');

    /* Cancel writes nothing; the original's PDF is the same bytes */
    await page.evaluate(() => { window.__tx.length = 0; });
    await page.click('.pastebox [data-x]');
    await page.locator('.modal').waitFor({state: 'detached'});
    assert(!(await writes(page)).length, 'Cancel wrote something');
    assert((await fileHashes(page))[src.id] === hash0, 'the original PDF changed');
    assert(!diff(before, await snapshot(page)).length, 'Cancel changed the library');

    /* a capo chosen by hand: the version follows it; Add is ONE write */
    await tryIt();
    await page.locator('.pastebox [data-capo]').selectOption('5');
    assert(await page.locator('.pastebox [data-k=version]').inputValue() === 'Capo 5', 'the version did not follow the capo');
    await page.waitForFunction(() => document.querySelector('.pastebox [data-sum]').textContent.includes('page'), null, {timeout: 10000});
    await page.evaluate(() => { window.__tx.length = 0; });
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal').waitFor({state: 'detached', timeout: 15000});
    const w = await writes(page);
    assert(w.length === 1 && JSON.stringify(w[0].stores) === '["files","songs"]', 'Add was not ONE write of the song and its PDF: ' + JSON.stringify(w));
    const toastText = await page.locator('#toast').textContent();
    assert(toastText.includes('Added Capo Source (Capo 5). Your chart is unchanged.'), 'the toast reads ' + toastText);
    const all = await songs(page), made = all.find(x => x.title === 'Capo Source (Capo 5)');
    assert(made && made.id !== src.id && made.version === 'Capo 5' && made.song === 'Capo Source', 'the new song: ' + JSON.stringify(made));
    assert(JSON.stringify(made.colls) === '["collband"]', 'the copy is not in the original\'s collection: ' + JSON.stringify(made.colls));
    const lines = await storedText(page, made.id), got = lines.join('\n');
    for(const l of ['Capo Source (Capo 5) Key: Bb · Capo 5', 'F Bb', 'C Dm', 'One two three four', 'Five six seven']) assert(lines.includes(l), `the capo copy lacks ${JSON.stringify(l)}; it reads:\n${got}`);
    assert(lines.indexOf('F Bb') < lines.indexOf('One two three four') && lines.indexOf('C Dm') < lines.indexOf('Five six seven'), 'a chord line is not above its words:\n' + got);
    const now = (await songs(page)).find(x => x.id === src.id);
    assert(JSON.stringify(now) === JSON.stringify(src) && (await fileHashes(page))[src.id] === hash0, 'the original changed');

    /* the copy reads back too: Try a capo on it opens at ITS heading's capo 5; the easiest (Bb sounding) is capo 3 again */
    await page.click('#tLib');
    await songAct(page, 'capo', made.id);
    await page.locator('.modal.pastebox').waitFor({timeout: 10000}); await prevReady();
    assert(await page.locator('.pastebox [data-capo]').inputValue() === '5', 'a copy at capo 5 did not open at capo 5: ' + await page.locator('.pastebox [data-capo]').inputValue());
    assert(await page.locator('.pastebox [data-k=version]').inputValue() === 'Capo 5', 'the copy\'s version at open reads ' + await page.locator('.pastebox [data-k=version]').inputValue());
    await page.click('.pastebox [data-bestcapo]');
    assert(await page.locator('.pastebox [data-capo]').inputValue() === '3', 'a copy at capo 5 did not come back to capo 3: ' + await page.locator('.pastebox [data-capo]').inputValue());
    assert(await page.locator('.pastebox [data-k=version]').inputValue() === 'Capo 5, capo 3', 'the copy\'s version reads ' + await page.locator('.pastebox [data-k=version]').inputValue());
    await page.keyboard.press('Escape'); await page.locator('.modal').waitFor({state: 'detached'});

    /* not on an open chart (Jonathan, 2026-12-18: the menu only): the viewer's bar has no Capo button */
    await sleep(500);                                             // a tap within 400 ms of the menu item's tap, near it, is a double tap's second half (js/util.js)
    await page.click(`#libList [data-open="${src.id}"]`);
    await page.waitForSelector('#viewer.on #stage .sheet canvas', {timeout: 8000});
    assert(!(await page.locator('#vtop button', {hasText: /^Capo$/}).count()), 'the viewer has a Capo button');
    await page.click('#vBack'); await page.waitForSelector('#viewer.on', {state: 'detached'});

    /* a chart with no typed text (a scan) is asked about (js/chartscan.js, as Reformat; read in reformat 8): Cancel writes nothing */
    const blank = await PDFDocument.create(); blank.addPage([300, 300]);
    await page.click('#tLib');
    await page.setInputFiles('#file', {name: 'Scan Only.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await blank.save())});
    await page.waitForFunction(() => [...document.querySelectorAll('#libList .t')].some(e => e.textContent === 'Scan Only'), null, {timeout: 15000});
    const scan = (await songs(page)).find(x => x.title === 'Scan Only');
    await sleep(500);
    await page.evaluate(() => { window.__tx.length = 0; });
    await songAct(page, 'capo', scan.id);
    await page.locator('.modal [data-ok]').waitFor({timeout: 15000});
    assert(await page.locator('.modal h2').first().textContent() === 'Capo/Transpose' && /is a picture/.test(await page.locator('.modal .box p').first().textContent()), 'a scan was not asked about');
    await page.click('.modal [data-x]');
    await page.locator('.modal').waitFor({state: 'detached', timeout: 5000});
    assert(!(await writes(page)).length, 'Cancel on the scan question wrote something');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- Share to ChartShark (the Android share target) ---------- */
/* What Android sends: a multipart POST to share-target. Sent from the page, so the real worker answers it. */
export const share = (page, {title = '', text = '', url = '', files = []}) => page.evaluate(async ({title, text, url, files}) => {
  const f = new FormData();
  f.append('title', title); f.append('text', text); f.append('url', url);
  for(const x of files) f.append('files', new File([Uint8Array.from(atob(x.b64), c => c.charCodeAt(0))], x.name, {type: x.type}));
  const r = await fetch('share-target', {method: 'POST', body: f, redirect: 'manual'});
  return {type: r.type, status: r.status};
}, {title, text, url, files});

async function shareLoop(ctx){
  const s = await ctx.session();
  try{
    const {page, base} = s;
    await s.goto(); await s.swReady();
    await page.reload(); await s.swReady();
    assert(await page.evaluate(() => !!navigator.serviceWorker.controller), 'the service worker does not control the page');

    /* selected text from a chord page */
    const r = await share(page, {title: 'WONDERWALL CHORDS by Oasis @ Ultimate-Guitar.Com', text: '“[Verse]\nEm7            G\nToday is gonna be the day”\nhttps://tabs.example/wonderwall'});
    assert(r.type === 'opaqueredirect', 'the worker did not answer the share with a redirect: ' + JSON.stringify(r));
    assert(await page.evaluate(async () => (await (await caches.open('ss-share-inbox')).keys()).length === 1), 'the share is not in the inbox');
    const leak = await page.evaluate(async () => (await fetch('ss-inbox/meta')).status);
    assert(leak !== 200, 'the inbox was served to a fetch');
    s.errors.length = 0;                                      // that fetch's 404 is the answer wanted
    await page.goto(base + '?shared=1');
    await page.locator('.modal.pastebox').waitFor({timeout: 10000});
    const box = await page.evaluate(() => ({text: document.querySelector('.pastebox [data-text]').value,
      song: document.querySelector('.pastebox [data-k=song]').value, artist: document.querySelector('.pastebox [data-k=artist]').value, search: location.search}));
    assert(box.text === '[Verse]\nEm7            G\nToday is gonna be the day', 'the shared text in the box: ' + JSON.stringify(box.text));
    assert(box.song === 'Wonderwall' && box.artist === 'Oasis', 'the name from the page title: ' + JSON.stringify(box));
    assert(box.search === '', '?shared is still in the address: ' + box.search);
    assert(!(await page.evaluate(() => caches.has('ss-share-inbox'))), 'the inbox was not emptied');
    await page.keyboard.press('Escape');

    /* a bare web address: the box with a note, nothing else */
    await share(page, {title: 'Some Song Chords by Someone', text: 'https://tabs.example/some-song'});
    await page.goto(base + '?shared=1');
    await page.locator('.modal.pastebox [role=note]').waitFor({timeout: 10000});
    assert(await page.locator('.pastebox [data-text]').inputValue() === '', 'a web address was put in the chord box');
    await page.keyboard.press('Escape');

    /* a PDF: added byte for byte, through Add PDFs */
    const d = await PDFDocument.create(); d.addPage([300, 300]).drawText('Shared chart', {x: 20, y: 150, size: 12});
    const pdf = Buffer.from(await d.save());
    await share(page, {files: [{name: 'Shared Song - Some Band.pdf', type: 'application/pdf', b64: pdf.toString('base64')}]});
    /* first Cancel: any web page can send a form to share-target, so nothing is added without a tap */
    await page.goto(base + '?shared=1');
    await page.locator('.modal.shareask').waitFor({timeout: 10000});
    assert((await page.locator('.modal.shareask').textContent()).includes('Shared Song - Some Band.pdf'), 'the question does not name the PDF');
    await page.click('.modal.shareask [data-x]');
    await sleep(500);
    assert(!(await songs(page)).length, 'Cancel added the shared PDF');
    await share(page, {files: [{name: 'Shared Song - Some Band.pdf', type: 'application/pdf', b64: pdf.toString('base64')}]});
    await page.goto(base + '?shared=1');
    await page.locator('.modal.shareask').waitFor({timeout: 10000});
    await page.click('.modal.shareask [data-ok]');
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 1, null, {timeout: 15000});
    const one = (await songs(page))[0];
    assert(one.title === 'Shared Song - Some Band' && one.hash === sha256(pdf), 'the shared PDF: ' + JSON.stringify(one));
    assert((await fileHashes(page))[one.id] === sha256(pdf), 'the stored bytes are not the shared PDF');

    /* ?shared with an empty inbox does nothing */
    await page.goto(base + '?shared=1'); await sleep(800);
    assert(await page.locator('.modal').count() === 0 && (await songs(page)).length === 1, 'an empty inbox opened something');

    /* everything that is shared is taken: PDFs (one with no type and no ending), packages (one with no type either), text files
       and a file that is none of those */
    const chart = async word => { const p = await PDFDocument.create(); p.addPage([300, 300]).drawText(word, {x: 20, y: 150, size: 12}); return Buffer.from(await p.save()); };
    const inPack = [await chart('From the first package'), await chart('From the second package')];
    const pack = async (i, song) => {
      const z = new JSZip();
      z.file('files/s1.pdf', inPack[i], {createFolders: false});
      z.file('share.json', JSON.stringify({app: 'setlist-stand', kind: 'share', version: 1, saved: 'x', songs: [{id: 's1', song, artist: '', version: '', pages: 1, hash: sha256(inPack[i])}], setlist: null}));
      return (await z.generateAsync({type: 'nodebuffer'})).toString('base64');
    };
    const bare = await chart('No ending, no type'), named = await chart('Named');
    await share(page, {files: [
      {name: 'Named Chart.pdf', type: 'application/pdf', b64: named.toString('base64')},
      {name: 'Bare Chart', type: '', b64: bare.toString('base64')},
      {name: 'songs.zip', type: 'application/zip', b64: await pack(0, 'Packed One')},
      {name: 'more songs', type: '', b64: await pack(1, 'Packed Two')},
      {name: 'first.txt', type: 'text/plain', b64: Buffer.from('G      D\nMade up words').toString('base64')},
      {name: 'second.txt', type: 'text/plain', b64: Buffer.from('C\nOther words').toString('base64')},
      {name: 'picture.png', type: 'image/png', b64: Buffer.from('not a picture').toString('base64')}]});
    await page.goto(base + '?shared=1');
    const ask = page.locator('.modal.shareask'); await ask.waitFor({timeout: 30000});
    const asked = await ask.textContent();
    assert(asked.includes('Named Chart.pdf') && asked.includes('Bare Chart') && !/songs|txt|png/.test(asked), 'the question about the plain PDFs: ' + asked);
    await ask.locator('[data-ok]').click();
    for(const title of ['Packed One', 'Packed Two']){
      const dlg = page.locator('.modal [role=dialog]', {hasText: 'Import share package'}); await dlg.waitFor({timeout: 30000});
      assert((await dlg.textContent()).includes(title), 'the package question for ' + title + ': ' + await dlg.textContent());
      assert(!(await page.locator('.modal.pastebox').count()), 'the Paste box opened before the packages were handled');
      await dlg.locator('[data-ok]').click();
    }
    await page.locator('.modal.pastebox').waitFor({timeout: 30000});
    const said = await page.locator('#toast').textContent();
    assert(said.includes('Not a PDF or a package: picture.png.') && said.includes('Only the first text file was opened.'), 'the toast: ' + said);
    assert(await page.locator('.pastebox [data-text]').inputValue() === 'G      D\nMade up words', 'the first text file in the box');
    await page.keyboard.press('Escape');
    const titles = (await songs(page)).map(x => x.title).sort().join();
    assert(titles === 'Bare Chart,Named Chart,Packed One,Packed Two,Shared Song - Some Band', 'the songs after the share: ' + titles);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- ♯ ♭ ♮, and the pause before the pages are drawn (2026-12-21) ---------- */
async function signsAndPauseLoop(ctx){
  const rows = C.readChart('B♭   F♯m  E♭\nC♮ x').rows.map(r => r.text);
  assert(JSON.stringify(rows) === JSON.stringify(['Bb   F#m  Eb', 'Cn x']), 'readChart does not spell ♭ ♯ ♮ as b # n in the same columns: ' + JSON.stringify(rows));
  const s = await ctx.session();
  try{
    const {page} = s;
    await s.goto();
    await openBox(page);
    await fill(page, {text: 'B♭       F♯m\nOne ♮ two', song: 'E♭ Road', artist: 'The C♯ Band'});
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal').waitFor({state: 'detached', timeout: 15000});
    const made = (await songs(page))[0], lines = await storedText(page, made.id);
    for(const want of ['Eb Road Key: Bb', 'The C# Band', 'Bb F#m', 'One n two']) assert(lines.includes(want), `the chart lacks ${JSON.stringify(want)}; it reads:\n${lines.join('\n')}`);
    assert(!lines.join('').includes('?'), 'a sign was printed as "?":\n' + lines.join('\n'));

    /* typing quickly draws once it stops, not at every letter */
    await openBox(page);
    await fill(page, {text: 'G D\nHello there', song: 'Pause', artist: ''});
    await sleep(800);
    await page.evaluate(() => { const D = PDFLib.PDFDocument, create = D.create; window.__made = 0; D.create = function(...a){ window.__made++; return create.apply(this, a); }; });
    for(const sel of ['[data-text]', '[data-k=song]']){
      await page.evaluate(() => { window.__made = 0; });
      await page.locator('.pastebox ' + sel).press('End');
      await page.locator('.pastebox ' + sel).pressSequentially('abcdefghij', {delay: 30});
      await sleep(900);
      const n = await page.evaluate(() => window.__made);
      assert(n >= 1 && n <= 2, `ten letters typed in ${sel} made the chart ${n} times`);
    }
    /* Add tapped inside the pause still saves what is in the box */
    await page.locator('.pastebox [data-k=song]').fill('Quick Add');
    await page.locator('.pastebox [data-text]').fill('G D\nlast words typed');
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal').waitFor({state: 'detached', timeout: 15000});
    const quick = (await songs(page)).find(x => x.title === 'Quick Add');
    assert(quick && (await storedText(page, quick.id)).includes('last words typed'), 'Add within the pause did not save the current text');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- a section named with a letter is never the key (2026-12-30) ---------- */
const LETTER_TEXT = 'Verse A\nG  D\nwalking home again\n\nChorus B\nC  G\nthe lamps are lit';
/* [song, the pasted text, the key shown, taps up, the key then, the stored page under the title] */
const BOXED = [
  ['Letter Test', LETTER_TEXT, 'G', 2, 'A (+2)', ['Verse A', 'A E', 'walking home again', 'Chorus B', 'D A', 'the lamps are lit']],
  ['Numbered Test', 'Verse A1\nG  D\nwalking home again\nChorus B2\nC  G\nthe lamps are lit\nBridge (A1)\nD', 'G', 2, 'A (+2)',
    ['Verse A1', 'A E', 'walking home again', 'Chorus B2', 'D A', 'the lamps are lit', 'Bridge (A1)', 'E']],
  ['Listed Test', 'Chords: Am F C G\nKey: C\nC  G\nwalking home again', 'C', 2, 'D (+2)', ['Chords: Bm G D A', 'D A', 'walking home again']],
  ['Tuned Test', 'Tuning:\nE A D G B E\nKey: G\nG  D\nwalking home again', 'G', 0, 'G', ['Tuning:', 'E A D G B E', 'G D', 'walking home again']],
  ['Intro Test', 'Intro:\nAm F\n\nKey: C\n[Verse]\nC  G\nwalking home again', 'C', 2, 'D (+2)', ['Intro:', 'Bm G', '[Verse]', 'D A', 'walking home again']],
  ['Joined Test', 'G  D\nwalking home again\n|G|G|C|C|D|D|G|G|Em|Em|C|C|D|D|G|G7|C|C|G|\n[G D Em C]\n[G-D-Em-C]\nG,D,Em,C\nG–D–Em–C\nG/D/Em/C\n(G D Em C)x2', 'G', 2, 'A (+2)',
    ['A E', 'walking home again', '|A|A|D|D|E|E|A|A|F#m|F#m|D|D|E|E|A|A7|D|D|A|', '[A E F#m D]', '[A-E-F#m-D]', 'A,E,F#m,D', 'A–E–F#m–D', 'A/E/F#m/D', '(A E F#m D)x2']],
];
async function letterLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await s.goto();
    const key = () => page.locator('.pastebox [data-key]').textContent();
    for(const [song, text, at, up, then, want] of BOXED){
      await openBox(page);
      await fill(page, {text, song, artist: ''});
      assert(await key() === at, `${song}: the key of the pasted chart reads ${await key()}, not ${at}`);
      for(let i = 0; i < up; i++) await page.click('.pastebox [data-up]');
      assert(await key() === then, `${song}: ${up} up the key reads ${await key()}, not ${then}`);
      await page.click('.pastebox [data-ok]');
      await page.locator('.modal').waitFor({state: 'detached', timeout: 15000});
      const made = (await songs(page)).find(x => x.song === song);
      const lines = await storedText(page, made.id), all = [`${song} Key: ${then.split(' ')[0]}`, ...want];
      assert(JSON.stringify(lines) === JSON.stringify(all), `${song}: the stored chart reads:\n  ${lines.join('\n  ')}`);
    }
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- wide tab under chords, and section names at the foot of a page (2026-12-31) ---------- */
/* Every line of a chart PDF, page by page, with the columns it was DRAWN in (Courier: 0.6 of the size a letter, left margin 40).
   The heading and the "N / M" foot are left out. */
const drawnPages = (page, bytes) => page.evaluate(async bytes => {
  const doc = await pdfjsLib.getDocument({data: new Uint8Array(bytes)}).promise, out = [];
  for(let p = 1; p <= doc.numPages; p++){
    const tc = await (await doc.getPage(p)).getTextContent(), rows = new Map();
    for(const it of tc.items){
      if(!it.str.trim() || (tc.styles[it.fontName] || {}).fontFamily !== 'monospace') continue;
      const y = Math.round(it.transform[5]), col = Math.round((it.transform[4] - 40) / (it.transform[0] * 0.6));
      rows.set(y, [...(rows.get(y) || []), {col, s: it.str}]);
    }
    out.push([...rows.keys()].sort((a, b) => b - a).map(y => rows.get(y).sort((a, b) => a.col - b.col).reduce((l, i) => l.padEnd(i.col) + i.s, '').trimEnd()));
  }
  doc.destroy();
  return out;
}, bytes);
const storedBytes = (page, id) => page.evaluate(async id => {
  const S = await import(new URL('js/store.js', location.href).href);
  return [...new Uint8Array(await (await S.get('files', id)).arrayBuffer())];
}, id);

const STRINGS = ['e', 'B', 'G', 'D', 'A', 'E'];
/* six bars of 20 columns: "e|-----------------0-|...": bar lines at columns 1, 21, 41, 61, 81, 101 and 121 */
const TAB_BARS = STRINGS.map((n, i) => n + '|' + Array.from({length: 6}, (_, b) => `---${(i + b) % 4}---2`.padEnd(19, '-') + '|').join(''));
const at = list => list.reduce((l, [col, s]) => l.padEnd(col) + s, '');
const BAR_CHORDS = at([[2, 'G'], [22, 'Cadd9'], [42, 'D/F#'], [62, 'Em7'], [82, 'Am7'], [102, 'Dsus4']]);
const TAB_PLAIN = STRINGS.map(n => n + '|' + '-'.repeat(118));
const PLAIN_CHORDS = at([[2, 'G'], [40, 'Em'], [85, 'Cmaj7']]);      // Cmaj7 lies across column 88, where the page ends
const WIDE_TEXT = [BAR_CHORDS, ...TAB_BARS, 'the words under the tab stay', '', PLAIN_CHORDS, ...TAB_PLAIN].join('\n');
const WIDE_WANT = [
  BAR_CHORDS.slice(0, 82).trimEnd(), ...TAB_BARS.map(t => t.slice(0, 82)),        // cut after the bar line at column 81
  BAR_CHORDS.slice(82), ...TAB_BARS.map(t => t.slice(82)),
  'the words under the tab stay',
  PLAIN_CHORDS.slice(0, 85).trimEnd(), ...TAB_PLAIN.map(t => t.slice(0, 85)),     // no bar line: before the chord name, not through it
  'Cmaj7', ...TAB_PLAIN.map(t => t.slice(85)),
];

async function layoutLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await s.goto();
    await openBox(page);
    await fill(page, {text: WIDE_TEXT, song: 'Wide Tab', artist: ''});
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal').waitFor({state: 'detached', timeout: 15000});
    const made = (await songs(page)).find(x => x.song === 'Wide Tab');
    const got = (await drawnPages(page, await storedBytes(page, made.id))).flat();
    assert(JSON.stringify(got) === JSON.stringify(WIDE_WANT), 'chords over a wide tab did not wrap with it, column for column:\n  ' + got.join('\n  '));

    /* a section name never stays alone at the foot of a page, at any height on it */
    const filler = 'Filler line\n', tall = Array.from({length: 60}, (_, i) => `e|---${i % 10}-------|`).join('\n');
    const CASES = [
      ['a blank line after the name', '[Chorus]\n\nG   C\nla la la\n' + 'more words\n'.repeat(5), 20, 44],
      ['two names', '[Verse]\n\n[Chorus]\n\nG   C\nla la la\n' + 'more words\n'.repeat(5), 20, 44],
      ['a tab taller than a page', '[Solo]\n\n' + tall, 0, 40],
    ];
    const bad = [];
    for(const [what, tail, from, to] of CASES){
      const made = await page.evaluate(async ([tail, filler, from, to]) => {
        const {readChart} = await import(new URL('js/chordtext.js', location.href).href), {makeChartPdf} = await import(new URL('js/chordpdf.js', location.href).href);
        const out = [];
        for(let n = from; n <= to; n++){
          const rows = readChart(filler.repeat(n) + '\n' + tail).rows;
          out.push({n, lines: rows.filter(r => r.kind !== 'blank').length, bytes: [...(await makeChartPdf({song: 'X', rows, size: 16})).bytes]});
        }
        return out;
      }, [tail, filler, from, to]);
      for(const m of made){
        const pages = await drawnPages(page, m.bytes), all = pages.flat();
        if(all.length !== m.lines) bad.push(`${what}, ${m.n} lines above: ${all.length} lines drawn of ${m.lines}`);
        pages.forEach((p, i) => {
          if(!p.length) bad.push(`${what}, ${m.n} lines above: page ${i + 1} is empty`);
          else if(/^\[.*\]$/.test(p.at(-1))) bad.push(`${what}, ${m.n} lines above: page ${i + 1} ends with ${p.at(-1)}`);
          const solo = p.indexOf('[Solo]');
          if(solo >= 0 && p.length - solo - 1 < 2) bad.push(`${what}, ${m.n} lines above: only ${p.length - solo - 1} lines of the tab under its name`);
        });
      }
    }
    assert(!bad.length, bad.slice(0, 12).join('\n  '));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* A chord far to the right of a short tab: the stretches between them draw nothing, so they leave no empty lines either. */
async function farChordLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await s.goto();
    await openBox(page);
    await fill(page, {text: 'G' + ' '.repeat(1899) + 'D\ne|--0--|\nwords after the tab', song: 'Far Chord', artist: ''});
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal').waitFor({state: 'detached', timeout: 15000});
    const made = (await songs(page)).find(x => x.song === 'Far Chord');
    const at = await page.evaluate(async bytes => {
      const doc = await pdfjsLib.getDocument({data: new Uint8Array(bytes)}).promise, out = {pages: doc.numPages};
      for(const it of (await (await doc.getPage(1)).getTextContent()).items) if(['G', 'D', 'e|--0--|'].includes(it.str.trim())) out[it.str.trim()] = it.transform[5];
      doc.destroy();
      return out;
    }, await storedBytes(page, made.id));
    const line = at.G - at['e|--0--|'];
    assert(at.pages === 1 && line > 0 && at.D !== undefined, 'the chart does not hold both chords and the tab: ' + JSON.stringify(at));
    assert(at['e|--0--|'] - at.D < 2.5 * line, `the far chord is ${Math.round((at['e|--0--|'] - at.D) / line)} lines under the tab`);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

export const loops = [
  {name: 'pastechords 12: chords over a wide tab wrap with it at the same columns, at a bar line, never through a chord; a section name is never left alone at the foot of a page', run: layoutLoop},
  {name: 'pastechords 13: a chord far to the right over a short tab leaves no run of empty lines', run: farChordLoop},
  {name: 'pastechords 5: ♯ ♭ ♮ are read and printed as # b n, never "?"; quick typing draws the pages once, and Add inside that pause saves the current text', run: signsAndPauseLoop},
  {name: 'pastechords 6: chords that end in a bracket and every common spelling are read, moved, listed, simplified and given the right key and capo shapes', run: spellingLoop},
  {name: 'pastechords 7: labels in front and chords written together are read and moved, words stay words, and a line left behind is noticed', run: joinedLoop},
  {name: 'pastechords 8: moved chords are named by their place in the new key, in every key and every move at the right pitch', run: namingLoop},
  {name: 'pastechords 9: "Key:" lines in words, key changes, a second capo and {chorus} are kept; "by" in a title does not cut the name', run: keyLineLoop},
  {name: 'pastechords 10: a chart with brackets, labels, chords written together and a key change is moved on the stored PDF, and the line left behind is said', run: movedLoop},
  {name: 'pastechords 11: on the stored PDF "Verse A" and "Chorus B2" keep their names, a list of chords, a tuning or an intro does not take the "Key:" line\'s place, and bracketed, comma, dash and long unspaced runs of chords all move', run: letterLoop},
  {name: 'pastechords 1: the chord reader and transposer agree with a table written by hand (chord lines, chords moved, keys, names from page titles, ChordPro, Ultimate Guitar markup, capo notes, the key beside a capo, shape costs, the easiest capo)', run: unitLoop},
  {name: 'pastechords 2: Paste chords stores a chart PDF that reads back as the hand-written transposed chart, in one write; the same paste again asks about the duplicate; Cancel, Escape and no name write nothing', run: pasteLoop},
  {name: 'pastechords 3: Share to ChartShark: the worker keeps a share in its inbox and the app shows shared text in Paste chords, explains a web address, adds a shared PDF byte for byte, and empties the inbox', run: shareLoop},
  {name: 'pastechords 4: Try a capo on a chart in the library (row menu and viewer button): the chart is read back, it opens at the chart\'s own capo, Easiest capo works when pressed and the version follows the capo, Cancel writes nothing, Add is one write of a new song in the same collections with the hand-written chord lines, and the original never changes', run: capoLoop},
];
