/*
 * Sharing to another ChartShark user in fewer steps (js/share.js, js/sharepdf.js). Android's Chrome shares a PDF but not a zip, so the
 * package goes inside a one-page PDF. The share sheet is the one thing stubbed (headless browsers have none): navigator.canShare
 * says yes to any file, as Chrome's does (it never looks at the type); navigator.share rejects unless it is called inside the tap on
 * Send with no wait before it, keeps the File it was given, and on Android
 * ('pdf') rejects one that is not a PDF or is over 50 MB, while the iPad ('all') takes anything.
 *
 * share 7   song menu -> Share -> Send: the PDF is one page, and a fresh library that imports it gets the same song, crop and bytes, no marks
 * share 8   a setlist sent that way and picked with Add PDFs keeps its order and breaks, and the cover page never becomes a song
 * share 9   the same PDF shared TO ChartShark asks the package question, and an ordinary PDF beside it is still asked about after
 * share 10  the dialog: the PDF on Android and iPad, no download on its own, a closed sheet, a failed send (quiet once the dialog
 *           is closed), Save file, double taps, no share sheet
 * share 11  hostile and cut-off wrappers are refused and change nothing; a read that fails after the mark; an ordinary PDF still adds
 * share 12  a package over the limit is offered as the zip and the wrapper is never built
 * share 13  New version, Split a songbook and a setlist's Import from a file refuse a package PDF and change nothing
 */
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {FIX, TMP, JSZip, PDFDocument, assert, sleep, sha256, idbAll, fileHashes, snapshot, normalise, diff, openSetMenu} from './harness.mjs';
import {CROPS, songsOf, importFixtures, buildLibrary, passMarks, saveFromReady, readPackage} from './share-lib.mjs';
import {songAct} from './songrow.mjs';

const STUB = mode => {
  window.__shared = []; window.__share = 'ok';
  const def = (k, v) => Object.defineProperty(navigator, k, {value: v, configurable: true});
  def('canShare', d => !!(d && d.files && d.files[0]));
  /* true only while Send's own click handler runs. A real tap lets microtasks run between listeners, so the tap on Send is
     replayed from here by script: nothing waited for can then run until the flag is down again. */
  let inTap = false;
  window.addEventListener('click', e => {
    const b = e.isTrusted && e.target.closest && e.target.closest('[data-send]');
    if(!b) return;
    e.stopImmediatePropagation();
    inTap = true; try{ b.click(); } finally{ inTap = false; }
  }, true);
  def('share', d => {
    if(!inTap) return Promise.reject(new DOMException('not in the tap', 'NotAllowedError'));
    const f = d.files[0];
    window.__shared.push(f);
    if(mode === 'pdf' && (f.type !== 'application/pdf' || !/\.pdf$/i.test(f.name) || f.size > 50 * 1024 * 1024)) return Promise.reject(new DOMException('refused', 'NotAllowedError'));
    if(window.__share === 'later') return new Promise((ok, no) => { window.__reject = () => no(new DOMException('late', 'NotAllowedError')); });
    if(window.__share === 'abort') return Promise.reject(new DOMException('closed', 'AbortError'));
    if(window.__share === 'fail') return Promise.reject(new DOMException('too big', 'NotAllowedError'));
    if(window.__share === 'hang') return new Promise(() => {});
    return Promise.resolve();
  });
};
const NONE = () => { for(const k of ['canShare', 'share']) Object.defineProperty(navigator, k, {value: undefined, configurable: true}); };

const dialog = (page, title) => page.locator('.modal [role=dialog]', {hasText: title});
const noModal = page => page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 10000});
const ready = async page => { const d = dialog(page, 'Ready to send'); await d.waitFor({timeout: 30000}); return d; };
/* the last File handed to the share sheet */
const sentFile = async page => {
  const f = await page.evaluate(async () => {
    const f = window.__shared.at(-1); if(!f) return null;
    const url = await new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(f); });
    return {name: f.name, type: f.type, b64: url.slice(url.indexOf(',') + 1)};
  });
  assert(f, 'nothing was given to the share sheet');
  return {name: f.name, mimeType: f.type, buffer: Buffer.from(f.b64, 'base64')};
};
const pageText = (page, buf) => page.evaluate(async b64 => {
  const task = pdfjsLib.getDocument({data: Uint8Array.from(atob(b64), c => c.charCodeAt(0))}), doc = await task.promise;
  const out = (await (await doc.getPage(1)).getTextContent()).items.map(i => i.str).join(' '); task.destroy(); return out;
}, buf.toString('base64'));
const addPackage = async page => {
  await dialog(page, 'Import share package').waitFor({timeout: 30000});
  await page.click('.modal [data-ok]');
  await noModal(page);
};
const until = async (fn, what, ms = 15000) => { const end = Date.now() + ms; while(Date.now() < end){ if(await fn()) return; await sleep(80); } throw new Error(what); };
const downloads = page => { const got = []; page.on('download', d => got.push(d)); return got; };
const otherPdf = async name => { const d = await PDFDocument.create(); d.addPage([300, 300]).drawText(name, {x: 20, y: 150, size: 12}); return {name: name + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await d.save({updateMetadata: false}))}; };

/* library A: the fixture library; `run` makes the share from it */
async function fromLibrary(ctx, mode, run){
  const s = await ctx.session();
  try{
    await s.context.addInitScript(STUB, mode);
    const {page} = s;
    await s.goto(); await importFixtures(page); await buildLibrary(page);
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    const songs = await songsOf(page), stored = await fileHashes(page);
    const out = await run(s, {songs, stored});
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    return {songs, stored, ...out};
  } finally { await s.close(); }
}
const sendSong = async (page, song) => {
  await songAct(page, 'share', song.id);
  await passMarks(page);
  const d = await ready(page);
  const text = await d.textContent();
  await d.locator('[data-send]').click(); await noModal(page);
  return {sent: await sentFile(page), text};
};

/* ---------- share 7 ---------- */
async function loopSong(ctx){
  let downloaded;
  const a = await fromLibrary(ctx, 'pdf', async ({page}, {songs}) => {
    downloaded = downloads(page);
    const before = normalise(await snapshot(page)), two = songs.find(x => x.song === 'Two-page');
    const {sent, text} = await sendSong(page, two);
    assert(/1 song ready for another ChartShark user\. They get their own copy, without your pen marks and notes\./.test(text), 'dialog: ' + text);
    assert(sent.mimeType === 'application/pdf' && sent.name === 'Two-page - ChartShark share.pdf', 'sent: ' + sent.name + ' ' + sent.mimeType);
    assert((await PDFDocument.load(sent.buffer)).getPageCount() === 1, 'the wrapper is not one page');
    const words = await pageText(page, sent.buffer);
    for(const want of [/ChartShark share/, /1 song/, /Import a share package/, /update the app/]) assert(want.test(words), `the cover lacks ${want}: ${words}`);
    assert(!diff(before, normalise(await snapshot(page))).length, 'sharing changed the library');
    return {sent, two};
  });
  assert(!downloaded.length, 'a file was downloaded although it could be shared');

  const s = await ctx.session();
  try{
    const {page} = s;
    await s.goto();
    await page.setInputFiles('#shareFile', a.sent);
    await addPackage(page);
    await until(async () => (await songsOf(page)).length === 1, 'the song was not imported');
    const got = (await songsOf(page))[0];
    for(const k of ['song', 'artist', 'version', 'pages']) assert(got[k] === a.two[k], `${k}: ${got[k]} != ${a.two[k]}`);
    assert(JSON.stringify(got.crop) === JSON.stringify(CROPS['Two-page']), 'crop: ' + JSON.stringify(got.crop));
    const sha = sha256(fs.readFileSync(path.join(FIX, 'two-page.pdf')));
    assert((await fileHashes(page))[got.id] === sha && got.hash === sha, 'the stored PDF is not the sender\'s bytes');
    assert(!Object.keys(await idbAll(page, 'ink')).length, 'pen marks travelled');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- share 8 and 9: a setlist's wrapper, picked with Add PDFs and shared to the app ---------- */
const sendSet = ctx => fromLibrary(ctx, 'pdf', async ({page}) => {
  await page.click('#tSets'); await page.click('#view [data-set]'); await page.waitForSelector('#view [data-setmenu]');
  await openSetMenu(page, 'share');
  await passMarks(page);
  const d = await ready(page); await d.locator('[data-send]').click(); await noModal(page);
  return {sent: await sentFile(page)};
});
async function checkSet(page, a, extra){
  const songs = await songsOf(page), stored = await fileHashes(page), wrapper = sha256(a.sent.buffer);
  assert(songs.length === 3 + extra, `${songs.length} songs, expected ${3 + extra}`);
  assert(!songs.some(x => x.hash === wrapper || stored[x.id] === wrapper || /ChartShark share/.test(x.title)), 'the cover page became a song');
  const set = Object.values(await idbAll(page, 'sets')).find(x => !x.deleted);
  const name = id => songs.find(x => x.id === id).song;
  const got = set.items.map(it => it.type === 'break' ? 'break:' + it.name : name(it.id));
  assert(set.name === 'Gig: Friday' && JSON.stringify(got) === JSON.stringify(['Fixture Alpha', 'break:Set 2', 'Two-page', 'Fixture Alpha', 'Three-page']), 'setlist: ' + set.name + ' ' + JSON.stringify(got));
}
async function loopAddFiles(ctx){
  const a = await sendSet(ctx);
  assert(a.sent.name === 'Gig Friday - ChartShark share.pdf' || /ChartShark share\.pdf$/.test(a.sent.name), 'name: ' + a.sent.name);
  const s = await ctx.session();
  try{
    const {page} = s;
    await s.goto();
    await page.setInputFiles('#file', [a.sent, await otherPdf('Ordinary Chart')]);
    await dialog(page, 'Import share package').waitFor({timeout: 30000});
    assert((await songsOf(page)).map(x => x.title).join() === 'Ordinary Chart', 'the ordinary PDF is added first');
    await addPackage(page);
    await until(async () => (await songsOf(page)).length === 4, 'the package was not imported');
    await checkSet(page, a, 1);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}
async function loopShareTarget(ctx){
  const a = await sendSet(ctx), other = await otherPdf('Ordinary Chart');
  const s = await ctx.session();
  try{
    const {page, base} = s;
    await s.goto(); await s.swReady();
    await page.reload(); await s.swReady();
    await page.evaluate(async files => {
      const f = new FormData();
      for(const x of files) f.append('files', new File([Uint8Array.from(atob(x.b64), c => c.charCodeAt(0))], x.name, {type: 'application/pdf'}));
      await fetch('share-target', {method: 'POST', body: f, redirect: 'manual'});
    }, [a.sent, other].map(x => ({name: x.name, b64: x.buffer.toString('base64')})));
    await page.goto(base + '?shared=1');
    await dialog(page, 'Import share package').waitFor({timeout: 30000});
    assert(!(await page.locator('.modal.shareask').count()), '"Add shared PDF?" was asked about a package');
    await page.click('.modal [data-ok]');
    const ask = page.locator('.modal.shareask'); await ask.waitFor({timeout: 30000});
    const text = await ask.textContent();
    assert(text.includes('Ordinary Chart.pdf') && !text.includes('ChartShark share'), 'the question after the package: ' + text);
    await ask.locator('[data-ok]').click();
    await until(async () => (await songsOf(page)).length === 4, 'the shared files were not all added');
    await checkSet(page, a, 1);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- share 10: the dialog ---------- */
async function loopDialog(ctx){
  const save = async (page, button) => { const [dl] = await Promise.all([page.waitForEvent('download'), button.click()]); const f = path.join(TMP, `${Date.now()}-${dl.suggestedFilename()}`); await dl.saveAs(f); return {name: dl.suggestedFilename(), bytes: fs.readFileSync(f)}; };
  for(const mode of ['all', 'pdf']){
    await fromLibrary(ctx, mode, async ({page}, {songs}) => {
      const got = downloads(page), one = songs.find(x => x.song === 'Fixture Alpha');
      await songAct(page, 'share', one.id);
      const d = await ready(page);
      await sleep(400);
      assert(!got.length, mode + ': downloaded on its own');
      const buttons = await d.locator('.btns button').allTextContents();
      assert(JSON.stringify(buttons) === JSON.stringify(['Cancel', 'Save file', 'Send file…', 'Get a code']), mode + ': buttons ' + JSON.stringify(buttons));
      /* closing the share sheet leaves the dialog, quietly */
      await page.evaluate(() => { window.__share = 'abort'; document.querySelector('#toast').textContent = ''; });
      await d.locator('[data-send]').click(); await sleep(300);
      assert(await d.count() === 1 && !(await page.locator('#toast').textContent()), mode + ': AbortError closed the dialog or said something');
      await page.evaluate(() => { window.__share = 'fail'; });
      await d.locator('[data-send]').click();
      await page.waitForFunction(() => /Couldn't send it from here\. Tap Save file/.test(document.querySelector('#toast').textContent), null, {timeout: 5000});
      assert(await d.count() === 1, mode + ': a failed send closed the dialog');
      /* a second tap while the sheet is open asks for no second sheet */
      await page.evaluate(() => { window.__share = 'hang'; window.__shared.length = 0; });
      await d.locator('[data-send]').click(); await d.locator('[data-send]').click(); await sleep(200);
      assert(await page.evaluate(() => window.__shared.length) === 1, mode + ': two share calls from two taps');
      const sent = await sentFile(page);
      assert(sent.name.endsWith('.pdf') && sent.mimeType === 'application/pdf', `${mode}: sent ${sent.name} ${sent.mimeType}`);
      const file = await save(page, d.locator('[data-save]'));
      assert(file.name === sent.name && file.bytes.equals(sent.buffer), mode + ': Save file saved something else: ' + file.name);
      await noModal(page);
      /* Cancel sends and saves nothing */
      await page.evaluate(() => { window.__shared.length = 0; });
      await songAct(page, 'share', one.id);
      await (await ready(page)).locator('[data-x]').click(); await noModal(page);
      assert(got.length === 1 && await page.evaluate(() => window.__shared.length) === 0, mode + ': Cancel sent or saved');
      /* a send that fails after the dialog was closed says nothing */
      await page.evaluate(() => { window.__share = 'later'; });
      await songAct(page, 'share', one.id);
      const late = await ready(page);
      await late.locator('[data-send]').click(); await late.locator('[data-x]').click(); await noModal(page);
      await page.evaluate(() => { document.querySelector('#toast').textContent = ''; window.__reject(); });
      await sleep(300);
      assert(!(await page.locator('#toast').textContent()), mode + ': a toast after the dialog was closed');
    });
  }
  /* no share sheet: the same box first, and Save file saves the zip and says so */
  const s = await ctx.session();
  try{
    await s.context.addInitScript(NONE);
    const {page} = s;
    await s.goto(); await importFixtures(page);
    const one = (await songsOf(page))[0];
    const dl = await saveFromReady(page, () => songAct(page, 'share', one.id), 'no share sheet');
    assert(dl.name.endsWith(' - ChartShark share.zip'), dl.name);
    const pk = await readPackage(dl.file), stored = await fileHashes(page);
    assert(pk.names.join() === 'files/s1.pdf,share.json' && sha256(pk.pdfs.s1) === stored[one.id], 'the zip saved is not the package of that song: ' + pk.names);
    const d = dialog(page, 'Package saved');
    const words = await d.locator('p').first().textContent();
    assert(words === `1 song is in ${dl.name}. Send it to the other person by AirDrop, email, Drive or any way you like.`, 'the saved box says: ' + words);
    assert(await d.locator('button').count() === 1, 'the old dialog has only Done');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- share 11: hostile wrappers ---------- */
const edit = (buf, from, to) => { const t = buf.toString('latin1'), out = t.replace(from, to); assert(out !== t, 'test setup: nothing matched ' + from); return Buffer.from(out, 'latin1'); };
async function loopHostile(ctx){
  const song = fs.readFileSync(path.join(FIX, 'two-page.pdf')), z = new JSZip();
  const filler = randomBytes(100000);                  // makes the package run well past the first 64 KB
  z.file('files/s1.pdf', song, {createFolders: false}); z.file('filler.bin', filler);
  const manifest = songs => JSON.stringify({app: 'setlist-stand', kind: 'share', version: 1, saved: 'x', songs, setlist: null});
  z.file('share.json', manifest([{id: 's1', song: 'Wrapped', artist: '', version: '', pages: 2, hash: sha256(song)}]));
  const zip = Buffer.from(await z.generateAsync({type: 'nodebuffer', compression: 'STORE'}));
  /* several songs, their PDFs stored raw, so whole charts are still there to be found in a cut-off file */
  const many = new JSZip(), list = [];
  for(let i = 1; i <= 4; i++){
    const pdf = (await otherPdf('Chart ' + i)).buffer;
    many.file(`files/m${i}.pdf`, pdf, {createFolders: false});
    list.push({id: 'm' + i, song: 'Chart ' + i, artist: '', version: '', pages: 1, hash: sha256(pdf)});
  }
  many.file('share.json', manifest(list));
  const manyZip = Buffer.from(await many.generateAsync({type: 'nodebuffer', compression: 'STORE'}));
  const s = await ctx.session();
  try{
    const {page} = s;
    await s.goto();
    const wrap = async (bytes, count) => Buffer.from(await page.evaluate(async ([b64, count]) => {
      const {wrapPackage} = await import('./js/sharepdf.js');
      const blob = await wrapPackage(new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))]), {count, setName: 'Ünusual ★ name '.repeat(20)});
      const url = await new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
      return url.slice(url.indexOf(',') + 1);
    }, [bytes.toString('base64'), count]), 'base64');
    const good = await wrap(zip, 1), goodMany = await wrap(manyZip, 4);
    const cutAt = goodMany.indexOf('PK\x03\x04') + Math.floor(manyZip.length * 0.98);
    const cutMany = goodMany.subarray(0, cutAt);
    const found = buf => page.evaluate(async b64 => {
      const {packageInPdf} = await import('./js/sharepdf.js');
      const b = await packageInPdf(new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))]));
      return b ? b.size : null;
    }, buf.toString('base64'));
    assert(await found(good) === zip.length, 'the package was not found in a good wrapper');
    assert(await found(zip) === null, 'a plain zip was taken for a wrapper');
    const len = new RegExp('/Length ' + zip.length);
    const damaged = Buffer.from(good); damaged[good.indexOf(filler.subarray(0, 32)) + 10] ^= 0xff;
    const inside = good.indexOf(song.subarray(100, 140)); assert(inside > 0, 'test setup'); const badPdf = Buffer.from(good); badPdf[inside + 5] ^= 0xff;
    const CASES = [        // [what, the file, can the package be cut out: if not, the file itself comes back to be refused]
      ['truncated', good.subarray(0, good.indexOf('PK') + 5000), false],
      ['Length too big', edit(good, len, '/Length 999999999'), false],
      ['Length too small', edit(good, len, '/Length ' + (zip.length - 7)), false],
      ['Length negative', edit(good, len, '/Length -5'), false],
      ['Length huge', edit(good, len, '/Length 99999999999999999999'), false],
      ['Length indirect', edit(good, len, '/Length 9 0 R'), false],
      ['not a zip', edit(good, 'PK\x03\x04', 'XXXX'), false],
      ['a damaged PDF in the zip', badPdf, true],
      ['several songs, cut off near the end', cutMany, false],
    ];
    const baseline = normalise(await snapshot(page));
    for(const [name, buf, cuts] of CASES){
      assert(await found(buf) === (cuts ? zip.length : buf.length), name + ': packageInPdf');
      await page.setInputFiles('#shareFile', {name: 'x.pdf', mimeType: 'application/pdf', buffer: buf});
      const d = dialog(page, "Can't import that package"); await d.waitFor({timeout: 30000});
      const text = await d.textContent();
      assert(/not a ChartShark share package|damaged|too big/.test(text) && !/Error|undefined/.test(text), name + ': ' + text);
      await page.click('.modal [data-x]'); await noModal(page);
      assert(!diff(baseline, normalise(await snapshot(page))).length, name + ': the library changed');
    }
    /* Add PDFs: a damaged or cut-off package is refused, never added */
    for(const [name, buf] of [['damaged', badPdf], ['bad Length', CASES[1][1]], ['cut off', cutMany]]){
      await page.setInputFiles('#file', {name: 'x.pdf', mimeType: 'application/pdf', buffer: buf});
      await dialog(page, "Can't import that package").waitFor({timeout: 30000});
      await page.click('.modal [data-x]'); await noModal(page);
      assert(!diff(baseline, normalise(await snapshot(page))).length, `Add PDFs: a ${name} package changed the library`);
    }
    /* an ordinary PDF, without the mark, is still added */
    const plain = await otherPdf('Plain One');
    await page.setInputFiles('#file', plain);
    await until(async () => (await songsOf(page)).length === 1, 'an ordinary PDF was not added');
    assert((await songsOf(page))[0].hash === sha256(plain.buffer), 'its bytes changed');
    /* a read that fails after the mark was seen: still a package (the file itself), so the cover page is never added */
    const after = normalise(await snapshot(page));
    await page.evaluate(() => {
      window.__read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function(){ return this.size === 4 ? Promise.reject(new DOMException('gone', 'NotReadableError')) : window.__read.call(this); };
    });
    assert(await found(good) === good.length, 'a failed read after the mark did not give back the file');
    await page.setInputFiles('#file', {name: 'x.pdf', mimeType: 'application/pdf', buffer: good});
    await dialog(page, "Can't import that package").waitFor({timeout: 30000});
    await page.click('.modal [data-x]'); await noModal(page);
    await page.evaluate(() => { Blob.prototype.arrayBuffer = window.__read; });
    assert(!diff(after, normalise(await snapshot(page))).length, 'a failed read added the cover page');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- share 12: over the limit ---------- */
async function loopBig(ctx){
  for(const mode of ['all', 'pdf']){
    await fromLibrary(ctx, mode, async ({page}, {songs}) => {
      const one = songs.find(x => x.song === 'Fixture Alpha');
      await page.evaluate(async () => {
        (await import('./js/share.js')).limits.maxZipShare = 100;
        window.__built = 0;
        const make = PDFLib.PDFDocument.create.bind(PDFLib.PDFDocument);
        PDFLib.PDFDocument.create = (...a) => { window.__built++; return make(...a); };
      });
      await songAct(page, 'share', one.id);
      const d = await ready(page);
      await d.locator('[data-send]').click();
      if(mode === 'all') await noModal(page);
      else await page.waitForFunction(() => /Tap Save file/.test(document.querySelector('#toast').textContent), null, {timeout: 5000});
      const sent = await sentFile(page);
      assert(sent.name.endsWith('.zip') && sent.mimeType === 'application/zip', `${mode}: sent ${sent.name} ${sent.mimeType}`);
      assert((await JSZip.loadAsync(sent.buffer)).file('share.json'), 'the zip is not a package');
      assert(await page.evaluate(() => window.__built) === 0, mode + ': the wrapper was built over the limit');
      return {};
    });
  }
}

/* ---------- share 13: New version and Split ---------- */
async function loopNotAChart(ctx){
  const a = await sendSet(ctx);
  await fromLibrary(ctx, 'pdf', async ({page}, {songs}) => {
    const one = songs.find(x => x.song === 'Fixture Alpha'), before = normalise(await snapshot(page));
    const says = () => page.waitForFunction(() => /share package, not a chart\. Use Import a share package\. Nothing was changed\./.test(document.querySelector('#toast').textContent), null, {timeout: 10000});
    await songAct(page, 'newversion', one.id);
    await page.setInputFiles('#newVersionFile', a.sent);
    await says(); await noModal(page);
    assert(!diff(before, normalise(await snapshot(page))).length, 'New version changed the library');
    await page.setInputFiles('#splitFile', a.sent);
    const d = dialog(page, "Can't split this PDF"); await d.waitFor({timeout: 30000});
    assert(/share package, not a chart\. Use Import a share package/.test(await d.textContent()), await d.textContent());
    await page.click('.modal [data-x]'); await noModal(page);
    assert(await page.locator('#splitter').isHidden(), 'the splitter opened');
    assert(!diff(before, normalise(await snapshot(page))).length, 'Split changed the library');
    await page.setInputFiles('#setTextFile', a.sent);
    const t = dialog(page, "Can't import that setlist"); await t.waitFor({timeout: 30000});
    assert((await t.textContent()).includes('That is a share package, not a setlist. Use Import a share package. Nothing was changed.'), await t.textContent());
    await page.click('.modal [data-x]'); await noModal(page);
    assert(!diff(before, normalise(await snapshot(page))).length, 'Import from a file changed the library');
    return {};
  });
}

export const loops = [
  {name: 'share 7: song menu Share sends a one-page PDF; another library imports it with the same details, crop and bytes and no marks', run: loopSong},
  {name: 'share 8: a setlist package inside a PDF picked with Add PDFs keeps its order and breaks, and the cover page is never a song', run: loopAddFiles},
  {name: 'share 9: a package PDF shared to ChartShark asks the package question, then asks about the ordinary PDF beside it', run: loopShareTarget},
  {name: 'share 10: Ready to send: the PDF on Android and iPad, no download on its own, closed sheet, failed send (quiet once closed), Save file, one sheet, and with no share sheet the same box, then Save file and Package saved', run: loopDialog},
  {name: 'share 11: a broken, cut-off or hostile wrapper PDF is refused and changes nothing; a failed read after the mark adds no song; an ordinary PDF still adds', run: loopHostile},
  {name: 'share 12: a package over the share limit is offered as the zip and the PDF wrapper is never built', run: loopBig},
  {name: 'share 13: New version, Split a songbook and setlist Import from a file refuse a package PDF and change nothing', run: loopNotAChart},
];
