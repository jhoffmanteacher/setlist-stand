/*
 * Shared by the QR code and Scan loops (scan.loop.mjs, phone.loop.mjs): two pretend cameras, the spy that says whether a camera is
 * really off, and the pictures of QR codes.
 *
 * The first pretend camera is Chromium's own, fed from a .y4m file that the test writes in the temp folder (cameraBrowser, writeCamera):
 * the file is read each time the camera is opened. The second is a canvas the test paints (window.__gum = 'canvas', window.__scene),
 * for the cases that change the picture while the camera is on, or make the camera misbehave.
 */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {ROOT, TMP, assert, sleep} from './harness.mjs';
import {launchBrowser} from './browser.mjs';
import {openGet, until} from './drop-kit.mjs';

export const POINT = 'Point the camera at the QR code on the other screen.';
export const STARTING = 'Starting the camera…';
export const NOT_OURS = 'That QR code is not from ChartShark.';
export const CAM = {
  refused: "ChartShark is not allowed to use the camera. Allow it in this device's settings, take a photo, or go back and type the code.",
  none: 'No camera was found. Go back and type the code.',
  busy: 'Another app is using the camera. Close it and try again, or go back and type the code.',
  dead: 'The camera did not start. Try again, take a photo, or go back and type the code.',
};
export const NOTHING = 'No code found yet. Hold it closer, try the camera again, or take a photo.';
export const NO_READER = 'The QR reader could not be loaded. Try again, or go back and type the code.';
export const PHOTO = {
  noCode: 'No QR code was found in that photo. Hold the camera closer and straight, and try again.',
  unreadable: 'That photo could not be read.',
};

/* ---------- the spy ---------- */
/* Runs before the app. window.__asks: every constraints object asked for. window.__cams: every stream handed out. window.__gum: null (the
   browser's camera), 'canvas', 'black' (a stream that never has a picture), 'dark' (a picture, all black), 'held' (the permission question stays open until
   window.__answer(kind)), or 'reject:<name>'. window.__looks: frames of a video drawn on a canvas. window.__timers(): timers that
   js/scan.js started and that are still to run. window.__locks(): screen-on locks held now. */
export const SPY = () => {
  window.__asks = []; window.__cams = []; window.__gum = window.__gum || null; window.__scene = null; window.__held = [];
  const painted = () => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 480;
    const x = c.getContext('2d');
    const paint = () => {
      x.fillStyle = '#777'; x.fillRect(0, 0, 640, 480);
      const m = window.__scene;
      if(!m){ x.fillStyle = '#888'; x.fillRect(100, 100, 200, 120); return; }
      const u = Math.floor(400 / m.length), left = (640 - u * m.length) / 2, top = (480 - u * m.length) / 2;
      x.fillStyle = '#fff'; x.fillRect(left, top, u * m.length, u * m.length);
      x.fillStyle = '#000'; m.forEach((row, j) => row.forEach((d, i) => { if(d) x.fillRect(left + i * u, top + j * u, u, u); }));
    };
    paint();
    const s = c.captureStream(15);
    const every = setInterval(() => { if(s.getTracks().every(t => t.readyState === 'ended')) clearInterval(every); else paint(); }, 60);
    return s;
  };
  const black = () => { const c = document.createElement('canvas'); c.width = 64; c.height = 48; return c.captureStream(0); };
  const dark = () => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 480;
    const x = c.getContext('2d'), paint = () => { x.fillStyle = '#000'; x.fillRect(0, 0, 640, 480); };
    paint();
    const s = c.captureStream(15);
    const every = setInterval(() => { if(s.getTracks().every(t => t.readyState === 'ended')) clearInterval(every); else paint(); }, 60);
    return s;
  };
  const md = navigator.mediaDevices;
  if(md && md.getUserMedia){
    const real = md.getUserMedia.bind(md);
    const make = (kind, c) => kind === 'canvas' ? Promise.resolve(painted()) : kind === 'black' ? Promise.resolve(black())
      : kind === 'dark' ? Promise.resolve(dark())
      : kind && kind.startsWith('reject:') ? Promise.reject(new DOMException('no', kind.slice(7))) : real(c);
    const keep = s => { window.__cams.push(s); return s; };
    md.getUserMedia = c => {
      window.__asks.push(JSON.parse(JSON.stringify(c || {})));
      if(window.__gum !== 'held') return make(window.__gum, c).then(keep);
      return new Promise((ok, no) => window.__held.push(kind => make(kind, c).then(keep).then(ok, no)));
    };
    window.__answer = kind => { const all = window.__held.splice(0); all.forEach(f => f(kind)); return all.length; };
  }
  window.__looks = 0;
  const draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function(src, ...rest){ if(src instanceof HTMLVideoElement) window.__looks++; return draw.call(this, src, ...rest); };
  const waiting = new Set();
  const ours = () => String(new Error().stack).includes('/js/scan.js');
  for(const [set, clear, once] of [['setTimeout', 'clearTimeout', true], ['setInterval', 'clearInterval', false], ['requestAnimationFrame', 'cancelAnimationFrame', true]]){
    const realSet = window[set].bind(window), realClear = window[clear].bind(window);
    window[set] = (fn, ...rest) => {
      if(!ours() || typeof fn !== 'function') return realSet(fn, ...rest);
      let id;
      id = realSet((...a) => { if(once) waiting.delete(set + id); fn(...a); }, ...rest);
      waiting.add(set + id);
      return id;
    };
    window[clear] = id => { waiting.delete(set + id); return realClear(id); };
  }
  window.__timers = () => waiting.size;
  let locks = 0;
  Object.defineProperty(navigator, 'wakeLock', {configurable: true, value: {request: async () => {
    locks++;
    const s = new EventTarget(); let gone = false;
    s.release = async () => { if(!gone){ gone = true; locks--; } };
    return s;
  }}});
  window.__locks = () => locks;
};

/* ---------- Chromium's pretend camera ---------- */
export const CAMERA_FILE = path.join(TMP, 'camera.y4m');
export const cameraBrowser = () => launchBrowser({args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-video-capture=' + CAMERA_FILE]});
export const W = 640, H = 480;
/* one grey picture, a few times over (the two colour planes are 128: no colour) */
export function writeCamera(luma){
  assert(luma.length === W * H, 'the camera picture is ' + luma.length + ' bytes');
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, Buffer.alloc(W * H / 2, 128)]);
  fs.writeFileSync(CAMERA_FILE, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F30:1 Ip A1:1 C420jpeg\n`), frame, frame, frame, frame]));
}
/* A PNG (a real screenshot) set into a grey scene, drawn in a page: `side` is its longer side, turned by `turn` degrees, leaning
   (`lean`), blurred by `blur` px. Returns a PNG data URL, or the grey bytes (luma: true). */
export async function scene(page, png, {width = W, height = H, side = 380, turn = 7, lean = .08, blur = .6, ground = '#8a8a8a', luma = false, at = null} = {}){
  const out = await page.evaluate(async ([src, o]) => {
    const img = new Image(); img.src = src; await img.decode();
    const c = document.createElement('canvas'); c.width = o.width; c.height = o.height;
    const x = c.getContext('2d', {willReadFrequently: true});
    x.fillStyle = o.ground; x.fillRect(0, 0, o.width, o.height);
    const k = o.side / Math.max(img.width, img.height);
    x.translate(...(o.at || [o.width / 2, o.height / 2])); x.rotate(o.turn * Math.PI / 180); x.transform(1, 0, o.lean, 1 - o.lean, 0, 0);
    if(o.blur) x.filter = `blur(${o.blur}px)`;
    x.drawImage(img, -img.width * k / 2, -img.height * k / 2, img.width * k, img.height * k);
    if(!o.luma) return c.toDataURL('image/png');
    const d = x.getImageData(0, 0, o.width, o.height).data;
    let s = '';
    for(let i = 0; i < d.length; i += 4) s += String.fromCharCode(Math.round(.299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2]));
    return btoa(s);
  }, ['data:image/png;base64,' + png.toString('base64'), {width, height, side, turn, lean, blur, ground, luma, at}]);
  return luma ? Buffer.from(out, 'base64') : Buffer.from(out.slice(out.indexOf(',') + 1), 'base64');
}

/* ---------- QR codes made by the test ---------- */
const lib = name => import(pathToFileURL(path.join(ROOT, 'vendor', 'qr', name)).href);
/* true = dark, with the white edge of 4 */
export async function matrix(text, encoding = 'byte'){
  const {default: encodeQR} = await lib('index.js');
  return encodeQR(text, 'raw', {ecc: 'high', encoding, border: 4});
}
/* What the vendored decoder reads in a PNG, or null. `longest`: the picture brought down to that size first. */
export const readPng = (page, png, longest = 0) => page.evaluate(async ([src, longest]) => {
  const {default: decodeQR} = await import('./vendor/qr/decode.js');
  const img = new Image(); img.src = src; await img.decode();
  const k = longest ? Math.min(1, longest / Math.max(img.width, img.height)) : 1;
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const x = c.getContext('2d', {willReadFrequently: true}); x.drawImage(img, 0, 0, c.width, c.height);
  try{ return decodeQR(x.getImageData(0, 0, c.width, c.height)); }catch(e){ return null; }
}, ['data:image/png;base64,' + png.toString('base64'), longest]);

/* ---------- the scan box ---------- */
export const box = page => page.locator('.modal.scanbox');
export async function openScan(page){
  await openGet(page);
  await page.click('.modal.getcode [data-scan]');
  await box(page).locator('[data-say]').waitFor({state: 'attached'});
}
export const say = page => box(page).locator('[data-say]').textContent();
export async function live(page, what = 'the camera'){
  await until(() => page.evaluate(point => { const v = document.querySelector('.scanbox video[data-cam]'), s = document.querySelector('.scanbox [data-say]');
    return !!v && v.readyState >= 2 && v.videoWidth > 0 && s.textContent === point; }, POINT), what + ' did not start');
}
/* The sentence that says why the camera is not working: in [data-err], the box stays, Try the camera again shows. */
export async function camError(page, sentence, what){
  const err = box(page).locator('[data-err]:not([hidden])');
  await err.waitFor({timeout: 15000}).catch(() => { throw new Error(what + ': no sentence under the camera'); });
  await until(async () => await err.textContent() === sentence, `${what}: the sentence is ${JSON.stringify(await err.textContent())}, expected ${JSON.stringify(sentence)}`, 4000);
  await box(page).locator('[data-again]').waitFor({state: 'visible', timeout: 4000}).catch(() => { throw new Error(what + ': no "Try the camera again"'); });
  await camOff(page, what);
}
/* Every track of every stream handed out has ended, and no video holds a stream. */
export async function camOff(page, what){
  const on = await page.evaluate(() => ({tracks: window.__cams.flatMap(s => s.getTracks()).filter(t => t.readyState !== 'ended').length,
    held: [...document.querySelectorAll('video')].filter(v => v.srcObject).length}));
  assert(!on.tracks && !on.held, `${what}: the camera is still on (${on.tracks} live tracks, ${on.held} videos holding a stream)`);
}
/* Off and staying off: no more looks at a picture, no timer of js/scan.js left. */
export async function quietAfter(page, what){
  await camOff(page, what);
  await sleep(400);
  const before = await page.evaluate(() => window.__looks);
  await sleep(700);
  const after = await page.evaluate(() => ({looks: window.__looks, timers: window.__timers()}));
  assert(after.looks === before, `${what}: the app goes on looking at the picture (${after.looks - before} more looks)`);
  assert(!after.timers, `${what}: ${after.timers} timer(s) of js/scan.js are left`);
}
/* Asked for a camera that faces away, never for sound. */
export async function askedRight(page, what){
  const asks = await page.evaluate(() => window.__asks);
  assert(asks.length, what + ': no camera was asked for');
  for(const a of asks) assert(a.audio === false && a.video && a.video.facingMode && a.video.facingMode.ideal === 'environment', `${what}: asked for ${JSON.stringify(a)}`);
}
export const setHidden = (page, hidden) => page.evaluate(h => {
  Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => h ? 'hidden' : 'visible'});
  Object.defineProperty(document, 'hidden', {configurable: true, get: () => h});
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);
/* focus is in the code field of "Get charts with a code", and it is the only box */
export async function backAtField(page, value, what){
  await until(() => page.evaluate(v => document.querySelectorAll('.modal').length === 1 && !!document.activeElement
    && document.activeElement.matches('.getcode [data-codein]') && document.activeElement.value === v, value), `${what}: not back in the code field with ${JSON.stringify(value)}`, 5000);
}
