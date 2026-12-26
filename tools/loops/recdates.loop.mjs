/*
 * A record's times (js/recdate.js): whatever `added`, `created`, `updated`, `chartAt` or a mark's `updated` hold (in a backup, on
 * Drive or in this tablet's storage), the app starts, lists everything, and what it stores afterwards is a number. A record whose
 * times are all damaged counts as very old, not as changed now. A mark with a width or colour that is not one gets an ordinary one.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {FIX, TMP, JSZip, assert, sleep, sha256, idbAll, restoreZip, annotSettled} from './harness.mjs';
import {songAct} from './songrow.mjs';
import {startPair, putRecordFile, putPdfFile, songRecord} from './sync-kit.mjs';
import {syncTap, libraryOf, readDrive, reportCounts} from './sync-two.mjs';

const ONE = fs.readFileSync(path.join(FIX, 'one-page.pdf'));
/* what JSON can hold that cannot be turned into a number */
const ODD = {valueOf: 1, toString: 1};
const TIMES = ['added', 'created', 'updated', 'chartAt'];
const line = y => Array.from({length: 15}, (_, i) => [Math.round((.15 + .7 * i / 14) * 1e4) / 1e4, y]);
const pen = (id, y, u) => ({id, t: 'pen', c: '#1a1a1a', w: .004, p: line(y), ...(u === undefined ? {} : {updated: u})});

async function waitFor(fn, what, ms = 15000){
  const end = Date.now() + ms; let v;
  while(Date.now() < end){ v = await fn(); if(v) return v; await sleep(80); }
  throw new Error(typeof what === 'function' ? await what() : what);
}
/* every time in every record and mark is a number (or not there) */
async function timesAreNumbers(page, what){
  const bad = [];
  const ok = v => v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 8.64e15);
  for(const store of ['songs', 'sets', 'colls', 'ink']) for(const [k, r] of Object.entries(await idbAll(page, store))){
    for(const f of TIMES) if(!ok(r[f])) bad.push(`${store}/${k}.${f} = ${JSON.stringify(r[f])}`);
    for(const s of r.strokes || []) if(!ok(s.updated)) bad.push(`${store}/${k} mark ${s.id} = ${JSON.stringify(s.updated)}`);
  }
  assert(!bad.length, `${what}: times that are not numbers are stored: ${bad.slice(0, 8).join(' | ')}`);
}
const texts = (page, sel) => page.locator(sel).allTextContents();
async function listed(page, what, songs, sets, colls){
  await page.click('#tLib');
  await waitFor(async () => (await page.locator('#libList [data-open]').count()) === songs.length, async () => `${what}: the Library lists ${JSON.stringify(await texts(page, '#libList [data-open] .t'))}, expected ${songs.join(', ')}. Warning: ${await page.locator('#warn').textContent()}`);
  const got = await texts(page, '#libList [data-open] .t');
  for(const n of songs) assert(got.includes(n), `${what}: "${n}" is not listed: ${got}`);
  for(const n of colls) assert((await page.locator('#view').textContent()).includes(n), `${what}: the collection "${n}" is not shown`);
  await page.click('#tSets');
  const view = await page.locator('#view').textContent();
  for(const n of sets) assert(view.includes(n), `${what}: the setlist "${n}" is not listed`);
  await page.click('#tLib');
  assert(!(await page.locator('#warn .warn').count()), `${what}: a warning shows: ${await page.locator('#warn').textContent()}`);
}
/* puts values straight into the database, past the app */
const rawPut = (page, rows) => page.evaluate(rows => new Promise((res, rej) => {
  const r = indexedDB.open('setlist-stand');
  r.onerror = () => rej(r.error);
  r.onsuccess = () => {
    const d = r.result, t = d.transaction([...new Set(rows.map(x => x[0]))], 'readwrite');
    for(const [st, k, v] of rows) t.objectStore(st).put(v, k);
    t.oncomplete = () => { d.close(); res(); }; t.onerror = () => rej(t.error);
  };
}), rows);
async function mouseLine(page, a, b, steps = 12){
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  for(let i = 1; i <= steps; i++) await page.mouse.move(a.x + (b.x - a.x) * i / steps, a.y + (b.y - a.y) * i / steps);
  await page.mouse.up();
}
async function reloadTwice(page){
  for(let i = 0; i < 2; i++){ await page.reload(); await page.waitForSelector('#libList'); await sleep(300); }
}

export const loops = [

{name: 'recdates a: a backup with odd times restores, the app starts after two reloads with everything listed, and a page of marks is still drawn on, erased and replaced', async run(ctx){
  const h = sha256(ONE);
  const song = (id, name, more) => ({id, title: name, song: name, artist: '', version: '', archived: false, pages: 1, hash: h, colls: ['c1'], ...more});
  const lib = {app: 'setlist-stand', version: 3, saved: new Date().toISOString(),
    songs: [song('s1', 'Odd Object', {added: ODD, chartAt: ODD}), song('s2', 'Odd Text', {added: 'yesterday', updated: 'soon'}),
      song('s3', 'Odd Negative', {added: -5, updated: -5, chartAt: -1}), song('s4', 'Odd Huge', {added: 1e300, updated: 1e300}),
      song('s5', 'Odd Numeric Text', {added: '1700000000000', updated: '1700000000001', chartAt: '1700000000000'}),
      {id: 'gone1', deleted: true, updated: ODD}, {id: 'gone2', deleted: true, updated: 'x'}],
    sets: [{id: 't1', name: 'Set Object', items: [{type: 'song', id: 's1'}], colls: [], created: ODD, updated: ODD}, {id: 't2', name: 'Set Plain', items: [{type: 'song', id: 's2'}], colls: [], created: 5, updated: 5},
      {id: 't3', name: 'Set Text', items: [], colls: [], created: 'May', updated: 1e300}, {id: 'gone3', deleted: true, updated: ODD}],
    colls: [{id: 'c1', name: 'Band Odd', created: ODD, updated: ODD}, {id: 'c2', name: 'Band Two', created: '7'}, {id: 'gone4', deleted: true, updated: ODD}],
    ink: {'s1:1': {updated: ODD, strokes: [pen('a', .3, ODD), pen('b', .5, 'abc'), {id: 'e', deleted: true, updated: ODD}]},
      's2:1': [pen('c', .4, ODD)], 's3:1': {updated: 1e300, strokes: [pen('d', .4, -3)]}}};
  const zip = new JSZip();
  for(const s of lib.songs) if(!s.deleted) zip.file(`files/${s.id}.pdf`, ONE);
  zip.file('library.json', JSON.stringify(lib));
  const file = path.join(TMP, 'recdates.zip');
  await fsp.writeFile(file, await zip.generateAsync({type: 'nodebuffer'}));
  const s = await ctx.session(), {page} = s;
  const songs = ['Odd Object', 'Odd Text', 'Odd Negative', 'Odd Huge', 'Odd Numeric Text'], sets = ['Set Object', 'Set Plain', 'Set Text'], colls = ['Band Odd'];
  try{
    await s.goto();
    await restoreZip(page, file, 30000);
    await reloadTwice(page);
    await listed(page, 'after the restore and two reloads', songs, sets, colls);
    await timesAreNumbers(page, 'after the restore');
    const stored = await idbAll(page, 'songs');
    assert(stored.s5.added === 1700000000000 && stored.s5.updated === 1700000000001 && stored.s5.chartAt === 1700000000000, 'a time written as text was not read as its number: ' + JSON.stringify(stored.s5));
    assert(stored.gone1.deleted && stored.gone1.updated === 0, 'a deletion marker with a bad time should have time 0: ' + JSON.stringify(stored.gone1));
    /* damaged times and nothing else to go by: 1, so it does not beat a good copy or a deletion. None at all: now */
    const storedSets = await idbAll(page, 'sets'), storedColls = await idbAll(page, 'colls');
    const old = [stored.s2, stored.s3, stored.s4, storedSets.t1, storedSets.t3, storedColls.c1];
    assert(old.every(r => r.updated === 1), 'a record with damaged times should get 1: ' + JSON.stringify(old.map(r => [r.id, r.updated])));
    assert(stored.s1.updated > 1e12, 'a record with no time of its last change should get now: ' + stored.s1.updated);
    assert(storedSets.t2.updated === 5 && storedColls.c2.updated === 7, 'a good time was changed: ' + JSON.stringify([storedSets.t2, storedColls.c2]));

    /* draw a line and erase an old one on the page whose times were odd */
    await page.click('#libList [data-open="s1"]');
    await page.waitForSelector('#viewer.on #stage .sheet canvas');
    if(await page.locator('#viewer.hide').count()){ await page.mouse.click(640, 420); await page.waitForSelector('#viewer:not(.hide)'); }
    if(await page.locator('#tools').isHidden()) await page.click('#vAnn');
    await annotSettled(page);
    const box = await page.locator('#stage .ink[data-pn="1"]').boundingBox(), at = (x, y) => ({x: box.x + box.width * x, y: box.y + box.height * y});
    const pick = async sel => { if(await page.getAttribute(sel, 'aria-pressed') !== 'true') await page.click(sel); };
    await pick('#tools [data-tool=pen]');
    await mouseLine(page, at(.2, .75), at(.8, .75));
    await waitFor(async () => (await idbAll(page, 'ink'))['s1:1'].strokes.filter(x => !x.deleted).length === 3, 'the new line was not saved on the page');
    await pick('#tools [data-tool=erase]');
    await mouseLine(page, at(.5, .24), at(.5, .36));
    await waitFor(async () => (await idbAll(page, 'ink'))['s1:1'].strokes.find(x => x.id === 'a').deleted === true, 'the old line was not erased');
    await timesAreNumbers(page, 'after drawing and erasing');
    await page.click('#vBack'); await page.waitForSelector('#libList');

    /* New version of that song */
    await songAct(page, 'newversion', 's1');
    await page.setInputFiles('#newVersionFile', path.join(FIX, 'two-page.pdf'));
    await page.click('.modal.nvask [data-ok]');
    await page.waitForFunction(() => /^New version in place/.test(document.querySelector('#toast').textContent), null, {timeout: 20000});
    const after = await idbAll(page, 'songs');
    assert(after.s1.pages === 2, 'New version did not take the new chart: ' + JSON.stringify(after.s1));
    await timesAreNumbers(page, 'after New version');
    await reloadTwice(page);
    await listed(page, 'after New version', songs, sets, colls);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

{name: 'recdates b: records already stored with odd times are put right at start; one that cannot be read is left in storage and said; a library that cannot be read says so', async run(ctx){
  const s = await ctx.session(), {page} = s;
  try{
    await s.context.addInitScript(() => {
      const all = IDBObjectStore.prototype.getAll;
      IDBObjectStore.prototype.getAll = function(...a){ if(localStorage.getItem('test-break') && this.name === 'songs') throw new Error('broken for this test'); return all.apply(this, a); };
    });
    await s.goto();
    await page.setInputFiles('#file', path.join(FIX, 'one-page.pdf'));
    await page.waitForSelector('#libList [data-open]');
    const first = Object.values(await idbAll(page, 'songs'))[0];
    const base = {...first, colls: []};
    delete base.updated;
    await rawPut(page, [['songs', first.id, {...base, song: 'Planted', title: 'Planted', added: ODD}],
      ['songs', 'mark1', {id: 'mark1', deleted: true, updated: ODD}],
      ['sets', 'p1', {id: 'p1', name: 'Planted Set', items: [{type: 'song', id: first.id}], colls: [], created: ODD}],
      ['sets', 'p2', {id: 'p2', name: 'Other Set', items: [], colls: [], created: 9, updated: ODD}],
      ['sets', 'mark2', {id: 'mark2', deleted: true, updated: 'x'}],
      ['colls', 'pc', {id: 'pc', name: 'Planted Band', created: ODD}],
      ['colls', 'mark3', {id: 'mark3', deleted: true, updated: ODD}],
      ['ink', first.id + ':1', {updated: ODD, strokes: [pen('a', .3, ODD)]}]]);
    await reloadTwice(page);
    await listed(page, 'records planted in storage', ['Planted'], ['Planted Set', 'Other Set'], ['Planted Band']);
    /* ink pages are put right when they are read */
    await page.click(`#libList [data-open="${first.id}"]`);
    await page.waitForSelector('#viewer.on #stage .sheet canvas');
    await waitFor(async () => typeof (await idbAll(page, 'ink'))[first.id + ':1'].updated === 'number', 'the page of marks was not put right when the song opened');
    await page.click('#vBack').catch(async () => { await page.keyboard.press('Escape'); });
    await timesAreNumbers(page, 'after the start');

    /* one record that cannot be read: not shown, not rewritten, said */
    const odd = {id: 'unread', name: 'Unreadable', items: [{type: 'break', id: 'b', name: ODD}], colls: [], created: 1, updated: 1};
    await rawPut(page, [['sets', 'unread', odd]]);
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    assert(/1 song or setlist could not be read, so it is not shown\. It is still stored on this tablet\./.test(await page.locator('#warn').textContent()), 'no line about the record that could not be read: ' + await page.locator('#warn').textContent());
    assert(JSON.stringify((await idbAll(page, 'sets')).unread) === JSON.stringify(odd), 'the unreadable record was written again');
    await page.click('#tSets');
    assert((await page.locator('#view').textContent()).includes('Planted Set'), 'the other setlists are not listed');

    /* the library itself cannot be read: words, not a blank page */
    await page.evaluate(() => localStorage.setItem('test-break', '1'));
    await page.reload();
    await page.waitForSelector('#warn [data-noopen]', {timeout: 10000});
    const warn = await page.locator('#warn [data-noopen]');
    assert(/could not open your library\. Your music is still stored/.test(await warn.textContent()) && await warn.getAttribute('role') === 'alert', 'wrong words: ' + await warn.textContent());
    await page.evaluate(() => localStorage.removeItem('test-break'));
    await page.reload(); await page.waitForSelector('#libList [data-open]');
  } finally { await s.close(); }
}},

{name: 'recdates c: a sync brings records with odd times from Drive: the other tablet keeps starting, and the next sync does nothing', async run(ctx){
  const {A, B} = await startPair(ctx);
  try{
    const g = A.google, drive = readDrive(g), t = Date.now();
    const H = sha256(ONE);
    putPdfFile(g, drive, 'od1', ONE);
    putRecordFile(g, drive, 'song', {...songRecord('od1', {hash: H, updated: t}), title: 'Drive Odd', song: 'Drive Odd', added: ODD, chartAt: ODD});
    putRecordFile(g, drive, 'set', {id: 'ods', name: 'Drive Odd Set', colls: [], items: [{type: 'song', id: 'od1'}], created: ODD, updated: t});
    putRecordFile(g, drive, 'coll', {id: 'odc', name: 'Drive Odd Band', created: ODD, updated: t});
    const r1 = await syncTap(B);
    assert(r1.state === 'finished', 'the sync did not finish: ' + r1.text);
    for(let i = 0; i < 2; i++){ await B.page.reload(); await B.page.waitForSelector('#libList [data-open]'); }
    assert(!(await B.page.locator('#warn .warn').count()), 'a warning on B: ' + await B.page.locator('#warn').textContent());
    const L = await libraryOf(B);
    assert(L.songs.od1 && L.sets.ods && L.colls.odc, 'the records did not arrive: ' + r1.text);
    await timesAreNumbers(B.page, 'on B after the sync');
    g.clearLog();
    const r2 = await syncTap(B);
    assert(r2.state === 'finished', 'the second sync did not finish: ' + r2.text);
    const n = reportCounts(r2.text);
    assert(!n.got.song && !n.got.set && !n.got.coll && !n.sent.song && !n.sent.set && !n.sent.coll, 'the second sync did something: ' + r2.text);
    const writes = g.requests.filter(e => e.by === 'B' && (e.kind === 'upload' || (e.kind === 'drive' && e.method !== 'GET')));
    assert(!writes.length, 'the second sync wrote to Drive: ' + writes.map(e => e.method + ' ' + e.path).join(', '));
    assert(JSON.stringify(await libraryOf(B)) === JSON.stringify(L), 'the second sync changed the library');
  } finally { await A.close(); await B.close(); }
}},

{name: 'recdates d: marks whose width or colour is not one restore with an ordinary width in black, and the eraser takes them', async run(ctx){
  const marks = [{...pen('a', .3), w: 'abc'}, {...pen('b', .5), t: 'hl', w: ODD, c: ODD}, {...pen('c', .7), w: undefined, c: ['#ff0000']}, {...pen('d', .85), w: -1}];
  const zip = new JSZip();
  zip.file('files/s1.pdf', ONE);
  zip.file('library.json', JSON.stringify({app: 'setlist-stand', version: 3, saved: new Date().toISOString(), sets: [], colls: [],
    songs: [{id: 's1', title: 'Marked', song: 'Marked', artist: '', version: '', archived: false, colls: [], pages: 1, hash: sha256(ONE), added: 1, updated: 2}],
    ink: {'s1:1': {updated: 3, strokes: marks}}}));
  const file = path.join(TMP, 'recdates-marks.zip');
  await fsp.writeFile(file, await zip.generateAsync({type: 'nodebuffer'}));
  const s = await ctx.session(), {page} = s;
  try{
    await s.goto();
    await restoreZip(page, file, 30000);
    const got = (await idbAll(page, 'ink'))['s1:1'].strokes;
    assert(JSON.stringify(got.map(x => x.w)) === '[0.003,0.02,0.003,0.003]', 'widths: ' + JSON.stringify(got.map(x => x.w)));
    assert(got.map(x => x.c).join() === '#1a1a1a,#000000,#000000,#1a1a1a', 'colours: ' + JSON.stringify(got.map(x => x.c)));
    await page.click('#libList [data-open="s1"]');
    await page.waitForSelector('#viewer.on #stage .sheet canvas');
    if(await page.locator('#viewer.hide').count()){ await page.mouse.click(640, 420); await page.waitForSelector('#viewer:not(.hide)'); }
    if(await page.locator('#tools').isHidden()) await page.click('#vAnn');
    await annotSettled(page);
    const box = await page.locator('#stage .ink[data-pn="1"]').boundingBox(), at = (x, y) => ({x: box.x + box.width * x, y: box.y + box.height * y});
    if(await page.getAttribute('#tools [data-tool=erase]', 'aria-pressed') !== 'true') await page.click('#tools [data-tool=erase]');
    await mouseLine(page, at(.5, .2), at(.5, .92), 60);
    await waitFor(async () => (await idbAll(page, 'ink'))['s1:1'].strokes.every(x => x.deleted), async () => 'the eraser left ' + (await idbAll(page, 'ink'))['s1:1'].strokes.filter(x => !x.deleted).map(x => x.id));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}}

];
