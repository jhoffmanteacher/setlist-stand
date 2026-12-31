/*
 * A QR code beside the code, and Scan inside ChartShark (js/qr.js, js/scan.js, js/dropui.js), through the real screen on the
 * drop-off's stand-in. The cameras are pretend (scan-kit.mjs); everything else is real. Chromium only.
 *
 * scan 1  the closed loop: the QR code photographed off one tablet's screen is read by another tablet's camera, and the charts arrive
 * scan 2  a QR code that is not ours is named and never used; no QR code does nothing; closing turns the camera off
 * scan 3  a camera that does not work: the sentence for each reason, Try the camera again, and typing still works
 * scan 4  take a photo instead
 * scan 5  the camera is off whenever it is not needed
 * scan 6  "Your code": the QR code on the screen says the code, black on white, offline too; Show brings it back
 * scan 7  nothing leaves for another host while scanning until a code is found
 * scan 8  the second tap of a double tap presses nothing in the box the first one opened or uncovered
 */
import {assert, sleep, PDFDocument, WEBKIT, openAppMenu} from './harness.mjs';
import {launchBrowser} from './browser.mjs';
import {goOffline, waitInstalled, cacheName, precachePaths} from './site-copy.mjs';
import {buildLibrary} from './share-lib.mjs';
import {SENTENCE, SHARING_STOPPED, tablet, addBig, lib, until, noModal, checkQuiet, readySet, readySong, getCode, codeShown, done, sendSong,
  openGet, closeGet, failedWith, importBox, addIt, cancelIt, clearToast, toastText, stopTwice, shownCode, keptCodes} from './drop-kit.mjs';
import {POINT, NOTHING, NO_READER, STARTING, NOT_OURS, CAM, PHOTO, SPY, W, H, cameraBrowser, writeCamera, scene, matrix, readPng, box, openScan, say, live, camError,
  camOff, quietAfter, askedRight, setHidden, backAtField} from './scan-kit.mjs';

const OURS = /^CHARTSHARK:([0-9A-HJKMNP-TV-Z]{8})$/;       // written from the plan, not read from the app
const spyTablet = (ctx, o = {}) => tablet(ctx, {...o, init: [[SPY], ...(o.init || [])]});
const gum = (page, kind) => page.evaluate(k => { window.__gum = k; }, kind);
const paint = async (page, text) => page.evaluate(m => { window.__scene = m; }, text === null ? null : await matrix(text));
/* The QR code as it is on the screen, photographed. */
const qrShot = async page => { const svg = page.locator('.modal.codebox [data-qr] svg'); await svg.waitFor({timeout: 15000}); return svg.screenshot(); };
/* The times of js/scan.js, shortened (plan.md 6). */
const shorten = (page, ms) => page.evaluate(async ms => { const m = await import('./js/scan.js'); m.times.start = ms; }, ms);

/* {name: the stored PDF's hash, details and marks} and the setlist by names */
async function contents(page){
  const l = await lib(page), songs = {}, byId = {};
  for(const s of Object.values(l.songs).filter(x => !x.deleted)){
    byId[s.id] = s.song;
    const marks = {};
    for(const [k, v] of Object.entries(l.ink)){
      const [id, pn] = k.split(':'), kept = v.strokes.filter(x => !x.deleted);
      if(id === s.id && kept.length) marks[pn] = kept.map(x => JSON.stringify(x.t === 'text' ? [x.t, x.x, x.y, x.text, x.size, x.c] : [x.t, x.c, x.w, x.p])).sort();
    }
    assert(l.files[s.id] === s.hash, s.song + ': the stored PDF does not match its hash');
    songs[s.song] = {artist: s.artist || '', version: s.version || '', pages: s.pages, pdf: l.files[s.id], marks};
  }
  const sets = Object.values(l.sets).filter(x => !x.deleted).map(x => ({name: x.name, items: x.items.map(i => i.type === 'break' ? 'break:' + i.name : byId[i.id])}));
  return {songs: Object.fromEntries(Object.keys(songs).sort().map(k => [k, songs[k]])), sets};
}

/* ---------- scan 1 ---------- */
async function loopClosed(ctx){
  const a = await tablet(ctx, {fixtures: true, init: [[SPY]]});
  const cam = await cameraBrowser();
  let b;
  try{
    await buildLibrary(a.page); await a.page.reload(); await a.page.waitForSelector('#libList [data-open]');
    const sent = await contents(a.page);
    assert(Object.values(sent.songs).some(s => Object.keys(s.marks).length), 'the library sent has no marks: the case proves nothing');
    await readySet(a.page, {marks: true});
    const code = await getCode(a.page);
    const shot = await qrShot(a.page);
    await done(a.page);

    writeCamera(await scene(a.page, shot, {luma: true}));
    b = await spyTablet(ctx, {share: a, opts: {browser: cam}});
    await openAppMenu(b.page, 'getcode');
    await b.page.click('.modal.getcode [data-scan]');
    await importBox(b.page);                                     // nothing else is touched
    await camOff(b.page, 'when the import box shows');
    assert(!(await box(b.page).count()), 'the scan box is still open');
    await askedRight(b.page, 'scanning');
    await addIt(b.page);
    const got = await contents(b.page);
    assert(JSON.stringify(got) === JSON.stringify(sent), `what arrived differs:\n${JSON.stringify(got)}\n${JSON.stringify(sent)}`);
    await quietAfter(b.page, 'after the delivery');
    await checkQuiet(a, 'sender', [], [code]);
    await checkQuiet(b, 'receiver', [], [code]);

    /* the reading alone, harder pictures */
    const reads = async (what, sender, text, picture) => {
      writeCamera(picture);
      await openGet(b.page);
      await b.page.click('.modal.getcode [data-scan]');
      await importBox(b.page).catch(async () => { throw new Error(`${what}: not read; the box says ${await b.page.locator('.modal').allTextContents()}`); });
      await camOff(b.page, what);
      await cancelIt(b.page);
    };
    await reads('turned 180 degrees and tilted', a, code, await scene(a.page, shot, {turn: 187, lean: .14, luma: true}));

    /* a chart the receiver does not have, so that each reading ends in the import box */
    await addBig(a.page, 'Extra Chart', 2000);
    await a.page.emulateMedia({colorScheme: 'dark'});
    await a.page.click('#tLib');
    await readySong(a.page, 'Extra');
    const dark = await getCode(a.page);
    await qrShot(a.page);
    const darkShot = await a.page.locator('.modal.codebox .box').screenshot();
    await done(a.page);
    await reads('the dark theme', a, dark, await scene(a.page, darkShot, {side: 470, ground: '#222', luma: true}));
    await a.page.emulateMedia({colorScheme: 'light'});

    await a.page.setViewportSize({width: 390, height: 844});
    await a.page.click('#tLib');
    await readySong(a.page, 'Extra');
    const small = await getCode(a.page);
    await qrShot(a.page);
    const phoneShot = await a.page.screenshot();
    await done(a.page);
    await a.page.setViewportSize({width: 1280, height: 800});
    await reads('a phone-sized sender', a, small, await scene(a.page, phoneShot, {side: 470, turn: 4, lean: .03, blur: .4, luma: true}));

    /* a code with nothing behind it: it is in the field, and the usual sentence is under it */
    writeCamera(await scene(a.page, await matrixPng(a.page, 'CHARTSHARK:ZZZZZZZZ'), {luma: true}));
    await openGet(b.page);
    await b.page.click('.modal.getcode [data-scan]');
    await failedWith(b.page, 'ZZZZ-ZZZZ', SENTENCE.none, 'a scanned code with nothing behind it');
    await camOff(b.page, 'a scanned code with nothing behind it');
    await closeGet(b.page);
    await checkQuiet(a, 'sender', [], [code, dark, small]);
    await checkQuiet(b, 'receiver, again', [], [code, dark, small, 'ZZZZZZZZ']);
  } finally { await a.close(); if(b) await b.close(); await cam.close(); }
}
/* a QR code of `text` as a PNG, black on white */
async function matrixPng(page, text, unit = 8){
  const url = await page.evaluate(([m, u]) => {
    const c = document.createElement('canvas'); c.width = c.height = m.length * u;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.fillStyle = '#000'; m.forEach((row, j) => row.forEach((d, i) => { if(d) x.fillRect(i * u, j * u, u, u); }));
    return c.toDataURL('image/png');
  }, [await matrix(text), unit]);
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

/* ---------- scan 2 ---------- */
const NOT = ['https://example.com/charts?x=1', 'CHARTSHARK:KX4P7MTU', 'CHARTSHARK:KX4P-7MT', 'CHARTSHARK:KX4P7MT', 'CHARTSHARK:KX4P7MTRR',
  'CHARTSHARK:KX4P7MTR please', 'chartshark:kx4p7mtr', 'CHARTSHARK: KX4P7MTR', 'KX4P7MTR', 'MARKER<img src=x onerror=alert(1)>'];
async function loopNotOurs(ctx){
  const t = await spyTablet(ctx, {fixtures: true});
  try{
    const {page, drop} = t, said = [];
    page.on('console', m => said.push(m.text()));
    page.on('dialog', d => { said.push('a native dialog: ' + d.message()); d.dismiss(); });
    await gum(page, 'canvas');
    await shorten(page, 600000);                            // "No code found yet" is scan 3's; here the line stays put
    await openScan(page); await live(page);
    const attrs = await box(page).locator('video[data-cam]').evaluate(v => ['playsinline', 'muted', 'autoplay'].filter(a => !v.hasAttribute(a)));
    assert(!attrs.length, 'the video lacks ' + attrs.join(', '));
    for(const text of NOT){
      await paint(page, null);
      await until(async () => await say(page) === POINT, 'the sentence did not go away once the QR code was gone', 6000);
      await paint(page, text);
      await until(async () => await say(page) === NOT_OURS, `${JSON.stringify(text)}: the status says ${JSON.stringify(await say(page))}`, 6000);
      await sleep(300);
      assert(await box(page).count() === 1 && await page.locator('.getcode [data-codein]').inputValue() === '', JSON.stringify(text) + ' was taken as a code');
      const where = await page.evaluate(() => document.documentElement.outerHTML + (localStorage.getItem('ss-problems') || '') + [...document.querySelectorAll('input')].map(i => i.value).join(' '));
      assert(!where.includes(text) && !/MARKER|example\.com/.test(where), 'what the QR code says is in the page or the log: ' + text);
    }
    /* it goes on looking */
    const before = await page.evaluate(() => window.__looks);
    await sleep(600);
    assert(await page.evaluate(() => window.__looks) > before + 1, 'it stopped looking after a QR code that is not ours');
    assert(!said.some(x => /KX4P|example\.com|MARKER|native dialog/i.test(x)), 'what the QR code says was shown or logged: ' + said.join(' | '));
    assert(!drop.requests.length, 'something was asked of the drop-off: ' + drop.requests.map(r => r.path));

    /* no QR code at all: nothing happens */
    await paint(page, null);
    await until(async () => await say(page) === POINT, 'the status after the last QR code', 6000);
    await sleep(3000);
    assert(await say(page) === POINT && await box(page).count() === 1 && await box(page).locator('[data-err]').isHidden(), 'something happened with no QR code');

    /* every way of closing (a box over the Library has no history entry, so the back gesture is not one): back in the field, camera off */
    for(const [how, close] of [['Cancel', () => box(page).locator('[data-x]').click()], ['Escape', () => page.keyboard.press('Escape')]]){
      if(!(await box(page).count())){ await page.click('.getcode [data-scan]'); await live(page, 'the camera again'); }
      await close();
      await box(page).waitFor({state: 'detached', timeout: 5000}).catch(() => { throw new Error(how + ' did not close the scan box'); });
      await backAtField(page, '', how);
      await quietAfter(page, how);
    }
    await askedRight(page, 'scanning');
    await closeGet(page);
    assert(!drop.requests.length, 'something was asked of the drop-off: ' + drop.requests.map(r => r.path));
    await checkQuiet(t, 'the scanner', [], ['KX4P7MTR']);
  } finally { await t.close(); }
}

/* ---------- scan 3 ---------- */
async function loopBroken(ctx){
  const a = await tablet(ctx, {fixtures: true});
  let b, c, d, old;
  try{
    const code = await sendSong(a.page, 'Two-page');
    b = await spyTablet(ctx, {share: a});
    const {page} = b;
    const again = async what => {
      await gum(page, 'canvas');
      await box(page).locator('[data-again]').click();
      await live(page, what + ', tried again');
      assert(await box(page).locator('[data-err]').isHidden(), what + ': the sentence stayed after the camera came back');
      assert(await box(page).locator('[data-again]').isHidden(), what + ': "Try the camera again" shows while the camera is on');
    };
    const shut = async () => { await box(page).locator('[data-x]').click(); await quietAfter(page, 'closing'); };
    for(const [name, sentence] of [['NotAllowedError', CAM.refused], ['SecurityError', CAM.refused], ['NotFoundError', CAM.none], ['OverconstrainedError', CAM.none],
      ['NotReadableError', CAM.busy], ['AbortError', CAM.busy], ['TypeError', CAM.dead], ['UnknownError', CAM.dead]]){
      await gum(page, 'reject:' + name);
      await openScan(page);
      await camError(page, sentence, name);
      await again(name);
      await shut();
    }

    /* the camera ends by itself */
    await gum(page, 'canvas');
    await openScan(page); await live(page);
    await page.evaluate(() => { for(const t of window.__cams.at(-1).getTracks()){ t.stop(); t.dispatchEvent(new Event('ended')); } });
    await camError(page, CAM.dead, 'a track that ends');
    await again('a track that ends');
    await shut();

    /* a stream that never has a picture, and the time that does not run while the question is open */
    await shorten(page, 900);
    await gum(page, 'black');
    await openScan(page);
    await camError(page, CAM.dead, 'a camera with no picture');
    await again('a camera with no picture');
    await shut();
    await gum(page, 'held');
    await openScan(page);
    await sleep(2500);
    assert(await box(page).locator('[data-err]').isHidden(), 'the time ran while the permission question was open: ' + await box(page).locator('[data-err]').textContent());
    assert(await say(page) === 'Starting the camera…', 'the status while the question is open: ' + await say(page));
    assert(await box(page).locator('[data-again]').isHidden(), '"Try the camera again" shows while the camera is starting');
    const at = Date.now();
    await page.evaluate(() => window.__answer('black'));
    await camError(page, CAM.dead, 'an answer with no picture');
    assert(Date.now() - at >= 700, 'the sentence came before the time was up');
    /* a picture that is there but black: the camera stays on and Try the camera again comes too */
    await box(page).locator('[data-x]').click();
    await quietAfter(page, 'closing');
    const tracks = () => page.evaluate(() => window.__cams.flatMap(s => s.getTracks()).filter(t => t.readyState === 'live').length);
    const stuck = async what => {
      await until(async () => await say(page) === NOTHING && await box(page).locator('[data-again]').isVisible(), what + ': no "No code found yet" with "Try the camera again"', 6000);
      assert(await box(page).locator('[data-err]').isHidden() && await box(page).locator('video').isVisible() && await tracks() === 1, what + ': the camera is not on, or an error shows');
    };
    await gum(page, 'dark');
    await openScan(page);
    await stuck('a black picture');
    const asked = await page.evaluate(() => window.__asks.length);
    await gum(page, 'held');
    await box(page).locator('[data-again]').click();
    await until(() => page.evaluate(() => window.__held.length === 1), 'Try the camera again did not ask');
    assert(await page.evaluate(() => window.__asks.length) === asked + 1, 'more than one question');
    assert(await tracks() === 0, 'the old camera was not stopped');
    assert(await say(page) === STARTING && await box(page).locator('[data-again]').isHidden(), 'a new start kept the line or the button: ' + await say(page));
    await page.evaluate(() => window.__answer('canvas'));
    await live(page, 'the new camera');
    assert(await box(page).locator('[data-again]').isHidden(), 'the time was not reset: the button is back at once');
    await stuck('a camera that sees no code');
    await paint(page, 'https://example.com/x');
    await until(async () => await say(page) === NOT_OURS, 'a code that is not ours while nothing was found', 6000);
    await paint(page, null);
    await until(async () => await say(page) === NOTHING, 'the line did not come back after the note', 6000);
    await paint(page, 'CHARTSHARK:ZZZZZZZZ');
    await failedWith(page, 'ZZZZ-ZZZZ', SENTENCE.none, 'a code shown after "No code found yet"');
    await quietAfter(page, 'the code found');
    await page.fill('.getcode [data-codein]', '');
    await paint(page, null);

    /* a browser that refuses to play the picture */
    await page.evaluate(() => { window.__play = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException('no', 'NotAllowedError')); });
    await gum(page, 'canvas');
    await openScan(page);
    await camError(page, CAM.dead, 'a refused play()');
    await page.evaluate(() => { HTMLMediaElement.prototype.play = window.__play; });
    await again('a refused play()');
    /* and typing the code afterwards works */
    await box(page).locator('[data-x]').click();
    await backAtField(page, '', 'Cancel after a camera that does not work');
    await sleep(450);                       // and for 400 ms after Cancel a tap is a double tap's second
    await page.fill('.getcode [data-codein]', code);
    await page.click('.getcode [data-ok]');
    await addIt(page);
    await quietAfter(page, 'after typing the code');
    await checkQuiet(b, 'receiver', [], [code]);

    /* the decoder, in this browser and in one that remembers a failed import until the page reloads, as Chrome before 156 does */
    old = await launchBrowser({args: ['--disable-features=ModuleMapDoNotCacheFailedFetch']});
    for(const [which, browser] of [['', null], [' (failed imports remembered)', old]]){
      await readerCase(ctx, a, browser).catch(e => { throw new Error(e.message + which); });
    }

    /* no camera to ask for at all */
    c = await tablet(ctx, {share: a, init: [[SPY], [() => Object.defineProperty(navigator, 'mediaDevices', {configurable: true, value: undefined})]]});
    await openScan(c.page);
    await c.page.locator('.scanbox [data-err]:not([hidden])').waitFor();
    assert(await c.page.locator('.scanbox [data-err]').textContent() === CAM.dead, 'with no mediaDevices: ' + await c.page.locator('.scanbox [data-err]').textContent());
    assert(await c.page.locator('.scanbox [data-photo]').isVisible(), 'with no mediaDevices there is no Take a photo');
    await sleep(450);                       // a tap on the same spot within 400 ms of the tap on Scan is a double tap
    await c.page.locator('.scanbox [data-x]').click();
    await backAtField(c.page, '', 'Cancel with no mediaDevices');
    await sleep(450);                       // and for 400 ms after Cancel a tap is a double tap's second
    await c.page.fill('.getcode [data-codein]', code);
    await c.page.click('.getcode [data-ok]');
    await addIt(c.page);
    await checkQuiet(c, 'no mediaDevices', [], [code]);
  } finally { await a.close(); if(b) await b.close(); if(c) await c.close(); if(old) await old.close(); }
}

/* The decoder: slow, then not to be had, live and for a photo (the worker is off so that the request can be held). */
async function readerCase(ctx, a, browser){
    const d = await tablet(ctx, {share: a, init: [[SPY]], opts: {serviceWorkers: 'block', ...(browser ? {browser} : {})}});
    try{
    let fail = false, hold = null, wanted = 0;
    await d.context.route('**/vendor/qr/decode.js*', async route => { wanted++; await hold; if(fail) await route.abort(); else await route.continue(); });
    const dp = d.page, dbox = box(dp);
    const fresh = async () => { await dp.reload(); await dp.waitForSelector('#view'); await shorten(dp, 900); await gum(dp, 'canvas'); };
    await fresh();
    let release;
    hold = new Promise(r => { release = r; });
    await openScan(dp);
    /* a reader that has not answered: the line and the button come all the same, and the camera stays on */
    await until(async () => await say(dp) === NOTHING && await dbox.locator('[data-again]').isVisible(), 'a reader that never answers: no line with "Try the camera again": ' + await say(dp), 6000);
    assert(await dbox.locator('[data-err]').isHidden(), 'a slow reader: ' + await dbox.locator('[data-err]').textContent());
    assert(await dp.evaluate(() => window.__cams.at(-1).getTracks()[0].readyState) === 'live', 'the camera was turned off while the reader was coming');
    release(); hold = null;
    await paint(dp, 'CHARTSHARK:ZZZZZZZZ');
    await failedWith(dp, 'ZZZZ-ZZZZ', SENTENCE.none, 'a code after a slow reader');

    fail = true; wanted = 0;
    await fresh();
    await openScan(dp);
    await camError(dp, NO_READER, 'a reader that does not load');
    const photoOf = async () => {
      const png = await scene(dp, await matrixPng(dp, 'CHARTSHARK:ZZZZZZZZ'), {width: 800, height: 600, side: 400});
      const [fc] = await Promise.all([dp.waitForEvent('filechooser', {timeout: 5000}), dbox.locator('[data-photo]').click()]);
      await fc.setFiles({name: 'photo.png', mimeType: 'image/png', buffer: png});
    };
    let before = wanted;
    await photoOf();
    await until(async () => wanted > before && (await dbox.locator('[data-err]:not([hidden])').allTextContents()).includes(NO_READER), 'a photo while the reader does not load: it was not asked for again, or no sentence', 6000);
    fail = false;
    await dbox.locator('[data-again]').click();
    await live(dp, 'the camera once the reader loads');
    assert(await dbox.locator('[data-err]').isHidden(), 'the sentence stayed');
    await dbox.locator('[data-x]').click();
    await quietAfter(dp, 'closing');
    /* for a photo alone */
    fail = true;
    await fresh();
    await gum(dp, 'reject:NotAllowedError');
    await openScan(dp);
    await camError(dp, CAM.refused, 'refused, with no reader');
    await photoOf();
    await until(async () => (await dbox.locator('[data-err]:not([hidden])').allTextContents()).includes(NO_READER), 'a photo with no reader: no sentence', 6000);
    fail = false; before = wanted;
    await photoOf();
    await failedWith(dp, 'ZZZZ-ZZZZ', SENTENCE.none, 'a photo once the reader loads');
    assert(wanted > before, 'the reader was not asked for again');
    } finally { await d.close(); }
}

/* ---------- scan 4 ---------- */
async function loopPhoto(ctx){
  const a = await tablet(ctx, {fixtures: true});
  let b;
  try{
    const {page: sp} = a;
    await readySong(sp, 'Two-page');
    const code = await getCode(sp);
    const shot = await qrShot(sp);
    await done(sp);
    const sent = await contents(sp);
    const photo = (png, o) => scene(sp, png, {width: 3000, height: 2000, turn: 5, lean: .04, blur: 1, ...o});
    const big = await photo(shot, {side: 1100});
    /* a code so small in the photo that it is lost when the photo is brought down to 1200 and read at 2400 */
    const far = await photo(shot, {side: SMALL, turn: 0, lean: 0, blur: 0});
    assert(await readPng(sp, far, 1200) === null && OURS.test(await readPng(sp, far, 2400) || ''), 'the small photo does not need the second size: the case proves nothing');

    /* a code in the middle of a large photo, wider than a narrow overlap of the pieces: only a piece that holds all of it reads it */
    /* the blur that does it depends on the code, which is new each time: the first that the 1200 pass cannot read and the 2400 pass can */
    let middle = null;
    for(const blur of [7, 7.5, 8, 8.5, 9, 9.5, 10]){
      const png = await scene(sp, shot, {width: 4000, height: 3000, side: 483, turn: 25, lean: 0, blur});
      if(await readPng(sp, png, 1200) === null && OURS.test(await readPng(sp, png, 2400) || '')){ middle = png; break; }
    }
    assert(middle, 'no blur makes the code in the middle need the second size: the case proves nothing');

    b = await spyTablet(ctx, {share: a});
    const {page, drop} = b;
    await gum(page, 'canvas');
    const chooser = async () => {
      const [fc] = await Promise.all([page.waitForEvent('filechooser', {timeout: 5000}), box(page).locator('[data-photo]').click()]);
      await camOff(page, 'from the tap on Take a photo');
      return fc;
    };
    const pick = async (buffer, name = 'photo.png', mimeType = 'image/png') => (await chooser()).setFiles({name, mimeType, buffer});
    const told = async (sentence, what) => {
      const lines = page.locator('.scanbox [data-say], .scanbox [data-err]:not([hidden])');
      await until(async () => (await lines.allTextContents()).includes(sentence), `${what}: the box says ${JSON.stringify(await lines.allTextContents())}, expected ${JSON.stringify(sentence)}`, 15000);
      assert(await box(page).count() === 1 && await page.locator('.getcode [data-codein]').inputValue() === '', what + ': the box or the field');
    };
    await openScan(page); await live(page);
    const input = await box(page).locator('input[data-photofile]').evaluate(i => [i.type, i.accept, i.getAttribute('capture')]);
    assert(input.join() === 'file,image/*,environment', 'the photo input: ' + input.join());

    /* a cancelled picker: the camera starts again */
    await chooser();
    const asked = await page.evaluate(() => window.__asks.length);
    await box(page).locator('input[data-photofile]').dispatchEvent('cancel');
    await live(page, 'the camera after a cancelled picker');
    assert(await page.evaluate(() => window.__asks.length) === asked + 1, 'a cancelled picker did not ask for the camera once');

    await pick(await photo(await matrixPng(sp, 'CHARTSHARK:KX4P7MT'), {side: 1100}));
    await told(NOT_OURS, 'a photo of a code that is not ours');
    await pick(await scene(sp, await sp.screenshot(), {width: 3000, height: 2000, side: 2400}));
    await told(PHOTO.noCode, 'a photo with no code');
    await pick(Buffer.from('this is not a picture'), 'x.jpg', 'image/jpeg');
    await told(PHOTO.unreadable, 'a file that is no picture');
    await camOff(page, 'after photos that did not work');
    assert(!drop.requestsBy('B').length, 'a photo with no good code sent a request');
    const log = await page.evaluate(() => localStorage.getItem('ss-problems') || '[]');
    assert(!/KX4P|CHARTSHARK/.test(log), 'the log holds what a photo said: ' + log);

    /* small codes where only a later piece of the photo has them: a corner, and across the edge of the first piece */
    for(const [what, at] of [['a small code in the top right corner', [2900, 100]], ['a small code in the bottom left corner', [100, 1900]], ['a small code across the edge of a piece', [1625, 1000]]]){
      const png = await photo(shot, {side: SMALL, turn: 0, lean: 0, blur: 0, at});
      assert(await readPng(sp, png, 1200) === null && OURS.test(await readPng(sp, png, 2400) || ''), what + ' does not need the second size: the case proves nothing');
      await pick(png);
      await importBox(page).catch(async () => { throw new Error(what + ' was not found: ' + await page.locator('.modal').allTextContents()); });
      await cancelIt(page);
      await openScan(page);
    }

    /* a picture full of finder patterns, one pixel a module: the page is never blocked for long, and Cancel is heard */
    const dense = Buffer.from((await sp.evaluate(() => {
      const t = document.createElement('canvas'); t.width = t.height = 8;
      const g = t.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 8, 8);
      for(const [at, n, c] of [[0, 7, '#000'], [1, 5, '#fff'], [2, 3, '#000']]){ g.fillStyle = c; g.fillRect(at, at, n, n); }
      const big = document.createElement('canvas'); big.width = big.height = 2400;
      const x = big.getContext('2d'); x.fillStyle = x.createPattern(t, 'repeat'); x.fillRect(0, 0, 2400, 2400);
      return big.toDataURL('image/png');
    })).split(',')[1], 'base64');
    const watch = () => page.evaluate(() => { window.__gap = 0; let last = performance.now(); clearInterval(window.__watch);
      window.__watch = setInterval(() => { const now = performance.now(); window.__gap = Math.max(window.__gap, now - last); last = now; }, 20); });
    await watch();
    let at = Date.now();
    await pick(dense);
    await until(async () => (await box(page).locator('[data-err]:not([hidden])').allTextContents()).length, 'the dense picture was never finished', 90000);
    const whole = Date.now() - at, gap = await page.evaluate(() => window.__gap);
    console.log(`  (finder patterns: ${whole} ms in all, blocked for ${Math.round(gap)} ms at most)`);
    await told(PHOTO.noCode, 'the dense picture');
    assert(gap <= 4000, `the page was blocked for ${Math.round(gap)} ms`);
    await watch();
    await pick(dense);
    await sleep(150);
    at = Date.now();
    await box(page).locator('[data-x]').click();
    await box(page).waitFor({state: 'detached', timeout: 10000});
    assert(Date.now() - at <= 4500 && Date.now() - at < whole, `Cancel took ${Date.now() - at} ms while the picture was read (${whole} ms in all)`);
    await quietAfter(page, 'Cancel while a photo is read');
    await page.evaluate(() => clearInterval(window.__watch));
    await backAtField(page, '', 'Cancel while a photo is read');
    await sleep(450);
    await openScan(page);

    /* the small one first, while this tablet does not have the chart yet, so that it ends in the import box */
    await pick(far);
    await importBox(page).catch(async () => { throw new Error('the small code was not found: ' + await page.locator('.modal').allTextContents()); });
    await cancelIt(page);
    await openScan(page);

    await pick(middle);
    await importBox(page).catch(async () => { throw new Error('the code in the middle was not found: ' + await page.locator('.modal').allTextContents()); });
    await cancelIt(page);
    await openScan(page);

    await pick(big);
    await importBox(page);
    await camOff(page, 'a photo that was read');
    await addIt(page);
    const got = await contents(page);
    assert(got.songs['Two-page'] && got.songs['Two-page'].pdf === sent.songs['Two-page'].pdf, 'the chart did not arrive from the photo');

    await quietAfter(page, 'after the photos');
    await checkQuiet(a, 'sender', [], [code]);
    await checkQuiet(b, 'receiver', [], [code]);
  } finally { await a.close(); if(b) await b.close(); }
}
const SMALL = 100;          // px across in a 3000 px wide photo, the white edge included: too small at 1200, readable at 2400

/* ---------- scan 5 ---------- */
async function loopOff(ctx){
  const t = await spyTablet(ctx, {fixtures: true});
  try{
    const {page, drop} = t;
    const asks = () => page.evaluate(() => window.__asks.length);
    const liveTracks = () => page.evaluate(() => window.__cams.flatMap(s => s.getTracks()).filter(x => x.readyState === 'live').length);
    await gum(page, 'canvas');
    await openGet(page);
    /* listeners for the page being hidden and shown, added from here on and not taken off again */
    await page.evaluate(() => {
      const on = new Set();
      for(const target of [document, window]){
        const add = target.addEventListener.bind(target), remove = target.removeEventListener.bind(target);
        const key = (type, fn) => { if(!['visibilitychange', 'pagehide', 'pageshow'].includes(type)) return null;
          return [...on].find(k => k.target === target && k.type === type && k.fn === fn) || {target, type, fn}; };
        target.addEventListener = (type, fn, o) => { const k = key(type, fn); if(k) on.add(k); add(type, fn, o); };
        target.removeEventListener = (type, fn, o) => { const k = key(type, fn); if(k) on.delete(k); remove(type, fn, o); };
      }
      window.__listeners = () => [...on].map(k => k.type);
    });

    /* two taps on Scan, however close: one box, one question */
    for(const [what, twice] of [['a double tap', () => page.dblclick('.getcode [data-scan]')],
      ['two taps in one turn', () => page.evaluate(() => { const b = document.querySelector('.getcode [data-scan]'); b.click(); b.click(); })]]){
      const before = await asks();
      await twice();
      await live(page, what);
      assert(await box(page).count() === 1 && await asks() === before + 1, `${what}: ${await box(page).count()} boxes, ${await asks() - before} questions`);
      assert(await page.evaluate(() => window.__locks()) > 0, 'the screen is not kept on while scanning');
      await box(page).locator('[data-x]').click();
      await quietAfter(page, what);
      assert(await page.evaluate(() => window.__locks()) === 0, 'the screen is still kept on after the box closed');
      const left = await page.evaluate(() => window.__listeners());
      assert(!left.length, 'listeners left after closing: ' + left.join(', '));
    }
    await page.click('.getcode [data-scan]'); await live(page);
    assert((await page.evaluate(() => window.__listeners())).length >= 3, 'the listeners are not counted: the case proves nothing');
    await box(page).locator('[data-x]').click();
    await quietAfter(page, 'closed');
    assert(!(await page.evaluate(() => window.__listeners())).length, 'listeners left after closing');

    /* hidden and shown: off, then on once */
    await page.click('.getcode [data-scan]'); await live(page);
    let before = await asks();
    await setHidden(page, true);
    await quietAfter(page, 'the page hidden');
    assert(await asks() === before, 'a hidden page asked for the camera');
    await setHidden(page, false);
    await live(page, 'the camera when the page is shown again');
    await sleep(400);
    assert(await asks() === before + 1 && await liveTracks() === 1, `shown again: ${await asks() - before} questions, ${await liveTracks()} live`);

    /* hidden with a camera that is not on: showing does not start one */
    await setHidden(page, true); await setHidden(page, false); await live(page);
    await box(page).locator('[data-x]').click();
    await quietAfter(page, 'closed');
    before = await asks();
    await setHidden(page, true); await setHidden(page, false);
    await sleep(500);
    assert(await asks() === before, 'a closed box asks for the camera when the page is shown');

    /* closed while the permission question is open: the late stream is stopped at once */
    await gum(page, 'held');
    let cams;
    for(const [how, close] of [['Cancel', () => box(page).locator('[data-x]').click()], ['Escape', () => page.keyboard.press('Escape')]]){
      await sleep(450);                       // a tap within 400 ms of Cancel is a double tap's second
      await page.click('.getcode [data-scan]');
      await until(() => page.evaluate(() => window.__held.length === 1), how + ': no question is open');
      await close();
      await box(page).waitFor({state: 'detached'});
      cams = await page.evaluate(() => window.__cams.length);
      await page.evaluate(() => window.__answer('canvas'));
      await until(() => page.evaluate(n => window.__cams.length === n + 1, cams), 'no late stream came');
      await sleep(300);
      await quietAfter(page, 'the answer after ' + how);
    }

    /* a second start before the first answer: one camera, not two */
    await page.click('.getcode [data-scan]');
    await until(() => page.evaluate(() => window.__held.length === 1), 'no question is open');
    await setHidden(page, true); await setHidden(page, false);
    await until(() => page.evaluate(() => window.__held.length === 2), 'hidden and shown while asking: no second question');
    await sleep(300);
    assert(await page.evaluate(() => window.__held.length) === 2, 'more than two questions');
    await page.evaluate(() => window.__answer('canvas'));
    await live(page, 'the camera after two starts');
    await sleep(500);
    assert(await liveTracks() === 1, 'live cameras after two starts: ' + await liveTracks());
    await box(page).locator('[data-x]').click();
    await quietAfter(page, 'closed after two starts');

    /* hidden while asking and answered while hidden: off, and one start when the page is shown */
    await page.click('.getcode [data-scan]');
    await until(() => page.evaluate(() => window.__held.length === 1), 'no question is open');
    await setHidden(page, true);
    before = await asks();
    cams = await page.evaluate(() => window.__cams.length);
    await page.evaluate(() => window.__answer('canvas'));
    await until(() => page.evaluate(n => window.__cams.length === n + 1, cams), 'no late stream came');
    await sleep(300);
    await camOff(page, 'answered while hidden');
    assert(await asks() === before, 'a hidden page asked again');
    await gum(page, 'canvas');
    await setHidden(page, false);
    await live(page, 'the camera when shown after a hidden answer');
    assert(await asks() === before + 1 && await liveTracks() === 1, `shown: ${await asks() - before} questions, ${await liveTracks()} live`);

    /* the picker cancelled while the page is hidden: off until shown */
    await Promise.all([page.waitForEvent('filechooser', {timeout: 5000}), box(page).locator('[data-photo]').click()]);
    await setHidden(page, true);
    before = await asks();
    await box(page).locator('input[data-photofile]').dispatchEvent('cancel');
    await sleep(500);
    await camOff(page, 'a picker cancelled while hidden');
    assert(await asks() === before, 'a hidden page asked for the camera after a cancelled picker');
    await setHidden(page, false);
    await live(page, 'the camera when shown after a cancelled picker');
    assert(await asks() === before + 1 && await liveTracks() === 1, `shown: ${await asks() - before} questions, ${await liveTracks()} live`);
    await box(page).locator('[data-x]').click();
    await quietAfter(page, 'closed');

    /* a code found: off, and stays off */
    await gum(page, 'canvas');
    await page.click('.getcode [data-scan]'); await live(page);
    await paint(page, 'CHARTSHARK:ZZZZZZZZ');
    await failedWith(page, 'ZZZZ-ZZZZ', SENTENCE.none, 'a code with nothing behind it');
    await quietAfter(page, 'a code found');
    assert(await page.evaluate(() => window.__locks()) === 0, 'the screen is still kept on');
    await closeGet(page);
    await checkQuiet(t, 'the scanner', [], ['ZZZZZZZZ']);
  } finally { await t.close(); }
}

/* ---------- scan 6 ---------- */
/* The picture of the SVG, module by module, against the matrix of qrText(code): every pixel black or white, every module whole. */
async function checkDrawn(page, code, what){
  const svg = page.locator('.modal.codebox [data-qr] svg');
  await svg.waitFor({timeout: 15000});
  const a = await svg.evaluate(e => ({vb: e.getAttribute('viewBox'), role: e.getAttribute('role'), label: e.getAttribute('aria-label'), crisp: e.getAttribute('shape-rendering'),
    paths: e.querySelectorAll('path').length, w: e.getBoundingClientRect().width, h: e.getBoundingClientRect().height, box: e.closest('.box').clientWidth}));
  const want = await matrix('CHARTSHARK:' + code, 'alphanumeric'), n = want.length;
  assert(a.vb === `0 0 ${n} ${n}` && a.role === 'img' && a.label === 'QR code' && a.crisp === 'crispEdges' && a.paths === 1, `${what}: the SVG is ${JSON.stringify(a)}, ${n} modules wanted`);
  assert(Math.abs(a.w - a.h) < 1 && a.w >= 180 && a.w <= 260 && a.w <= a.box, `${what}: the QR code is ${a.w} x ${a.h} in a box of ${a.box}`);
  const png = await svg.screenshot();
  const bad = await page.evaluate(async ([src, m]) => {
    const img = new Image(); img.src = src; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const x = c.getContext('2d', {willReadFrequently: true}); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data, n = m.length, ux = c.width / n, uy = c.height / n;
    let grey = 0, wrong = 0;
    /* a screenshot of an element at a fractional place may carry one row of its neighbour: the outermost pixels are left out */
    for(let y = 1; y < c.height - 1; y++) for(let px = 1; px < c.width - 1; px++){
      const i = (y * c.width + px) * 4, dark = d[i] < 40 && d[i + 1] < 40 && d[i + 2] < 40, light = d[i] > 215 && d[i + 1] > 215 && d[i + 2] > 215;
      if(!dark && !light){ grey++; continue; }
      const fx = (px + .5) / ux, fy = (y + .5) / uy;
      if(Math.abs(fx - Math.round(fx)) * ux < 1.5 || Math.abs(fy - Math.round(fy)) * uy < 1.5) continue;     // the seam between two modules
      if(dark !== !!m[Math.floor(fy)][Math.floor(fx)]) wrong++;
    }
    return {grey, wrong};
  }, ['data:image/png;base64,' + png.toString('base64'), want]);
  assert(!bad.grey && !bad.wrong, `${what}: ${bad.grey} pixels neither black nor white, ${bad.wrong} pixels in the wrong module (the white edge included)`);
  assert(await readPng(page, png) === 'CHARTSHARK:' + code, `${what}: the QR code reads ${await readPng(page, png)}`);
  return svg.evaluate(e => e.querySelector('path').getAttribute('d'));
}
async function loopYourCode(ctx){
  const a = await tablet(ctx, {fixtures: true, init: [[SPY]]});
  let b;
  try{
    const {page, drop} = a;
    await readySong(page, 'Two-page');
    const code = await getCode(page);
    let d;
    for(const theme of ['light', 'dark']){
      await page.emulateMedia({colorScheme: theme});
      d = await checkDrawn(page, code, theme + ' theme');
    }
    await page.emulateMedia({colorScheme: 'light'});
    const both = await page.evaluate(() => { const m = document.querySelector('.modal.codebox .box'), inside = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth; };
      return {letters: inside(m.querySelector('[data-code]')), qr: inside(m.querySelector('[data-qr] svg')), buttons: inside(m.querySelector('.btns')), scrolls: m.scrollHeight > m.clientHeight + 1}; });
    assert(both.letters && both.qr && both.buttons && !both.scrolls, 'at 1280x800 not all of "Your code" is on the screen: ' + JSON.stringify(both));
    const text = await page.locator('.codebox').textContent();
    assert(text.includes('Get charts with a code') && text.includes('Scan') && text.includes('not with the camera app'), 'the words of the box: ' + text);
    assert(await page.evaluate(() => window.__locks()) > 0, 'the screen is not kept on while "Your code" shows');
    await done(page);
    assert(await page.evaluate(() => window.__locks()) === 0, 'the screen is still kept on after Done');
    assert(await page.evaluate(() => window.__asks.length) === 0, 'showing a code asked for the camera');

    /* Show brings the same one back, and Stop sharing works from there */
    await openGet(page);
    await page.click(`.getcode [data-showcode="${code}"]`);
    assert(await codeShown(page) === code && await page.locator('.modal').count() === 1, 'Show did not bring "Your code" back by itself');
    assert(await checkDrawn(page, code, 'after Show') === d, 'Show drew another QR code');
    assert(await page.evaluate(() => window.__locks()) > 0, 'the screen is not kept on after Show');
    await page.keyboard.press('Escape'); await noModal(page);
    assert(await page.evaluate(() => window.__locks()) === 0, 'the screen is still kept on after Escape');
    assert(await page.evaluate(() => document.activeElement.id === 'menuBtn'), 'the focus is not back on the menu button');

    /* offline, from the stored app */
    await page.evaluate(() => navigator.serviceWorker.ready);
    await waitInstalled(page, cacheName(ctx.root), precachePaths(ctx.root));
    const online = await goOffline(a.context, ctx.server);
    try{
      await page.reload(); await page.waitForSelector('#libList [data-open]');
      await openGet(page);
      await page.click(`.getcode [data-showcode="${code}"]`);
      await checkDrawn(page, code, 'offline');
      await done(page);
    } finally { await online(); }

    await openGet(page);
    await page.click(`.getcode [data-showcode="${code}"]`);
    await clearToast(page);
    await stopTwice(page.locator('.codebox [data-stop]'));
    await until(async () => await toastText(page) === SHARING_STOPPED, 'the toast after Stop sharing');
    await noModal(page);
    assert(!(await keptCodes(page)).length && !drop.drops().length, 'Stop sharing from the shown code left it');
    await checkQuiet(a, 'sender', [], [code]);

    /* the drawing part is slow, or cannot be loaded at all */
    b = await tablet(ctx, {fixtures: false, opts: {serviceWorkers: 'block'}});
    let release, wanted = 0;
    const gate = new Promise(r => { release = r; });
    await b.context.route('**/vendor/qr/index.js', async route => { wanted++; await gate; await route.abort(); });
    await b.page.reload(); await b.page.waitForSelector('#libList, #view');
    await b.page.setInputFiles('#file', {name: 'Lonely.pdf', mimeType: 'application/pdf', buffer: await onePage()});
    await b.page.waitForSelector('#libList [data-open]');
    await readySong(b.page, 'Lonely');
    const second = await getCode(b.page);
    await until(() => wanted === 1, 'the drawing part was not asked for');
    const place = await b.page.locator('.codebox [data-qr]').boundingBox();
    assert(place && place.height >= 150 && place.width >= 150, 'no place is kept for the QR code while it is drawn: ' + JSON.stringify(place));
    release();
    await until(async () => !(await b.page.locator('.codebox [data-qr]').isVisible()), 'the empty place stayed');
    assert(await codeShown(b.page) === second, 'the letters are gone');
    await done(b.page);
    await checkQuiet(b, 'no QR drawing', [], [second]);

    /* qrText and readQr: only ours pass */
    const res = await page.evaluate(async () => {
      const {qrText, readQr} = await import('./js/dropcode.js');
      const abc = '0123456789ABCDEFGHJKMNPQRSTVWXYZ', odd = abc + 'ILOUilou abcxyz-:._\n\t é';
      let seed = 7; const rnd = n => { seed = (seed * 48271) % 2147483647; return seed % n; };
      const word = (from, len) => Array.from({length: len}, () => from[rnd(from.length)]).join('');
      const all = [];
      for(let i = 0; i < 5000; i++){
        const head = rnd(6) ? 'CHARTSHARK:' : ['chartshark:', 'CHARTSHARK', 'CHARTSHARK: ', ' CHARTSHARK:', '', 'https://CHARTSHARK:', 'CHARTSHARQ:'][rnd(7)];
        all.push(head + word(rnd(3) ? abc : odd, rnd(3) ? 8 : rnd(12)) + (rnd(12) ? '' : word(odd, 1 + rnd(3))));
      }
      all.push('CHARTSHARK:KX4P7MTR\n', 'CHARTSHARK:KX4P7MTR', qrText('01K01ZQ7'), '');
      return {text: qrText('KX4P7MTR'), got: all.map(x => [x, readQr(x)])};
    });
    assert(res.text === 'CHARTSHARK:KX4P7MTR', 'qrText: ' + res.text);
    let good = 0;
    for(const [x, got] of res.got){
      const m = OURS.exec(x), want = m && m[0] === x ? m[1] : null;
      if(want) good++;
      assert(got === want, `readQr(${JSON.stringify(x)}) is ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
    }
    assert(good > 500 && good < 4500, 'of the random texts ' + good + ' are ours: the case proves little');
  } finally { await a.close(); if(b) await b.close(); }
}
async function onePage(){
  const d = await PDFDocument.create(); d.addPage([300, 400]).drawText('Lonely', {x: 20, y: 300, size: 12});
  return Buffer.from(await d.save());
}

/* ---------- scan 7 ---------- */
async function loopHosts(ctx){
  const a = await tablet(ctx, {fixtures: true});
  let b;
  try{
    const code = await sendSong(a.page, 'Two-page');
    b = await spyTablet(ctx, {share: a});
    const {page, drop} = b;
    const own = new URL(ctx.base).host, seen = [];
    b.context.on('request', r => { if(!/^(blob|data):/.test(r.url())) seen.push(new URL(r.url()).host); });
    await gum(page, 'canvas');
    await openScan(page); await live(page);
    for(const text of ['https://example.com/x', null]){ await paint(page, text); await sleep(1200); }
    assert(seen.every(h => h === own) && !drop.requestsBy('B').length, 'while scanning, requests to ' + [...new Set(seen)].join(', '));
    await paint(page, 'CHARTSHARK:' + code);
    await addIt(page);
    assert(seen.every(h => h === own || h === 'firestore.googleapis.com') && seen.includes('firestore.googleapis.com'), 'requests to ' + [...new Set(seen)].join(', '));
    await quietAfter(page, 'after the delivery');
    await checkQuiet(a, 'sender', [], [code]);
    await checkQuiet(b, 'receiver', [], [code]);
  } finally { await a.close(); if(b) await b.close(); }
}

/* ---------- scan 8 ---------- */
const sentCodes = n => Array.from({length: n}, (_, i) => ({code: 'KX4P7MT' + i, id: '0'.repeat(31) + i, parts: 1, label: 'Song number ' + i}));
/* Two touch taps on one spot, 120 ms apart. `between` runs after the first: it says what is under the finger now (the case must
   not be empty) and counts the clicks that reach a button of the box there. */
async function twice(page, button, top, what, across = .5, down = .5){
  await button.scrollIntoViewIfNeeded();
  const r = await button.boundingBox(), x = r.x + r.width * across, y = r.y + r.height * down;
  const at = Date.now();
  await page.touchscreen.tap(x, y);
  const under = await page.evaluate(([x, y, top]) => {
    window.__pressed = [];
    const m = document.querySelector(top), e = document.elementFromPoint(x, y);
    for(const b of m.querySelectorAll('button')) b.addEventListener('click', () => window.__pressed.push(b.textContent));
    return e && m.contains(e) && e.closest('button') ? e.closest('button').textContent : null;
  }, [x, y, top]);
  assert(under, `${what}: no button of the new box is under the second tap, so the case proves nothing`);
  await sleep(Math.max(0, 120 - (Date.now() - at)));
  await page.touchscreen.tap(x, y);
  assert(Date.now() - at < 390, what + ': the two taps were too far apart to count');
  await sleep(500);
  const pressed = await page.evaluate(() => window.__pressed);
  assert(!pressed.length, `${what}: the second tap pressed ${pressed.join(', ')} (${under} was under it)`);
}
/* Try the camera again comes on a live camera in its own row: Cancel and Take a photo stay where they are, and a double tap on it
   asks once. */
async function againCase(ctx, [width, height]){
  const what = width + 'x' + height, t = await spyTablet(ctx, {fixtures: true, opts: {viewport: {width, height}, hasTouch: true}});
  try{
    const {page} = t;
    let choosers = 0;
    page.on('filechooser', () => choosers++);
    await shorten(page, 1500);
    await gum(page, 'canvas');
    await openScan(page); await live(page, what);
    const places = () => box(page).evaluate(m => ({cancel: m.querySelector('[data-x]').getBoundingClientRect(), photo: m.querySelector('[data-photo]').getBoundingClientRect(),
      scroll: m.firstElementChild.scrollHeight - m.firstElementChild.clientHeight,
      view: m.querySelector('.scanview').getBoundingClientRect().height}));
    const before = await places();
    const again = box(page).locator('[data-again]');
    assert(await again.isHidden(), what + ': the button was there from the start: the case proves nothing');
    await again.waitFor({state: 'visible', timeout: 8000});
    assert(await say(page) === NOTHING, what + ': the line with the button is ' + await say(page));
    const after = await places();
    for(const k of ['cancel', 'photo']) assert(Math.abs(before[k].x - after[k].x) <= 2 && Math.abs(before[k].y - after[k].y) <= 2,
      `${what}: ${k} moved from ${before[k].x},${before[k].y} to ${after[k].x},${after[k].y}`);
    assert(before.scroll <= 1 && after.scroll <= 1, `${what}: the box scrolls (${before.scroll} px before, ${after.scroll} px after; the picture is ${before.view} px)`);
    const r = await again.boundingBox(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    assert(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-again]'), [x, y]), what + ': the button is covered');
    const asks = await page.evaluate(() => window.__asks.length);
    await shorten(page, 600000);
    const at = Date.now();
    await page.touchscreen.tap(x, y);
    await sleep(Math.max(0, 100 - (Date.now() - at)));
    await page.touchscreen.tap(x, y);
    assert(Date.now() - at < 390, what + ': the two taps were too far apart to count');
    await live(page, what + ', the camera after the double tap');
    await sleep(500);
    assert(await page.evaluate(() => window.__asks.length) === asks + 1 && !choosers && await box(page).count() === 1,
      `${what}: after the double tap, ${await page.evaluate(() => window.__asks.length) - asks} questions, ${choosers} pickers, ${await box(page).count()} boxes`);
    await box(page).locator('[data-x]').click();
    await quietAfter(page, what);
    await checkQuiet(t, what);
  } finally { await t.close(); }
}
async function loopDoubleTaps(ctx){
  for(const size of [[1280, 800], [820, 1180], [390, 844], [360, 640], [800, 360]]) await againCase(ctx, size);
  for(const [vp, n] of [[{width: 360, height: 640}, 4], [{width: 800, height: 1280}, 7]]){
    const t = await spyTablet(ctx, {fixtures: true, opts: {viewport: vp, hasTouch: true}});
    try{
      const {page} = t;
      let choosers = 0;
      page.on('filechooser', () => choosers++);
      await page.evaluate(v => localStorage.setItem('ss-codes', JSON.stringify(v.map(e => ({...e, until: Date.now() + 20 * 3600e3})))), sentCodes(n));
      await openGet(page);
      assert(await page.locator('.getcode [data-showcode]').count() === n, 'the codes seeded are not listed');
      if(n === 4){
        await gum(page, 'canvas');
        await twice(page, page.locator('.getcode [data-scan]'), '.modal.scanbox', 'Scan', .5, .9);      // low on Scan: "Take a photo" comes under it
        assert(await box(page).count() === 1 && !choosers && await page.evaluate(() => window.__asks.length) === 1, 'after the double tap on Scan: the box, the picker or the camera');
        await live(page);
        await twice(page, box(page).locator('[data-x]'), '.modal.getcode', 'Cancel in the scan box', .88, .15);     // over the other box's own Cancel
        assert(!(await box(page).count()) && await page.locator('.modal.getcode').count() === 1, 'after the double tap on Cancel: the scan box is open again, or the other box closed');
        assert(!(await page.locator('.getcode [data-armed]').count()) && await page.evaluate(() => window.__asks.length) === 1, 'the second tap armed a button or asked for the camera');
        await quietAfter(page, 'after the double tap on Cancel');
      }else{
        await twice(page, page.locator('.getcode [data-showcode]').last(), '.modal.codebox', 'Show');
        assert(await page.locator('.modal.codebox').count() === 1 && !(await page.locator('.codebox [data-armed]').count()), '"Your code" after the double tap');
      }
      await checkQuiet(t, 'double taps');
    } finally { await t.close(); }
  }
}

const only = run => async ctx => { if(WEBKIT){ console.log('  (skipped: the pretend cameras are Chromium\'s)'); return; } await run(ctx); };
export const loops = [
  {name: 'scan 1: the QR code on one tablet\'s screen, read by another tablet\'s camera, brings the charts', run: only(loopClosed)},
  {name: 'scan 2: a QR code that is not ours is named and never used, and closing turns the camera off', run: only(loopNotOurs)},
  {name: 'scan 3: a camera that does not work says why, can be tried again, and typing still works', run: only(loopBroken)},
  {name: 'scan 4: a photo of the QR code does the same as the camera', run: only(loopPhoto)},
  {name: 'scan 5: the camera is off whenever it is not needed', run: only(loopOff)},
  {name: 'scan 6: "Your code" shows a QR code that says the code, black on white, offline too', run: only(loopYourCode)},
  {name: 'scan 7: nothing goes to another host while scanning until a code is found', run: only(loopHosts)},
  {name: 'scan 8: the second tap of a double tap presses nothing in the box the first one opened or uncovered', run: only(loopDoubleTaps)},
];
