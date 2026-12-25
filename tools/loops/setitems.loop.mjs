/*
 * The open setlist's rows (Jonathan, 2026-12-25; js/setlists.js): one ⋯ button per row (Move to top, Move to bottom, Remove), no tag on a
 * break just called "Break", no message on the last page of a set that ends on a break, and the Undo button that always reads "Undo".
 * Each loop builds a library as a backup here, restores it through the real Restore button, acts through the real buttons and reads the
 * result back from STORAGE and the SCREEN:
 *  set rows 1  Move to top and Move to bottom for a song, a break and a placeholder (six moves): the stored items equal an order written
 *              by hand, ONE write to `sets`, stamped newer, the toast and the focus on the moved row's ⋯; Undo gives back exactly the old
 *              items. Off states on the first, last and only row. The same song twice: the tapped one moves.
 *  set rows 2  The menu's Remove for each kind and its toast Undo; a setlist changed under the open menu: nothing is written, and it says so.
 *  set rows 3  Tags; and the viewer at the end of a set.
 *  set rows 4  The Undo button's size and place with and without something to undo (tablet, both ways up), dim when disabled, hidden on a
 *              phone with nothing to undo.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {FIX, TMP, assert, sleep, sha256, idbAll, restoreZip, JSZip} from './harness.mjs';
import {openItemMenu, itemAct} from './itemrow.mjs';

const T = 1700000000000;
const titleOf = s => s.song + (s.artist ? ` - ${s.artist}` : '');
const SONGS = [{id: 'ra', song: 'Alpha', artist: 'One'}, {id: 'rb', song: 'Bravo', artist: 'Two'}, {id: 'rc', song: 'Charlie', artist: 'Three'}, {id: 'rz', song: 'Zulu', artist: 'Gone', archived: true}];
const A = {type: 'song', id: 'ra'}, B = {type: 'song', id: 'rb'}, C = {type: 'song', id: 'rc'};
const BRK = {type: 'break', id: 'rbrk', name: 'Set break'}, PH = {type: 'break', id: 'rph', name: 'Wagon Song', placeholder: true};

async function backup(name, sets){
  const zip = new JSZip(), base = fs.readFileSync(path.join(FIX, 'one-page.pdf'));
  const recs = SONGS.map((x, i) => {
    const bytes = Buffer.concat([base, Buffer.from(`\n% set rows ${name} ${i}\n`)]);
    zip.file(`files/${x.id}.pdf`, bytes);
    return {id: x.id, title: titleOf(x), song: x.song, artist: x.artist, version: '', archived: !!x.archived, colls: [], pages: 1, hash: sha256(bytes), added: T + i, updated: T + i};
  });
  zip.file('library.json', JSON.stringify({app: 'setlist-stand', version: 3, saved: new Date().toISOString(), songs: recs, colls: [], ink: {},
    sets: sets.map((st, i) => ({colls: [], created: T + 1000 + i, updated: T + 1000 + i, ...st}))}));
  const f = path.join(TMP, `setrows-${name}.zip`);
  await fsp.writeFile(f, await zip.generateAsync({type: 'nodebuffer'}));
  return f;
}
/* A session that counts the writes to `sets` (window.__puts). */
async function session(ctx, opts = {}){
  const s = await ctx.session(opts);
  await s.context.addInitScript(() => {
    try{ localStorage.setItem('ss-gig-fill', '1'); }catch(e){}
    window.__puts = 0;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(...a){ if(this.name === 'sets') window.__puts++; return put.apply(this, a); };
  });
  await s.goto();
  return s;
}
const clearToast = page => page.evaluate(() => { const t = document.querySelector('#toast'); t.textContent = ''; t.classList.remove('on'); });
const toastText = page => page.locator('#toast').textContent();
async function waitToast(page, re, ms = 8000){
  await page.waitForFunction(src => new RegExp(src).test(document.querySelector('#toast').textContent), re.source, {timeout: ms})
    .catch(async () => { throw new Error(`toast ${re} did not show; toast is "${await toastText(page)}"`); });
}
const noModal = page => page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 8000});
const setRec = async (page, id) => (await idbAll(page, 'sets'))[id];
const puts = page => page.evaluate(() => window.__puts);
const same = (a, b, what) => assert(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
/* the focused row menu button's place, or null */
const focused = page => page.evaluate(() => document.activeElement && document.activeElement.dataset.itemmenu !== undefined ? +document.activeElement.dataset.itemmenu : null);
const rows = page => page.locator('#items > li');
async function toSets(page){
  await page.click('#tSets');
  await page.waitForSelector('#view [data-newset], #view [data-allsets]');
  if(await page.locator('#view [data-allsets]').count()){ await page.click('#view [data-allsets]'); await page.waitForSelector('#view [data-newset]'); }
}
async function openSet(page, id){ await toSets(page); await page.click(`#view [data-set="${id}"]`); await page.waitForSelector('#view [data-addto]'); }
const undoBtn = page => page.locator('#status [data-undo]');
async function tapUndo(page){
  await clearToast(page);
  await undoBtn(page).click();
  await waitToast(page, /Undone/);
  await sleep(450);
}
/* which of the three items of the menu are off, then closes it */
async function offStates(page, i){
  const box = await openItemMenu(page, i);
  const off = [];
  for(const act of ['top', 'bottom', 'rm']) off.push(await box.locator(`[data-item="${act}"]`).isDisabled());
  await box.locator('[data-x]').click(); await noModal(page);
  return off.join();
}

/* ---------- set rows 1 ---------- */
async function loopMoves(ctx){
  const start = [A, BRK, PH, B, C];
  const s = await session(ctx);
  try{
    const {page} = s;
    await restoreZip(page, await backup('moves', [{id: 'main', name: 'Row Gig', items: start}, {id: 'one', name: 'Only', items: [A]}, {id: 'two', name: 'Twice', items: [A, B, A, C]}]));
    await openSet(page, 'main');
    assert(await rows(page).locator('.rowmore').count() === 5 && !(await page.locator('#view [data-rm]').count()), 'not one ⋯ button per row, or a Remove button is left');
    same(await rows(page).locator('.rowmore').evaluateAll(l => l.map(b => b.getAttribute('aria-label'))),
      ['Actions for Alpha - One', 'Actions for Set break', 'Actions for Wagon Song', 'Actions for Bravo - Two', 'Actions for Charlie - Three'], 'the ⋯ labels');

    const brkName = 'the break “Set break”', phName = 'the placeholder “Wagon Song”', songName = 'Bravo - Two';
    for(const [act, from, to, name, want] of [
      ['top', 1, 0, brkName, [BRK, A, PH, B, C]], ['bottom', 1, 4, brkName, [A, PH, B, C, BRK]],
      ['top', 2, 0, phName, [PH, A, BRK, B, C]], ['bottom', 2, 4, phName, [A, BRK, B, C, PH]],
      ['top', 3, 0, songName, [B, A, BRK, PH, C]], ['bottom', 3, 4, songName, [A, BRK, PH, C, B]],
    ]){
      const what = `Move row ${from + 1} to the ${act}`, before = await setRec(page, 'main'), n = await puts(page);
      await clearToast(page);
      await itemAct(page, act, from);
      await waitToast(page, /^Moved /);
      await sleep(450);
      const after = await setRec(page, 'main');
      same(after.items, want, what);
      assert(await puts(page) === n + 1, `${what}: ${await puts(page) - n} writes to sets`);
      assert(after.updated > before.updated, what + ': updated did not move');
      assert(await toastText(page) === `Moved ${name} to the ${act}.`, `${what}: toast "${await toastText(page)}"`);
      assert(await focused(page) === to, `${what}: focus is on row menu ${await focused(page)}, expected ${to}`);
      assert(await undoBtn(page).getAttribute('aria-label') === `Undo: Move ${name} to the ${act} of Row Gig`, `${what}: Undo is named ${await undoBtn(page).getAttribute('aria-label')}`);
      await tapUndo(page);
      same((await setRec(page, 'main')).items, start, what + ', then Undo');
    }
    assert(await offStates(page, 0) === 'true,false,false', 'first row: ' + await offStates(page, 0));
    assert(await offStates(page, 4) === 'false,true,false', 'last row: ' + await offStates(page, 4));
    assert(await offStates(page, 2) === 'false,false,false', 'middle row: ' + await offStates(page, 2));
    await openSet(page, 'one');
    assert(await offStates(page, 0) === 'true,true,false', 'the only row: ' + await offStates(page, 0));

    /* the same song twice: the tapped one moves */
    await openSet(page, 'two');
    await clearToast(page);
    await itemAct(page, 'bottom', 2); await waitToast(page, /^Moved /); await sleep(450);
    same((await setRec(page, 'two')).items, [A, B, C, A], 'the second Alpha to the bottom');
    await itemAct(page, 'top', 3); await sleep(900);
    same((await setRec(page, 'two')).items, [A, A, B, C], 'that Alpha to the top');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- set rows 2 ---------- */
async function loopRemove(ctx){
  const start = [A, BRK, PH, B];
  const s = await session(ctx);
  try{
    const {page} = s;
    await restoreZip(page, await backup('remove', [{id: 'main', name: 'Row Gig', items: start}]));
    await openSet(page, 'main');
    for(const [k, name, want, at] of [[0, 'Alpha - One', [BRK, PH, B], 0], [1, 'the break “Set break”', [A, PH, B], 1], [2, 'the placeholder “Wagon Song”', [A, BRK, B], 2], [3, 'Bravo - Two', [A, BRK, PH], 2]]){
      await clearToast(page);
      await itemAct(page, 'rm', k);
      await waitToast(page, /^Removed /);
      assert(/^Removed .*\.\s*Undo$/.test(await toastText(page)) && (await toastText(page)).includes(name), `Remove row ${k + 1}: toast "${await toastText(page)}"`);
      same((await setRec(page, 'main')).items, want, `Remove row ${k + 1}`);
      assert(await focused(page) === at, `Remove row ${k + 1}: focus is on row menu ${await focused(page)}, expected ${at}`);
      await page.locator('#toast .toastact').click();
      await page.waitForFunction(() => document.querySelectorAll('#items > li').length === 4, null, {timeout: 5000});
      await sleep(450);
      same((await setRec(page, 'main')).items, start, `Remove row ${k + 1}, then Undo`);
    }

    /* the setlist changes under the open menu (another tab): the tap writes nothing and says so */
    for(const act of ['bottom', 'rm']){
      await openSet(page, 'main');
      const box = await openItemMenu(page, 0);
      const changed = [B, A, BRK, PH];
      await page.evaluate(async items => { const S = await import(new URL('js/store.js', location.href).href); const st = await S.get('sets', 'main'); await S.saveSet({...st, items}); await S.load(); }, changed);
      const held = await setRec(page, 'main'), n = await puts(page);
      await clearToast(page);
      await box.locator(`[data-item="${act}"]`).click();
      await waitToast(page, /changed while the menu was open\. Nothing was changed\./);
      await sleep(450);
      same(await setRec(page, 'main'), held, `${act} on a changed setlist`);
      assert(await puts(page) === n, `${act} on a changed setlist wrote to sets`);
      await page.evaluate(async items => { const S = await import(new URL('js/store.js', location.href).href), U = await import(new URL('js/util.js', location.href).href); const st = await S.get('sets', 'main'); await S.saveSet({...st, items}); await S.load(); U.hooks.render(); }, start);
    }
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- set rows 3 ---------- */
async function loopTagsAndEnd(ctx){
  const brk = (id, name, extra = {}) => ({type: 'break', id, name, ...extra});
  const s = await session(ctx);
  try{
    const {page} = s;
    await restoreZip(page, await backup('tags', [
      {id: 'tags', name: 'Tags', items: [brk('t1', 'Break'), brk('t2', 'break'), brk('t3', ' BREAK '), brk('t4', 'Set 2'), brk('t5', 'Break', {placeholder: true}), {type: 'song', id: 'rz'}]},
      {id: 'endb', name: 'Ends on a break', items: [A, brk('e1', 'Good night')]},
      {id: 'ends', name: 'Ends on a song', items: [brk('e2', 'Intro'), A]}]));
    await openSet(page, 'tags');
    same(await rows(page).evaluateAll(l => l.map(li => li.querySelector('.tag')?.textContent ?? null)), [null, null, null, 'Break', 'Placeholder', 'Archived'], 'the row tags');

    const next = async () => { await page.keyboard.press('ArrowRight'); await sleep(600); };
    for(const id of ['endb', 'ends']){
      await openSet(page, id);
      await page.click(`#view [data-play="${id}"]`);
      await page.locator('#stage .sheet, #stage .breakpage').first().waitFor();
      await sleep(400);
      await next();
      const last = id === 'endb' ? '#stage .breakpage' : '#stage .sheet';
      await page.locator(last).waitFor();
      await clearToast(page);
      await next();
      assert(await page.locator(last).count() === 1, id + ': a further Next left the last page');
      if(id === 'endb'){
        assert(await toastText(page) === '' && !(await page.locator('#toast.on').count()), `a set ending on a break shows "${await toastText(page)}"`);
        assert(/End of set/.test(await page.locator('#stage .breakpage').textContent()), 'the last break page does not say End of set');
      } else assert(await toastText(page) === 'End of set', `a set ending on a song: toast "${await toastText(page)}"`);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#viewer.on'), null, {timeout: 5000});
    }
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- set rows 4 ---------- */
async function loopUndoButton(ctx){
  const s = await session(ctx);
  try{
    const {page} = s;
    await restoreZip(page, await backup('undo', [{id: 'main', name: 'A setlist with a very long name that would not fit on the button', items: [A, BRK]}]));
    const boxes = () => page.evaluate(() => Object.fromEntries([['undo', '#status [data-undo]'], ['tabs', '.tabs'], ['menu', '#menuBtn'], ['title', '.top h1'], ['top', '.top'], ['view', '#view']]
      .map(([k, sel]) => { const r = document.querySelector(sel).getBoundingClientRect(); return [k, [r.left, r.top, r.width, k === 'view' ? 0 : r.height].map(Math.round)]; })));
    const look = () => undoBtn(page).evaluate(b => ({text: b.textContent, disabled: b.disabled, opacity: +getComputedStyle(b).opacity}));
    /* a fresh start (nothing to undo), then one edit counted as backed up, so the reminder never moves things */
    const measure = async () => {
      await page.reload(); await page.waitForSelector('#libList, #view');
      await page.evaluate(() => { localStorage.setItem('ss-last-backup', String(Date.now() + 60000)); dispatchEvent(new Event('ss-changed')); });
      await openSet(page, 'main');
      const off = {box: await boxes(), look: await look()};
      await page.click('#view [data-addbreak]'); await sleep(450);
      await page.evaluate(() => { localStorage.setItem('ss-last-backup', String(Date.now() + 60000)); dispatchEvent(new Event('ss-changed')); });
      assert(!(await page.locator('#status .nudge').count()), 'setup: the backup reminder is showing');
      return {off, on: {box: await boxes(), look: await look()}};
    };
    for(const [w, h] of [[1280, 800], [800, 1280]]){
      await page.setViewportSize({width: w, height: h});
      const {off, on} = await measure();
      same(on.box, off.box, `${w}x${h}: the header with something to undo`);
      assert(off.look.disabled && off.look.opacity < .6 && off.look.text === 'Undo', `${w}x${h}: with nothing to undo: ${JSON.stringify(off.look)}`);
      assert(!on.look.disabled && on.look.opacity === 1 && on.look.text === 'Undo', `${w}x${h}: with something to undo: ${JSON.stringify(on.look)}`);
    }
    await page.setViewportSize({width: 412, height: 915});
    await page.reload(); await page.waitForSelector('#libList, #view');
    await page.evaluate(() => { localStorage.setItem('ss-last-backup', String(Date.now() + 60000)); dispatchEvent(new Event('ss-changed')); });
    await openSet(page, 'main');
    assert(!(await undoBtn(page).isVisible()), 'a phone shows Undo with nothing to undo');
    await page.click('#view [data-addbreak]'); await sleep(450);
    assert(await undoBtn(page).isVisible(), 'a phone does not show Undo after a change');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

export const loops = [
  {name: 'set rows 1: Move to top and Move to bottom from the ⋯ menu, one write each, focus and toast, undone exactly', run: loopMoves},
  {name: 'set rows 2: Remove from the ⋯ menu and its Undo; a setlist changed under the open menu is left alone', run: loopRemove},
  {name: 'set rows 3: a break called "Break" has no tag; a set that ends on a break shows no message there', run: loopTagsAndEnd},
  {name: 'set rows 4: the Undo button keeps its size and place, dim when empty, hidden on a phone', run: loopUndoButton},
];
