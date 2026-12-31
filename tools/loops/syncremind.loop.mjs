/*
 * Sync reminder: "Last synced N days ago." (js/nudge.js). After 7 calendar days on a tablet that has synced before, the reminder
 * line offers Sync, worked out from the clock alone. Nothing may go to Google without a tap: the whole loop asserts zero requests.
 */
import {assert, sleep, backupNow} from './harness.mjs';
import {startA, startPair, roles, pdfFileId, saveSong, saveSet, addCopies, live} from './sync-kit.mjs';
import {newVersionUi, makePdf} from './sync-ink-kit.mjs';
import {libraryOf, openTablet, syncTap, readDrive} from './sync-two.mjs';

const DAY = 864e5;
const line = t => t.page.evaluate(() => { const n = document.querySelector('#libNudge .nudge'); return n ? {text: n.querySelector('span').innerText.trim(), btns: [...n.querySelectorAll('button')].map(b => b.textContent.trim())} : null; });
async function setSync(t, ms){ await t.page.evaluate(v => v === null ? localStorage.removeItem('ss-last-sync') : localStorage.setItem('ss-last-sync', String(v)), ms); await t.page.reload(); await t.page.waitForSelector('#libList'); await sleep(500); }
/* The tablet synced just now (after every record here), then the clock moves n days on: records stay older than the sync. */
async function agoDays(t, n){ await t.page.evaluate(() => localStorage.setItem('ss-last-sync', String(Date.now()))); await t.page.clock.setSystemTime(await t.page.evaluate(() => Date.now()) + n * DAY); await t.page.reload(); await t.page.waitForSelector('#libList'); await sleep(500); }
/* n calendar days ago, at local noon: the app counts calendar days, so "now minus n days minus an hour" made it n + 1 between midnight and 1 am */
const days = n => { const d = new Date(); d.setHours(12, 0, 0, 0); return d.getTime() - n * DAY; };      // for a tablet with no records to compare (loop 2)
const none = async (t, what) => { const l = await line(t); assert(!l, `${what}: a reminder shows: ${JSON.stringify(l)}`); };
const same = async (t, text, btns, what) => { const l = await line(t); assert(l && l.text === text && JSON.stringify(l.btns) === JSON.stringify(btns), `${what}: got ${JSON.stringify(l)}, wanted "${text}" with ${btns.join(', ')}`); };
async function onTabs(t, fn){
  await t.page.click('#tSets'); await sleep(250); await fn('Setlists tab');
  if(await t.page.locator('#view [data-set]').count()){ await t.page.locator('#view [data-set]').first().click(); await sleep(300); await fn('an open setlist'); await t.page.click('#tSets'); await sleep(200); }
  await t.page.click('#tLib'); await sleep(250);
}

async function loopRemind(ctx){
  const A = await startA(ctx);
  try{
    await backupNow(A.page);
    await A.page.evaluate(() => localStorage.setItem('ss-sync-intro', '1'));
    await setSync(A, null);
    await none(A, 'never synced'); await onTabs(A, w => none(A, 'never synced, ' + w));
    await agoDays(A, 6);
    await none(A, '6 days ago');
    await agoDays(A, 7);
    await same(A, 'Last synced 7 days ago.', ['Sync'], '7 days ago, Library');
    await onTabs(A, async w => same(A, 'Last synced 7 days ago.', ['Sync'], '7 days ago, ' + w));
    /* never in the viewer */
    await A.page.click('#libList [data-open]'); await A.page.waitForSelector('#vNext', {state: 'visible'});
    assert(await A.page.evaluate(() => { const v = document.querySelector('#viewer').getBoundingClientRect(), n = document.querySelector('#libNudge .nudge span');      /* the text: .nudge itself is only a wrapper in the status row (display:contents) */ if(!n) return true; const r = n.getBoundingClientRect(); return !document.querySelector('#viewer').contains(n) && v.width >= innerWidth && v.height >= innerHeight && getComputedStyle(document.querySelector('#viewer')).position === 'fixed' && r.height > 0; }), 'the reminder is not covered by the viewer');
    await A.page.click('#vBack'); await A.page.waitForSelector('#libList');
    /* a change here: today's combined line, no stale clause */
    const id = live(await libraryOf(A))[0].id;
    await backupNow(A.page); await sleep(50);
    await saveSong(A, id, {version: 'a change'}); await sleep(500);
    await same(A, 'Changes since your last backup (today) and your last sync (7 days ago).', ['Back up now', 'Sync'], 'changed and 7 days');
    await backupNow(A.page); await sleep(300);
    await same(A, 'Changes since your last sync (7 days ago).', ['Sync'], 'backed up, changed since sync');
    /* a time stored a year ahead counts as never */
    await setSync(A, Date.now() + 365 * DAY);
    await none(A, 'a sync time a year ahead');
    /* time passes with the page open: picked up again */
    await agoDays(A, 5);
    await none(A, '5 days ago');
    await A.page.clock.setSystemTime(await A.page.evaluate(() => Date.now()) + 3 * DAY);
    await A.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await sleep(300);
    await same(A, 'Last synced 8 days ago.', ['Sync'], 'after 3 more days, no reload');
    /* backup due and stale together */
    await A.page.evaluate(() => localStorage.removeItem('ss-last-backup'));
    await A.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await sleep(300);
    await same(A, 'You have not backed up yet. Last synced 8 days ago.', ['Back up now', 'Sync'], 'never backed up and stale');
    await backupNow(A.page); await agoDays(A, 8);
    /* the Sync button: signed out, it asks to sign in and sends nothing */
    await A.page.click('#libNudge [data-syncnow]');
    await A.page.waitForSelector('dialog[open], [role=dialog]', {timeout: 5000});
    const txt = await A.page.locator('[role=dialog]').first().innerText();
    assert(/Sign in to sync/.test(txt), 'the reminder\'s Sync did not ask to sign in: ' + txt);
    await A.page.keyboard.press('Escape'); await sleep(300);
    assert(!(await A.page.evaluate(() => sessionStorage.getItem('ss-google-pending') || localStorage.getItem('ss-google-pending'))), 'a sign-in was started');
    assert(A.google.requests.length === 0, `${A.google.requests.length} request(s) went to Google without a tap: ${A.google.requests.map(e => e.method + ' ' + e.path).join(', ')}`);
  } finally { await A.close(); }
}

async function loopNoSongs(ctx){
  const A = await openTablet(ctx, {name: 'E'});
  try{
    await A.page.evaluate(v => localStorage.setItem('ss-last-sync', String(v)), days(9));
    await A.page.reload(); await A.page.waitForSelector('#libList', {state: 'attached'}); await sleep(500);
    assert(await A.page.locator('#libList [data-open]').count() === 0, 'the test library has songs');
    await same(A, 'Last synced 9 days ago.', ['Sync'], 'no songs, synced 9 days ago');
    assert(A.google.requests.length === 0, 'requests went to Google');
  } finally { await A.close(); }
}

/* What a sync left unsent of this tablet's own keeps the reminder on, also after a reload: the run's own `ss-last-sync` is later
   than the record, so the records alone would say all is sent. */
async function loopLeft(ctx){
  const A = await startA(ctx);
  try{
    const g = A.google;
    const sync = async (what, state = 'finished') => { const r = await syncTap(A); assert(r.state === state, `${what}: ${r.title}: ${r.text.slice(0, 400)}`); await sleep(500); return r; };
    const reload = async () => { await A.page.reload(); await A.page.waitForSelector('#libList'); await sleep(700); };
    const due = async () => { const l = await line(A); return !!l && /your last sync/.test(l.text) && l.btns.includes('Sync'); };
    const stays = async what => {
      assert(await due(), `${what}: no sync reminder right after the sync: ${JSON.stringify(await line(A))}`);
      await reload();
      assert(await due(), `${what}: no sync reminder after a reload: ${JSON.stringify(await line(A))}`);
    };
    const clears = async what => {
      await sync(what);
      assert(!await due(), `${what}: the sync reminder is still on: ${JSON.stringify(await line(A))}`);
      await reload();
      assert(!await due(), `${what}: the sync reminder is back after a reload: ${JSON.stringify(await line(A))}`);
    };
    await sync('first sync');
    const set = e => e.kind === 'upload' && (e.body || '').includes('set-sspare.json');

    await saveSet(A, 'sspare', {name: 'Spare refused'});
    g.failNext(403, {reason: 'appNotAuthorizedToFile', times: 1000, match: set});
    const r = await sync('Google refuses one setlist');
    assert(r.text.includes('Spare refused: Google would not give or take it (403 appNotAuthorizedToFile)'), 'the refused setlist is not named: ' + r.text);
    const u = (await libraryOf(A)).sets.sspare.updated, last = Number(await A.page.evaluate(() => localStorage.getItem('ss-last-sync')));
    assert(last > u, 'the loop is not testing what it says: the sync time is not later than the refused setlist');
    await stays('a refused setlist');
    await sync('refused again'); await stays('refused twice');
    g.faults.length = 0;
    await clears('Google takes it');
    assert(readDrive(g).recs.set.get('sspare').name === 'Spare refused', 'Drive does not hold the setlist');

    await saveSet(A, 'sspare', {name: 'Spare gone'});
    g.failNext(404, {reason: 'notFound', match: set});
    assert((await sync('a file removed while syncing')).text.includes('removed while syncing'), 'the 404 is not said');
    await stays('a file removed from Drive while syncing');
    await clears('sent again');

    const [id] = await addCopies(A, 1, 'm');
    await A.page.evaluate(async id => { const st = await import('./js/store.js'); window.__chart = await (await st.get('files', id)).arrayBuffer(); window.__keep = [...new Uint8Array(window.__chart)]; await st.del('files', id); }, id);
    const bytes = await A.page.evaluate(() => window.__keep);
    assert((await sync('a chart that is not here')).text.includes('its PDF is missing on this tablet'), 'the missing PDF is not said');
    await stays('a chart that is missing here');
    await A.page.evaluate(async ({id, bytes}) => { const st = await import('./js/store.js'); await st.put('files', id, new Blob([new Uint8Array(bytes)], {type: 'application/pdf'})); }, {id, bytes});
    await clears('the chart is back');

    await saveSet(A, 'sspare', {name: 'Spare full'});
    g.quotaFull = true;
    await sync('a full Drive', 'failed');
    await reload();
    assert(await due(), 'a full Drive: no sync reminder after a reload');
    g.quotaFull = false;
    await clears('room again');
  } finally { await A.close(); }
}

/* Two things that are left unsent without a refused upload: newer details here that wait for a chart Google will not give (a mixed
   song), and a chart put back into Drive that Google answers 404. */
async function loopWaiting(ctx){
  const {A, B} = await startPair(ctx);
  try{
    const g = A.google, a = roles(await libraryOf(A)).a;
    const sync = async (t, what) => { const r = await syncTap(t); assert(r.state === 'finished', `${what}: ${r.title}: ${r.text.slice(0, 400)}`); await sleep(500); return r; };
    const due = async what => {
      const on = async () => { const l = await line(A); return !!l && /your last sync/.test(l.text); };
      assert(await on(), `${what}: no sync reminder right after the sync: ${JSON.stringify(await line(A))}`);
      await A.page.reload(); await A.page.waitForSelector('#libList'); await sleep(700);
      assert(await on(), `${what}: no sync reminder after a reload: ${JSON.stringify(await line(A))}`);
    };
    const p = await makePdf(2, 'waiting.pdf');
    await newVersionUi(B, a.id, p.file);
    await sync(B, 'Sync B');
    await sleep(100);
    await saveSong(A, a.id, {artist: 'Edited on A'});
    await A.page.evaluate(async () => { (await import('./js/sync.js')).LIMIT.run = 1; });      // (the reload in due() puts it back)
    const r0 = await sync(A, 'Sync A, past the most one sync gets');
    assert(/not downloaded this time/.test(r0.text), 'the chart left for the next Sync is not said: ' + r0.text);
    await due('a song whose newer details wait for a chart left to the next sync');
    const chart = pdfFileId(g, a.id);
    g.failNext(400, {reason: 'badRequest', times: 1000, match: e => e.by === 'A' && e.kind === 'download' && decodeURIComponent(e.path.split('/').pop()) === chart});
    const r1 = await sync(A, 'Sync A, the chart refused');
    assert(r1.text.includes('Google would not give or take it (400'), 'the refused chart is not said: ' + r1.text);
    await due('a song whose newer details wait for its chart');
    g.faults.length = 0;
    await sync(A, 'Sync A, the chart given');
    assert(readDrive(g).recs.song.get(a.id).artist === 'Edited on A' && !/your last sync/.test((await line(A) || {}).text || ''), 'the details did not go once the chart came');

    g.files.delete(pdfFileId(g, a.id));
    g.failNext(404, {reason: 'notFound', times: 1, match: e => e.by === 'A' && e.kind === 'upload' && (e.body || '').includes('"k":"pdf"')});
    await sync(A, 'Sync A, the chart refused on its way back');
    assert(!pdfFileId(g, a.id) && !g.faults.some(f => f.times > 0), 'the loop is not testing what it says: the chart did not meet the 404');
    await due('a chart that could not be put back into Drive');
    await sync(A, 'Sync A again');
    assert(pdfFileId(g, a.id), 'the chart was not put back into Drive');
  } finally { await A.close(); await B.close(); }
}

export const loops = [
  {name: 'sync reminder 1: "Last synced N days ago." after 7 days (words and buttons with the backup reminder, every tab, never in the viewer, a year ahead = never, redraws when picked up) and zero requests to Google', run: loopRemind},
  {name: 'sync reminder 2: no songs here, synced 9 days ago: the line still shows', run: loopNoSongs},
  {name: 'sync reminder 3: what a sync could not send (refused by Google, removed meanwhile, a chart missing here, Drive full) keeps the reminder on, after a reload too, until it has gone', run: loopLeft},
  {name: 'sync reminder 4: newer details that wait for a chart Google will not give, and a chart that could not be put back, keep the reminder on', run: loopWaiting},
];
