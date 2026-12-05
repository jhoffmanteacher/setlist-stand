/*
 * phone zoom: pinch to zoom a chart on a phone (Jonathan, 2026-12-05: "add zoom for phone view of pdfs"; js/zoom.js).
 *
 * A library restored from a backup built here (a three-page song with a tablet's red pen stroke on page 1). Each case opens the song
 * through its REAL row and reads the SCREEN.
 *   - phone zoom <size> (390x844, 844x390): two fingers spread apart on the page zoom it in (the stage is scaled, the page under the fingers
 *     stays under them, Fit page shows, the page line is unchanged, no turn); once they rest, each page on screen is drawn again sharper (a
 *     canvas with more pixels than the kept one, the tablet's stroke still drawn); one finger then moves the page and never turns it, and it
 *     never leaves a dark gap at an edge; Fit page puts the whole page back and lets the sharper canvases go (emptied); a tap on the right
 *     edge while zoomed turns the page AND shows it whole; pinching back in below the page's size shows it whole; nothing stored changes.
 *     Fingers are PointerEvents sent to the stage (WebKit too).
 *   - phone zoom touch (Chromium): the same pinch made with real touches through the DevTools protocol zooms the chart, not the browser page.
 *   - phone zoom tablet: on a tablet two fingers do not zoom (the tablet keeps its gestures).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {FIX, TMP, assert, sleep, sha256, snapshot, diff, normalise, restoreZip, JSZip, WEBKIT} from './harness.mjs';

const T = 1700000000000;

async function backupFile(){
  const zip = new JSZip();
  const b = Buffer.concat([fs.readFileSync(path.join(FIX, 'three-page.pdf')), Buffer.from('\n% phonezoom\n')]);
  zip.file('files/pz1.pdf', b);
  const songs = [{id: 'pz1', title: 'Autumn Leaves - Kosma', song: 'Autumn Leaves', artist: 'Kosma', version: '', archived: false, colls: [], pages: 3, hash: sha256(b), added: T, updated: T}];
  const stroke = {id: 'pzs1', t: 'pen', c: '#d62828', w: .005, p: [[.1, .5], [.5, .5], [.9, .5], [.9, .55], [.1, .55]], updated: T};
  zip.file('library.json', JSON.stringify({app: 'setlist-stand', version: 3, saved: new Date().toISOString(), songs, sets: [], colls: [], ink: {'pz1:1': {updated: T, strokes: [stroke]}}}));
  const f = path.join(TMP, 'phonezoom-backup.zip');
  await fsp.writeFile(f, await zip.generateAsync({type: 'nodebuffer'}));
  return f;
}

const sub = page => page.locator('#vSub').textContent();
async function waitFor(fn, msg, ms = 6000){
  const end = Date.now() + ms;
  while(Date.now() < end){ if(await fn()) return; await sleep(100); }
  throw new Error(typeof msg === 'function' ? await msg() : msg);
}
async function openSong(page){
  await page.click('#tLib');
  await page.locator('#libList [data-open="pz1"]').click();
  await waitFor(async () => (await page.locator('#viewer.on').count()) && /Page 1/.test(await sub(page)), 'the song did not open');
  await page.locator('#stage .sheet').first().waitFor();
  await sleep(600);
}
/* the zoom as drawn: the stage's scale and shift from its computed transform, Fit page, the sheets' boxes on screen */
const state = page => page.evaluate(() => {
  const st = document.querySelector('#stage'), t = getComputedStyle(st).transform, m = t && t !== 'none' ? new DOMMatrix(t) : new DOMMatrix();
  const sheets = [...st.querySelectorAll('.sheet')].map(sh => {
    const r = sh.getBoundingClientRect(), base = sh.querySelector('canvas:not(.sharp):not(.ink)'), sharp = sh.querySelector('canvas.sharp');
    return {l: r.left, t: r.top, w: r.width, h: r.height, base: base ? base.width * base.height : 0, sharp: sharp ? sharp.width * sharp.height : 0};
  });
  const sr = st.getBoundingClientRect(), vb = st.offsetTop;
  return {z: m.a, x: m.e, y: m.f, fit: !document.querySelector('#vFit').hidden && document.querySelector('#vFit').getBoundingClientRect().width > 0,
    sheets, stage: {l: sr.left, t: sr.top, r: sr.right, b: sr.bottom}, top: vb, W: innerWidth, H: innerHeight};
});
/* fingers as pointer events on the stage: each step moves every finger in a straight line from its start to its end */
async function fingers(page, paths, steps = 8, lift = true){
  await page.evaluate(([paths, steps, lift]) => {
    const st = document.querySelector('#stage');
    const ev = (type, i, x, y) => st.dispatchEvent(new PointerEvent(type, {pointerId: 40 + i, pointerType: 'touch', isPrimary: i === 0, bubbles: true, cancelable: true, clientX: x, clientY: y}));
    paths.forEach(([x0, y0], i) => ev('pointerdown', i, x0, y0));
    for(let s = 1; s <= steps; s++) paths.forEach(([x0, y0, x1, y1], i) => ev('pointermove', i, x0 + (x1 - x0) * s / steps, y0 + (y1 - y0) * s / steps));
    if(lift) paths.forEach(([, , x1, y1], i) => ev('pointerup', i, x1, y1));
  }, [paths, steps, lift]);
}
/* two fingers spread from d0 to d1 apart, centred on (cx, cy) */
const pinch = (page, cx, cy, d0, d1) => fingers(page, [[cx - d0 / 2, cy, cx - d1 / 2, cy], [cx + d0 / 2, cy, cx + d1 / 2, cy]]);
/* the point of the page (as a fraction of the first sheet) at a point on the screen */
const pageAt = (s, x, y) => ({u: (x - s.sheets[0].l) / s.sheets[0].w, v: (y - s.sheets[0].t) / s.sheets[0].h});
const redInk = page => page.evaluate(() => {
  const cv = document.querySelector('#stage .sheet canvas.ink[data-pn="1"]'); if(!cv || !cv.width) return -1;
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0;
  for(let i = 0; i < d.length; i += 4) if(d[i + 3] > 100 && d[i] > 150 && d[i + 1] < 90 && d[i + 2] < 90) n++;
  return n;
});
/* the page covers the stage's area wherever the zoomed stage is: no dark gap at an edge (the stage box covers the area under the bar) */
function covers(s, tag){
  assert(s.stage.l <= 0.5 && s.stage.r >= s.W - 0.5 && s.stage.b >= s.H - 0.5 && s.stage.t <= s.top + 0.5, `the zoomed page left a gap at an edge ${tag}: ${JSON.stringify(s.stage)} on ${s.W}x${s.H}`);
}

export const loops = [
  ...[[390, 844], [844, 390]].map(([w, h]) => ({name: `phone zoom ${w}x${h}: two fingers zoom the chart, one moves it, Fit page and a turn show it whole`, async run(ctx){
    const s = await ctx.session({viewport: {width: w, height: h}, screen: {width: w, height: h}, isMobile: true, hasTouch: true, deviceScaleFactor: 2}), page = s.page;
    try{
      await s.goto(); await restoreZip(page, await backupFile());
      await page.evaluate(() => { try{ localStorage.setItem('ss-two', '0'); }catch(e){} });
      const before = normalise(await snapshot(page));
      await openSong(page);
      const s0 = await state(page), p0 = await sub(page);
      assert(Math.abs(s0.z - 1) < 1e-6 && !s0.fit, `the song opened zoomed or with Fit page showing: ${JSON.stringify(s0)}`);
      /* spread two fingers at a point on the page: it zooms about that point */
      const cx = s0.sheets[0].l + s0.sheets[0].w * .4, cy = s0.sheets[0].t + s0.sheets[0].h * .35, under = pageAt(s0, cx, cy);
      await pinch(page, cx, cy, 60, 150);
      const s1 = await state(page);
      assert(Math.abs(s1.z - 2.5) < .05, `spreading two fingers from 60 to 150 px apart did not zoom 2.5 times: ${s1.z}`);
      const now = pageAt(s1, cx, cy);
      assert(Math.abs(now.u - under.u) < .01 && Math.abs(now.v - under.v) < .01, `the page under the fingers moved away from them: ${JSON.stringify([under, now])}`);
      assert(s1.fit, 'Fit page is not showing while zoomed');
      assert(await sub(page) === p0, `a pinch turned the page: ${await sub(page)}`);
      covers(s1, 'after a pinch');
      /* resting: the page is drawn again with more pixels, and the tablet's mark still shows */
      await waitFor(async () => (await state(page)).sheets.every(x => x.sharp > x.base * 2), async () => `the zoomed page was not drawn again sharper: ${JSON.stringify((await state(page)).sheets)}`);
      assert(await redInk(page) > 20, 'the tablet\'s stroke is not drawn on the zoomed page');
      /* one finger moves the page, a long way: no turn, no gap */
      for(const [dx, dy] of [[-200, -300], [-160, 20], [600, 900], [-1500, -2000]]){
        const a = await state(page);
        await fingers(page, [[w / 2, h / 2, w / 2 + dx, h / 2 + dy]]);
        const b = await state(page);
        assert(b.x !== a.x || b.y !== a.y, `one finger did not move the zoomed page (${dx}, ${dy})`);
        assert(await sub(page) === p0, `moving the zoomed page turned it: ${await sub(page)}`);
        assert(Math.abs(b.z - a.z) < 1e-6, 'moving the page changed the zoom');
        covers(b, `after moving it by ${dx}, ${dy}`);
      }
      /* Fit page: whole again, the sharper canvases gone and emptied */
      const sharpCv = await page.evaluateHandle(() => [...document.querySelectorAll('#stage canvas.sharp')]);
      await page.locator('#vFit').click();
      const s2 = await state(page);
      assert(Math.abs(s2.z - 1) < 1e-6 && s2.x === 0 && s2.y === 0 && !s2.fit, `Fit page did not show the whole page: ${JSON.stringify(s2)}`);
      assert(s2.sheets.every(x => !x.sharp), 'a sharper canvas is still on the page after Fit page');
      assert(await sharpCv.evaluate(a => a.length > 0 && a.every(c => !c.isConnected && c.width === 0 && c.height === 0)), 'the sharper canvases were not emptied after Fit page');
      assert(await sub(page) === p0, 'Fit page turned the page');
      /* zoomed, a tap on the right edge turns AND shows the next page whole */
      await pinch(page, w / 2, h / 2, 80, 200);
      assert((await state(page)).z > 2, 'the second pinch did not zoom');
      await page.touchscreen.tap(Math.round(w * .9), Math.round(h * .5));
      await waitFor(async () => await sub(page) !== p0, async () => `a tap on the right edge while zoomed did not turn the page: ${await sub(page)}`);
      await waitFor(async () => { const x = await state(page); return Math.abs(x.z - 1) < 1e-6 && !x.fit && x.sheets.length && x.sheets.every(y => !y.sharp); },
        async () => `the page after a turn is not shown whole: ${JSON.stringify(await state(page))}`);
      /* pinching back in below the page's size shows it whole (no smaller than the screen) */
      await pinch(page, w / 2, h / 2, 80, 160);
      assert((await state(page)).z > 1.9, 'the third pinch did not zoom');
      await pinch(page, w / 2, h / 2, 200, 60);
      const s3 = await state(page);
      assert(Math.abs(s3.z - 1) < 1e-6 && !s3.fit, `pinching back in did not show the whole page: ${JSON.stringify(s3)}`);
      /* and never further in than four times */
      await pinch(page, w / 2, h / 2, 20, 300);
      assert(Math.abs((await state(page)).z - 4) < 1e-6, `the zoom went past four times: ${(await state(page)).z}`);
      await page.keyboard.press('Escape');
      await waitFor(async () => !(await page.locator('#viewer.on').count()), 'Escape did not close the song');
      const d = diff(before, normalise(await snapshot(page)));
      assert(!d.length, 'zooming a song changed the library: ' + d.join('; '));
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
      console.log(`    ${w}x${h}: zoom ${s1.z.toFixed(2)}, page ${Math.round(s1.sheets[0].base / 1e3)}k px, Fit page and turns show it whole`);
    } finally { await s.close(); }
  }})),

  {name: 'phone zoom touch: a real two-finger pinch zooms the chart, not the browser page', async run(ctx){
    if(WEBKIT) return;               // the DevTools protocol is Chromium's
    const s = await ctx.session({viewport: {width: 390, height: 844}, screen: {width: 390, height: 844}, isMobile: true, hasTouch: true, deviceScaleFactor: 2}), page = s.page;
    try{
      await s.goto(); await restoreZip(page, await backupFile());
      await openSong(page);
      const p0 = await sub(page);
      const cdp = await page.context().newCDPSession(page);
      const pts = d => [{x: 195 - d / 2, y: 420, id: 1}, {x: 195 + d / 2, y: 420, id: 2}];
      await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: pts(60)});
      for(let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: pts(60 + 9 * i)});
      await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
      await sleep(300);
      const st = await state(page), vv = await page.evaluate(() => window.visualViewport ? visualViewport.scale : 1);
      assert(Math.abs(st.z - 2.5) < .1, `a real pinch did not zoom the chart: ${st.z}`);
      assert(Math.abs(vv - 1) < 1e-3, `the browser page itself zoomed (${vv})`);
      assert(await sub(page) === p0, 'a real pinch turned the page');
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},

  {name: 'phone zoom tablet: on a tablet two fingers do not zoom', async run(ctx){
    const s = await ctx.session({viewport: {width: 1280, height: 800}, hasTouch: true}), page = s.page;
    try{
      await s.goto(); await restoreZip(page, await backupFile());
      await openSong(page);
      await pinch(page, 640, 400, 80, 300);
      const st = await state(page);
      assert(Math.abs(st.z - 1) < 1e-6 && !st.fit, `a pinch zoomed on a tablet: ${JSON.stringify(st)}`);
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
];
