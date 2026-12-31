/*
 * reopen: the tablet closed the app with a song open: the next start shows that song again (Jonathan, 2026-12-30), and only then
 * (js/reopen.js). Closed loop: the app STORES where it was (localStorage `ss-open`) as a person plays, the page is closed with the
 * storage kept (a new page in the same context), and what the new start SHOWS is read: the title, the page line, the Library. The
 * pieces that are only storage are also written by hand (an old time, damaged text, a song that is gone). The first tap after a
 * song was put back is followed by the browser's own Back, which must close the song and not leave the app.
 * Playwright's own questions to a page count as taps in the browser, so a new start is left alone (no question asked) until the
 * app has had time to open the song: otherwise what needs a tap would be had without one.
 */
import path from 'node:path';
import {FIX, assert, sleep} from './harness.mjs';

const SONGS = ['one-page.pdf', 'two-page.pdf', 'three-page.pdf'];
const KEY = 'ss-open', HOUR = 3600e3;
const show = o => JSON.stringify(o);
async function waitFor(fn, what, ms = 8000){
  const t0 = Date.now();
  for(;;){
    const v = await fn(); if(v) return v;
    if(Date.now() - t0 > ms) throw new Error(typeof what === 'function' ? await what() : what);
    await sleep(80);
  }
}
const state = page => page.evaluate(k => ({viewer: !!document.querySelector('#viewer.on'), title: document.querySelector('#vTitle').textContent,
  sub: document.querySelector('#vSub').textContent, sheets: document.querySelectorAll('#stage .sheet').length, lib: !!document.querySelector('#libList [data-open]'),
  stored: localStorage.getItem(k), entry: history.state && history.state.ss || null, toast: document.querySelector('#toast').textContent.trim(),
  fs: !!document.fullscreenElement}), KEY);
/* A context that keeps its storage while pages come and go. `init` runs in every page before the app. */
async function start(ctx, init){
  const s = await ctx.session({viewport: {width: 800, height: 1280}, hasTouch: true});
  s.pages = [];
  if(init) await s.context.addInitScript(init);
  await s.goto();
  await s.page.setInputFiles('#file', SONGS.map(f => path.join(FIX, f)));
  await s.page.waitForFunction(n => document.querySelectorAll('#libList [data-open]').length === n, SONGS.length, {timeout: 15000});
  /* a setlist: one page, a break, three pages, two pages */
  s.ids = await s.page.evaluate(async () => {
    const st = await import('./js/store.js'), by = n => st.state.songs.find(x => x.pages === n);
    const [a, b, c] = [by(1), by(3), by(2)];
    await st.put('sets', 'gig1', {id: 'gig1', name: 'Friday', colls: [], created: 1, updated: 1,
      items: [{type: 'song', id: a.id}, {type: 'break', id: 'brk1', name: 'Half time'}, {type: 'song', id: b.id}, {type: 'song', id: c.id}]});
    return {one: a.id, three: b.id, two: c.id, titles: {one: a.title, three: b.title, two: c.title}};
  });
  return s;
}
/* A start of the app, as when it is opened from its icon: from a blank page, so Back has somewhere to leave to. */
async function launch(s, query = ''){
  const page = await s.context.newPage();
  page.on('pageerror', e => s.errors.push('pageerror: ' + e.message));
  page.on('console', m => { if(m.type() === 'error') s.errors.push('console: ' + m.text()); });
  await page.goto(s.base + 'index.html' + query);
  await sleep(1800);                                     // untouched: the stored song, if any, is opened after the Library is drawn
  await page.waitForSelector('#libList [data-open]', {state: 'attached'});
  s.page = page;
  return page;
}
const reload = async page => { await page.reload(); await sleep(1800); };     // untouched, as launch()
const playSet = async page => { await page.reload(); await page.waitForSelector('#libList [data-open]'); await page.click('#tSets'); await page.click('#view [data-play="gig1"]'); await page.waitForSelector('#viewer.on #stage .sheet, #viewer.on #stage .breakpage'); };
const at = (page, title, line, what) => waitFor(async () => { const st = await state(page); return st.viewer && st.title === title && st.sub.includes(line) && st.sheets === 1; },
  async () => `${what}: want "${title}" ${line}, the screen is ${show(await state(page))}`);
const onLibrary = async (page, what) => { const st = await state(page); assert(!st.viewer && st.lib, `${what}: the Library was expected: ${show(st)}`); assert(st.stored === null, `${what}: what was stored is still there: ${st.stored}`); };
/* Puts the set's second song on page 2 and waits until that is stored. */
async function toPageTwo(s){
  const {page} = s;
  await playSet(page);
  for(let i = 0; i < 3; i++){ await page.keyboard.press('ArrowRight'); await sleep(300); }
  await at(page, s.ids.titles.three, 'Page 2 of 3', 'setup');
  await waitFor(async () => { const st = await state(page); const r = JSON.parse(st.stored || 'null'); return r && r.qi === 2 && r.page === 2; },
    async () => 'where the song is was not stored: ' + (await state(page)).stored, 6000);
}

export const loops = [
  {name: 'reopen 1: the app closed with a song open opens on it again, same setlist, song and page; the first tap gives it its Back and still does its own job', async run(ctx){
    const s = await start(ctx);
    try{
      await toPageTwo(s);
      const stored = JSON.parse((await state(s.page)).stored);
      assert(show(stored.queue) === show([{type: 'song', id: s.ids.one}, {type: 'break', id: 'brk1', name: 'Half time'}, {type: 'song', id: s.ids.three}, {type: 'song', id: s.ids.two}])
        && Math.abs(Date.now() - stored.t) < 10000 && Object.keys(stored).sort().join() === 'page,qi,queue,t', 'what was stored: ' + show(stored));
      await s.page.close();
      const page = await launch(s);
      await at(page, s.ids.titles.three, 'Page 2 of 3', 'after the app was closed');
      let st = await state(page);
      assert(st.sub.startsWith('Song 2 of 3') && !st.toast.includes('restor') && st.entry === null, 'the song is not the setlist\'s second, or an entry was pushed with no tap: ' + show(st));
      /* the first tap (the right side: a page turn) still turns, and gives the song its history entry */
      await page.mouse.click(760, 700);
      await at(page, s.ids.titles.three, 'Page 3 of 3', 'the first tap did not turn the page');
      await waitFor(async () => (await state(page)).entry === 'viewer', async () => 'the first tap pushed no entry for the song: ' + show(await state(page)));
      await page.keyboard.press('ArrowRight');
      await at(page, s.ids.titles.two, 'Page 1 of 2', 'Next does not go on through the setlist');
      /* stored again before it is closed, so closing has something to take away */
      await waitFor(async () => JSON.parse((await state(page)).stored || 'null')?.qi === 3, 'the next song was not stored');
      await page.goBack();
      await waitFor(async () => !(await state(page)).viewer, async () => 'Back did not close the song: ' + show(await state(page)));
      await sleep(300);
      assert(page.url().startsWith(s.base), 'Back left the app: ' + page.url());
      st = await state(page);
      assert(st.stored === null && st.entry === null, 'after Back something is left: ' + show(st));
      await page.close();
      await onLibrary(await launch(s), 'a song closed with Back, then the app closed');
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
  {name: 'reopen 2: a plain reload brings the song back; a pedal key gives it its entry; the Back button as the first tap just closes it; in the installed app the first tap goes full screen', async run(ctx){
    const s = await start(ctx, () => {
      if(!sessionStorage.getItem('installed')) return;
      const mm = window.matchMedia.bind(window);
      window.matchMedia = q => /display-mode:\s*standalone/.test(q) ? {matches: true, media: q, addEventListener(){}, removeEventListener(){}, addListener(){}, removeListener(){}} : mm(q);
    });
    try{
      await toPageTwo(s);
      const {page} = s;
      await reload(page);
      await at(page, s.ids.titles.three, 'Page 2 of 3', 'after a plain reload');
      assert((await state(page)).entry === null, 'an entry with no tap: ' + show(await state(page)));
      await page.keyboard.press('ArrowRight');
      await at(page, s.ids.titles.three, 'Page 3 of 3', 'the first key did not turn the page');
      await waitFor(async () => (await state(page)).entry === 'viewer', async () => 'the first key pushed no entry: ' + show(await state(page)));
      /* the Back button as the very first tap after it was put back */
      await sleep(3400);
      await reload(page);
      await at(page, s.ids.titles.three, 'Page 3 of 3', 'after a second reload');
      await page.click('#vBack');
      await waitFor(async () => { const st = await state(page); return !st.viewer && st.entry === null; },
        async () => 'the Back button as the first tap: ' + show(await state(page)));
      await sleep(500);
      assert(page.url().startsWith(s.base) && (await state(page)).stored === null && !(await state(page)).fs, 'after the Back button: ' + show(await state(page)));
      /* the installed app */
      await toPageTwo(s);
      await page.evaluate(() => sessionStorage.setItem('installed', '1'));
      await reload(page);
      await at(page, s.ids.titles.three, 'Page 2 of 3', 'installed: after a reload');
      assert(!(await state(page)).fs, 'setup: full screen with no tap');
      await page.mouse.click(400, 700);                       // the middle of the page: shows or hides the bar
      await waitFor(async () => (await state(page)).fs, async () => 'installed: the first tap did not go full screen: ' + show(await state(page)));
      assert(await page.locator('#viewer.hide').count() === 1, 'installed: the first tap did not do its own job (hide the bar)');
      await sleep(600);                                        // full screen is in place
      await page.mouse.click(400, 700);                        // the bar back
      await page.click('#vBack');
      await waitFor(async () => !(await state(page)).viewer && !(await state(page)).fs, async () => 'installed: Back did not close the song and leave full screen: ' + show(await state(page)));
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
  {name: 'reopen 3: the Library as before when it is over 6 hours old, damaged, names a song that is gone, the app was closed within 3 s, or something was shared to it; going to the background stores the time', async run(ctx){
    const s = await start(ctx);
    try{
      await toPageTwo(s);
      const good = JSON.parse((await state(s.page)).stored);
      /* the app goes to the background: the time is stored again */
      await s.page.evaluate(k => { const r = JSON.parse(localStorage.getItem(k)); r.t -= 3600e3; localStorage.setItem(k, JSON.stringify(r));
        Object.defineProperty(document, 'visibilityState', {value: 'hidden', configurable: true}); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState; }, KEY);
      assert(Date.now() - JSON.parse((await state(s.page)).stored).t < 10000, 'going to the background did not store the time again');
      await s.page.click('#vBack');
      /* a start with `text` stored */
      const tryWith = async (text, what, query) => {
        await s.page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, text]);
        await s.page.close();
        await onLibrary(await launch(s, query), what);
      };
      const with_ = over => JSON.stringify({...good, t: Date.now(), ...over});
      /* the control: the same hand-written text, unchanged, does open the song */
      await s.page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, with_({t: Date.now() - 5.9 * HOUR})]);
      await s.page.close();
      await at(await launch(s), s.ids.titles.three, 'Page 2 of 3', 'under 6 hours old');
      await s.page.click('#vBack');
      await tryWith(with_({t: Date.now() - 6 * HOUR - 60e3}), 'over 6 hours old');
      await tryWith(with_({t: Date.now() + HOUR}), 'a time in the future');
      await tryWith('garbage{', 'text that is not JSON');
      await tryWith('null', 'null');
      await tryWith(with_({queue: 7}), 'a queue that is not a list');
      await tryWith(with_({queue: []}), 'an empty queue');
      await tryWith(with_({queue: [...good.queue, null]}), 'an entry that is nothing');
      await tryWith(with_({queue: [{type: 'break', id: 'x', name: 'Only a break'}], qi: 0}), 'no song in it');
      await tryWith(with_({queue: [...good.queue, {type: 'song', id: 'nosuchsong'}]}), 'a song the library does not have');
      await tryWith(with_({queue: [...good.queue, {type: 'break', id: 'x', name: {}}]}), 'a break with no name');
      await tryWith(with_({qi: 9}), 'a place past the end');
      await tryWith(with_({qi: '2'}), 'a place that is not a number');
      await tryWith(with_({page: 0}), 'page 0');
      await tryWith(with_({page: 1.5}), 'half a page');
      await tryWith(with_({}), 'something shared to the app', '?shared=1');
      /* a song deleted since */
      await s.page.evaluate(async id => { const st = await import('./js/store.js'); await st.markDeleted('songs', id); }, s.ids.one);
      await tryWith(with_({}), 'a song of the setlist was deleted');
      /* closed within 3 seconds of opening */
      await s.page.click('#tLib');
      await s.page.locator(`#libList [data-open="${s.ids.two}"]`).click();
      await s.page.waitForSelector('#viewer.on #stage .sheet');
      await sleep(600);
      assert((await state(s.page)).stored === null, 'stored sooner than 3 s after the page showed: ' + (await state(s.page)).stored);
      await s.page.close();
      await onLibrary(await launch(s), 'closed within 3 s of opening');
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
  {name: 'reopen 4: a second window leaves alone the song another window has open; once that window is gone the next start opens it', async run(ctx){
    const s = await start(ctx);
    try{
      await toPageTwo(s);
      const first = s.page;
      const second = await launch(s);
      let st = await state(second);
      assert(!st.viewer && st.lib, 'the second window opened the song the first one has open: ' + show(st));
      assert(st.stored !== null, 'the second window took away what the first one stored');
      await second.close(); await first.close();
      await at(await launch(s), s.ids.titles.three, 'Page 2 of 3', 'after both windows were closed');
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
  {name: 'reopen 5: a song the app put back by itself (also after an update reload) is not stored again until a tap or key, so a chart that closes the app comes back once; a tap or a pedal key stores it 3 s later', async run(ctx){
    const s = await start(ctx);
    /* the app goes to the background */
    const hide = page => page.evaluate(() => { Object.defineProperty(document, 'visibilityState', {value: 'hidden', configurable: true}); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState; });
    const putBack = async (line, what) => { await s.page.close(); const page = await launch(s); await at(page, s.ids.titles.three, line, what); return page; };
    const storedAt = (page, n) => waitFor(async () => { const r = JSON.parse((await state(page)).stored || 'null'); return r && r.qi === 2 && r.page === n; },
      async () => `page ${n} was not stored: ` + show(await state(page)), 6000);
    try{
      await toPageTwo(s);
      let page = await putBack('Page 2 of 3', 'put back');
      await sleep(4000);                                       // nobody touches it
      assert((await state(page)).stored === null, 'a song nobody touched was stored again: ' + show(await state(page)));
      await hide(page);
      assert((await state(page)).stored === null, 'going to the background stored a song nobody touched: ' + show(await state(page)));
      await page.close();
      await onLibrary(await launch(s), 'put back, not touched, the app closed again');
      /* a tap that turns nothing (the middle of the page) */
      await toPageTwo(s);
      page = await putBack('Page 2 of 3', 'put back, before the tap');
      await sleep(3600);
      await page.mouse.click(400, 700);
      await hide(page);
      assert((await state(page)).stored === null, 'stored at once after the tap: the 3 s did not start anew: ' + show(await state(page)));
      await storedAt(page, 2);
      page = await putBack('Page 2 of 3', 'closed after the tap');
      /* a pedal key, which turns the page */
      await page.keyboard.press('ArrowRight');
      await at(page, s.ids.titles.three, 'Page 3 of 3', 'the pedal did not turn');
      await storedAt(page, 3);
      page = await putBack('Page 3 of 3', 'closed after the pedal turn');
      /* put back after an update reload: the same rule */
      await page.evaluate(q => sessionStorage.setItem('ss-resume', JSON.stringify({queue: q, qi: 2, page: 3})),
        [{type: 'song', id: s.ids.one}, {type: 'break', id: 'brk1', name: 'Half time'}, {type: 'song', id: s.ids.three}, {type: 'song', id: s.ids.two}]);
      await reload(page);
      await at(page, s.ids.titles.three, 'Page 3 of 3', 'after an update reload');
      await sleep(4000);
      assert((await state(page)).stored === null, 'put back after an update reload and not touched, it was stored: ' + show(await state(page)));
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
  {name: 'reopen 6: where the browser counts a tap only at its end (Safari), the first tap still gives the song its one history entry and full screen once; a pedal key it does not count still has the song stored', async run(ctx){
    /* this browser made to answer as the other one: after `picky` is set, a press is counted at touchend or click only */
    const s = await start(ctx, () => {
      if(!sessionStorage.getItem('picky')) return;
      const mm = window.matchMedia.bind(window);
      window.matchMedia = q => /display-mode:\s*standalone/.test(q) ? {matches: true, media: q, addEventListener(){}, removeEventListener(){}, addListener(){}, removeListener(){}} : mm(q);
      Object.defineProperty(Navigator.prototype, 'userActivation', {configurable: true, get: () => ({isActive: ['touchend', 'click'].includes(window.event?.type), hasBeenActive: true})});
      window.__fs = 0;
      Element.prototype.requestFullscreen = () => { window.__fs++; return Promise.resolve(); };
    });
    try{
      await toPageTwo(s);
      await s.page.evaluate(() => sessionStorage.setItem('picky', '1'));
      await reload(s.page);
      await at(s.page, s.ids.titles.three, 'Page 2 of 3', 'after a reload');
      const fs0 = await s.page.evaluate(() => window.__fs);      // the start asks too, with no tap (refused by a real browser)
      await s.page.touchscreen.tap(400, 700);                  // the middle of the page: shows or hides the bar
      await waitFor(async () => (await state(s.page)).entry === 'viewer', async () => 'a tap counted only at its end pushed no entry: ' + show(await state(s.page)));
      await sleep(700);
      const got = await s.page.evaluate(() => ({fs: window.__fs, depth: history.state && history.state.d, hidden: document.querySelector('#viewer').classList.contains('hide')}));
      assert(got.fs - fs0 === 1 && got.depth === 1 && got.hidden, `the one tap: full screen asked ${got.fs - fs0} times, history depth ${got.depth}, bar hidden ${got.hidden}`);
      /* a pedal key this browser counts for nothing */
      await waitFor(async () => (await state(s.page)).stored !== null, 'the tap did not have the song stored', 6000);
      await reload(s.page);
      await at(s.page, s.ids.titles.three, 'Page 2 of 3', 'after a second reload');
      await sleep(3600);
      await s.page.keyboard.press('ArrowRight');
      await at(s.page, s.ids.titles.three, 'Page 3 of 3', 'the pedal did not turn');
      await waitFor(async () => JSON.parse((await state(s.page)).stored || 'null')?.page === 3, async () => 'the page the pedal turned to was not stored: ' + show(await state(s.page)), 6000);
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
];
