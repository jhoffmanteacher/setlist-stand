/*
 * The empty Library (Jonathan, 2026-12-25): with no song at all, live or archived, there is no search row, Show archived, backup hint or
 * storage line; the screen says "No music yet" with a large Add PDFs and a Paste chords button. Read from the SCREEN, through the real
 * buttons: the first song brings everything back with no reload, deleting the last brings the empty screen, and there is exactly ONE
 * [data-add] in the page in every state.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {FIX, TMP, assert, sleep, sha256, idbAll, restoreZip, JSZip} from './harness.mjs';
import {songAct, answerDelete} from './songrow.mjs';

const PDF = path.join(FIX, 'one-page.pdf');
const T = 1700000000000;
async function zipFile(name, {songs = [], colls = []} = {}){
  const zip = new JSZip(), base = fs.readFileSync(PDF);
  const out = songs.map((x, i) => {
    const bytes = Buffer.concat([base, Buffer.from(`\n% empty library ${name} ${i}\n`)]);
    zip.file(`files/${x.id}.pdf`, bytes);
    return {title: x.song, artist: '', version: '', archived: false, colls: [], pages: 1, hash: sha256(bytes), added: T, updated: T, ...x};
  });
  zip.file('library.json', JSON.stringify({app: 'setlist-stand', version: 3, saved: new Date().toISOString(), songs: out, sets: [], colls, ink: {}}));
  const f = path.join(TMP, `emptylib-${name}.zip`);
  await fsp.writeFile(f, await zip.generateAsync({type: 'nodebuffer'}));
  return f;
}
/* What the Library shows: what is visible, never just what is in the page. */
const look = page => page.evaluate(() => {
  const seen = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const q = s => document.querySelector(s), add = [...document.querySelectorAll('[data-add]')];
  return {adds: add.length, addSeen: add.filter(seen).length, search: seen(q('#q')), showArch: seen(q('#showArch')), hint: seen(q('#libBackupHint')),
    storage: seen(q('#libStorage [data-storage]')), storageText: q('#libStorage')?.textContent || '', heading: q('#libList .empty h2')?.textContent || null,
    paste: seen(q('[data-pastechords]')), rows: document.querySelectorAll('#libList [data-open]').length, archHead: [...document.querySelectorAll('#libList h2')].some(h => h.textContent === 'Archived')};
});
const emptyNow = async (page, at) => {
  await page.waitForFunction(() => !!document.querySelector('#libList .emptylib'), null, {timeout: 8000});
  await sleep(150);
  const d = await look(page);
  assert(d.heading === 'No music yet' && d.paste && !d.rows && !d.archHead, `${at}: not the empty screen: ${JSON.stringify(d)}`);
  assert(d.adds === 1 && d.addSeen === 1, `${at}: ${d.adds} [data-add], ${d.addSeen} visible`);
  assert(!d.search && !d.showArch && !d.hint && !d.storage && !d.storageText, `${at}: something is left on the empty Library: ${JSON.stringify(d)}`);
};
const fullNow = async (page, rows, at) => {
  await page.waitForFunction(n => document.querySelectorAll('#libList [data-open]').length === n, rows, {timeout: 10000});
  await page.waitForSelector('#libStorage [data-storage]', {timeout: 5000});
  const d = await look(page);
  assert(d.adds === 1 && d.addSeen === 1 && d.search && d.showArch && d.hint && d.storage && !d.paste && d.heading === null, `${at}: the Library is not back: ${JSON.stringify(d)}`);
};
const focusedButton = page => page.evaluate(() => { const a = document.activeElement; return !!a && a.tagName === 'BUTTON' && a.getClientRects().length > 0; });
const addByButton = async page => {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', {timeout: 5000}), page.click('[data-add]')]);
  await chooser.setFiles(PDF);
};
const deleteOnly = async page => {
  const id = await page.$eval('#libList [data-songmenu]', b => b.dataset.songmenu);
  await songAct(page, 'del', id);
  await answerDelete(page, true);
};
const run = (size, body) => async ctx => {
  const s = await ctx.session(size);
  try{ await s.goto(); await body(s.page, s, ctx); assert(!s.errors.length, 'page errors: ' + s.errors.join(' | ')); }
  finally{ await s.close(); }
};

async function sizes(ctx){
  for(const [width, height] of [[1280, 800], [412, 915], [280, 620]]){
    const phone = Math.min(width, height) < 600, at = `${width}x${height}`;
    await run({viewport: {width, height}, ...(phone ? {hasTouch: true, isMobile: true, screen: {width, height}} : {})}, async page => {
      await emptyNow(page, at);
      const d = await page.evaluate(() => ({w: document.documentElement.scrollWidth, vw: innerWidth, vh: innerHeight,
        b: [...document.querySelectorAll('.emptybtns button')].map(e => { const r = e.getBoundingClientRect(); return {l: r.left, r: r.right, t: r.top, b: r.bottom, h: r.height, font: parseFloat(getComputedStyle(e).fontSize), text: e.textContent}; })}));
      assert(d.w <= width && d.vw <= width, `${at}: the page is wider than the window: ${d.w} / ${d.vw}`);
      assert(d.b.map(b => b.text).join() === 'Add PDFs,Paste chords', `${at}: buttons ${d.b.map(b => b.text).join()}`);
      for(const b of d.b) assert(b.h >= 56 && b.font >= 20 && b.l >= 0 && b.r <= width && b.t >= 0 && b.b <= d.vh, `${at}: ${b.text}: ${JSON.stringify(b)}`);
      if(width >= 412) assert(Math.abs(d.b[0].t - d.b[1].t) <= 1, `${at}: the buttons are not side by side`);
    })(ctx);
  }
}

const roundTrip = run({viewport: {width: 1280, height: 800}}, async page => {
  await emptyNow(page, 'start');
  await addByButton(page);
  await fullNow(page, 1, 'after Add PDFs');
  await page.fill('#q', 'zzzz');                       // a left-over search, and Show archived ticked, must not reach the empty screen
  await page.fill('#q', '');
  await page.check('#showArch');
  await page.waitForSelector('#libList h2');
  await page.fill('#q', (await page.locator('#libList .t').textContent()).slice(0, 3));
  await deleteOnly(page);
  await emptyNow(page, 'after deleting the last song');
  assert(await focusedButton(page), 'after the delete the focus is not on a button');
  await page.click('#status [data-undo]');
  await fullNow(page, 1, 'after Undo');
  assert(await page.inputValue('#q') === '', 'a search from before the library was emptied is still there');
  await page.uncheck('#showArch');
  await deleteOnly(page);
  await emptyNow(page, 'deleted again');
  await addByButton(page);
  await fullNow(page, 1, 'added again');
});

const paste = run({viewport: {width: 800, height: 1280}}, async page => {
  await emptyNow(page, 'start');
  await page.click('[data-pastechords]');
  await page.locator('.modal.pastebox').waitFor();
  await page.click('.pastebox [data-x]');
  await page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 5000});
  assert(await page.evaluate(() => document.activeElement.hasAttribute('data-pastechords')), 'Cancel did not give the focus back to Paste chords');
  await page.click('[data-pastechords]');
  await page.locator('.pastebox [data-text]').fill('G              D\nToday is gonna be the day');
  await page.locator('.pastebox [data-k=song]').fill('Pasted Song');
  await page.waitForFunction(() => document.querySelectorAll('.pastebox [data-prev] canvas').length > 0, null, {timeout: 10000});
  await page.click('.pastebox [data-ok]');
  await fullNow(page, 1, 'after Paste chords');
  assert(/Pasted Song/.test(await page.locator('#libList .t').textContent()), 'the pasted song is not the one shown');
  assert(await focusedButton(page), 'after adding a pasted song the focus is not on a button');
});

const lines = run({viewport: {width: 412, height: 915}}, async page => {
  await page.evaluate(() => localStorage.setItem('ss-problems', JSON.stringify([{t: Date.now(), kind: 'save', msg: 'made up'}])));
  await page.reload();
  await page.waitForSelector('#libList .emptylib');
  await emptyNow(page, 'with a problem logged');
  assert(await page.locator('#libProblems [data-problems]').isVisible(), 'the Problem log button is gone from the empty Library');
  assert(await page.locator('#libDriveLine [data-drivestatus]').isVisible(), 'the Drive line is gone from the empty Library');
});

const archivedOnly = run({viewport: {width: 1280, height: 800}}, async page => {
  await restoreZip(page, await zipFile('arch', {songs: [{id: 'elarch', song: 'Put Away', archived: true}]}));
  await page.waitForFunction(() => /All your songs are archived/.test(document.querySelector('#libList')?.textContent || ''), null, {timeout: 8000});
  const d = await look(page);
  assert(d.adds === 1 && d.addSeen === 1 && d.search && d.showArch && d.hint && !d.paste && d.heading === 'All your songs are archived', 'only archived songs: ' + JSON.stringify(d));
  await page.check('#showArch');
  await page.waitForSelector('#libList [data-open="elarch"]');
});

const collection = run({viewport: {width: 1280, height: 800}}, async page => {
  const colls = [{id: 'elcoll', name: 'Church', created: T, updated: T}];
  await restoreZip(page, await zipFile('coll', {colls}));
  await page.click('[data-collpick="elcoll"]');
  await emptyNow(page, 'a picked collection in an empty library');
  assert(await page.locator('[data-addcollsongs]').count() === 0, 'an empty library offers Add songs to a collection');
  await restoreZip(page, await zipFile('coll2', {colls, songs: [{id: 'elsong', song: 'Elsewhere'}]}));
  await page.click('[data-collpick="elcoll"]');
  await page.waitForFunction(() => /No songs in Church yet/.test(document.querySelector('#libList').textContent), null, {timeout: 8000});
  assert(await page.locator('[data-addcollsongs]').count() === 1 && (await idbAll(page, 'songs')).elsong, 'the collection\'s own empty screen is wrong');
});

export const loops = [
  {name: 'empty library sizes: one Add PDFs, no search or bottom rows, both large buttons on screen at 1280, 412 and 280 wide', run: sizes},
  {name: 'empty library add and delete: the file chooser, everything back with no reload, the last delete empties it, focus, Undo', run: roundTrip},
  {name: 'empty library paste chords: the same box, a pasted song adds and shows', run: paste},
  {name: 'empty library lines: the Problem log and the Drive line still show', run: lines},
  {name: 'empty library archived only: today\'s screen, search and Show archived', run: archivedOnly},
  {name: 'empty library collections: no song at all wins over a picked collection\'s own text', run: collection},
];
