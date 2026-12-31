/*
 * Storage that fails, two windows on one library, and the backup reminder with a record dated ahead (js/store.js).
 * The faults are made in the page at the IndexedDB edge: an open that fails (WebKit's "Connection to Indexed Database server lost") and a
 * connection that is closed under the app. Everything else is the real app, tapped; what was saved is read back from the database.
 */
import path from 'node:path';
import {FIX, assert, sleep, idbAll, download, openBackupMenu, openAppMenu, restoreZip} from './harness.mjs';
import {songAct, songDelete} from './songrow.mjs';

const NOSTORE = 'ChartShark could not open its storage on this tablet. Your music is still stored on it. Reload to try again.';
const GONE = "The tablet's storage stopped answering. Your last change may not be saved. Reload ChartShark. Your music is still on it.";
const FULL = 'The tablet is full. Free up some space, then reload. Your music is still stored on it.';
const STALE = 'This was changed in another window. Your change was not saved; here is the newest version.';

const waitFor = async (fn, what, ms = 8000) => { const end = Date.now() + ms; let v; while(Date.now() < end){ v = await fn(); if(v) return v; await sleep(80); } throw new Error(typeof what === 'function' ? await what() : what); };
const inStore = (page, fn, arg) => page.evaluate(`(async () => {
  const S = await import(new URL('js/store.js', location.href).href);
  return (${fn.toString()})(S, ${JSON.stringify(arg === undefined ? null : arg)});
})()`);

/* In every page of the context: `failopen` (sessionStorage) is how many of the app's opens still fail (only those with a version: the
   loop's own reads have none; `failfull` makes them fail as a full disk); __dbs holds every connection; `ff` moves the clock forward. */
function hook(){
  window.__dbs = [];
  const open = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function(...a){
    const left = Number(sessionStorage.getItem('failopen') || 0);
    if(a.length > 1 && left > 0){
      sessionStorage.setItem('failopen', String(left - 1));
      const r = {error: sessionStorage.getItem('failfull') ? new DOMException('Encountered full disk while opening backing store for indexedDB.open.', 'QuotaExceededError')
        : new DOMException('Connection to Indexed Database server lost. Refresh the page to try again', 'UnknownError')};
      setTimeout(() => r.onerror && r.onerror({target: r}), 5);
      return r;
    }
    const r = open.apply(this, a);
    r.addEventListener('success', () => window.__dbs.push(r.result));
    return r;
  };
  const now = Date.now;
  Date.now = () => now() + Number(sessionStorage.getItem('ff') || 0);
}
async function session(ctx, files = ['one-page.pdf', 'two-page.pdf']){
  const s = await ctx.session();
  await s.context.addInitScript(hook);
  await s.goto();
  if(files.length){
    await s.page.setInputFiles('#file', files.map(f => path.join(FIX, f)));
    await rows(s.page, files.length);
  }
  return s;
}
const rows = (page, n) => waitFor(async () => (await page.locator('#libList [data-open]').count()) === n, async () => `the Library shows ${await page.locator('#libList [data-open]').count()} songs, not ${n}; #warn: "${await page.locator('#warn').innerText()}"`, 12000);
const songs = async page => Object.values(await idbAll(page, 'songs')).filter(x => !x.deleted).sort((a, b) => a.pages - b.pages);
const toast = page => page.locator('#toast').textContent();
const clearToast = page => page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
const sayToast = (page, text) => waitFor(async () => (await toast(page)) === text, async () => `the toast is "${await toast(page)}", not "${text}"`);
const failOpen = (page, n) => page.evaluate(n => sessionStorage.setItem('failopen', String(n)), n);
const closeAll = page => page.evaluate(() => { for(const d of window.__dbs) d.close(); });
const noPageErrors = s => assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
const problems = page => page.evaluate(() => JSON.parse(localStorage.getItem('ss-problems') || '[]').map(p => p.kind + ': ' + p.msg));

/* One setlist "Gig" holding the first song. */
async function withSet(page){
  const ids = (await songs(page)).map(x => x.id);
  await inStore(page, (S, id) => S.put('sets', 'gig', {id: 'gig', name: 'Gig', colls: [], created: 1000, updated: 1000, items: [{type: 'song', id}]}), ids[0]);
  await page.reload(); await page.waitForSelector('#libList [data-open]');
  return ids;
}
async function openGig(page){
  await page.click('#tSets');
  if(await page.locator('#view [data-allsets]').count()) await page.click('#view [data-allsets]');
  await page.locator('#view [data-set="gig"]').click();
  await page.waitForSelector('#view [data-addbreak]');
}
const gig = async page => (await idbAll(page, 'sets')).gig.items.map(i => i.type === 'break' ? 'b' : i.id);
const breaks = async page => (await gig(page)).filter(x => x === 'b').length;
const shownRows = page => page.locator('#items > li.row').count();
async function addBreak(page){ await sleep(450); await clearToast(page); await page.click('#view [data-addbreak]'); }      // once() ignores the same button within 400 ms

async function editSong(page, id, fields){
  await songAct(page, 'edit', id);
  for(const [k, v] of Object.entries(fields)) await page.locator(`.modal [data-k=${k}]`).fill(v);
  await clearToast(page);
  await page.click('.modal [data-ok]');
  await page.waitForSelector('.modal', {state: 'detached'});
}
async function openSong(page, id){
  await page.click(`#libList [data-open="${id}"]`);
  await page.waitForSelector('#stage .sheet .ink', {timeout: 10000});
  await sleep(300);
}
async function annotate(page){
  if(await page.locator('#tools').isHidden()){
    if(await page.locator('#viewer.hide').count()){ await page.mouse.click(640, 420); await page.waitForSelector('#viewer:not(.hide)'); }
    await page.click('#vAnn'); await sleep(500);
  }
}
/* A level line across the page at height fy (a fraction of the page). */
async function drawLine(page, fy){
  const b = await page.locator('#stage .ink').boundingBox(), y = b.y + b.height * fy;
  await page.mouse.move(b.x + b.width * .2, y); await page.mouse.down(); await page.mouse.move(b.x + b.width * .8, y, {steps: 20}); await page.mouse.up();
  await sleep(400);
}
async function eraseAt(page, fy){
  await page.click('#tools [data-tool=erase]');
  const b = await page.locator('#stage .ink').boundingBox(), x = b.x + b.width * .5;
  await page.mouse.move(x, b.y + b.height * (fy - .03)); await page.mouse.down(); await page.mouse.move(x, b.y + b.height * (fy + .03), {steps: 10}); await page.mouse.up();
  await sleep(400);
}
const marks = async (page, key) => (((await idbAll(page, 'ink'))[key] || {}).strokes || []);
const liveHeights = async (page, key) => (await marks(page, key)).filter(s => !s.deleted).map(s => Math.round(s.p[0][1] * 10) / 10).sort();

/* ---------- storage that fails ---------- */
async function loopOneFailedOpen(ctx){
  const s = await session(ctx, ['one-page.pdf']);
  try{
    const {page} = s;
    await failOpen(page, 1); await page.reload(); await page.waitForSelector('#libList');
    await rows(page, 1);                                             // not an empty library in memory
    assert(!/storage/i.test(await page.locator('#warn').innerText()), 'a warning after one failed open: ' + await page.locator('#warn').innerText());
    await page.setInputFiles('#file', path.join(FIX, 'two-page.pdf')); await rows(page, 2);
    await page.reload(); await rows(page, 2);                        // and what was added then is kept
    noPageErrors(s);
  } finally { await s.close(); }
}

async function loopNoStorage(ctx){
  const s = await session(ctx, ['one-page.pdf']);
  try{
    const {page} = s;
    const blocked = async (what, says = NOSTORE) => {
      await failOpen(page, 99); await page.reload();
      await page.waitForSelector('#warn [data-nostorage] button', {timeout: 10000}).catch(async () => { throw new Error(`${what}: no "could not open its storage" message; #warn: "${await page.locator('#warn').innerText()}", songs shown: ${await page.locator('#libList [data-open]').count()}`); });
      const msg = (await page.locator('#warn [data-nostorage]').innerText()).replace(/\s+/g, ' ');
      assert(msg === says + ' Reload', `${what}: the message is "${msg}"`);
      assert(await page.evaluate(() => 99 - Number(sessionStorage.getItem('failopen'))) === 4, `${what}: the storage was not tried 4 times`);
      assert(await page.locator('#libList').count() === 0, `${what}: an empty Library is drawn`);
      await page.setInputFiles('#file', path.join(FIX, 'two-page.pdf')); await page.click('#tSets'); await sleep(800);
      assert((await page.locator('#view').innerText()).trim() === '', `${what}: something is drawn under the message`);
      await failOpen(page, 0);
      assert((await songs(page)).length === 1, `${what}: a song was added while the storage would not open`);
    };
    await blocked('a library here');
    await page.click('#warn [data-nostorage] button');               // a real reload, by the button
    await rows(page, 1);
    await page.evaluate(() => sessionStorage.setItem('failfull', '1'));
    await blocked('a full tablet', FULL);
    await page.evaluate(() => sessionStorage.removeItem('failfull'));
    await page.click('#warn [data-nostorage] button'); await rows(page, 1);
    /* a version from before ss-had-library: any other setting of the app counts */
    await page.evaluate(() => { localStorage.removeItem('ss-had-library'); localStorage.setItem('ss-two', '1'); });
    await blocked('an app used before this version');
    await page.click('#warn [data-nostorage] button'); await rows(page, 1);
    /* a browser that never had a library (the problem log alone does not count): kept in memory, with the warning */
    await page.evaluate(() => { localStorage.clear(); localStorage.setItem('ss-problems', '[]'); });
    await failOpen(page, 99); await page.reload(); await page.waitForSelector('#libList');
    assert(/blocked on-device storage/.test(await page.locator('#warn').innerText()), 'no library and no storage: ' + await page.locator('#warn').innerText());
    noPageErrors(s);
  } finally { await s.close(); }
}

async function loopClosed(ctx){
  const s = await session(ctx);
  try{
    const {page} = s, ids = await withSet(page);
    await closeAll(page);
    await openSong(page, ids[0]);                                    // not "This chart could not be opened"
    assert(await page.locator('#stage canvas:not(.ink)').count() === 1, 'the chart is not shown after the connection closed');
    await annotate(page);
    await closeAll(page); await clearToast(page);
    await drawLine(page, .5);
    await waitFor(async () => (await marks(page, ids[0] + ':1')).length === 1, async () => 'the mark drawn after the connection closed is not stored; toast: ' + await toast(page));
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    await openGig(page);
    await closeAll(page);
    await addBreak(page);
    await waitFor(async () => (await breaks(page)) === 1, async () => 'the setlist edit after the connection closed is not stored; toast: ' + await toast(page));
    /* the browser closes it itself and says so (onclose) */
    await page.evaluate(() => { for(const d of window.__dbs){ d.close(); d.dispatchEvent(new Event('close')); } });
    await addBreak(page);
    await waitFor(async () => (await breaks(page)) === 2, 'the edit after a close event is not stored');
    noPageErrors(s);
  } finally { await s.close(); }
}

async function loopReopenFails(ctx){
  const s = await session(ctx);
  try{
    const {page} = s; await withSet(page); await openGig(page);
    const before = await gig(page), shown = await shownRows(page);
    await failOpen(page, 99); await closeAll(page);
    await addBreak(page);
    await sayToast(page, GONE);
    assert(await shownRows(page) === shown, 'the setlist on screen changed although nothing was saved');
    await page.click('#tLib'); await rows(page, 2);                  // the Library does not claim the songs are gone
    assert(!/not on this tablet|no songs|add your first/i.test(await page.locator('#view').innerText()), 'the Library claims songs are gone: ' + await page.locator('#view').innerText());
    await failOpen(page, 0);
    assert((await gig(page)).join() === before.join(), 'something was written although the storage did not answer');
    await openGig(page); await addBreak(page);                       // it works again without a reload
    await waitFor(async () => (await breaks(page)) === 1, 'the setlist cannot be edited once the storage answers again');

    /* the places that read the library again after the failure: that read fails too, and must not hide the message */
    await inStore(page, S => S.put('colls', 'c1', {id: 'c1', name: 'Band', created: 1000, updated: 1000}));
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    const [one] = (await songs(page)).map(x => x.id);
    const stored = async () => JSON.stringify([await idbAll(page, 'songs'), await idbAll(page, 'colls')]);
    const dies = async (what, ready, go) => {
      await page.click('#tLib'); await rows(page, 2);
      await ready();
      const was = await stored();
      await failOpen(page, 99); await closeAll(page); await clearToast(page);
      await go();
      await sayToast(page, GONE).catch(e => { throw new Error(`${what}: ${e.message}`); });
      await sleep(700);                                              // the read after the failure has failed too
      assert(await toast(page) === GONE, `${what}: the message was replaced by "${await toast(page)}"`);
      assert(!(await problems(page)).some(p => /^promise/.test(p)), `${what}: ${(await problems(page)).join(' | ')}`);
      await failOpen(page, 0);
      assert(await stored() === was, `${what}: something was written although the storage did not answer`);
      await page.reload(); await page.waitForSelector('#libList [data-open]');
    };
    await dies('Delete song', async () => { await songAct(page, 'del', one); await page.waitForSelector('.modal.delask'); },
      () => page.click('.delask [data-ok]'));
    await dies('Rename collection', async () => {
      await openAppMenu(page, 'colls'); await page.click('.collmgr [data-mren="c1"]');
      await page.locator('.collname input').fill('Other Name');
    }, () => page.click('.collname [data-ok]'));
    await dies('Copy song', async () => { await songAct(page, 'copy', one); await page.locator('.modal input[type=text]').fill('for later'); },
      () => page.click('.modal [data-ok]'));
    await dies('New version', async () => {
      const [fc] = await Promise.all([page.waitForEvent('filechooser'), songAct(page, 'newversion', one)]);
      await fc.setFiles(path.join(FIX, 'three-page.pdf'));
      await page.waitForSelector('.modal.nvask');
    }, () => page.click('.nvask [data-ok]'));
    await dies('Add PDFs', async () => {}, () => page.setInputFiles('#file', path.join(FIX, 'three-page.pdf')));
    noPageErrors(s);
  } finally { await s.close(); }
}

/* ---------- two windows ---------- */
async function second(s){
  const q = await s.context.newPage();
  q.on('pageerror', e => s.errors.push('pageerror: ' + e.message));
  await q.goto(s.base + 'index.html'); await q.waitForSelector('#libList [data-open]');
  return q;
}

async function loopTwoSets(ctx){
  const s = await session(ctx);
  try{
    const {page} = s; await withSet(page);
    const other = await second(s);
    await openGig(page); await openGig(other);
    await addBreak(page); await waitFor(async () => (await breaks(page)) === 1, 'window A: Add break did not save');
    await addBreak(other);
    await sayToast(other, STALE);
    await sleep(300);
    assert(await breaks(page) === 1, 'window B wrote over the setlist window A had saved');
    assert(await shownRows(other) === 2, 'window B does not draw the newest setlist');
    assert(!(await problems(other)).some(p => /changed since/.test(p)), 'the refused save is logged as a problem');
    await addBreak(other); await waitFor(async () => (await breaks(page)) === 2, async () => 'window B cannot edit the newest setlist; toast: ' + await toast(other));
    /* one window, edit after edit: nothing is refused. Add break, then two keyboard moves and two drags of the song's row. */
    await addBreak(other); await waitFor(async () => (await breaks(page)) === 3, 'a second edit in a row was refused');
    const place = async () => (await gig(page)).findIndex(x => x !== 'b');
    const handle = i => other.locator('#items > li.row .handle').nth(i);
    for(let i = 0; i < 2; i++){
      const from = await place();
      await handle(from).focus(); await clearToast(other); await other.keyboard.press('ArrowDown');
      await waitFor(async () => (await place()) === from + 1, async () => `keyboard move ${i + 1} was not saved; toast: ${await toast(other)}`);
      await sleep(400);
    }
    for(let i = 0; i < 2; i++){
      const from = await place(), a = await handle(from).boundingBox(), top = await handle(0).boundingBox();
      await clearToast(other);
      await other.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await other.mouse.down();
      await other.mouse.move(a.x + a.width / 2, i ? top.y + 2000 : top.y - 5, {steps: 10}); await other.mouse.up();
      await waitFor(async () => (await place()) === (i ? 3 : 0), async () => `drag ${i + 1} was not saved; toast: ${await toast(other)}`);
      await sleep(400);
    }
    noPageErrors(s);
  } finally { await s.close(); }
}

async function loopTwoSongs(ctx){
  const s = await session(ctx);
  try{
    const {page} = s;
    const [one, two] = (await songs(page)).map(x => x.id);
    const other = await second(s);
    const rec = async id => (await idbAll(page, 'songs'))[id];
    const title = (await rec(one)).song;
    await editSong(page, one, {artist: 'Artist From A'});
    await waitFor(async () => (await rec(one)).artist === 'Artist From A', 'window A: Edit did not save');
    await editSong(other, one, {song: 'Title From B'});
    await sayToast(other, STALE);
    await sleep(300);
    assert((await rec(one)).artist === 'Artist From A' && (await rec(one)).song === title, 'window B wrote over window A: ' + JSON.stringify(await rec(one)));
    assert(/Artist From A/.test(await other.locator('#libList').innerText()), 'window B does not draw the newest version');
    /* edit, edit: at once, and A's artist stays */
    await editSong(other, one, {song: 'Title From B'}); await waitFor(async () => (await rec(one)).song === 'Title From B', 'window B cannot edit the newest version');
    await editSong(other, one, {song: 'Title Again'}); await waitFor(async () => (await rec(one)).song === 'Title Again', 'a second Edit in a row was refused');
    assert((await rec(one)).artist === 'Artist From A', 'the artist from window A was lost');
    /* Archive, Undo, Archive in one window */
    await songAct(other, 'archive', one); await waitFor(async () => (await rec(one)).archived, 'Archive did not save');
    await other.click('[data-undo]'); await waitFor(async () => !(await rec(one)).archived, 'Undo of Archive did not save');
    await rows(other, 2);
    await songAct(other, 'archive', one); await waitFor(async () => (await rec(one)).archived, async () => 'Archive after Undo was refused; toast: ' + await toast(other));
    /* deleted in one window: an edit in the other does not bring it back */
    await songDelete(other, two); await waitFor(async () => (await rec(two)).deleted, 'Delete did not save');
    await editSong(page, two, {song: 'Back Again'});
    await sayToast(page, STALE);
    assert((await rec(two)).deleted === true, 'an edit in the other window brought a deleted song back');
    noPageErrors(s);
  } finally { await s.close(); }
}

async function loopTwoCrop(ctx){
  const s = await session(ctx, ['one-page.pdf']);
  try{
    const {page} = s, [id] = (await songs(page)).map(x => x.id);
    await openSong(page, id);
    const other = await second(s);
    await editSong(other, id, {song: 'Renamed Elsewhere'});
    const rec = async () => (await idbAll(page, 'songs'))[id];
    await waitFor(async () => (await rec()).song === 'Renamed Elsewhere', 'window B: Edit did not save');
    if(await page.locator('#viewer.hide').count()){ await page.mouse.click(640, 420); await page.waitForSelector('#viewer:not(.hide)'); }
    await page.click('#vCrop');
    await page.waitForFunction(() => /^Page 1 of/.test(document.querySelector('#cropHint').textContent));
    const drag = async () => {
      const sh = await page.locator('#cropSheet').boundingBox(), hb = await page.locator('#cropBox .ch[data-h=nw]').boundingBox();
      await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await page.mouse.down();
      await page.mouse.move(sh.x + sh.width * .2, sh.y + sh.height * .2, {steps: 8}); await page.mouse.up();
    };
    await drag(); await page.click('#cropPage');
    await waitFor(async () => (await page.locator('#cropHint').textContent()) === STALE, async () => `the Crop bar says "${await page.locator('#cropHint').textContent()}"; stored: ${JSON.stringify(await rec())}`);
    assert((await rec()).song === 'Renamed Elsewhere' && !(await rec()).crop, 'the crop was written over the other window\'s edit');
    assert(await page.locator('#cropper').isVisible(), 'the crop screen closed although nothing was saved');
    await page.click('#cropPage');                                   // the box is still usable
    await page.waitForSelector('#cropper', {state: 'hidden', timeout: 5000});
    await waitFor(async () => (await rec()).crop, 'the second tap did not save the crop');
    assert((await rec()).song === 'Renamed Elsewhere' && (await rec()).crop.pages['1'].x > .1, 'saved: ' + JSON.stringify(await rec()));
    /* a double tap in one window is not "another window" */
    if(await page.locator('#viewer.hide').count()){ await page.mouse.click(640, 420); await page.waitForSelector('#viewer:not(.hide)'); }
    await page.click('#vCrop');
    await page.waitForFunction(() => /^Page 1 of/.test(document.querySelector('#cropHint').textContent));
    await page.evaluate(() => { const b = document.querySelector('#cropPage'); b.click(); b.click(); });
    await page.waitForSelector('#cropper', {state: 'hidden', timeout: 5000});
    await sleep(500);
    assert((await page.locator('#cropHint').textContent()) !== STALE, 'a double tap on Crop this page says it was changed in another window');

    /* a new chart, then a deletion, in the other window: the box on the screen is for the old chart and is never saved over the newest */
    const gone = async (what, says, change) => {
      if(await page.locator('#viewer.hide').count()){ await page.mouse.click(640, 420); await page.waitForSelector('#viewer:not(.hide)'); }
      await page.click('#vCrop');
      await page.waitForFunction(() => /^Page 1 of/.test(document.querySelector('#cropHint').textContent));
      await change();
      const stored = async () => JSON.stringify(await rec());
      const was = await stored();
      await drag();
      for(const b of ['#cropPage', '#cropPage', '#cropSong', '#cropReset']){
        await page.click(b);
        await waitFor(async () => (await page.locator('#cropHint').textContent()) === says, async () => `${what}, ${b}: the Crop bar says "${await page.locator('#cropHint').textContent()}"`);
        await sleep(300);
        assert(await page.locator('#cropper').isVisible(), `${what}, ${b}: the crop screen closed`);
        assert(await stored() === was, `${what}, ${b}: the newest record was written over: ${await stored()}`);
      }
      await page.click('#cropCancel');
      await page.keyboard.press('Escape');                          // the song closed: a reload opens the Library, not the song
      await page.waitForSelector('#viewer.on', {state: 'detached', timeout: 5000});
    };
    await other.reload(); await other.waitForSelector('#libList [data-open]');
    await gone('a New version', 'This song has a new chart. Close it and open it again.', async () => {
      const before = (await rec()).hash;
      const [fc] = await Promise.all([other.waitForEvent('filechooser'), songAct(other, 'newversion', id)]);
      await fc.setFiles(path.join(FIX, 'two-page.pdf'));
      await other.click('.nvask [data-ok]');
      await waitFor(async () => (await rec()).hash !== before, 'window B: New version did not save');
    });
    /* opened again from the Library, the new chart is cropped as usual; then it is deleted elsewhere */
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    await openSong(page, id);
    await gone('a deletion', 'This song was deleted in another window.', async () => {
      await other.reload(); await other.waitForSelector('#libList [data-open]');
      await songDelete(other, id);
      await waitFor(async () => (await rec()).deleted, 'window B: Delete did not save');
    });
    noPageErrors(s);
  } finally { await s.close(); }
}

async function loopTwoMarks(ctx){
  const s = await session(ctx, ['one-page.pdf']);
  try{
    const {page} = s, [id] = (await songs(page)).map(x => x.id), key = id + ':1';
    const other = await second(s);
    await openSong(page, id); await openSong(other, id);
    await annotate(page); await annotate(other);
    await drawLine(page, .3); await drawLine(other, .5);
    assert((await liveHeights(page, key)).join() === '0.3,0.5', 'two windows drawing on one page stored: ' + (await liveHeights(page, key)).join());
    /* A erases its own line. B never had it: nothing of B's can bring it back. */
    await eraseAt(page, .3);
    assert((await liveHeights(page, key)).join() === '0.5', 'after the erase: ' + (await liveHeights(page, key)).join());
    /* Both now load the page with B's line on it; A erases it while B still has it on screen, and B draws on. */
    for(const p of [page, other]){
      await p.reload(); await p.waitForSelector('#libList [data-open]');
      await openSong(p, id); await annotate(p);
    }
    await eraseAt(page, .5);
    await drawLine(other, .7);
    assert((await liveHeights(page, key)).join() === '0.7', 'an erased mark came back when the other window drew: ' + (await liveHeights(page, key)).join());
    assert((await marks(page, key)).filter(x => x.deleted).length === 2, 'an erase marker was lost: ' + JSON.stringify(await marks(page, key)));
    await other.click('#tUndo'); await sleep(400);
    assert((await liveHeights(page, key)).join() === '', 'Undo in window B brought an erased mark back: ' + (await liveHeights(page, key)).join());
    noPageErrors(s);
  } finally { await s.close(); }
}

async function loopTwoColls(ctx){
  const s = await session(ctx);
  try{
    const {page} = s, [one] = (await songs(page)).map(x => x.id);
    await inStore(page, S => S.put('colls', 'c1', {id: 'c1', name: 'Band', created: 1000, updated: 1000}));
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    const other = await second(s);
    const coll = async () => (await idbAll(page, 'colls')).c1;
    const rename = async (p, name) => {
      if(!(await p.locator('.collmgr').count())) await openAppMenu(p, 'colls');
      await clearToast(p); await p.click('.collmgr [data-mren="c1"]');
      await p.locator('.collname input').fill(name); await p.click('.collname [data-ok]');
      await p.waitForSelector('.collname', {state: 'detached'});
    };
    await rename(page, 'Name From A'); await waitFor(async () => (await coll()).name === 'Name From A', 'window A: rename did not save');
    await rename(other, 'Name From B');
    await sayToast(other, STALE);
    assert((await coll()).name === 'Name From A', 'window B renamed over window A');
    await other.click('.collmgr [data-x]');
    /* Add songs: a song changed in A is not written over from B's old list */
    await page.click('.collmgr [data-x]');
    await editSong(page, one, {artist: 'Artist From A'});
    await openAppMenu(other, 'colls'); await clearToast(other); await other.click('.collmgr [data-madd="c1"]');
    await other.locator('.modal .pick label').first().waitFor();
    for(const l of await other.locator('.modal .pick label input').all()) await l.check();
    await other.click('.modal .pick ~ .btns [data-ok], .modal:has(.pick) [data-ok]');
    await sayToast(other, STALE);
    assert((await idbAll(page, 'songs'))[one].artist === 'Artist From A', 'Add songs wrote over an edit made in the other window');
    noPageErrors(s);
  } finally { await s.close(); }
}

/* ---------- the backup reminder and records dated ahead (another tablet's clock) ---------- */
const HOUR = 3600e3;
const due = async page => { await page.click('#tSets'); await page.click('#tLib'); await sleep(500); return (await page.locator('#libNudge [data-backupnow]').count()) > 0; };
const backUp = async page => { await page.click('#tLib'); const d = await download(page, () => openBackupMenu(page, 'backup')); await sleep(500); return d; };
/* Two hours later, after a reload. */
const later = async page => { await page.evaluate(ms => sessionStorage.setItem('ff', String(ms)), 3 * HOUR); await page.reload(); await page.waitForSelector('#libList [data-open]'); await sleep(800); };
/* A song, the setlist and a page of marks as they arrive from a tablet whose clock is 2 hours ahead. */
async function seedAhead(page){
  const ids = await withSet(page);
  await inStore(page, async (S, [id, ahead]) => {
    const u = Date.now() + ahead;
    await S.put('songs', id, {...(await S.get('songs', id)), updated: u});
    await S.put('sets', 'gig', {...(await S.get('sets', 'gig')), updated: u});
    await S.put('ink', id + ':1', {updated: u, strokes: [{id: 'ahead1', t: 'pen', c: '#1a1a1a', w: .003, p: [[.2, .2], [.6, .2]], updated: u}]});
  }, [ids[0], 2 * HOUR]);
  await page.reload(); await page.waitForSelector('#libList [data-open]'); await sleep(500);
  return ids;
}

async function loopRemindWrite(ctx){
  const s = await session(ctx);
  try{
    const {page} = s, [id] = await seedAhead(page);
    await songAct(page, 'archive', id); await rows(page, 1);          // an edit here of a record dated ahead: its time stays ahead
    await sleep(300);
    assert(await due(page), 'an edit does not show the backup reminder');
    await backUp(page);
    assert(!(await due(page)), 'right after Back up now the reminder is still on (a record is dated 2 hours ahead)');
    noPageErrors(s);
  } finally { await s.close(); }
}

async function loopRemindLater(ctx){
  const s = await session(ctx);
  let zip;
  try{
    const {page} = s, [id] = await seedAhead(page);
    zip = (await backUp(page)).file;
    assert(!(await due(page)), 'right after Back up now the reminder is still on');
    await later(page);
    assert(!(await due(page)), 'once the time of the record dated ahead has passed, the reminder comes back with nothing changed');
    const noted = Object.keys(await page.evaluate(() => JSON.parse(localStorage.getItem('ss-backup-ahead') || '{}'))).sort().join();
    assert(noted === ['ink:' + id + ':1', 'sets:gig', 'songs:' + id].sort().join(), 'ss-backup-ahead holds: ' + noted);
    /* an edit of that record afterwards counts */
    await songAct(page, 'archive', id); await rows(page, 1); await sleep(300);
    assert(await due(page), 'an edit of the record that was dated ahead does not show the reminder');
    await page.reload(); await page.waitForSelector('#libList [data-open]'); await sleep(800);
    assert(await due(page), 'after a reload that edit no longer counts');
    await backUp(page);
    assert(await page.evaluate(() => localStorage.getItem('ss-backup-ahead')) === null, 'ss-backup-ahead stays although no record is ahead any more');
    noPageErrors(s);
  } finally { await s.close(); }
  /* a restore counts as a backup: the same there */
  const r = await session(ctx, []);
  try{
    const {page} = r;
    await restoreZip(page, zip);
    await rows(page, 2);
    assert(!(await due(page)), 'right after a restore the reminder is on');
    await later(page);
    assert(!(await due(page)), 'after a restore, the reminder comes back when the time of a record dated ahead has passed');
    noPageErrors(r);
  } finally { await r.close(); }
}

export const loops = [
  {name: 'storage: one failed open at start', run: loopOneFailedOpen},
  {name: 'storage: a library that cannot be opened says so and draws no empty Library; a browser with none keeps it in memory', run: loopNoStorage},
  {name: 'storage: the connection closed under the app is opened again (open a song, draw, edit a setlist)', run: loopClosed},
  {name: 'storage: opening again fails too', run: loopReopenFails},
  {name: 'storage: two windows, one setlist', run: loopTwoSets},
  {name: 'storage: two windows, one song', run: loopTwoSongs},
  {name: 'storage: two windows, crop', run: loopTwoCrop},
  {name: 'storage: two windows, marks on one page', run: loopTwoMarks},
  {name: 'storage: two windows, collections', run: loopTwoColls},
  {name: 'storage: the backup reminder after an edit of a record dated ahead', run: loopRemindWrite},
  {name: 'storage: the backup reminder stays off when the time of a record dated ahead has passed', run: loopRemindLater},
];
