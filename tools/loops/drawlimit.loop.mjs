/*
 * Draw-limit loops: a page that asks pdf.js to hold more than a tablet can (js/drawguard.js) is ended and shown as a placeholder,
 * the rest of the setlist carries on, a slow but good page is never thrown away, and a page count no chart has is treated as a
 * chart that will not open.
 *
 * The heavy pages are made here: hundreds of thousands of tiny lines in a compressed content stream (a few hundred KB), or ten
 * forms deep, each drawing the next twelve times (billions of squares). The limits are lowered through LIMITS, TUNE and CHECK
 * in most loops; loop 3 uses the real ones. What is measured comes from outside the code under test where it can: the pdf.js
 * workers are counted at the browser's Worker constructor, the operation lists are read from pdf.js's own page objects, the
 * pictures and the stage are read from the app, and the ready check is read from its box.
 *
 *   1  the song readied for the next turn is the heavy one: its list is let go, the other songs are ready, the turn onto it shows
 *      the placeholder at once (not drawn again) and Next goes on
 *   2  the heavy song is two songs ahead: the background pass leaves it out and goes on
 *   3  the heavy page is the one showing, at the real limit: the placeholder in seconds, Next goes on, page 2 beside it still shows
 *   4  the ready check says "Too much to draw" (operations, or pictures), Stop works in the middle of one, a book of 100 pages passes
 *   5  a slow good page over the pass's time: the pass leaves that page alone out, and the readied one is still there for the turn
 *   6  the Crop screen over a slow page stays open
 *   7  a chart that claims 30,000,000 pages, or none, shows the placeholder page and Next goes on
 *   8  a 1200 dpi scan of an 11x17 page still draws; a picture too large for any page is left out
 *   9  the ready check says a page over its time is slow to draw, with no advice to replace the PDF; too much to draw keeps it
 *  10  a page of thousands of outlined shapes draws at the real limit
 *  11  a readied song whose page is over its time is closed with its worker, and a turn onto it opens it afresh
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {TMP, assert, sleep, PDFDocument} from './harness.mjs';

/* A PDF from a list of object bodies (object 1 is the catalogue). A body may be [dictionary entries, stream bytes]. */
function rawPdf(objs){
  const parts = [Buffer.from('%PDF-1.7\n')], at = [];
  let size = parts[0].length;
  const put = b => { parts.push(b); size += b.length; };
  objs.forEach((o, i) => {
    at.push(size);
    if(Array.isArray(o)){
      const data = Buffer.from(o[1]);
      put(Buffer.from(`${i + 1} 0 obj\n<< ${o[0]} /Length ${data.length} >>\nstream\n`)); put(data); put(Buffer.from('\nendstream\nendobj\n'));
    } else put(Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`));
  });
  const xref = size;
  put(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return Buffer.concat(parts);
}
/* A chart with one page for each entry: a number of tiny lines (three operations each to pdf.js), or a word. `line`: another line
   to repeat (a long one is the same operations and longer to draw). */
function linesPdf(pages, line = '10 10 m 40 40 l S'){
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((p, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  pages.forEach((p, i) => {
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    const text = typeof p === 'number' ? (line + '\n').repeat(p) : `BT /F 40 Tf 60 700 Td (${p}) Tj ET`;
    objs.push(['/Filter /FlateDecode', zlib.deflateSync(Buffer.from(text), {level: 9})]);
  });
  return rawPdf(objs);
}
function formsPdf(){
  const DEEP = 10, MANY = 12, draw = '/F Do '.repeat(MANY);
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /F 5 0 R >> >> /Contents 4 0 R >>', ['', draw]];
  for(let i = 0; i < DEEP; i++) objs.push([`/Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << /XObject << /F ${6 + i} 0 R >> >>`, draw]);
  objs.push(['/Type /XObject /Subtype /Form /BBox [0 0 612 792]', '0 0 2 2 re f']);
  return rawPdf(objs);
}
/* One page: a picture of w x h (1 bit a pixel, all black) over the whole page, then `lines` tiny lines. */
const scanPdf = (w, h, lines = 0) => rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /P 5 0 R >> >> /Contents 4 0 R >>',
  ['', 'q 612 0 0 792 0 0 cm /P Do Q\n' + '10 10 m 40 40 l S\n'.repeat(lines)],
  [`/Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode`, zlib.deflateSync(Buffer.alloc(Math.ceil(w / 8) * h))]]);
const HEAVY = 600000, SLOW = 150000;            // lines: 1.8 million operations (over the real limit) and 450,000 (under it, but slow)
/* A page tree that says it has `n` pages and holds two. */
const claimsPdf = n => rawPdf(n ? ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [3 0 R 4 0 R] /Count ${n} >>`,
  `<< /Type /Pages /Parent 2 0 R /Kids [5 0 R] /Count ${n - 1} >>`, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>', '<< /Type /Page /Parent 3 0 R /MediaBox [0 0 612 792] >>']
  : ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>']);
async function textPdf(name, pages){
  const doc = await PDFDocument.create(), font = await doc.embedFont('Helvetica-Bold');
  for(let p = 1; p <= pages; p++) doc.addPage([612, 792]).drawText(`${name} page ${p}`, {x: 60, y: 700, size: 40, font});
  return Buffer.from(await doc.save());
}
const write = (name, bytes) => { const f = path.join(TMP, `${name} drawlimit.pdf`); fs.writeFileSync(f, bytes); return f; };

const countWorkers = context => context.addInitScript(() => {
  const W = window.Worker; if(!W) return;
  let made = 0, live = 0;
  window.Worker = class extends W {
    constructor(...a){ super(...a); made++; live++; this.__on = true; }
    terminate(){ if(this.__on){ this.__on = false; live--; } return super.terminate(); }
  };
  window.__workers = () => ({made, live});
});
async function until(fn, what, ms = 30000){
  const end = Date.now() + ms;
  while(Date.now() < end){ const v = await fn(); if(v) return v; await sleep(100); }
  throw new Error(typeof what === 'function' ? await what() : what);
}
const live = page => page.evaluate(() => window.__workers().live);
const pass = page => page.evaluate(async () => { const s = (await import('./js/prerender.js')).readyState(); return {snaps: s.snaps, running: s.running, live: s.live, failed: s.failed, keys: s.keys, shown: s.shown}; });
const view = page => page.evaluate(async () => {
  const {V} = await import('./js/viewer.js');
  return {qi: V.qi, page: V.page, prep: [...V.prep.keys()], drawing: [...V.cache.keys()].some(k => !V.cache.settled.has(k)),
    sub: document.querySelector('#vSub').textContent, title: document.querySelector('#vTitle').textContent, bad: !!document.querySelector('#stage .badpage'), sheets: document.querySelectorAll('#stage .sheet').length};
});

/* A library of the named charts (added with Add PDFs), in this order; returns their ids. */
async function library(page, charts){
  const ids = [];
  for(const [i, [name, bytes]] of charts.entries()){
    await page.setInputFiles('#file', write(name, bytes));
    await page.waitForFunction(n => document.querySelectorAll('#libList [data-open]').length === n, i + 1, {timeout: 30000});
    ids.push(await page.evaluate(async t => (await import('./js/store.js')).state.songs.find(s => s.title.startsWith(t)).id, name));
  }
  return ids;
}
const tune = (page, t) => page.evaluate(async t => { Object.assign((await import('./js/prerender.js')).TUNE, {idle: 60, tick: 30, kick: 200, gap: 0}, t); }, t);
const limits = (page, l) => page.evaluate(async l => {
  const m = await import('./js/drawguard.js');
  window.__ended = window.__ended || [];
  Object.assign(m.LIMITS, {onStop: p => window.__ended.push(p)}, l);
}, l);
/* How many pages the guard has ended, and how many drawing operations pdf.js still holds for them. */
const ended = page => page.evaluate(() => ({n: window.__ended.length,
  held: window.__ended.reduce((a, p) => a + (p._transport.destroyed ? 0 : [...p._intentStates.values()].reduce((b, s) => b + s.operatorList.fnArray.length, 0)), 0)}));      // a closed document holds nothing
const letGo = (page, n = 1) => until(async () => { const e = await ended(page); return e.n >= n && !e.held ? e : null; },
  async () => 'the heavy page was not ended with its list let go: ' + JSON.stringify(await ended(page)), 30000);
const play = async (page, ids) => {
  await page.evaluate(async ids => { await (await import('./js/viewer.js')).openViewer(ids.map(id => ({type: 'song', id})), 0); document.querySelector('#viewer').classList.remove('hide'); }, ids);
  await page.waitForSelector('#viewer.on #stage .sheet canvas');
};
/* A setlist of these songs, stored directly, and the ready check opened on it. */
const openCheck = (page, ids) => page.evaluate(async ids => {
  const st = await import('./js/store.js'), rc = await import('./js/readycheck.js');
  const set = {id: 'dl' + Math.random().toString(36).slice(2), name: 'Gig', colls: [], created: 1, updated: 1, items: ids.map(id => ({type: 'song', id}))};
  st.state.sets.push(set);
  window.__rcDone = null; rc.readyCheck(set.id).then(r => { window.__rcDone = r; });
}, ids);
const box = page => page.evaluate(() => {
  const m = document.querySelector('.modal'); if(!m) return null;
  return {status: m.querySelector('[data-rcstatus]').textContent, button: m.querySelector('[data-x]').textContent,
    rows: [...m.querySelectorAll('[data-rc]')].map(li => [li.dataset.rc, li.querySelector('.s').textContent])};
});
const done = (page, ms = 40000) => until(async () => { const b = await box(page); return b && b.button === 'Close' ? b : null; }, async () => 'the ready check did not finish: ' + JSON.stringify(await box(page)), ms);
const closeBox = async page => { await page.click('.modal [data-x]'); await page.waitForFunction(() => !document.querySelector('.modal')); };

async function session(ctx){
  const s = await ctx.session({serviceWorkers: 'block'});
  await countWorkers(s.context);
  await s.goto();
  return s;
}

const passDone = (page, snaps) => until(async () => { const x = await pass(page); return !x.running && x.snaps >= snaps ? x : null; },
  async () => 'the other pages were never made ready: ' + JSON.stringify(await pass(page)), 60000);
const onPage = (page, title, what, ms = 8000) => until(async () => { const v = await view(page); return v.title.startsWith(title) && what(v) ? v : null; },
  async () => `${title} did not show as expected: ${JSON.stringify(await view(page))}`, ms);
const right = page => page.keyboard.press('ArrowRight');

export const loops = [
{
  name: 'drawlimit 1: a heavy page in the next song is ended and its list let go, the other songs are ready, the turn onto it shows the placeholder',
  async run(ctx){
    const s = await session(ctx), {page} = s;
    try{
      const [a, heavy, c] = await library(page, [['Alpha', await textPdf('Alpha', 3)], ['Weighty', linesPdf([HEAVY])], ['Charlie', await textPdf('Charlie', 3)]]);
      await limits(page, {ops: 100000});
      await tune(page, {});
      await play(page, [a, heavy, c]);
      await letGo(page);
      const st = await passDone(page, 6);
      assert(st.snaps === 6 && st.keys.filter(k => k.startsWith(c + '|')).length === 3 && !st.keys.some(k => k.startsWith(heavy + '|')), 'pictures kept: ' + JSON.stringify(st));
      await right(page); await onPage(page, 'Alpha', v => /Page 3 of 3/.test(v.sub));
      await right(page); await onPage(page, 'Weighty', v => v.bad && !v.drawing, 2000);
      assert((await ended(page)).n === 1, 'the heavy page was drawn again: ' + JSON.stringify(await ended(page)));
      await right(page); await onPage(page, 'Charlie', v => v.sheets > 0);
      await page.keyboard.press('ArrowLeft'); await onPage(page, 'Weighty', v => v.bad, 4000);
      await page.click('#vBack', {force: true});
      await until(async () => (await live(page)) === 0, async () => `${await live(page)} pdf.js workers still running after Back`, 10000);
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }
},
{
  name: 'drawlimit 2: the background pass leaves out a page that never ends two songs ahead and makes the later songs ready',
  async run(ctx){
    const s = await session(ctx), {page} = s;
    try{
      const [a, b, heavy, c] = await library(page, [['Alpha', await textPdf('Alpha', 3)], ['Bravo', await textPdf('Bravo', 3)], ['Weighty', formsPdf()], ['Charlie', await textPdf('Charlie', 3)]]);
      await limits(page, {ops: 100000});
      await tune(page, {});
      await play(page, [a, b, heavy, c]);
      await letGo(page);
      const st = await passDone(page, 9);
      assert(st.snaps === 9 && st.live === 0 && st.failed >= 1 && st.keys.filter(k => k.startsWith(c + '|')).length === 3 && !st.keys.some(k => k.startsWith(heavy + '|')), 'pictures kept: ' + JSON.stringify(st));
      await right(page); await sleep(500); await right(page); await onPage(page, 'Bravo', v => v.sheets > 0);
      await right(page); await sleep(500); await right(page); await onPage(page, 'Weighty', v => v.bad, 2000);
      assert((await ended(page)).n === 1, 'the page the pass left out was drawn again: ' + JSON.stringify(await ended(page)));
      await right(page); await onPage(page, 'Charlie', v => v.sheets > 0);
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }
},
{
  name: 'drawlimit 3: at the real limit a heavy page on screen becomes the placeholder, Next goes on, and page 2 beside it still shows',
  async run(ctx){
    const s = await session(ctx), {page} = s;
    try{
      const [heavy, a, two] = await library(page, [['Weighty', linesPdf([HEAVY])], ['Alpha', await textPdf('Alpha', 1)], ['Both', linesPdf([HEAVY, 'second page'])]]);
      await limits(page, {});
      await tune(page, {});
      await page.evaluate(async ids => { await (await import('./js/viewer.js')).openViewer(ids.map(id => ({type: 'song', id})), 0); }, [heavy, a, two]);
      await onPage(page, 'Weighty', v => v.bad, 40000);
      await letGo(page);
      await right(page); await onPage(page, 'Alpha', v => v.sheets > 0);
      await right(page); await onPage(page, 'Both', v => v.bad && v.sheets === 1, 40000);
      await letGo(page, 2);
      await page.keyboard.press('ArrowLeft'); await onPage(page, 'Alpha', v => v.sheets > 0);
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }
},
{
  name: 'drawlimit 4: the ready check names a chart with too much to draw, Stop works in the middle of one, a 100-page book passes',
  async run(ctx){
    const s = await session(ctx), {page} = s;
    try{
      const [a, heavy, c, pics, book] = await library(page, [['Alpha', await textPdf('Alpha', 3)], ['Weighty', linesPdf([HEAVY])], ['Charlie', await textPdf('Charlie', 1)],
        ['Pictured', scanPdf(1000, 1000, 60000)], ['Thick', await textPdf('Thick', 100)]]);
      await limits(page, {ops: 200000, pixels: 500000, tick: 50});
      await openCheck(page, [a, heavy, c, pics]);
      const b = await done(page);
      assert(JSON.stringify(b.rows.map(r => r[0])) === '["ok","heavy","ok","heavy"]' && b.rows[1][1] === 'Too much to draw', 'rows: ' + JSON.stringify(b.rows));
      assert(/with too much to draw: Weighty[^,]*, Pictured/.test(b.status) && !/All 4 charts are ready/.test(b.status), `last line "${b.status}"`);
      await letGo(page, 2);
      await closeBox(page);
      await until(async () => (await live(page)) === 0, async () => `${await live(page)} pdf.js workers left after the check`, 10000);
      await limits(page, {ops: 1e12, pixels: 4e8});
      await openCheck(page, [a, heavy, c]);
      await until(async () => /Checking 2 of 3/.test((await box(page)).status), 'the check never reached the second chart', 10000);
      await sleep(300);
      await page.click('.modal [data-x]');
      const stopped = await done(page, 4000);
      assert(/Stopped after 1 of 3/.test(stopped.status), `after Stop: "${stopped.status}"`);
      await closeBox(page);
      await until(async () => (await live(page)) === 0, async () => `${await live(page)} pdf.js workers left after Stop`, 10000);
      await openCheck(page, [book]);
      const thick = await done(page, 90000);
      assert(thick.status === 'The chart is ready.' && thick.rows[0][1] === '100 pages. OK', 'the 100-page book: ' + JSON.stringify(thick));
      await closeBox(page);
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }
},
{
  name: 'drawlimit 5: a slow good page over the pass\'s time is left out alone, and the one readied for the turn is still there',
  async run(ctx){
    const s = await session(ctx), {page} = s;
    try{
      const [a, slow, c] = await library(page, [['Alpha', await textPdf('Alpha', 3)], ['Steady', linesPdf([SLOW, 'second page'])], ['Charlie', await textPdf('Charlie', 2)]]);
      await limits(page, {});
      await tune(page, {limit: 300});
      await play(page, [a, slow, c]);
      await until(() => page.evaluate(async () => { const {V} = await import('./js/viewer.js'), e = V.prep.get(1); return !!e && e.opening === false && [...V.cache.keys()].every(k => V.cache.settled.has(k)); }),
        async () => 'test setup: the next song was never readied: ' + JSON.stringify(await view(page)), 30000);
      /* the canvases drawn ahead, to be recognised on the stage after the turn */
      await page.evaluate(async () => { const {V} = await import('./js/viewer.js'); window.__ahead = new Set((await Promise.all([...V.cache.values()])).map(r => r.cv)); });
      const st = await passDone(page, 6);
      assert(st.failed === 1 && st.keys.some(k => k.startsWith(slow + '|2|')) && !st.keys.some(k => k.startsWith(slow + '|1|')),
        'test setup or the pass: only page 1 of the slow chart should be left out: ' + JSON.stringify(st));
      assert((await view(page)).prep.includes(1), 'the readied song was closed because the pass ran out of time: ' + JSON.stringify(await view(page)));
      await right(page); await onPage(page, 'Alpha', v => /Page 3 of 3/.test(v.sub));
      await right(page); await onPage(page, 'Steady', v => v.sheets === 2, 600);
      const same = await page.evaluate(() => { const cv = document.querySelector('#stage .sheet canvas:not(.ink)'); return window.__ahead.has(cv) && cv.width > 0; });
      assert(same, 'the turn drew the slow page again instead of showing the one readied for it');
      assert(!(await ended(page)).n, 'a good page was ended by the guard');
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }
},
{
  name: 'drawlimit 6: the Crop screen over a slow page stays open, and the page turned to has no time limit',
  async run(ctx){
    const s = await session(ctx), {page} = s;
    try{
      const [a] = await library(page, [['Alpha', linesPdf(['one', 'two', SLOW])]]);
      await tune(page, {ahead: 200});
      await play(page, [a]);
      await page.click('#vCrop');
      const hint = () => page.evaluate(() => [document.querySelector('#cropper').hidden, document.querySelector('#cropHint').textContent]);
      await until(async () => (await hint())[1] === 'Page 1 of 3', 'test setup: the Crop screen did not open');
      await page.click('#cropNext'); await until(async () => (await hint())[1] === 'Page 2 of 3', 'no page 2 in Crop');
      await page.click('#cropNext');
      await until(async () => { const h = await hint(); assert(!h[0], 'the Crop screen closed itself over a slow page'); return h[1] === 'Page 3 of 3'; }, 'page 3 never showed in Crop', 30000);
      await page.click('#cropCancel');
      await page.evaluate(() => document.querySelector('#viewer').classList.remove('hide'));
      await right(page);
      await onPage(page, 'Alpha', v => /Page 3 of 3/.test(v.sub) && v.sheets === 1 && !v.bad && !v.drawing, 30000);
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }
},
{
  name: 'drawlimit 7: a chart that claims 30,000,000 pages, or none, shows the placeholder page and Next goes on',
  async run(ctx){
    const s = await session(ctx), {page} = s;
    try{
      const [a, huge, none, c] = await library(page, [['Alpha', await textPdf('Alpha', 3)], ['Huge', await textPdf('Huge', 1)], ['Nothing', await textPdf('Nothing', 1)], ['Charlie', await textPdf('Charlie', 3)]]);
      /* the stored PDFs are swapped behind the app's back, and the records say what the files claim */
      for(const [id, n] of [[huge, 30000000], [none, 0]]){
        const opened = await page.evaluate(async ([id, n, b64]) => {
          const bytes = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
          const st = await import('./js/store.js');
          await st.putAll([{store: 'files', key: id, value: new Blob([bytes], {type: 'application/pdf'})}, {store: 'songs', key: id, value: {...st.songById(id), pages: n}}]);
          await st.load();
          const t = pdfjsLib.getDocument({data: bytes});
          try{ return (await t.promise).numPages; }catch(e){ return 'will not open'; }finally{ t.destroy(); }
        }, [id, n, claimsPdf(n).toString('base64')]);
        if(n) assert(opened === n, `test setup: pdf.js reads ${opened} pages from the file that claims ${n}`);
      }
      await tune(page, {});
      await play(page, [a, huge, none, c]);
      const st = await until(async () => { const x = await pass(page); return !x.running && x.snaps >= 6 ? x : null; }, async () => 'the pass never finished: ' + JSON.stringify(await pass(page)));
      assert(st.snaps === 6 && st.keys.every(k => k.startsWith(a + '|') || k.startsWith(c + '|')), 'pictures kept: ' + JSON.stringify(st));
      await page.keyboard.press('ArrowRight'); await sleep(400);
      for(const title of ['Huge', 'Nothing']){
        await page.keyboard.press('ArrowRight');
        await until(async () => { const v = await view(page); return v.title.startsWith(title) && v.bad; }, async () => `no placeholder page for ${title}: ${JSON.stringify(await view(page))}`, 8000);
      }
      await page.keyboard.press('ArrowRight');
      await until(async () => { const v = await view(page); return v.title.startsWith('Charlie') && v.sheets > 0; }, async () => 'Next did not go on past the placeholders: ' + JSON.stringify(await view(page)), 8000);
      await page.click('#vBack', {force: true});
      await openCheck(page, [huge, none]);
      const b = await done(page);
      assert(JSON.stringify(b.rows.map(r => r[0])) === '["bad","bad"]', 'the ready check: ' + JSON.stringify(b));
      await closeBox(page);
      await until(async () => (await live(page)) === 0, async () => `${await live(page)} pdf.js workers left`, 10000);
    } finally { await s.close(); }
  }
},
{
  name: 'drawlimit 8: a 1200 dpi scan of an 11x17 page still draws, and a picture larger than any page is left out',
  async run(ctx){
    const s = await session(ctx), {page} = s;
    try{
      const middle = bytes => page.evaluate(async b64 => {
        const t = pdfjsLib.getDocument({data: Uint8Array.from(atob(b64), ch => ch.charCodeAt(0))});
        const pg = await (await t.promise).getPage(1), vp = pg.getViewport({scale: .5}), cv = document.createElement('canvas');
        cv.width = vp.width; cv.height = vp.height;
        const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
        const {drawn} = await import('./js/drawguard.js');
        await drawn(pg, pg.render({canvasContext: g, viewport: vp}));
        const v = g.getImageData(150, 200, 1, 1).data[0];
        t.destroy();
        return v;
      }, bytes.toString('base64'));
      assert(await middle(scanPdf(13200, 20400)) < 40, 'a 1200 dpi scan of an 11x17 page did not draw');
      assert(await middle(scanPdf(24000, 17000)) > 215, 'a picture of 408 million pixels was decoded and drawn');
    } finally { await s.close(); }
  }
},
{
  name: 'drawlimit 9: the ready check says a page over its time is slow to draw and does not say to replace it, and too much to draw keeps that advice',
  async run(ctx){
    const s = await session(ctx), {page} = s;
    try{
      const long = '10 10 m 600 780 l S';          // about three times as long to draw as the tiny line: a quick machine drew those inside the 300 ms below
      const [a, one, two, pics] = await library(page, [['Alpha', await textPdf('Alpha', 1)], ['Steady', linesPdf([SLOW], long)], ['Second', linesPdf([SLOW + 1], long)], ['Pictured', scanPdf(1000, 1000, 60000)]]);
      const [dflt, ahead] = await page.evaluate(async () => [(await import('./js/readycheck.js')).CHECK.page, (await import('./js/prerender.js')).TUNE.ahead]);
      assert(dflt === 45000 && ahead === 45000, `the check gives a page ${dflt} ms, the viewer ${ahead} ms`);
      await limits(page, {pixels: 500000, tick: 20});
      await page.evaluate(async () => { (await import('./js/readycheck.js')).CHECK.page = 300; });
      const said = x => x.status.replace(/Drawlimit/g, 'drawlimit');      // titles are read from the file name
      const marks = () => page.$$eval('.modal [data-rc] .s', els => els.map(e => getComputedStyle(e, '::before').content.includes('\u26a0')));
      await openCheck(page, [one, a]);
      let b = await done(page);
      assert(JSON.stringify(b.rows) === '[["slow","Slow to draw on this tablet"],["ok","1 page. OK"]]', 'rows: ' + JSON.stringify(b.rows));
      assert(said(b) === 'This chart is slow to draw on this tablet, so it can take a while to show: Steady drawlimit.', `last line "${b.status}"`);
      assert(JSON.stringify(await marks()) === '[true,false]', 'the warning sign: ' + JSON.stringify(await marks()));
      await closeBox(page);
      await openCheck(page, [one, two]);
      b = await done(page);
      assert(said(b) === 'These charts are slow to draw on this tablet, so they can take a while to show: Steady drawlimit, Second drawlimit.', `last line "${b.status}"`);
      await closeBox(page);
      await openCheck(page, [one, pics]);
      b = await done(page);
      assert(said(b) === 'This chart has a page with too much to draw: Pictured drawlimit. Give each one a simpler PDF with New version (the song\u2019s \u22ef menu in the Library). This chart is slow to draw on this tablet, so it can take a while to show: Steady drawlimit.', `last line "${b.status}"`);
      assert(JSON.stringify(await marks()) === '[true,true]', 'the warning sign: ' + JSON.stringify(await marks()));
      await closeBox(page);
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }
},
{
  name: 'drawlimit 10: a page of 3,000 outlined shapes of 400 steps each draws at the real limit',
  async run(ctx){
    const s = await session(ctx), {page} = s;
    try{
      let text = '';
      for(let i = 0; i < 3000; i++){
        const x = (i % 60) * 10, y = Math.floor(i / 60) * 15;
        text += `${x} ${y} m\n`;
        for(let k = 1; k <= 400; k++) text += `${x + k % 7} ${y + k % 11} l\n`;
        text += 'h f\n';
      }
      const pdf = rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>',
        ['/Filter /FlateDecode', zlib.deflateSync(Buffer.from(text))]]);
      const got = await page.evaluate(async b64 => {
        const {drawn, LIMITS} = await import('./js/drawguard.js');
        LIMITS.tick = 20;                       // the list is looked at while it is still coming in
        const t = pdfjsLib.getDocument({data: Uint8Array.from(atob(b64), ch => ch.charCodeAt(0))});
        const pg = await (await t.promise).getPage(1), vp = pg.getViewport({scale: .5}), cv = document.createElement('canvas');
        cv.width = vp.width; cv.height = vp.height;
        try{ await drawn(pg, pg.render({canvasContext: cv.getContext('2d'), viewport: vp})); return 'drawn'; }
        catch(e){ return e.heavy ? 'ended as too much to draw' : String(e); }
        finally{ t.destroy(); }
      }, pdf.toString('base64'));
      assert(got === 'drawn', 'a page of outlined shapes: ' + got);
    } finally { await s.close(); }
  }
},
{
  name: 'drawlimit 11: a readied song whose page is over its time is closed with its worker, and a turn onto it opens it afresh',
  async run(ctx){
    const s = await session(ctx), {page} = s;
    try{
      const [a, slow] = await library(page, [['Alpha', await textPdf('Alpha', 3)], ['Steady', linesPdf([SLOW, 'second page'])]]);
      await page.evaluate(() => localStorage.setItem('ss-ready', '0'));       // only the viewer's own documents have workers
      await tune(page, {ahead: 300});
      await play(page, [a, slow]);
      await until(async () => !(await view(page)).prep.includes(1) && (await live(page)) === 1,
        async () => `the song whose page ran out of time is still open: ${await live(page)} workers, ${JSON.stringify(await view(page))}`, 15000);
      await right(page); await onPage(page, 'Alpha', v => /Page 3 of 3/.test(v.sub));
      await until(async () => (await view(page)).prep.includes(1), 'the song was not opened again from the next spread');
      await right(page); await onPage(page, 'Steady', v => v.sheets === 2 && !v.bad, 30000);
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }
},
];
