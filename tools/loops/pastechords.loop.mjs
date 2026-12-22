/*
 * Paste chords and Share to ChartShark.
 *
 * What is closed here:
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
import {assert, sleep, idbAll, fileHashes, sha256, snapshot, diff, PDFDocument, ROOT} from './harness.mjs';
import {openShareMenu} from './harness.mjs';
import {songAct} from './songrow.mjs';
import path from 'node:path';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

const C = await import(pathToFileURL(path.join(ROOT, 'js', 'chordtext.js')).href);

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

const TX_PROBE = () => {
  window.__tx = [];
  const tx = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function(names, mode, ...rest){
    window.__tx.push({stores: (typeof names === 'string' ? [names] : Array.from(names)).sort(), mode: mode || 'readonly'});
    return tx.call(this, names, mode, ...rest);
  };
};
const writes = page => page.evaluate(() => window.__tx.filter(t => t.mode === 'readwrite'));
const songs = async page => Object.values(await idbAll(page, 'songs')).filter(s => !s.deleted);
async function storedText(page, id){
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
async function openBox(page){
  await page.click('#tLib');
  await openShareMenu(page, 'paste');
  await page.locator('.modal.pastebox').waitFor();
}
async function fill(page, {text, song, artist, up = 0}){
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
      if(how === 'cancel') await page.click('.pastebox [data-x]'); else await page.keyboard.press('Escape');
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
    await page.click('.pastebox [data-x]');

    /* no song name: said, nothing written */
    await openBox(page);
    await fill(page, {text: 'G D\nHello there', song: '', artist: ''});
    await page.evaluate(() => { window.__tx.length = 0; });
    await page.click('.pastebox [data-ok]');
    await page.locator('.pastebox [data-err]:not([hidden])').waitFor();
    assert(!(await writes(page)).length, 'a chart with no name was written');
    await page.keyboard.press('Escape');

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
const share = (page, {title = '', text = '', url = '', files = []}) => page.evaluate(async ({title, text, url, files}) => {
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

export const loops = [
  {name: 'pastechords 5: ♯ ♭ ♮ are read and printed as # b n, never "?"; quick typing draws the pages once, and Add inside that pause saves the current text', run: signsAndPauseLoop},
  {name: 'pastechords 1: the chord reader and transposer agree with a table written by hand (chord lines, chords moved, keys, names from page titles, ChordPro, Ultimate Guitar markup, capo notes, the key beside a capo, shape costs, the easiest capo)', run: unitLoop},
  {name: 'pastechords 2: Paste chords stores a chart PDF that reads back as the hand-written transposed chart, in one write; the same paste again asks about the duplicate; Cancel, Escape and no name write nothing', run: pasteLoop},
  {name: 'pastechords 3: Share to ChartShark: the worker keeps a share in its inbox and the app shows shared text in Paste chords, explains a web address, adds a shared PDF byte for byte, and empties the inbox', run: shareLoop},
  {name: 'pastechords 4: Try a capo on a chart in the library (row menu and viewer button): the chart is read back, it opens at the chart\'s own capo, Easiest capo works when pressed and the version follows the capo, Cancel writes nothing, Add is one write of a new song in the same collections with the hand-written chord lines, and the original never changes', run: capoLoop},
];
