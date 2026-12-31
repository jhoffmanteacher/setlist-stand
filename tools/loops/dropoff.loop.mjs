/*
 * Send charts with a code (js/dropui.js, js/dropsend.js, js/drop.js, js/dropcode.js), through the real screen, two tablets on one
 * stand-in drop-off (fake-firestore.mjs). The other half is in dropoff2.loop.mjs.
 *
 * drop 1  a setlist sent with Get a code and typed on a fresh tablet arrives whole; fetched again, nothing is doubled
 * drop 2  what is stored, opened in Node from the code alone, is byte for byte the zip; no request holds a chart, a name or the code
 * drop 3  reading a code: the ways people type it and paste it, and texts that are not codes
 * drop 8  silence: nothing goes to the drop-off but in a tap, nothing to any other host, and the policy blocks other addresses
 * drop 9  Codes you sent: the list, Stop sharing, both boxes by keyboard, the share sheet and the clipboard
 */
import crypto from 'node:crypto';
import {assert, sleep, idbAll, diff, openAppMenu, openImport, JSZip} from './harness.mjs';
import {CROPS, buildLibrary} from './share-lib.mjs';
import {PLAIN, SENTENCE, HOUR, tablet, tune, lib, unchanged, until, noModal, checkQuiet, readySet, readySong, getCode, done, sendSong,
  openGet, tapGet, failedWith, closeGet, importBox, addIt, cancelIt, addBig, clearToast, toastText,
  SHEET, SHARING_STOPPED, shownCode, stopTwice, untilText, messageFor, codeRows as rows, toReady} from './drop-kit.mjs';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/* a library with marks, a crop, an archived song and a setlist with a break (share-lib.mjs), and the screen showing it */
async function marked(t){
  await buildLibrary(t.page);
  await t.page.reload(); await t.page.waitForSelector('#libList [data-open]');
}
const liveSets = async page => Object.values(await idbAll(page, 'sets')).filter(x => !x.deleted);
const drawing = s => s.t === 'text' ? JSON.stringify([s.t, s.x, s.y, s.text, s.size, s.c]) : JSON.stringify([s.t, s.c, s.w, s.p]);
/* {song name: {details, crop, hash of the stored PDF, marks by page}} and the setlist as names */
async function contents(page){
  const l = await lib(page), songs = {}, byId = {};
  for(const s of Object.values(l.songs).filter(x => !x.deleted)){
    byId[s.id] = s.song;
    const marks = {};
    for(const [k, v] of Object.entries(l.ink)){
      const [id, pn] = k.split(':'), live = v.strokes.filter(x => !x.deleted);
      if(id === s.id && live.length) marks[pn] = live.map(drawing).sort();
    }
    assert(l.files[s.id] === s.hash, `${s.song}: the stored PDF does not match its hash`);
    songs[s.song] = {artist: s.artist || '', version: s.version || '', pages: s.pages, pdf: l.files[s.id], crop: s.crop || null, marks};
  }
  const sets = Object.values(l.sets).filter(x => !x.deleted).map(x => ({name: x.name, items: x.items.map(i => i.type === 'break' ? 'break:' + i.name : byId[i.id])}));
  return {songs, sets};
}

/* ---------- drop 1 ---------- */
async function loopWhole(ctx){
  const a = await tablet(ctx, {fixtures: true});
  let b;
  try{
    await marked(a);
    const sent = await contents(a.page), before = await lib(a.page);
    await readySet(a.page, {marks: true});
    const code = await getCode(a.page);
    await done(a.page);
    await unchanged(a.page, before, 'sending with a code');
    await checkQuiet(a, 'sender', [], [code]);

    b = await tablet(ctx, {share: a});
    await tapGet(b.page, code.slice(0, 4) + '-' + code.slice(4));
    await addIt(b.page);
    const got = await contents(b.page);
    assert(Object.keys(got.songs).sort().join() === 'Fixture Alpha,Three-page,Two-page', 'songs: ' + Object.keys(got.songs));
    for(const [name, s] of Object.entries(sent.songs)){
      const want = {...s, crop: CROPS[name]};                 // a damaged crop is cleaned on the way (share-lib.mjs)
      const d = diff(want, got.songs[name]);
      assert(!d.length, `${name} differs: ${d.join(' | ')}`);
    }
    assert(Object.keys(got.songs['Two-page'].marks).length && got.songs['Two-page'].marks['1'].length === 2, 'the marks did not travel: ' + JSON.stringify(got.songs['Two-page'].marks));
    assert(JSON.stringify(got.sets) === JSON.stringify(sent.sets) && got.sets[0].items.join() === 'Fixture Alpha,break:Set 2,Two-page,Fixture Alpha,Three-page', 'setlist: ' + JSON.stringify(got.sets));
    await checkQuiet(b, 'receiver', [], [code]);

    /* the same code again: the songs are matched, not doubled; only the setlist is new */
    const once = await lib(b.page);
    await tapGet(b.page, code);
    const text = await (await importBox(b.page)).textContent();
    assert(/No new songs/.test(text) && /3 songs already in your library/.test(text), 'the second time: ' + text);
    await addIt(b.page);
    const twice = await lib(b.page);
    for(const store of ['songs', 'files', 'ink']) assert(!diff(once[store], twice[store]).length, `a second get changed ${store}`);
    assert((await liveSets(b.page)).map(x => x.name).sort().join() === 'Gig: Friday,Gig: Friday (2)', 'setlists after the second get');
    await checkQuiet(b, 'receiver, again', [], [code]);
  } finally { await a.close(); if(b) await b.close(); }
}

/* ---------- drop 2 ---------- */
/* The reader of a delivery, written from the plan's words alone. */
function openStored(code, parts){
  const master = crypto.pbkdf2Sync(Buffer.from(code, 'utf8'), Buffer.from('ChartShark drop-off 1'), 600000, 32, 'sha256');
  const derive = (info, n) => Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from(info), n));
  const id = derive('id', 16).toString('hex'), key = derive('key', 32);
  return {id, read: stored => Buffer.concat(stored.map((bytes, n) => {
    const d = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    d.setAAD(Buffer.from(`ChartShark drop-off 1|${id}|${n}|${parts}`));
    d.setAuthTag(bytes.subarray(bytes.length - 16));
    return Buffer.concat([d.update(bytes.subarray(12, bytes.length - 16)), d.final()]);
  }))};
}
async function loopStored(ctx){
  const a = await tablet(ctx, {fixtures: true});
  try{
    const seen = [];
    a.context.on('request', r => seen.push(r));
    await marked(a);
    await addBig(a.page);
    await a.page.evaluate(async () => {                        // the big chart goes into the setlist; watch what the app zips
      const st = await import('./js/store.js'), set = st.state.sets[0], big = st.state.songs.find(s => /Big Noise/.test(s.title));
      await st.saveSet({...set, items: [...set.items, {type: 'song', id: big.id}]}); await st.load();
      const real = JSZip.prototype.generateAsync;
      JSZip.prototype.generateAsync = async function(...args){ const out = await real.apply(this, args); window.__zip = out; return out; };
    });
    await readySet(a.page);
    const code = await getCode(a.page);
    await done(a.page);
    const zip = Buffer.from(await a.page.evaluate(() => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.readAsDataURL(window.__zip); })), 'base64');

    const drops = a.drop.drops();
    assert(drops.length === 1, 'drops on the server: ' + drops.length);
    const {parts, id, have} = drops[0];
    assert(zip.length > 3e6 && parts === Math.ceil(zip.length / PLAIN) && parts >= 4, `${zip.length} bytes in ${parts} parts`);
    assert(have.join() === [...Array(parts).keys()].join(), 'the parts stored: ' + have);
    const stored = have.map(n => a.drop.bytes(id, n));
    for(const s of stored) assert(s.length <= 1000000, 'a part of ' + s.length + ' bytes');
    const reader = openStored(code, parts);
    assert(reader.id === id, 'the name of the delivery is not the one the code gives');
    const plain = reader.read(stored);
    assert(plain.equals(zip), `opened from the code alone: ${plain.length} bytes, not the zip's ${zip.length}`);
    const z = await JSZip.loadAsync(plain, {checkCRC32: true});
    const share = JSON.parse(await z.file('share.json').async('string'));
    assert(share.kind === 'share' && share.songs.length === 4 && share.setlist.name === 'Gig: Friday', 'share.json: ' + JSON.stringify(share).slice(0, 300));

    /* nothing readable is stored, and nothing readable or secret left the browser */
    const names = ['%PDF', 'PK\x03\x04', 'share.json', 'Fixture Alpha', 'Two-page', 'Three-page', 'Big Noise', 'Gig: Friday', 'The Tests'];
    for(const s of stored) for(const x of [...names, code, code.toLowerCase(), code.slice(0, 4) + '-' + code.slice(4)]) assert(!s.includes(Buffer.from(x, 'latin1')), 'a stored part holds ' + x);
    const spellings = [code, code.slice(0, 4) + '-' + code.slice(4), code.slice(0, 4) + '%2D' + code.slice(4), Buffer.from(code).toString('hex'), Buffer.from(code).toString('base64').replace(/=+$/, '')].map(x => x.toLowerCase());
    const bare = body => String(body || '').replace(/"bytesValue":"[^"]*"/g, '"bytesValue":""');
    const left = [];
    for(const r of seen) if(!/^(blob|data):/.test(r.url())) left.push(r.url() + '\n' + bare(r.postData()) + '\n' + JSON.stringify(await r.allHeaders()));
    for(const r of a.drop.requests) left.push(r.path + '\n' + bare(r.body) + '\n' + JSON.stringify(r.headers));
    assert(a.drop.requests.length > parts, 'the server log is short');
    for(const x of left){
      for(const c of spellings) assert(!x.toLowerCase().includes(c), 'the code left the browser: ' + x.slice(0, 200));
      for(const n of names) assert(!x.includes(n), `${n} left the browser: ${x.slice(0, 200)}`);
    }
    await checkQuiet(a, 'sender', [], [code]);
  } finally { await a.close(); }
}

/* ---------- drop 3 ---------- */
/* The next code the app makes is this one (only the 8 random bytes of the code are chosen). */
const nextCode = (page, code) => page.evaluate(bytes => {
  const real = crypto.getRandomValues.bind(crypto);
  let want = bytes;
  crypto.getRandomValues = a => { if(want && a instanceof Uint8Array && a.length === 8){ a.set(want); want = null; return a; } return real(a); };
}, [...code].map(c => ALPHABET.indexOf(c)));
async function loopReading(ctx){
  const a = await tablet(ctx, {fixtures: true, init: [[SHEET]]});
  let b;
  try{
    /* a song named like a code, so that the message holds two */
    await a.page.evaluate(async () => { const st = await import('./js/store.js'); const s = st.state.songs.find(x => /one-page/i.test(x.title)); await st.saveSong({...s, title: 'SETL-2026', song: 'SETL-2026'}); await st.load(); });
    await a.page.reload(); await a.page.waitForSelector('#libList [data-open]');
    const code = '01K01ZQ7';
    await readySong(a.page, 'SETL');
    await nextCode(a.page, code);
    assert(await getCode(a.page) === code, 'the chosen code was not used');
    await a.page.click('.codebox [data-sendcode]');
    const message = await a.page.evaluate(() => window.__texts[0]);
    assert(message && message.includes('SETL-2026') && message.includes('type 01K0-1ZQ7.'), 'the message: ' + message);
    await done(a.page);
    const id = a.drop.drops()[0].id;
    /* a setlist named "Type AB12-CD34": our own message then holds "type " twice, and the last one is the code */
    await a.page.evaluate(async () => { const st = await import('./js/store.js'), {uid} = await import('./js/util.js');
      await st.saveSet({id: uid(), name: 'Type AB12-CD34', created: Date.now(), items: [{type: 'song', id: st.state.songs[0].id}]}); await st.load(); });
    await a.page.reload(); await a.page.waitForSelector('#libList [data-open]');
    await readySet(a.page);
    await nextCode(a.page, 'ZQ7M4P2W');
    assert(await getCode(a.page) === 'ZQ7M4P2W', 'the second chosen code was not used');
    await a.page.click('.codebox [data-sendcode]');
    const setMessage = await a.page.evaluate(() => window.__texts[0]);
    assert(setMessage && setMessage.startsWith('Charts for you: Type AB12-CD34.'), 'the message of the setlist: ' + setMessage);
    await done(a.page);
    const setId = a.drop.drops().map(d => d.id).find(x => x !== id);

    b = await tablet(ctx, {share: a});
    const before = await lib(b.page);
    for(const text of [code, '01k0-1zq7', '01k01zq7', '  01 K0 1Z Q7 ', 'oik0-lzq7', 'OLK0-IZQ7', '01K0–1ZQ7', '01K0—1ZQ7', '0‐1K0 1ZQ7',
      message, message.replace('01K0-1ZQ7', 'OIKO-LZQ7'), 'Your charts: 01K0-1ZQ7',
      '01k0-1zq7.', '01k0-1zq7!', '(01K0-1ZQ7)', '"01k0-1zq7"', '“01K0-1ZQ7”', "'01k01zq7',", setMessage]){
      b.drop.clearLog();
      await tapGet(b.page, text);
      await cancelIt(b.page);
      const asked = b.drop.requests.filter(r => r.method === 'GET').map(r => r.path);
      const want = text === setMessage ? setId : id;
      assert(asked[0] && asked[0].endsWith('/drops/' + want), `${JSON.stringify(text)} asked for ${asked[0]}`);
    }
    await unchanged(b.page, before, 'reading codes and cancelling');

    b.drop.clearLog();
    await openGet(b.page);
    for(const text of ['', '   ', 'hello', 'KX4P-7MT', 'KX4P-7MTRR', 'KX4P-7MTU', 'KX4P7MT!', 'type kx4p-7mtr please', 'Charts: KX4P-7MTR-2', 'AKX4P-7MTR ok', 'KX4P 7MTR thanks', 'KX4P-7MTÉ now']){
      await b.page.fill('.getcode [data-codein]', 'x');               // typing hides the sentence of the try before
      assert(await b.page.locator('.getcode [data-err]').isHidden(), 'the sentence stayed while typing');
      await b.page.fill('.getcode [data-codein]', text);
      await b.page.press('.getcode [data-codein]', 'Enter');
      await failedWith(b.page, text, SENTENCE.notACode, JSON.stringify(text));
    }
    assert(!b.drop.requests.length, 'a text that is no code sent a request: ' + b.drop.requests.map(r => r.path));
    await closeGet(b.page);
    await unchanged(b.page, before, 'texts that are not codes');
    await checkQuiet(b, 'receiver', [], [code, 'ZQ7M4P2W']);
  } finally { await a.close(); if(b) await b.close(); }
}

/* ---------- drop 8 ---------- */
async function loopSilence(ctx){
  const a = await tablet(ctx, {fixtures: true});
  let b;
  const seen = [];
  try{
    const watch = t => t.context.on('request', r => seen.push({url: r.url(), headers: r.allHeaders()}));
    watch(a);
    await a.context.addCookies([{name: 'sid', value: 'tasty', domain: 'firestore.googleapis.com', path: '/', secure: true, sameSite: 'None'}]);
    await marked(a);
    for(const tab of ['#tSets', '#tLib']) await a.page.click(tab);
    await openAppMenu(a.page); await a.page.keyboard.press('Escape'); await noModal(a.page);
    await openImport(a.page, 'getcode'); await a.page.locator('.modal.getcode').waitFor(); await closeGet(a.page);
    await openGet(a.page); await closeGet(a.page);
    await readySet(a.page); await a.page.click('.modal [data-x]'); await noModal(a.page);
    await sleep(1500);
    assert(!a.drop.requests.length, 'something went to the drop-off before any tap that needs it: ' + a.drop.requests.map(r => r.path));

    await a.page.click('#tLib');
    const code = await sendSong(a.page, 'Two-page');
    await until(() => a.drop.requests.some(r => r.path.endsWith(':runQuery')), 'the tidying after a send');
    b = await tablet(ctx, {share: a}); watch(b);
    await tapGet(b.page, code); await addIt(b.page);
    await until(() => b.drop.requestsBy('B').some(r => r.path.endsWith(':runQuery')), 'the tidying after a get');
    const after = a.drop.requests.length;
    await a.page.reload(); await a.page.waitForSelector('#libList [data-open]');     // a code is stored: opening the app still asks nothing
    await openGet(a.page); await closeGet(a.page);
    await sleep(5000);
    assert(a.drop.requests.length === after, 'requests after the work was done: ' + a.drop.requests.slice(after).map(r => r.method + ' ' + r.path));

    /* every request: this app or the drop-off, with no cookie, no referrer and no sign-in */
    const own = new URL(ctx.base).host;
    let out = 0;
    for(const r of seen){
      if(/^(blob|data):/.test(r.url)) continue;
      const host = new URL(r.url).host;
      assert(host === own || host === 'firestore.googleapis.com', 'a request to ' + r.url);
      if(host === own) continue;
      out++;
      const h = await r.headers;
      for(const k of ['cookie', 'referer', 'authorization']) assert(!(k in h), `a ${k} header on ${r.url}`);
    }
    assert(out >= 6, 'the drop-off requests seen: ' + out);
    for(const r of a.drop.requests) for(const k of ['cookie', 'referer', 'authorization']) assert(!(k in r.headers), `a ${k} header at the server, ${r.path}`);
    await checkQuiet(a, 'sender', [], [code]);
    await checkQuiet(b, 'receiver', [], [code]);

    /* the policy lets the app reach the drop-off's own database and nothing else on that host */
    const n = a.drop.requests.length;
    const blocked = await a.page.evaluate(async () => {
      const out = [];
      for(const u of ['https://firestore.googleapis.com/v1/projects/another-project/databases/(default)/documents/drops/x',
        'https://firestore.googleapis.com/v1/projects/chartshark-dropoff/other', 'https://firestore.googleapis.com/v1beta1/projects/chartshark-dropoff/databases/(default)/documents/drops/x',
        'https://storage.googleapis.com/x']){
        const v = new Promise(ok => { document.addEventListener('securitypolicyviolation', e => ok(e.violatedDirective), {once: true}); setTimeout(() => ok(null), 2000); });
        const r = await fetch(u).then(() => 'went', () => 'failed');
        out.push([u, r, await v]);
      }
      return out;
    });
    for(const [u, r, directive] of blocked) assert(r === 'failed' && directive === 'connect-src', `the policy let ${u} through (${r}, ${directive})`);
    assert(a.drop.requests.length === n, 'a blocked address reached the server');
  } finally { await a.close(); if(b) await b.close(); }
}

/* ---------- drop 9 ---------- */
/* focus stays in the top box whichever way Tab goes; returns the elements reached */
async function tabs(page, what){
  const reached = new Set();
  for(const key of ['Tab', 'Shift+Tab']) for(let i = 0; i < 9; i++){
    await page.keyboard.press(key);
    const at = await page.evaluate(() => { const e = document.activeElement; return e && e.closest('.modal') ? e.tagName + ' ' + (e.getAttributeNames().find(n => n.startsWith('data-')) || '') : null; });
    assert(at, `${what}: focus left the box after ${key}`);
    reached.add(at.trim());
  }
  const d = await page.evaluate(() => { const b = document.querySelector('.modal [role=dialog]'), l = document.getElementById(b.getAttribute('aria-labelledby'));
    return {modal: b.getAttribute('aria-modal'), label: l && l.textContent, inert: ['.app', '#viewer', '#cropper'].every(s => document.querySelector(s).inert)}; });
  assert(d.modal === 'true' && d.label && d.inert, `${what}: ${JSON.stringify(d)}`);
  return [...reached];
}
async function loopList(ctx){
  const a = await tablet(ctx, {fixtures: true, init: [[SHEET]]});
  try{
    const {page} = a;
    await openGet(page);
    assert(!(await page.locator('.getcode .codes').count()), '"Codes you sent" with nothing sent');
    assert(await page.evaluate(() => document.activeElement.matches('[data-codein]')), 'the field is not focused');
    let reached = await tabs(page, 'the get box');
    assert(reached.length === 4, 'Tab in the get box reaches ' + reached);       // the field, Cancel, Scan, Get charts
    await page.keyboard.press('Escape'); await noModal(page);
    assert(await page.evaluate(() => document.activeElement.id === 'menuBtn'), 'Escape did not give the focus back to the menu');

    /* the code box: by keyboard, the message in the tap, and its failures */
    const ready = await readySong(page, 'Two-page');
    const hint = 'Get a code: the charts wait online for up to 24 hours, scrambled, and the other person types the code in their ChartShark to get them. You both need the internet.';
    assert((await ready.locator('p.hint').allTextContents()).includes(hint), 'the hint in Ready to send: ' + await ready.textContent());
    const one = await getCode(page);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('ss-codes')));
    assert(stored.length === 1 && stored[0].code === one && stored[0].label === 'Two-page', 'ss-codes when the box shows: ' + JSON.stringify(stored));
    assert(await page.locator('.modal').count() === 1, 'the Ready to send box stayed under Your code');
    const when = await untilText(page);
    assert(Math.abs(stored[0].until - a.drop.now() - 24 * HOUR) < 60000, 'the code does not say it works for a day');
    const boxText = await page.locator('.codebox').textContent();
    assert(boxText.includes(`Works until ${when}`), 'the box: ' + boxText);
    assert(boxText.includes('Not in their menu? They need to update first: open ChartShark with internet and tap "Updated. Tap to reload".'), 'no word about updating: ' + boxText);
    reached = await tabs(page, 'the code box');
    assert(reached.length === 3, 'Tab in the code box reaches ' + reached);
    await clearToast(page);
    await page.click('.codebox [data-sendcode]');
    const msg = await page.evaluate(() => window.__texts[0]);
    assert(msg === messageFor('Two-page', one, when), 'the message: ' + msg);
    await page.evaluate(() => { window.__share = 'abort'; }); await page.click('.codebox [data-sendcode]'); await sleep(200);
    assert(await toastText(page) === '' && !(await page.evaluate(() => window.__copied.length)), 'a closed share sheet was not quiet');
    await page.evaluate(() => { window.__share = 'fail'; }); await page.click('.codebox [data-sendcode]');
    await until(async () => await toastText(page) === 'Message copied. Paste it into a text or email.', 'the toast after a failed share');
    assert(await page.evaluate(() => window.__copied[0]) === msg, 'the clipboard does not hold the message');
    await page.keyboard.press('Escape'); await noModal(page);

    /* a second, 20 hours later: newest first, and it is still so after a reload */
    a.drop.advance(20 * HOUR); await page.clock.setSystemTime(Date.now() + 20 * HOUR);
    const two = await sendSong(page, 'Three-page');
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    await openGet(page);
    let got = await rows(page);
    assert(JSON.stringify(got) === JSON.stringify([['Three-page', shownCode(two)], ['Two-page', shownCode(one)]]), 'the list: ' + JSON.stringify(got));
    await closeGet(page);
    /* five hours on, the first has ended */
    await page.clock.setSystemTime(Date.now() + 25 * HOUR); a.drop.advance(5 * HOUR);
    await openGet(page);
    got = await rows(page);
    assert(JSON.stringify(got) === JSON.stringify([['Three-page', shownCode(two)]]), 'an ended code is shown: ' + JSON.stringify(got));
    await closeGet(page);

    /* rubbish in storage is ignored, a good entry among it is shown */
    const good = await page.evaluate(() => JSON.parse(localStorage.getItem('ss-codes'))[0]);
    const now = await page.evaluate(() => Date.now());
    for(const raw of ['not json', '{"a":1}', '"x"', 'null', '7']){
      await page.evaluate(v => localStorage.setItem('ss-codes', v), raw);
      await openGet(page);
      assert(!(await page.locator('.getcode .codes').count()), 'rubbish shown: ' + raw);
      await closeGet(page);
    }
    const junk = [null, 1, 'x', [], {}, {...good, code: 'AAAA<img>'}, {...good, id: 'zz'}, {...good, parts: 0}, {...good, parts: 101}, {...good, label: 5}, {...good, until: 'x'},
      {...good, until: now - 1000}, {...good, until: now + 72 * HOUR}, {...good, label: '<b>bold</b>'}];
    await page.evaluate(v => localStorage.setItem('ss-codes', v), JSON.stringify(junk));
    await openGet(page);
    got = await rows(page);
    assert(JSON.stringify(got) === JSON.stringify([['<b>bold</b>', shownCode(two)]]), 'rubbish among the codes: ' + JSON.stringify(got));
    await closeGet(page);
    /* 50 are kept: a code that still works does not fall off the list */
    await page.evaluate(v => localStorage.setItem('ss-codes', v), JSON.stringify(Array.from({length: 60}, (x, i) => ({...good, label: 'n' + i}))));
    await openGet(page);
    got = await rows(page);
    assert(got.length === 50 && got[49][0] === 'n49', `of 60 codes ${got.length} are listed`);
    await closeGet(page);
    await page.evaluate(v => localStorage.setItem('ss-codes', v), JSON.stringify([good]));

    /* Stop sharing: two taps; a failure keeps the code and says why in the box; success takes it off and off the server */
    await tune(page, {pauseMs: 20});
    await openGet(page);
    const stop = page.locator('.getcode [data-stopcode]');
    a.drop.clearLog(); await stop.click();
    assert(await stop.textContent() === 'Tap again' && !a.drop.requests.length, 'one tap did something');
    a.drop.offline = true; await clearToast(page); await sleep(450); await stop.click();
    const err = page.locator('.getcode [data-err]:not([hidden])');
    await err.waitFor({timeout: 15000});
    assert(await err.textContent() === SENTENCE.offline, 'the sentence when stopping offline: ' + await err.textContent());
    assert(await toastText(page) === '' && await page.locator('.modal').count() === 1, 'a failed stop left a toast or a box over the list');
    a.drop.offline = false;
    assert((await rows(page)).length === 1 && await page.evaluate(() => JSON.parse(localStorage.getItem('ss-codes')).length) === 1, 'a failed stop dropped the code');
    await until(() => stop.isEnabled(), 'the button after a failed stop');
    await stopTwice(stop);
    await until(async () => await toastText(page) === SHARING_STOPPED, 'the toast after Stop sharing');
    assert(!(await page.locator('.getcode .codes').count()), 'the list stayed');
    assert(await page.evaluate(() => localStorage.getItem('ss-codes')) === '[]', 'the code stayed in storage');
    assert(!a.drop.drops().some(d => d.id === good.id), 'the delivery is still on the server');
    await closeGet(page);
    await checkQuiet(a, 'sender', [], [one, two]);
  } finally { await a.close(); }
}

export const loops = [
  {name: 'drop 1: a setlist sent with a code arrives whole on a fresh tablet, and is not doubled', run: loopWhole},
  {name: 'drop 2: what is stored opens from the code alone to the very zip, and nothing readable or secret leaves', run: loopStored},
  {name: 'drop 3: a code is read however it is typed or pasted, and nothing else is', run: loopReading},
  {name: 'drop 8: silence until a tap needs the drop-off, and the policy blocks every other address', run: loopSilence},
  {name: 'drop 9: Codes you sent, Stop sharing and both boxes by keyboard', run: loopList},
];
