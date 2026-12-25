/*
 * Shared pieces for the closed-loop tests (tools/loops.mjs and tools/loops/*.loop.mjs).
 *
 * A "closed loop" test takes what an action PRODUCES (a backup zip, a printed PDF, a deployed file, a saved
 * record) and feeds it back through an independent path (restore it, render it, hash it, read it from the
 * source of truth), then compares with what went in. Nothing here is mocked.
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {launchBrowser, WEBKIT} from './browser.mjs';

export {WEBKIT, ENGINE} from './browser.mjs';
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIX = path.join(ROOT, 'tests', 'fixtures');
export const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'setlist-loops-'));
/* Downloaded backups and printed PDFs go in TMP (they can be 40 MB each): remove it when the run ends. SS_KEEP_TMP=1 keeps it. */
process.on('exit', () => { if(!process.env.SS_KEEP_TMP) try{ fs.rmSync(TMP, {recursive: true, force: true}); }catch(e){} });
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export function assert(c, msg){ if(!c) throw new Error(msg); }
export const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

/* vendor/*.js are UMD but package.json says "type":"module": evaluate them as CommonJS. */
const require = createRequire(import.meta.url);
export function requireUmd(f){
  const module = {exports: {}};
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){${fs.readFileSync(f, 'utf8')}\n})`, {filename: f});
  fn.call(module.exports, module.exports, require, module, f, path.dirname(f));
  return module.exports;
}
export const PDFLib = requireUmd(path.join(ROOT, 'vendor', 'pdf-lib.min.js'));
export const {PDFDocument, PDFDict, PDFName} = PDFLib;
export const JSZip = requireUmd(path.join(ROOT, 'vendor', 'jszip.min.js'));

/* Private files (the MobileSheets backup and its converted zip) live in the main checkout's untracked "Claude outputs/".
   They are never copied into the repo. Override with SS_MSB / SS_LIBRARY_ZIP. Returns null when absent. */
export function privatePath(name){
  const env = {'MobileSheets_2026-11-18.msb': process.env.SS_MSB, 'setlist-stand-from-mobilesheets.zip': process.env.SS_LIBRARY_ZIP}[name];
  if(env) return fs.existsSync(env) ? env : null;
  try{
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {cwd: ROOT, encoding: 'utf8'}).trim();
    const f = path.join(path.dirname(common), 'Claude outputs', name);
    return fs.existsSync(f) ? f : null;
  }catch(e){ return null; }
}

/* ---------- static server; `overrides` (Map of "/path" -> Buffer) lets a test serve a changed file ---------- */
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.traineddata': 'application/octet-stream', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.pdf': 'application/pdf', '.zip': 'application/zip'};
export async function startServer({root = ROOT, overrides = new Map()} = {}){
  /* srv.root can be switched while the server runs (the update loop serves "version 1" then "version 2"). */
  const srv = http.createServer(async (req, res) => {
    const root = srv.root;
    try{
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if(p.endsWith('/')) p += 'index.html';
      srv.hits.push(p);
      const type = TYPES[path.extname(p).toLowerCase()] || 'application/octet-stream';
      const headers = {'Content-Type': type, 'Cache-Control': 'no-cache'};
      if(overrides.has(p)){ res.writeHead(200, headers).end(overrides.get(p)); return; }
      const f = path.resolve(root, '.' + p);
      if(!f.startsWith(root + path.sep)){ res.writeHead(403).end(); return; }
      const body = await fsp.readFile(f);       // read first: a missing file must give a 404, not a half-sent 200
      res.writeHead(200, headers).end(body);
    }catch(e){ res.writeHead(404, {'Content-Type': 'text/plain'}).end('not found'); }
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  srv.base = `http://127.0.0.1:${srv.address().port}/`;
  srv.overrides = overrides; srv.root = root;
  srv.hits = [];            // every path requested, in order (a loop can read or clear it)
  return srv;
}

/* A browser session: new context + page. `errors` collects page errors and console errors; `requests` every URL requested. */
export async function openSession(base, {viewport = {width: 1280, height: 800}, hasTouch = false, screen, isMobile, deviceScaleFactor, browser, storage, serviceWorkers = 'allow'} = {}){
  const own = !browser;
  browser = browser || await launchBrowser();
  /* screen / isMobile / deviceScaleFactor are for a phone-sized device (tools/loops/phone.loop.mjs); left out, the context is exactly what it was. */
  const phone = {...(screen ? {screen} : {}), ...(isMobile !== undefined ? {isMobile} : {}), ...(deviceScaleFactor ? {deviceScaleFactor} : {})};
  const context = await browser.newContext({viewport, hasTouch, ...phone, acceptDownloads: true, serviceWorkers, ...(storage ? {storageState: storage} : {})});
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if(m.type() === 'error') errors.push('console: ' + m.text()); });
  context.on('request', r => requests.push(r.url()));
  const s = {browser, context, page, errors, requests, base,
    async goto(p = 'index.html'){ await page.goto(base + p); await page.waitForSelector('#libList, #view'); await page.waitForFunction(() => !document.querySelector('#view')?.textContent.includes('Loading'), null, {timeout: 10000}).catch(() => {}); },
    async swReady(){ await page.evaluate(async () => { await navigator.serviceWorker.ready; }); await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, {timeout: 15000}).catch(() => {}); },
    async close(){ await context.close(); if(own) await browser.close(); }};
  return s;
}

/* ---------- reading what the app stored ---------- */
export const idbAll = (page, store) => page.evaluate(store => new Promise((res, rej) => {
  const r = indexedDB.open('setlist-stand');
  r.onerror = () => rej(r.error);
  r.onsuccess = () => {
    const d = r.result, out = {};
    if(!d.objectStoreNames.contains(store)){ d.close(); res(out); return; }
    const s = d.transaction(store).objectStore(store), c = s.openCursor();
    c.onsuccess = () => { const k = c.result; if(k){ out[k.key] = k.value instanceof Blob ? {blob: k.value.size} : k.value; k.continue(); } else { d.close(); res(out); } };
    c.onerror = () => rej(c.error);
  };
}), store);
/* SHA-256 of every stored PDF's bytes, keyed by song id, computed in the page. */
export const fileHashes = page => page.evaluate(() => new Promise((res, rej) => {
  const r = indexedDB.open('setlist-stand');
  r.onerror = () => rej(r.error);
  r.onsuccess = async () => {
    const d = r.result, out = {};
    const keys = await new Promise(ok => { const q = d.transaction('files').objectStore('files').getAllKeys(); q.onsuccess = () => ok(q.result); });
    for(const k of keys){
      const blob = await new Promise(ok => { const q = d.transaction('files').objectStore('files').get(k); q.onsuccess = () => ok(q.result); });
      const h = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
      out[k] = [...h].map(b => b.toString(16).padStart(2, '0')).join('');
    }
    d.close(); res(out);
  };
}));
/* The names of the database's stores, read from the database itself (so a store added to the app later is compared in every
   loop that takes a snapshot without anyone remembering to list it here). */
export const storeNames = page => page.evaluate(() => new Promise((res, rej) => {
  const r = indexedDB.open('setlist-stand');
  r.onerror = () => rej(r.error);
  r.onsuccess = () => { const d = r.result, n = [...d.objectStoreNames]; d.close(); res(n); };
}));
/* Everything that matters, as plain JSON: every store (songs, sets, ink pages, collections...), and for `files` each PDF's hash. */
export async function snapshot(page){
  const out = {};
  for(const n of await storeNames(page)) out[n] = n === 'files' ? await fileHashes(page) : await idbAll(page, n);
  return out;
}
/* Drops fields that legitimately change between a backup and its restore (none today), so snapshots compare with deepEqual. */
export function normalise(snap){ return JSON.parse(JSON.stringify(snap)); }

/* Structural diff: returns a list of human-readable differences (empty = equal). */
export function diff(a, b, at = '', out = [], limit = 20){
  if(out.length >= limit) return out;
  if(a === b) return out;
  if(typeof a !== typeof b || a === null || b === null || typeof a !== 'object'){
    if(!(typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9)) out.push(`${at || '(root)'}: ${JSON.stringify(a)?.slice(0, 80)} != ${JSON.stringify(b)?.slice(0, 80)}`);
    return out;
  }
  if(Array.isArray(a) !== Array.isArray(b)){ out.push(`${at}: array vs object`); return out; }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for(const k of keys){
    if(!(k in a)) out.push(`${at}.${k}: missing on left`);
    else if(!(k in b)) out.push(`${at}.${k}: missing on right`);
    else diff(a[k], b[k], `${at}.${k}`, out, limit);
  }
  return out;
}

export async function download(page, action){
  const [dl] = await Promise.all([page.waitForEvent('download', {timeout: 60000}), action()]);
  const f = path.join(TMP, `${Date.now()}-${dl.suggestedFilename()}`);
  await dl.saveAs(f);
  return {file: f, name: dl.suggestedFilename()};
}
/* After a file is picked for Restore (with the toast emptied first): when the "Restore this backup?" box comes, press Restore ('ok')
   or Cancel ('x'). Resolves to the box's text, or null when no box came (an empty tablet, or a refusal: the toast spoke first). */
export async function answerRestore(page, answer = 'ok', timeout = 180000){
  const h = await page.waitForFunction(() => document.querySelector('.modal.restoreask') ? 'ask'
    : (document.querySelector('#toast').textContent.trim() ? 'toast' : false), null, {timeout});
  if(await h.jsonValue() !== 'ask') return null;
  const box = page.locator('.modal.restoreask');
  const text = (await box.locator('.box').innerText()).replace(/[ \t]+/g, ' ').trim();
  await box.locator(answer === 'ok' ? '[data-ok]' : '[data-x]').click();
  return text;
}
/* After a restore's toast: the box that says what was kept in Archived ("Backup restored"), when one came, is read and closed with
   OK. Resolves to its text, or null. */
export async function closeRestored(page){
  const box = page.locator('.modal.restoredone');
  if(!(await box.count())) return null;
  const text = (await box.locator('.box').innerText()).replace(/[ \t]+/g, ' ').trim();
  await box.locator('[data-x]').click();
  await page.waitForFunction(() => !document.querySelector('.modal.restoredone'), null, {timeout: 5000});
  return text;
}
/* Restore a ChartShark zip through the real Restore button, pressing Restore in the question when it comes (a library that is not
   empty), and wait for the toast; a "Backup restored" box is closed. Resolves to the toast; restoreZip.last holds {asked, kept}
   (the question's text and the result box's text, or null). */
export async function restoreZip(page, file, timeout = 180000){
  await page.evaluate(() => { const t = document.querySelector('#toast'); if(t) t.textContent = ''; });
  await page.click('#tLib');
  await page.setInputFiles('#restoreFile', file);
  const asked = await answerRestore(page, 'ok', timeout);
  await page.waitForFunction(() => /Restored \d+ song|not a ChartShark backup|Nothing was changed/.test(document.querySelector('#toast').textContent), null, {timeout});
  const msg = await page.locator('#toast').textContent();
  assert(/Restored/.test(msg), 'restore failed: ' + msg);
  const kept = await closeRestored(page);
  restoreZip.last = {asked, kept};
  await sleep(400);
  return msg;
}
export async function backupNow(page){
  await page.click('#tLib');
  return download(page, () => openBackupMenu(page, 'backup'));       // Menu -> Back up everything
}
/* Wipe the app's database (as a fresh install would be). */
export const wipe = async page => {
  /* The app keeps its database open, so the delete is "blocked" until the page goes away. Chromium then finishes it after the
     reload; WebKit drops it and the data stays. Under WebKit delete from a bare page of the same site (no connection open). */
  if(WEBKIT && /^https?:/.test(page.url())) await page.goto(new URL('/css/app.css', page.url()).href);
  await page.evaluate(() => new Promise(res => {
    const r = indexedDB.deleteDatabase('setlist-stand'); r.onsuccess = r.onerror = r.onblocked = () => res();
  }));
};

/* Is the element really DRAWN on the screen the person sees? Not "is it in the page" or "does it have size": in full
   screen the browser draws only the full-screen element and what is inside it, so a dialog outside it is in the page,
   has a size, takes focus, and cannot be seen. The element's area is photographed as it is, with the element switched to
   visibility:hidden, and as it is again; if the browser draws it, the hidden photograph differs from both of the others.
   The two "as it is" photographs must agree (something else repainting in that area, a redraw after a resize, would
   otherwise look like the element): if they do not, the whole check is tried again, and after three tries it throws.
   Nothing is assumed about colours. */
/* Annotate is on and the music has settled above its tool bar (Jonathan, 2026-12-21: the stage ends at the tool bar's top edge, so a chart
   that is as tall as the screen is drawn again, smaller, a moment after the tool bar shows). Loops that measure the page right after turning
   Annotate on wait here first. */
export async function annotSettled(page, timeout = 6000){
  await page.waitForFunction(() => {
    const t = document.querySelector('#tools'); if(!t || t.hidden) return false;
    const top = t.getBoundingClientRect().top + 0.5, sheets = [...document.querySelectorAll('#stage .sheet')];
    return document.querySelector('#stage').getBoundingClientRect().bottom <= top && sheets.every(e => e.getBoundingClientRect().bottom <= top);
  }, null, {timeout});
  await sleep(120);
}
export async function onScreen(page, sel){
  for(let attempt = 1; attempt <= 3; attempt++){
    const r = await page.evaluate(sel => {
      const e = document.querySelector(sel); if(!e) return null;
      const b = e.getBoundingClientRect(), x = Math.max(0, Math.floor(b.x)), y = Math.max(0, Math.floor(b.y));
      return {x, y, width: Math.min(innerWidth, Math.ceil(b.right)) - x, height: Math.min(innerHeight, Math.ceil(b.bottom)) - y};
    }, sel);
    if(!r || r.width < 1 || r.height < 1) return false;
    const shot = () => page.screenshot({clip: r, animations: 'disabled', caret: 'hide'});
    const a = await shot();
    const was = await page.evaluate(sel => { const e = document.querySelector(sel), v = e.style.visibility; e.style.visibility = 'hidden'; return v; }, sel);
    let b, c;
    try{ b = await shot(); }
    finally{ await page.evaluate(([sel, v]) => { const e = document.querySelector(sel); if(e) e.style.visibility = v; }, [sel, was]); }
    c = await shot();
    if(a.equals(c)) return !a.equals(b);
    await sleep(250);
  }
  throw new Error('the screen kept changing under ' + sel + ' while it was being checked (three tries)');
}

/* A menu box by the button that opens it on the screen (the open setlist's 'More'): tap the button whose text is `buttonText`,
   wait for the box, and return {box, title, items} (Playwright locators; items are its [data-item] buttons, in order). */
export async function openMenu(page, buttonText){
  await page.locator('#view').getByRole('button', {name: buttonText, exact: true}).click();
  const box = page.locator('.modal.menubox'); await box.waitFor();
  return {box, title: box.locator('h2'), items: box.locator('[data-item]')};
}
/* The app's menu slides in: wait until it has arrived before measuring or tapping by position. */
export const menuSettled = page => page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.animationName === 'sidein').map(a => a.finished)));
/* The app's menu (the three lines at the top left, both tabs): open it and, when `item` is given, tap that item ('import', 'share',
   'sync', 'backup', 'restore', 'drive', 'colls', 'dlall' or 'pedal'). `tap` taps with a finger (a touch page). */
export async function openAppMenu(page, item, {tap = false} = {}){
  const press = l => tap ? l.tap() : l.click();
  await press(page.locator('#menuBtn'));
  const box = page.locator('.modal.menubox.side'); await box.waitFor();
  await menuSettled(page);
  if(item) await press(box.locator(`[data-item="${item}"]`));
  return {box, title: box.locator('h2'), items: box.locator('[data-item]')};
}
/* Menu -> Import -> one item ('files', 'paste', 'web', 'split', 'import', 'chartupdate' or 'setlist'). */
export async function openImport(page, item, {tap = false} = {}){
  await openAppMenu(page, 'import', {tap});
  const l = page.locator('.modal.menubox:not(.side)'); await l.waitFor();
  const it = l.locator(`[data-item="${item}"]`);
  if(tap) await it.tap(); else await it.click();
}
/* The same, and 'share' for Menu -> Share songs. */
export async function openShareMenu(page, item){
  if(item === 'share') await openAppMenu(page, 'share');
  else await openImport(page, item);
}
/* Paste chords (js/pasteimport.js): closing a box whose text was changed asks "Throw away this chart?". Cancel (or
   Escape), the question, then Throw away, past the 400 ms in which a press there is taken for a double tap's second half. */
export async function throwAway(page, how = 'cancel'){
  if(how === 'cancel') await page.click('.pastebox [data-x]'); else await page.keyboard.press('Escape');
  await page.locator('.modal.throwask').waitFor({timeout: 5000});
  await sleep(450);
  await page.click('.throwask [data-throw]');
  await page.locator('.modal.pastebox').waitFor({state: 'detached', timeout: 5000});
}
/* An open setlist's More box (the Setlists tab, a setlist open): open it and tap one item ('gig', 'print', 'share', 'dup',
   'rename' or 'colls'). */
export async function openSetMenu(page, item){
  const m = await openMenu(page, 'More');
  await m.box.locator(`[data-item="${item}"]`).click();
}
/* The menu's backup and sync items ('backup', 'restore', 'sync' or 'drive'). */
export const openBackupMenu = (page, item) => openAppMenu(page, item);
/* The Google Drive box (Menu -> Google Drive settings), which holds what the Library's Drive control used to: its
   status sentence and its buttons. Opened if it is not open yet (no other box may be open); returns its locator. */
export async function driveBox(page){
  const box = page.locator('.modal.drivebox');
  if(!(await box.count())){ await openBackupMenu(page, 'drive'); await box.waitFor({timeout: 8000}); }
  return box;
}
export async function closeDriveBox(page){
  const box = page.locator('.modal.drivebox');
  if(await box.count()){ await box.locator(':scope > [role=dialog] > .btns [data-x]').click(); await box.waitFor({state: 'detached', timeout: 8000}); }
}
/* Taps a button of the Google Drive box ('driveconnect', 'drivedisconnect', 'syncnow'), opening the box first. */
export async function driveTap(page, what){
  const box = await driveBox(page);
  await box.locator(`#driveCtl [data-${what}]`).click();
}
/* What the Drive control says: {box: the Google Drive box's whole text (sentence and buttons, as the old Library control read),
   status: the box's sentence, line: the read-only line at the bottom of the Library, count(what): how many [data-<what>] buttons
   the box holds}. The box is opened to read it and left as it was found. */
export async function driveState(page){
  const was = await page.locator('.modal.drivebox').count();
  const box = await driveBox(page);
  const out = await box.evaluate(m => {
    const c = m.querySelector('#driveCtl'), st = c.querySelector('[data-drivestatus]'), l = document.querySelector('#libDriveLine');
    return {box: c.textContent, status: st ? st.textContent : null, line: l ? l.textContent : null,
      buttons: [...c.querySelectorAll('button')].map(b => Object.keys(b.dataset)[0])};
  });
  if(!was) await closeDriveBox(page);
  out.count = what => out.buttons.filter(b => b === what).length;
  return out;
}
