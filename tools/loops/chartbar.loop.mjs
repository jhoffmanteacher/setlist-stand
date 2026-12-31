/*
 * chart bar: the tablet's own bar at the foot of the screen (Android's Back, Home and app icons) (Jonathan, 2026-12-13: "It shouldn't
 * be there when I'm displaying a PDF, but on every other page it should be"). The manifest asks for "standalone" (the bar always
 * there; "fullscreen" hid it and let it pop back as he tapped around), and opening a chart in the INSTALLED app asks for full screen,
 * which hides it, until the song closes. Chromium cannot be installed here, so the installed app is made by answering
 * matchMedia('(display-mode: standalone)') with true before the app loads; everything else runs for real. Read from the page:
 *   - the manifest says display "standalone" and has no display_override that asks for full screen;
 *   - installed: opening a chart from the Library goes full screen at once; Back leaves it (the bar is back on the Library); a
 *     second chart goes full screen again; the Full screen button then leaves it and the song stays open;
 *   - in a browser tab: opening a chart does NOT go full screen (the Full screen button is the choice there), and the button still does;
 *   - back after the screen was off or another app was in front: the chart is still open (chart bar 5);
 *   - nothing stored changes; no page errors.
 */
import fs from 'node:fs';
import path from 'node:path';
import {FIX, ROOT, assert, sleep, snapshot, diff, normalise} from './harness.mjs';
/* At 800 px wide the bar's Full screen button sits in the Tools box (Jonathan, 2026-12-21): the item is named for what it will do, and runs
   in the very tap, which full screen needs. */
async function fullButton(page, label){
  await page.click('#vMore'); await page.locator('.modal.menubox').waitFor();
  const got = await page.locator('.modal.menubox [data-item="#vFull"] b').textContent();
  assert(got === label, `the Tools box names Full screen "${got}", expected "${label}"`);
  await page.locator('.modal.menubox [data-item="#vFull"]').click();
}

const SONGS = ['one-page.pdf', 'two-page.pdf'];
const fsState = page => page.evaluate(() => ({fs: !!(document.fullscreenElement || document.webkitFullscreenElement), open: document.querySelector('#viewer').classList.contains('on')}));
async function setUp(ctx, installed){
  const s = await ctx.session({viewport: {width: 800, height: 1280}, hasTouch: true});
  const {page} = s;
  if(installed) await page.addInitScript(() => {
    const mm = window.matchMedia.bind(window);
    window.matchMedia = q => /display-mode:\s*standalone/.test(q) ? {matches: true, media: q, onchange: null, addEventListener(){}, removeEventListener(){}, addListener(){}, removeListener(){}} : mm(q);
  });
  await s.goto();
  await page.click('#tLib');
  await page.setInputFiles('#file', SONGS.map(f => path.join(FIX, f)));
  await page.waitForFunction(n => document.querySelectorAll('#libList [data-open]').length === n, SONGS.length, {timeout: 15000});
  return s;
}
const openRow = async (page, i) => { await page.locator('#libList [data-open]').nth(i).click(); await page.locator('#stage canvas').first().waitFor(); await sleep(300); };
const back = async page => { await page.click('#vBack'); await page.waitForFunction(() => !document.querySelector('#viewer').classList.contains('on')); await sleep(300); };

export const loops = [
  {name: 'chart bar 1: the manifest keeps the tablet\'s own bar (standalone, not fullscreen)', async run(){
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8'));
    assert(m.display === 'standalone', 'manifest display is ' + m.display);
    assert(!(m.display_override || []).some(d => d === 'fullscreen'), 'display_override asks for full screen: ' + JSON.stringify(m.display_override));
  }},
  {name: 'chart bar 2: installed app: a chart hides the bar (full screen), every other screen has it', async run(ctx){
    const s = await setUp(ctx, true), {page} = s;
    try{
      const before = normalise(await snapshot(page));
      let st = await fsState(page);
      assert(!st.fs, 'the Library is full screen (the bar is hidden) before any chart opened');
      await openRow(page, 0);
      st = await fsState(page);
      assert(st.open && st.fs, 'opening a chart in the installed app did not go full screen: ' + JSON.stringify(st));
      await back(page);
      st = await fsState(page);
      assert(!st.fs, 'Back to the Library left full screen on (the bar stays hidden)');
      await openRow(page, 1);
      assert((await fsState(page)).fs, 'the second chart did not go full screen');
      await fullButton(page, 'Leave full screen'); await sleep(500);
      st = await fsState(page);
      assert(st.open && !st.fs, 'the Full screen button did not leave full screen, or closed the song: ' + JSON.stringify(st));
      await back(page);
      const d = diff(before, normalise(await snapshot(page)));
      assert(!d.length, 'opening charts changed the library: ' + d.join('; '));
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
  {name: 'chart bar 3: in a browser tab a chart does not go full screen by itself; the Full screen button still does', async run(ctx){
    const s = await setUp(ctx, false), {page} = s;
    try{
      await openRow(page, 0);
      let st = await fsState(page);
      assert(st.open && !st.fs, 'a chart in a browser tab went full screen by itself: ' + JSON.stringify(st));
      await fullButton(page, 'Full screen'); await sleep(500);
      assert((await fsState(page)).fs, 'the Full screen button did not go full screen in a browser tab');
      await back(page);
      st = await fsState(page);
      assert(!st.fs, 'closing the song left full screen on');
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
  {name: 'chart bar 4: installed app: full screen ending by itself (Android\'s Back) closes the song in that one step, never two', async run(ctx){
    const s = await setUp(ctx, true), {page} = s;
    const hist = () => page.evaluate(() => ({url: location.href, len: history.length, ss: history.state && history.state.ss || null}));
    const gone = what => page.waitForFunction(() => !document.querySelector('#viewer').classList.contains('on'), null, {timeout: 3000}).catch(() => { throw new Error(what); });
    try{
      const start = await hist();
      /* Android's Back in full screen: full screen ends, no history step */
      await openRow(page, 0);
      assert((await fsState(page)).fs && (await hist()).ss === 'viewer', 'the chart did not open full screen with its own history entry');
      await page.evaluate(() => document.exitFullscreen());
      await gone('full screen ended by itself and the song stayed open (it would take a second Back)');
      await sleep(400);
      let h = await hist();
      assert(h.url === start.url && h.ss === null && !(await fsState(page)).fs, 'after the one Back: ' + JSON.stringify(h));
      /* a browser that ends full screen AND steps back: still one step, the app is not left */
      await openRow(page, 1);
      await page.evaluate(() => { document.exitFullscreen(); history.back(); });
      await gone('full screen ended with a history step and the song stayed open');
      await sleep(800);
      h = await hist();
      assert(h.url === start.url && h.ss === null, 'Back with full screen took two steps (the app was left?): ' + JSON.stringify(h));
      assert(await page.locator('#libList [data-open]').count() === SONGS.length, 'the Library is not showing after Back');
      /* the app going to the background ends full screen too: the song stays */
      await openRow(page, 0);
      await page.evaluate(() => { Object.defineProperty(document, 'hidden', {configurable: true, get: () => true}); document.dispatchEvent(new Event('visibilitychange')); document.exitFullscreen(); });
      await sleep(800);
      await page.evaluate(() => { delete document.hidden; });
      assert((await fsState(page)).open, 'the song closed when full screen ended because the app went to the background');
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
  /* The order a real Android tablet gives (2026-12-30): the page is hidden, stays away for a while, and Chromium sends
     fullscreenchange only once the page is visible again, right before or right after its visibilitychange. */
  {name: 'chart bar 5: installed app: back after the screen was off or another app was in front, the chart is still open on its page; a Back still closes it in one', async run(ctx){
    const s = await setUp(ctx, true), {page} = s;
    const hist = () => page.evaluate(() => ({url: location.href, len: history.length, ss: history.state && history.state.ss || null}));
    const pageLine = () => page.locator('#vSub').textContent();
    try{
      const start = await hist();
      for(const order of ['fullscreenchange first', 'visibilitychange first']){
        await openRow(page, 1);
        await page.keyboard.press('ArrowRight'); await sleep(400);
        const was = await hist();
        assert((await fsState(page)).fs && was.ss === 'viewer' && (await pageLine()).includes('Page 2 of 2'), `setup (${order}): ` + JSON.stringify(was) + ' ' + await pageLine());
        await page.evaluate(() => { Object.defineProperty(document, 'hidden', {configurable: true, get: () => true}); document.dispatchEvent(new Event('visibilitychange')); });
        await sleep(2000);                       // away for longer than the app's 1.5 s
        await page.evaluate(async order => {
          const ended = new Promise(r => document.addEventListener('fullscreenchange', r, {once: true}));
          const shown = () => document.dispatchEvent(new Event('visibilitychange'));
          delete document.hidden;
          if(order === 'visibilitychange first') shown();
          document.exitFullscreen();
          await ended;
          if(order === 'fullscreenchange first') shown();
        }, order);
        await sleep(900);
        const st = await fsState(page), h = await hist();
        assert(st.open, `back after being away (${order}): the chart had closed`);
        assert((await pageLine()).includes('Page 2 of 2'), `back after being away (${order}): not on its page: ` + await pageLine());
        assert(h.ss === 'viewer' && h.len === was.len && h.url === was.url, `back after being away (${order}): the history entry is gone: ` + JSON.stringify([was, h]));
        await back(page);
      }
      /* a real Back in full screen (no visibility change near it): one press */
      await openRow(page, 1);
      await sleep(1700);
      await page.evaluate(() => document.exitFullscreen());
      await page.waitForFunction(() => !document.querySelector('#viewer').classList.contains('on'), null, {timeout: 3000})
        .catch(() => { throw new Error('a Back in full screen after the app had been away left the song open (it would take a second Back)'); });
      await sleep(400);
      const h = await hist();
      assert(h.url === start.url && h.ss === null, 'after the one Back: ' + JSON.stringify(h));
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
];
