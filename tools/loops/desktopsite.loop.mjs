/*
 * desktop site: Chrome's "Desktop site" on a phone (Jonathan, 2026-12-12: the app was tiny on his Android phone and charts sat off centre,
 * and his screenshot showed the tablet layout on a 1080 px phone screen). With it on, Chrome lays the page out about 980 px wide on a
 * ~412 px screen, so the phone layout never applies and no page can switch it off: js/desktopmode.js shows a note that says how.
 * Read from the SCREEN in a Chromium context whose window is wider than its `screen`, the way Desktop site makes it:
 *   - a phone screen (412x915) with a 980 px window, upright, and (915x412) with a 980 px window sideways: the note is on screen, at the top,
 *     and names Desktop site; it stays after a reload; nothing stored changes;
 *   - an ordinary phone (412x915 window and screen), an iPad (1024x1366), an iPad in Split View (390 px window, 1024x1366 screen) and a
 *     computer-sized window on a tablet screen (1280x800): no note.
 */
import {assert, sleep, snapshot, diff, normalise} from './harness.mjs';

const noteShown = page => page.evaluate(() => {
  const e = document.getElementById('deskNote'); if(!e || e.hidden) return null;
  const r = e.getBoundingClientRect(); return {top: r.top, h: r.height, w: r.width, text: e.textContent};
});
const CASES = [
  ['phone, Desktop site, upright', {width: 980, height: 2176}, {width: 412, height: 915}, true],
  ['phone, Desktop site, sideways', {width: 980, height: 441}, {width: 915, height: 412}, true],
  ['phone', {width: 412, height: 915}, {width: 412, height: 915}, false],
  ['iPad', {width: 1024, height: 1366}, {width: 1024, height: 1366}, false],
  ['iPad in Split View', {width: 390, height: 1366}, {width: 1024, height: 1366}, false],
  ['tablet', {width: 1280, height: 800}, {width: 1280, height: 800}, false],
];
export const loops = CASES.map(([name, viewport, screen, want]) => ({name: `desktop site ${name}: ${want ? 'a note says how to turn Desktop site off' : 'no note'}`, async run(ctx){
  const s = await ctx.session({viewport, screen, hasTouch: true}), page = s.page;
  try{
    await s.goto(); await page.locator('#tLib').waitFor(); await sleep(400);
    const before = normalise(await snapshot(page));
    const n = await noteShown(page);
    if(!want){ assert(!n, `a Desktop site note shows on a ${name}: ${JSON.stringify(n)}`); }
    else {
      assert(n && n.h > 0 && n.top >= -0.5 && n.top < 200 && n.w > viewport.width * .8, `no Desktop site note at the top on a ${name}: ${JSON.stringify(n)}`);
      assert(/Desktop site/.test(n.text), `the note does not name Desktop site: ${n.text}`);
      await page.reload(); await page.locator('#tLib').waitFor(); await sleep(400);
      assert(await noteShown(page), 'the note is gone after a reload');
    }
    const d = diff(before, normalise(await snapshot(page)));
    assert(!d.length, 'the note changed the library: ' + d.join('; '));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}}));
