/*
 * phone 2: the viewer on a phone (Part 2 of the phone-layout work, Jonathan, 2026-11-28; the rule is from 2026-11-23: on a phone the
 * viewer offers no Annotate and no Crop, and marks and crops made on a tablet still show).
 *
 * A library restored from a backup built here: a three-page song with a pen stroke on page 1 and a crop on page 2, and a setlist.
 * Each case opens the song through its REAL row and reads the SCREEN.
 *   - phone (isMobile, hasTouch, `screen` equal to the window) at 390x844, 360x640, 844x390 and 915x412:
 *       Annotate and Crop are not on the screen; every other top-bar button is fully on the screen, none overlaps another, and nothing
 *       covers it; no sideways scroll; the stroke made on a tablet is drawn (its red pixels are on the ink canvas); a tap on the right
 *       edge turns to page 2 and tucks the top bar away, a tap in the middle brings it back, a swipe turns back to page 1 and tucks it;
 *       Escape closes the song; nothing stored changed; no page errors.
 *   - a tablet in Split View (window 390x844, screen 1024x768): Annotate and Crop are offered, Annotate opens its tools.
 *   - a tablet (1280x800): Annotate and Crop are offered; an edge tap turns the page and the top bar STAYS (the gig behaviour).
 *   - phone 2 tools (Jonathan, 2026-12-21): a window narrower than 1024 px has ONE slim row: Back, the song's name whole, the arrows (44 px
 *     wide), Tools and keep-screen-on; Crop, Annotate, Two pages and Full screen are in the Tools box (only the ones the device offers:
 *     a phone held upright has Full screen only), each running the bar's own button; Escape closes the box; at 1024 and wider the bar is as it was
 *     with no Tools button. While Annotate is on the music ends at the top of the tool bar (and takes the full height again when it is off),
 *     and a finger swipe with Finger draws off turns no page (an edge tap still does) and says why once.
 *   - phone 2 bar (Jonathan, 2026-12-04: the top bar hid the top of the music): on tablets both ways round, two pages and one,
 *     Split View and phones, every page drawn starts at or below the bar's bottom edge and ends on the screen, and the bar is
 *     slim (one row of 44 px buttons, at most 52 px, on a tablet as wide as an iPad); after a turn and with the bar tucked away the pages keep
 *     their size. SS_SHOTS=<dir> saves a screenshot of each.
 *   - phone 2 two pages (Jonathan, 2026-12-25): Two pages is offered only in a window wide enough for two (wider than 1.1 times its
 *     height), in the bar and in Tools; turning the window never changes the choice (aria-pressed, ss-two).
 *   - phone 2 on colours (Jonathan, 2026-12-25: red means a main action or a warning, never "on"): what is on in the viewer is not red and
 *     reads at 4.5:1 or better; the chosen pen, highlighter and thickness keep a dark fill with a white ring; the bar's height stays;
 *     the page line is 16 px.
 */
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import {FIX, TMP, assert, sleep, sha256, snapshot, diff, normalise, restoreZip, annotSettled, JSZip} from './harness.mjs';

const T = 1700000000000;
const RED = '#d62828';

async function backupFile(){
  const zip = new JSZip(), songs = [];
  const add = (id, song, artist, fix, pages, extra = {}) => {
    const b = Buffer.concat([fs.readFileSync(path.join(FIX, fix)), Buffer.from(`\n% phone2 ${id}\n`)]);
    zip.file(`files/${id}.pdf`, b);
    songs.push({id, title: `${song} - ${artist}`, song, artist, version: '', archived: false, colls: [], pages, hash: sha256(b), added: T, updated: T, ...extra});
  };
  add('p2a', 'Autumn Leaves', 'Kosma', 'three-page.pdf', 3, {crop: {all: null, pages: {'2': {x: .1, y: .1, w: .8, h: .6}}}});
  add('p2b', 'Blue Bossa', 'Dorham', 'two-page.pdf', 2);
  add('p2c', 'Late Train Home', 'The Lanterns', 'two-page.pdf', 2);      // a long name for the top bar (phone 2 tools)
  add('p2d', 'Misty', 'Garner', 'one-page.pdf', 1);                       // one page (phone 2 two pages)
  const stroke = {id: 'p2s1', t: 'pen', c: RED, w: .005, p: [[.1, .5], [.5, .5], [.9, .5], [.9, .55], [.1, .55]], updated: T};
  const ink = {'p2a:1': {updated: T, strokes: [stroke]}};
  const sets = [{id: 'p2set', name: 'Saturday', items: [{type: 'song', id: 'p2a'}, {type: 'song', id: 'p2b'}], colls: [], created: T, updated: T}];
  zip.file('library.json', JSON.stringify({app: 'setlist-stand', version: 3, saved: new Date().toISOString(), songs, sets, colls: [], ink}));
  const f = path.join(TMP, 'phone2-backup.zip');
  await fsp.writeFile(f, await zip.generateAsync({type: 'nodebuffer'}));
  return f;
}

const sub = page => page.locator('#vSub').textContent();
const barShown = page => page.evaluate(() => !document.querySelector('#viewer').classList.contains('hide'));
async function waitFor(fn, msg, ms = 6000){
  const end = Date.now() + ms;
  while(Date.now() < end){ if(await fn()) return; await sleep(100); }
  throw new Error(typeof msg === 'function' ? await msg() : msg);
}
/* the top bar's buttons as drawn: box, shown or not, and whether the button is what is at its centre */
const barGeo = page => page.evaluate(() => [...document.querySelectorAll('#vtop button')].map(b => {
  const r = b.getBoundingClientRect(), shown = r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== 'hidden';
  const c = shown ? document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2) : null;
  return {id: b.id, shown, l: r.left, t: r.top, r: r.right, b: r.bottom, hit: !!c && (c === b || b.contains(c))};
}));
/* red pixels on page 1's ink canvas */
const redInk = page => page.evaluate(() => {
  const cv = document.querySelector('#stage .sheet canvas.ink[data-pn="1"]'); if(!cv || !cv.width) return -1;
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0;
  for(let i = 0; i < d.length; i += 4) if(d[i + 3] > 100 && d[i] > 150 && d[i + 1] < 90 && d[i + 2] < 90) n++;
  return n;
});
async function openSong(page, id = 'p2a'){
  await page.click('#tLib');
  await page.locator(`#libList [data-open="${id}"]`).click();
  await waitFor(async () => (await page.locator('#viewer.on').count()) && /Page 1/.test(await sub(page)), 'the song did not open');
  await page.locator('#stage .sheet').first().waitFor();
  await sleep(600);
}
async function tapAt(page, fx, fy = .5){
  const W = await page.evaluate(() => innerWidth), H = await page.evaluate(() => innerHeight);
  await page.touchscreen.tap(Math.round(W * fx), Math.round(H * fy));
}
async function swipe(page, from, to){
  /* a finger's swipe through pointer events: the viewer reads pointerdown and pointerup on the stage */
  const H = await page.evaluate(() => innerHeight), W = await page.evaluate(() => innerWidth);
  await page.evaluate(([x0, x1, y]) => {
    const st = document.querySelector('#stage'), o = {pointerId: 77, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientY: y};
    st.dispatchEvent(new PointerEvent('pointerdown', {...o, clientX: x0}));
    st.dispatchEvent(new PointerEvent('pointermove', {...o, clientX: (x0 + x1) / 2}));
    st.dispatchEvent(new PointerEvent('pointerup', {...o, clientX: x1}));
  }, [Math.round(W * from), Math.round(W * to), Math.round(H / 2)]);
}

/* the Tools box: the ids of the bar buttons it offers, in order; the box is left open */
async function toolsItems(page){
  await page.click('#vMore'); await page.locator('.modal.menubox').waitFor();
  const ids = await page.locator('.modal.menubox [data-item]').evaluateAll(l => l.map(b => b.dataset.item));
  await page.keyboard.press('Escape'); await page.locator('.modal').waitFor({state: 'detached'});
  return ids;
}
async function pickTool(page, id){
  await page.click('#vMore'); await page.locator('.modal.menubox').waitFor();
  await page.locator(`.modal.menubox [data-item="${id}"]`).click(); await page.locator('.modal').waitFor({state: 'detached'});
}
const PHONES = [[390, 844], [360, 640], [844, 390], [915, 412]];
/* [name, window, screen (a phone when it is the window's size), two pages, the tallest bar allowed (a tablet: one row)] */
const BAR_CASES = [
  ['ipad landscape two', [1366, 1024], [1366, 1024], true, 52], ['ipad landscape one', [1366, 1024], [1366, 1024], false, 52],
  ['ipad portrait', [1024, 1366], [1024, 1366], true, 52], ['ipad 10 landscape', [1180, 820], [1180, 820], true, 52],
  ['android landscape', [1280, 800], [1280, 800], true, 52], ['android portrait', [800, 1280], [800, 1280], true, 52],
  ['split view', [390, 844], [1024, 768], true, 0], ['phone portrait', [390, 844], [390, 844], true, 0], ['phone landscape', [844, 390], [844, 390], true, 0],
];
/* the Two pages button: its hidden mark, on the screen or not, what it says, the pages drawn, and the stored choice */
const twoState = page => page.evaluate(() => {
  const b = document.querySelector('#v2up');
  return {hidden: b.hidden, shown: b.getClientRects().length > 0, pressed: b.getAttribute('aria-pressed'), pages: document.querySelectorAll('#stage .sheet').length, stored: localStorage.getItem('ss-two')};
});
async function twoIs(page, want, when){
  const same = async () => { const g = await twoState(page); return Object.keys(want).every(k => g[k] === want[k]); };
  await waitFor(same, async () => `${when}: ${JSON.stringify(await twoState(page))}, wanted ${JSON.stringify(want)}`);
  await sleep(350);                               // past the redraw that waits 150 ms: it stays so
  assert(await same(), `${when}, a moment later: ${JSON.stringify(await twoState(page))}, wanted ${JSON.stringify(want)}`);
}
async function turnTo(page, w, h){ await page.setViewportSize({width: w, height: h}); }

/* phone 2 on colours: the colours as drawn */
const rgba = text => { const n = (text.match(/[\d.]+/g) || []).map(Number); return {c: n.slice(0, 3), a: n.length > 3 ? n[3] : 1}; };
const lum = c => { const [r, g, b] = c.map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
const isRed = c => c[0] > 150 && c[1] < 100 && c[2] < 100;
const look = (page, sel) => page.locator(sel).evaluate(e => {
  const s = getComputedStyle(e);
  return {bg: s.backgroundColor, color: s.color, border: s.borderTopColor, shadow: s.boxShadow, size: s.fontSize, on: e.getAttribute('aria-pressed'), open: e.getAttribute('aria-expanded')};
});

const sheetGeo = page => page.evaluate(() => ({bar: document.querySelector('#vtop').getBoundingClientRect().bottom,
  sheets: [...document.querySelectorAll('#stage .sheet')].map(e => { const r = e.getBoundingClientRect(); return {t: r.top, b: r.bottom, l: r.left, r: r.right, w: r.width, h: r.height}; })}));

export const loops = [
  ...PHONES.map(([w, h]) => ({name: `phone 2 ${w}x${h}: the viewer on a phone has no Annotate or Crop, its bar fits, marks show, turns tuck the bar away`, async run(ctx){
    const s = await ctx.session({viewport: {width: w, height: h}, screen: {width: w, height: h}, isMobile: true, hasTouch: true, deviceScaleFactor: 2}), page = s.page;
    try{
      await s.goto(); await restoreZip(page, await backupFile());
      const before = normalise(await snapshot(page));
      await openSong(page);
      const g = await barGeo(page), by = id => g.find(b => b.id === id);
      assert(!by('vAnn').shown && !by('vCrop').shown, `Annotate or Crop is offered on a ${w}x${h} phone: ${JSON.stringify([by('vAnn'), by('vCrop')])}`);
      const shown = g.filter(b => b.shown);
      for(const id of ['vBack', 'vPrev', 'vNext']) assert(by(id).shown, `${id} is not on the screen at ${w}x${h}`);
      for(const b of shown){
        assert(b.l >= -0.5 && b.t >= -0.5 && b.r <= w + 0.5 && b.b <= h + 0.5, `${b.id} runs off a ${w}x${h} screen: ${JSON.stringify(b)}`);
        assert(b.hit, `${b.id} is covered at ${w}x${h}`);
      }
      for(let i = 0; i < shown.length; i++) for(let j = i + 1; j < shown.length; j++){
        const a = shown[i], c = shown[j];
        assert(a.r <= c.l + 0.5 || c.r <= a.l + 0.5 || a.b <= c.t + 0.5 || c.b <= a.t + 0.5, `${a.id} and ${c.id} overlap at ${w}x${h}`);
      }
      const sw = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert(sw <= 0, `the viewer scrolls sideways by ${sw} px at ${w}x${h}`);
      await waitFor(async () => await redInk(page) > 20, async () => `the stroke made on a tablet is not drawn on a ${w}x${h} phone (red pixels: ${await redInk(page)})`);
      /* a turn made on the page tucks the bar away; the middle brings it back */
      assert(await barShown(page), 'the top bar is not showing when the song opens');
      const p0 = await sub(page);
      await tapAt(page, .9);
      await waitFor(async () => await sub(page) !== p0, async () => `a tap on the right edge did not turn the page: ${await sub(page)}`);
      assert(!(await barShown(page)), `the top bar stayed over the chart after a turn on a ${w}x${h} phone`);
      await sleep(500);
      await tapAt(page, .5);
      await waitFor(() => barShown(page), 'a tap in the middle did not bring the top bar back');
      await sleep(500); await swipe(page, .2, .8);
      await waitFor(async () => await sub(page) === p0, async () => `a swipe did not turn back: ${await sub(page)}`);
      assert(!(await barShown(page)), 'the top bar stayed after a swipe on a phone');
      assert(by('vMore').shown, `Tools is not on the screen at ${w}x${h}`);
      if(!(await barShown(page))) await tapAt(page, .5);                    // the turns above tucked the bar away
      await waitFor(() => barShown(page), 'the top bar did not come back');
      const items = await toolsItems(page);
      const two = w > h * 1.1;          // held upright there is no room for two pages, so no button for it
      assert(items.includes('#v2up') === two && items.includes('#vFull') && !items.includes('#vAnn') && !items.includes('#vCrop'), `Tools on a ${w}x${h} phone holds ${JSON.stringify(items)} (${two ? 'Two pages and ' : 'no Two pages, '}Full screen, no Annotate or Crop)`);
      /* Annotate and Crop cannot be reached any other way: the hidden buttons do nothing when pressed */
      await page.evaluate(() => { document.querySelector('#vAnn').click(); document.querySelector('#vCrop').click(); });
      await sleep(400);
      assert(await page.locator('#tools').isHidden() && await page.locator('#cropper').isHidden(), 'Annotate or Crop opened on a phone');
      await page.keyboard.press('Escape');
      await waitFor(async () => !(await page.locator('#viewer.on').count()), 'Escape did not close the song');
      const d = diff(before, normalise(await snapshot(page)));
      assert(!d.length, 'opening and turning a song on a phone changed the library: ' + d.join('; '));
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
      console.log(`    ${w}x${h}: bar ${shown.map(b => b.id.slice(1)).join(' ')}, ${Math.round(Math.max(...shown.map(b => b.b)))} px high`);
    } finally { await s.close(); }
  }})),

  {name: 'phone 2 split view: a tablet in Split View (a phone-wide window on a tablet screen) still offers Annotate and Crop', async run(ctx){
    const s = await ctx.session({viewport: {width: 390, height: 844}, screen: {width: 1024, height: 768}, hasTouch: true}), page = s.page;
    try{
      await s.goto(); await restoreZip(page, await backupFile());
      await openSong(page);
      /* the narrow window keeps Annotate and Crop in the Tools box (the bar has no room for them beside the name) */
      assert(await page.locator('#vMore').isVisible(), 'a tablet in Split View has no Tools button');
      assert(JSON.stringify(await toolsItems(page)) === JSON.stringify(['#vCrop', '#vAnn', '#vFull', '#vPedal']), 'a tablet in Split View lost Annotate or Crop from Tools: ' + JSON.stringify(await toolsItems(page)));
      await pickTool(page, '#vAnn');
      await waitFor(async () => page.locator('#tools').isVisible(), 'Annotate did not open its tools in Split View');
      await page.locator('#tDone').click();
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},

  {name: 'phone 2 tablet: a tablet offers Annotate and Crop and keeps its top bar after a page turn', async run(ctx){
    const s = await ctx.session({viewport: {width: 1280, height: 800}, hasTouch: true}), page = s.page;
    try{
      await s.goto(); await restoreZip(page, await backupFile());
      await openSong(page);
      await page.evaluate(() => { try{ localStorage.setItem('ss-two', '0'); }catch(e){} });
      assert(await page.locator('#vAnn').isVisible() && await page.locator('#vCrop').isVisible(), 'a tablet lost Annotate or Crop');
      const p0 = await sub(page);
      await tapAt(page, .9);
      await waitFor(async () => await sub(page) !== p0, async () => `a tap on the right edge did not turn the page: ${await sub(page)}`);
      assert(await barShown(page), 'a page turn on a tablet hid the top bar (only a phone tucks it away)');
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},

  ...BAR_CASES.map(([name, [w, h], [sw, sh], two, maxBar]) => ({name: `phone 2 bar ${name} ${w}x${h}: the top bar never covers the music`, async run(ctx){
    const phone = sw === w && sh === h && Math.min(w, h) < 600;
    const s = await ctx.session({viewport: {width: w, height: h}, screen: {width: sw, height: sh}, isMobile: phone, hasTouch: true}), page = s.page;
    try{
      await s.goto(); await restoreZip(page, await backupFile());
      await page.evaluate(t => { try{ localStorage.setItem('ss-two', t ? '1' : '0'); }catch(e){} }, two);
      await page.reload(); await page.locator('#tLib').waitFor();
      await openSong(page);
      const check = async when => {
        const g = await sheetGeo(page);
        assert(g.sheets.length, `no page drawn ${when} (${name})`);
        for(const r of g.sheets){
          assert(r.t >= g.bar - 0.5, `the top bar (bottom ${g.bar}) covers the music ${when} on ${name} ${w}x${h}: page top ${r.t}`);
          assert(r.b <= h + 0.5 && r.l >= -0.5 && r.r <= w + 0.5, `a page runs off the screen ${when} on ${name} ${w}x${h}: ${JSON.stringify(r)}`);
        }
        return g;
      };
      const g0 = await check('when the song opens');
      if(maxBar) assert(g0.bar <= maxBar, `the top bar is ${g0.bar} px high on ${name} ${w}x${h} (at most ${maxBar}: one slim row)`);
      if(process.env.SS_SHOTS) await page.screenshot({path: path.join(process.env.SS_SHOTS, `bar-${name.replace(/ /g, '-')}-${w}x${h}.png`)});
      const p0 = await sub(page);
      await tapAt(page, .9);
      await waitFor(async () => await sub(page) !== p0, async () => `a tap on the right edge did not turn the page: ${await sub(page)}`);
      await sleep(400);
      const g1 = await check('after a page turn');
      /* tucked away (a phone after a turn; a tablet after a tap in the middle) the pages keep their size: nothing is drawn again */
      if(!(await page.evaluate(() => document.querySelector('#viewer').classList.contains('hide')))) await tapAt(page, .5);
      await waitFor(() => page.evaluate(() => document.querySelector('#viewer').classList.contains('hide')), 'the top bar did not tuck away');
      await sleep(400);
      const g2 = await check('with the bar tucked away');
      assert(g2.sheets[0].h === g1.sheets[0].h && g2.sheets[0].t === g1.sheets[0].t, `the page moved or changed size when the bar tucked away on ${name}: ${JSON.stringify([g1.sheets[0], g2.sheets[0]])}`);
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
      console.log(`    ${name} ${w}x${h}: bar ${Math.round(g0.bar)} px, page ${Math.round(g0.sheets[0].w)}x${Math.round(g0.sheets[0].h)} from ${Math.round(g0.sheets[0].t)}`);
    } finally { await s.close(); }
  }})),

  /* phone 2 tools (Jonathan, 2026-12-21): the top bar in a narrow window, the Tools box, the arrows */
  ...[['android portrait', [800, 1280], false], ['phone', [412, 915], true], ['tablet landscape', [1280, 800], false]].map(([name, [w, h], phone]) => ({name: `phone 2 tools ${name} ${w}x${h}: one slim row with the song's name, Tools holds the rest`, async run(ctx){
    const wide = w >= 1024;
    const s = await ctx.session({viewport: {width: w, height: h}, screen: {width: w, height: h}, isMobile: phone, hasTouch: true, deviceScaleFactor: phone ? 2 : 1}), page = s.page;
    try{
      await s.goto(); await restoreZip(page, await backupFile());
      await openSong(page, 'p2c');
      const g = await barGeo(page), by = id => g.find(b => b.id === id);
      const bar = await page.evaluate(() => document.querySelector('#vtop').getBoundingClientRect().height);
      assert(bar <= 52, `the top bar is ${bar} px high at ${w}x${h}: it wrapped to more than one row`);
      for(const id of ['vPrev', 'vNext']) assert(by(id).r - by(id).l >= 43.5, `${id} is only ${by(id).r - by(id).l} px wide at ${w}x${h} (at least 44)`);
      if(wide){
        assert(!by('vMore').shown, 'Tools shows in a window 1024 px wide or more');
        for(const id of ['vCrop', 'vAnn', 'v2up', 'vFull', 'vPedal']) assert(by(id).shown, `${id} is missing from the bar at ${w}x${h}`);
      } else {
        assert(by('vMore').shown && by('vAwake').shown, `Tools or keep-screen-on is missing at ${w}x${h}`);
        for(const id of ['vCrop', 'vAnn', 'v2up', 'vFull', 'vPedal']) assert(!by(id).shown, `${id} still sits in the bar at ${w}x${h}`);
        const ttl = await page.evaluate(() => { const b = document.querySelector('#vTitle'); return {text: b.textContent, sw: b.scrollWidth, cw: b.clientWidth}; });
        assert(ttl.text === 'Late Train Home - The Lanterns', `the title reads "${ttl.text}"`);
        if(!phone) assert(ttl.sw <= ttl.cw, `the song's name is cut at ${w}x${h}: "${ttl.text}" needs ${ttl.sw} px, has ${ttl.cw}`);
        else assert(ttl.cw >= 90, `the song's name has only ${ttl.cw} px on a ${w}x${h} phone`);
        /* the box: only what the device offers, each item runs the bar's own button, Escape closes it */
        const offers = phone ? ['#vFull', '#vPedal'] : ['#vCrop', '#vAnn', '#vFull', '#vPedal'];      // upright: no Two pages (see "phone 2 two pages")
        assert(JSON.stringify(await toolsItems(page)) === JSON.stringify(offers), `Tools offers ${JSON.stringify(await toolsItems(page))} at ${w}x${h}`);
        if(!phone){
          /* Annotate through Tools: its tool bar opens, and the back gesture / Escape closes it (one layer) */
          await pickTool(page, '#vAnn');
          await waitFor(() => page.locator('#tools').isVisible(), 'Annotate did not open from Tools');
          await page.keyboard.press('Escape');
          await waitFor(() => page.locator('#tools').isHidden(), 'Escape did not close Annotate');
          await pickTool(page, '#vCrop');
          await waitFor(() => page.locator('#cropper').isVisible(), 'Crop did not open from Tools');
          await page.click('#cropCancel'); await waitFor(() => page.locator('#cropper').isHidden(), 'Crop did not close');
        }
      }
      if(process.env.SS_SHOTS) await page.screenshot({path: path.join(process.env.SS_SHOTS, `tools-${name.replace(/ /g, '-')}-${w}x${h}.png`)});
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }})),

  {name: 'phone 2 tools annotate: a finger swipe turns no page, an edge tap does, and the music ends above the tool bar', async run(ctx){
    for(const [w, h] of [[1280, 800], [800, 1280]]){
      const s = await ctx.session({viewport: {width: w, height: h}, screen: {width: w, height: h}, hasTouch: true}), page = s.page;
      try{
        await s.goto(); await restoreZip(page, await backupFile());
        await page.evaluate(() => { try{ localStorage.setItem('ss-two', '0'); }catch(e){} });
        await page.reload(); await page.locator('#tLib').waitFor();
        await openSong(page, 'p2a');
        const geo = () => page.evaluate(() => {
          const st = document.querySelector('#stage').getBoundingClientRect(), t = document.querySelector('#tools'), tr = t.getBoundingClientRect();
          return {stage: {t: st.top, b: st.bottom}, tools: t.hidden ? null : {t: tr.top, b: tr.bottom}, vh: innerHeight,
            sheet: [...document.querySelectorAll('#stage .sheet')].map(e => { const r = e.getBoundingClientRect(); return {w: Math.round(r.width), h: Math.round(r.height), b: r.bottom}; })};
        });
        const g0 = await geo();
        assert(!g0.tools && Math.round(g0.stage.b) === g0.vh, `the stage does not reach the foot of the screen with Annotate off at ${w}x${h}: ${JSON.stringify(g0.stage)}`);
        /* Annotate on (through Tools when the window is narrow) */
        if(w >= 1024) await page.click('#vAnn'); else await pickTool(page, '#vAnn');
        await waitFor(() => page.locator('#tools').isVisible(), 'Annotate did not open');
        await waitFor(async () => { const g = await geo(); return g.tools && g.stage.b <= g.tools.t + 0.5 && g.sheet.length && g.sheet[0].b <= g.tools.t + 0.5; }, async () => `with Annotate on, the music does not end above the tool bar at ${w}x${h}: ${JSON.stringify(await geo())}`);
        const g1 = await geo();
        assert(g1.stage.b <= g1.tools.t + 0.5, `the stage (bottom ${g1.stage.b}) runs under the tool bar (top ${g1.tools.t}) at ${w}x${h}`);
        if(process.env.SS_SHOTS) await page.screenshot({path: path.join(process.env.SS_SHOTS, `annot-${w}x${h}.png`)});
        /* a finger swipe: no turn, one explanation */
        const p0 = await sub(page);
        await swipe(page, .8, .2);
        await waitFor(async () => /Finger draws/.test(await page.locator('#toast').textContent()), 'a finger swipe in Annotate said nothing about Finger draws');
        assert(await page.locator('#toast').textContent() === 'To draw with your finger, tap "Finger draws" first. The arrows turn pages.', 'the swipe hint reads: ' + await page.locator('#toast').textContent());
        await sleep(300);
        assert(await sub(page) === p0, `a finger swipe in Annotate turned the page: ${p0} -> ${await sub(page)}`);
        await swipe(page, .2, .8); await sleep(300);
        assert(await sub(page) === p0, 'a finger swipe to the right in Annotate turned the page');
        /* an edge tap still turns */
        await tapAt(page, .9);
        await waitFor(async () => await sub(page) !== p0, 'an edge tap in Annotate no longer turns the page');
        /* Annotate off: the full height again */
        await tapAt(page, .1);                                             // back to page 1 (page 2 has its own crop, so its size differs)
        await waitFor(async () => await sub(page) === p0, 'an edge tap in Annotate did not turn back');
        await page.click('#tDone');
        await waitFor(async () => { const g = await geo(); return !g.tools && Math.round(g.stage.b) === g.vh && g.sheet.length && g.sheet[0].h === g0.sheet[0].h; }, async () => `the music did not take the full height back when Annotate went off at ${w}x${h}: ${JSON.stringify(await geo())} (was ${JSON.stringify(g0.sheet)})`);
        /* a swipe with Annotate off still turns */
        const p1 = await sub(page);
        await swipe(page, .8, .2);
        await waitFor(async () => await sub(page) !== p1, 'a swipe with Annotate off no longer turns the page');
        assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
        console.log(`    ${w}x${h}: stage bottom ${Math.round(g1.stage.b)} <= tools top ${Math.round(g1.tools.t)}; page ${g0.sheet[0].h} -> ${g1.sheet[0].h} px high with Annotate on`);
      } finally { await s.close(); }
    }
  }},

  {name: 'phone 2 two pages: the button is there only where two pages fit, and turning the window never changes the choice', async run(ctx){
    const s = await ctx.session({viewport: {width: 800, height: 1280}, screen: {width: 800, height: 1280}, hasTouch: true}), page = s.page;
    try{
      await s.goto(); await restoreZip(page, await backupFile());
      await openSong(page, 'p2a');
      const gone = {hidden: true, shown: false, pages: 1};
      await twoIs(page, {...gone, pressed: 'true', stored: null}, 'held upright');
      assert(!(await toolsItems(page)).includes('#v2up'), 'Tools offers Two pages in an upright window');
      await turnTo(page, 1280, 800);
      await twoIs(page, {hidden: false, shown: true, pressed: 'true', pages: 2, stored: null}, 'turned sideways');
      await turnTo(page, 800, 1280);
      await twoIs(page, {...gone, pressed: 'true', stored: null}, 'upright again');
      /* switched off by hand: still off after a turn each way */
      await turnTo(page, 1280, 800);
      await twoIs(page, {shown: true, pages: 2}, 'sideways before switching off');
      await page.click('#v2up');
      await twoIs(page, {shown: true, pressed: 'false', pages: 1, stored: '0'}, 'switched off');
      await turnTo(page, 800, 1280);
      await twoIs(page, {...gone, stored: '0'}, 'off, upright');
      await turnTo(page, 1280, 800);
      await twoIs(page, {hidden: false, shown: true, pressed: 'false', pages: 1, stored: '0'}, 'off, sideways again');
      await page.click('#v2up');
      await twoIs(page, {pressed: 'true', pages: 2, stored: '1'}, 'switched on again');
      /* sideways but narrower than 1024: in the Tools box */
      await turnTo(page, 960, 700);
      await twoIs(page, {hidden: false, shown: false, pressed: 'true', pages: 2}, 'at 960x700');
      assert((await toolsItems(page)).includes('#v2up'), 'Tools has no Two pages at 960x700');
      await pickTool(page, '#v2up');
      await twoIs(page, {pressed: 'false', pages: 1, stored: '0'}, 'Two pages picked in Tools');
      await page.click('#vMore');
      const labels = await page.locator('.modal.menubox [data-item] b').allTextContents();
      assert(labels.includes('Two pages: off'), 'Tools names Two pages wrongly: ' + JSON.stringify(labels));
      await page.keyboard.press('Escape'); await page.locator('.modal').waitFor({state: 'detached'});
      assert(await page.evaluate(() => document.activeElement && document.activeElement.id) === 'vMore', 'focus did not go back to Tools');
      await pickTool(page, '#v2up');
      await twoIs(page, {pressed: 'true', pages: 2, stored: '1'}, 'Two pages picked in Tools again');
      await page.click('#vMore');
      assert((await page.locator('.modal.menubox [data-item] b').allTextContents()).includes('Two pages: on'), 'Tools does not say "Two pages: on"');
      await page.keyboard.press('Escape'); await page.locator('.modal').waitFor({state: 'detached'});
      /* a one-page chart in a wide window still has the button */
      await turnTo(page, 1280, 800);
      await page.keyboard.press('Escape');
      await waitFor(async () => !(await page.locator('#viewer.on').count()), 'Escape did not close the song');
      await openSong(page, 'p2d');
      await twoIs(page, {hidden: false, shown: true, pages: 1}, 'a one-page song');
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
    const t = await ctx.session({viewport: {width: 412, height: 915}, screen: {width: 412, height: 915}, isMobile: true, hasTouch: true, deviceScaleFactor: 2}), phone = t.page;
    try{
      await t.goto(); await restoreZip(phone, await backupFile());
      await openSong(phone, 'p2a');
      await twoIs(phone, {hidden: true, shown: false, pages: 1}, 'a phone held upright');
      assert(!(await toolsItems(phone)).includes('#v2up'), 'Tools offers Two pages on an upright phone');
      await turnTo(phone, 915, 412);
      await twoIs(phone, {hidden: false, pages: 2}, 'a phone turned sideways');
      if(!(await barShown(phone))) await tapAt(phone, .5);
      assert((await toolsItems(phone)).includes('#v2up'), 'Tools has no Two pages on a phone held sideways');
      assert(!t.errors.length, 'page errors: ' + t.errors.join(' | '));
    } finally { await t.close(); }
  }},

  {name: 'phone 2 on colours: what is on in the viewer is not red and reads well; the chosen pen and thickness have a white ring', async run(ctx){
    const s = await ctx.session({viewport: {width: 1280, height: 800}, hasTouch: true}), page = s.page;
    try{
      await s.goto(); await restoreZip(page, await backupFile());
      await openSong(page, 'p2a');
      const toolsH = () => page.evaluate(() => document.querySelector('#tools').getBoundingClientRect().height);
      await page.click('#vAnn'); await annotSettled(page);
      const h0 = await toolsH();
      const lit = async (sel, name) => {
        const l = await look(page, sel), bg = rgba(l.bg), fg = rgba(l.color);
        assert(l.on === 'true', `${name} is not on: aria-pressed ${l.on}`);
        assert(!isRed(bg.c), `${name} is red when it is on: ${l.bg}`);
        const c = contrast(bg.c, fg.c);
        assert(c >= 4.5, `${name} on: words ${l.color} on ${l.bg} is ${c.toFixed(2)}:1 (at least 4.5)`);
        assert(await toolsH() === h0, `the tool bar changed height with ${name} on: ${h0} -> ${await toolsH()}`);
      };
      await lit('#vAnn', 'Annotate');
      await lit('#v2up', 'Two pages');
      await page.click('#tFinger'); await lit('#tFinger', 'Finger draws');
      await page.click('#tools [data-tool="erase"]'); await lit('#tools [data-tool="erase"]', 'Eraser');
      await page.click('#tools [data-tool="text"]'); await lit('#tools [data-tool="text"]', 'Text');
      const ringed = async (sel, name) => {
        const l = await look(page, sel), bg = rgba(l.bg);
        assert(!isRed(bg.c) && lum(bg.c) < .05, `${name} has no dark fill: ${l.bg}`);
        assert(l.border === 'rgb(255, 255, 255)' && /rgb\(255, 255, 255\)/.test(l.shadow), `${name} has no white ring: border ${l.border}, shadow ${l.shadow}`);
        assert(contrast(bg.c, rgba(l.color).c) >= 4.5, `${name}: the icon ${l.color} is faint on ${l.bg}`);
        assert(await toolsH() === h0, `the tool bar changed height with ${name}: ${h0} -> ${await toolsH()}`);
      };
      const blue = '#tools [data-tool="pen"][data-color="#1f5fd6"]';
      await page.click('#tools [data-tool="text"]');          // Text off (with it on, a pen colour only chooses the note colour)
      await page.click(blue);
      await ringed(blue, 'the chosen pen');
      await page.click('#tWidth');
      await waitFor(() => page.locator('#wdMenu').isVisible(), 'the thickness menu did not open');
      assert((await look(page, '#tWidth')).open === 'true', 'the thickness button does not say it is open');
      await ringed('#tWidth', 'the open thickness button');
      await ringed('#wdMenu [aria-pressed="true"]', 'the chosen thickness');
      await page.keyboard.press('Escape');
      await waitFor(() => page.locator('#wdMenu').isHidden(), 'Escape did not close the thickness menu');
      await page.click('#tools [data-tool="hl"][data-color="#ffd400"]');
      await ringed('#tools [data-tool="hl"][data-color="#ffd400"]', 'the chosen highlighter');
      /* the song and page line: 16 px, readable on the bar (taken over a white page, the worst it can be) */
      const sl = await look(page, '#vSub'), bar = rgba((await look(page, '#vtop')).bg);
      const under = bar.c.map(v => Math.round(v * bar.a + 255 * (1 - bar.a)));
      assert(sl.size === '16px', `the page line is ${sl.size}, not 16px`);
      assert(contrast(rgba(sl.color).c, under) >= 4.5, `the page line ${sl.color} is faint on the bar ${under}`);
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }},
];
