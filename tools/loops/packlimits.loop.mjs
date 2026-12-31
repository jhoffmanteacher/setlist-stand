/*
 * What a share package and a chart update file may unpack to (js/sharepack.js limits, js/shareimport.js, js/chartfile.js), what
 * Share says about a crop (js/share.js), and ticks in the chart update list (js/chartupdate.js). Files are built in Node and
 * picked through the real file inputs; shares are made through the real buttons.
 *
 * packlimits 1  a small package (or chart update file) that unpacks far bigger than itself is refused with words that say the
 *               limit that applied, also when the zip lies about its sizes, and nothing is stored; an ordinary one says how much
 *               it adds
 * packlimits 2  one page of pen marks has a limit: Share refuses to send more and what it does send is taken
 * packlimits 3  Share says a crop does not hide the rest of the page, only when a shared song has one
 * packlimits 4  a chart update matched by name only arrives unticked and says why
 */
import fs from 'node:fs';
import path from 'node:path';
import {FIX, JSZip, assert, sha256, snapshot, normalise, diff, download} from './harness.mjs';
import {importFixtures, closeDone, passMarks, songsOf} from './share-lib.mjs';
import {songAct} from './songrow.mjs';

const PDF = fs.readFileSync(path.join(FIX, 'two-page.pdf'));
const padded = (mb, tag) => Buffer.concat([PDF, Buffer.from('\n%' + tag + '\n'), Buffer.alloc(mb * 1e6)]);   // still that PDF, mostly zeros: squeezes to almost nothing
const box = (page, title) => page.locator('.modal [role=dialog]', {hasText: title});
const noModal = page => page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 15000});
const file = (name, buffer) => ({name, mimeType: 'application/zip', buffer});

async function zipOf(json, entries){
  const z = new JSZip();
  z.file(json.kind === 'share' ? 'share.json' : 'update.json', JSON.stringify(json));
  for(const [n, b] of Object.entries(entries)) z.file(n, b, {createFolders: false});
  return Buffer.from(await z.generateAsync({type: 'nodebuffer', compression: 'DEFLATE'}));
}
const share = (pdfs, ink = []) => zipOf({app: 'setlist-stand', kind: 'share', version: 1, saved: '', setlist: null,
  songs: pdfs.map((b, i) => ({id: 's' + (i + 1), song: 'Packed ' + (i + 1), artist: '', version: '', pages: 2, hash: sha256(b), ...(ink[i] ? {marks: 1} : {})}))},
  Object.fromEntries(pdfs.flatMap((b, i) => [[`files/s${i + 1}.pdf`, b], ...(ink[i] ? [[`ink/s${i + 1}.json`, ink[i]]] : [])])));
const update = (charts) => zipOf({app: 'setlist-stand', kind: 'chart-update', version: 1, made: '', charts: charts.map((c, i) => ({id: 'c' + (i + 1), target: c.target || 'gone', song: c.song, artist: '', version: '', hash: sha256(c.pdf)}))},
  Object.fromEntries(charts.map((c, i) => [`files/c${i + 1}.pdf`, c.pdf])));
/* the same zip, saying each PDF unpacks to 1000 bytes */
function lie(zip){
  const out = Buffer.from(zip);
  for(const [sig, size, len, name] of [[0x04034b50, 22, 26, 30], [0x02014b50, 24, 28, 46]])
    for(let i = 0; i + name < out.length; i++)
      if(out.readUInt32LE(i) === sig && out.subarray(i + name, i + name + out.readUInt16LE(i + len)).toString().startsWith('files/')) out.writeUInt32LE(1000, i + size);
  return out;
}
/* picks `buf` in the input, reads the refusal and closes it */
async function refused(page, input, title, buf){
  await page.click('#tLib');
  await page.setInputFiles(input, file('in.zip', buf));
  const d = box(page, title); await d.waitFor({timeout: 30000});
  const text = (await d.textContent()).replace(/\s+/g, ' ');
  await page.click('.modal [data-x]'); await noModal(page);
  return text;
}
async function open(ctx){
  const s = await ctx.session();
  await s.goto(); await importFixtures(s.page);
  return s;
}
const clean = s => assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));

async function loopSizes(ctx){
  const s = await open(ctx);
  try{
    const {page} = s;
    const before = normalise(await snapshot(page));
    const same = async what => { const d = diff(before, normalise(await snapshot(page))); assert(!d.length, what + ' changed the library: ' + d.join(' | ')); };
    const big = [padded(40, 'a'), padded(40, 'b'), padded(40, 'c')], huge = padded(120, 'h');
    for(const [what, buf, max] of [['three PDFs that are too big together', await share(big), 2e5], ['a zip that lies about its sizes', lie(await share([padded(110, 'd')])), 2e5],
      ['about 470 KB that unpacks to 480 MB', await share([huge, huge, huge, huge]), 5e5]]){
      assert(buf.length < max, 'test setup: the package is ' + buf.length + ' bytes');
      const text = await refused(page, '#shareFile', "Can't import that package", buf);
      assert(/its PDFs add up to more than 10[0-6] MB\. Nothing was changed\./.test(text), what + ': ' + text);
      await same(what);
    }
    for(const [what, buf] of [['a chart update file', await update([{song: 'Big 1', pdf: big[0]}, {song: 'Big 2', pdf: big[1]}, {song: 'Big 3', pdf: big[2]}])], ['a chart update file that lies', lie(await update([{song: 'Big', pdf: padded(110, 'e')}]))]]){
      const text = await refused(page, '#chartUpdateFile', "Can't import that file", buf);
      assert(/its PDFs add up to more than 10[0-2] MB\. Nothing was changed\./.test(text), what + ': ' + text);
      await same(what);
    }

    /* an honest package someone zipped again on a computer can be far smaller than what it holds: it is still offered */
    await page.click('#tLib');
    await page.setInputFiles('#shareFile', file('rezipped.zip', await share([padded(30, 'f'), padded(30, 'g')])));
    const again = box(page, 'Import share package'); await again.waitFor({timeout: 30000});
    assert(/2 new songs will be added \(60 MB\)/.test(await again.textContent()), 'a re-zipped package: ' + await again.textContent());
    await page.click('.modal [data-x]'); await noModal(page);
    await same('Cancel');

    /* an ordinary package says what it adds, and adds it */
    const one = Buffer.concat([PDF, Buffer.from('\n%ordinary\n'), Buffer.alloc(4.2e6, 7)]);
    await page.click('#tLib');
    await page.setInputFiles('#shareFile', file('ok.zip', await zipOf({app: 'setlist-stand', kind: 'share', version: 1, saved: '', setlist: null,
      songs: [{id: 's1', song: 'Ordinary', artist: '', version: '', pages: 2, hash: sha256(one)}]}, {'files/s1.pdf': one})));
    const d = box(page, 'Import share package'); await d.waitFor({timeout: 30000});
    assert(/1 new song will be added \(4 MB\)/.test(await d.textContent()), 'the size is not said: ' + await d.textContent());
    await page.click('.modal [data-x]'); await noModal(page);
    await page.setInputFiles('#shareFile', file('small.zip', await share([Buffer.concat([PDF, Buffer.from('\n%tiny\n')])])));
    await d.waitFor({timeout: 30000});
    assert(/1 new song will be added \([1-9]\d* KB\)/.test(await d.textContent()), 'a small size: ' + await d.textContent());
    await page.click('.modal [data-ok]'); await noModal(page);
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 4, null, {timeout: 20000});
    clean(s);
  } finally { await s.close(); }
}

/* `n` marks of 40,000 points each on page 1 of the song */
const drawOn = (page, id, n) => page.evaluate(async ({id, n}) => {
  const st = await import('./js/store.js');
  await st.put('ink', id + ':1', st.inkRecord(Array.from({length: n}, (_, k) => ({id: 'big' + k, t: 'pen', c: '#000000', w: .003, updated: Date.now(),
    p: Array.from({length: 40000}, (_, i) => [(i % 997) / 1000, (k + 1) / 10])}))));      // the page replaced (putInk merges)
}, {id, n});
const idOf = async (page, start) => (await songsOf(page)).find(x => x.title.toLowerCase().startsWith(start)).id;

async function loopPage(ctx){
  const s = await open(ctx);
  let sent;
  try{
    const {page} = s, id = await idOf(page, 'two-page');
    await drawOn(page, id, 7);                             // 280,000 points
    await songAct(page, 'share', id); await passMarks(page, {include: true});
    const d = box(page, 'Too much to send'); await d.waitFor({timeout: 30000});
    assert(/has too many annotations to send/.test(await d.textContent()), 'the sender: ' + await d.textContent());
    await page.click('.modal [data-x]'); await noModal(page);
    await drawOn(page, id, 6);                             // 240,000: about as much as a page of 4 MB holds
    const dl = await download(page, async () => { await songAct(page, 'share', id); await passMarks(page, {include: true}); });
    await closeDone(page);
    sent = fs.readFileSync(dl.file);
    clean(s);
  } finally { await s.close(); }

  const r = await ctx.session();
  try{
    await r.goto();
    const {page} = r;
    const heavy = JSON.stringify({pages: {'1': [0, 1, 2, 3, 4, 5, 6].map(k => ({t: 'pen', c: '#000000', w: .003, p: Array.from({length: 40000}, (_, i) => [(i % 997) / 1000, (k + 1) / 10])}))}});
    const text = await refused(page, '#shareFile', "Can't import that package", await share([PDF], [heavy]));
    assert(/one page of "Packed 1" has more pen marks than the app takes\. Nothing was changed\./.test(text), 'the receiver: ' + text);
    assert(!(await songsOf(page)).length, 'a refused package left songs behind');
    await page.setInputFiles('#shareFile', file('sent.zip', sent));
    await box(page, 'Import share package').waitFor({timeout: 30000});
    await page.click('.modal [data-ok]'); await noModal(page);
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 1, null, {timeout: 20000});
    clean(r);
  } finally { await r.close(); }
}

async function loopCrop(ctx){
  const s = await open(ctx);
  try{
    const {page} = s;
    const crop = (start, value) => page.evaluate(async ({id, value}) => { const st = await import('./js/store.js'); await st.saveSong({...st.songById(id), crop: value}); await st.load(); }, {id: start, value});
    const a = await idOf(page, 'one-page'), b = await idOf(page, 'two-page');
    await crop(a, {all: {x: .1, y: .1, w: .8, h: .8}, pages: {}});
    await crop(b, {all: {x: 5, y: 0, w: 1, h: 1}, pages: {}});             // unusable: nothing is cropped on screen
    const said = async id => { await download(page, async () => { await songAct(page, 'share', id); await passMarks(page); }); return closeDone(page); };
    const withCrop = await said(a);
    assert(/the whole page is in the file: the other person can see what you cropped away/.test(withCrop), 'nothing is said about the crop: ' + withCrop);
    const without = await said(b);
    assert(!/crop/i.test(without), 'a song with no usable crop: ' + without);
    clean(s);
  } finally { await s.close(); }
}

async function loopTicks(ctx){
  const s = await open(ctx);
  try{
    const {page} = s, a = await idOf(page, 'one-page'), b = await idOf(page, 'two-page');
    const name = id => songsOf(page).then(l => l.find(x => x.id === id).song);
    const fresh = tag => Buffer.concat([PDF, Buffer.from('\n%' + tag + '\n')]);
    const buf = await update([{target: a, song: await name(a), pdf: fresh('one')}, {song: await name(b), pdf: fresh('two')}]);
    const before = normalise(await snapshot(page));
    await page.click('#tLib');
    await page.setInputFiles('#chartUpdateFile', file('u.zip', buf));
    const d = box(page, 'Chart updates'); await d.locator('.cu-row').first().waitFor({timeout: 30000});
    const rows = page.locator('.modal .cu-row');
    assert(/2 charts in this file \([1-9]\d* KB\)\. Only the ticked ones are used\./.test(await d.textContent()), 'the size, and that only ticked ones are used, are not said: ' + await d.textContent());
    assert(await rows.nth(0).locator('input').isChecked(), 'matched by id: not ticked');
    assert(!(await rows.nth(1).locator('input').isChecked()), 'matched by name only: ticked');
    assert(/Matched by its name only: tick it if it is the right song/.test(await rows.nth(1).textContent()), 'why is not said: ' + await rows.nth(1).textContent());
    await rows.nth(0).locator('input').uncheck();
    assert(await page.locator('.modal [data-ok]').isDisabled(), 'Apply is on with nothing ticked');
    await page.click('.modal [data-x]'); await noModal(page);
    assert(!diff(before, normalise(await snapshot(page))).length, 'Cancel changed the library');
    await page.setInputFiles('#chartUpdateFile', file('u.zip', buf));
    await d.locator('.cu-row').first().waitFor({timeout: 30000});
    await page.click('.modal [data-ok]');
    const done = page.locator('.modal [role=dialog]').filter({has: page.locator('button.pri[data-x]')});
    await done.waitFor({timeout: 30000});
    assert(/Updated 1 song\..*1 song left unticked\./.test(await done.textContent()), 'the result: ' + await done.textContent());
    const after = (await snapshot(page)).files;
    assert(after[a] === sha256(fresh('one')) && after[b] === before.files[b], 'the wrong chart was changed');
    clean(s);
  } finally { await s.close(); }
}

export const loops = [
  {name: 'packlimits 1: a small package or chart update file that unpacks far bigger than itself is refused with nothing stored; an ordinary one says what it adds', run: loopSizes},
  {name: 'packlimits 2: one page of pen marks has a limit that Share keeps too, so what is sent is taken', run: loopPage},
  {name: 'packlimits 3: Share says the whole page is in the file when a shared song is cropped, and only then', run: loopCrop},
  {name: 'packlimits 4: a chart update matched by name only arrives unticked and says why', run: loopTicks},
];
