/*
 * Send charts with a code: the awkward moments. Same tablets and stand-in as dropoff.loop.mjs.
 *
 * drop 13  "contention" (409 ABORTED) is tried again and never leaves a delivery with a hole under a code
 * drop 14  a header whose answer is lost leaves one header; Stop as the last piece lands leaves nothing and shows no code
 * drop 15  a stranger's empty header costs one delete; Get charts while an import runs says so and downloads nothing
 */
import {randomBytes} from 'node:crypto';
import {assert, sleep} from './harness.mjs';
import {SENTENCE, SHARING_STOPPED, SEND_STOPPED, HOUR, tablet, tune, lib, unchanged, until, noModal, dialog, checkQuiet, problems, readySong, getCode, done, sendSong,
  openGet, tapGet, closeGet, addIt, addBig, songsOf, clearToast, toastText, isPartPut, isHeaderPut, isDelete, stopTwice, keptCodes} from './drop-kit.mjs';

const PROJECT = 'projects/chartshark-dropoff/databases/(default)';
const quickly = page => tune(page, {pauseMs: 20, undoMs: 100});
const whole = drop => drop.drops().every(d => d.have.join() === [...Array(d.parts).keys()].join());
async function arrives(ctx, a, code, name){
  const b = await tablet(ctx, {share: a});
  try{
    await quickly(b.page);
    await tapGet(b.page, code); await addIt(b.page);
    assert((await songsOf(b.page)).some(s => s.title.includes(name)), `${name} did not arrive`);
    await checkQuiet(b, 'receiver', [], [code]);
  } finally { await b.close(); }
}

/* ---------- drop 13 ---------- */
async function loopContention(ctx){
  const a = await tablet(ctx, {fixtures: true});
  try{
    const {page, drop} = a;
    await quickly(page);
    await addBig(page);
    const ABORTED = (times, match) => drop.failNext('ABORTED', {times, match});

    /* on the header, on a piece at the first try, and on a piece again and again */
    for(const [what, times, match, tries] of [['the header', 1, isHeaderPut, 2], ['a piece, first try', 1, isPartPut(2), 2], ['a piece, four tries', 4, isPartPut(1), 5]]){
      await readySong(page, 'Big Noise');
      drop.clearLog(); ABORTED(times, match);
      const code = await getCode(page);
      assert(drop.requests.filter(match).length === tries, `${what}: ${drop.requests.filter(match).length} tries, expected ${tries}`);
      assert(drop.requests.filter(match)[0].status === 409, `${what}: the stand-in did not answer 409`);
      assert(drop.drops().length === 1 && whole(drop), `${what}: a code for ${JSON.stringify(drop.drops())}`);
      await done(page);
      await arrives(ctx, a, code, 'Big Noise');
      await openGet(page);
      drop.clearLog(); ABORTED(2, isDelete);                    // and on Stop sharing
      await clearToast(page); await stopTwice(page.locator('.getcode [data-stopcode]').first());
      await until(async () => await toastText(page) === SHARING_STOPPED, what + ': Stop sharing did not get through');
      assert(drop.requests.filter(isDelete).length >= 3 && drop.docs.size === 0, `${what}: left after Stop sharing: ${drop.docs.size}`);
      await closeGet(page);
    }

    /* for ever: not sent, never a code over a hole, nothing left */
    await readySong(page, 'Big Noise');
    drop.clearLog(); ABORTED(6, isPartPut(2));
    await page.click('.modal [data-getcode]');
    const box = dialog(page, 'Not sent');
    await box.or(page.locator('.modal.codebox')).first().waitFor({timeout: 30000});
    assert(!(await page.locator('.codebox').count()), 'a code for a delivery with a missing piece: ' + JSON.stringify(drop.drops()));
    assert((await box.textContent()).includes(SENTENCE.busy), 'the box: ' + await box.textContent());
    assert(drop.requests.filter(isPartPut(2)).length === 6, 'tries: ' + drop.requests.filter(isPartPut(2)).length);
    await until(() => drop.docs.size === 0, 'left after contention for ever');
    assert((await problems(page)).length === 0, 'contention was logged');
    await checkQuiet(a, 'sender');
  } finally { await a.close(); }
}

/* ---------- drop 14 ---------- */
/* Stop is tapped inside the tablet, as the answer for the last piece arrives and before the app has read it. */
const stopAtLastPiece = page => page.evaluate(() => {
  const real = window.fetch;
  let parts = 0;
  window.__stopped = false;
  window.fetch = async (url, opts) => {
    const body = String((opts && opts.body) || '');
    const header = /"parts":\{"integerValue":"(\d+)"/.exec(body);
    if(header) parts = Number(header[1]);
    const res = await real(url, opts);
    if(parts && body.includes(`/parts/${parts - 1}"`) && body.includes('bytesValue') && !window.__stopped){
      window.__stopped = true;
      [...document.querySelectorAll('.modal')].at(-1).querySelector('[data-x]').click();
    }
    return res;
  };
});
async function loopEdges(ctx){
  const a = await tablet(ctx, {fixtures: true});
  try{
    const {page, drop} = a;
    await quickly(page);
    await addBig(page);

    /* the header lands and its answer is lost: the code shown works, and only that header is left */
    await readySong(page, 'Two-page');
    drop.clearLog(); drop.loseAnswerNext({match: isHeaderPut});
    const code = await getCode(page);
    await done(page);
    await until(() => drop.drops().length === 1, 'one header', 8000)
      .catch(() => { throw new Error('headers left on the server after a lost answer: ' + JSON.stringify(drop.drops())); });
    assert(whole(drop), 'the delivery: ' + JSON.stringify(drop.drops()));
    await arrives(ctx, a, code, 'Two-page');

    /* Stop as the last piece lands */
    await page.evaluate(() => localStorage.removeItem('ss-codes'));
    drop.docs.clear(); drop.clearLog();
    await readySong(page, 'Big Noise');
    await stopAtLastPiece(page);
    await clearToast(page); await page.click('.modal [data-getcode]');
    await until(() => page.evaluate(() => window.__stopped), 'the last piece did not land', 30000);
    await until(async () => await toastText(page) === SEND_STOPPED || !!(await page.locator('.codebox').count()), 'neither stopped nor sent');
    assert(!(await page.locator('.codebox').count()), 'a code was shown after Stop');
    await until(() => drop.docs.size === 0, 'left on the server after Stop at the last piece: ' + drop.docs.size, 8000)
      .catch(() => { throw new Error('left on the server after Stop at the last piece: ' + drop.docs.size + ' documents'); });
    assert(!(await keptCodes(page)).length, 'the code of a stopped send is kept');
    assert(await dialog(page, 'Ready to send').count() === 1 && await page.locator('.modal').count() === 1, 'Ready to send is not what is left');
    await checkQuiet(a, 'sender', [], [code]);
  } finally { await a.close(); }
}

/* ---------- drop 15 ---------- */
async function loopStranger(ctx){
  const a = await tablet(ctx, {fixtures: true});
  try{
    const {page, drop} = a;
    /* a header that claims 100 pieces and has none */
    const id = randomBytes(16).toString('hex');
    const r = await drop.handle({method: 'POST', path: `/v1/${PROJECT}/documents:commit`, by: 'stranger', body: {writes: [{update: {name: `${PROJECT}/documents/drops/${id}`,
      fields: {v: {integerValue: '1'}, parts: {integerValue: '100'}}}, currentDocument: {exists: false}, updateTransforms: [{fieldPath: 'made', setToServerValue: 'REQUEST_TIME'}]}]}});
    assert(r.status === 200, 'making the header: ' + r.status);
    drop.advance(25 * HOUR); await page.clock.setSystemTime(Date.now() + 25 * HOUR);
    drop.clearLog();
    const code = await sendSong(page, 'Two-page');
    await until(() => !drop.docs.has('drops/' + id), 'the stranger\'s header is still there');
    await sleep(500);
    const deletes = drop.requests.filter(e => isDelete(e) && e.body.includes(id));
    assert(deletes.length === 1 && deletes[0].status === 200, `${deletes.length} delete requests for an empty header: ${deletes.map(e => e.status)}`);
    assert(JSON.parse(deletes[0].body).writes.length === 1, 'it deleted more than the header');

    /* an import is being read (its file never arrives): Get charts says so and asks nothing */
    const before = await lib(page);
    await openGet(page);
    await page.fill('.getcode [data-codein]', code);
    await page.evaluate(async () => {
      const f = new File(['PK'], 'slow.zip'), never = () => new Promise(() => {});
      f.arrayBuffer = never; f.slice = () => ({arrayBuffer: never, text: never});
      const m = await import('./js/shareimport.js');
      m.importPackage(f);
      if(!m.importRunning()) throw new Error('no import is running');
    });
    await dialog(page, 'Reading the package').waitFor();
    drop.clearLog(); await clearToast(page);
    await page.evaluate(() => document.querySelector('.getcode [data-ok]').click());
    await until(async () => await toastText(page) === 'An import is still running. Try again when it has finished.', 'no word about the running import');
    await sleep(1500);
    assert(!drop.requests.length, 'it downloaded while an import ran: ' + drop.requests.map(e => e.method + ' ' + e.path));
    assert(!(await dialog(page, 'Getting the charts').count()), 'a progress box over a running import');
    await unchanged(page, before, 'Get charts during an import');
    await checkQuiet(a, 'sender', [], [code]);
  } finally { await a.close(); }
}

export const loops = [
  {name: 'drop 13: contention (409 ABORTED) is tried again, and never leaves a code over a missing piece', run: loopContention},
  {name: 'drop 14: a lost answer on the header leaves one header; Stop at the last piece leaves nothing', run: loopEdges},
  {name: "drop 15: a stranger's empty header costs one delete; no download while an import runs", run: loopStranger},
];
