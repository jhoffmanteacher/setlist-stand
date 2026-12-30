/*
 * A setlist can arrive without one of its songs (a sync that brought the setlist and not the PDF). The row keeps its place: it is
 * shown, and every edit of the setlist saves it where it was (js/store.js setRows); only playing, printing, sharing and counting
 * leave it out. Before, the row was hidden and the next edit of the setlist saved the hidden list, so the row was gone for good,
 * and after a sync gone on the other tablet too.
 *  missingrow 1  the row on screen; every edit through the real screen keeps it, read back from STORAGE; Undo; Play and Print.
 *  missingrow 2  Remove takes it off on purpose; a setlist of only missing songs; a song DELETED here is not shown and its row
 *                goes at the next edit, as before; a song record that cannot be read counts as not here, not as deleted.
 *  missingrow 3  the ready check says how many songs are not here, never just "All N charts are ready."
 *  missingrow 4  two tablets and the Drive stand-in: a sync brings a setlist without one song, the setlist is edited there, the
 *                next sync fills the row in, and the other tablet still has the song.
 *  missingrow 5  a song deleted elsewhere BEFORE this tablet ever had it: the sync that finds a row naming it brings the deletion,
 *                the row goes, nothing is asked or counted and the setlist is not written.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {FIX, TMP, JSZip, assert, sleep, sha256, idbAll, restoreZip} from './harness.mjs';
import {openItemMenu, itemAct} from './itemrow.mjs';
import {songAct, songDelete} from './songrow.mjs';
import {openTablet, syncTap, readDrive} from './sync-two.mjs';

const T = 1700000000000;
const AWAY = 'Song not on this tablet yet';
const SONGS = [['ma', 'Alpha', 'one-page.pdf', 1], ['mb', 'Bravo', 'two-page.pdf', 2], ['mc', 'Charlie', 'three-page.pdf', 3]];
const titles = {ma: 'Alpha', mb: 'Bravo', mc: 'Charlie'};
const S = id => ({type: 'song', id});
const M = S('mnothere'), BRK = {type: 'break', id: 'mbrk', name: 'Set break'}, PH = {type: 'break', id: 'mph', name: 'Wagon Song', placeholder: true};
const set = (id, name, items, i = 0) => ({id, name, items, colls: [], created: T + 1000 - i, updated: T + 1000});
const same = (a, b, what) => assert(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);

/* Three songs and one deletion marker (mgone), restored through the real Restore button; then the setlists are written straight
   into storage, as a sync leaves them (one names a song this tablet does not have). */
async function library(ctx, name, sets, opts = {}){
  const s = await ctx.session(opts), {page} = s;
  await s.context.addInitScript(() => { try{ localStorage.setItem('ss-gig-fill', '1'); }catch(e){} });
  await s.goto();
  const zip = new JSZip();
  const songs = SONGS.map(([id, song, file, pages]) => {
    const bytes = fs.readFileSync(path.join(FIX, file));
    zip.file(`files/${id}.pdf`, bytes);
    return {id, title: song, song, artist: '', version: '', archived: false, colls: [], pages, hash: sha256(bytes), added: T, updated: T};
  });
  zip.file('library.json', JSON.stringify({app: 'setlist-stand', version: 3, saved: new Date().toISOString(), songs: [...songs, {id: 'mgone', deleted: true, updated: T}], sets: [], colls: [], ink: {}}));
  const f = path.join(TMP, `missingrow-${name}.zip`);
  await fsp.writeFile(f, await zip.generateAsync({type: 'nodebuffer'}));
  await restoreZip(page, f);
  await put(page, sets.map(x => ['sets', x.id, x]));
  await page.reload(); await page.waitForSelector('#libList [data-open]');
  return s;
}
const put = (page, rows) => page.evaluate(rows => new Promise((res, rej) => {
  const r = indexedDB.open('setlist-stand');
  r.onerror = () => rej(r.error);
  r.onsuccess = () => {
    const d = r.result, t = d.transaction([...new Set(rows.map(x => x[0]))], 'readwrite');
    for(const [st, k, v] of rows) t.objectStore(st).put(v, k);
    t.oncomplete = () => { d.close(); res(); }; t.onerror = () => rej(t.error);
  };
}), rows);

const toastText = page => page.locator('#toast').textContent();
const clearToast = page => page.evaluate(() => { const t = document.querySelector('#toast'); t.textContent = ''; t.classList.remove('on'); });
async function waitToast(page, re){
  await page.waitForFunction(src => new RegExp(src).test(document.querySelector('#toast').textContent), re.source, {timeout: 8000})
    .catch(async () => { throw new Error(`toast ${re} did not show; toast is "${await toastText(page)}"`); });
}
const noModal = page => page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 8000});
const items = async (page, id) => (await idbAll(page, 'sets'))[id].items;
/* Waits for the stored items of a setlist to be `want` (the write is asynchronous), and says what they are when they never are. */
async function stored(page, id, want, what){
  const end = Date.now() + 6000;
  let got;
  do{ got = await items(page, id); if(JSON.stringify(got) === JSON.stringify(want)) return; await sleep(80); }while(Date.now() < end);
  same(got, want, what);
}
async function toSets(page){
  await page.click('#tSets');
  await page.waitForSelector('#view [data-newset], #view [data-allsets]');
  if(await page.locator('#view [data-allsets]').count()){ await page.click('#view [data-allsets]'); await page.waitForSelector('#view [data-newset]'); }
}
async function openSet(page, id){ await toSets(page); await page.click(`#view [data-set="${id}"]`); await page.waitForSelector('#view [data-addto]'); }
/* The rows of the open setlist as the screen has them: number, title, tag, second line. */
const screen = page => page.evaluate(() => [...document.querySelectorAll('#items > li')].map(li => {
  const t = li.querySelector('.main .t'), tag = t.querySelector('.tag');
  return [li.querySelector('.num').textContent, [...t.childNodes].filter(n => n !== tag).map(n => n.textContent).join(''), tag ? tag.textContent : '', li.querySelector('.main .s').textContent];
}));
const shown = (list, hint = 'It keeps its place.') => { let k = 0; return list.map(it => it.type === 'break'
  ? (it.placeholder ? ['', it.name, 'Placeholder', 'Not in your Library. Tap to choose the song'] : ['', it.name, it.name === 'Break' ? '' : 'Break', 'Tap to rename'])
  : titles[it.id] ? [String(++k), titles[it.id], '', `${SONGS.find(x => x[0] === it.id)[3]} page${it.id === 'ma' ? '' : 's'}`] : ['', AWAY, 'Not here yet', hint]); };
async function onScreen(page, want, what){
  const end = Date.now() + 6000;
  let got;
  do{ got = await screen(page); if(JSON.stringify(got) === JSON.stringify(shown(want))) return; await sleep(80); }while(Date.now() < end);
  same(got, shown(want), what + ': the rows on screen');
}
/* one edit: storage holds exactly `want`, and the screen shows it */
async function edited(page, want, what, id = 'row'){ await stored(page, id, want, what); await onScreen(page, want, what); await sleep(450); }
async function tapUndo(page){
  await clearToast(page);
  await page.locator('#status [data-undo]').click();
  await waitToast(page, /Undone/);
  await sleep(450);
}
/* The place of the handle of row `from` dragged onto row `to`, with the mouse. */
async function drag(page, from, to){
  const box = async i => page.locator(`#items > li:nth-child(${i + 1})`).boundingBox();
  const h = await page.locator(`#items > li:nth-child(${from + 1}) .handle`).boundingBox(), a = await box(from), b = await box(to);
  const x = h.x + h.width / 2, y = h.y + h.height / 2, dy = (b.y + b.height / 2) - (a.y + a.height / 2) + (to > from ? 6 : -6);
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x, y + dy, {steps: 8}); await page.mouse.up();
}
const menu = async (page, id) => { await page.click('#view [data-setmenu]'); await page.click(`.modal.menubox [data-item="${id}"]`); };
const viewerAt = (page, title) => page.waitForFunction(t => document.querySelector('#viewer').classList.contains('on') && document.querySelector('#vTitle').textContent === t, title, {timeout: 8000})
  .catch(async () => { throw new Error(`the viewer should show "${title}"; it shows "${await page.locator('#vTitle').textContent()}" (open: ${await page.locator('#viewer.on').count()})`); });
const closeViewer = async page => { await page.click('#vBack'); await page.waitForSelector('#view [data-addto]'); await sleep(300); };

/* ---------- 1: every edit keeps the row ---------- */
async function loopEdits(ctx){
  const start = [S('ma'), M, S('mb'), BRK, PH];
  const s = await library(ctx, 'edits', [set('row', 'Row Gig', start), set('only', 'Only away', [M], 1)]), {page} = s;
  try{
    await toSets(page);
    const line = id => page.locator(`#view [data-set="${id}"] .s`).textContent();
    same(await line('row'), '2 songs · 1 not here yet', 'the Setlists list, one song not here');
    same(await line('only'), '0 songs · 1 not here yet', 'the Setlists list, the only song not here');
    assert(await page.locator('#view [data-play="only"]').isDisabled(), 'Play is offered for a setlist with no song here');
    await openSet(page, 'row');
    await onScreen(page, start, 'as opened');
    await clearToast(page);
    await page.click('#items > li:nth-child(2) .main');
    await waitToast(page, /^Song not on this tablet yet\. It keeps its place\.$/);
    assert(!(await page.locator('#viewer.on').count()) && !(await page.locator('.modal').count()), 'tapping the row that is not here opened something');

    /* Play starts at the tapped song although a row before it is not played */
    await page.click('#items > li:nth-child(3) .main');
    await viewerAt(page, 'Bravo');
    await page.keyboard.press('ArrowLeft');
    await viewerAt(page, 'Alpha');
    await closeViewer(page);
    await page.click('#view [data-play="row"]');
    await viewerAt(page, 'Alpha');
    await closeViewer(page);
    await menu(page, 'print');
    await page.waitForSelector('#pInk');
    assert(/with all 2 songs/.test(await page.locator('.modal .hint').textContent()), 'Download PDF counts the song that is not here: ' + await page.locator('.modal .hint').textContent());
    await page.click('.modal [data-x]'); await noModal(page);
    same(await items(page, 'row'), start, 'playing and the print box changed the setlist');

    /* add a song */
    await page.click('#view [data-addto]');
    await page.check('.modal .pick input[value="mc"]');
    await page.click('.modal [data-ok]');
    let now = [...start, S('mc')];
    await edited(page, now, 'Add songs');
    /* add a break */
    await page.click('#view [data-addbreak]');
    await page.waitForFunction(() => document.querySelectorAll('#items > li').length === 7, null, {timeout: 6000});
    const added = (await items(page, 'row'))[6];
    assert(added.type === 'break' && added.name === 'Break', 'Add break stored ' + JSON.stringify(added));
    now = [...now, added];
    await edited(page, now, 'Add break');
    await tapUndo(page);
    await edited(page, now.slice(0, 6), 'Undo of Add break');
    now = now.slice(0, 6);

    /* move by the menu: a song past the missing row, then the missing row itself */
    await itemAct(page, 'top', 2);
    now = [S('mb'), S('ma'), M, BRK, PH, S('mc')];
    await edited(page, now, 'Bravo to the top');
    await tapUndo(page);
    await edited(page, [...start, S('mc')], 'Undo of the move gives back exactly the old items');
    now = [...start, S('mc')];
    const box = await openItemMenu(page, 1);
    assert(/Take this row off the setlist/.test(await box.locator('[data-item="rm"]').textContent()), 'Remove for the row that is not here says: ' + await box.locator('[data-item="rm"]').textContent());
    await itemAct(page, 'bottom', 1);
    now = [S('ma'), S('mb'), BRK, PH, S('mc'), M];
    await edited(page, now, 'the missing row to the bottom');
    await noModal(page);
    /* drag, over the missing row and of it */
    await drag(page, 5, 0);
    now = [M, S('ma'), S('mb'), BRK, PH, S('mc')];
    await edited(page, now, 'the missing row dragged to the top');
    await drag(page, 2, 0);
    now = [S('mb'), M, S('ma'), BRK, PH, S('mc')];
    await edited(page, now, 'Bravo dragged over the missing row');
    /* keyboard */
    await page.focus('#items > li:nth-child(2) .handle');
    await page.keyboard.press('ArrowUp');
    now = [M, S('mb'), S('ma'), BRK, PH, S('mc')];
    await edited(page, now, 'ArrowUp on the missing row');
    await page.focus('#items > li:nth-child(2) .handle');
    await page.keyboard.press('ArrowUp');
    now = [S('mb'), M, S('ma'), BRK, PH, S('mc')];
    await edited(page, now, 'ArrowUp over the missing row');
    /* rename the break */
    await page.click('#items > li:nth-child(4) .main');
    await page.fill('.modal input', 'Interval'); await page.click('.modal [data-ok]');
    now = [S('mb'), M, S('ma'), {...BRK, name: 'Interval'}, PH, S('mc')];
    await edited(page, now, 'Rename break');
    /* Remove of another row */
    await itemAct(page, 'rm', 5);
    now = now.slice(0, 5);
    await edited(page, now, 'Remove Charlie');
    /* swap the placeholder for a song */
    await page.click('#items > li:nth-child(5) .main');
    await page.fill('.modal .pickq', '');
    await page.check('.modal .pick input[value="mc"]');
    await page.click('.modal [data-ok]');
    now = [...now.slice(0, 4), S('mc')];
    await edited(page, now, 'Choose the song for the placeholder');

    /* Duplicate keeps it */
    await menu(page, 'dup');
    await page.waitForFunction(() => document.querySelector('#view h2') && document.querySelector('#view h2').textContent === 'Row Gig copy', null, {timeout: 6000});
    const copy = Object.values(await idbAll(page, 'sets')).find(x => x.name === 'Row Gig copy');
    same(copy.items.map(it => it.type === 'break' ? it.name : it.id), now.map(it => it.type === 'break' ? it.name : it.id), 'the copy of the setlist');

    /* Add to setlist from a song's menu */
    await page.click('#tLib');
    await songAct(page, 'addset', 'mb');
    const choice = page.locator('.modal.addtoset [data-addset="row"]');
    assert(/3 songs · 1 not here yet/.test(await choice.textContent()), 'Add to setlist says: ' + await choice.textContent());
    await sleep(500);
    await choice.click();
    now = [...now, S('mb')];
    await stored(page, 'row', now, 'Add to setlist from the song menu');

    /* gig date, rename */
    await openSet(page, 'row');
    await onScreen(page, now, 'after Add to setlist');
    await sleep(450);
    await menu(page, 'gig');
    await page.fill('.modal [data-gig]', '2027-03-05'); await page.click('.modal [data-ok]');
    await page.waitForSelector('#view .gigline');
    await edited(page, now, 'Gig date');
    await menu(page, 'rename');
    await page.fill('.modal input', 'Row Gig again'); await page.click('.modal [data-ok]');
    await page.waitForFunction(() => document.querySelector('#view h2').textContent === 'Row Gig again', null, {timeout: 6000});
    await edited(page, now, 'Rename');

    /* the song arrives (as a sync writes it): it takes its place by itself */
    const bytes = [...fs.readFileSync(path.join(FIX, 'one-page.pdf'))];
    await page.evaluate(async bytes => {
      const st = await import('./js/store.js');
      await st.putAll([{store: 'files', key: 'mnothere', value: new Blob([Uint8Array.from(bytes)], {type: 'application/pdf'})},
        {store: 'songs', key: 'mnothere', value: {id: 'mnothere', title: 'Arrived', song: 'Arrived', artist: '', version: '', archived: false, colls: [], pages: 1, added: 1, updated: 1}}], {fromSync: true});
    }, bytes);
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    await openSet(page, 'row');
    same((await screen(page)).map(r => r[1]), now.map(it => it.id === 'mnothere' ? 'Arrived' : it.type === 'break' ? it.name : titles[it.id]), 'after the song arrived');
    await page.click('#items > li:nth-child(2) .main');
    await viewerAt(page, 'Arrived');
    await closeViewer(page);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- 2: Remove; only missing songs; deleted and unreadable songs ---------- */
async function loopRemoveAndDeleted(ctx){
  const G = S('mgone'), U = S('mbad');
  const s = await library(ctx, 'remove', [set('row', 'Row Gig', [S('ma'), M, S('mb')]), set('only', 'Only away', [M], 1), set('dead', 'Old Gig', [S('ma'), G, S('mb')], 2), set('unread', 'Odd Gig', [U, S('ma')], 3)]), {page} = s;
  try{
    /* a song record that load() cannot read is left out of the library: not here, but not deleted either */
    await put(page, [['songs', 'mbad', {id: 'mbad', title: 'Bad', song: 'Bad', pages: {toString: 1, valueOf: 1}, updated: T}]]);
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    await openSet(page, 'unread');
    await onScreen(page, [U, S('ma')], 'a song record that cannot be read');
    await page.click('#view [data-addbreak]');
    await page.waitForFunction(() => document.querySelectorAll('#items > li').length === 3, null, {timeout: 6000});
    same((await items(page, 'unread')).slice(0, 2), [U, S('ma')], 'after an edit, the unreadable song keeps its row');
    await sleep(450);

    await openSet(page, 'row');
    await clearToast(page);
    await itemAct(page, 'rm', 1);
    await waitToast(page, /Removed the song that is not here yet\./);
    await stored(page, 'row', [S('ma'), S('mb')], 'Remove of the row that is not here');
    await page.locator('#toast button').click();
    await edited(page, [S('ma'), M, S('mb')], 'the toast\'s Undo puts the row back');
    await itemAct(page, 'rm', 1);
    await edited(page, [S('ma'), S('mb')], 'Remove again');

    /* only missing songs: the row, not "Empty setlist" */
    await openSet(page, 'only');
    await onScreen(page, [M], 'a setlist of only missing songs');
    assert(!(await page.locator('#view .empty').count()), 'a setlist of only missing songs reads "Empty setlist"');
    assert(await page.locator('#view [data-play="only"]').isDisabled(), 'Play setlist is offered with no song here');
    /* on a tablet that has synced the line says what to do */
    await page.evaluate(() => localStorage.setItem('ss-last-sync', String(Date.now())));
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    await openSet(page, 'only');
    same(await screen(page), shown([M], 'It keeps its place. Sync again to bring it.'), 'on a tablet that has synced');
    await clearToast(page);
    await page.click('#items .main');
    await waitToast(page, /Sync again to bring it\./);

    /* a song deleted here: not shown, and gone at the next edit, as before */
    await openSet(page, 'dead');
    await onScreen(page, [S('ma'), S('mb')], 'a deleted song is not shown');
    await page.click('#items > li:nth-child(2) .main');
    await viewerAt(page, 'Bravo');
    await closeViewer(page);
    same(await items(page, 'dead'), [S('ma'), G, S('mb')], 'nothing is written until the setlist is edited');
    await itemAct(page, 'top', 1);
    await edited(page, [S('mb'), S('ma')], 'the next edit drops the deleted song\'s row', 'dead');
    await tapUndo(page);
    await stored(page, 'dead', [S('ma'), G, S('mb')], 'Undo gives back exactly the old items');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- 3: the ready check ---------- */
async function loopReady(ctx){
  const s = await library(ctx, 'ready', [set('row', 'Row Gig', [S('ma'), M, S('mb'), M, S('mnot2')]), set('one', 'One away', [S('ma'), M], 1), set('only', 'Only away', [M], 2)],
    {serviceWorkers: 'block'}), {page} = s;
  try{
    const check = async id => {
      await openSet(page, id);
      await menu(page, 'ready');
      await page.waitForFunction(() => { const b = document.querySelector('.modal [data-x]'); return b && b.textContent === 'Close'; }, null, {timeout: 30000});
      const said = await page.locator('.modal [data-rcstatus]').textContent();
      await page.click('.modal [data-x]'); await noModal(page);
      return said;
    };
    same(await check('row'), 'The 2 charts are ready. 2 songs of this setlist are not on this tablet yet.', 'two songs not here (one twice)');
    same(await check('one'), 'The one chart is ready. 1 song of this setlist is not on this tablet yet.', 'one song not here');
    same(await check('only'), 'This setlist has no charts here yet. 1 song of this setlist is not on this tablet yet.', 'only missing songs');
    const res = await page.evaluate(async () => {
      const {readyCheck} = await import('./js/readycheck.js');
      const done = readyCheck('row');
      await new Promise(r => { const t = setInterval(() => { const b = document.querySelector('.modal [data-x]'); if(b && b.textContent === 'Close'){ clearInterval(t); b.click(); r(); } }, 50); });
      return done;
    });
    assert(res.notHere === 2 && res.ok.length === 2, 'readyCheck resolved to ' + JSON.stringify(res));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- 4: a real sync ---------- */
async function loopSync(ctx){
  const A = await openTablet(ctx, {name: 'A', fixtures: true});
  let B = null;
  try{
    const ids = await A.page.evaluate(async () => {
      const st = await import('./js/store.js');
      await st.load();
      const ids = ['one', 'two', 'three'].map(w => st.state.songs.find(s => s.title.toLowerCase().startsWith(w)).id);
      await st.saveSet({id: 'gig', name: 'Saturday gig', items: ids.map(id => ({type: 'song', id})), colls: [], created: Date.now()});
      return ids;
    });
    const ra = await syncTap(A);
    assert(ra.state === 'finished', 'A\'s first Sync: ' + ra.text);
    const full = ids.map(id => ({type: 'song', id}));
    B = await openTablet(ctx, {name: 'B', share: A});
    let broken = true;
    const file = readDrive(A.google).pdfs.get(ids[1]).fileId;
    B.google.failNext(403, {reason: 'cannotDownloadFile', times: 99, match: e => broken && e.by === 'B' && e.kind === 'download' && e.path.endsWith('/' + file)});
    const rb = await syncTap(B);
    assert(rb.state === 'finished' && /Skipped/.test(rb.text), 'B\'s first Sync should finish and skip one song: ' + rb.text);
    await openSet(B.page, 'gig');
    same((await screen(B.page)).map(r => [r[1], r[3].includes('Sync again')]), [['One-page', false], [AWAY, true], ['Three-page', false]], 'B after a sync that skipped a song');
    await B.page.click('#view [data-addbreak]');
    await B.page.waitForFunction(() => document.querySelectorAll('#items > li').length === 4, null, {timeout: 6000});
    const brk = (await items(B.page, 'gig')).at(-1);
    same((await items(B.page, 'gig')).slice(0, 3), full, 'B\'s edit saved the setlist without the song that had not arrived');
    broken = false;
    const rb2 = await syncTap(B);
    assert(rb2.state === 'finished', 'B\'s second Sync: ' + rb2.text);
    await openSet(B.page, 'gig');
    same((await screen(B.page)).map(r => r[1]), ['One-page', 'Two-page', 'Three-page', 'Break'], 'B once the song arrived');
    const ra2 = await syncTap(A);
    assert(ra2.state === 'finished', 'A\'s second Sync: ' + ra2.text);
    same(await items(A.page, 'gig'), [...full, brk], 'A\'s setlist after B edited it');
  } finally { await A.close(); if(B) await B.close(); }
}

/* ---------- 5: a row whose song was deleted before it ever got here ---------- */
async function loopGhost(ctx){
  const A = await openTablet(ctx, {name: 'A', fixtures: true});
  let B = null, C = null;
  try{
    const ids = await A.page.evaluate(async () => {
      const st = await import('./js/store.js');
      await st.load();
      const ids = ['one', 'two', 'three'].map(w => st.state.songs.find(s => s.title.toLowerCase().startsWith(w)).id);
      await st.saveSet({id: 'gig', name: 'Saturday gig', items: ids.map(id => ({type: 'song', id})), colls: [], created: Date.now()});
      return ids;
    });
    const fin = async (t, what) => { const r = await syncTap(t); assert(r.state === 'finished' && !r.asked.length, `${what}: ${r.title}: ${r.asked.length} asked: ${r.text.slice(0, 300)}`); return r; };
    const songOn = async t => (await idbAll(t.page, 'songs'))[ids[1]];
    const rows = async t => { await openSet(t.page, 'gig'); return (await screen(t.page)).map(r => r[1]); };
    await fin(A, 'A');
    /* B gets the setlist and not the second song */
    B = await openTablet(ctx, {name: 'B', share: A});
    let broken = true;
    const file = readDrive(A.google).pdfs.get(ids[1]).fileId;
    B.google.failNext(403, {reason: 'cannotDownloadFile', times: 99, match: e => broken && e.by === 'B' && e.kind === 'download' && e.path.endsWith('/' + file)});
    await fin(B, 'B without one song');
    broken = false;
    /* it is deleted on A (with the real button), then B edits the setlist, so B's rows win */
    await A.page.reload(); await A.page.waitForSelector('#libList [data-open]');
    await songDelete(A.page, ids[1]);
    await sleep(500);
    await openSet(B.page, 'gig');
    await B.page.click('#view [data-addbreak]');
    await B.page.waitForFunction(() => document.querySelectorAll('#items > li').length === 4, null, {timeout: 6000});
    await fin(A, 'A sends the deletion');
    const before = (await idbAll(B.page, 'sets')).gig;
    const r = await fin(B, 'B');
    assert(!/Got 1 song|Got \d+ songs|Skipped/.test(r.text), 'the marker is counted or listed in the report: ' + r.text);
    assert((await songOn(B))?.deleted === true, 'the deletion did not come to B');
    same(await rows(B), ['One-page', 'Three-page', 'Break'], 'B: the row that waited for ever');
    same((await idbAll(B.page, 'sets')).gig, before, 'the setlist was written on B');
    /* once it is here it is not asked for again */
    const marker = [...B.google.files.values()].find(f => !f.trashed && f.appProperties.k === 'song' && f.appProperties.id === ids[1]).id;
    const reads = () => B.google.requests.filter(e => e.kind === 'download' && e.path.endsWith('/' + marker)).length;
    const had = reads();
    await fin(B, 'B again');
    assert(reads() === had, 'the marker was read again');

    /* a new tablet gets the setlist and the marker in one sync; a marker it cannot read is only passed over */
    C = await openTablet(ctx, {name: 'C', share: A});
    let refuse = true;
    C.google.failNext(403, {reason: 'cannotDownloadFile', times: 99, match: e => refuse && e.by === 'C' && e.kind === 'download' && e.path.endsWith('/' + marker)});
    const c1 = await fin(C, 'C, the marker refused');
    assert(!/Skipped/.test(c1.text), 'a marker that could not be read is listed: ' + c1.text);
    assert(!(await songOn(C)), 'a marker was written though it could not be read');
    refuse = false;
    await fin(C, 'C again');
    assert((await songOn(C))?.deleted === true, 'the next sync did not bring the marker');
    same(await rows(C), ['One-page', 'Three-page', 'Break'], 'C');
    await C.close();
    C = await openTablet(ctx, {name: 'D', share: A});
    await fin(C, 'D, a new tablet');
    assert((await songOn(C))?.deleted === true, 'a new tablet: the marker did not come in the run that brought the setlist');
    same(await rows(C), ['One-page', 'Three-page', 'Break'], 'a new tablet');
  } finally { await A.close(); if(B) await B.close(); if(C) await C.close(); }
}

export const loops = [
  {name: 'missingrow 1: a setlist row whose song has not arrived is shown and keeps its place through every edit; Play starts at the tapped song', run: loopEdits},
  {name: 'missingrow 2: Remove takes it off on purpose; only missing songs; a deleted song is dropped at the next edit; an unreadable one is kept', run: loopRemoveAndDeleted},
  {name: 'missingrow 3: the ready check says how many songs of the setlist are not on this tablet', run: loopReady},
  {name: 'missingrow 4: a sync without one song, an edit, the next sync: the song is back in its place on both tablets', run: loopSync},
  {name: 'missingrow 5: a row for a song deleted before this tablet ever had it goes at the next sync, with nothing asked and the setlist not written', run: loopGhost},
];
