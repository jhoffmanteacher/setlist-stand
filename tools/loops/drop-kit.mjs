/*
 * Shared by the drop-off loops (dropoff.loop.mjs, dropoff2.loop.mjs): tablets on one stand-in server, the real taps of a send and
 * a get, and the checks every case ends with. The stand-in (fake-firestore.mjs) is the only thing that is not real.
 */

import {randomBytes} from 'node:crypto';
import {PDFDocument, assert, sleep, snapshot, normalise, diff, openAppMenu, openSetMenu} from './harness.mjs';
import {songsOf, importFixtures} from './share-lib.mjs';
import {songAct} from './songrow.mjs';
import {installFakeFirestore} from './fake-firestore.mjs';

export const PLAIN = 1000000 - 28;
export const SENTENCE = {
  offline: 'Cannot reach the online drop-off. Check the internet connection, then try again.',
  full: 'The online drop-off has used up its free amount for now. It usually works again the next day. Until then, charts can be shared as a file.',
  busy: 'The online drop-off is busy right now. Wait a minute, then try again.',
  none: 'There are no charts for that code. Check each letter and number. A code works for 24 hours, so if it is older, ask for a new one.',
  ended: 'That code no longer works. A code lasts 24 hours, so ask for a new one.',
  partial: 'Those charts are not all there. The sender may have stopped sharing them. Ask for a new code.',
  damaged: 'Those charts arrived damaged. Try again, or ask for a new code.',
  newer: 'Those charts were sent from a newer ChartShark. Update this one, then try again.',
  other: 'The online drop-off did not work as expected. Try again later. Until then, charts can be shared as a file.',
  notACode: 'That does not look like a code. It is 8 letters and numbers, like KX4P-7MTR.',
};
export const SHARING_STOPPED = 'Sharing stopped. That code no longer works.', SEND_STOPPED = 'Stopped. No code was made.';
export const HOUR = 3600e3;

/* A tablet on the drop-off. share: the tablet whose server this one also talks to. init: scripts run before the app.
   opts: more for the session (a browser of its own with a pretend camera, a phone's window). */
export async function tablet(ctx, {share = null, name = share ? 'B' : 'A', fixtures = false, init = [], opts = {}} = {}){
  const s = await ctx.session({serviceWorkers: process.env.SS_BROWSER === 'webkit' ? 'block' : 'allow', ...opts});
  const drop = await installFakeFirestore(s.context, {name, ...(share ? {share: share.drop} : {})});
  for(const [fn, arg] of init) await s.context.addInitScript(fn, arg);
  await s.goto('');
  if(fixtures) await importFixtures(s.page);
  return {s, page: s.page, context: s.context, drop, name, close: () => s.close()};
}

export const tune = (page, values) => page.evaluate(async v => { const m = await import('./js/drop.js'); Object.assign(m.tuning, v); }, values);
export const lib = async page => normalise(await snapshot(page));
export const unchanged = async (page, before, what) => { const d = diff(before, await lib(page)); assert(!d.length, what + ' changed the library: ' + d.join(' | ')); };

export const until = async (fn, what, ms = 15000) => { const end = Date.now() + ms; while(Date.now() < end){ if(await fn()) return; await sleep(40); } throw new Error('timed out: ' + what); };
export const noModal = page => page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 15000});
export const dialog = (page, title) => page.locator('.modal [role=dialog]', {hasText: title});
export const toastText = page => page.locator('#toast').textContent();
export const clearToast = page => page.evaluate(() => { document.querySelector('#toast').textContent = ''; });

/* ---------- what every case ends with ---------- */
export const problems = page => page.evaluate(() => JSON.parse(localStorage.getItem('ss-problems') || '[]').map(p => p.kind + ': ' + p.msg));
/* No page error, exactly the quiet lines expected in the Problem log, and no code, id or address in it. */
export async function checkQuiet(t, what, lines = [], codes = []){
  const bad = t.s.errors.filter(e => !/Failed to load resource/.test(e));
  assert(!bad.length, `${what}: errors: ${bad.join(' | ')}`);
  const log = await problems(t.page);
  assert(JSON.stringify(log) === JSON.stringify(lines), `${what}: the Problem log is ${JSON.stringify(log)}, expected ${JSON.stringify(lines)}`);
  const secrets = [...codes.flatMap(c => [c, c.slice(0, 4) + '-' + c.slice(4)]), ...t.drop.drops().map(d => d.id), 'firestore', 'googleapis', 'chartshark-dropoff'];
  const raw = (await t.page.evaluate(() => localStorage.getItem('ss-problems') || '')).toLowerCase();
  for(const x of secrets) assert(!raw.includes(x.toLowerCase()), `${what}: the Problem log holds ${x}`);
}

/* ---------- sending ---------- */
/* To the "Ready to send" box, answering the marks question when it comes. */
export async function toReady(page, {marks = false} = {}){
  const box = page.locator('.modal [data-item="with"]'), ready = dialog(page, 'Ready to send');
  await box.or(ready).first().waitFor({timeout: 30000});
  if(await box.count()) await page.click(`.modal [data-item="${marks ? 'with' : 'without'}"]`);
  await ready.waitFor({timeout: 30000});
  return ready;
}
export const idOfSong = async (page, start) => (await songsOf(page)).find(x => (x.song || x.title).toLowerCase().startsWith(start.toLowerCase())).id;
export const readySong = async (page, start, opts) => { await page.click('#tLib'); await songAct(page, 'share', await idOfSong(page, start)); return toReady(page, opts); };
export async function readySet(page, opts){
  await page.click('#tSets'); await page.click('#view [data-set]'); await page.waitForSelector('#view [data-setmenu]');
  await openSetMenu(page, 'share');
  return toReady(page, opts);
}
/* Waits for "Your code" and reads the code off the screen. */
export async function codeShown(page){
  const el = page.locator('.modal.codebox [data-code]');
  await el.waitFor({timeout: 30000});
  const shown = (await el.textContent()).trim();
  assert(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/.test(shown), 'the code on the screen: ' + shown);
  return shown.replace('-', '');
}
export async function getCode(page){ await page.click('.modal [data-getcode]'); return codeShown(page); }
/* Stop sharing takes two taps, and the second counts only 400 ms or more after the first: here the time is the point. */
export async function stopTwice(button){ await button.click(); await sleep(450); await button.click(); }
export async function done(page){ await page.click('.modal.codebox [data-x]'); await noModal(page); }
/* Send one song with a code; the boxes are closed. */
export async function sendSong(page, start, opts){
  await readySong(page, start, opts);
  const code = await getCode(page);
  await done(page);
  return code;
}

/* ---------- getting ---------- */
export async function openGet(page){
  if(!(await page.locator('.modal.getcode').count())){ await page.click('#tLib'); await openAppMenu(page, 'getcode'); }
  await page.locator('.modal.getcode [data-codein]').waitFor();
}
export async function tapGet(page, text){
  await openGet(page);
  await page.fill('.modal.getcode [data-codein]', text);
  await clearToast(page);
  await page.click('.modal.getcode [data-ok]');
}
const errLine = page => page.locator('.modal.getcode [data-err]:not([hidden])');
/* The sentence under the field, once the get has ended; the text typed is still there and the field has the focus. */
export async function failedWith(page, text, sentence, what){
  await errLine(page).waitFor({timeout: 30000});
  const got = await errLine(page).textContent();
  assert(got === sentence, `${what}: the sentence is ${JSON.stringify(got)}, expected ${JSON.stringify(sentence)}`);
  const at = await page.evaluate(() => ({value: document.querySelector('.getcode [data-codein]').value, focus: !!document.activeElement && document.activeElement.matches('.getcode [data-codein]'),
    modals: document.querySelectorAll('.modal').length}));
  assert(at.value === text, `${what}: what was typed is gone: ${JSON.stringify(at.value)}`);
  assert(at.focus && at.modals === 1, `${what}: focus or boxes: ${JSON.stringify(at)}`);
}
export async function closeGet(page){ await page.click('.modal.getcode [data-x]'); await noModal(page); }
export const importBox = async page => { const d = dialog(page, 'Import share package'); await d.waitFor({timeout: 30000}); return d; };
export async function addIt(page){
  await importBox(page); await clearToast(page);
  await page.click('.modal [data-ok]');
  await page.waitForFunction(() => /Added|setlist/.test(document.querySelector('#toast').textContent), null, {timeout: 20000});
  await noModal(page);
}
export async function cancelIt(page){ await importBox(page); await page.click('.modal [data-x]'); await noModal(page); }

/* ---------- a chart big enough for several parts: a stream of random bytes inside a real PDF (it does not squeeze) ---------- */
export async function addBig(page, name = 'Big Noise Chart', bytes = 3.2e6){
  const d = await PDFDocument.create();
  d.addPage([300, 400]).drawText(name, {x: 20, y: 300, size: 12});
  d.context.register(d.context.stream(randomBytes(bytes)));
  const n = (await songsOf(page)).length;
  await page.click('#tLib');
  await page.setInputFiles('#file', {name: name + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await d.save())});
  await until(async () => (await songsOf(page)).length === n + 1, 'the big chart was not added', 30000);
}

/* ---------- holding a request at the server ---------- */
const PATH = /\/documents\/drops\/[0-9a-f]{32}/;
export const isHeaderGet = e => e.method === 'GET' && PATH.test(e.path) && !e.path.includes('/parts/');
export const isPartGet = n => e => e.method === 'GET' && e.path.endsWith('/parts/' + n);
const writesOf = e => { try{ return JSON.parse(e.body).writes || []; }catch(x){ return []; } };
export const writtenPart = e => { for(const w of writesOf(e)){ const m = w.update && /\/parts\/(\d+)$/.exec(w.update.name); if(m) return Number(m[1]); } return null; };
export const isPartPut = n => e => writtenPart(e) === n;
export const isHeaderPut = e => writesOf(e).some(w => w.update && /\/drops\/[0-9a-f]{32}$/.test(w.update.name));
export const isDelete = e => writesOf(e).some(w => w.delete);
/* Requests that match wait at the server until release(). `seen` counts them. */
export function hold(drop, match){
  const orig = drop.handle;
  let open;
  const gate = new Promise(r => { open = r; });
  const h = {seen: 0, release(){ open(); }, off(){ open(); drop.handle = orig; }};
  drop.handle = async a => { if(match(a)){ h.seen++; await gate; } return orig(a); };
  return h;
}
export {songsOf};

/* ---------- the share sheet and the clipboard ---------- */
/* A share sheet that must be called inside the tap. __share: 'ok' | 'abort' | 'fail' | 'hang' (stays open until __sheetDone()). */
export const SHEET = () => {
  window.__texts = []; window.__share = 'ok';
  let inTap = false;
  window.addEventListener('click', e => {                   // share() must be called inside the tap, with no wait before it
    const b = e.isTrusted && e.target.closest && e.target.closest('[data-sendcode]');
    if(!b) return;
    e.stopImmediatePropagation(); inTap = true; try{ b.click(); } finally{ inTap = false; }
  }, true);
  Object.defineProperty(navigator, 'share', {configurable: true, value: d => {
    if(!inTap) return Promise.reject(new DOMException('not in the tap', 'NotAllowedError'));
    window.__texts.push(d.text);
    if(window.__share === 'abort') return Promise.reject(new DOMException('closed', 'AbortError'));
    if(window.__share === 'fail') return Promise.reject(new DOMException('no', 'NotAllowedError'));
    if(window.__share === 'hang') return new Promise(ok => { window.__sheetDone = ok; });
    return Promise.resolve();
  }});
  window.__copied = [];
  Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: t => { window.__copied.push(t); return Promise.resolve(); }}});
};
/* No share sheet at all, only a clipboard. */
export const NO_SHEET = () => {
  Object.defineProperty(navigator, 'share', {configurable: true, value: undefined});
  window.__copied = [];
  Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: t => { window.__copied.push(t); return Promise.resolve(); }}});
};
export const shownCode = c => c.slice(0, 4) + '-' + c.slice(4);
/* "Thursday 10:15 PM" for the newest code kept, as the tablet itself would write it. */
export const untilText = page => page.evaluate(() => { const d = new Date(JSON.parse(localStorage.getItem('ss-codes'))[0].until); return `${d.toLocaleDateString([], {weekday: 'long'})} ${d.toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'})}`; });
export const messageFor = (label, code, when) => `Charts for you: ${label}. Open ChartShark, tap the menu (☰), then Get charts with a code, and type ${shownCode(code)}. It works until ${when}. If your menu does not have that line, update ChartShark first: open it with internet, wait a minute and tap "Updated. Tap to reload".`;
export const codeRows = page => page.locator('.getcode .codes .mrow').evaluateAll(all => all.map(r => [r.querySelector('.mname').textContent, r.querySelector('b').textContent]));
export const keptCodes = page => page.evaluate(() => JSON.parse(localStorage.getItem('ss-codes') || '[]').map(e => e.code));
