/*
 * Send charts with a code: the buttons of "Your code" and what the person is told. Same two tablets and stand-in as dropoff.loop.mjs.
 *
 * drop 10  Stop sharing on "Your code": a fast double tap only arms it; no answer can be stopped; a failure says why; done is gone
 * drop 11  handing the code over: the clipboard, a refused share sheet, a double tap, and what each kind of send is called
 * drop 12  patience: every try has a time limit, progress is shown, Wi-Fi gone for a moment is survived, the screen stays on
 */
import {assert, sleep, openAppMenu} from './harness.mjs';
import {SENTENCE, SHARING_STOPPED, tablet, tune, lib, unchanged, until, noModal, dialog, checkQuiet, readySong, readySet, toReady, getCode, done, openGet, tapGet, failedWith,
  closeGet, importBox, addIt, addBig, songsOf, clearToast, toastText, hold, isHeaderGet, isPartPut, isPartGet, isHeaderPut, isDelete,
  stopTwice, SHEET, NO_SHEET, shownCode, untilText, messageFor, codeRows, keptCodes} from './drop-kit.mjs';

const STOPPED_STOP = 'Stopped. That code may still work.';
const failLine = page => page.locator('.codebox [role=alert]:not([hidden])');
const busyBox = (page, title) => page.locator('.modal [role=dialog]', {hasText: title});

/* ---------- drop 10 ---------- */
async function loopStopSharing(ctx){
  const a = await tablet(ctx, {fixtures: true});
  let b;
  try{
    const {page, drop} = a;
    await readySong(page, 'Two-page');
    const code = await getCode(page);
    const stop = page.locator('.codebox [data-stop]');
    const stillThere = async what => {
      assert(drop.drops().length === 1 && JSON.stringify(await keptCodes(page)) === JSON.stringify([code]), `${what}: the delivery or the code is gone`);
      assert(await page.locator('.codebox [data-code]').count() === 1 && await page.locator('.modal').count() === 1, `${what}: "Your code" is not what is left`);
    };

    /* a double tap within 400 ms only arms it: here 200 ms between the two, timed inside the tablet (a second tap after that does
       end the code: "done" below) */
    drop.clearLog();
    await stop.evaluate(async el => { el.click(); await new Promise(r => setTimeout(r, 200)); el.click(); });
    await sleep(600);
    assert(await stop.textContent() === 'Tap again', 'after a fast double tap the button reads ' + await stop.textContent());
    assert(!drop.requests.length, 'a fast double tap ended the code: ' + drop.requests.length + ' requests');
    await stillThere('a fast double tap');

    /* no answer: a box with Stop, nothing else can be opened, Stop keeps the code */
    const gate = hold(drop, isDelete);
    await until(async () => await stop.textContent() === 'Stop sharing', 'the button did not disarm');
    await clearToast(page); await stopTwice(stop);
    await until(() => gate.seen === 1, 'no delete request');
    const box = busyBox(page, 'Ending the code');
    await box.waitFor({timeout: 5000});
    assert((await box.textContent()).includes('Taking those charts away…'), 'the busy box: ' + await box.textContent());
    assert(await page.evaluate(() => !!document.activeElement && !!document.activeElement.closest('.modal')), 'focus is not in a box while the code ends');
    await box.locator('[data-x]', {hasText: 'Stop'}).click();
    await until(async () => await toastText(page) === STOPPED_STOP, 'the toast after Stop');
    await until(async () => await page.locator('.modal').count() === 1, 'the busy box stayed after Stop');
    assert(!(await failLine(page).count()), 'a failure sentence after Stop');
    drop.offline = true; gate.off(); await sleep(200); drop.offline = false;      // the held request is lost, as it was never answered
    await stillThere('Stop');

    /* a failure: its sentence in the box, no toast */
    await tune(page, {pauseMs: 20});
    await until(() => stop.isEnabled(), 'the button after Stop');
    drop.offline = true; await clearToast(page); await stopTwice(stop);
    await failLine(page).waitFor({timeout: 15000});
    assert(await failLine(page).textContent() === SENTENCE.offline, 'the sentence in the box: ' + await failLine(page).textContent());
    assert(await toastText(page) === '', 'a toast as well: ' + await toastText(page));
    drop.offline = false;
    await stillThere('a failure');

    /* done: gone from the screen, the list, storage and the server */
    await until(() => stop.isEnabled(), 'the button after a failure');
    await stopTwice(stop);
    await until(async () => await toastText(page) === SHARING_STOPPED, 'the toast after Stop sharing');
    await noModal(page);
    assert(drop.docs.size === 0, 'left on the server: ' + [...drop.docs.keys()].join(' '));
    assert(!(await keptCodes(page)).length, 'the code is still kept');
    await openGet(page);
    assert(!(await page.locator('.getcode .codes').count()), 'the code is still listed');
    await closeGet(page);
    b = await tablet(ctx, {share: a});
    const before = await lib(b.page);
    await tapGet(b.page, code);
    await failedWith(b.page, code, SENTENCE.none, 'the code after Stop sharing');
    await unchanged(b.page, before, 'the code after Stop sharing');
    await checkQuiet(a, 'sender', [], [code]);
    await checkQuiet(b, 'receiver', [], [code]);
  } finally { await a.close(); if(b) await b.close(); }
}

/* ---------- drop 11 ---------- */
async function loopHandingOver(ctx){
  const a = await tablet(ctx, {fixtures: true, init: [[NO_SHEET]]});
  let c;
  try{
    /* no share sheet: the clipboard takes exactly the code */
    await readySong(a.page, 'Two-page');
    const code = await getCode(a.page);
    const copy = a.page.locator('.codebox [data-sendcode]');
    assert(await copy.textContent() === 'Copy the code', 'the button with no share sheet: ' + await copy.textContent());
    await clearToast(a.page); await copy.click();
    await until(async () => await toastText(a.page) === 'Copied', 'the Copied toast');
    const copied = await a.page.evaluate(() => window.__copied);
    assert(JSON.stringify(copied) === JSON.stringify([shownCode(code)]), 'on the clipboard: ' + JSON.stringify(copied));
    await done(a.page);
    await checkQuiet(a, 'no share sheet', [], [code]);

    /* a share sheet: once for a double tap, and the whole message on the clipboard when it fails */
    c = await tablet(ctx, {fixtures: true, init: [[SHEET]]});
    const {page} = c;
    const sent = [];
    const send = async (label, ready) => {
      await ready();
      const code = await getCode(page);
      const when = await untilText(page), want = messageFor(label, code, when);
      await page.click('.codebox [data-sendcode]');
      await until(() => page.evaluate(n => window.__texts.length > n, sent.length), `${label}: no share()`);
      const got = await page.evaluate(() => window.__texts[window.__texts.length - 1]);
      assert(got === want, `${label}: the message is ${JSON.stringify(got)}`);
      sent.push([label, shownCode(code), code]);
      await done(page);
      return want;
    };
    const readyTicked = async () => {
      await page.click('#tLib'); await openAppMenu(page, 'share');
      const boxes = page.locator('.modal .pick input');
      await boxes.first().waitFor();
      for(let i = 0; i < await boxes.count(); i++) await boxes.nth(i).check();
      await page.click('.modal [data-ok]');
      await toReady(page);
    };
    await page.evaluate(async () => { const st = await import('./js/store.js'), {uid} = await import('./js/util.js');
      await st.saveSet({id: uid(), name: 'Friday at the Harbor', created: Date.now(), items: st.state.songs.slice(0, 2).map(s => ({type: 'song', id: s.id}))}); await st.load(); });
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    await send('Friday at the Harbor', () => readySet(page));
    await send('Two-page', () => readySong(page, 'Two-page'));
    await send('3 songs', readyTicked);
    await openGet(page);
    const rows = await codeRows(page);
    assert(JSON.stringify(rows) === JSON.stringify(sent.map(([l, s]) => [l, s]).reverse()), 'Codes you sent: ' + JSON.stringify(rows));
    await closeGet(page);

    await readySong(page, 'Two-page');
    const last = await getCode(page), msg = messageFor('Two-page', last, await untilText(page));
    const calls = () => page.evaluate(() => window.__texts.length), had = await calls();
    await page.evaluate(() => { window.__share = 'hang'; });
    await clearToast(page);
    await page.click('.codebox [data-sendcode]'); await page.click('.codebox [data-sendcode]');
    await sleep(200);
    assert(await calls() === had + 1, `a double tap called share() ${await calls() - had} times`);
    assert(await toastText(page) === '' && !(await page.evaluate(() => window.__copied.length)), 'a second tap said or copied something');
    await page.evaluate(() => { window.__sheetDone(); window.__share = 'fail'; });
    await sleep(100);
    await page.click('.codebox [data-sendcode]');                 // the sheet has closed: a tap works again
    await until(async () => await toastText(page) === 'Message copied. Paste it into a text or email.', 'the toast after a refused share');
    assert(await calls() === had + 2, 'the third tap did not reach the share sheet');
    assert(JSON.stringify(await page.evaluate(() => window.__copied)) === JSON.stringify([msg]), 'the clipboard does not hold the message');
    await done(page);
    await checkQuiet(c, 'a share sheet', [], [...sent.map(x => x[2]), last]);
  } finally { await a.close(); if(c) await c.close(); }
}

/* ---------- drop 12 ---------- */
/* Every text the progress boxes show, from now on. */
const watch = page => page.evaluate(() => {
  window.__said = [];
  new MutationObserver(() => { for(const p of document.querySelectorAll('.modal p[role=status]')){ const t = p.textContent; if(window.__said.at(-1) !== t) window.__said.push(t); } })
    .observe(document.body, {subtree: true, childList: true, characterData: true});
});
const said = (page, re) => page.evaluate(src => window.__said.map(t => new RegExp(src).exec(t)).filter(Boolean).map(m => [Number(m[1]), Number(m[2])]), re.source);
function grew(list, parts, mb, what, last = mb){
  assert(new Set(list.map(x => x[0])).size >= 3 && list.length <= parts + 1, `${what}: progress read ${JSON.stringify(list)}`);
  assert(list.every((x, i) => x[1] === mb && x[0] <= mb && (!i || x[0] >= list[i - 1][0])) && list.at(-1)[0] === last, `${what}: ${JSON.stringify(list)} of ${mb} MB`);
}
/* The lock that keeps the screen on, counted (headless Chromium gives none). */
const LOCK = () => {
  window.__held = 0;
  Object.defineProperty(navigator, 'wakeLock', {configurable: true, value: {request: async () => {
    const s = new EventTarget(); window.__held++;
    s.release = async () => { window.__held--; };
    return s;
  }}});
};
const held = page => page.evaluate(() => window.__held);
/* The request held is lost when the Wi-Fi goes; it stays away long enough for a try or two, then comes back. */
async function wifiBlink(t, match, start, what){
  const gate = hold(t.drop, match);
  await start();
  await until(() => gate.seen === 1, what + ': the request to lose was not made');
  await t.context.setOffline(true);
  t.drop.offline = true; gate.off();
  await until(() => t.drop.requests.some(e => match(e) && e.status === 'aborted'), what + ': not lost');
  t.drop.offline = false;
  await sleep(700);                                            // the time is the point: longer than the first pause
  await t.context.setOffline(false);
}
async function loopPatience(ctx){
  const a = await tablet(ctx, {fixtures: true, init: [[LOCK]]});
  let b;
  try{
    const {page, drop} = a;
    const set = await page.evaluate(async () => ({...(await import('./js/drop.js')).tuning}));
    assert(JSON.stringify(set) === JSON.stringify({retries: 3, partRetries: 5, pauseMs: 1000, timeoutMs: 20000, partTimeoutMs: 180000, undoMs: 5000}), 'tuning: ' + JSON.stringify(set));
    await addBig(page);
    await tune(page, {pauseMs: 20, undoMs: 100});

    /* offline at the start of a send: at once, nothing asked */
    await readySong(page, 'Big Noise');
    drop.clearLog(); await a.context.setOffline(true);
    await page.click('.modal [data-getcode]');
    let box = dialog(page, 'Not sent'); await box.waitFor({timeout: 10000});
    assert((await box.textContent()).includes(SENTENCE.offline) && !drop.requests.length, `offline: ${drop.requests.length} requests, ` + await box.textContent());
    await box.locator('[data-x]').click(); await a.context.setOffline(false);

    /* a part that is never answered ends by the part's time limit (the other limit left long) */
    await tune(page, {partRetries: 1, partTimeoutMs: 400, timeoutMs: 60000});
    let gate = hold(drop, isPartPut(0));
    await page.click('.modal [data-getcode]');
    box = dialog(page, 'Not sent'); await box.waitFor({timeout: 30000});
    assert((await box.textContent()).includes(SENTENCE.offline) && gate.seen === 2, `a silent part: ${gate.seen} tries, ` + await box.textContent());
    gate.off(); await box.locator('[data-x]').click();
    await until(() => drop.docs.size === 0, 'left after a silent part');
    await tune(page, {partRetries: 5, partTimeoutMs: 60000, pauseMs: 200});

    /* Wi-Fi gone for a moment in the middle of a send: it finishes, the progress grows, the screen is kept on */
    await watch(page); drop.clearLog(); drop.latency = 30;
    assert(await held(page) === 0, 'the screen was held before a send');
    let during = -1;
    await wifiBlink(a, isPartPut(1), async () => { await page.click('.modal [data-getcode]'); }, 'a send');
    during = await held(page);
    const code = await page.locator('.codebox [data-code]').waitFor({timeout: 30000}).then(async () => (await keptCodes(page))[0]);
    drop.latency = 0;
    const d = drop.drops();
    assert(d.length === 1 && d[0].have.length === d[0].parts && d[0].parts >= 4, 'after the Wi-Fi blink: ' + JSON.stringify(d));
    assert(during === 1 && await held(page) === 1, `the screen lock: ${during} during the send, ${await held(page)} while "Your code" shows`);   // it stays on for the other tablet's camera
    const mb = Math.round((d[0].bytes - 28 * d[0].parts) / 1e6);
    grew(await said(page, /^(\d+) of (\d+) MB sent$/), d[0].parts, mb, 'sending');
    await done(page);
    assert(await held(page) === 0, 'the screen is still held after "Your code" closed: ' + await held(page));

    b = await tablet(ctx, {share: a, init: [[LOCK]]});
    await tune(b.page, {pauseMs: 200});
    /* a header never answered ends by the other time limit */
    await tune(b.page, {retries: 1, timeoutMs: 400, partTimeoutMs: 60000});
    gate = hold(b.drop, isHeaderGet);
    await tapGet(b.page, code);
    await failedWith(b.page, code, SENTENCE.offline, 'a silent header');
    assert(gate.seen === 2, 'tries of a silent header: ' + gate.seen);
    gate.off(); await tune(b.page, {retries: 3, timeoutMs: 20000});

    await watch(b.page); b.drop.latency = 30;
    let on = -1;
    await wifiBlink(b, isPartGet(1), async () => { await b.page.click('.modal.getcode [data-ok]'); on = await held(b.page); }, 'a get');
    await importBox(b.page);
    b.drop.latency = 0;
    assert(on === 1 && await held(b.page) === 0, `the screen lock: ${on} during the get, ${await held(b.page)} after`);
    const about = Math.round(d[0].parts * (1000000 - 28) / 1e6);
    grew(await said(b.page, /^(\d+) of about (\d+) MB$/), d[0].parts, about, 'getting', mb);          // the total is "about": whole parts
    await addIt(b.page);
    assert((await songsOf(b.page)).some(s => /Big Noise/.test(s.title)), 'the chart did not arrive');
    await checkQuiet(a, 'sender', [], [code]);
    await checkQuiet(b, 'receiver', [], [code]);
  } finally { await a.close(); if(b) await b.close(); }
}

export const loops = [
  {name: 'drop 10: Stop sharing on Your code needs a real second tap, can be stopped, says why it failed, and really deletes', run: loopStopSharing},
  {name: 'drop 11: the code is copied or shared once, and each send is called by its name', run: loopHandingOver},
  {name: 'drop 12: time limits, progress, and a send and a get that outlast a moment without Wi-Fi', run: loopPatience},
];
