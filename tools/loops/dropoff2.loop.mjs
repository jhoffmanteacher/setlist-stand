/*
 * Send charts with a code: what goes wrong. The same two tablets and stand-in as dropoff.loop.mjs.
 *
 * drop 4  getting: wrong, ended and stopped codes, Stop, no connection, a full or failing drop-off and lost answers
 * drop 5  sending: Stop, a failure part-way, a name already taken, a double tap, too big for a code; parts go up in order
 * drop 6  tidying: a day-old delivery goes after a send or a get, a live one stays, a wrong clock tidies nothing
 * drop 7  a hostile server: changed, moved or missing bytes and odd answers are refused and write nothing
 */
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import {assert, sleep, download} from './harness.mjs';
import {SENTENCE, HOUR, tablet, tune, lib, unchanged, until, noModal, dialog, checkQuiet, problems, readySong, codeShown, getCode, done, sendSong,
  openGet, tapGet, failedWith, closeGet, addIt, addBig, songsOf, clearToast, toastText,
  hold, isHeaderGet, isPartGet, isPartPut, isHeaderPut, isDelete, writtenPart, stopTwice, SHARING_STOPPED, SEND_STOPPED} from './drop-kit.mjs';

const PROJECT = 'projects/chartshark-dropoff/databases/(default)';
const hex = () => randomBytes(16).toString('hex');
const quickly = page => tune(page, {pauseMs: 20, undoMs: 100});

/* A sender with one big chart (several parts) and its delivery on the server; the codebox is closed. */
async function bigSend(ctx){
  const a = await tablet(ctx, {fixtures: true});
  await quickly(a.page);
  await addBig(a.page);
  const code = await sendSong(a.page, 'Big Noise');
  const d = a.drop.drops()[0];
  assert(d.parts >= 4 && d.have.length === d.parts, 'the big chart went up as ' + d.parts + ' parts');
  return {a, code, id: d.id, parts: d.parts};
}
/* a second tablet with a library of its own, so that "unchanged" means something */
async function receiver(ctx, a){
  const b = await tablet(ctx, {share: a, fixtures: true});
  await quickly(b.page);
  return b;
}
async function refused(b, code, sentence, what){
  const before = await lib(b.page);
  await tapGet(b.page, code);
  await failedWith(b.page, code, sentence, what);
  await unchanged(b.page, before, what);
  await closeGet(b.page);
}

/* ---------- drop 4 ---------- */
async function loopGetting(ctx){
  const {a, code} = await bigSend(ctx);
  let b, c;
  try{
    b = await receiver(ctx, a);
    const {drop} = b, before = await lib(b.page);
    const quiet = what => checkQuiet(b, what, [], [code]);
    const wrong = code.slice(0, 7) + (code[7] === 'Z' ? 'Y' : 'Z');

    await refused(b, wrong, SENTENCE.none, 'a wrong code'); await quiet('a wrong code');
    drop.advance(24 * HOUR + 1000);
    await refused(b, code, SENTENCE.ended, 'a day-old code'); await quiet('a day-old code');
    drop.advance(-(24 * HOUR + 1000));

    /* no connection: at once, and nothing is even asked */
    drop.clearLog(); await b.context.setOffline(true);
    await refused(b, code, SENTENCE.offline, 'offline');
    assert(!drop.requests.length, 'offline, and still asked: ' + drop.requests.length);
    await b.context.setOffline(false); await quiet('offline');

    for(const [what, on, off, sentence] of [['no answer', () => { drop.offline = true; }, () => { drop.offline = false; }, SENTENCE.offline],
      ['full', () => { drop.full = true; }, () => { drop.full = false; }, SENTENCE.full],
      ['500 for ever', () => drop.failNext(500, {times: 1e9}), () => { drop.faults.length = 0; }, SENTENCE.busy]]){
      drop.clearLog(); on();
      await refused(b, code, sentence, what);
      off();
      assert(drop.requests.length === 4, `${what}: ${drop.requests.length} tries, expected 4`);
      await quiet(what);
    }

    /* Stop half way through */
    const slow = hold(drop, isPartGet(1));
    await tapGet(b.page, code);
    await until(() => slow.seen === 1, 'part 1 was not asked for');
    await b.page.click('.modal:last-of-type [data-x]');
    await b.page.waitForFunction(() => document.querySelectorAll('.modal').length === 1, null, {timeout: 10000});
    const at = await b.page.evaluate(() => ({value: document.querySelector('.getcode [data-codein]').value, focus: document.activeElement.matches('[data-codein]'), err: !document.querySelector('.getcode [data-err]').hidden}));
    assert(at.value === code && at.focus && !at.err, 'after Stop: ' + JSON.stringify(at));
    slow.off(); await sleep(300);
    assert(!(await b.page.locator('.modal [role=dialog]', {hasText: 'Import share package'}).count()), 'an import box after Stop');
    await unchanged(b.page, before, 'Stop'); await closeGet(b.page); await quiet('Stop');

    /* a lost answer on the header and on a part, and 500 three times then fine: each ends in a normal import */
    drop.clearLog();
    drop.loseAnswerNext({match: isHeaderGet});
    drop.loseAnswerNext({match: isPartGet(1)});
    await tapGet(b.page, code);
    await addIt(b.page);
    assert(drop.requests.filter(isHeaderGet).length === 2 && drop.requests.filter(isPartGet(1)).length === 2, 'the lost answers were not asked again');
    assert((await songsOf(b.page)).some(s => /Big Noise/.test(s.title)), 'the chart did not arrive');
    await quiet('lost answers');
    c = await receiver(ctx, a);
    c.drop.failNext(500, {times: 3, match: isHeaderGet});
    await tapGet(c.page, code);
    await addIt(c.page);
    assert((await songsOf(c.page)).some(s => /Big Noise/.test(s.title)), 'the chart did not arrive after three 500s');
    await checkQuiet(c, '500 three times', [], [code]);

    /* the sender stops sharing while the receiver is between two parts */
    const had = await lib(b.page);
    const gate = hold(drop, isPartGet(3));
    await tapGet(b.page, code);
    await until(() => gate.seen === 1, 'part 3 was not asked for');
    await openGet(a.page);
    const stop = a.page.locator('.getcode [data-stopcode]');
    await stopTwice(stop);
    await until(async () => await toastText(a.page) === SHARING_STOPPED, 'Stop sharing on the sender');
    gate.off();
    await failedWith(b.page, code, SENTENCE.partial, 'stopped between two parts');
    await unchanged(b.page, had, 'stopped between two parts'); await closeGet(b.page);
    assert(!a.drop.docs.size, 'left on the server: ' + a.drop.docs.size);
    await closeGet(a.page);
    await refused(b, code, SENTENCE.none, 'a code after Stop sharing'); await quiet('Stop sharing');
    await checkQuiet(a, 'sender', [], [code]);
  } finally { await a.close(); if(b) await b.close(); if(c) await c.close(); }
}

/* ---------- drop 5 ---------- */
const readyStill = async (page, what) => {
  assert(await dialog(page, 'Ready to send').count() === 1 && await page.locator('.modal').count() === 1, what + ': the Ready to send box is not what is left');
  assert(!(await page.locator('.codebox').count()), what + ': a code was shown');
};
const emptied = (drop, what) => until(() => drop.docs.size === 0, what + ': left on the server: ' + [...drop.docs.keys()].join(' '), 8000);
async function loopSending(ctx){
  const a = await tablet(ctx, {fixtures: true});
  try{
    const {page, drop} = a;
    await quickly(page);
    await addBig(page);
    const before = await lib(page);
    await readySong(page, 'Big Noise');
    const tapStop = async () => { await page.click('.modal:last-of-type [data-x]'); await until(async () => await toastText(page) === SEND_STOPPED, 'the Stopped toast'); };

    /* Stop with a part held at the server: the tidy-up goes first, the late part is refused */
    for(const n of [0, 2]){
      const gate = hold(drop, isPartPut(n));
      await clearToast(page); await page.click('.modal [data-getcode]');
      await until(() => gate.seen === 1, `part ${n} was not sent`);
      await tapStop();
      await readyStill(page, 'Stop');
      await until(() => drop.requests.some(isDelete), 'no tidy-up after Stop');
      await emptied(drop, 'Stop');
      gate.off(); await sleep(200);
      await emptied(drop, 'Stop, after the late part'); drop.clearLog();
    }
    /* Stop with a part on its way: it lands, and is still taken away */
    drop.latency = 500;
    await clearToast(page); await page.click('.modal [data-getcode]');
    await until(() => drop.requests.some(isPartPut(1)), 'part 1 was not sent');
    await tapStop();
    await sleep(1500);
    await emptied(drop, 'Stop with latency'); await readyStill(page, 'Stop with latency');
    drop.latency = 0; drop.clearLog();

    /* a failure part-way; and a first tidy-up that fails is tried again */
    drop.failNext(500, {times: 6, match: isPartPut(2)});       // a part is tried six times
    drop.failNext(500, {times: 4, match: isDelete});
    await page.click('.modal [data-getcode]');
    let box = dialog(page, 'Not sent'); await box.waitFor({timeout: 30000});
    assert((await box.textContent()).includes(SENTENCE.busy), 'the box: ' + await box.textContent());
    assert(drop.requests.filter(isPartPut(2)).length === 6, 'tries of the part: ' + drop.requests.filter(isPartPut(2)).length);
    assert(!(await page.locator('.codebox').count()), 'a code after a failure');
    await emptied(drop, 'a failure part-way');
    assert(drop.requests.filter(isDelete).length > 4, 'the tidy-up was not tried again');
    await box.locator('[data-x]').click(); await readyStill(page, 'a failure');
    assert((await problems(page)).length === 0, 'a busy drop-off was logged');

    /* an answer the person cannot fix: one quiet line */
    drop.clearLog(); drop.failNext(400, {times: 1, match: isPartPut(1)});
    await page.click('.modal [data-getcode]');
    box = dialog(page, 'Not sent'); await box.waitFor({timeout: 30000});
    assert((await box.textContent()).includes(SENTENCE.other), 'the box: ' + await box.textContent());
    await emptied(drop, 'an odd answer');
    await box.locator('[data-x]').click(); await readyStill(page, 'an odd answer');
    await checkQuiet(a, 'an odd answer', ['drop: Drop-off odd 400']);
    await page.evaluate(() => localStorage.removeItem('ss-problems'));

    /* Save file still works, and the library is as it was */
    const file = await download(page, () => page.click('.modal [data-save]'));
    assert(fs.statSync(file.file).size > 3e6, 'the saved file is small');
    await page.click('.modal [data-x]'); await noModal(page);
    await unchanged(page, before, 'sends that were stopped or failed');

    /* a name already taken: another code. Three times: not sent, and nobody's delivery is taken away */
    await readySong(page, 'Big Noise');
    drop.clearLog(); drop.failNext(409, {times: 3, match: isHeaderPut});
    await page.click('.modal [data-getcode]');
    box = dialog(page, 'Not sent'); await box.waitFor({timeout: 30000});
    assert((await box.textContent()).includes(SENTENCE.other), 'the box: ' + await box.textContent());
    assert(drop.requests.filter(isHeaderPut).length === 3, 'three taken names: ' + drop.requests.length + ' requests');
    /* each taken name is asked to give up its header alone (the database refuses when it holds a part), and nothing more */
    await until(() => drop.requests.filter(isDelete).length >= 3, 'the taken names were not tidied: ' + drop.requests.filter(isDelete).length);
    const written = e => JSON.parse(e.body).writes;
    const tried = drop.requests.filter(isHeaderPut).map(e => written(e)[0].update.name);
    const deleted = drop.requests.filter(isDelete).map(e => written(e).map(w => w.delete).join());
    assert(deleted.sort().join() === tried.sort().join(), 'deletes after three taken names: ' + deleted.join(' | '));
    await box.locator('[data-x]').click();

    /* one taken name, then a send watched: a second tap does nothing, parts go up one at a time and in order */
    drop.clearLog(); drop.failNext(409, {times: 1, match: isHeaderPut});
    drop.latency = 80;
    const real = drop.handle, order = [];
    let now = 0, most = 0;
    drop.handle = async req => {
      const n = writtenPart(req);
      if(n === null) return real(req);
      order.push(n); most = Math.max(most, ++now);
      try{ return await real(req); } finally{ now--; }
    };
    await page.evaluate(() => { const b = document.querySelector('.modal [data-getcode]'); b.click(); b.click(); });
    const code = await codeShown(page);
    drop.handle = real; drop.latency = 0;
    const names = drop.requests.filter(isHeaderPut).map(e => JSON.parse(e.body).writes[0].update.name);
    assert(names.length === 2 && names[0] !== names[1], 'one taken name then another code: ' + names);
    const d = drop.drops();
    assert(d.length === 1 && d[0].have.length === d[0].parts, 'after a double tap: ' + JSON.stringify(d));
    assert(most === 1 && order.join() === [...Array(d[0].parts).keys()].join(), `parts went up ${order.join()} with ${most} at once`);
    await done(page);
    assert(!(await page.locator('.modal').count()), 'boxes left after Done');

    /* a lost answer on the header (another code) and on a part (the same part again): both end in a code that works */
    await readySong(page, 'Two-page');
    drop.clearLog(); drop.loseAnswerNext({match: isHeaderPut}); drop.loseAnswerNext({match: isPartPut(0)});
    const second = await getCode(page);
    assert(drop.requests.filter(isPartPut(0)).length === 2 && drop.requests.filter(isHeaderPut).length === 3, 'requests after lost answers: ' + drop.requests.map(r => r.status));
    await done(page);
    const b = await tablet(ctx, {share: a});
    try{
      await tapGet(b.page, second); await addIt(b.page);
      assert((await songsOf(b.page)).map(s => s.song).join() === 'Two-page', 'what arrived: ' + (await songsOf(b.page)).map(s => s.title));
      await checkQuiet(b, 'receiver', [], [code, second]);
    } finally { await b.close(); }
    await checkQuiet(a, 'sender', [], [code, second]);

    /* too big for a code: no button, the reason, and Save file leads */
    await page.evaluate(async () => { (await import('./js/share.js')).limits.maxDrop = 100; });
    const box2 = await readySong(page, 'Three-page');
    assert(!(await box2.locator('[data-getcode]').count()), 'a code button over the limit');
    assert((await box2.textContent()).includes('Too big for a code (over 100 MB).'), 'the hint: ' + await box2.textContent());
    assert(await box2.locator('[data-save]').evaluate(e => e.classList.contains('pri')), 'Save file is not the main button');
  } finally { await a.close(); }
}

/* ---------- drop 6 ---------- */
/* A delivery made straight at the server, `parts` parts of a byte. */
async function make(drop, parts = 2){
  const id = hex(), name = `${PROJECT}/documents/drops/${id}`, path = `/v1/${PROJECT}/documents:commit`;
  const send = async writes => { const r = await drop.handle({method: 'POST', path, body: {writes}, by: 'made'}); assert(r.status === 200, 'making a delivery: ' + r.status + ' ' + JSON.stringify(r.json)); };
  await send([{update: {name, fields: {v: {integerValue: '1'}, parts: {integerValue: String(parts)}}}, currentDocument: {exists: false}, updateTransforms: [{fieldPath: 'made', setToServerValue: 'REQUEST_TIME'}]}]);
  for(let n = 0; n < parts; n++) await send([{update: {name: `${name}/parts/${n}`, fields: {data: {bytesValue: 'AA=='}}}, currentDocument: {exists: false}}]);
  return id;
}
const has = (drop, id) => [...drop.docs.keys()].filter(k => k.startsWith('drops/' + id)).length;
async function loopTidying(ctx){
  const a = await tablet(ctx, {fixtures: true});
  let b;
  try{
    const {page, drop} = a;
    const server = () => drop.drops().map(d => d.id);
    const tidied = async () => { await until(() => drop.requests.some(e => e.path.endsWith(':runQuery') && e.status !== null), 'no tidying'); await sleep(600); };
    const send = async what => {
      drop.clearLog();
      const code = await sendSong(page, 'Two-page');
      await tidied();
      return {code, id: server().find(id => !known.has(id))};
    };
    const known = new Set();
    /* the server's clock and the sender's move on together; `ahead` is how much faster the sender's is than that */
    let gone = 0;
    const later = async (hours, ahead = 0) => { gone += hours * HOUR; drop.advance(hours * HOUR); await page.clock.setSystemTime(Date.now() + gone + ahead); };
    const first = await send(); known.add(first.id);

    /* 25 and 23 hours old: only the first is taken, parts and header */
    await later(2);
    const mid = await make(drop, 3); known.add(mid);
    await later(23);
    const second = await send(); known.add(second.id);
    assert(!has(drop, first.id), 'a day-old delivery is still there: ' + has(drop, first.id) + ' documents');
    assert(has(drop, mid) === 4 && has(drop, second.id) === 2, `live ones: ${has(drop, mid)} and ${has(drop, second.id)} documents`);

    /* seven old ones: at most five go in one tidying; twelve parts go in more than one commit */
    const old = [await make(drop, 12)];
    for(let i = 0; i < 6; i++) old.push(await make(drop, 1));
    old.forEach(id => known.add(id));
    await later(26);
    const third = await send(); known.add(third.id);
    const left = () => [mid, second.id, ...old].filter(id => has(drop, id));
    assert(left().length === 9 - 5, `after one tidying ${left().length} of 9 old deliveries are left`);

    /* a get tidies too, and leaves the one it got */
    b = await tablet(ctx, {share: a});
    await b.page.clock.setSystemTime(Date.now() + gone);
    await tapGet(b.page, third.code); await addIt(b.page);
    await until(() => !left().length, 'a get did not tidy: ' + left().length + ' left');
    assert(has(drop, third.id) === 2, 'the delivery just fetched was taken away');
    await checkQuiet(b, 'receiver', [], [third.code]);

    /* a clock three days ahead: nothing is tidied, nothing breaks, the code works */
    const waiting = await make(drop, 2); known.add(waiting);
    await later(25, 72 * HOUR);
    const count = drop.docs.size;
    const fourth = await send(); known.add(fourth.id);
    assert(drop.requests.find(e => e.path.endsWith(':runQuery')).status === 403, 'the query of a fast clock was not refused');
    assert(!drop.requests.some(isDelete) && drop.docs.size === count + 2 && has(drop, waiting) === 3, 'a fast clock tidied something');
    await tapGet(b.page, fourth.code);                      // it arrives; this tablet has the chart already
    await until(async () => /Nothing new/.test(await toastText(b.page)), 'the code sent with a wrong clock did not work');
    await checkQuiet(a, 'sender', [], [first.code, second.code, third.code, fourth.code]);
  } finally { await a.close(); if(b) await b.close(); }
}

/* ---------- drop 7 ---------- */
async function loopHostile(ctx){
  const {a, code, id, parts} = await bigSend(ctx);
  let b;
  try{
    b = await receiver(ctx, a);
    const {drop, page} = b, head = `drops/${id}`, part = n => `${head}/parts/${n}`;
    const kept = new Map([...drop.docs].map(([k, v]) => [k, structuredClone(v)]));
    const restore = () => { drop.docs.clear(); for(const [k, v] of kept) drop.docs.set(k, structuredClone(v)); };
    const data = (n, bytes) => { drop.docs.get(part(n)).fields.data = {bytesValue: bytes}; };
    const field = (name, value) => { drop.docs.get(head).fields[name] = value; };
    const lines = [], odd = 'drop: Drop-off odd 200';
    const attempt = async (what, sentence, change, {logs = false} = {}) => {
      restore(); await change();
      await refused(b, code, sentence, what);
      if(logs) lines.push(odd);
      await checkQuiet(b, what, lines, [code]);
    };
    await attempt('a changed byte', SENTENCE.damaged, () => { const x = drop.bytes(id, 1); x[500] ^= 1; data(1, x.toString('base64')); });
    await attempt('two parts swapped', SENTENCE.damaged, () => { const [x, y] = [drop.docs.get(part(0)).fields.data, drop.docs.get(part(1)).fields.data]; drop.docs.get(part(0)).fields.data = y; drop.docs.get(part(1)).fields.data = x; });
    await attempt('one part fewer in the header', SENTENCE.damaged, () => field('parts', {integerValue: String(parts - 1)}));
    await attempt('a newer version', SENTENCE.newer, () => field('v', {integerValue: '2'}));
    await attempt('no parts', SENTENCE.other, () => field('parts', {integerValue: '0'}), {logs: true});
    await attempt('101 parts', SENTENCE.other, () => field('parts', {integerValue: '101'}), {logs: true});
    await attempt('parts that are words', SENTENCE.other, () => field('parts', {stringValue: 'x'}), {logs: true});
    await attempt('a part of 2 MB', SENTENCE.damaged, () => data(1, Buffer.alloc(2e6).toString('base64')));
    await attempt('a part that is not base64', SENTENCE.damaged, () => data(1, '!!!!'));
    await attempt('a missing part', SENTENCE.partial, () => { drop.docs.delete(part(parts - 1)); });
    restore();

    /* answers the stand-in cannot give: its own route on top */
    const HOST = 'https://firestore.googleapis.com/**', cors = {'access-control-allow-origin': '*'};
    const instead = async (answer, run) => {
      await b.context.route(HOST, answer);
      try{ await run(); } finally{ await b.context.unroute(HOST, answer); }          // the stand-in's own route stays
    };
    await instead(r => r.fulfill({status: 200, body: '<html>Sign in to this network</html>', headers: {...cors, 'content-type': 'text/html'}}),
      () => attempt('not JSON', SENTENCE.other, () => {}, {logs: true}));
    await instead(r => r.fulfill({status: 200, body: '{"fields":{}}', headers: cors}), () => attempt('JSON of another shape', SENTENCE.other, () => {}, {logs: true}));
    /* a 409 that does not say ALREADY_EXISTS (and is not even JSON) is a busy drop-off */
    await instead(r => r.fulfill({status: 409, body: '<html>conflict</html>', headers: {...cors, 'content-type': 'text/html'}}), () => attempt('a 409 of nobody', SENTENCE.busy, () => {}));
    const asked = [];
    await instead(r => { asked.push(r.request().url()); return r.fulfill({status: 302, headers: {...cors, location: r.request().url().replace('/drops/', '/elsewhere/')}, body: ''}); },
      () => attempt('a redirect', SENTENCE.offline, () => {}));
    assert(asked.length && !asked.some(u => u.includes('/elsewhere/')), 'the redirect was followed: ' + asked);

    /* and the untouched delivery still arrives */
    await tapGet(page, code); await addIt(page);
    assert((await songsOf(page)).some(s => /Big Noise/.test(s.title)), 'the untouched delivery did not arrive');
  } finally { await a.close(); if(b) await b.close(); }
}

export const loops = [
  {name: 'drop 4: a get that cannot work says why, keeps the code and writes nothing; one that can, arrives', run: loopGetting},
  {name: 'drop 5: a stopped or failed send leaves nothing, and parts go up one at a time in order', run: loopSending},
  {name: 'drop 6: a day-old delivery is tidied, a live one never, and a wrong clock tidies nothing', run: loopTidying},
  {name: 'drop 7: a hostile drop-off is refused with a plain sentence and writes nothing', run: loopHostile},
];
