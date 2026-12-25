/*
 * The Undo button (Jonathan, 2026-12-02; js/undo.js). Each loop builds a library as a backup here, restores it through the real
 * Restore button, acts through the real buttons and reads the result back from STORAGE:
 *  undo 1  Setlist edits (Add break, a keyboard move, Rename) undone one tap at a time, newest first, each back to exactly the items and
 *          name it had, every write stamped newer than the one it undoes; the button reads Undo, greyed with nothing to undo, its label
 *          naming what it would undo; Delete setlist undone brings it back whole.
 *  undo 2  Delete song undone: the song record (every field but `updated`), its PDF bytes, its marks page and its places in BOTH setlists
 *          come back; Copy song undone leaves a deletion marker, no PDF and no marks for the copy, the original untouched, and is refused
 *          when the copy has marks drawn since; a PDF that cannot be read never stops Delete song (that Delete is just not undoable).
 *  undo 3  A setlist changed elsewhere after an edit (another tab): Undo writes nothing and says so, and the step goes; a restore and a
 *          reload empty the list (an Undo never reaches back past them).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {FIX, TMP, assert, sleep, sha256, idbAll, restoreZip, openSetMenu, fileHashes, JSZip} from './harness.mjs';
import {songDelete, songAct} from './songrow.mjs';
import {setDelete} from './setrow.mjs';

const T = 1700000000000;
const titleOf = s => s.song + (s.version ? ` (${s.version})` : '') + (s.artist ? ` - ${s.artist}` : '');
const SONGS = [{id: 'ua', song: 'Alpha', artist: 'One', colls: ['c1']}, {id: 'ub', song: 'Bravo', artist: 'Two'}, {id: 'uc', song: 'Charlie', artist: 'Three'}];
const SETS = [{id: 'us', name: 'Undo Gig', items: [{type: 'song', id: 'ua'}, {type: 'break', id: 'ubrk', name: 'Set break'}, {type: 'song', id: 'ub'}]},
  {id: 'us2', name: 'Other Gig', items: [{type: 'song', id: 'uc'}, {type: 'song', id: 'ua'}]}];
const INK = {'ua:1': {updated: T + 50, strokes: [{id: 'k1', t: 'pen', c: '#000000', w: .003, p: [[.1, .1], [.2, .2]], updated: T + 50}]}};

async function backup(name){
  const zip = new JSZip(), base = fs.readFileSync(path.join(FIX, 'one-page.pdf'));
  const recs = SONGS.map((x, i) => {
    const bytes = Buffer.concat([base, Buffer.from(`\n% undo ${name} ${i}\n`)]);
    zip.file(`files/${x.id}.pdf`, bytes);
    return {id: x.id, title: titleOf({version: '', ...x}), song: x.song, artist: x.artist || '', version: '', archived: false, colls: x.colls || [], pages: 1, hash: sha256(bytes), added: T + i, updated: T + i};
  });
  const sets = SETS.map((st, i) => ({colls: [], created: T + 1000 + i, updated: T + 1000 + i, ...st}));
  zip.file('library.json', JSON.stringify({app: 'setlist-stand', version: 3, saved: new Date().toISOString(), songs: recs, sets, colls: [{id: 'c1', name: 'Band', created: T, updated: T}], ink: INK}));
  const f = path.join(TMP, `undo-${name}.zip`);
  await fsp.writeFile(f, await zip.generateAsync({type: 'nodebuffer'}));
  return f;
}
async function session(ctx){
  const s = await ctx.session();
  await s.context.addInitScript(() => { try{ localStorage.setItem('ss-gig-fill', '1'); }catch(e){} });
  await s.goto();
  return s;
}
const toastText = page => page.locator('#toast').textContent();
async function waitToast(page, re, ms = 8000){
  await page.waitForFunction(src => new RegExp(src).test(document.querySelector('#toast').textContent), re.source, {timeout: ms})
    .catch(async () => { throw new Error(`toast ${re} did not show; toast is "${await toastText(page)}"`); });
}
const clearToast = page => page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
const items = async (page, id) => (await idbAll(page, 'sets'))[id].items.map(it => it.type === 'break' ? 'brk:' + it.name : it.id).join();
const undoBtn = page => page.locator('#status [data-undo]');
async function tapUndo(page){
  await clearToast(page);
  assert(await undoBtn(page).isEnabled(), 'the Undo button is greyed');
  await undoBtn(page).click();
  await waitToast(page, /Undone|Could not undo|Nothing to undo/);
  await sleep(450);                       // once(): the same button's quiet time
}
async function toSets(page){
  await page.click('#tSets');
  await page.waitForSelector('#view [data-newset], #view [data-allsets]');
  if(await page.locator('#view [data-allsets]').count()){ await page.click('#view [data-allsets]'); await page.waitForSelector('#view [data-newset]'); }
}
async function openSet(page, id){ await toSets(page); await page.click(`#view [data-set="${id}"]`); await page.waitForSelector('#view [data-addto]'); }

/* ---------- undo 1 ---------- */
async function loopSetlist(ctx){
  const s = await session(ctx);
  try{
    const {page} = s;
    await restoreZip(page, await backup('one'));
    await openSet(page, 'us');
    assert(await undoBtn(page).isDisabled(), 'Undo is not greyed right after a restore');
    const start = await items(page, 'us'), u0 = (await idbAll(page, 'sets')).us.updated;
    assert(start === 'ua,brk:Set break,ub', 'setup: ' + start);

    await page.click('#view [data-addbreak]'); await sleep(450);
    const afterBreak = await items(page, 'us');
    assert(afterBreak === start + ',brk:Break', 'Add break: ' + afterBreak);
    await page.locator('#items > li').nth(0).locator('.handle').focus();
    await page.keyboard.press('ArrowDown'); await sleep(450);
    const afterMove = await items(page, 'us');
    assert(afterMove === 'brk:Set break,ua,ub,brk:Break', 'keyboard move: ' + afterMove);
    await openSetMenu(page, 'rename');
    await page.locator('.modal input').fill('Renamed Gig'); await page.click('.modal [data-ok]'); await sleep(450);
    assert((await idbAll(page, 'sets')).us.name === 'Renamed Gig', 'rename did not save');
    const lab = await undoBtn(page).getAttribute('aria-label');
    assert(lab === 'Undo: Rename Undo Gig' && (await undoBtn(page).textContent()) === 'Undo', 'the button does not read Undo with the change as its label: ' + lab);
    /* at 360 px (a phone): the button sits in the header's slim status row, above the Library's
       first bar, on screen, no taller than 40 px (Jonathan, 2026-12-03: the rows were too big) */
    await page.setViewportSize({width: 360, height: 800});
    await page.click('#tLib'); await page.waitForSelector('#view [data-add]');
    const fit = await page.evaluate(() => { const u = document.querySelector('#status [data-undo]').getBoundingClientRect(), a = document.querySelector('#view [data-add]').getBoundingClientRect();
      return {above: u.bottom <= a.top, h: u.height, left: u.left, right: u.right, page: document.documentElement.scrollWidth}; });
    assert(fit.above && fit.h <= 40 && fit.left >= 0 && fit.right <= 360 && fit.page <= 360, 'at 360 px the Undo button is not in the slim row above the Library: ' + JSON.stringify(fit));
    await page.setViewportSize({width: 1280, height: 800});
    await openSet(page, 'us');

    /* a double tap on Undo takes back ONE change (there is no Redo) */
    await clearToast(page);
    await undoBtn(page).dblclick();
    await waitToast(page, /Undone/); await sleep(600);
    assert((await idbAll(page, 'sets')).us.name === 'Undo Gig' && await items(page, 'us') === afterMove, 'a double tap on Undo undid more than one change: ' + await items(page, 'us'));
    await page.click('#view [data-setmenu]'); await page.locator('.modal.menubox [data-item="rename"]').click();
    await page.locator('.modal input').fill('Renamed Gig'); await page.click('.modal [data-ok]'); await sleep(450);

    let prevU = (await idbAll(page, 'sets')).us.updated;
    for(const [want, name] of [[afterMove, 'Undo Gig'], [afterBreak, 'Undo Gig'], [start, 'Undo Gig']]){
      await tapUndo(page);
      const st = (await idbAll(page, 'sets')).us;
      assert(await items(page, 'us') === want && st.name === name, `after Undo: ${await items(page, 'us')} / ${st.name}, expected ${want} / ${name}`);
      assert(st.updated > prevU && st.updated > u0, 'an Undo was not stamped newer than what it undid');
      prevU = st.updated;
      assert((await page.locator('#items > li').count()) === want.split(',').length, 'the screen does not show the undone list');
    }
    assert(await undoBtn(page).isDisabled(), 'Undo is not greyed after every step was undone');

    /* Delete setlist, from the Setlists list, undone there */
    await toSets(page);
    const before = (await idbAll(page, 'sets')).us2;
    await setDelete(page, 'us2'); await sleep(450);
    assert((await idbAll(page, 'sets')).us2.deleted, 'the setlist was not deleted');
    await tapUndo(page);
    const back = (await idbAll(page, 'sets')).us2;
    assert(!back.deleted && JSON.stringify({...back, updated: 0}) === JSON.stringify({...before, updated: 0}) && back.updated > before.updated, 'Undo of Delete setlist: ' + JSON.stringify(back));
    assert(await page.locator('#view [data-set="us2"]').count() === 1, 'the setlist is not on the list again');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- undo 2 ---------- */
async function loopSong(ctx){
  const s = await session(ctx);
  try{
    const {page} = s;
    await restoreZip(page, await backup('two'));
    const songs0 = await idbAll(page, 'songs'), files0 = await fileHashes(page), ink0 = await idbAll(page, 'ink');
    await page.click('#tLib');
    await songDelete(page, 'ua'); await sleep(450);
    assert((await idbAll(page, 'songs')).ua.deleted && !(await fileHashes(page)).ua && !(await idbAll(page, 'ink'))['ua:1'], 'the song was not deleted');
    assert(await items(page, 'us') === 'brk:Set break,ub' && await items(page, 'us2') === 'uc', 'the setlists did not lose the song');
    await tapUndo(page);
    const song = (await idbAll(page, 'songs')).ua;
    assert(JSON.stringify({...song, updated: 0}) === JSON.stringify({...songs0.ua, updated: 0}) && song.updated > songs0.ua.updated, 'the song did not come back as it was: ' + JSON.stringify(song));
    assert((await fileHashes(page)).ua === files0.ua, 'the PDF did not come back byte for byte');
    const page1 = (await idbAll(page, 'ink'))['ua:1'];
    assert(page1 && JSON.stringify(page1.strokes) === JSON.stringify(ink0['ua:1'].strokes), 'the marks did not come back: ' + JSON.stringify(page1));
    assert(await items(page, 'us') === 'ua,brk:Set break,ub' && await items(page, 'us2') === 'uc,ua', 'the setlist places did not come back');
    assert(await page.locator('#libList [data-songmenu="ua"]').count() === 1, 'the song is not in the Library again');

    /* Copy song, undone: the copy is a deletion marker with no PDF and no marks; the original is as it was */
    await songAct(page, 'copy', 'ub');
    await page.locator('.modal input').fill('Band B'); await page.click('.modal [data-ok]');
    await waitToast(page, /Copied/); await sleep(450);
    const copyId = Object.values(await idbAll(page, 'songs')).find(x => x.version === 'Band B').id;
    /* marks drawn on the copy since: the Undo refuses and changes nothing (the copy is deleted from the Library, with two taps) */
    await page.evaluate(async id => { const S = await import(new URL('js/store.js', location.href).href); await S.putInk(id, 1, [{id: 'n1', t: 'pen', c: '#ff0000', w: .003, p: [[.3, .3], [.4, .4]], updated: Date.now()}]); }, copyId);
    const held = JSON.stringify(await idbAll(page, 'songs'));
    await tapUndo(page);
    assert(/the copy has new marks/.test(await toastText(page)) && JSON.stringify(await idbAll(page, 'songs')) === held && (await idbAll(page, 'ink'))[copyId + ':1'], 'Undo of Copy threw away marks drawn on the copy: ' + await toastText(page));
    assert(await undoBtn(page).isDisabled(), 'the refused Copy step is still offered');
    /* again, with no new marks: the copy goes */
    await songAct(page, 'copy', 'ub');
    await page.locator('.modal input').fill('Band C'); await page.click('.modal [data-ok]');
    await waitToast(page, /Copied/); await sleep(450);
    const copy2 = Object.values(await idbAll(page, 'songs')).find(x => x.version === 'Band C').id;
    await tapUndo(page);
    const after = await idbAll(page, 'songs'), fh = await fileHashes(page);
    assert(after[copy2].deleted && !fh[copy2] && !(await idbAll(page, 'ink'))[copy2 + ':1'], 'the copy is still there: ' + JSON.stringify(after[copy2]));
    assert(JSON.stringify(after.ub) === JSON.stringify(songs0.ub) && fh.ub === files0.ub, 'the original changed');
    /* a stored PDF that cannot be read never stops Delete: the song goes, and that Delete is simply not undoable */
    await page.evaluate(() => { const ab = Blob.prototype.arrayBuffer; window.__ab = ab; Blob.prototype.arrayBuffer = function(){ return Promise.reject(new DOMException('unreadable (test)', 'NotReadableError')); }; });
    await songDelete(page, 'uc'); await sleep(450);
    await page.evaluate(() => { Blob.prototype.arrayBuffer = window.__ab; });
    assert((await idbAll(page, 'songs')).uc.deleted, 'an unreadable PDF stopped Delete song');
    assert(await undoBtn(page).isDisabled(), 'a Delete that cannot be undone left an older step on top');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- undo 3 ---------- */
async function loopStale(ctx){
  const s = await session(ctx);
  try{
    const {page} = s;
    const f = await backup('three');
    await restoreZip(page, f);
    await openSet(page, 'us');
    await page.click('#view [data-addbreak]'); await sleep(450);
    /* another tab changes the same setlist */
    await page.evaluate(async () => {
      const S = await import(new URL('js/store.js', location.href).href);
      const st = await S.get('sets', 'us'); await S.saveSet({...st, name: 'Changed Elsewhere'});
    });
    const was = JSON.stringify((await idbAll(page, 'sets')).us);
    await tapUndo(page);
    assert(/Could not undo .*changed again since/.test(await toastText(page)), 'no plain refusal: ' + await toastText(page));
    assert(JSON.stringify((await idbAll(page, 'sets')).us) === was, 'a refused Undo changed the setlist');
    assert(await undoBtn(page).isDisabled(), 'the refused step is still offered');

    /* an edit that is not on the list (Crop, here written as js/crop.js does) empties it: Undo never jumps over it */
    await page.click('#view [data-addbreak]'); await sleep(450);
    await page.evaluate(async () => { const U = await import(new URL('js/undo.js', location.href).href), S = await import(new URL('js/store.js', location.href).href); const s = await S.get('songs', 'ua'); await S.saveSong({...s, crop: {all: {x: 0, y: 0, w: .5, h: .5}, pages: {}}}); U.clearUndo(); const u = await import(new URL('js/util.js', location.href).href); u.hooks.render(); });
    assert(await undoBtn(page).isDisabled(), 'Undo still offered after an edit that is not on the list');
    /* a reload empties the list */
    await page.click('#view [data-addbreak]'); await sleep(450);
    assert(await undoBtn(page).isEnabled(), 'setup: Undo greyed after Add break');
    await page.reload(); await page.waitForSelector('#view');
    await openSet(page, 'us');
    assert(await undoBtn(page).isDisabled(), 'Undo survived a reload');
    /* a restore empties the list */
    await page.click('#view [data-addbreak]'); await sleep(450);
    await restoreZip(page, f);
    await openSet(page, 'us');
    assert(await undoBtn(page).isDisabled(), 'Undo survived a restore');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

export const loops = [
  {name: 'undo 1: setlist edits undone one tap at a time, newest first, stamped newer; the button is labelled with the step and greys when empty; Delete setlist undone', run: loopSetlist},
  {name: 'undo 2: Delete song undone brings back the record, PDF bytes, marks and both setlist places; Copy song undone leaves only a marker', run: loopSong},
  {name: 'undo 3: a setlist changed elsewhere refuses the Undo plainly and writes nothing; a reload and a restore empty the Undo list', run: loopStale},
];
