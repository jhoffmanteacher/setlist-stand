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
 *   - nothing stored changes; no page errors.
 */
import fs from 'node:fs';
import path from 'node:path';
import {FIX, ROOT, assert, sleep, snapshot, diff, normalise} from './harness.mjs';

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
      await page.click('#vFull'); await sleep(500);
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
      await page.click('#vFull'); await sleep(500);
      assert((await fsState(page)).fs, 'the Full screen button did not go full screen in a browser tab');
      await back(page);
      st = await fsState(page);
      assert(!st.fs, 'closing the song left full screen on');
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
];
