/*
 * Viewer faults (whole-app review, 2026-11-23): what the viewer does when a chart, a page or a mark is damaged, and the
 * small touch, key, crop and full-screen guards. Closed loops where possible: what the app STORED (IndexedDB) and what
 * the stage SHOWS (its canvases' pixels, the placeholder, the counter) are read back; pdf.js workers are counted at the
 * browser's own Worker constructor and terminate(), so a worker left running after the viewer closes is seen.
 * The charts are made here with pdf-lib (text only, no music).
 * 7 to 9 (2026-12-30): the open song when something goes on around it: a slow song left behind, the tablet turned, its graphics reset.
 * 10 to 13 (2026-12-30): a note saved after the tablet was turned, the eraser and a line drawn very fast, the Crop screen turned,
 * quick turns through a long chart.
 * 14: the "Next: ..." label and music under it.
 */
import fs from 'node:fs';
import path from 'node:path';
import {TMP, assert, sha256, sleep, idbAll, PDFLib, annotSettled, WEBKIT} from './harness.mjs';
import {launchBrowser} from './browser.mjs';

const {PDFDocument, StandardFonts, rgb} = PDFLib;
const BAD_CHART = 'This chart could not be opened. Your music is safe.', BAD_PAGE = 'This page could not be shown. Your music is safe.';
const fmt = o => JSON.stringify(o, (k, v) => typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v);
async function waitFor(fn, what, ms = 8000){
  const end = Date.now() + ms; let v;
  while(Date.now() < end){ v = await fn(); if(v) return v; await sleep(100); }
  throw new Error(typeof what === 'function' ? await what() : what);
}
const noErrors = s => assert(s.errors.length === 0, 'page errors: ' + s.errors.join(' | '));

/* A text-only chart: `pages` pages, each saying "<name> page <n>". */
async function chart(name, pages){
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.HelveticaBold);
  for(let i = 1; i <= pages; i++){
    const pg = doc.addPage([612, 792]);
    pg.drawText(`${name} page ${i}`, {x: 60, y: 700, size: 36, font, color: rgb(0, 0, 0)});
  }
  const f = path.join(TMP, `vf-${name}.pdf`);
  fs.writeFileSync(f, await doc.save());
  return f;
}
async function toLibrary(page){
  if(await page.locator('#viewer.on').count()) await page.click('#vBack');
  await page.click('#tLib');
  await page.waitForSelector('#libList');
}
/* Imports the files; returns {basename: {id, title}} found by SHA-256. */
async function importFiles(page, files){
  await toLibrary(page);
  const n0 = await page.locator('#libList [data-open]').count();
  await page.setInputFiles('#file', files);
  await page.waitForFunction(n => document.querySelectorAll('#libList [data-open]').length === n, n0 + files.length, {timeout: 20000})
    .catch(() => { throw new Error(`import of ${files.length} files did not show in the library`); });
  const songs = Object.values(await idbAll(page, 'songs')), out = {};
  for(const f of files){
    const s = songs.find(x => x.hash === sha256(fs.readFileSync(f)) && !x.deleted);
    assert(s, `${path.basename(f)}: no song record with its hash`);
    out[path.basename(f, '.pdf').slice(3)] = {id: s.id, title: s.title};
  }
  return out;
}
/* One record straight into IndexedDB; text: the value is a Blob of this text instead (bytes that are not a PDF). */
const idbPut = (page, store, key, value, text) => page.evaluate(([store, key, value, text]) => new Promise((res, rej) => {
  if(text !== null) value = new Blob([text], {type: 'application/pdf'});
  const r = indexedDB.open('setlist-stand');
  r.onerror = () => rej(r.error);
  r.onsuccess = () => { const d = r.result, tx = d.transaction(store, 'readwrite'); tx.objectStore(store).put(value, key);
    tx.oncomplete = () => { d.close(); res(); }; tx.onerror = () => rej(tx.error); };
}), [store, key, value, text ?? null]);
const idbDel = (page, store, key) => page.evaluate(([store, key]) => new Promise((res, rej) => {
  const r = indexedDB.open('setlist-stand'); r.onerror = () => rej(r.error);
  r.onsuccess = () => { const d = r.result, tx = d.transaction(store, 'readwrite'); tx.objectStore(store).delete(key);
    tx.oncomplete = () => { d.close(); res(); }; tx.onerror = () => rej(tx.error); };
}), [store, key]);
/* A setlist written straight into IndexedDB (items: song ids, or {brk: name}), then the app reloaded and the set played. */
async function playNewSet(page, setId, items){
  const now = Date.now();
  await idbPut(page, 'sets', setId, {id: setId, name: 'Faults ' + setId, colls: [], created: now, updated: now,
    items: items.map((x, i) => typeof x === 'string' ? {type: 'song', id: x} : {type: 'break', id: setId + 'b' + i, name: x.brk})});
  await page.reload(); await page.waitForSelector('#libList, #view');
  await page.click('#tSets');
  await page.click(`#view [data-play="${setId}"]`);
  await page.waitForSelector('#viewer.on');
}
const title = page => page.locator('#vTitle').textContent();
const sub = page => page.locator('#vSub').textContent();
const pageNo = async page => +((/Page (\d+)/.exec(await sub(page)) || [])[1] || 0);
const UPRIGHT = {width: 800, height: 1280}, SIDEWAYS = {width: 1280, height: 800};
/* Waits until the stage shows these pages of this title (and the line under the title says so). */
const showing = (page, t, pages, what) => waitFor(async () => {
  const st = await stageNow(page);
  return await title(page) === t && JSON.stringify(st.sheets) === JSON.stringify(pages) && !st.bad.length && await pageNo(page) === pages[0];
}, async () => `${what}: want "${t}" pages ${JSON.stringify(pages)}, shows "${await title(page)}" ${await sub(page)} ${fmt(await stageNow(page))}`);
/* Writes a setlist (items as playNewSet takes them). The page needs a reload before the app lists it. */
const putSet = (page, setId, items) => idbPut(page, 'sets', setId, {id: setId, name: 'Faults ' + setId, colls: [], created: Date.now(), updated: Date.now(),
  items: items.map((x, i) => typeof x === 'string' ? {type: 'song', id: x} : {type: 'break', id: setId + 'b' + i, name: x.brk})});
/* What the stage shows: the placeholder's text, or the page numbers of the sheets drawn. */
const stageNow = page => page.evaluate(() => ({bad: [...document.querySelectorAll('#stage .badpage')].map(b => b.textContent),
  sheets: [...document.querySelectorAll('#stage .sheet .ink')].map(c => +c.dataset.pn)}));
async function oneUp(page){
  await page.evaluate(() => document.querySelector('#viewer').classList.remove('hide'));
  if(await page.getAttribute('#v2up', 'aria-pressed') === 'true') await page.click('#v2up');
}
/* Counts pdf.js workers at the browser's own constructor: made, and ended (terminate()). Installed before the app loads. */
const countWorkers = context => context.addInitScript(() => {
  const W = window.Worker; let made = 0, ended = 0;
  window.__workers = () => ({made, ended, live: made - ended});
  window.Worker = class extends W {
    constructor(...a){ super(...a); made++; }
    terminate(){ if(!this.__ended){ this.__ended = true; ended++; } return super.terminate(); }
  };
});

/* ======================================================================================================== */
export const loops = [

{name: 'viewer faults 1: a setlist with an unreadable and a missing chart shows a placeholder for each, turns move past them both ways, no pdf.js worker is left running', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await countWorkers(s.context);
    await s.goto();
    const c = await importFiles(page, [await chart('Broken', 2), await chart('Alpha', 1), await chart('Missing', 2), await chart('Gamma', 3)]);
    await idbPut(page, 'files', c.Broken.id, null, 'this is not a PDF at all');      // the bytes of a damaged chart
    await idbDel(page, 'files', c.Missing.id);                                        // no PDF stored
    const live0 = await waitFor(async () => { const w = await page.evaluate(() => window.__workers()); return w.live === 0 ? w : null; },
      async () => 'setup: a pdf.js worker is still running after the import: ' + fmt(await page.evaluate(() => window.__workers())));
    assert(live0.made > 0, 'setup: the worker counter saw no pdf.js worker during the import (pdf.js runs without one here, so this loop proves nothing)');
    /* the FIRST song cannot be opened: the placeholder, and every turn still works */
    await playNewSet(page, 'vf1', [c.Broken.id, c.Alpha.id, c.Missing.id, c.Gamma.id]);
    await oneUp(page);
    const at = async (t, want, what) => waitFor(async () => {
      const st = await stageNow(page);
      if(await title(page) !== t) return null;
      return want === 'bad' ? st.bad.length === 1 && st.bad[0].includes(BAD_CHART) && st.bad[0].includes(t) && !st.sheets.length
        : JSON.stringify(st.sheets) === JSON.stringify(want) && !st.bad.length;
    }, async () => `${what}: want "${t}" ${want === 'bad' ? 'placeholder' : 'pages ' + JSON.stringify(want)}, shows "${await title(page)}" ${fmt(await stageNow(page))}`);
    await at(c.Broken.title, 'bad', 'the first song is unreadable');
    assert(await page.locator('#vAnn').isHidden() && await page.locator('#vCrop').isHidden(), 'Annotate or Crop is offered on a chart that could not be opened');
    assert((await sub(page)).includes('Song 1 of 4') && (await sub(page)).includes('Could not open'), 'the counter under the title does not say the chart could not be opened: ' + await sub(page));
    const turns = [['ArrowRight', c.Alpha.title, [1]], ['ArrowRight', c.Missing.title, 'bad'], ['ArrowRight', c.Gamma.title, [1]],
      ['ArrowRight', c.Gamma.title, [2]], ['ArrowRight', c.Gamma.title, [3]], ['ArrowLeft', c.Gamma.title, [2]], ['ArrowLeft', c.Gamma.title, [1]],
      ['ArrowLeft', c.Missing.title, 'bad'], ['ArrowLeft', c.Alpha.title, [1]], ['ArrowLeft', c.Broken.title, 'bad'],
      ['ArrowRight', c.Alpha.title, [1]], ['ArrowRight', c.Missing.title, 'bad'], ['ArrowRight', c.Gamma.title, [1]]];
    for(const [i, [key, t, want]] of turns.entries()){
      await page.keyboard.press(key);
      await at(t, want, `turn ${i + 1} (${key})`);
      const w = await page.evaluate(() => window.__workers());
      assert(w.live <= 4, `turn ${i + 1}: ${w.live} pdf.js workers running (the song showing and the songs either side need at most 3, plus one closing)`);
    }
    /* tapping the placeholder's right side turns too (a person's tap, not only the pedal) */
    await page.keyboard.press('ArrowLeft'); await at(c.Missing.title, 'bad', 'back onto the missing chart');
    await page.mouse.click(Math.round(page.viewportSize().width * .9), 400);
    await at(c.Gamma.title, [1], 'a tap on the right of the placeholder');
    /* closed: every pdf.js worker the viewer started has ended (a failed open used to leave its worker running) */
    await page.click('#vBack');
    await waitFor(async () => (await page.evaluate(() => window.__workers())).live === 0,
      async () => 'after closing the viewer pdf.js workers are still running: ' + fmt(await page.evaluate(() => window.__workers())));
    /* the missing and the broken song's records are untouched, and nothing was written for them */
    const ink = await idbAll(page, 'ink');
    assert(!Object.keys(ink).some(k => k.startsWith(c.Broken.id + ':') || k.startsWith(c.Missing.id + ':')), 'marks were written for a chart that could not be opened: ' + Object.keys(ink).join(', '));
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 2: a page that fails to draw shows the placeholder and the counter moves; after a song change nothing of the song left stays on screen and the pen marks nothing', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await s.goto();
    const c = await importFiles(page, [await chart('First', 1), await chart('Second', 3)]);
    await playNewSet(page, 'vf2', [c.First.id, c.Second.id]);
    await oneUp(page);
    await waitFor(async () => await title(page) === c.First.title && (await stageNow(page)).sheets.length === 1, 'setup: the first song did not show');
    /* the next song's page 1 fails to draw (its prepared document's getPage refuses page 1) */
    await page.evaluate(async () => {
      const {V} = await import('./js/viewer.js');
      for(let i = 0; i < 3; i++) await Promise.allSettled([...V.cache.values(), ...[...V.prep.values()].map(e => e.p)]);
      const e = V.prep.get(1); if(!e) throw new Error('setup: the next song (entry 1) is not prepared');
      const d = await e.p, gp = d.getPage.bind(d);
      d.getPage = n => n === 1 ? Promise.reject(new Error('a damaged page')) : gp(n);
      V.cache.clear();
    });
    const before = await idbAll(page, 'ink');
    await page.keyboard.press('ArrowRight');
    await waitFor(async () => { const st = await stageNow(page); return await title(page) === c.Second.title && st.bad.length === 1 && st.bad[0].includes(BAD_PAGE) && !st.sheets.length; },
      async () => `a page that failed to draw: want the placeholder for "${c.Second.title}" page 1, shows "${await title(page)}" ${fmt(await stageNow(page))}`);
    assert(await pageNo(page) === 1 && (await sub(page)).includes('of 3'), 'the counter does not say page 1 of 3: ' + await sub(page));
    /* the pen on the placeholder marks nothing on either song */
    if(await page.locator('#tools').isHidden()) await page.click('#vAnn');
    await annotSettled(page);
    await page.click('#tools [data-tool=pen][data-color="#d62828"]');
    await page.mouse.move(640, 250); await page.mouse.down(); await page.mouse.move(660, 450, {steps: 6}); await page.mouse.up();     // up and down: not a swipe
    assert(await title(page) === c.Second.title && await pageNo(page) === 1, `the stroke over the placeholder moved the viewer: "${await title(page)}" ${await sub(page)}`);
    await sleep(500);
    assert(fmt(await idbAll(page, 'ink')) === fmt(before), 'a stroke over the placeholder was saved: ' + fmt(await idbAll(page, 'ink')));
    await page.click('#tDone');
    /* the counter moves on, and the pages that draw are shown */
    await page.keyboard.press('ArrowRight');
    await waitFor(async () => JSON.stringify((await stageNow(page)).sheets) === '[2]' && await pageNo(page) === 2, async () => 'the turn after the placeholder did not show page 2: ' + fmt(await stageNow(page)));
    await page.keyboard.press('ArrowLeft');
    await waitFor(async () => (await stageNow(page)).bad.length === 1 && await pageNo(page) === 1, async () => 'back onto the damaged page: ' + fmt(await stageNow(page)));
    await page.keyboard.press('ArrowLeft');
    await waitFor(async () => await title(page) === c.First.title && JSON.stringify((await stageNow(page)).sheets) === '[1]', async () => 'back to the first song: ' + fmt(await stageNow(page)));
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 3: damaged marks (a note with no text, a stroke with no point list, points that are not numbers, a colour that is not #rrggbb) are skipped or drawn black; the page and its good marks still draw; Text and the eraser still work', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await s.goto();
    const c = await importFiles(page, [await chart('Marks', 1)]);
    const id = c.Marks.id, now = Date.now();
    const strokes = [
      {id: 'n1', t: 'text', x: .1, y: .1, size: .02, c: '#d62828', updated: now},                                        // no text
      {id: 's1', t: 'pen', c: '#d62828', w: .003, updated: now},                                                          // no points
      {id: 's2', t: 'pen', c: '#d62828', w: .003, p: 'oops', updated: now},                                               // points not a list
      {id: 's3', t: 'pen', c: 'red', w: .006, p: [[.2, .5], [.6, .5]], updated: now},                                     // colour not #rrggbb: black
      {id: 's4', t: 'pen', c: '#d62828', w: .006, p: [[.2, .7], null, [.6, .7], ['x', 1]], updated: now},                // two bad points
      {id: 'n2', t: 'text', x: .3, y: .25, size: .03, c: 42, text: 'Hello', updated: now},                                // colour a number
      {id: 's5', t: 'pen', c: '#1f5fd6', w: .006, p: [[.2, .85], [.6, .85]], updated: now},                              // a good one
    ];
    await idbPut(page, 'ink', id + ':1', {updated: now, strokes});
    await toLibrary(page);
    await page.click(`#libList [data-open="${id}"]`);
    await oneUp(page);
    await waitFor(async () => (await stageNow(page)).sheets.length === 1, async () => 'the page with damaged marks did not show: ' + fmt(await stageNow(page)) + ' ' + s.errors.join(' | '));
    /* the ink canvas: per band of the page, the pixels of each colour */
    const bands = await page.evaluate(() => {
      const cv = document.querySelector('#stage .ink'), d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data, W = cv.width, H = cv.height;
      const at = (y0, y1, test) => { let n = 0; for(let y = Math.floor(y0 * H); y < y1 * H; y++) for(let x = 0; x < W; x++){ const o = (y * W + x) * 4; if(d[o + 3] > 200 && test(d[o], d[o + 1], d[o + 2])) n++; } return n; };
      const dark = (r, g, b) => r < 60 && g < 60 && b < 60, red = (r, g, b) => r > 170 && g < 90 && b < 90, blue = (r, g, b) => b > 150 && r < 90;
      return {black50: at(.47, .53, dark), red70: at(.67, .73, red), blue85: at(.82, .88, blue), black25: at(.24, .32, dark), any10: at(.05, .15, () => true)};
    });
    assert(bands.black50 > 50, 'the stroke with a colour that is not #rrggbb was not drawn (black): ' + fmt(bands));
    assert(bands.red70 > 50, 'the stroke with two bad points lost its good points: ' + fmt(bands));
    assert(bands.blue85 > 50, 'the good stroke after the damaged ones was not drawn: ' + fmt(bands));
    assert(bands.black25 > 20, 'the note with a colour that is not #rrggbb was not drawn (black): ' + fmt(bands));
    assert(bands.any10 === 0, 'something was drawn for the note with no text: ' + fmt(bands));
    /* Text where the damaged note sits opens a NEW note (it is not taken for a note); the eraser over everything throws nothing */
    if(await page.locator('#tools').isHidden()) await page.click('#vAnn');
    await annotSettled(page);
    const b = await page.locator('#stage .sheet').boundingBox(), P = (fx, fy) => [b.x + b.width * fx, b.y + b.height * fy];
    await page.click('#tools [data-tool=text]');
    await page.mouse.click(...P(.12, .11));
    await page.waitForSelector('.modal textarea');
    assert((await page.locator('.modal h2').textContent()) === 'New note', 'a tap on the damaged note opened: ' + await page.locator('.modal h2').textContent());
    await page.click('.modal [data-x]');
    await page.click('#tools [data-tool=erase]');
    /* one gesture across each stroke's line, slowly (the eraser hits near a stroke's points) */
    await page.mouse.move(...P(.1, .5)); await page.mouse.down();
    for(const [fx, fy] of [[.7, .5], [.7, .7], [.1, .7], [.1, .85], [.7, .85]]) await page.mouse.move(...P(fx, fy), {steps: 60});
    await page.mouse.up();
    await sleep(500);
    const after = (await idbAll(page, 'ink'))[id + ':1'];
    const live = after.strokes.filter(x => !x.deleted).map(x => x.id).sort();
    assert(!live.includes('s3') && !live.includes('s4') && !live.includes('s5'), 'the eraser did not erase the drawable strokes: ' + fmt(after));
    assert(live.includes('n2'), 'the eraser erased a note: ' + fmt(after));
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 4: a touch that rests 500 ms or more is not a tap (no turn, the bars stay); a held key turns one page, not one per repeat', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await s.goto();
    const c = await importFiles(page, [await chart('Long', 3)]);
    await toLibrary(page);
    await page.click(`#libList [data-open="${c.Long.id}"]`);
    await oneUp(page);
    await waitFor(async () => await pageNo(page) === 1 && (await stageNow(page)).sheets.length === 1, 'setup: page 1 did not show');
    const vw = page.viewportSize().width, R = [Math.round(vw * .85), 420], M = [Math.round(vw * .5), 420];
    /* a resting touch on the right: no turn */
    await page.mouse.move(...R); await page.mouse.down(); await sleep(700); await page.mouse.up();
    await sleep(500);
    assert(await pageNo(page) === 1, 'a touch held 700 ms turned the page to ' + await pageNo(page));
    /* a resting touch in the middle: the bars do not hide */
    const hid0 = await page.locator('#viewer.hide').count();
    await page.mouse.move(...M); await page.mouse.down(); await sleep(700); await page.mouse.up();
    await sleep(300);
    assert(await page.locator('#viewer.hide').count() === hid0, 'a touch held 700 ms in the middle showed or hid the bars');
    /* a quick tap still turns */
    await page.mouse.click(...R);
    await waitFor(async () => await pageNo(page) === 2, 'a quick tap on the right did not turn the page');
    /* a key held down: the browser repeats it; ONE page turns */
    await page.keyboard.down('ArrowLeft'); await sleep(50); await page.keyboard.down('ArrowLeft'); await page.keyboard.down('ArrowLeft'); await page.keyboard.up('ArrowLeft');
    await sleep(800);
    assert(await pageNo(page) === 1, `a held ArrowLeft went from page 2 to page ${await pageNo(page)} (one page expected)`);
    await page.keyboard.down('ArrowRight'); await sleep(50);
    for(let i = 0; i < 4; i++) await page.keyboard.down('ArrowRight');
    await page.keyboard.up('ArrowRight');
    await sleep(800);
    assert(await pageNo(page) === 2, `a held ArrowRight went from page 1 to page ${await pageNo(page)} (one page expected)`);
    const rep = await page.evaluate(() => { const e = new KeyboardEvent('keydown', {key: ' ', repeat: true, bubbles: true, cancelable: true}); dispatchEvent(e); return e.defaultPrevented; });
    assert(rep, 'a repeated Space was not taken by the viewer (the page behind could scroll)');
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 5: Go to a song: the title opens the setlist (breaks as dividers, the song showing marked), a choice goes there, Escape and Back close it, one history entry, fits a phone; not offered for a single song', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await s.goto();
    const c = await importFiles(page, [await chart('Opener', 1), await chart('Ballad', 2), await chart('Closer', 3)]);
    const items = [c.Opener.id, {brk: 'Intermission'}, c.Ballad.id, c.Closer.id, c.Opener.id, c.Ballad.id, {brk: 'Encore'}, c.Closer.id, c.Opener.id, c.Ballad.id, c.Closer.id, c.Opener.id];
    await playNewSet(page, 'vf5', items);
    await oneUp(page);
    await waitFor(async () => await title(page) === c.Opener.title && (await stageNow(page)).sheets.length === 1, 'setup: the set did not start');
    const depth = () => page.evaluate(() => history.state && history.state.ss === 'viewer' ? history.state.d : 0);
    await waitFor(async () => await depth() === 1, 'setup: the song has no history entry');
    assert(await page.getAttribute('#vtop .ttl', 'role') === 'button', 'the title is not a button when the viewer was opened from a setlist');
    /* the list */
    await page.click('#vtop .ttl');
    await page.waitForSelector('.modal .jump');
    const list = await page.evaluate(() => ({songs: [...document.querySelectorAll('.modal .jump [data-qi]')].map(b => ({qi: +b.dataset.qi, t: b.querySelector('.jt').textContent, cur: b.getAttribute('aria-current')})),
      brks: [...document.querySelectorAll('.modal .jump .jbrk')].map(x => x.textContent), focus: document.activeElement?.dataset?.qi ?? null}));
    const songQi = items.map((x, i) => typeof x === 'string' ? i : -1).filter(i => i >= 0);
    assert(JSON.stringify(list.songs.map(x => x.qi)) === JSON.stringify(songQi), 'the list does not hold every song of the set in order: ' + fmt(list.songs));
    assert(JSON.stringify(list.brks) === '["Intermission","Encore"]', 'the breaks are not shown as dividers: ' + fmt(list.brks));
    assert(list.songs.filter(x => x.cur === 'true').map(x => x.qi).join() === '0' && list.focus === '0', 'the song showing is not the one marked and focused: ' + fmt(list));
    await waitFor(async () => await depth() === 2, async () => 'the list did not add one history entry: d=' + await depth());
    /* a choice goes there (the second Closer, entry 7) and the entry comes off */
    await page.click('.modal .jump [data-qi="7"]');
    await waitFor(async () => !(await page.locator('.modal').count()) && await title(page) === c.Closer.title && await pageNo(page) === 1, async () => `choosing Closer did not go there: "${await title(page)}" ${await sub(page)}`);
    assert((await sub(page)).startsWith('Song 6 of 10'), 'the counter after the jump: ' + await sub(page));
    await waitFor(async () => await depth() === 1, async () => 'the history entry of the list stayed: d=' + await depth());
    /* the keyboard: Enter on the focused title opens it (the current song marked), Escape closes it, and Space then turns the page */
    await page.keyboard.press('Tab'); await page.focus('#vtop .ttl'); await page.keyboard.press('Enter');     // a keyboard user (Tabbed): without it Enter is a pedal's
    await page.waitForSelector('.modal .jump');
    assert(await page.evaluate(() => document.querySelector('.modal [aria-current]')?.dataset.qi) === '7', 'after the jump the list marks another song');
    await page.keyboard.press('Escape');
    await waitFor(async () => !(await page.locator('.modal').count()), 'Escape did not close the list');
    assert(await title(page) === c.Closer.title, 'Escape on the list changed the song');
    await waitFor(async () => await depth() === 1, async () => 'Escape left the list\'s history entry: d=' + await depth());
    await page.keyboard.press(' ');
    await waitFor(async () => await pageNo(page) === 2, async () => 'Space after closing the list did not turn the page (the title kept the focus?): ' + await sub(page));
    /* Back closes the list and leaves the song open */
    await page.click('#vtop .ttl'); await page.waitForSelector('.modal .jump');
    await waitFor(async () => await depth() === 2, 'the list did not add a history entry the second time');
    await page.goBack();
    await waitFor(async () => !(await page.locator('.modal').count()) && await page.locator('#viewer.on').count(), 'Back did not close the list, or closed the song');
    assert(await title(page) === c.Closer.title && await pageNo(page) === 2, 'Back on the list moved the song or the page');
    /* a phone: heading and Close on screen, the list scrolls inside the box */
    await page.setViewportSize({width: 360, height: 640}); await sleep(300);
    await page.click('#vtop .ttl'); await page.waitForSelector('.modal .jump');
    const fit = await page.evaluate(() => { const box = document.querySelector('.modal .box'), r = e => e.getBoundingClientRect();
      const h = r(box.querySelector('h2')), x = r(box.querySelector('[data-x]')), b = r(box);
      return {h: [h.top, h.bottom], x: [x.top, x.bottom], b: [b.left, b.right, b.top, b.bottom], scrolls: box.scrollHeight > box.clientHeight + 2}; });
    assert(fit.h[0] >= 0 && fit.x[1] <= 640 && fit.b[0] >= 0 && fit.b[1] <= 360 && fit.b[3] <= 640, 'the list does not fit a 360x640 phone: ' + fmt(fit));
    assert(fit.scrolls, 'a 10-song list at 360x640 should scroll inside its box: ' + fmt(fit));
    await page.keyboard.press('Escape');
    await waitFor(async () => !(await page.locator('.modal').count()), 'Escape did not close the list on a phone');
    await page.setViewportSize({width: 1280, height: 800}); await sleep(300);
    /* a single song from the Library: no list */
    await toLibrary(page);
    await page.click(`#libList [data-open="${c.Ballad.id}"]`);
    await waitFor(async () => await title(page) === c.Ballad.title, 'setup: the single song did not open');
    await oneUp(page);
    assert(await page.getAttribute('#vtop .ttl', 'role') === null && await page.getAttribute('#vtop .ttl', 'tabindex') === null, 'the title is a button for a single song');
    await page.click('#vtop .ttl b'); await sleep(400);
    assert(!(await page.locator('.modal').count()), 'a tap on a single song\'s title opened a list');
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 6: the crop editor empties its page-sized canvas when it closes (Cancel, Escape); Full screen uses the webkit-prefixed call where the plain one is missing', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await s.context.addInitScript(() => {
      if(!location.search.includes('nofs')) return;
      /* iPadOS 16.0-16.3: only the prefixed calls */
      /* set to undefined, not deleted: WebKit puts a deleted built-in straight back */
      const set = (o, k, v) => Object.defineProperty(o, k, {value: v, configurable: true, writable: true});
      window.__wk = 0;
      set(Element.prototype, 'requestFullscreen', undefined); set(Element.prototype, 'webkitRequestFullScreen', undefined);
      set(Document.prototype, 'exitFullscreen', undefined);
      set(Element.prototype, 'webkitRequestFullscreen', location.search.includes('nofs2') ? undefined : function(){ window.__wk++; });
    });
    await s.goto();
    const c = await importFiles(page, [await chart('Crop', 1)]);
    await toLibrary(page);
    await page.click(`#libList [data-open="${c.Crop.id}"]`);
    await oneUp(page);
    await waitFor(async () => (await stageNow(page)).sheets.length === 1, 'setup: the song did not show');
    for(const how of ['Cancel', 'Escape']){
      await page.click('#vCrop');
      await waitFor(() => page.evaluate(() => !document.querySelector('#cropper').hidden && document.querySelector('#cropCv').width > 0), `the crop editor did not draw its page (${how})`);
      if(how === 'Cancel') await page.click('#cropCancel'); else await page.keyboard.press('Escape');
      await waitFor(() => page.evaluate(() => document.querySelector('#cropper').hidden), `${how} did not close the crop editor`);
      const cv = await page.evaluate(() => [document.querySelector('#cropCv').width, document.querySelector('#cropCv').height]);
      assert(cv[0] === 0 && cv[1] === 0, `after ${how} the crop editor's canvas still holds ${cv[0]}x${cv[1]} pixels`);
    }
    /* Full screen with only the prefixed call */
    for(const [q, want] of [['?nofs', 'prefixed'], ['?nofs2', 'none']]){
      /* close the song first: a song left open is put back at the next start (reopen.loop) */
      await toLibrary(page);
      await page.goto(s.base + 'index.html' + q); await page.waitForSelector('#libList, #view');
      await toLibrary(page);
      await page.click(`#libList [data-open="${c.Crop.id}"]`);
      await page.waitForSelector('#viewer.on #stage .sheet');
      await page.evaluate(() => { document.querySelector('#viewer').classList.remove('hide'); document.querySelector('#toast').textContent = ''; });
      await page.click('#vFull'); await sleep(300);
      const r = await page.evaluate(() => ({wk: window.__wk, toast: document.querySelector('#toast').textContent}));
      if(want === 'prefixed') assert(r.wk === 1 && !r.toast.includes('not available'), 'without requestFullscreen the prefixed call was not used: ' + fmt(r));
      else assert(r.toast.includes('Full screen is not available here'), 'with no full-screen call at all the button said nothing: ' + fmt(r));
    }
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 7: a song left while it was still opening holds up nothing: Next works at once in the song opened after it, and when the slow one is done it changes nothing, not even a turn under way', async run(ctx){
  const s = await ctx.session({viewport: UPRIGHT, hasTouch: true}), page = s.page;
  try{
    await s.goto();
    const c = await importFiles(page, [await chart('Alpha', 1), await chart('Slow', 7), await chart('Charlie', 4), await chart('Later', 2)]);
    await putSet(page, 'vf7a', [c.Alpha.id, c.Slow.id]);
    await putSet(page, 'vf7b', [c.Charlie.id, c.Later.id]);
    await page.reload(); await page.waitForSelector('#libList, #view');
    /* two charts are slow to open, as a big or damaged PDF is: only the end of their opening waits, everything else is the real pdf.js */
    await page.evaluate(async ids => {
      const {get} = await import('./js/store.js');
      const real = window.pdfjsLib, slow = new Map();
      window.__gates = {};
      for(const [name, id] of Object.entries(ids)){
        let open; const wait = new Promise(r => { open = r; });
        window.__gates[name] = {open, asked: 0};
        slow.set((await get('files', id)).size, {name, wait});
      }
      window.pdfjsLib = Object.create(real, {getDocument: {value: src => {
        const g = slow.get(src.data?.length);            // read first: pdf.js hands the bytes to its worker
        const task = real.getDocument(src);
        if(!g) return task;
        window.__gates[g.name].asked++;
        const promise = task.promise.then(async d => { await g.wait; return d; });
        return new Proxy(task, {get(t, k){ if(k === 'promise') return promise; const x = t[k]; return typeof x === 'function' ? x.bind(t) : x; }});
      }}});
    }, {Slow: c.Slow.id, Later: c.Later.id});
    const asked = name => waitFor(() => page.evaluate(n => window.__gates[n].asked > 0, name), `setup: "${name}" was never opened`);
    const play = async set => { await toLibrary(page); await page.click('#tSets'); await page.click(`#view [data-play="${set}"]`); };
    await play('vf7a');
    await showing(page, c.Alpha.title, [1], 'setup: the first set');
    await page.keyboard.press('ArrowRight');
    await asked('Slow'); await sleep(400);
    assert(await title(page) === c.Alpha.title, 'setup: the slow song did not stay slow');
    /* leave while it is still opening, and open something else */
    await page.click('#vBack');
    await play('vf7b');
    await showing(page, c.Charlie.title, [1], 'setup: the second set');
    await page.keyboard.press('ArrowRight');
    await showing(page, c.Charlie.title, [2], 'Next after leaving a song that was still opening did nothing');
    await page.click('#vNext');
    await showing(page, c.Charlie.title, [3], 'the Next button after leaving a song that was still opening did nothing');
    await page.keyboard.press('ArrowLeft');
    await showing(page, c.Charlie.title, [2], 'Previous after leaving a song that was still opening did nothing');
    await page.keyboard.press('ArrowRight'); await showing(page, c.Charlie.title, [3], 'Next');
    await page.keyboard.press('ArrowRight'); await showing(page, c.Charlie.title, [4], 'Next');
    /* a turn into the next song is under way when the first slow one finishes */
    await page.keyboard.press('ArrowRight');
    await asked('Later'); await sleep(300);
    await showing(page, c.Charlie.title, [4], 'setup: the turn into the next song should still be waiting');
    await page.evaluate(() => window.__gates.Slow.open());
    await sleep(800);
    await showing(page, c.Charlie.title, [4], 'the song left behind changed the song open now');
    await page.keyboard.press('ArrowLeft'); await sleep(600);
    await showing(page, c.Charlie.title, [4], 'the song left behind ended the wait for the turn under way (Previous turned a page in the middle of it)');
    await page.evaluate(() => window.__gates.Later.open());
    await showing(page, c.Later.title, [1], 'the turn under way did not arrive');
    await page.keyboard.press('ArrowRight');
    await showing(page, c.Later.title, [2], 'Next after the slow turn arrived did nothing');
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 8: page 2 upright, the tablet turned sideways and back, is page 2 again; after turning pages or going to another song it is not', async run(ctx){
  const s = await ctx.session({viewport: UPRIGHT, hasTouch: true}), page = s.page;
  try{
    await s.goto();
    const c = await importFiles(page, [await chart('Three', 3), await chart('Two', 2), await chart('Other', 2)]);
    const turn = async (size, pages, what, t = c.Three.title) => { await page.setViewportSize(size); await sleep(400); await showing(page, t, pages, what); };
    const key = async (k, pages, what, t = c.Three.title) => { await page.keyboard.press(k); await showing(page, t, pages, what); };
    await toLibrary(page);
    await page.click(`#libList [data-open="${c.Three.id}"]`);
    await showing(page, c.Three.title, [1], 'setup: the song');
    await key('ArrowRight', [2], 'Next');
    await turn(SIDEWAYS, [1, 2], 'sideways');
    await turn(UPRIGHT, [2], 'upright again after page 2');
    await turn(SIDEWAYS, [1, 2], 'sideways a second time');
    await turn(UPRIGHT, [2], 'upright a second time');
    /* a page turned while sideways: the old page is forgotten */
    await turn(SIDEWAYS, [1, 2], 'sideways');
    await key('ArrowRight', [3], 'Next sideways');
    await key('ArrowLeft', [1, 2], 'Previous sideways');
    await turn(UPRIGHT, [1], 'upright after turning on and back');
    /* an odd page stays itself */
    await key('ArrowRight', [2], 'Next');
    await key('ArrowRight', [3], 'Next');
    await turn(SIDEWAYS, [3], 'sideways on page 3');
    await turn(UPRIGHT, [3], 'upright on page 3');
    /* another song: nothing of the last one's page comes with it */
    await toLibrary(page);
    await putSet(page, 'vf8', [c.Two.id, c.Other.id]);
    await page.reload(); await page.waitForSelector('#libList, #view');
    await page.click('#tSets'); await page.click('#view [data-play="vf8"]');
    await showing(page, c.Two.title, [1], 'setup: the set');
    await key('ArrowRight', [2], 'Next', c.Two.title);
    await turn(SIDEWAYS, [1, 2], 'sideways', c.Two.title);
    await key('ArrowRight', [1, 2], 'Next into the next song', c.Other.title);
    await turn(UPRIGHT, [1], 'upright in the next song', c.Other.title);
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 9: after the tablet resets its graphics the page, its marks and the pages kept for the next turn are drawn again, not white', async run(ctx){
  if(WEBKIT) return;               // the reset is made with Chromium's DevTools protocol
  /* a browser of its own, drawing on a (software) graphics process, which is then crashed: the loops' own browser draws without one */
  const browser = await launchBrowser({args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-process-crash-limit']});
  try{
    const s = await ctx.session({browser, viewport: UPRIGHT, hasTouch: true, deviceScaleFactor: 2}), page = s.page;
    try{
      await s.context.addInitScript(() => localStorage.setItem('ss-ready', '0'));     // no background pass: only what a turn keeps
      await s.goto();
      const c = await importFiles(page, [await chart('Here', 2), await chart('There', 2)]);
      await idbPut(page, 'ink', c.Here.id + ':1', {updated: Date.now(), strokes: [{id: 's1', t: 'pen', c: '#d62828', w: .02, p: [[.2, .5], [.8, .5]], updated: Date.now()}]});
      await putSet(page, 'vf9', [c.Here.id, {brk: 'Intermission'}, c.There.id]);
      await page.reload(); await page.waitForSelector('#libList, #view');
      await page.click('#tSets'); await page.click('#view [data-play="vf9"]');
      await showing(page, c.Here.title, [1], 'setup: the set');
      /* dark pixels of the page and red pixels of the marks on the stage (read from a copy: the canvas itself is left alone) */
      const pixels = () => page.evaluate(() => [...document.querySelectorAll('#stage .sheet canvas')].map(cv => {
        const t = document.createElement('canvas'); t.width = 200; t.height = 260;
        const x = t.getContext('2d', {willReadFrequently: true}); x.drawImage(cv, 0, 0, 200, 260);
        const d = x.getImageData(0, 0, 200, 260).data; let dark = 0, red = 0;
        for(let i = 0; i < d.length; i += 4) if(d[i + 3] > 100){ if(d[i] < 128 && d[i + 1] < 128) dark++; else if(d[i] > 150 && d[i + 1] < 128) red++; }
        return {dark, red};
      }));
      const settled = () => waitFor(() => page.evaluate(async () => { const {V} = await import('./js/viewer.js'); return V.cache.size > 1 && [...V.cache.keys()].every(k => V.cache.settled.has(k)); }), 'setup: the pages kept for a turn were not drawn');
      const cdp = await browser.newBrowserCDPSession();
      const reset = async () => {
        await page.evaluate(() => {
          const p = window.__probe = document.createElement('canvas'); p.width = p.height = 1000;
          p.getContext('2d').fillRect(0, 0, 1000, 1000);
          window.__reset = false; p.addEventListener('contextrestored', () => { window.__reset = true; });
        });
        await sleep(500);
        await cdp.send('Browser.crashGpuProcess').catch(() => {});
        await waitFor(() => page.evaluate(() => window.__reset), 'setup: this browser did not reset its graphics, so nothing is proved', 15000);
        await sleep(600);
      };
      /* a chart on screen */
      await settled();
      const before = await pixels();
      assert(before.length === 2 && before[0].dark > 20 && before[1].red > 100, 'setup: page and mark: ' + fmt(before));
      await reset();
      await waitFor(async () => JSON.stringify(await pixels()) === JSON.stringify(before), async () => `after the graphics reset the page and its mark are not back: before ${fmt(before)}, now ${fmt(await pixels())}`);
      await page.keyboard.press('ArrowRight');
      await showing(page, c.Here.title, [2], 'a turn after the reset');
      assert((await pixels())[0].dark > 20, 'the page turned to after the reset is white: ' + fmt(await pixels()));
      /* a break page on screen: no canvas there to speak for the pages kept either side of it */
      await page.keyboard.press('ArrowRight');
      await waitFor(async () => await title(page) === 'Intermission', 'setup: the break');
      await settled();
      await reset();
      await page.keyboard.press('ArrowRight');
      await showing(page, c.There.title, [1], 'the turn from the break after a reset');
      assert((await pixels())[0].dark > 20, 'the next song\'s page, kept from before the reset, came up white: ' + fmt(await pixels()));
      await page.keyboard.press('ArrowLeft');
      await waitFor(async () => await title(page) === 'Intermission', 'back to the break');
      await page.keyboard.press('ArrowLeft');
      await showing(page, c.Here.title, [2], 'back into the song before the break');
      assert((await pixels())[0].dark > 20, 'the page of the song before the break, kept from before the reset, came up white: ' + fmt(await pixels()));
      noErrors(s);
    } finally { await s.close(); }
  } finally { await browser.close(); }
}},

{name: 'viewer faults 10: a note written, changed or deleted after the tablet was turned with its box open shows on the page at once', async run(ctx){
  const s = await ctx.session({viewport: UPRIGHT, hasTouch: true}), page = s.page;
  try{
    await s.goto();
    const c = await importFiles(page, [await chart('Note', 1)]);
    await toLibrary(page);
    await page.click(`#libList [data-open="${c.Note.id}"]`);
    await showing(page, c.Note.title, [1], 'setup: the song');
    await page.click('#vMore'); await page.click('.modal.menubox [data-item="#vAnn"]'); await annotSettled(page);      // upright, Annotate is in Tools
    await page.click('#tools [data-tool=text]');
    const painted = () => page.evaluate(() => { const cv = document.querySelector('#stage .ink'), d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0; for(let i = 3; i < d.length; i += 4) if(d[i] > 20) n++; return n; });
    const stored = async () => ((await idbAll(page, 'ink'))[c.Note.id + ':1']?.strokes || []).filter(x => !x.deleted);
    const at = async (fx, fy) => { const b = await page.locator('#stage .sheet').boundingBox(); await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy); await page.waitForSelector('.modal textarea'); };
    /* turns the tablet with the box open, and waits for the page to be drawn anew at the new size */
    const turn = async size => {
      await page.evaluate(() => { window.__was = document.querySelector('#stage .ink'); });
      await page.setViewportSize(size);
      await page.waitForFunction(() => { const cv = document.querySelector('#stage .ink'); return cv && cv !== window.__was; });
      await sleep(200);
    };
    /* new */
    await at(.3, .5); await turn(SIDEWAYS);
    await page.fill('.modal textarea', 'watch the coda'); await page.click('.modal [data-ok]'); await sleep(300);
    assert((await stored()).map(x => x.text).join() === 'watch the coda', 'setup: the note was not stored: ' + fmt(await stored()));
    const one = await painted();
    assert(one > 100, 'the note written after turning the tablet is not on the page: ' + one + ' pixels painted');
    /* changed: longer text, so more is painted */
    await at(.32, .505); await turn(UPRIGHT);
    await page.fill('.modal textarea', 'watch the coda and count four before it'); await page.click('.modal [data-ok]'); await sleep(300);
    const long = await painted();
    await page.setViewportSize({width: 800, height: 1270}); await sleep(700);      // drawn once more: what it should look like
    const redrawn = await painted();
    assert(long > one && Math.abs(long - redrawn) < redrawn * .1, `the changed note was not painted as it is after turning: ${long} pixels, ${redrawn} after the next redraw (it was ${one})`);
    /* deleted */
    await at(.32, .505); await turn(SIDEWAYS);
    await page.click('.modal [data-del]'); await sleep(300);
    assert(!(await stored()).length, 'setup: the note was not deleted: ' + fmt(await stored()));
    assert(await painted() === 0, 'the note deleted after turning the tablet is still on the page: ' + await painted() + ' pixels painted');
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 11: the eraser takes a line drawn very fast wherever it is crossed, also by a very quick wipe, and nothing it does not reach', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await s.goto();
    const c = await importFiles(page, [await chart('Fast', 1)]);
    await toLibrary(page);
    await page.click(`#libList [data-open="${c.Fast.id}"]`);
    await oneUp(page);
    await showing(page, c.Fast.title, [1], 'setup: the song');
    await page.click('#vAnn'); await annotSettled(page);
    const b = await page.locator('#stage .sheet').boundingBox(), P = (fx, fy) => [b.x + b.width * fx, b.y + b.height * fy];
    const live = async () => ((await idbAll(page, 'ink'))[c.Fast.id + ':1']?.strokes || []).filter(x => !x.deleted);
    const count = async n => waitFor(async () => (await live()).length === n, async () => `want ${n} strokes, there are ${(await live()).length}: ${fmt((await live()).map(x => x.p))}`, 3000);
    const gesture = async pts => { await page.mouse.move(...pts[0]); await page.mouse.down(); for(const p of pts.slice(1)) await page.mouse.move(...p); await page.mouse.up(); await sleep(150); };
    /* four lines of two or three points each, drawn very fast, and a dot */
    for(const fy of [.3, .5, .7]) await gesture([P(.1, fy), P(.5, fy), P(.9, fy)]);
    await gesture([P(.1, .9), P(.9, .9)]);
    await gesture([P(.6, .15)]);
    await count(5);
    assert((await live()).slice(0, 4).every(x => x.p.length <= 3), 'setup: the lines were not drawn as two or three points: ' + fmt(await live()));
    await page.click('#tools [data-tool=erase]');
    const has = async y => (await live()).some(x => Math.abs(x.p[0][1] - y) < .02);
    /* a wipe that stops short of the line (25 px above it) takes nothing */
    await gesture([[P(.25, .3)[0], P(.25, .3)[1] - 90], [P(.25, .3)[0], P(.25, .3)[1] - 25]]);
    await sleep(200);
    assert((await live()).length === 5, 'a wipe that stopped 25 px short of a line erased it');
    /* crossing between the line's points, the eraser seen only well above and well below it */
    await gesture([[P(.25, .3)[0], P(.25, .3)[1] - 60], [P(.25, .3)[0], P(.25, .3)[1] + 60]]);
    await count(4);
    assert(!(await has(.3)), 'the wipe across the first line took another one');
    /* a wipe so quick that nothing is seen between putting the eraser down and lifting it */
    await page.evaluate(([x, y0, y1]) => {
      const at = (type, y, more) => document.querySelector('#stage .ink').dispatchEvent(new PointerEvent(type, {bubbles: true, cancelable: true, pointerId: 41, pointerType: 'pen', isPrimary: true, clientX: x, clientY: y, ...more}));
      at('pointerdown', y0, {buttons: 1}); at('pointerup', y1, {buttons: 0});
    }, [P(.3, .5)[0], P(.3, .5)[1] - 60, P(.3, .5)[1] + 60]);
    await count(3);
    assert(!(await has(.5)), 'the down-and-up wipe across the second line took another one');
    /* one long sweep across two lines at once, on a slant */
    await gesture([P(.7, .63), P(.75, .97)]);
    await count(1);
    assert((await live())[0].p.length === 1, 'the dot is not the one left: ' + fmt(await live()));
    /* a stroke of one point, crossed between two eraser places */
    await gesture([[P(.6, .15)[0] - 70, P(.6, .15)[1]], [P(.6, .15)[0] + 70, P(.6, .15)[1]]]);
    await count(0);
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 12: the Crop screen follows a turn of the tablet and a graphics reset: all eight handles on the screen, the same box, Auto still Auto\'s, a drag ended, and it saves that box', async run(ctx){
  const s = await ctx.session({viewport: SIDEWAYS, hasTouch: true}), page = s.page;
  try{
    await s.goto();
    /* page 1 has its words in a narrow block, page 2 wider and lower: a crop for the whole song has to hold both */
    const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.HelveticaBold);
    const say = (pg, t, x, y) => pg.drawText(t, {x, y, size: 30, font, color: rgb(0, 0, 0)});
    const p1 = doc.addPage([612, 792]); say(p1, 'left edge here', 150, 600); say(p1, 'and a foot', 150, 300);
    const p2 = doc.addPage([612, 792]); say(p2, 'a much wider line than the first page has', 30, 600); say(p2, 'and lower down', 150, 80);
    const f = path.join(TMP, 'vf-Turned.pdf'); fs.writeFileSync(f, await doc.save());
    const c = await importFiles(page, [f]);
    await toLibrary(page);
    await page.click(`#libList [data-open="${c.Turned.id}"]`);
    await oneUp(page);
    await showing(page, c.Turned.title, [1], 'setup: the song');
    const openCrop = async () => { await page.click('#vCrop'); await page.waitForFunction(() => !document.querySelector('#cropper').hidden && document.querySelector('#cropHint').textContent === 'Page 1 of 2'); };
    const boxNow = () => page.evaluate(() => { const s = document.querySelector('#cropBox').style; return ['left', 'top', 'width', 'height'].map(k => parseFloat(s[k]) / 100); });
    const screen = () => page.evaluate(() => {
      const st = document.querySelector('#cropStage').getBoundingClientRect(), sh = document.querySelector('#cropSheet').getBoundingClientRect(), cv = document.querySelector('#cropCv');
      return {sheetIn: sh.left >= st.left - 1 && sh.right <= st.right + 1 && sh.top >= st.top - 1 && sh.bottom <= st.bottom + 1, sheet: [Math.round(sh.width), Math.round(sh.height)],
        handles: [...document.querySelectorAll('#cropBox .ch')].filter(h => { const r = h.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2; return x >= 0 && x <= innerWidth && y >= 0 && y <= st.bottom; }).length,
        cv: [cv.width, cv.height]};
    });
    const same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < .002);
    const drag = async (h, dx, dy, lift = true) => { const r = await page.locator(`#cropBox .ch[data-h=${h}]`).boundingBox(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, {steps: 4}); if(lift) await page.mouse.up(); };
    const turn = async size => { const was = (await screen()).sheet; await page.setViewportSize(size);
      await waitFor(async () => { const n = await screen(); return String(n.sheet) !== String(was) && n.sheetIn; }, async () => `the Crop screen was not drawn again at ${size.width}x${size.height}: ${fmt(await screen())}`, 4000);
      await sleep(200); };
    await openCrop();
    await drag('nw', 60, 50); await drag('se', -40, -70);
    const mine = await boxNow();
    assert(mine[0] > .05 && mine[1] > .03 && mine[2] < .95 && mine[3] < .95, 'setup: the handles did not move the box: ' + fmt(mine));
    for(const size of [UPRIGHT, SIDEWAYS, UPRIGHT]){
      await turn(size);
      const n = await screen();
      assert(n.handles === 8 && n.sheetIn, `at ${size.width}x${size.height} the Crop screen does not fit: ${fmt(n)}`);
      assert(same(await boxNow(), mine), `the box changed with the turn: ${fmt(mine)} is now ${fmt(await boxNow())}`);
    }
    /* a finger on a handle while the tablet turns: the drag ends there */
    await drag('e', -30, 0, false);
    const held = await boxNow();
    await turn(SIDEWAYS);
    await page.mouse.move(300, 300, {steps: 3}); await page.mouse.up(); await sleep(150);
    assert(same(await boxNow(), held), `a drag under way went on after the turn: ${fmt(held)} became ${fmt(await boxNow())}`);
    /* the graphics reset: the page canvas comes back empty */
    const dark = () => page.evaluate(() => { const cv = document.querySelector('#cropCv'); if(!cv.width) return 0; const t = document.createElement('canvas'); t.width = 120; t.height = 160;
      const x = t.getContext('2d', {willReadFrequently: true}); x.drawImage(cv, 0, 0, 120, 160); const d = x.getImageData(0, 0, 120, 160).data; let n = 0; for(let i = 0; i < d.length; i += 4) if(d[i + 3] > 100 && d[i] < 128) n++; return n; });
    assert(await dark() > 10, 'setup: the Crop screen\'s page has no dark pixels');
    await page.evaluate(() => { const cv = document.querySelector('#cropCv'); cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); cv.dispatchEvent(new Event('contextrestored')); });
    await waitFor(async () => await dark() > 10, 'after a graphics reset the Crop screen stayed white', 4000);
    assert(same(await boxNow(), held), 'the box changed with the graphics reset');
    const nothing = (await idbAll(page, 'songs'))[c.Turned.id].crop;
    assert(!nothing, 'turning saved a crop by itself: ' + fmt(nothing));
    await page.click('#cropPage');
    await waitFor(async () => (await idbAll(page, 'songs'))[c.Turned.id].crop?.pages?.[1], 'Crop this page saved nothing');
    const r = (await idbAll(page, 'songs'))[c.Turned.id].crop.pages[1];
    assert(same([r.x, r.y, r.w, r.h], held), `Crop this page saved ${fmt(r)}, the box was ${fmt(held)}`);
    /* Auto, a turn, then Crop whole song: it is still Auto's box, so every page is looked at */
    await openCrop();
    await page.click('#cropReset'); await waitFor(() => page.evaluate(() => document.querySelector('#cropper').hidden), 'Reset did not close');
    await openCrop();
    await page.click('#cropAuto');
    await waitFor(() => page.evaluate(() => /Box set around the music/.test(document.querySelector('#cropHint').textContent)), 'Auto set no box');
    const auto = await boxNow();
    await turn(UPRIGHT);
    assert(same(await boxNow(), auto), 'the turn changed Auto\'s box');
    assert(/Box set around the music/.test(await page.textContent('#cropHint')), 'the turn took Auto\'s words off the bar: ' + await page.textContent('#cropHint'));
    await page.click('#cropSong');
    await waitFor(async () => (await idbAll(page, 'songs'))[c.Turned.id].crop?.all, 'Crop whole song saved nothing', 8000);
    const all = (await idbAll(page, 'songs'))[c.Turned.id].crop.all;
    assert(all.x < 35 / 612 && all.y + all.h > 1 - 85 / 792, 'after a turn Auto\'s box was taken for the person\'s own: page 2\'s music is cut by ' + fmt(all));
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 13: quick turns end the pages passed by (drawing or still waiting for pdf.js), keep the finished ones, and a turn back draws an ended page', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await s.goto();
    const c = await importFiles(page, [await chart('Quick', 14)]);
    await toLibrary(page);
    await page.click(`#libList [data-open="${c.Quick.id}"]`);
    await oneUp(page);
    await showing(page, c.Quick.title, [1], 'setup: the song');
    const settled = () => waitFor(() => page.evaluate(async () => { const {V} = await import('./js/viewer.js'); return [...V.cache.keys()].every(k => V.cache.settled.has(k)); }), 'the pages were not drawn');
    await settled();
    /* every drawing from here on is held (a slow scan), and each one asked for is written down */
    await page.evaluate(async () => {
      const {V} = await import('./js/viewer.js');
      const P = Object.getPrototypeOf(await V.doc.getPage(1)), real = P.render;
      window.__asked = []; window.__held = true; window.__go = [];
      P.render = function(a){
        const task = real.call(this, a), rec = {pn: this.pageNumber, ended: false};
        window.__asked.push(rec);
        if(!window.__held) return task;
        let go, no; const gate = new Promise((ok, err) => { go = ok; no = err; });
        window.__go.push(go);
        return {promise: Promise.all([task.promise, gate]), cancel(){ rec.ended = true; task.cancel(); no(new Error('ended')); }};
      };
    });
    const release = () => page.evaluate(() => { window.__held = false; for(const go of window.__go) go(); window.__go = []; });
    const pending = () => page.evaluate(async () => { const {V} = await import('./js/viewer.js'); return [...V.cache.keys()].filter(k => !V.cache.settled.has(k)).map(k => +k.split(':')[1]).sort((a, b) => a - b); });
    const press = async (k, n) => { for(let i = 0; i < n; i++){ await page.keyboard.press(k); await sleep(120); } };
    await press('ArrowRight', 6);                  // to page 7
    const asked = await page.evaluate(() => window.__asked.map(r => [r.pn, r.ended]));
    assert(JSON.stringify(await pending()) === '[6,7]', `after six quick turns these pages are still being drawn: ${JSON.stringify(await pending())}, only 7 and the page before it are wanted`);
    assert(JSON.stringify(asked.filter(r => r[1]).map(r => r[0])) === '[3,4,5]', 'the pages passed by were not ended (page, ended): ' + JSON.stringify(asked));
    await release();
    await showing(page, c.Quick.title, [7], 'the page asked for did not arrive');
    await settled();
    /* back to a page that was ended: it is drawn now, and shows */
    await press('ArrowLeft', 4);
    await showing(page, c.Quick.title, [3], 'a turn back to a page that was ended');
    const dark = await page.evaluate(() => { const cv = document.querySelector('#stage .sheet canvas'), d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0; for(let i = 0; i < d.length; i += 4) if(d[i] < 100 && d[i + 3] > 200) n++; return n; });
    assert(dark > 500, 'the page turned back to is blank: ' + dark + ' dark pixels');
    await settled();
    assert(await page.evaluate(async () => { const {V} = await import('./js/viewer.js'); return [2, 3, 4].every(p => [...V.cache.keys()].some(k => +k.split(':')[1] === p)); }), 'the pages either side of page 3 are not readied (an ended page counts as too slow)');
    /* pdf.js is busy (it has not even handed over the pages yet): a page passed by meanwhile is never asked to be drawn */
    await page.evaluate(async () => {
      const {V} = await import('./js/viewer.js'), doc = V.doc, get = doc.getPage.bind(doc);
      window.__asked = []; window.__wait = [];
      doc.getPage = pn => window.__wait ? new Promise(r => window.__wait.push(r)).then(() => get(pn)) : get(pn);
    });
    await press('ArrowRight', 9);                  // to page 12
    await page.evaluate(() => { const w = window.__wait; window.__wait = null; for(const r of w) r(); });
    await showing(page, c.Quick.title, [12], 'the page asked for did not arrive after the wait');
    await settled();
    const drawnNow = await page.evaluate(() => window.__asked.map(r => r.pn).sort((a, b) => a - b));
    assert(!drawnNow.includes(9) && !drawnNow.includes(10) && drawnNow.includes(12), 'pages passed by while pdf.js was busy were drawn all the same: ' + JSON.stringify(drawnNow));
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 14: "Next: ..." never lies over music: bottom right, else bottom left, else bottom middle; with all three under music it fades after 6 seconds and a tap in the middle brings it back', async run(ctx){
  const s = await ctx.session({viewport: SIDEWAYS, hasTouch: true}), page = s.page;
  try{
    await s.goto();
    /* pages of about the stage's shape, so the label lies over them; words where `lines` says (points from the page's foot) */
    const sheet = async (name, pages, size = [1264, 732]) => {
      const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.HelveticaBold);
      for(const lines of pages){
        const pg = doc.addPage(size);
        pg.drawText(name, {x: 60, y: size[1] - 80, size: 36, font, color: rgb(0, 0, 0)});
        for(const [x, text] of lines) pg.drawText(text, {x, y: 14, size: 24, font, color: rgb(0, 0, 0)});
      }
      const f = path.join(TMP, `vf-${name}.pdf`); fs.writeFileSync(f, await doc.save()); return f;
    };
    const R = [1060, 'the last bar'], L = [20, 'first of all'], M = [560, 'and between'];
    const c = await importFiles(page, [await sheet('Top', [[]]), await sheet('Right', [[R]]), await sheet('Sides', [[L, R]]),
      await sheet('Full', [[[10, 'la di da dum da di '.repeat(8)]]]), await sheet('Marked', [[]]), await sheet('Pair', [[], [[430, 'the last bar']]], [612, 732]), await sheet('Last', [[R]])]);
    const now = Date.now();
    await idbPut(page, 'ink', c.Marked.id + ':1', {updated: now, strokes: [{id: 's1', t: 'pen', c: '#d62828', w: .006, p: [[.86, .97], [.98, .97]], updated: now}]});
    await playNewSet(page, 'vf14', [c.Top.id, c.Right.id, c.Sides.id, c.Full.id, c.Marked.id, c.Pair.id, c.Last.id]);
    const label = () => page.evaluate(() => { const n = document.querySelector('#nextup'), r = n.getBoundingClientRect(), sh = [...document.querySelectorAll('#stage .sheet')];
      return {text: n.hidden ? null : n.textContent, place: n.classList.contains('left') ? 'left' : n.classList.contains('mid') ? 'middle' : 'right', opacity: +getComputedStyle(n).opacity,
        over: sh.some(e => { const b = e.getBoundingClientRect(); return r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top; }), box: [Math.round(r.left), Math.round(r.right), innerWidth]}; });
    const settledAt = async (place, what, opacity = 1) => waitFor(async () => { const l = await label(); return l.text && l.place === place && l.opacity === opacity; },
      async () => `${what}: want the label at the bottom ${place}${opacity ? '' : ' and faded'}, it is ${fmt(await label())}`, 4000);
    const next = async t => { await page.keyboard.press('ArrowRight'); await showing(page, t, [1], 'Next'); };
    await showing(page, c.Top.title, [1], 'setup: the set');
    await settledAt('right', 'a page with nothing at its foot');
    assert((await label()).over, 'setup: the label does not lie over the page, so nothing is proved: ' + fmt(await label()));
    await next(c.Right.title); await settledAt('left', 'music under the bottom right');
    await next(c.Sides.title); await settledAt('middle', 'music under both corners');
    const m = await label();
    assert(Math.abs((m.box[0] + m.box[1]) / 2 - m.box[2] / 2) < 3, 'the label is not in the middle: ' + fmt(m));
    /* turned upright the sheet is small and the label is below it: off the page is free; back again it moves off the music again */
    await page.setViewportSize(UPRIGHT); await settledAt('right', 'below the sheet');
    assert(!(await label()).over, 'setup: upright, the label still lies over the page: ' + fmt(await label()));
    await page.setViewportSize(SIDEWAYS); await settledAt('middle', 'turned back');
    /* music under all three places */
    assert(await page.evaluate(async () => (await import('./js/nextlabel.js')).SHOW.ms) === 6000, 'the label is not shown for 6 seconds');
    await page.evaluate(async () => { (await import('./js/nextlabel.js')).SHOW.ms = 1200; });
    await next(c.Full.title);
    await settledAt('right', 'music under all three');
    await settledAt('right', 'music under all three, a while later', 0);
    const tap = () => page.mouse.click(640, 400);
    await tap(); await settledAt('right', 'after a tap in the middle of the page');
    await settledAt('right', 'a while after the tap', 0);
    await tap(); await settledAt('right', 'after a second tap');
    /* the next page starts afresh, and a pen mark is in the way like print is */
    await next(c.Marked.title); await settledAt('left', 'a pen mark under the bottom right');
    await sleep(1600);
    assert((await label()).opacity === 1, 'a label with a free place faded away: ' + fmt(await label()));
    /* two pages side by side: the right page's foot has words */
    await page.keyboard.press('ArrowRight'); await showing(page, c.Pair.title, [1, 2], 'the two pages');
    await settledAt('left', 'music under the right page\'s corner');
    /* a chart alone from the Library has no label, and none of the last one's place */
    await toLibrary(page);
    await page.click(`#libList [data-open="${c.Right.id}"]`);
    await showing(page, c.Right.title, [1], 'the single chart'); await sleep(300);
    assert((await label()).text === null && (await label()).place === 'right', 'a single chart shows a label: ' + fmt(await label()));
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 15: a graphics reset with the Crop screen open over two pages: after Cancel both pages are there, also one that was slow to draw', async run(ctx){
  const s = await ctx.session({viewport: SIDEWAYS}), page = s.page;
  try{
    await s.goto();
    const c = await importFiles(page, [await chart('Both', 2)]);
    await toLibrary(page);
    await page.click(`#libList [data-open="${c.Both.id}"]`);
    await showing(page, c.Both.title, [1, 2], 'setup: two pages'); await sleep(500);
    await page.click('#vCrop');
    await page.waitForFunction(() => document.querySelector('#cropHint').textContent === 'Page 1 of 2');
    /* page 2 takes a while; then the tablet resets its graphics (the page canvases and the Crop screen's each say so) */
    await page.evaluate(async () => { const {V} = await import('./js/viewer.js'); const P = Object.getPrototypeOf(await V.doc.getPage(1)), real = P.render;
      P.render = function(a){ const t = real.call(this, a); if(this.pageNumber !== 2) return t; return {promise: t.promise.then(() => new Promise(r => setTimeout(r, 600))), cancel: () => t.cancel()}; };
      document.querySelector('#stage .sheet canvas').dispatchEvent(new Event('contextrestored')); document.querySelector('#cropCv').dispatchEvent(new Event('contextrestored')); });
    await sleep(2500);
    await page.keyboard.press('Escape'); await sleep(500);
    const dark = await page.evaluate(() => [...document.querySelectorAll('#stage .sheet')].map(sh => { const cv = sh.querySelector('canvas'); if(!cv.width) return 0;
      const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0; for(let i = 0; i < d.length; i += 4) if(d[i + 3] > 100 && d[i] < 128) n++; return n; }));
    assert(dark.length === 2 && dark.every(n => n > 20), 'after the reset and Cancel a page is blank (dark pixels per page): ' + fmt(dark));
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'viewer faults 16: a drag on the Crop screen begun after the tablet was turned, before the page is drawn again, ends when it is', async run(ctx){
  const s = await ctx.session({viewport: SIDEWAYS, hasTouch: true}), page = s.page;
  try{
    await s.goto();
    const c = await importFiles(page, [await chart('Early', 1)]);
    await toLibrary(page);
    await page.click(`#libList [data-open="${c.Early.id}"]`);
    await showing(page, c.Early.title, [1], 'setup: the song');
    await page.click('#vCrop');
    await page.waitForFunction(() => document.querySelector('#cropHint').textContent === 'Page 1 of 1');
    const boxNow = () => page.evaluate(() => { const st = document.querySelector('#cropBox').style; return ['left', 'top', 'width', 'height'].map(k => parseFloat(st[k]) / 100); });
    const width = () => page.evaluate(() => document.querySelector('#cropSheet').getBoundingClientRect().width);
    /* the page at the new size takes a while */
    await page.evaluate(async () => { const {V} = await import('./js/viewer.js'); const P = Object.getPrototypeOf(await V.doc.getPage(1)), real = P.render;
      P.render = function(a){ const t = real.call(this, a); return {promise: t.promise.then(() => new Promise(r => setTimeout(r, 1500))), cancel: () => t.cancel()}; }; });
    const was = await width();
    await page.setViewportSize(UPRIGHT); await sleep(500);
    assert(Math.abs(await width() - was) < 1, 'setup: the page was drawn again before the drag began');
    const r = await page.locator('#cropBox .ch[data-h=nw]').boundingBox(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    await page.mouse.move(x, y); await page.mouse.down();
    await waitFor(async () => Math.abs(await width() - was) > 5, 'the page was not drawn again at the new size', 6000);
    const held = await boxNow();
    await page.mouse.move(x + 90, y + 90, {steps: 4}); await page.mouse.up();
    assert(fmt(await boxNow()) === fmt(held), `the drag went on after the page was drawn again: ${fmt(held)} became ${fmt(await boxNow())}`);
    noErrors(s);
  } finally { await s.close(); }
}},
];
