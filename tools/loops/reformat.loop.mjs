/*
 * Reformat (the song menu's Reformat item: js/reformat.js, js/chartscan.js, js/pdftext.js, js/ocr.js, js/chordfix.js, js/chordswap.js,
 * js/chordpanel.js, js/pasteimport.js with a `target`, saveNewVersionBytes() in js/library.js).
 *
 * Every PDF is made here at run time with pdf-lib (no binary fixtures, no music): a typed chart in Courier whose chords sit over
 * hand-picked letters, and a PICTURE chart (a canvas drawn in the page, as a PNG, in a PDF with no text layer at all).
 * Closed loops: what the screen put in the box is read back and compared with a text written by hand; what Save stored is read
 * from IndexedDB (every record, the SHA-256 of every PDF) and the stored PDF is read again with pdf.js; all of it again after a
 * reload and after Back up -> wipe -> Restore.
 *
 *  reformat 1  a typed chart: junk lines gone, a misread "Cc" fixed (with the note), every chord over the letter it was over,
 *              Simplify chords, Save as new version = ONE write; same id, setlist still plays it, ONE archived copy with the
 *              ORIGINAL bytes and its marks; the stored PDF holds the simplified chart and the title once; reload; backup round trip
 *  reformat 2  Cancel and Escape (box, with and without an edit) change nothing: every store is identical, nothing written
 *  reformat 3  a picture chart: asked first (Cancel and Escape change nothing), "Reading page" box with Cancel (nothing changed, the
 *              app goes on working), then read: the words and most chords are in the box; Save keeps the original in Archived;
 *              a 13-page picture is refused plainly with nothing changed
 *  reformat 4  a song edited or deleted while the box is open (this tab or another) is not written over: nothing written, said so
 *  reformat 5  a chart of a typed page 1 and a picture-only page 2 is asked first and read whole: the words of BOTH pages are in the box and
 *              in the saved PDF
 *  reformat 6  "Hallelujah" by Leonard Cohen: the heading's title and artist are left out of the text, the chorus line "Hallelujah," (with
 *              its chords) and a "4/4" line are kept; the "1 / 2" foot of a two-page chart made by Paste chords is left out; Try a capo
 *              on that chart keeps the chorus line too
 *  reformat 7  the reader's language file cannot be loaded (404, and not in the worker's cache): a picture chart ends within 30 s with a
 *              plain toast, nothing written, the app still works
 *  reformat 8  Try a capo on a picture chart (Jonathan, 2026-12-20): the question is titled Try a capo (Cancel and Escape change nothing), Cancel
 *              while reading changes nothing, then the capo box opens with most of the chords, no capo picked until Easiest capo is pressed, and the "check the
 *              chords" note; Cancel writes nothing; Add makes ONE new song and the scan's song, PDF bytes and marks are unchanged
 *  reformat 13 a small "7" lowered within a chord line goes to its chord beside "Am" or "Bb"
 *  reformat 12 words set smaller and close under the chords (14/11/13, 14/10/12, 16/12/14 points): a hyphen, a "7", the "m" of
 *              "I'm" and a comma that start where a chord ends stay in the words
 * (An archived song has no Reformat item: `--only "song menu"` reads the menu of a live and of an archived song.)
 */
import fs from 'node:fs';
import path from 'node:path';
import {FIX, assert, sleep, sha256, idbAll, snapshot, diff, backupNow, restoreZip, wipe, openShareMenu, throwAway, PDFLib, PDFDocument} from './harness.mjs';
import {cacheName, precachePaths, waitInstalled, missing404, intercept, until} from './site-copy.mjs';
import {songAct, songDelete} from './songrow.mjs';

const {StandardFonts} = PDFLib;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const clearToast = page => page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
async function waitToast(page, re, ms = 20000){
  await page.waitForFunction(src => new RegExp(src).test(document.querySelector('#toast').textContent), re.source, {timeout: ms})
    .catch(async () => { throw new Error(`toast ${re} did not show; toast is "${await page.locator('#toast').textContent()}"`); });
  return page.locator('#toast').textContent();
}
const expectSame = (a, b, what) => { const d = diff(a, b, '', [], 20); assert(!d.length, `${what}: ${d.length} difference(s):\n    ` + d.join('\n    ')); };
const noModal = (page, ms = 8000) => page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: ms});
const inStore = (page, fn, arg) => page.evaluate(`(async () => {
  const S = await import(new URL('js/store.js', location.href).href);
  return (${fn.toString()})(S, ${JSON.stringify(arg === undefined ? null : arg)});
})()`);

/* A session that lists every readwrite transaction (window.__tx, one "store+store" string each) so "ONE write" and "no write" can be asserted. */
async function session(ctx){
  const s = await ctx.session();
  await s.context.addInitScript(() => {
    window.__tx = [];
    const tx = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(names, mode, ...rest){
      const t = tx.call(this, names, mode, ...rest);
      if(mode === 'readwrite') window.__tx.push((typeof names === 'string' ? [names] : Array.from(names)).sort().join('+'));
      return t;
    };
  });
  await s.goto();
  return s;
}
const writes = page => page.evaluate(() => window.__tx.slice());
const resetWrites = page => page.evaluate(() => { window.__tx.length = 0; });

/* ---------- the PDFs, made here ---------- */
/* One page, Courier 12 (7.2 pt a letter), left edge x = 54. Chords sit over the letters named in the comments. */
const LEFT = 54;
const CHART_LINES = [
  [740, 'Test Song', 22],                                       // the title, big
  [715, 'Ultimate Guitar Tabs'],                                // a web page's own name: junk
  [690, '[Verse 1]'],
  [674, 'Cmaj7    G/B'],                                        // Cmaj7 over H, G/B over k
  [658, 'Hello darkness my old friend'],
  [642, 'Am7     Dsus4'],                                       // Am7 over I, Dsus4 over e
  [626, "I've come to talk with you again"],
  [594, '[Chorus]'],
  [578, 'Cc      Am7'],                                         // a scan's "Cc" for C: over S; Am7 over l
  [562, 'Silence like a cancer grows'],
  [100, 'x32010'],                                              // the fingering of a chord: junk
  [60, 'Page 1 of 3'],                                          // a print's footer: junk
  [44, '12/18/26, 3:04 PM'],
];
async function typedChart(){
  const doc = await PDFDocument.create(), page = doc.addPage([612, 792]), font = await doc.embedFont(StandardFonts.Courier);
  for(const [y, text, size = 12] of CHART_LINES) page.drawText(text, {x: LEFT, y, size, font});
  return Buffer.from(await doc.save());
}
/* What the box must hold, by hand: no title (the chart's own heading prints it), no junk, "Cc" read as C, every chord in the column it was in. */
const WANT_BOX = ['[Verse 1]', 'Cmaj7    G/B', 'Hello darkness my old friend', 'Am7     Dsus4', "I've come to talk with you again",
  '[Chorus]', 'C       Am7', 'Silence like a cancer grows'];
const WANT_OVER = [['Cmaj7', 'H'], ['G/B', 'k'], ['Am7', 'I'], ['Dsus4', 'e'], ['C', 'S'], ['Am7', 'l']];
/* After Simplify chords: Cmaj7 -> C, G/B -> G, Am7 -> Am, Dsus4 -> D (C stays). The stored page, line by line. */
const WANT_PDF = ['[Verse 1]', 'C G', 'Hello darkness my old friend', 'Am D', "I've come to talk with you again", '[Chorus]', 'C Am', 'Silence like a cancer grows'];

/* A picture chart: lines drawn on a canvas in the page, as PNG bytes. Each line: [chords as [name, index of the word it is over], words]. */
const SCAN = [
  [[['C', 0], ['G', 2], ['Am', 4]], 'Hello darkness my old friend'],
  [[['F', 0], ['C', 3]], 'Because a vision softly creeping'],
  [[['G', 0], ['Am', 2], ['F', 4]], 'Left its seeds while I was sleeping'],
];
async function pngOf(page, kind){
  const lines = kind === 'second' ? SCAN2 : SCAN;
  const b64 = await page.evaluate(([kind, SCAN]) => {
    const c = document.createElement('canvas'), x = c.getContext('2d');
    if(kind === 'blank'){ c.width = 200; c.height = 260; x.fillStyle = '#fff'; x.fillRect(0, 0, 200, 260); x.fillStyle = '#ccc'; x.fillRect(20, 20, 160, 6); return c.toDataURL('image/png').split(',')[1]; }
    c.width = 1275; c.height = 1650;                                  // 612 x 792 pt at 150 dpi
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.fillStyle = '#000'; x.font = 'bold 36px "DejaVu Sans Mono", "Liberation Mono", "Courier New", monospace'; x.textBaseline = 'alphabetic';
    let y = 220;
    for(const [chords, words] of SCAN){
      const ws = words.split(' ');
      for(const [name, i] of chords) x.fillText(name, 110 + x.measureText(ws.slice(0, i).join(' ') + (i ? ' ' : '')).width, y);
      x.fillText(words, 110, y + 52);
      y += 190;
    }
    return c.toDataURL('image/png').split(',')[1];
  }, [kind, lines]);
  return Buffer.from(b64, 'base64');
}
/* The second page of reformat 5: other words, so each page's words can be told apart in the box. */
const SCAN2 = [
  [[['Em', 0], ['D', 3]], 'Sailing over midnight water'],
  [[['C', 0], ['G', 3]], 'Lanterns glowing in the harbor'],
  [[['Am', 0], ['F', 2]], 'Morning finds the quiet shore'],
];
async function pictureChart(page, pages = 1, kind = 'chart'){
  const doc = await PDFDocument.create(), img = await doc.embedPng(await pngOf(page, kind));
  for(let i = 0; i < pages; i++){ const p = doc.addPage([612, 792]); p.drawImage(img, {x: 0, y: 0, width: 612, height: 792}); }
  return Buffer.from(await doc.save());
}

/* A black-and-white scan of SCAN2's words as the bits of an image mask: 0 paints, 1 lets the paper show. {w, h, b64} */
const maskBits = page => page.evaluate(SCAN => {
  const w = 1275, h = 1650, c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
  x.fillStyle = '#000'; x.font = 'bold 36px "DejaVu Sans Mono", "Liberation Mono", "Courier New", monospace';
  let y = 220;
  for(const [chords, words] of SCAN){
    const ws = words.split(' ');
    for(const [name, i] of chords) x.fillText(name, 110 + x.measureText(ws.slice(0, i).join(' ') + (i ? ' ' : '')).width, y);
    x.fillText(words, 110, y + 52);
    y += 190;
  }
  const d = x.getImageData(0, 0, w, h).data, row = Math.ceil(w / 8), bits = new Uint8Array(row * h);
  for(let j = 0; j < h; j++) for(let i = 0; i < w; i++) if(d[(j * w + i) * 4] > 128) bits[j * row + (i >> 3)] |= 128 >> (i & 7);
  let t = ''; for(let i = 0; i < bits.length; i += 30000) t += String.fromCharCode(...bits.subarray(i, i + 30000));
  return {w, h, b64: btoa(t)};
}, SCAN2);

/* ---------- the app ---------- */
async function addPdfs(page, items){
  await page.click('#tLib');
  const n0 = await page.locator('#libList [data-open]').count();
  await page.setInputFiles('#file', items.map(i => ({name: i.name, mimeType: 'application/pdf', buffer: i.buf})));
  await page.waitForFunction(n => document.querySelectorAll('#libList [data-open]').length === n, n0 + items.length, {timeout: 20000});
  const songs = Object.values(await idbAll(page, 'songs'));
  return items.map(i => songs.find(x => x.hash === sha256(i.buf)).id);
}
const pen = (id, y) => ({id, t: 'pen', c: '#d62828', w: .003, p: [[.2, y], [.4, y + .01], [.6, y + .02]], updated: 100});

/* Every line of the stored PDF, top to bottom, as pdf.js reads it. */
async function storedText(page, id){
  return page.evaluate(async id => {
    const db = await new Promise((ok, no) => { const r = indexedDB.open('setlist-stand'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    const blob = await new Promise(ok => { const q = db.transaction('files').objectStore('files').get(id); q.onsuccess = () => ok(q.result); });
    db.close();
    const doc = await pdfjsLib.getDocument({data: new Uint8Array(await blob.arrayBuffer())}).promise, lines = [];
    for(let p = 1; p <= doc.numPages; p++){
      const tc = await (await doc.getPage(p)).getTextContent(), rows = new Map();
      for(const it of tc.items){ if(!it.str.trim()) continue; const y = Math.round(it.transform[5]); rows.set(y, [...(rows.get(y) || []), it]); }
      for(const y of [...rows.keys()].sort((a, b) => b - a)) lines.push(rows.get(y).sort((a, b) => a.transform[4] - b.transform[4]).map(i => i.str).join(' ').replace(/\s+/g, ' ').trim());
    }
    doc.destroy();
    return lines;
  }, id);
}

/* Reformat from the song's menu. */
async function startReformat(page, id){
  await page.click('#tLib');
  await clearToast(page);
  await songAct(page, 'reformat', id);
}
/* The Reformat box is up and has drawn its first picture of the pages. */
async function boxUp(page, ms = 30000){
  await page.locator('.modal.pastebox').waitFor({timeout: ms});
  await page.waitForFunction(() => document.querySelectorAll('.pastebox [data-prev] canvas').length > 0, null, {timeout: 15000});
}
const boxText = page => page.locator('.pastebox [data-text]').inputValue();
const nonBlank = t => t.split('\n').map(l => l.replace(/\s+$/, '')).filter(l => l.trim());
/* [chord, the letter of the words line under its first column] for every chord line followed by a words line */
function chordsOver(text, known){
  const L = text.split('\n'), out = [];
  for(let i = 0; i + 1 < L.length; i++){
    const toks = [...L[i].matchAll(/\S+/g)];
    if(!toks.length || !toks.every(t => known.includes(t[0]))) continue;
    for(const t of toks) out.push([t[0], L[i + 1][t.index] || '']);
  }
  return out;
}
const spine = async page => ({heading: await page.textContent('.modal.pastebox h2'), ok: await page.textContent('.pastebox [data-ok]'), namesHidden: await page.locator('.pastebox .pastenames').isHidden()});

/* Everything a Reformat save must have changed in `after`, and nothing else; returns the archived copy's id. */
function checkSaved(before, after, A, {days, what}){
  const P = what + ': ';
  const fresh = Object.keys(after.songs).filter(k => !(k in before.songs));
  assert(fresh.length === 1, P + `${fresh.length} new song records, expected exactly one (the old chart): ` + fresh.join(', '));
  const O = fresh[0], a0 = before.songs[A], a1 = after.songs[A], o = after.songs[O];
  assert(!a1.deleted && !a1.archived, P + 'the song is archived or deleted');
  for(const k of ['song', 'artist', 'version', 'title', 'colls', 'added']) assert(JSON.stringify(a1[k]) === JSON.stringify(a0[k]), P + `the song's ${k} changed: ${JSON.stringify(a0[k])} -> ${JSON.stringify(a1[k])}`);
  assert(a1.hash === after.files[A] && a1.hash !== a0.hash, P + 'the song\'s hash is not that of its new PDF: ' + a1.hash);
  assert(a1.updated > a0.updated, P + 'the song was not stamped newer');
  assert(!('crop' in a1), P + 'the song kept a crop');
  /* the old chart: archived, the ORIGINAL bytes, the details, a dated version, the live marks under its own id */
  assert(o.archived === true && o.hash === a0.hash && after.files[O] === before.files[A] && before.files[A] === a0.hash, P + `the archived copy does not hold the original bytes (${after.files[O]} vs ${before.files[A]})`);
  const tag = /old (\d{4}-\d\d-\d\d)$/.exec(o.version || '');
  assert(tag && days.includes(tag[1]), P + `the archived copy's version ${JSON.stringify(o.version)}`);
  assert(o.song === a0.song && o.artist === a0.artist && o.pages === a0.pages, P + 'the archived copy\'s details: ' + JSON.stringify(o));
  const was = Object.keys(before.ink).filter(k => k.startsWith(A + ':'));
  const withMarks = was.filter(k => before.ink[k].strokes.some(x => !x.deleted));
  for(const k of was){
    const pn = k.split(':')[1], live = before.ink[k].strokes.filter(x => !x.deleted);
    if(live.length) expectSame(live, (after.ink[O + ':' + pn] || {}).strokes, P + `the marks moved to the archived copy, page ${pn}`);
    const r = after.ink[k];
    if(+pn <= a1.pages) for(const x of (r ? r.strokes : [])) assert(x.deleted === true, P + `a live mark stayed on the new chart, page ${pn}: ` + JSON.stringify(x).slice(0, 120));
  }
  assert(Object.keys(after.ink).filter(k => k.startsWith(O + ':')).length === withMarks.length, P + 'the archived copy has marks on other pages than the chart did');
  /* nothing else: setlists, other songs, their PDFs and marks */
  expectSame(before.sets, after.sets, P + 'the setlists');
  const others = snap => ({songs: Object.fromEntries(Object.entries(snap.songs).filter(([k]) => k !== A && k !== O)), files: Object.fromEntries(Object.entries(snap.files).filter(([k]) => k !== A && k !== O)),
    ink: Object.fromEntries(Object.entries(snap.ink).filter(([k]) => !k.startsWith(A + ':') && !k.startsWith(O + ':')))});
  expectSame(others(before), others(after), P + 'the rest of the library');
  return O;
}

export const loops = [

/* a typed chart through the whole Reformat screen, saved; then read back every way there is */
{name: 'reformat 1: a typed chart is read, cleaned, simplified and saved as the New version (one write, old chart in Archived)', async run(ctx){
  const s = await session(ctx), page = s.page;
  try{
    const original = await typedChart();
    const [A, B] = await addPdfs(page, [{name: 'Test Song.pdf', buf: original}, {name: 'one-page.pdf', buf: fs.readFileSync(path.join(FIX, 'one-page.pdf'))}]);
    await inStore(page, async (S, [A, B, p1, p2]) => {
      const a = await S.get('songs', A); Object.assign(a, {song: 'Test Song', artist: 'Some Band', crop: {all: {x: .05, y: .04, w: .9, h: .92}}}); await S.saveSong(a);
      await S.putInk(A, 1, [p1, {id: 'n1', t: 'text', x: .5, y: .3, text: 'Slowly', size: .018, c: '#1f5fd6', updated: 101}]);
      await S.putInk(B, 1, [p2]);
      await S.saveSet({id: 'gig', name: 'Gig', items: [{type: 'song', id: B}, {type: 'song', id: A}], created: 1});
    }, [A, B, pen('p1', .2), pen('p2', .5)]);
    await s.goto();
    const before = await snapshot(page), title = 'Test Song - Some Band';
    assert(before.songs[A].title === title && before.files[A] === sha256(original), 'set-up: ' + before.songs[A].title);

    /* the box */
    await startReformat(page, A);
    await boxUp(page);
    const sp = await spine(page);
    assert(sp.heading === 'Reformat' && sp.ok === 'Save as new version' && sp.namesHidden, 'the box is not the Reformat box: ' + JSON.stringify(sp));
    const text = await boxText(page);
    assert(!/ultimate|page 1 of 3|12\/18\/26|x32010/i.test(text), 'a junk line is still in the box:\n' + text);
    const lines = nonBlank(text);
    if(lines[0] === 'Test Song') lines.shift();                // the chart's own heading prints the title; a copy at the top of the text is not wrong, a second one in the PDF is (below)
    expectSame(WANT_BOX, lines, 'the text in the box');
    expectSame(WANT_OVER, chordsOver(text, ['Cmaj7', 'G/B', 'Am7', 'Dsus4', 'C']), 'the letter under each chord');
    const note = (await page.locator('.pastebox [role=note]').allTextContents()).join(' ');
    assert(/1 chord name was misread and fixed/.test(note), 'the note about the repaired chord: ' + JSON.stringify(note));

    /* Simplify chords */
    await page.locator('.pastebox [data-chords] summary').click();
    const names = await page.locator('.pastebox [data-chordgrid] input').evaluateAll(is => is.map(i => i.dataset.name));
    assert(names.join() === 'Cmaj7,G/B,Am7,Dsus4,C', 'the Chords panel lists ' + names.join());
    await page.click('.pastebox [data-simplify]');
    const boxes = await page.locator('.pastebox [data-chordgrid] input').evaluateAll(is => Object.fromEntries(is.map(i => [i.dataset.name, i.value])));
    expectSame({Cmaj7: 'C', 'G/B': 'G', Am7: 'Am', Dsus4: 'D', C: ''}, boxes, 'the Play as boxes after Simplify');
    assert(await boxText(page) === text, 'Simplify changed the text in the box (it must only fill the Play as boxes)');

    /* Save: ONE write */
    await resetWrites(page);
    const days = [today()];
    await page.click('.pastebox [data-ok]');
    const msg = await waitToast(page, /^New version in place/);
    days.push(today());
    assert(msg === 'New version in place. The old one is in Archived. Its crop was cleared.', 'toast: ' + msg);
    await noModal(page); await sleep(300);
    const w = await writes(page);
    assert(w.length === 1 && w[0] === 'files+ink+songs', 'Save wrote in ' + JSON.stringify(w) + ' (expected ONE files+ink+songs transaction)');
    const after = await snapshot(page);
    const O = checkSaved(before, after, A, {days, what: 'after Save'});
    /* the stored PDF, read again: the simplified chart, the title once */
    const checkPdf = async when => {
      const got = await storedText(page, A);
      assert(got.slice(-WANT_PDF.length).join('\n') === WANT_PDF.join('\n'), when + ': the stored PDF reads\n    ' + got.join('\n    ') + '\n  expected the last lines to be\n    ' + WANT_PDF.join('\n    '));
      const head = got.slice(0, got.length - WANT_PDF.length);
      assert(got.filter(l => l.includes('Test Song')).length === 1 && head.length >= 1 && head[0].startsWith('Test Song'), when + ': the title is not there exactly once, at the top: ' + JSON.stringify(head));
      assert(!/ultimate|page 1 of 3|12\/18\/26|x32010|Cc/i.test(got.join('\n')), when + ': junk or the misread chord is in the PDF');
      assert(!got.some(l => /maj7|sus|\/B|Am7/.test(l)), when + ': a chord that Simplify made plain is still printed: ' + got.join(' | '));
      return got;
    };
    const pdfLines = await checkPdf('after Save');
    assert((await storedText(page, O)).join('\n').includes('Hello darkness my old friend'), 'the archived copy\'s PDF cannot be read back');

    /* the setlist plays the new chart; the old copy is in Archived */
    const play = async when => {
      await page.click('#tSets');
      await page.click('#view [data-set="gig"]');
      await page.waitForSelector('#view [data-playat="1"]');
      await page.click('#view [data-playat="1"]');
      await page.waitForFunction(t => document.querySelector('#viewer').classList.contains('on') && document.querySelector('#vTitle').textContent === t && !!document.querySelector('#stage .ink'), title, {timeout: 8000})
        .catch(async () => { throw new Error(when + ': the setlist does not play ' + title + '; the viewer says "' + await page.locator('#vTitle').textContent() + '"'); });
      await page.click('#vBack');
      await page.waitForFunction(() => !document.querySelector('#viewer').classList.contains('on'), null, {timeout: 5000});
      await page.click('#tLib');
      await page.locator('#showArch').setChecked(true);
      await page.waitForSelector(`#libList [data-open="${O}"]`);
      const row = await page.evaluate(id => document.querySelector(`#libList [data-open="${id}"] .t`).textContent, O);
      assert(/^Test Song \(old \d{4}-\d\d-\d\d\) - Some Band$/.test(row), when + ': the Archived row is ' + row);
      await page.locator('#showArch').setChecked(false);
      assert(!(await page.locator(`#libList [data-open="${O}"]`).count()), when + ': the old chart shows in the Library');
    };
    await play('after Save');

    /* reload */
    await s.goto();
    expectSame(after, await snapshot(page), 'the library after a reload');
    await checkPdf('after a reload');
    await play('after a reload');

    /* Back up -> wipe -> Restore */
    const want = await snapshot(page);
    const {file} = await backupNow(page);
    await page.goto(s.base + 'css/app.css');
    await wipe(page);
    await s.goto();
    assert(!Object.keys((await snapshot(page)).songs).length, 'the database is not empty after the wipe');
    await restoreZip(page, file);
    const back = await snapshot(page);
    expectSame(want, back, 'the library after Back up -> wipe -> Restore');
    checkSaved(before, back, A, {days, what: 'after a backup round trip'});
    const again = await checkPdf('after a backup round trip');
    assert(again.join('\n') === pdfLines.join('\n'), 'the stored PDF reads differently after a backup round trip');
    await play('after a backup round trip');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

/* Cancel and Escape, in the box (also after typing, after Simplify) change nothing: no write, every store identical */
{name: 'reformat 2: Cancel and Escape in the box change nothing', async run(ctx){
  const s = await session(ctx), page = s.page;
  try{
    const [A] = await addPdfs(page, [{name: 'Test Song.pdf', buf: await typedChart()}]);
    await inStore(page, async (S, [A, p1]) => { await S.putInk(A, 1, [p1]); await S.saveSet({id: 'gig', name: 'Gig', items: [{type: 'song', id: A}], created: 1}); }, [A, pen('p1', .2)]);
    await s.goto();
    const before = await snapshot(page);
    for(const [how, edit] of [['cancel', false], ['escape', false], ['cancel', true], ['escape', true]]){
      await startReformat(page, A);
      await boxUp(page);
      if(edit){
        await page.locator('.pastebox [data-text]').fill((await boxText(page)) + '\nExtra words');
        await page.locator('.pastebox [data-chords] summary').click();
        await page.click('.pastebox [data-simplify]');
        await page.click('.pastebox [data-up]');
        await sleep(500);
      }
      await resetWrites(page);
      if(edit) await throwAway(page, how);      // changed text: the box asks "Throw away this chart?"
      else if(how === 'cancel') await page.click('.pastebox [data-x]'); else await page.keyboard.press('Escape');
      await noModal(page); await sleep(300);
      assert(!(await writes(page)).length, `${how}${edit ? ' after editing' : ''}: something was written: ` + JSON.stringify(await writes(page)));
      expectSame(before, await snapshot(page), `the library after ${how}${edit ? ' after editing' : ''}`);
    }
    /* the box can be opened again (it was closed, not left half open) */
    await startReformat(page, A);
    await boxUp(page);
    await page.click('.pastebox [data-x]'); await noModal(page);
    await s.goto();
    expectSame(before, await snapshot(page), 'the library after a reload');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

/* a picture chart: the question, the waiting box, its Cancel, then the words; and a 13-page picture is refused */
{name: 'reformat 3: a picture chart is read on the tablet; Cancel changes nothing; 13 pages are refused', async run(ctx){
  const s = await session(ctx), page = s.page;
  try{
    const scan = await pictureChart(page), big = await pictureChart(page, 13, 'blank');
    const [P, Q] = await addPdfs(page, [{name: 'Scan Song.pdf', buf: scan}, {name: 'Big Scan.pdf', buf: big}]);
    await inStore(page, async (S, [P, p1]) => { await S.putInk(P, 1, [p1]); await S.saveSet({id: 'gig', name: 'Gig', items: [{type: 'song', id: P}], created: 1}); }, [P, pen('p1', .8)]);
    await s.goto();
    const before = await snapshot(page);

    /* the question: Cancel and Escape change nothing, and no reading starts */
    for(const how of ['cancel', 'escape']){
      await startReformat(page, P);
      await page.locator('.modal [data-ok]').waitFor({timeout: 15000});
      const q = (await page.locator('.modal .box p').first().textContent()).replace(/\s+/g, ' ');
      assert(/is a picture/.test(q) && /gets some chords wrong/.test(q) && (await page.locator('.modal [data-ok]').textContent()) === 'Read the picture', 'the picture question: ' + q);
      await resetWrites(page);
      if(how === 'cancel') await page.click('.modal [data-x]'); else await page.keyboard.press('Escape');
      await noModal(page, 3000); await sleep(300);
      assert(!(await writes(page)).length, `${how} on the question wrote`);
      expectSame(before, await snapshot(page), `the library after ${how} on the picture question`);
    }

    /* Read the picture, then Cancel in the waiting box: nothing changed, the app goes on */
    await startReformat(page, P);
    await page.click('.modal [data-ok]');
    const line = page.locator('.modal [data-line]');
    await line.waitFor({timeout: 5000});
    await page.waitForFunction(() => /^Reading page 1 of 1/.test(document.querySelector('.modal [data-line]')?.textContent || ''), null, {timeout: 5000})
      .catch(async () => { throw new Error('the progress box says "' + await line.textContent() + '"'); });
    assert(await page.locator('.modal [data-x]').textContent() === 'Cancel', 'the waiting box has no Cancel');
    assert(await page.evaluate(() => document.body.classList.contains('busy')), 'an update could reload the page while the picture is read (no busy mark)');
    /* Cancel must land while the reader is still busy: on a fast machine a 1-page picture is read in about a second, so a fixed
       wait could see it finish first. The language file is taken out of the worker's cache and the server holds its request
       unanswered: the reader is then certainly waiting when Cancel is tapped (released afterwards, the real read below gets it). */
    const LANG = 'vendor/tesseract/eng.traineddata', heldRes = [];
    await page.evaluate(async rel => {
      const reg = await navigator.serviceWorker.getRegistration(); if(!reg) return;
      for(const k of await caches.keys()) if(k.startsWith('setlist-stand-')) await (await caches.open(k)).delete(reg.scope + rel);
    }, LANG);
    ctx.server.hits.length = 0;
    const release = intercept(ctx.server, (req, res, p) => { if(p !== '/' + LANG) return false; ctx.server.hits.push(p); heldRes.push(res); return true; });
    try{
      await until(async () => ctx.server.hits.includes('/' + LANG), 'the reader asking for its language file', 30000);
      await resetWrites(page);
      await page.click('.modal [data-x]');
      assert(await waitToast(page, /Stopped\. Nothing was changed\./, 15000) === 'Stopped. Nothing was changed.', 'toast after Cancel');
    }finally{ release(); for(const r of heldRes) try{ r.writeHead(503).end(); }catch(e){} }
    await noModal(page, 15000); await sleep(300);
    assert(!(await writes(page)).length, 'Cancel while reading wrote');
    expectSame(before, await snapshot(page), 'the library after Cancel while reading');
    assert(!(await page.evaluate(() => document.body.classList.contains('busy'))), 'the page is still marked busy after Cancel');
    /* the app is usable: a song opens in the viewer and goes back */
    await page.click('#tLib');
    await page.click(`#libList [data-open="${P}"]`);
    await page.waitForFunction(() => document.querySelector('#viewer').classList.contains('on'), null, {timeout: 8000});
    await page.click('#vBack');
    await page.waitForFunction(() => !document.querySelector('#viewer').classList.contains('on'), null, {timeout: 5000});

    /* read it for real */
    await startReformat(page, P);
    await page.click('.modal [data-ok]');
    await boxUp(page, 180000);
    const text = await boxText(page), low = text.toLowerCase();
    const words = SCAN.flatMap(([, l]) => l.split(' '));
    const missing = words.filter(w => !new RegExp('(^|[^a-z])' + w.toLowerCase() + '([^a-z]|$)').test(low));
    assert(missing.length <= Math.floor(words.length * 0.1), `${missing.length} of ${words.length} words are not in the box (${missing.join(', ')}); the box says:\n${text}`);
    const pool = text.split(/\s+/).filter(Boolean), chords = SCAN.flatMap(([c]) => c.map(x => x[0]));
    let found = 0;
    for(const c of chords){ const i = pool.indexOf(c); if(i >= 0){ found++; pool.splice(i, 1); } }
    assert(found >= Math.ceil(chords.length * 0.75), `only ${found} of ${chords.length} chords are in the box; the box says:\n${text}`);
    const note = (await page.locator('.pastebox [role=note]').allTextContents()).join(' ');
    assert(/Read from a picture, so check the words and chords\./.test(note), 'the note says ' + JSON.stringify(note));
    const L = text.split('\n'), hello = L.findIndex(l => /hello/i.test(l));
    assert(hello > 0 && /^\s*C\b/.test(L[hello - 1]), 'the first chord is not over "Hello": ' + JSON.stringify(L.slice(Math.max(0, hello - 1), hello + 1)));
    console.log(`    reformat 3: read ${words.length - missing.length} of ${words.length} words and ${found} of ${chords.length} chords from the picture`);

    /* Cancel and Escape in the box (picture path) change nothing */
    for(const how of ['cancel', 'escape']){
      if(how === 'escape'){ await startReformat(page, P); await page.click('.modal [data-ok]'); await boxUp(page, 180000); }
      await resetWrites(page);
      if(how === 'cancel') await page.click('.pastebox [data-x]'); else await page.keyboard.press('Escape');
      await noModal(page); await sleep(300);
      assert(!(await writes(page)).length, `${how} in the box of a picture chart wrote`);
      expectSame(before, await snapshot(page), `the library after ${how} in the box of a picture chart`);
    }

    /* Save the read chart: the ORIGINAL picture PDF is kept in Archived, the new PDF has the words */
    await startReformat(page, P);
    await page.click('.modal [data-ok]');
    await boxUp(page, 180000);
    await resetWrites(page);
    const days = [today()];
    await page.click('.pastebox [data-ok]');
    await waitToast(page, /^New version in place/);
    days.push(today());
    await noModal(page); await sleep(300);
    const w = await writes(page);
    assert(w.length === 1 && w[0] === 'files+ink+songs', 'Save wrote in ' + JSON.stringify(w));
    const after = await snapshot(page);
    const O = checkSaved(before, after, P, {days, what: 'after saving a picture chart'});
    assert(after.files[O] === sha256(scan), 'the archived copy is not the original picture PDF');
    const got = (await storedText(page, P)).join(' ').toLowerCase();
    assert(/darkness/.test(got) && /sleeping/.test(got), 'the stored PDF has no words: ' + got.slice(0, 200));

    /* 13 pages: refused plainly, nothing changed */
    const mid = await snapshot(page);
    await startReformat(page, Q);
    const msg = await waitToast(page, /13 pages/, 15000);
    assert(msg === 'This chart is a picture of 13 pages. ChartShark reads up to 12 pages from a picture. Nothing was changed.', 'toast for 13 pages: ' + msg);
    await noModal(page); await sleep(300);
    expectSame(mid, await snapshot(page), 'the library after the 13-page refusal');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

/* the song is edited or deleted while the box is open: Save writes nothing and says so */
{name: 'reformat 4: a song changed while the box is open (this tab or another) is not written', async run(ctx){
  const s = await session(ctx), page = s.page;
  try{
    const bufs = [];
    for(const i of [0, 1, 2]){                                       // three different charts, so none is a duplicate of another
      const doc = await PDFDocument.create(), p = doc.addPage([612, 792]), f = await doc.embedFont(StandardFonts.Courier);
      p.drawText('Title ' + i, {x: LEFT, y: 740, size: 22, font: f});
      p.drawText('G       D', {x: LEFT, y: 700, size: 12, font: f}); p.drawText('Today is gonna be number ' + i, {x: LEFT, y: 684, size: 12, font: f});
      bufs.push({name: `Chart ${i}.pdf`, buf: Buffer.from(await doc.save())});
    }
    const ids = await addPdfs(page, bufs);
    await inStore(page, async (S, ids) => {
      for(const id of ids) await S.putInk(id, 1, [{id: 'p' + id, t: 'pen', c: '#d62828', w: .003, p: [[.2, .2], [.4, .21], [.6, .22]], updated: 100}]);
      await S.saveSet({id: 'gig', name: 'Gig', items: ids.map(id => ({type: 'song', id})), created: 1});
    }, ids);
    await s.goto();
    const inOtherTab = async fn => {
      const p2 = await s.context.newPage();
      try{ await p2.goto(s.base + 'index.html'); await p2.waitForSelector('#libList [data-open]'); await fn(p2); }
      finally{ await p2.close(); }
    };
    const meanwhile = {
      'edited in this tab': id => inStore(page, async (S, A) => { const a = await S.get('songs', A); a.song = 'Edited Meanwhile'; await S.saveSong(a); await S.load(); }, id),
      'edited in another tab': id => inOtherTab(async p2 => {
        await songAct(p2, 'edit', id);
        await p2.locator('.modal input[data-k=song]').fill('Edited Elsewhere');
        await p2.click('.modal [data-ok]');
        await p2.waitForFunction(id => document.querySelector(`#libList [data-open="${id}"] .t`)?.textContent.startsWith('Edited Elsewhere'), id, {timeout: 5000});
      }),
      'deleted in another tab': id => inOtherTab(async p2 => {
        await songDelete(p2, id);
        await p2.waitForFunction(id => !document.querySelector(`#libList [data-open="${id}"]`), id, {timeout: 5000});
      }),
    };
    for(const [i, how] of Object.keys(meanwhile).entries()){
      const id = ids[i];
      await s.goto();
      await startReformat(page, id);
      await boxUp(page);
      await meanwhile[how](id);
      const then = await snapshot(page);
      if(how === 'deleted in another tab') assert(then.songs[id].deleted === true && !then.files[id], `${how}: the song is not deleted: ` + JSON.stringify(then.songs[id]));
      else assert(/^Edited/.test(then.songs[id].song), `${how}: the edit is not stored: ` + JSON.stringify(then.songs[id]));
      await clearToast(page); await resetWrites(page);
      await page.click('.pastebox [data-ok]');
      const msg = await waitToast(page, /in the meantime|New version in place|Nothing was changed/);
      assert(msg === 'That song changed in the meantime. Nothing was changed.', `${how} while the box was open: toast "${msg}"`);
      await sleep(300);
      assert(!(await writes(page)).length, `${how}: it wrote ` + JSON.stringify(await writes(page)));
      expectSame(then, await snapshot(page), `the library after Save on a song ${how} while the box was open`);
      assert(await page.locator('.modal.pastebox').count() === 1, `${how}: the box was closed (the text typed would be lost)`);
      await page.click('.pastebox [data-x]'); await noModal(page);
      expectSame(then, await snapshot(page), `the library after Cancel, ${how}`);
    }
    await s.goto();
    assert(!(await page.evaluate(() => [...document.querySelectorAll('#libList li.row .s')].some(e => /Archived/.test(e.textContent)))), 'an archived copy shows after a reload');
  } finally { await s.close(); }
}},

/* a typed page 1 and a picture-only page 2: asked first, then the WHOLE chart is read; the words of both pages are in the box and
   in the saved PDF */
{name: 'reformat 5: a chart with a typed page and a picture-only page is read whole (both pages\' words in the box and the saved PDF)', async run(ctx){
  const s = await session(ctx), page = s.page;
  try{
    const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Courier);
    const p1 = doc.addPage([612, 792]);
    const TYPED = [[740, 'Mixed Song', 22], [690, '[Verse 1]'], [674, 'G       D'], [658, 'Walking down the quiet road'], [642, 'Em      C'], [626, 'Counting every star above']];
    for(const [y, text, size = 12] of TYPED) p1.drawText(text, {x: LEFT, y, size, font});
    const img = await doc.embedPng(await pngOf(page, 'second'));
    doc.addPage([612, 792]).drawImage(img, {x: 0, y: 0, width: 612, height: 792});
    const mixed = Buffer.from(await doc.save());
    const [A] = await addPdfs(page, [{name: 'Mixed Song.pdf', buf: mixed}]);
    await inStore(page, async (S, A) => { const a = await S.get('songs', A); Object.assign(a, {song: 'Mixed Song', artist: ''}); await S.saveSong(a); }, A);
    await s.goto();
    const before = await snapshot(page);
    assert(before.songs[A].pages === 2, 'set-up: the chart has ' + before.songs[A].pages + ' pages');

    /* a page with no typed words: the question comes first (Cancel changes nothing) */
    await startReformat(page, A);
    await page.locator('.modal [data-ok]').waitFor({timeout: 15000});
    assert(await page.locator('.modal [data-ok]').textContent() === 'Read the picture', 'the question\'s button reads ' + await page.locator('.modal [data-ok]').textContent());
    await resetWrites(page);
    await page.click('.modal [data-x]'); await noModal(page, 3000); await sleep(300);
    assert(!(await writes(page)).length, 'Cancel on the question wrote');
    expectSame(before, await snapshot(page), 'the library after Cancel on the question');

    await startReformat(page, A);
    await page.click('.modal [data-ok]');
    await boxUp(page, 240000);
    const text = await boxText(page), low = text.toLowerCase();
    const has = w => new RegExp('(^|[^a-z])' + w.toLowerCase() + '([^a-z]|$)').test(low);
    const typedWords = ['Walking down the quiet road', 'Counting every star above'].join(' ').split(' ');
    const scanWords = SCAN2.flatMap(([, l]) => l.split(' '));
    const miss1 = typedWords.filter(w => !has(w)), miss2 = scanWords.filter(w => !has(w));
    assert(miss1.length <= Math.floor(typedWords.length * 0.1), `the TYPED page's words are missing from the box (${miss1.join(', ')}); the box says:\n${text}`);
    assert(miss2.length <= Math.floor(scanWords.length * 0.1), `the PICTURE page's words are missing from the box (${miss2.join(', ')}); the box says:\n${text}`);
    console.log(`    reformat 5: ${typedWords.length - miss1.length}/${typedWords.length} typed-page words, ${scanWords.length - miss2.length}/${scanWords.length} picture-page words in the box`);

    await resetWrites(page);
    const days = [today()];
    await page.click('.pastebox [data-ok]');
    await waitToast(page, /^New version in place/);
    days.push(today());
    await noModal(page); await sleep(300);
    const w = await writes(page);
    assert(w.length === 1 && w[0] === 'files+ink+songs', 'Save wrote in ' + JSON.stringify(w));
    const after = await snapshot(page);
    const O = checkSaved(before, after, A, {days, what: 'after saving the mixed chart'});
    assert(after.files[O] === sha256(mixed), 'the archived copy is not the original PDF');
    const got = (await storedText(page, A)).join(' ').toLowerCase();
    const inPdf = w => new RegExp('(^|[^a-z])' + w.toLowerCase() + '([^a-z]|$)').test(got);
    const pdf1 = typedWords.filter(x => !inPdf(x)), pdf2 = scanWords.filter(x => !inPdf(x));
    assert(pdf1.length <= Math.floor(typedWords.length * 0.1) && pdf2.length <= Math.floor(scanWords.length * 0.1),
      `the saved PDF lacks words of page 1 (${pdf1.join(', ')}) or of page 2 (${pdf2.join(', ')}); it reads: ${got.slice(0, 300)}`);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

/* the song's own name and artist are left out of the text only where the heading prints them; a chorus that sings the name stays, so does
   "4/4"; the "1 / 2" foot of a chart made by Paste chords goes; Try a capo reads the same text */
{name: 'reformat 6: the heading goes, the chorus "Hallelujah," and "4/4" stay, the "1 / 2" foot goes (Reformat and Try a capo)', async run(ctx){
  const s = await session(ctx), page = s.page;
  try{
    /* a typed chart made here: title and artist lines, then chords over words, a 4/4 line mid-page */
    const doc = await PDFDocument.create(), page1 = doc.addPage([612, 792]), font = await doc.embedFont(StandardFonts.Courier);
    const LINES = [[740, 'Hallelujah', 22], [715, 'Leonard Cohen'], [690, '[Verse 1]'], [674, 'C       Am'], [658, 'I heard there was a secret chord'],
      [642, 'C         Am'], [626, 'That David played and it pleased the Lord'], [600, '4/4'], [580, '[Chorus]'], [564, 'F  Am'], [548, 'Hallelujah,'],
      [532, 'C        G'], [516, 'Hallelujah, Hallelujah']];
    for(const [y, text, size = 12] of LINES) page1.drawText(text, {x: LEFT, y, size, font});
    const typed = Buffer.from(await doc.save());
    const [A] = await addPdfs(page, [{name: 'Hallelujah - Leonard Cohen.pdf', buf: typed}]);
    await inStore(page, async (S, A) => { const a = await S.get('songs', A); Object.assign(a, {song: 'Hallelujah', artist: 'Leonard Cohen'}); await S.saveSong(a); }, A);
    await s.goto();
    const KNOWN = ['C', 'Am', 'F', 'G'];
    /* what the box must show for this chart, whichever way it was read */
    const checkBox = (text, what, foot) => {
      const lines = nonBlank(text);
      assert(!lines.some(l => l.trim() === 'Hallelujah'), `${what}: the heading's title line "Hallelujah" is still in the text:\n${text}`);
      assert(!lines.some(l => l.trim() === 'Leonard Cohen'), `${what}: the heading's artist line is still in the text:\n${text}`);
      const at = lines.findIndex(l => l === 'Hallelujah,');
      assert(at > 0, `${what}: the chorus line "Hallelujah," is gone from the text:\n${text}`);
      assert(what.startsWith('Try a capo') ? lines[at - 1].trim().split(/\s+/).length === 2 : /^\s*F {2}Am\s*$/.test(lines[at - 1]), `${what}: the chords over the chorus line are ${JSON.stringify(lines[at - 1])}`);
      assert(lines.includes('Hallelujah, Hallelujah'), `${what}: the line "Hallelujah, Hallelujah" is gone:\n${text}`);
      assert(lines.includes('4/4'), `${what}: the "4/4" line is gone:\n${text}`);
      assert(!lines.some(l => /^\s*\d+\s*\/\s*\d+\s*$/.test(l) && l.trim() !== '4/4'), `${what}: a page foot is still in the text:\n${text}`);
      if(foot) assert(!/\b[12] \/ 2\b/.test(text), `${what}: the page foot "1 / 2" is still in the text:\n${text}`);
      return lines;
    };

    /* 1) the typed chart: Reformat */
    await startReformat(page, A);
    await boxUp(page);
    const text = await boxText(page), lines = checkBox(text, 'Reformat of the typed chart', false);
    assert(lines[0] === '[Verse 1]', 'the text should start at [Verse 1], it starts with ' + JSON.stringify(lines[0]));
    const over = chordsOver(text, KNOWN).map(x => x.join('>'));
    assert(over.includes('F>H') && over.includes('Am>l'), 'the chorus chords are not over "H" and "l" of Hallelujah: ' + over.join(' '));
    const before = await snapshot(page);
    await resetWrites(page);
    await page.click('.pastebox [data-x]'); await noModal(page);
    assert(!(await writes(page)).length, 'Cancel wrote');

    /* 2) a two-page chart made by ChartShark's own Paste chords (it prints "1 / 2" at the foot) */
    const verse = n => `C       Am\nLine number ${n} of the long song\n`;
    let pasted = 'C       Am\nI heard there was a secret chord\n\n';
    for(let i = 1; i <= 5; i++) pasted += verse(i) + '\n';
    pasted += '4/4\n\n[Chorus]\nF  Am\nHallelujah,\nC        G\nHallelujah, Hallelujah\n\n';
    for(let i = 6; i <= 17; i++) pasted += verse(i) + '\n';
    await page.click('#tLib');
    await openShareMenu(page, 'paste');
    await page.locator('.modal.pastebox').waitFor();
    await page.locator('.pastebox [data-text]').fill(pasted);
    await page.locator('.pastebox [data-k=song]').fill('Hallelujah');
    await page.locator('.pastebox [data-k=artist]').fill('Leonard Cohen');
    await page.waitForFunction(() => document.querySelectorAll('.pastebox [data-prev] canvas').length > 0, null, {timeout: 10000});
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal.pastebox').waitFor({state: 'detached', timeout: 15000});
    const made = Object.values(await idbAll(page, 'songs')).filter(x => x.id !== A && !x.deleted && x.song === 'Hallelujah');
    assert(made.length === 1, 'the pasted chart was not added: ' + made.length);
    const B = made[0].id;
    assert(made[0].pages === 2, `set-up: the pasted chart has ${made[0].pages} pages, not 2 (make the paste longer or shorter)`);
    const stored = (await storedText(page, B)).join('\n');
    assert(/(^|\n)1 \/ 2(\n|$)/.test(stored), 'set-up: the pasted chart has no "1 / 2" foot: ' + stored.slice(-200));

    await startReformat(page, B);
    await boxUp(page);
    const text2 = await boxText(page);
    checkBox(text2, 'Reformat of the two-page chart', true);
    await page.click('.pastebox [data-x]'); await noModal(page);

    /* 3) Try a capo on the same chart keeps the chorus line (and the 4/4), and leaves out the foot */
    await page.click('#tLib');
    await songAct(page, 'capo', B);
    await page.locator('.modal.pastebox').waitFor({timeout: 10000});
    await page.waitForFunction(() => document.querySelectorAll('.pastebox [data-prev] canvas').length > 0, null, {timeout: 10000});
    assert((await page.locator('.pastebox h2').textContent()) === 'Capo/Transpose: Hallelujah - Leonard Cohen', 'the Try a capo box says ' + await page.locator('.pastebox h2').textContent());
    const text3 = await boxText(page);
    checkBox(text3, 'Try a capo on the two-page chart', true);
    await page.keyboard.press('Escape'); await noModal(page);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

/* the reader's language file is missing (404, and the worker's cache has no copy): a picture chart ends within 30 s with a plain toast,
   nothing is written, the app goes on working */
{name: 'reformat 7: the reader\'s language file cannot be loaded (offline or missing): a plain toast, nothing written, the app works', async run(ctx){
  const s = await session(ctx), page = s.page, GONE = 'vendor/tesseract/eng.traineddata';
  let restore = null;
  try{
    const scan = await pictureChart(page);
    const [P] = await addPdfs(page, [{name: 'Scan Song.pdf', buf: scan}]);
    await s.goto();
    await s.swReady();
    await waitInstalled(page, cacheName(ctx.root), precachePaths(ctx.root));
    /* the worker's cache must not hold the file: take it out, and from now on the server says 404 */
    const dropped = await page.evaluate(async rel => {
      const scope = (await navigator.serviceWorker.getRegistration()).scope;
      let n = 0;
      for(const k of await caches.keys()) if(k.startsWith('setlist-stand-')){ if(await (await caches.open(k)).delete(scope + rel)) n++; }
      return n;
    }, GONE);
    assert(dropped >= 1, 'set-up: the language file was not in the worker\'s cache');
    assert(!(await page.evaluate(async rel => !!(await caches.match(new URL(rel, document.baseURI).href)), GONE)), 'set-up: the language file is still cached');
    restore = missing404(ctx.server, ['/' + GONE]);
    const before = await snapshot(page);

    for(const attempt of [1, 2]){
      await startReformat(page, P);
      await page.locator('.modal [data-ok]').waitFor({timeout: 15000});
      ctx.server.hits.length = 0;
      await resetWrites(page);
      await clearToast(page);
      const t0 = Date.now();
      await page.click('.modal [data-ok]');
      const msg = (await waitToast(page, /\S/, 30000)).trim();
      const took = Date.now() - t0;
      assert(took < 30000, `attempt ${attempt}: it took ${took} ms to end`);
      assert(msg.length > 15 && !/undefined|\[object|TypeError|NetworkError|Failed to fetch|traineddata|http|\.js\b|404/i.test(msg), `attempt ${attempt}: the toast is not plain: ${JSON.stringify(msg)}`);
      assert(/Nothing was changed\.$/.test(msg), `attempt ${attempt}: the toast does not say nothing was changed: ${JSON.stringify(msg)}`);
      assert(ctx.server.hits.includes('/' + GONE), `attempt ${attempt}: the reader never asked for the language file (hits: ${ctx.server.hits.join(', ')})`);
      await noModal(page, 5000); await sleep(300);
      assert(!(await writes(page)).length, `attempt ${attempt}: something was written: ` + JSON.stringify(await writes(page)));
      expectSame(before, await snapshot(page), `the library after attempt ${attempt}`);
      assert(!(await page.evaluate(() => document.body.classList.contains('busy'))), `attempt ${attempt}: the page is still marked busy`);
      console.log(`    reformat 7: attempt ${attempt} ended in ${(took / 1000).toFixed(1)} s with "${msg}"`);
    }
    /* the app goes on working: the song opens, a setlist can be made */
    await page.click('#tLib');
    await page.click(`#libList [data-open="${P}"]`);
    await page.waitForFunction(() => document.querySelector('#viewer').classList.contains('on'), null, {timeout: 8000});
    await page.click('#vBack');
    await page.waitForFunction(() => !document.querySelector('#viewer').classList.contains('on'), null, {timeout: 5000});
    await startReformat(page, P);
    await page.locator('.modal [data-ok]').waitFor({timeout: 15000});
    await page.click('.modal [data-x]'); await noModal(page, 3000);
    assert(!s.errors.filter(e => !/traineddata|404|Failed to load resource/i.test(e)).length, 'page errors: ' + s.errors.join(' | '));
  } finally { if(restore) restore(); await s.close(); }
}},

/* Try a capo reads a picture the same way Reformat does (js/chartscan.js; Jonathan, 2026-12-20): asked, read, the box opens on a copy */
{name: 'reformat 8: Try a capo on a picture chart asks, reads the picture, opens the capo box; Cancel changes nothing; Add makes one new song', async run(ctx){
  const s = await session(ctx), page = s.page;
  try{
    const scan = await pictureChart(page);
    const [P] = await addPdfs(page, [{name: 'Scan Song.pdf', buf: scan}]);
    await inStore(page, async (S, [P, p1]) => { await S.putInk(P, 1, [p1]); await S.saveSet({id: 'gig', name: 'Gig', items: [{type: 'song', id: P}], created: 1}); }, [P, pen('p1', .8)]);
    await s.goto();
    const before = await snapshot(page);
    const startCapo = async () => { await page.click('#tLib'); await clearToast(page); await songAct(page, 'capo', P); };

    /* the question, titled Try a capo, says nothing of a new version; Cancel and Escape change nothing */
    for(const how of ['cancel', 'escape']){
      await startCapo();
      await page.locator('.modal [data-ok]').waitFor({timeout: 15000});
      const head = await page.locator('.modal h2').first().textContent(), q = (await page.locator('.modal .box p').first().textContent()).replace(/\s+/g, ' ');
      assert(head === 'Capo/Transpose', 'the question is titled ' + JSON.stringify(head));
      assert(/is a picture/.test(q) && /read the words from the picture itself/.test(q) && !/new version/i.test(q), 'the question: ' + q);
      assert(await page.locator('.modal [data-ok]').textContent() === 'Read the picture', 'the question\'s button');
      await resetWrites(page);
      if(how === 'cancel') await page.click('.modal [data-x]'); else await page.keyboard.press('Escape');
      await noModal(page, 3000); await sleep(300);
      assert(!(await writes(page)).length, `${how} on the question wrote`);
      expectSame(before, await snapshot(page), `the library after ${how} on the question`);
    }

    /* Cancel while the picture is read: held at the reader's language file so Cancel certainly lands first (as reformat 3) */
    await startCapo();
    await page.click('.modal [data-ok]');
    await page.waitForFunction(() => /^Reading page 1 of 1/.test(document.querySelector('.modal [data-line]')?.textContent || ''), null, {timeout: 8000});
    assert(await page.locator('.modal h2').first().textContent() === 'Capo/Transpose', 'the reading box is not titled Try a capo');
    const LANG = 'vendor/tesseract/eng.traineddata', heldRes = [];
    await page.evaluate(async rel => {
      const reg = await navigator.serviceWorker.getRegistration(); if(!reg) return;
      for(const k of await caches.keys()) if(k.startsWith('setlist-stand-')) await (await caches.open(k)).delete(reg.scope + rel);
    }, LANG);
    ctx.server.hits.length = 0;
    const release = intercept(ctx.server, (req, res, p) => { if(p !== '/' + LANG) return false; ctx.server.hits.push(p); heldRes.push(res); return true; });
    try{
      await until(async () => ctx.server.hits.includes('/' + LANG), 'the reader asking for its language file', 30000);
      await resetWrites(page);
      await page.click('.modal [data-x]');
      assert(await waitToast(page, /Stopped\. Nothing was changed\./, 15000) === 'Stopped. Nothing was changed.', 'toast after Cancel');
    }finally{ release(); for(const r of heldRes) try{ r.writeHead(503).end(); }catch(e){} }
    await noModal(page, 15000); await sleep(300);
    assert(!(await writes(page)).length, 'Cancel while reading wrote');
    expectSame(before, await snapshot(page), 'the library after Cancel while reading');
    assert(!(await page.evaluate(() => document.body.classList.contains('busy'))), 'the page is still marked busy after Cancel');

    /* read it for real: the box has the chords (most of them), no capo is picked until Easiest capo is pressed, the note says to check */
    await startCapo();
    await page.click('.modal [data-ok]');
    await boxUp(page, 180000);
    const text = await boxText(page), low = text.toLowerCase();
    assert(await page.locator('.pastebox h2').textContent() === 'Capo/Transpose: Scan Song', 'the heading reads ' + await page.locator('.pastebox h2').textContent());
    const words = SCAN.flatMap(([, l]) => l.split(' '));
    const missing = words.filter(w => !new RegExp('(^|[^a-z])' + w.toLowerCase() + '([^a-z]|$)').test(low));
    assert(missing.length <= Math.floor(words.length * 0.1), `${missing.length} of ${words.length} words are not in the box (${missing.join(', ')}); the box says:\n${text}`);
    const pool = text.split(/\s+/).filter(Boolean), chords = SCAN.flatMap(([c]) => c.map(x => x[0]));
    let found = 0;
    for(const c of chords){ const i = pool.indexOf(c); if(i >= 0){ found++; pool.splice(i, 1); } }
    assert(found >= Math.ceil(chords.length * 0.75), `only ${found} of ${chords.length} chords are in the box; the box says:\n${text}`);
    const note = (await page.locator('.pastebox [role=note]').allTextContents()).join(' ');
    assert(/Read from a picture, so check the words and chords\./.test(note), 'the note says ' + JSON.stringify(note));
    assert(await page.locator('.pastebox [data-capo]').inputValue() === '0', 'a capo was picked for him: ' + await page.locator('.pastebox [data-capo]').inputValue());
    assert(await page.locator('.pastebox [data-capomsg]').textContent() === '', 'the capo line at open reads ' + await page.locator('.pastebox [data-capomsg]').textContent());
    await page.click('.pastebox [data-bestcapo]');
    const said = await page.locator('.pastebox [data-capomsg]').textContent();
    assert(/^(No capo\.|Capo \d)/.test(said), 'Easiest capo was not applied: ' + JSON.stringify(said));
    const capo = await page.locator('.pastebox [data-capo]').inputValue();
    console.log(`    reformat 8: read ${words.length - missing.length} of ${words.length} words and ${found} of ${chords.length} chords from the picture; capo ${capo}`);

    /* Cancel in the box: nothing written */
    await resetWrites(page);
    await page.click('.pastebox [data-x]'); await noModal(page); await sleep(300);
    assert(!(await writes(page)).length, 'Cancel in the capo box wrote');
    expectSame(before, await snapshot(page), 'the library after Cancel in the capo box');

    /* Add: ONE new song; the scan's song, its PDF and its marks are unchanged */
    await startCapo();
    await page.click('.modal [data-ok]');
    await boxUp(page, 180000);
    await resetWrites(page);
    await page.click('.pastebox [data-ok]');
    await waitToast(page, /^Added /);
    await noModal(page); await sleep(300);
    const w = await writes(page);
    assert(w.length === 1, 'Add wrote in ' + JSON.stringify(w));
    const after = await snapshot(page);
    const fresh = Object.keys(after.songs).filter(k => !(k in before.songs));
    assert(fresh.length === 1, `${fresh.length} new songs, expected one`);
    expectSame(before.songs[P], after.songs[P], 'the scan\'s song record');
    assert(after.files[P] === sha256(scan) && after.files[P] === before.files[P], 'the scan\'s PDF changed');
    expectSame(Object.fromEntries(Object.entries(before.ink).filter(([k]) => k.startsWith(P + ':'))), Object.fromEntries(Object.entries(after.ink).filter(([k]) => k.startsWith(P + ':'))), 'the scan\'s marks');
    expectSame(before.sets, after.sets, 'the setlists');
    const got = (await storedText(page, fresh[0])).join(' ').toLowerCase();
    assert(/darkness/.test(got) && /sleeping/.test(got), 'the new chart has no words: ' + got.slice(0, 200));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},


/* a small raised or lowered 7 or sus4 reads as the end of its chord; a footnote, a page number and a finger number stay put */
{name: 'reformat 9: a small raised or lowered "7", "sus4" or "maj7" is joined to its chord; a footnote and a page number stay where they were', async run(ctx){
  const s = await session(ctx), page = s.page;
  try{
    const doc = await PDFDocument.create(), f = await doc.embedFont(StandardFonts.Helvetica), p = doc.addPage([612, 792]);
    const wide = (t, size = 14) => f.widthOfTextAtSize(t, size);
    const put = (t, x, y, size = 14) => p.drawText(t, {x, y, size, font: f});
    /* a chord line at y: [left edge, chord, its small end, what follows at full size] */
    const chords = (y, raise, list) => { for(const [x, base, end, rest] of list){
      put(base, x, y); put(end, x + wide(base), y + raise, 8);
      if(rest) put(rest, x + wide(base) + wide(end, 8), y);
    } };
    chords(700, 5, [[60, 'G', '7'], [170, 'D', 'sus4'], [290, 'C', 'maj7', '/G']]);
    put('over the hill we go walking slowly home tonight', 60, 684);
    chords(650, -4, [[60, 'A', '7'], [170, 'E', 'sus4']]);
    put('under the bridge the quiet water runs to sea', 60, 634);
    chords(600, 2, [[60, 'F', '7'], [170, 'B', 'm7']]);                 // raised only a little: already on the chord's line
    put('the lamps are lit along the harbor wall', 60, 584);
    put('a footnote word', 60, 540); put('1', 60 + wide('a footnote word'), 545, 8);
    put('2', 66, 508, 8); put('the hill is high', 60, 500);             // a finger number over a word
    put('3', 300, 40, 8);                                               // the page number
    const [A] = await addPdfs(page, [{name: 'Raised Song.pdf', buf: Buffer.from(await doc.save())}]);
    await s.goto();
    await startReformat(page, A);
    await boxUp(page);
    const text = await boxText(page), lines = nonBlank(text).map(l => l.trim().replace(/ +/g, ' '));
    const want = ['G7 Dsus4 Cmaj7/G', 'over the hill we go walking slowly home tonight', 'A7 Esus4', 'under the bridge the quiet water runs to sea',
      'F7 Bm7', 'the lamps are lit along the harbor wall', '1', 'a footnote word', '2', 'the hill is high', '3'];
    assert(JSON.stringify(lines) === JSON.stringify(want), 'the box reads:\n' + text);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

/* the song's own name may end in brackets: the heading that says it is still left out */
{name: 'reformat 10: a title that ends in brackets, "Harbor Lights (Live)", is not printed twice after Reformat', async run(ctx){
  const s = await session(ctx), page = s.page;
  try{
    await page.click('#tLib');
    await openShareMenu(page, 'paste');
    await page.locator('.modal.pastebox').waitFor();
    await page.locator('.pastebox [data-text]').fill('C        G\nwalking by the harbor\nAm       F\nwatching the lights');
    await page.locator('.pastebox [data-k=song]').fill('Harbor Lights (Live)');
    await page.locator('.pastebox [data-k=artist]').fill('The Testers');
    await page.waitForFunction(() => document.querySelectorAll('.pastebox [data-prev] canvas').length > 0, null, {timeout: 10000});
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal.pastebox').waitFor({state: 'detached', timeout: 15000});
    const A = Object.values(await idbAll(page, 'songs'))[0].id;
    await startReformat(page, A);
    await boxUp(page);
    const text = await boxText(page);
    assert(!/Harbor Lights/.test(text) && nonBlank(text).join('|') === 'Key: C|C        G|walking by the harbor|Am       F|watching the lights', 'the heading is still in the text:\n' + text);
    await page.locator('.pastebox [data-text]').fill(text.trimEnd() + '\nand one more line');     // unchanged, the bytes would be the same
    await page.waitForFunction(() => document.querySelectorAll('.pastebox [data-prev] canvas').length > 0, null, {timeout: 10000});
    await page.click('.pastebox [data-ok]');
    await waitToast(page, /^New version in place/);
    await noModal(page);
    const stored = await storedText(page, A);
    assert(stored.filter(l => l.includes('Harbor Lights (Live)')).length === 1, 'the title is on the new chart more than once:\n' + stored.join('\n'));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

/* a pure black-and-white scan is drawn as an image mask: it is still a picture; a tiny mask on a typed page is not */
{name: 'reformat 11: a black-and-white scanned page (an image mask) is noticed and read; a tiny ornament drawn as a mask is not taken for a scan', async run(ctx){
  const s = await session(ctx), page = s.page;
  try{
    const bits = await maskBits(page);
    const make = async (w, h, data, place, typedOnTwo) => {
      const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Courier), p1 = doc.addPage([612, 792]);
      [[690, '[Verse 1]'], [674, 'G       D'], [658, 'Walking down the quiet road'], [642, 'Em      C'], [626, 'Counting every star above']]
        .forEach(([y, t]) => p1.drawText(t, {x: LEFT, y, size: 12, font}));
      const p2 = doc.addPage([612, 792]);
      if(typedOnTwo) p2.drawText(typedOnTwo, {x: LEFT, y: 690, size: 12, font});
      const name = p2.node.newXObject('Mask', doc.context.register(doc.context.flateStream(data, {Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ImageMask: true, BitsPerComponent: 1})));
      p2.pushOperators(PDFLib.pushGraphicsState(), PDFLib.concatTransformationMatrix(...place), PDFLib.drawObject(name), PDFLib.popGraphicsState());
      return Buffer.from(await doc.save());
    };
    const scan = await make(bits.w, bits.h, Buffer.from(bits.b64, 'base64'), [612, 0, 0, 792, 0, 0]);
    const ornament = await make(8, 8, new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0]), [8, 0, 0, 8, 60, 40], 'Fine');
    const [A, B] = await addPdfs(page, [{name: 'Fax Song.pdf', buf: scan}, {name: 'Ornament Song.pdf', buf: ornament}]);
    await s.goto();

    /* the ornament: straight to the box, no question */
    await startReformat(page, B);
    await boxUp(page);
    assert(/Walking down the quiet road/.test(await boxText(page)), 'the typed chart with an ornament: ' + await boxText(page));
    await page.click('.pastebox [data-x]'); await noModal(page);

    /* the scan: asked, then read */
    await startReformat(page, A);
    await page.locator('.modal [data-ok]').waitFor({timeout: 15000});
    assert(await page.locator('.modal [data-ok]').textContent() === 'Read the picture', 'a black-and-white scan was not noticed: the box says ' + await page.locator('.modal').textContent());
    await page.click('.modal [data-ok]');
    await boxUp(page, 240000);
    const low = (await boxText(page)).toLowerCase(), words = SCAN2.flatMap(([, l]) => l.toLowerCase().split(' '));
    const missed = words.filter(w => !low.includes(w));
    assert(missed.length <= Math.floor(words.length * 0.15), `the scanned page's words are missing (${missed.join(', ')}); the box says:\n${low}`);
    assert(low.includes('walking down the quiet road'), 'the typed page was lost:\n' + low);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

/* words set smaller and close under the chords: their marks and letters that start where a chord ends stay words */
{name: 'reformat 12: a hyphen, "7", the "m" of "I\'m" and a comma in small words close under the chords stay with the words, not the chords', async run(ctx){
  const s = await session(ctx), page = s.page;
  try{
    const doc = await PDFDocument.create(), f = await doc.embedFont(StandardFonts.Helvetica), b = await doc.embedFont(StandardFonts.HelveticaBold),
      slant = await doc.embedFont(StandardFonts.HelveticaOblique), p = doc.addPage([612, 792]);
    let y = 700;
    for(const [chordSize, size, lead] of [[14, 11, 13], [14, 10, 12], [16, 12, 14]]){
      const put = (t, x, dy, font = f) => p.drawText(t, {x, y: y - dy, size: font === b ? chordSize : size, font});
      const end = (t, x) => x + b.widthOfTextAtSize(t, chordSize);
      for(const [c, x] of [['G', 60], ['D', 170], ['A', 290], ['C', 400]]) put(c, x, 0, b);
      /* (a piece in another face stays a piece of its own when pdf.js reads the page) */
      put('silver', 16, lead); put('-', end('G', 60), lead, slant);
      put('tin', 128, lead); put('7', end('D', 170), lead, slant);
      put("I'", end('A', 290) - f.widthOfTextAtSize("I'", size), lead); put('m', end('A', 290), lead, slant);
      put('marble', 340, lead);
      put('oh', end('C', 400) - f.widthOfTextAtSize('oh', size), lead); put(',', end('C', 400), lead, slant);
      y -= 60;
    }
    const [A] = await addPdfs(page, [{name: 'Close Words.pdf', buf: Buffer.from(await doc.save())}]);
    await s.goto();
    await startReformat(page, A);
    await boxUp(page);
    const text = await boxText(page), lines = nonBlank(text).map(l => l.trim().replace(/ +/g, ' '));
    const want = [0, 1, 2].flatMap(() => ['G D A C', "silver - tin 7 I'm marble oh,"]);
    assert(JSON.stringify(lines) === JSON.stringify(want), 'the box reads:\n' + text);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},
/* a "7" lowered 2 to 3 points stays in the chord's OWN line, where a two-letter chord must not be taken for a word */
{name: 'reformat 13: a small "7" lowered within a chord line goes to its chord when the line holds "Am" or "Bb"', async run(ctx){
  const s = await session(ctx), page = s.page;
  try{
    const doc = await PDFDocument.create(), f = await doc.embedFont(StandardFonts.Helvetica), b = await doc.embedFont(StandardFonts.HelveticaBold),
      p = doc.addPage([612, 792]);
    let y = 700;
    for(const other of ['Am', 'Bb']){
      p.drawText('G          ' + other, {x: 60, y, size: 14, font: b});
      p.drawText('7', {x: 60 + b.widthOfTextAtSize('G', 14), y: y - 3, size: 9, font: b});
      p.drawText('silver tin marble', {x: 60, y: y - 20, size: 12, font: f});
      y -= 60;
    }
    const [A] = await addPdfs(page, [{name: 'Low Seven.pdf', buf: Buffer.from(await doc.save())}]);
    await s.goto();
    await startReformat(page, A);
    await boxUp(page);
    const text = await boxText(page), lines = nonBlank(text).map(l => l.trim().replace(/ +/g, ' '));
    const want = ['G7 Am', 'silver tin marble', 'G7 Bb', 'silver tin marble'];
    assert(JSON.stringify(lines) === JSON.stringify(want), 'the box reads:\n' + text);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},
];
