/*
 * Auto crop loops. (a) No browser: js/autocrop.js, given drawn pages whose music sits at a known place (clean, a grey scan with a
 * dark edge, a shadow and specks, blank, a page full to the edge), must give a box that holds ALL the music plus the margin and
 * leaves the rest out. (b) Through the real Crop screen: PDFs drawn here with music at known places, Auto, then Crop this page
 * or Crop whole song; the stored crop must hold the music of every page it applies to (whole song = the music of every page),
 * a drag after Auto is kept as dragged, and the PDF bytes never change.
 */
import fs from 'node:fs';
import path from 'node:path';
import {TMP, ROOT, assert, sha256, sleep, idbAll, fileHashes, PDFDocument} from './harness.mjs';

const {contentBox, unionBox, PAD} = await import(path.join(ROOT, 'js', 'autocrop.js'));
const fmt = o => JSON.stringify(o, (k, v) => typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v);

/* ---------- (a) pixels ---------- */
function picture(W, H, paper, paint){
  const data = new Uint8ClampedArray(W * H * 4);
  for(let i = 0; i < W * H; i++){ data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = paper; data[i * 4 + 3] = 255; }
  const set = (x, y, v) => { if(x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 4; data[i] = data[i + 1] = data[i + 2] = v; };
  paint(set, W, H);
  return {data, width: W, height: H};
}
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
/* staves and a column of note heads between (x0, y0) and (x1, y1), in pixels */
function music(set, x0, y0, x1, y1){
  for(let s = y0; s + 32 < y1; s += 60) for(let k = 0; k < 5; k++) for(let x = x0; x < x1; x++) set(x, s + k * 8, 0);
  for(let y = y0; y < y1; y++) for(let x = x0; x < x0 + 6; x++) set(x, y, 10);
  for(let y = y1 - 6; y < y1; y++) for(let x = x1 - 20; x < x1; x++) set(x, y, 10);
}
/* the box must hold the music [mx0, my0, mx1, my1] (fractions) and reach no further than the margin plus `slack` */
function check(name, got, m, slack = .006){
  assert(got, `${name}: no box found`);
  const [l, t, r, b] = [got.x, got.y, got.x + got.w, got.y + got.h], out = [];
  if(l > m[0] - PAD + .002 || t > m[1] - PAD + .002 || r < m[2] + PAD - .002 || b < m[3] + PAD - .002) out.push('cuts the music or its margin');
  if(l < Math.max(0, m[0] - PAD - slack) || t < Math.max(0, m[1] - PAD - slack) || r > Math.min(1, m[2] + PAD + slack) || b > Math.min(1, m[3] + PAD + slack)) out.push('keeps more than the margin');
  assert(!out.length, `${name}: ${out.join(', ')}: box ${fmt(got)}, music ${fmt(m)}`);
}

/* ---------- (b) the app ---------- */
const PW = 612, PH = 792;
/* A PDF whose page i has black staves filling `boxes[i]` (fractions of the page, top-left origin). */
async function makePdf(file, boxes){
  const doc = await PDFDocument.create();
  for(const [x0, y0, x1, y1] of boxes){
    const pg = doc.addPage([PW, PH]);
    for(let y = y0; y + .04 <= y1 + 1e-9; y += .08) for(let k = 0; k < 5; k++)
      pg.drawRectangle({x: x0 * PW, y: PH - (y + k * .01) * PH - 1, width: (x1 - x0) * PW, height: 1});
    pg.drawRectangle({x: x0 * PW, y: PH - y1 * PH, width: 4, height: (y1 - y0) * PH});      // a bar line down the whole box
    pg.drawRectangle({x: x1 * PW - 4, y: PH - y1 * PH, width: 4, height: (y1 - y0) * PH});
  }
  fs.writeFileSync(file, await doc.save({useObjectStreams: false}));
  return file;
}
async function addPdf(page, file){
  if(await page.locator('#viewer.on').count()){ await page.click('#vBack'); await page.waitForSelector('#viewer.on', {state: 'detached'}); }
  await page.click('#tLib'); await page.waitForSelector('#libList');
  const n0 = await page.locator('#libList [data-open]').count();
  await page.setInputFiles('#file', [file]);
  await page.waitForFunction(n => document.querySelectorAll('#libList [data-open]').length === n, n0 + 1, {timeout: 15000});
  const h = sha256(fs.readFileSync(file)), s = Object.values(await idbAll(page, 'songs')).find(x => x.hash === h && !x.deleted);
  assert(s, 'added song not found');
  return s.id;
}
async function openCrop(page, id, pn){
  if(await page.locator('#viewer.on').count()){
    if(await page.locator('#viewer.hide').count()){ await page.mouse.click(640, 420); await page.waitForSelector('#viewer:not(.hide)'); }
    await page.click('#vBack'); await page.waitForSelector('#viewer.on', {state: 'detached'});
  }
  await page.click('#tLib');
  await page.click(`#libList [data-open="${id}"]`);
  await page.waitForSelector('#viewer.on #stage .sheet canvas');
  if(await page.getAttribute('#v2up', 'aria-pressed') === 'true') await page.click('#v2up');
  for(let i = 0; i < pn - 1; i++){ await page.keyboard.press('ArrowRight'); await sleep(250); }
  await page.click('#vCrop');
  await page.waitForFunction(pn => !document.querySelector('#cropper').hidden && new RegExp('^Page ' + pn + ' of').test(document.querySelector('#cropHint').textContent), pn, {timeout: 5000});
}
/* the box on screen, as fractions of the page */
const shownBox = page => page.evaluate(() => {
  const s = document.querySelector('#cropSheet').getBoundingClientRect(), b = document.querySelector('#cropBox').getBoundingClientRect();
  return {x: (b.left - s.left) / s.width, y: (b.top - s.top) / s.height, w: b.width / s.width, h: b.height / s.height};
});
async function tapAuto(page){
  const before = JSON.stringify(await shownBox(page));
  await page.click('#cropAuto');
  const end = Date.now() + 8000;
  while(Date.now() < end){ if(JSON.stringify(await shownBox(page)) !== before) return shownBox(page); await sleep(100); }
  throw new Error('Auto did not move the box');
}
async function savedCrop(page, id, want){
  const end = Date.now() + 8000; let c;
  while(Date.now() < end){ c = (await idbAll(page, 'songs'))[id].crop; if(want(c)) return c; await sleep(120); }
  throw new Error('crop not saved: ' + fmt(c));
}
/* page fractions the staves cover in the PDF drawn above (the staves' top line to the bar lines' foot) */
const inkOf = b => [b[0], b[1], b[2], b[3]];

export const loops = [
{name: 'autocrop a: the box holds the music and its margin, on clean pages, grey scans with dark edges and specks', async run(){
  const W = 600, H = 800, m = [90 / W, 120 / H, 510 / W, 640 / H];
  check('clean page', contentBox(picture(W, H, 255, set => music(set, 90, 120, 510, 640))), m);
  check('grey scan with a dark left edge, a top shadow and specks', contentBox(picture(W, H, 205, set => {
    music(set, 90, 120, 510, 640);
    for(let y = 0; y < H; y++) for(let x = 0; x < 25; x++) set(x, y, 30);            // the scanner lid's black edge
    for(let y = 0; y < 18; y++) for(let x = 0; x < W; x++) set(x, y, 90 + y * 4);     // a shadow along the top
    for(let i = 0; i < 400; i++) set(Math.floor(rnd() * W), Math.floor(rnd() * H), 40); // dust
    for(let y = 0; y < H; y++) for(let x = 0; x < W; x++) if(rnd() < .03) set(x, y, 175); // paper grain
  })), m);
  check('a page number far below the music is kept', contentBox(picture(W, H, 255, set => {
    music(set, 90, 120, 510, 640);
    for(let y = 740; y < 752; y++) for(let x = 296; x < 304; x++) set(x, y, 0);
  })), [90 / W, 120 / H, 510 / W, 752 / H]);
  const seeThrough = picture(W, H, 255, set => music(set, 90, 120, 510, 640));
  for(let i = 3; i < seeThrough.data.length; i += 4) if(seeThrough.data[i - 1] === 255) seeThrough.data[i] = 0;   // unpainted canvas: transparent
  check('a page with see-through paper', contentBox(seeThrough), m);
  assert(contentBox(picture(W, H, 255, () => {})) === null, 'a blank page gave a box');
  assert(contentBox(picture(W, H, 250, set => { for(let i = 0; i < 300; i++) set(Math.floor(rnd() * W), Math.floor(rnd() * H), 0); })) === null, 'specks alone gave a box');
  const full = contentBox(picture(W, H, 255, set => music(set, 0, 0, W, H)));
  assert(full && full.x === 0 && full.y === 0 && full.w === 1 && full.h === 1, 'music to the edges: not the whole page ' + fmt(full));
  const tiny = contentBox(picture(W, H, 255, set => { for(let y = 400; y < 405; y++) for(let x = 300; x < 305; x++) set(x, y, 0); }), .08);
  assert(tiny && tiny.w >= .08 - 1e-9 && tiny.h >= .08 - 1e-9 && tiny.x <= .5 && tiny.x + tiny.w >= 305 / W, 'a tiny mark: box under the minimum or off it ' + fmt(tiny));
  const u = unionBox([{x: .1, y: .2, w: .5, h: .5}, null, {x: .05, y: .3, w: .3, h: .6}]);
  assert(fmt(u) === fmt({x: .05, y: .2, w: .55, h: .7}), 'union ' + fmt(u));
  assert(unionBox([null, null]) === null, 'union of blank pages');
}},

{name: 'autocrop b: Auto on the Crop screen, then Crop this page, Crop whole song (every page fits) and a drag after Auto', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await s.goto();
    const boxes = [[.20, .15, .80, .55], [.08, .30, .70, .90], [.25, .10, .92, .50]];
    const file = await makePdf(path.join(TMP, 'autocrop-three.pdf'), boxes), id = await addPdf(page, file);
    const bytes = sha256(fs.readFileSync(file));
    const holds = (c, m, name) => {
      const out = c.x > m[0] - .004 || c.y > m[1] - .004 || c.x + c.w < m[2] + .004 || c.y + c.h < m[3] + .004;
      assert(!out, `${name}: crop ${fmt(c)} cuts the music ${fmt(m)}`);
      assert(c.x > m[0] - PAD - .03 && c.y > m[1] - PAD - .03 && c.x + c.w < m[2] + PAD + .03 && c.y + c.h < m[3] + PAD + .03, `${name}: crop ${fmt(c)} keeps far more than the music ${fmt(m)}`);
    };
    /* page 2 alone */
    await openCrop(page, id, 2);
    holds(await tapAuto(page), inkOf(boxes[1]), 'page 2 box on screen');
    await page.click('#cropPage');
    await page.waitForSelector('#cropper', {state: 'hidden'});
    let c = await savedCrop(page, id, c => c && c.pages && c.pages['2']);
    holds(c.pages['2'], inkOf(boxes[1]), 'page 2 saved');
    assert(!c.all, 'Crop this page made a song-wide crop');
    /* Auto on page 1, then Crop whole song: the crop holds the music of every page */
    await sleep(450);
    await openCrop(page, id, 1);
    holds(await tapAuto(page), inkOf(boxes[0]), 'page 1 box on screen');
    /* the message is in the bar's own line (a status), no toast, and nothing covers or is pushed off the bar's buttons (Jonathan, 2026-12-21) */
    const say = await page.evaluate(() => {
      const hint = document.querySelector('#cropHint'), bar = document.querySelector('#cropBar').getBoundingClientRect(), h = hint.getBoundingClientRect();
      const btns = [...document.querySelectorAll('#cropBar button')].map(b => { const r = b.getBoundingClientRect(), t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return {id: b.id, on: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, top: t === b};});
      return {text: hint.textContent, role: hint.getAttribute('role'), live: hint.getAttribute('aria-live'), toast: !!document.querySelector('#toast.on'), btns,
        hintIn: h.left >= bar.left - .5 && h.right <= bar.right + .5 && h.bottom <= bar.bottom + .5, over: document.documentElement.scrollWidth - innerWidth};
    });
    assert(say.text === 'Box set around the music. Crop whole song fits every page.', 'after Auto #cropHint says "' + say.text + '"');
    assert(say.role === 'status' && say.live === 'polite', `#cropHint is not a polite status: ${say.role} ${say.live}`);
    assert(!say.toast, 'a toast shows over the Crop bar after Auto');
    assert(say.btns.every(b => b.on && b.top) && say.hintIn, 'after Auto a button of the Crop bar is covered or off the screen, or the message sticks out: ' + JSON.stringify(say));
    await page.click('#cropNext');                                // the next page: the page line is back
    await page.waitForFunction(() => /^Page 2 of 3$/.test(document.querySelector('#cropHint').textContent), null, {timeout: 5000});
    await page.click('#cropPrev');
    await page.waitForFunction(() => /^Page 1 of 3$/.test(document.querySelector('#cropHint').textContent), null, {timeout: 5000});
    holds(await tapAuto(page), inkOf(boxes[0]), 'page 1 box on screen, again');
    await page.click('#cropSong');
    await page.waitForSelector('#cropper', {state: 'hidden', timeout: 15000});
    c = await savedCrop(page, id, c => c && c.all);
    const all = unionBox(boxes.map(b => ({x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1]})));
    holds(c.all, [all.x, all.y, all.x + all.w, all.y + all.h], 'whole song');
    assert(!Object.keys(c.pages).length, 'Crop whole song kept a page crop');
    /* a drag after Auto: Crop whole song keeps the dragged box as it is */
    await sleep(450);
    await openCrop(page, id, 3);
    const a = await tapAuto(page);
    const sh = await page.locator('#cropSheet').boundingBox(), hb = await page.locator('#cropBox .ch[data-h=se]').boundingBox();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await page.mouse.down();
    await page.mouse.move(sh.x + sh.width * .97, sh.y + sh.height * .6, {steps: 6}); await page.mouse.up();
    const dragged = await shownBox(page);
    assert(Math.abs(dragged.x - a.x) < .01 && dragged.x + dragged.w > .95, 'the drag did not move the corner ' + fmt(dragged));
    await page.click('#cropSong');
    await page.waitForSelector('#cropper', {state: 'hidden'});
    c = await savedCrop(page, id, c => c && c.all && Math.abs(c.all.y - a.y) < .01);
    assert(Math.abs(c.all.x - dragged.x) < .01 && Math.abs(c.all.w - dragged.w) < .01 && Math.abs(c.all.h - dragged.h) < .01, `a dragged box was changed: saved ${fmt(c.all)}, on screen ${fmt(dragged)}`);
    /* a blank page: Auto says so and leaves the box */
    const blank = await makePdf(path.join(TMP, 'autocrop-blank.pdf'), [[0, 0, 0, 0]]), bid = await addPdf(page, blank);
    await openCrop(page, bid, 1);
    await page.click('#cropAuto');
    await page.waitForFunction(() => /No music found/.test(document.querySelector('#cropHint')?.textContent || ''), null, {timeout: 5000});     // in the bar, not a toast over its buttons (Jonathan, 2026-12-21)
    assert(await page.locator('#toast.on').count() === 0, 'a toast shows while the Crop screen is open');
    const bb = await shownBox(page);
    assert(bb.x < .01 && bb.w > .98, 'Auto on a blank page moved the box ' + fmt(bb));
    await page.click('#cropCancel');
    assert((await fileHashes(page))[id] === bytes, 'the stored PDF changed');
    assert(s.errors.length === 0, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}},
];
