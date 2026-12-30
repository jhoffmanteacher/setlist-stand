/*
 * Send charts with a code: what a browser or a busy server does behind the app's back, and big or many deliveries. Same tablets and
 * stand-in as dropoff.loop.mjs.
 *
 * drop 16  a piece or the header carried out twice (the browser sent the POST again): the send finishes and nothing extra is left
 * drop 17  Stop, no answer or "free amount used up" on a later try of the header: nothing is left on the server
 * drop 18  Stop sharing and the tidying on a delivery of 25 pieces
 * drop 19  an eighth code kept beside seven
 * drop 20  a piece refused (403) once or twice is tried again; refused every time, the send fails and leaves nothing
 */
import {randomBytes} from 'node:crypto';
import {assert, sleep} from './harness.mjs';
import {SENTENCE, SHARING_STOPPED, SEND_STOPPED, HOUR, tablet, tune, until, noModal, dialog, checkQuiet, readySong, done, sendSong,
  openGet, tapGet, closeGet, addIt, addBig, songsOf, clearToast, toastText, hold, isPartPut, isHeaderPut, stopTwice, keptCodes, codeRows,
  problems, getCode} from './drop-kit.mjs';

const PROJECT = 'projects/chartshark-dropoff/databases/(default)';
const quickly = page => tune(page, {pauseMs: 20, undoMs: 100});
/* every match but the first */
const later = match => { let n = 0; return e => match(e) && ++n > 1; };
const left = drop => [...drop.docs.keys()].join(' ');

/* ---------- drop 16 ---------- */
async function loopTwice(ctx){
  const a = await tablet(ctx, {fixtures: true});
  let b;
  try{
    const {page, drop} = a;
    await quickly(page);
    await addBig(page);
    for(const [what, match] of [['a piece', isPartPut(1)], ['the header', isHeaderPut]]){
      drop.docs.clear();
      await readySong(page, 'Big Noise');
      drop.clearLog(); drop.carryTwiceNext({match});
      await page.click('.modal [data-getcode]');
      const shown = page.locator('.modal.codebox [data-code]');
      await shown.or(dialog(page, 'Not sent')).first().waitFor({timeout: 30000});
      assert(await shown.count() === 1, what + ' twice: not sent, ' + (await page.locator('.modal').allTextContents()).join(' | '));
      const code = (await shown.textContent()).replace('-', '').trim();
      assert(drop.requests.filter(match)[0].status === 409, what + ' twice: the browser was not answered 409');
      await done(page);
      await until(() => drop.drops().length === 1, what + ' twice: headers left on the server: ' + drop.drops().length, 8000)
        .catch(() => { throw new Error(what + ' twice: headers left on the server: ' + JSON.stringify(drop.drops())); });
      const d = drop.drops()[0];
      assert(d.parts >= 4 && d.have.join() === [...Array(d.parts).keys()].join(), what + ' twice: ' + JSON.stringify(d));
      b = await tablet(ctx, {share: a});                          // a fresh one each time: it has nothing yet
      await quickly(b.page);
      await tapGet(b.page, code); await addIt(b.page);
      assert((await songsOf(b.page)).some(s => s.title.includes('Big Noise')), what + ' twice: the chart did not arrive');
      await checkQuiet(a, 'sender', [], [code]);
      await checkQuiet(b, 'receiver', [], [code]);
      await b.close(); b = null;
    }
  } finally { await a.close(); if(b) await b.close(); }
}

/* ---------- drop 17 ---------- */
/* The first try of the header lands and its answer is lost; the case then spoils the later tries. */
async function loopHeaderFails(ctx){
  const a = await tablet(ctx, {fixtures: true});
  try{
    const {page, drop} = a;
    await quickly(page);
    const nothingLeft = what => until(() => drop.docs.size === 0, what, 8000).catch(() => { throw new Error(what + ': left on the server: ' + left(drop)); });
    const spoiled = async (what, spoil, sentence) => {
      await readySong(page, 'Two-page');
      drop.clearLog(); drop.loseAnswerNext({match: isHeaderPut}); spoil();
      await page.click('.modal [data-getcode]');
      const box = dialog(page, 'Not sent'); await box.waitFor({timeout: 30000});
      assert((await box.textContent()).includes(sentence), what + ': the box: ' + await box.textContent());
      assert(drop.requests.filter(isHeaderPut).length === 4, what + ': tries ' + drop.requests.filter(isHeaderPut).length);
      await nothingLeft(what);
      await box.locator('[data-x]').click();
      await page.click('.modal [data-x]'); await noModal(page);
    };
    await spoiled('429 on a later try', () => drop.failNext(429, {times: 3, match: later(isHeaderPut)}), SENTENCE.full);
    await spoiled('no answer', () => drop.loseAnswerNext({times: 3, match: isHeaderPut}), SENTENCE.offline);

    /* Stop while the second try waits for its answer */
    await readySong(page, 'Two-page');
    drop.clearLog(); drop.loseAnswerNext({match: isHeaderPut});
    const gate = hold(drop, later(isHeaderPut));
    await clearToast(page); await page.click('.modal [data-getcode]');
    await until(() => gate.seen === 1, 'no second try of the header');
    assert(drop.drops().length === 1, 'the header did not land on the first try');
    await dialog(page, 'Sending').locator('[data-x]').click();
    await until(async () => await toastText(page) === SEND_STOPPED, 'the toast after Stop');
    await nothingLeft('Stop');
    drop.offline = true; gate.off(); await sleep(200); drop.offline = false;      // the held request is lost, as it was never answered
    assert(!(await keptCodes(page)).length, 'a code is kept');
    await checkQuiet(a, 'sender');
  } finally { await a.close(); }
}

/* ---------- drop 18 and 19 ---------- */
/* A delivery made straight at the server, `parts` parts of a byte. */
async function make(drop, parts){
  const id = randomBytes(16).toString('hex'), name = `${PROJECT}/documents/drops/${id}`;
  const send = async writes => { const r = await drop.handle({method: 'POST', path: `/v1/${PROJECT}/documents:commit`, body: {writes}, by: 'made'});
    assert(r.status === 200, 'making a delivery: ' + r.status + ' ' + JSON.stringify(r.json)); };
  await send([{update: {name, fields: {v: {integerValue: '1'}, parts: {integerValue: String(parts)}}}, currentDocument: {exists: false},
    updateTransforms: [{fieldPath: 'made', setToServerValue: 'REQUEST_TIME'}]}]);
  for(let n = 0; n < parts; n++) await send([{update: {name: `${name}/parts/${n}`, fields: {data: {bytesValue: 'AA=='}}}, currentDocument: {exists: false}}]);
  return id;
}
const has = (drop, id) => [...drop.docs.keys()].filter(k => k.startsWith('drops/' + id)).length;
const entry = (code, id, parts, label) => ({code, id, parts, label, until: Date.now() + HOUR});
const putCodes = (page, list) => page.evaluate(l => localStorage.setItem('ss-codes', JSON.stringify(l)), list);

async function loopBig(ctx){
  const a = await tablet(ctx, {fixtures: true});
  try{
    const {page, drop} = a;
    await quickly(page);
    const mine = await make(drop, 25);
    await putCodes(page, [entry('ABCDEFGH', mine, 25, 'Twenty five pieces')]);
    await openGet(page);
    await clearToast(page); await stopTwice(page.locator('.getcode [data-stopcode]'));
    const err = page.locator('.getcode [data-err]:not([hidden])');
    await until(async () => await toastText(page) === SHARING_STOPPED || !!(await err.count()), 'Stop sharing did not end');
    assert(!(await err.count()), 'Stop sharing on 25 pieces: ' + (await err.count() ? await err.textContent() : ''));
    assert(!has(drop, mine), `Stop sharing left ${has(drop, mine)} documents`);
    await closeGet(page);

    const old = await make(drop, 25);
    drop.advance(25 * HOUR); await page.clock.setSystemTime(Date.now() + 25 * HOUR);
    await sendSong(page, 'Two-page');
    await until(() => !has(drop, old), 'swept', 8000).catch(() => { throw new Error(`the tidying left ${has(drop, old)} of 26 documents`); });
    await checkQuiet(a, 'sender');
  } finally { await a.close(); }
}

async function loopEight(ctx){
  const a = await tablet(ctx, {fixtures: true});
  try{
    const {page, drop} = a;
    const seven = [...'1234567'].map(n => entry('ABCDEFG' + n, n.repeat(32), 1, 'Kept ' + n));
    await putCodes(page, seven);
    const code = await sendSong(page, 'Two-page');
    const want = [code, ...seven.map(e => e.code)];
    assert((await keptCodes(page)).join() === want.join(), 'kept after an eighth send: ' + (await keptCodes(page)).join());
    await openGet(page);
    assert((await codeRows(page)).length === 8, 'rows under Codes you sent: ' + (await codeRows(page)).length);
    await closeGet(page);
    assert(drop.drops().length === 1, 'deliveries: ' + drop.drops().length);
    await checkQuiet(a, 'sender', [], want);
  } finally { await a.close(); }
}

/* ---------- drop 20 ---------- */
/* The real database once refused (403) a good piece; only a write of a piece is tried again for that. */
async function loopRefusedPart(ctx){
  const a = await tablet(ctx, {fixtures: true});
  let b;
  try{
    const {page, drop} = a;
    await quickly(page);
    await addBig(page);
    for(const times of [1, 2]){
      drop.docs.clear();
      await readySong(page, 'Big Noise');
      drop.clearLog(); drop.failNext(403, {times, match: isPartPut(1)});
      const code = await getCode(page);
      const tries = drop.requests.filter(isPartPut(1)).map(e => e.status);
      assert(tries.join() === [...Array(times).fill(403), 200].join(), `refused ${times} times: tries ${tries}`);
      const d = drop.drops()[0];
      assert(drop.drops().length === 1 && d.have.join() === [...Array(d.parts).keys()].join(), `refused ${times} times: ${JSON.stringify(drop.drops())}`);
      assert((await problems(page)).length === 0, `refused ${times} times: the Problem log is ${await problems(page)}`);
      await done(page);
      b = await tablet(ctx, {share: a});
      await quickly(b.page);
      await tapGet(b.page, code); await addIt(b.page);
      assert((await songsOf(b.page)).some(s => s.title.includes('Big Noise')), `refused ${times} times: the chart did not arrive`);
      await checkQuiet(b, 'receiver', [], [code]);
      await b.close(); b = null;
    }

    drop.docs.clear();
    await page.evaluate(() => localStorage.removeItem('ss-codes'));
    await readySong(page, 'Big Noise');
    drop.clearLog(); drop.failNext(403, {times: 1e9, match: isPartPut(2)});
    await page.click('.modal [data-getcode]');
    const box = dialog(page, 'Not sent');
    await box.or(page.locator('.modal.codebox')).first().waitFor({timeout: 30000});
    assert(!(await page.locator('.codebox').count()), 'a code for a delivery with a refused piece');
    assert((await box.textContent()).includes(SENTENCE.other), 'always refused: the box: ' + await box.textContent());
    assert(drop.requests.filter(isPartPut(2)).length === 3, 'always refused: tries ' + drop.requests.filter(isPartPut(2)).length);
    await until(() => drop.docs.size === 0, 'left on the server after a refused piece');
    assert(!(await keptCodes(page)).length, 'a code is kept');
    await checkQuiet(a, 'sender', ['drop: Drop-off refused 403']);
  } finally { await a.close(); if(b) await b.close(); }
}

export const loops = [
  {name: 'drop 16: a piece or the header carried out twice still ends in a code, and one header', run: loopTwice},
  {name: 'drop 17: Stop, no answer or a used-up free amount while the header is made leaves nothing', run: loopHeaderFails},
  {name: 'drop 18: Stop sharing and the tidying take away a delivery of 25 pieces', run: loopBig},
  {name: 'drop 19: an eighth code is kept beside seven', run: loopEight},
  {name: 'drop 20: a piece refused (403) once or twice is tried again; refused every time, nothing is left and no code is made', run: loopRefusedPart},
];
