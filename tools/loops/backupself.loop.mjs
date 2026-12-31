/*
 * A backup always restores: a chart with a page count the app does not take is refused when it is added, a library that already
 * holds one (or a record too long for a restore) still gives a backup that restores, what is left out is named, and restore's
 * limits are no higher than a sync's. A missing or impossible page count comes from the PDF and keeps every page of marks, and
 * a huge one is brought down at start so New version, Copy song and Share answer at once.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {FIX, TMP, JSZip, PDFDocument, assert, sleep, sha256, idbAll, fileHashes, snapshot, diff, backupNow, wipe, restoreZip, download, openBackupMenu} from './harness.mjs';
import {songAct, songDelete} from './songrow.mjs';
import {passMarks, closeDone} from './share-lib.mjs';

const ONE = fs.readFileSync(path.join(FIX, 'one-page.pdf')), H = sha256(ONE);
const TWO = fs.readFileSync(path.join(FIX, 'two-page.pdf'));
const THREE = fs.readFileSync(path.join(FIX, 'three-page.pdf'));
const noPages = count => Buffer.from(`%PDF-1.4\n1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj\n2 0 obj <</Type/Pages/Count ${count}/Kids[]>> endobj\ntrailer <</Root 1 0 R>>\n%%EOF\n`);
async function manyPages(n){
  const doc = await PDFDocument.create();
  for(let i = 0; i < n; i++) doc.addPage([200, 200]);
  return Buffer.from(await doc.save());
}
async function toast(page, re, what){
  await page.waitForFunction(src => new RegExp(src).test(document.querySelector('#toast').textContent), re.source, {timeout: 30000})
    .catch(async () => { throw new Error(`${what}: the message is "${await page.locator('#toast').textContent()}", expected ${re}`); });
}
const clear = page => page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
const rawPut = (page, rows) => page.evaluate(rows => new Promise((res, rej) => {
  const r = indexedDB.open('setlist-stand');
  r.onerror = () => rej(r.error);
  r.onsuccess = () => {
    const d = r.result, t = d.transaction([...new Set(rows.map(x => x[0]))], 'readwrite');
    for(const [st, k, v, pdf] of rows) t.objectStore(st).put(pdf ? new Blob([Uint8Array.from(v)], {type: 'application/pdf'}) : v, k);
    t.oncomplete = () => { d.close(); res(); }; t.onerror = () => rej(t.error);
  };
}), rows);
const libraryJson = async file => JSON.parse(await (await JSZip.loadAsync(await fsp.readFile(file))).file('library.json').async('string'));
let zipN = 0;
async function zipOf(lib, files = {}){
  const z = new JSZip();
  for(const [id, buf] of Object.entries(files)) z.file(`files/${id}.pdf`, buf);
  z.file('library.json', JSON.stringify({app: 'setlist-stand', version: 3, saved: new Date().toISOString(), songs: [], sets: [], colls: [], ink: {}, ...lib}));
  const f = path.join(TMP, `backupself-${++zipN}.zip`);
  await fsp.writeFile(f, await z.generateAsync({type: 'nodebuffer', compression: 'DEFLATE'}));
  return f;
}
const rec = (id, more = {}) => ({id, title: 'Song ' + id, song: 'Song ' + id, artist: '', version: '', archived: false, colls: [], pages: 1, hash: H, added: 1000, updated: 2000, ...more});

/* Four songs, each with its own bytes (so a stored Blob can be told apart by its size), marks on a and b, and a setlist of a, b, c. */
const PART = {a: Buffer.concat([ONE, Buffer.from('\n% a\n')]), b: Buffer.concat([TWO, Buffer.from('\n% ' + 'b'.repeat(91) + '\n')]),
  c: Buffer.concat([THREE, Buffer.from('\n% ' + 'c'.repeat(17) + '\n')]), d: Buffer.concat([ONE, Buffer.from('\n% ' + 'd'.repeat(333) + '\n')])};
const line = id => ({updated: 5, strokes: [{id: 'm-' + id, t: 'pen', c: '#1a1a1a', w: .003, p: [[.1, .1], [.2, .2]], updated: 5}]});
async function fourSongs(page){
  const songs = Object.entries(PART).map(([id, bytes]) => rec(id, {hash: sha256(bytes), pages: {a: 1, b: 2, c: 3, d: 1}[id]}));
  await restoreZip(page, await zipOf({songs, sets: [{id: 'gig', name: 'Gig', items: ['a', 'b', 'c'].map(id => ({type: 'song', id})), colls: [], created: 10, updated: 20}],
    ink: {'a:1': line('a'), 'b:1': line('b')}}, PART), 30000);
  await page.reload(); await page.waitForSelector('#libList [data-open]');
}
/* Makes reads fail, in this page only, until it is reloaded. blobs: {size: times} - that many reads of a stored Blob of that size
   reject. gets: {'store/key': times} - that many reads of that record throw ('*' as the key: any record of the store). Every
   refused read is counted in window.__failed. */
const failReads = (page, {blobs = {}, gets = {}}) => page.evaluate(([blobs, gets]) => {
  const no = what => { window.__failed.push(what); return new DOMException('The requested file could not be read', 'NotReadableError'); };
  window.__failed = [];
  const read = Blob.prototype.arrayBuffer;
  Blob.prototype.arrayBuffer = function(){
    if(blobs[this.size] > 0){ blobs[this.size]--; return Promise.reject(no('blob ' + this.size)); }
    return read.call(this);
  };
  const get = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function(k){
    for(const at of [this.name + '/' + k, this.name + '/*']) if(gets[at] > 0){ gets[at]--; throw no(this.name + '/' + k); }
    return get.call(this, k);
  };
}, [blobs, gets]);
const ALWAYS = 1e9;
const lastBackup = page => page.evaluate(() => localStorage.getItem('ss-last-backup'));

export const loops = [

{name: 'backupself a: a PDF with no pages, or too many, is refused in words by Add PDFs and New version', async run(ctx){
  const s = await ctx.session(), {page} = s;
  const zero = path.join(TMP, 'nopages.pdf'), neg = path.join(TMP, 'minus.pdf'), big = path.join(TMP, 'huge-book.pdf');
  await fsp.writeFile(zero, noPages(0)); await fsp.writeFile(neg, noPages(-5)); await fsp.writeFile(big, await manyPages(5001));
  try{
    await s.goto();
    await page.setInputFiles('#file', [zero, path.join(FIX, 'one-page.pdf')]);
    await toast(page, /Added 1 song\. nopages\.pdf has no pages, so it was not added/, 'Add PDFs, no pages');
    let songs = Object.values(await idbAll(page, 'songs'));
    assert(songs.length === 1 && songs[0].pages === 1, 'only the good PDF should be stored: ' + JSON.stringify(songs));
    await clear(page);
    await page.setInputFiles('#file', big);
    await toast(page, /huge-book\.pdf has 5001 pages, more than ChartShark takes \(5000\), so it was not added/, 'Add PDFs, too many pages');
    await clear(page);
    await page.setInputFiles('#file', neg);
    await toast(page, /minus\.pdf has no pages|Could not read minus\.pdf/, 'Add PDFs, a negative count');
    assert(Object.keys(await idbAll(page, 'files')).length === 1, 'a refused PDF was stored');
    const before = await snapshot(page);
    for(const [file, re] of [[zero, /nopages\.pdf has no pages\. Nothing was changed\./], [big, /has 5001 pages, more than ChartShark takes \(5000\)\. Nothing was changed\./]]){
      await clear(page);
      await songAct(page, 'newversion', songs[0].id);
      await page.setInputFiles('#newVersionFile', file);
      await toast(page, re, 'New version');
      assert(!(await page.locator('.modal').count()), 'New version asked about a PDF it refuses');
    }
    assert(!diff(await snapshot(page), before).length, 'a refused New version changed the library');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

{name: 'backupself b: songs already stored with a bad page count still give a backup that restores with the same PDF; a record too long is left out and named', async run(ctx){
  const s = await ctx.session(), {page} = s;
  try{
    await s.goto();
    await page.setInputFiles('#file', path.join(FIX, 'one-page.pdf'));
    await page.waitForSelector('#libList [data-open]');
    const bytes = [...ONE];
    await rawPut(page, ['zero', 'minus', 'huge', 'big'].flatMap((id, i) => [['files', id, bytes, true],
      ['songs', id, rec(id, {pages: [0, -5, 30000000, 1][i], ...(id === 'big' ? {title: 'Too Long', song: 'Too Long', notes: 'x'.repeat(1.1e6)} : {})})]]));
    await rawPut(page, [['ink', 'huge:2', {updated: 5, strokes: [{id: 'm', t: 'pen', c: '#1a1a1a', w: .003, p: [[.1, .1], [.2, .2]], updated: 5}]}]]);
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    const before = await snapshot(page);
    await clear(page);
    const {file} = await backupNow(page);
    const box = page.locator('.modal.backupleft');
    await box.waitFor({timeout: 10000});
    const text = (await box.innerText()).replace(/\s+/g, ' ');
    assert(/Backup saved, but 1 song could not be put in it: "Too Long"/.test(text), 'the box does not name what was left out: ' + text);
    await box.locator('[data-x]').click();
    assert(!diff(await snapshot(page), before).length, 'Back up changed the library');
    const lib = await libraryJson(file);
    const pages = Object.fromEntries(lib.songs.map(x => [x.id, x.pages]));
    assert(pages.zero === 1 && pages.minus === 1 && pages.huge === 5000 && !('big' in pages), 'pages in the backup: ' + JSON.stringify(pages));
    const zip = await JSZip.loadAsync(await fsp.readFile(file));
    assert(!zip.file('files/big.pdf'), 'the PDF of a left-out song is in the zip');
    await restoreZip(page, file, 60000);                  // over the same library: it must not walk millions of claimed pages
    await wipe(page); await page.reload(); await page.waitForSelector('#libList');
    await restoreZip(page, file, 30000);
    const hashes = await fileHashes(page);
    for(const id of ['zero', 'minus', 'huge']) assert(hashes[id] === H, `${id}: the PDF did not come back byte for byte`);
    assert((await idbAll(page, 'ink'))['huge:2'], 'the marks of the song with a bad count did not come back');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

{name: 'backupself c: an ordinary library is written to library.json exactly as before: record order, page order, empty and stray pages left out, marks past the last page said', async run(ctx){
  const s = await ctx.session(), {page} = s;
  try{
    await s.goto();
    const bytes = [...ONE];
    const a = rec('a', {pages: 12, colls: ['c']}), b = rec('b', {hash: undefined}), gone = {id: 'd', deleted: true, updated: 3000};
    delete b.hash;
    const set = {id: 'l', name: 'List', items: [{type: 'song', id: 'a'}, {type: 'break', id: 'k', name: 'Break'}], colls: [], created: 10, updated: 20};
    const coll = {id: 'c', name: 'Band', created: 30, updated: 40};
    const pen = id => ({id, t: 'pen', c: '#1a1a1a', w: .003, p: [[.1, .1], [.2, .2]], updated: 50});
    const pg = id => ({updated: 60, strokes: [pen(id)]});
    await rawPut(page, [['files', 'a', bytes, true], ['files', 'b', bytes, true], ['songs', 'a', a], ['songs', 'b', b], ['songs', 'd', gone], ['sets', 'l', set], ['colls', 'c', coll],
      ['ink', 'a:10', pg('ten')], ['ink', 'a:2', pg('two')], ['ink', 'a:3', {updated: 1, strokes: []}], ['ink', 'a:13', pg('stray')], ['ink', 'b:1', pg('bee')], ['ink', 'd:1', pg('deleted')]]);
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    const {file} = await backupNow(page);
    const got = await libraryJson(file);
    const want = {app: 'setlist-stand', version: 3, saved: got.saved, songs: [a, {...b, hash: H}, gone], sets: [set], colls: [coll],
      ink: {'a:2': pg('two'), 'a:10': pg('ten'), 'b:1': pg('bee')}};
    /* a record the upgrade filled in keeps its own key order, so compare record by record as well as the order of everything */
    assert(!diff(got, want).length, 'library.json differs: ' + diff(got, want).join(' | '));
    assert(got.songs.map(x => x.id).join() === 'a,b,d' && Object.keys(got.ink).join() === 'a:2,a:10,b:1', `order: ${got.songs.map(x => x.id)} / ${Object.keys(got.ink)}`);
    const box = page.locator('.modal.backupleft');
    await box.waitFor({timeout: 10000});
    const said = await box.locator('.duplist li').allTextContents();
    assert(said.join('|') === 'the marks past page 12 of "Song a"', 'only the page of marks past the last page should be named: ' + said.join('|'));
  } finally { await s.close(); }
}},

{name: 'backupself d: restore refuses more records than a sync takes, a record too long and a version that is not a number, and writes nothing', async run(ctx){
  const s = await ctx.session(), {page} = s;
  try{
    await s.goto();
    await page.setInputFiles('#file', path.join(FIX, 'one-page.pdf'));
    await page.waitForSelector('#libList [data-open]');
    const before = await snapshot(page);
    const many = (n, f) => Array.from({length: n}, (_, i) => f(i));
    const gone = i => ({id: 'x' + i, deleted: true, updated: 1});
    const odd = {valueOf: 1, toString: 1};
    const cases = [
      ['20001 songs', {songs: many(20001, gone)}, /\(more than 20000 songs\)\. Nothing was changed\./],
      ['5001 setlists', {sets: many(5001, gone)}, /\(more than 5000 setlists\)\. Nothing was changed\./],
      ['2001 collections', {colls: many(2001, gone)}, /\(more than 2000 collections\)\. Nothing was changed\./],
      ['100001 pages of marks', {ink: Object.fromEntries(many(100001, i => ['z' + (i % 25) + ':' + (1 + Math.floor(i / 25)), {updated: 1, strokes: []}]))}, /\(more than 100000 pages of marks\)\. Nothing was changed\./],
      ['a setlist too long', {sets: [{id: 'l', name: 'L', items: [], colls: [], extra: 'x'.repeat(1.1e6)}]}, /\(a setlist of more than 1000000 characters\)\. Nothing was changed\./],
      ['a page count that is not a number', {songs: [rec('a', {pages: odd})]}, /something the app can't read .*Nothing was changed\./],
      ['a title that is not text', {songs: [rec('a', {title: odd})]}, /Nothing was changed\./],
      ['a version that is an object', {version: odd}, /^That file is not a ChartShark backup$/],
      ['a version that is a word', {version: 'three'}, /^That file is not a ChartShark backup$/],
    ];
    for(const [what, lib, re] of cases){
      await clear(page);
      await page.click('#tLib');
      await page.setInputFiles('#restoreFile', await zipOf(lib, lib.songs && lib.songs.length === 1 ? {a: ONE} : {}));
      await toast(page, re, what);
      await page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 10000});
      assert(!diff(await snapshot(page), before).length, `${what}: the library changed`);
    }
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

{name: 'backupself e: a song with no page count, or 0, is backed up with the pages its PDF has and every page of marks, and keeps them when restored over itself', async run(ctx){
  const s = await ctx.session(), {page} = s;
  try{
    await s.goto();
    const mark = id => ({updated: 60, strokes: [{id, t: 'pen', c: '#1a1a1a', w: .003, p: [[.1, .1], [.2, .2]], updated: 50}]});
    const none = rec('none', {hash: sha256(TWO)}), zero = rec('zero', {pages: 0, hash: sha256(TWO)}), far = rec('far', {pages: 0}), bare = rec('bare', {pages: 0, hash: sha256(TWO)});
    delete none.pages;
    await rawPut(page, [['files', 'none', [...TWO], true], ['files', 'zero', [...TWO], true], ['files', 'far', [...ONE], true], ['files', 'bare', [...TWO], true],
      ['songs', 'none', none], ['songs', 'zero', zero], ['songs', 'far', far], ['songs', 'bare', bare],
      ['ink', 'none:2', mark('n')], ['ink', 'zero:2', mark('z')], ['ink', 'far:3', mark('f')]]);
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    const {file} = await backupNow(page);
    const lib = await libraryJson(file);
    const pages = Object.fromEntries(lib.songs.map(x => [x.id, x.pages]));
    assert(pages.none === 2 && pages.zero === 2 && pages.bare === 2 && pages.far === 3, 'pages in the backup: ' + JSON.stringify(pages));
    assert(Object.keys(lib.ink).sort().join() === 'far:3,none:2,zero:2', 'marks in the backup: ' + Object.keys(lib.ink));
    assert(!(await page.locator('.modal.backupleft').count()), 'something was said to be left out');
    await restoreZip(page, file, 30000);
    const ink = await idbAll(page, 'ink'), songs = await idbAll(page, 'songs');
    for(const [k, id] of [['none:2', 'n'], ['zero:2', 'z'], ['far:3', 'f']]) assert(ink[k] && ink[k].strokes.some(x => x.id === id && !x.deleted), `${k}: the marks did not stay after the restore`);
    assert(songs.none.pages === 2 && songs.zero.pages === 2 && songs.far.pages === 3, 'restored page counts: ' + JSON.stringify(songs));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

{name: 'backupself f: a song stored with millions of pages is brought down to the most a chart has at start, and Share, Copy song and New version answer at once', async run(ctx){
  const s = await ctx.session(), {page} = s;
  try{
    await s.goto();
    await rawPut(page, [['files', 'huge', [...ONE], true], ['songs', 'huge', rec('huge', {pages: 30000000})]]);
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    const got = (await idbAll(page, 'songs')).huge;
    assert(got.pages === 5000 && got.updated === 2000, 'the stored count should be 5000 with nothing else changed: ' + JSON.stringify(got));

    await download(page, async () => { await songAct(page, 'share', 'huge'); await passMarks(page, {include: true}); });
    await closeDone(page);

    await songAct(page, 'copy', 'huge');
    await page.fill('.modal.copyask input', 'Band two');
    await page.click('.modal.copyask [data-ok]');
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 2, null, {timeout: 30000});

    await clear(page);
    await songAct(page, 'newversion', 'huge');
    await page.setInputFiles('#newVersionFile', path.join(FIX, 'two-page.pdf'));
    await page.click('.modal.nvask [data-ok]');
    await toast(page, /^New version in place/, 'New version');
    assert((await idbAll(page, 'songs')).huge.pages === 2, 'New version did not take the new chart');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

{name: 'backupself g: marks past the stored page count go into a backup, and restoring an older backup over them keeps every one in Archived', async run(ctx){
  const s = await ctx.session(), {page} = s;
  try{
    await s.goto();
    const h = sha256(THREE), mark = (id, t = 60) => ({updated: t, strokes: [{id, t: 'pen', c: '#1a1a1a', w: .003, p: [[.1, .1], [.2, .2]], updated: t - 10}]});
    const short = rec('short', {hash: h}), none = rec('none', {hash: h}), zero = rec('zero', {pages: 0, hash: h});
    delete none.pages;
    await rawPut(page, [...['short', 'none', 'zero'].map(id => ['files', id, [...THREE], true]), ['songs', 'short', short], ['songs', 'none', none], ['songs', 'zero', zero]]);
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    const older = (await backupNow(page)).file;
    const at = [['short', 3], ['none', 2], ['zero', 1]];
    await rawPut(page, at.map(([id, p]) => ['ink', `${id}:${p}`, mark('m-' + id)]));
    const lib = await libraryJson((await backupNow(page)).file);
    assert(Object.keys(lib.ink).sort().join() === 'none:2,short:3,zero:1' && lib.songs.find(x => x.id === 'short').pages === 3,
      `the backup holds marks ${Object.keys(lib.ink)}, short has ${lib.songs.find(x => x.id === 'short').pages} pages`);
    assert(!(await page.locator('.modal.backupleft').count()), 'something was said to be left out');

    /* a stroke drawn on the page past the count while the question is open: nothing is written over it */
    await clear(page);
    await page.click('#tLib');
    await page.setInputFiles('#restoreFile', older);
    await page.waitForSelector('.modal.restoreask');
    const both = mark('m-short', 70); both.strokes.push({...mark('later', 70).strokes[0]});
    await rawPut(page, [['ink', 'short:3', both]]);
    await page.click('.modal.restoreask [data-ok]');
    await toast(page, /changed while the restore was waiting\. Nothing was changed/, 'a mark drawn while the question was open');
    assert((await idbAll(page, 'ink'))['short:3'].strokes.length === 2, 'the marks on page 3 after the refused restore');

    await restoreZip(page, older, 30000);
    const ink = await idbAll(page, 'ink'), songs = Object.values(await idbAll(page, 'songs'));
    for(const [id, p] of at){
      const copy = songs.find(x => x.copyOf === id && x.archived);
      assert(copy, `${id}: no copy was kept in Archived (asked: ${restoreZip.last.asked})`);
      assert((ink[`${copy.id}:${p}`]?.strokes || []).some(x => x.id === 'm-' + id), `${id}: the copy does not hold the marks of page ${p}`);
      assert(!(ink[`${id}:${p}`]?.strokes || []).some(x => !x.deleted), `${id}: page ${p} is not as in the backup`);
    }
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

{name: 'backupself h: a second restore keeps the setlist again when only the marks past the stored page count are different', async run(ctx){
  const s = await ctx.session(), {page} = s;
  try{
    await s.goto();
    const h = sha256(THREE), song = rec('a', {hash: h});
    const set = (items, updated) => ({id: 'gig', name: 'Gig', items, colls: [], created: 10, updated});
    const mark = (id, x) => ({updated: Date.now(), strokes: [{id, t: 'pen', c: '#1a1a1a', w: .003, p: [[x, .1], [.2, .2]], updated: Date.now()}]});
    const older = await zipOf({songs: [song], sets: [set([], 20)]}, {a: THREE});
    await rawPut(page, [['files', 'a', [...THREE], true], ['songs', 'a', song]]);
    for(const [id, x] of [['first', .1], ['second', .5]]){
      await rawPut(page, [['sets', 'gig', set([{type: 'song', id: 'a'}], Date.now())], ['ink', 'a:3', mark(id, x)]]);
      await page.reload(); await page.waitForSelector('#libList [data-open]');
      await restoreZip(page, older, 30000);
    }
    const names = Object.values(await idbAll(page, 'sets')).filter(x => !x.deleted && x.id !== 'gig').map(x => x.name).sort();
    assert(names.join('|') === 'Gig (before restore)|Gig (before restore) (2)', 'kept setlists: ' + names.join('|'));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

{name: 'backupself i: one chart that cannot be read is tried twice, named, and the backup goes on but does not count; a song with no PDF is named too; the rest restores byte for byte', async run(ctx){
  const s = await ctx.session({serviceWorkers: 'block'}), {page} = s;
  try{
    await s.goto();
    await fourSongs(page);
    await rawPut(page, [['songs', 'e', rec('e')]]);                         // a song with no stored PDF
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    await page.evaluate(() => localStorage.setItem('ss-last-backup', '12345'));
    await failReads(page, {blobs: {[PART.b.length]: ALWAYS}});
    await clear(page);
    const {file} = await backupNow(page);
    await toast(page, /^Backup saved\. 1 song had no PDF and was left out\.$/, 'Back up');
    const box = page.locator('.modal.backupleft');
    await box.waitFor({timeout: 10000});
    const text = (await box.innerText()).replace(/\s+/g, ' ');
    assert(/Backup saved, but 2 songs could not be put in it:/.test(text) && text.includes('"Song b"') && text.includes('"Song e"'), 'the box does not name both songs: ' + text);
    /* "still on this tablet" is not true of a song with no PDF */
    assert(!/still on this tablet/.test(text) && text.includes('Nothing on this tablet was changed.'), 'the box says something untrue of a song with no PDF: ' + text);
    await box.locator('[data-x]').click();
    assert(await page.evaluate(() => window.__failed.length) === 2, 'the unreadable chart was read ' + await page.evaluate(() => window.__failed.length) + ' times, expected 2');
    assert(await lastBackup(page) === '12345', 'a backup that lacks a chart was counted: ' + await lastBackup(page));
    const lib = await libraryJson(file);
    assert(lib.songs.map(x => x.id).sort().join() === 'a,c,d', 'songs in the backup: ' + lib.songs.map(x => x.id).join());
    assert(Object.keys(lib.ink).join() === 'a:1', 'marks in the backup: ' + Object.keys(lib.ink).join());
    await wipe(page); await page.reload(); await page.waitForSelector('#libList');
    await restoreZip(page, file, 30000);
    const hashes = await fileHashes(page);
    assert(Object.keys(hashes).sort().join() === 'a,c,d', 'PDFs after the restore: ' + Object.keys(hashes).join());
    for(const id of ['a', 'c', 'd']) assert(hashes[id] === sha256(PART[id]), `${id}: the PDF did not come back byte for byte`);
    assert((await idbAll(page, 'ink'))['a:1'], 'the marks did not come back');
    assert((await idbAll(page, 'sets')).gig.items.map(x => x.id).join() === 'a,b,c', 'the setlist lost a row: ' + JSON.stringify((await idbAll(page, 'sets')).gig.items));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

{name: 'backupself j: storage that is not answering makes no backup and says so; the last-backup time stays', async run(ctx){
  const s = await ctx.session({serviceWorkers: 'block'}), {page} = s;
  try{
    await s.goto();
    await fourSongs(page);
    let downloads = 0;
    page.on('download', () => downloads++);
    const cases = [
      ['no chart can be read (the records can)', {blobs: Object.fromEntries(Object.values(PART).map(b => [b.length, ALWAYS]))}],
      ['one chart reads and the rest do not', {blobs: Object.fromEntries(['b', 'c', 'd'].map(id => [PART[id].length, ALWAYS]))}],
      ['no read of a chart or a song answers', {gets: {'files/*': ALWAYS, 'songs/*': ALWAYS}}],
      ['one chart and then its own record do not answer', {gets: {'files/b': ALWAYS, 'songs/b': ALWAYS}}]];
    for(const [what, fail] of cases){
      await page.reload(); await page.waitForSelector('#libList [data-open]');
      await page.evaluate(() => localStorage.setItem('ss-last-backup', '12345'));
      await failReads(page, fail);
      await clear(page);
      await page.click('#tLib');
      await openBackupMenu(page, 'backup');
      await toast(page, /^This tablet's storage is not answering, so no backup was made\. Reload ChartShark and try again\.$/, what);
      await sleep(500);
      assert(!downloads, what + ': a file was saved');
      assert(!(await page.locator('.modal').count()), what + ': a box is open');
      assert(await lastBackup(page) === '12345', what + ': the last-backup time changed to ' + await lastBackup(page));
    }
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

{name: 'backupself k: a read that fails once and then answers gives a complete backup', async run(ctx){
  const s = await ctx.session({serviceWorkers: 'block'}), {page} = s;
  try{
    await s.goto();
    await fourSongs(page);
    await failReads(page, {blobs: {[PART.b.length]: 1}, gets: {'files/c': 1}});
    await clear(page);
    const {file} = await backupNow(page);
    await toast(page, /^Backup saved$/, 'Back up');
    assert(await page.evaluate(() => window.__failed.length) === 2, 'the two planned failures did not both happen: ' + await page.evaluate(() => window.__failed.join()));
    assert(!(await page.locator('.modal.backupleft').count()), 'something was said to be left out');
    const lib = await libraryJson(file), zip = await JSZip.loadAsync(await fsp.readFile(file));
    assert(lib.songs.map(x => x.id).sort().join() === 'a,b,c,d', 'songs in the backup: ' + lib.songs.map(x => x.id).join());
    for(const id of ['a', 'b', 'c', 'd']) assert(sha256(await zip.file(`files/${id}.pdf`).async('nodebuffer')) === sha256(PART[id]), `${id}: not the stored bytes`);
    assert(Object.keys(lib.ink).sort().join() === 'a:1,b:1', 'marks in the backup: ' + Object.keys(lib.ink).join());
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

{name: 'backupself l: a backup that lacks a chart is saved and named but the reminder stays, and goes once the damaged song is deleted and a new backup made', async run(ctx){
  const s = await ctx.session({serviceWorkers: 'block'}), {page} = s;
  try{
    await s.goto();
    await fourSongs(page);
    await page.evaluate(() => localStorage.setItem('ss-last-backup', '1000'));            // before the songs' own times (2000): they count as changed
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    const nudge = () => page.locator('#libNudge').innerText();
    assert(/Changes since your last backup/.test(await nudge()), 'no reminder before the backup: ' + await nudge());
    await failReads(page, {blobs: {[PART.c.length]: ALWAYS}});
    const {file} = await backupNow(page);
    const box = page.locator('.modal.backupleft');
    await box.waitFor({timeout: 10000});
    const text = (await box.innerText()).replace(/\s+/g, ' ');
    assert(/Backup saved, but 1 song could not be put in it: "Song c" \(its chart could not be read\)/.test(text), 'the box does not name the chart: ' + text);
    assert(text.includes('This backup does not clear the reminder to back up') && /Reload ChartShark and back up again first.*Add PDFs.*put the new copy in its setlists.*delete the damaged one.*pen marks go with it/.test(text),
      'the box does not say to reload first, or what deleting costs: ' + text);
    await box.locator('[data-x]').click();
    assert((await libraryJson(file)).songs.map(x => x.id).sort().join() === 'a,b,d', 'the other songs are not in the backup');
    assert(await lastBackup(page) === '1000', 'a backup that lacks a chart was counted: ' + await lastBackup(page));
    assert(/Changes since your last backup/.test(await nudge()), 'the reminder went after a backup that lacks a chart: ' + await nudge());

    await songDelete(page, 'c');
    await page.waitForFunction(() => !document.querySelector('#libList [data-songmenu="c"]'));
    await clear(page);
    await backupNow(page);
    await toast(page, /^Backup saved$/, 'the backup after the delete');
    assert(!(await page.locator('.modal.backupleft').count()), 'something was said to be left out');
    assert(Number(await lastBackup(page)) > 1000, 'the whole backup was not counted');
    await page.waitForFunction(() => !/backup|backed up/i.test(document.querySelector('#libNudge').textContent), null, {timeout: 5000})
      .catch(async () => { throw new Error('the reminder stays after a whole backup: ' + await nudge()); });
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},

{name: 'backupself m: a restore, share package or chart update file that will not read is said so, not "not a backup"; it works once the file reads', async run(ctx){
  const s = await ctx.session(), {page} = s;
  try{
    await s.goto();
    await page.setInputFiles('#file', path.join(FIX, 'one-page.pdf'));
    await page.waitForSelector('#libList [data-open]');
    const {file} = await backupNow(page);
    const zipped = async (name, entries) => {
      const z = new JSZip();
      for(const [n, v] of Object.entries(entries)) z.file(n, v);
      const f = path.join(TMP, name);
      await fsp.writeFile(f, await z.generateAsync({type: 'nodebuffer'}));
      return f;
    };
    const share = await zipped('gone-share.zip', {'share.json': JSON.stringify({app: 'setlist-stand', kind: 'share', version: 1, songs: []})});
    const update = await zipped('gone-update.zip', {'update.json': JSON.stringify({app: 'setlist-stand', kind: 'chart-update', version: 1, charts: []})});
    /* window.__gone: {name, slices, whole}. slices: reading any piece of a picked file fails; whole: reading all of it fails */
    await page.evaluate(() => {
      const no = () => new DOMException('The requested file could not be read', window.__gone.name);
      const slice = File.prototype.slice;
      File.prototype.slice = function(...a){
        const b = slice.apply(this, a);
        if(window.__gone && window.__gone.slices) b.arrayBuffer = b.text = () => Promise.reject(no());
        return b;
      };
      const read = FileReader.prototype.readAsArrayBuffer;
      FileReader.prototype.readAsArrayBuffer = function(b){
        if(window.__gone && window.__gone.whole && b instanceof File){ const error = no(); setTimeout(() => this.onerror({target: {error}}), 0); return; }
        return read.call(this, b);
      };
    });
    const before = await snapshot(page);
    const rest = 'could not be read just now\\. Nothing was changed\\. If it is in Google Drive or on a card, copy it to this tablet first, then try again\\.';
    const cases = [
      ['nothing of the file reads', {name: 'NotReadableError', slices: true, whole: true}],
      ['only the pieces fail', {name: 'NotReadableError', slices: true}],
      ['the read fails in the middle', {name: 'NotFoundError', whole: true}],
      ['an error with another name', {name: 'AbortError', slices: true, whole: true}],
    ];
    for(const [what, gone] of cases){
      await page.evaluate(g => { window.__gone = g; }, gone);
      await clear(page);
      await page.click('#tLib');
      await page.setInputFiles('#restoreFile', file);
      await toast(page, new RegExp(`^That file ${rest}$`), 'Restore, ' + what);
      await page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 10000});
      for(const [input, f, word] of [['#shareFile', share, 'package'], ['#chartUpdateFile', update, 'file']]){
        await page.setInputFiles(input, f);
        const box = page.locator('.modal').filter({hasText: "Can't import"});
        await box.waitFor({timeout: 10000});
        const text = (await box.locator('p').innerText()).trim();
        assert(new RegExp(`^That ${word} ${rest}$`).test(text), `${input}, ${what}: "${text}"`);
        await box.locator('[data-x]').click();
        await page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 10000});
      }
    }
    assert(!diff(await snapshot(page), before).length, 'a file that would not read changed the library');
    await page.evaluate(() => { window.__gone = null; });
    await restoreZip(page, file, 60000);
  } finally { await s.close(); }
}},

{name: 'backupself n: a backup bigger than restore takes is saved, says so in a box that stays, and does not count', async run(ctx){
  const s = await ctx.session(), {page} = s;
  const limits = o => page.evaluate(`(async () => { const m = await import(new URL('js/backup.js', location.href).href); Object.assign(m.restoreLimits, ${JSON.stringify(o)}); })()`);
  try{
    await s.goto();
    await page.setInputFiles('#file', path.join(FIX, 'one-page.pdf'));
    await page.waitForSelector('#libList [data-open]');
    const end = 'It still holds every PDF, and a computer can open it\\. Delete charts you no longer need, then back up again\\.';
    for(const [what, low, why] of [
      ['the file', {maxFile: 1000}, 'It is \\d+ KB, and ChartShark can restore up to 1 KB\\.'],
      ['the list of songs', {maxFile: 1.5e9, maxJson: 50}, 'Its list of songs, setlists and pen marks is \\d+ KB, and ChartShark can restore up to 0 KB\\.'],
      ['the list of files', {maxJson: 200e6, maxDirectory: 40}, 'It has more files in it than ChartShark can restore\\.'],
    ]){
      await limits(low);
      await clear(page);
      const {file} = await backupNow(page);
      const box = page.locator('.modal.backupbig');
      await box.waitFor({timeout: 10000}).catch(async () => { throw new Error(`${what} too big: no box; the message is "${await page.locator('#toast').textContent()}"`); });
      const text = (await box.locator('p').innerText()).trim();
      assert(new RegExp(`^This backup is too big to bring back\\. ${why} ${end}$`).test(text), `${what}: "${text}"`);
      assert((await JSZip.loadAsync(await fsp.readFile(file))).file(/^files\/.*\.pdf$/).length === 1, what + ': the file saved does not hold the PDF');
      assert(await lastBackup(page) === null, what + ': a backup that cannot be restored counted as a backup');
      assert(!/Backup saved/.test(await page.locator('#toast').textContent()), what + ': it also says "Backup saved"');
      await box.locator('[data-x]').click();
      assert(await page.locator('[data-backupnow]').count() > 0, what + ': the reminder to back up went away');
    }
    await limits({maxDirectory: 10e6});
    await clear(page);
    await backupNow(page);
    await toast(page, /^Backup saved$/, 'a backup within the limits');
    assert(!(await page.locator('.modal').count()) && await lastBackup(page) !== null, 'a backup within the limits did not count');
  } finally { await s.close(); }
}}

];
