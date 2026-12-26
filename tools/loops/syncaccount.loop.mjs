/*
 * Which Google account (2026-12-22): "sync account a" .. "sync account f".
 *
 * The app shows the address of the account it is signed in to, notes the account a sync runs with (this tablet only) and asks before
 * it sends the library to another one. The app runs for real; the one stand-in is Google at the network edge (fake-google.mjs), whose
 * /about answers `google.account`, which these loops change the way picking another account would. What the app produced is read back
 * from the stand-in (every request, every file), from the page's own storage and from a real backup zip.
 * SS_SHOTS=<folder> also saves two pictures there (the long address at 360 px, the question at 1280x800).
 */
import fs from 'node:fs';
import path from 'node:path';
import {assert, sleep, backupNow, diff, JSZip, driveBox, driveTap, driveState} from './harness.mjs';
import {openTablet, syncTap, finishSync, signIn, libraryOf, REPORT_TITLES} from './sync-two.mjs';

const ME = {emailAddress: 'teacher@example.com', permissionId: '05124578963214785236'};
const SCHOOL = {emailAddress: 'jh.school@district.example.org', permissionId: '11112222333344445555'};
const LONG = {emailAddress: 'a.very.long.teacher.name.that.never.ends.and.has.no.spaces.in.it.at.all@students.sequoia-union-high-school-district.example.org', permissionId: '7'};
const PHONE = {viewport: {width: 360, height: 640}, screen: {width: 360, height: 640}, isMobile: true, hasTouch: true, deviceScaleFactor: 2};
const QUESTION = (old, now, whose = `${now}'s`) => `This tablet last synced with ${old}. You are signed in as ${now}. Syncing sends your library to ${whose} Google Drive, and tablets that use different accounts do not stay the same.`;
const TITLE = 'A different Google account';
const BUTTONS = ['Cancel', 'Use another account', 'Sync with this account'];
const SHOTS = process.env.SS_SHOTS;

const finished = (r, what) => assert(r.state === 'finished', `${what}: the sync did not finish: ${r.title}: ${r.text.slice(0, 400)}`);
const abouts = g => g.requests.filter(r => r.path === '/drive/v3/about' && r.method === 'GET');
const auths = g => g.requests.filter(r => r.kind === 'auth');
const noted = t => t.page.evaluate(() => { const v = localStorage.getItem('ss-google-account'); return v === null ? null : JSON.parse(v); });
const note = (t, v) => t.page.evaluate(v => localStorage.setItem('ss-google-account', JSON.stringify(v)), v);
const line = t => t.page.locator('#libDriveLine [data-drivestatus]').textContent();
const driveFiles = g => [...g.files.values()].map(f => [f.id, f.modifiedTime, f.trashed].join(' ')).sort();
const noPageErrors = t => { const e = t.s.errors.filter(x => x.startsWith('pageerror')); assert(!e.length, `${t.name}: page errors: ${e.join(' | ')}`); };
async function waitFor(fn, what, ms = 20000){
  const end = Date.now() + ms;
  for(;;){
    const v = await fn().catch(() => null); if(v) return v;
    if(Date.now() > end) throw new Error(typeof what === 'function' ? await what() : what);
    await sleep(100);
  }
}
const topBox = t => t.page.evaluate(() => {
  const m = [...document.querySelectorAll('.modal:not(.drivebox)')].at(-1); if(!m) return null;
  return {title: m.querySelector('h2').textContent.trim(), text: [...m.querySelectorAll('p')].map(p => p.textContent).join(' ').replace(/\s+/g, ' ').trim(),
    buttons: [...m.querySelectorAll('.btns button')].map(b => b.textContent.trim()), inside: m.contains(document.activeElement)};
}).catch(() => null);
const press = (t, name) => t.page.locator('.modal').last().getByRole('button', {name, exact: true}).click();
const noBox = t => t.page.waitForFunction(() => !document.querySelector('.modal:not(.drivebox)'), null, {timeout: 8000});
const connected = (t, who) => waitFor(async () => (await line(t)).includes(who ? `Connected to Google Drive as ${who} until ` : 'Connected to Google Drive'),
  async () => `${t.name}: the line does not say connected${who ? ' as ' + who : ''}: ${await line(t).catch(e => e.message)}`);
/* A reload forgets the sign-in (it lives in memory only): the way to sign in again, perhaps as somebody else. */
async function reload(t){ await t.page.reload(); await t.page.waitForSelector('#libList'); await sleep(200); }
const closeBoxes = async t => { const x = t.page.locator('.modal.drivebox > [role=dialog] > .btns [data-x]'); if(await x.count()) await x.click(); };
/* Taps Sync with nothing signed in, goes to Google and back, and waits for the box that follows (the question, or the sync). */
async function syncToBox(t, title){
  await t.page.click('#tLib');
  await driveTap(t.page, 'syncnow');
  await waitFor(async () => (await topBox(t))?.title === 'Sign in to sync', 'Sync did not ask to sign in');
  const n = auths(t.google).length;
  await press(t, 'Continue');
  await waitFor(async () => auths(t.google).length > n, 'Continue did not go to Google');
  return waitFor(async () => { const b = await topBox(t); return b && b.title === title && b; },
    async () => `no "${title}" box: ${JSON.stringify(await topBox(t))}`);
}
/* Reads the report that is up (or coming) and closes it. */
async function report(t){ const r = await finishSync(t); finished(r, t.name); return r; }
const shot = async (t, name) => { if(SHOTS){ fs.mkdirSync(SHOTS, {recursive: true}); await t.page.screenshot({path: path.join(SHOTS, name)}); } };

/* ---------- a: the address is shown, for as long as the sign-in lasts ---------- */
async function loopShown(ctx){
  const A = await openTablet(ctx, {fixtures: true});
  const {page, google} = A;
  try{
    assert(!abouts(google).length, 'asked who is signed in before anyone signed in');
    await signIn(A);
    await connected(A, ME.emailAddress);
    assert(/^Connected to Google Drive as teacher@example\.com until .+\. Not synced on this tablet yet\.$/.test(await line(A)), 'the sentence: ' + await line(A));
    assert((await driveState(page)).status === await line(A), 'the Google Drive box and the bottom line differ');
    const asked = abouts(google);
    assert(asked.length === 1 && asked[0].query.fields === 'user(emailAddress,permissionId)' && asked[0].authorization === 'Bearer ' + google.issued.at(-1) && !asked[0].tokenInUrl,
      'the account was asked for wrongly: ' + JSON.stringify(asked.map(r => ({q: r.query, a: !!r.authorization}))));
    assert(auths(google).every(r => !('prompt' in r.query)), 'a plain Connect asked Google for its account list');
    assert(await noted(A) === null, 'the account was noted before any sync');
    /* Disconnect forgets it, and so does a reload */
    await driveTap(page, 'drivedisconnect'); await press(A, 'Disconnect'); await noBox(A);
    assert(!(await line(A)).includes('@'), 'the address is still shown after Disconnect: ' + await line(A));
    await closeBoxes(A);
    /* the box opened before the answer is in: only its sentence changes when the address arrives, its buttons stay the same ones */
    google.latency = 2500;
    await signIn(A);
    await driveBox(page);
    assert(!(await line(A)).includes('@'), 'the address was there before Google answered (the test is wrong)');
    await page.evaluate(() => { document.querySelector('#driveCtl [data-syncnow]').__same = true; });
    await connected(A, ME.emailAddress);
    assert(await page.evaluate(() => document.querySelector('#driveCtl [data-syncnow]').__same === true && document.querySelector('#driveCtl [data-drivestatus]').textContent.includes('@')),
      'the box\'s buttons were replaced when the address arrived, or its sentence was not redrawn');
    google.latency = 0;
    assert(abouts(google).length === 2, 'a new sign-in did not ask again');
    await closeBoxes(A); await reload(A);
    await sleep(1500);
    assert(!(await line(A)).includes('@') && abouts(google).length === 2, 'after a reload the address is still shown, or Google was asked by itself');
    noPageErrors(A);
  } finally { await A.close(); }
}

/* ---------- b: the same account is never asked about ---------- */
async function loopSame(ctx){
  const A = await openTablet(ctx, {fixtures: true});
  const {google} = A;
  try{
    finished(await syncTap(A), 'the first Sync (nothing noted yet: no question)');
    assert(JSON.stringify(await noted(A)) === JSON.stringify({id: ME.permissionId, email: ME.emailAddress}), 'noted: ' + JSON.stringify(await noted(A)));
    assert(abouts(google).length === 1, `the account was asked for ${abouts(google).length} times in one sign-in`);
    finished(await syncTap(A), 'a second Sync, same sign-in');
    assert(abouts(google).length === 1, 'asked again although it was known');
    await reload(A);
    finished(await syncTap(A), 'a Sync after signing in again with the same account');
    assert(abouts(google).length === 2, 'the new sign-in did not ask');
    /* a changed address on the same account id is the same account */
    google.account = {emailAddress: 'teacher.new@example.com', permissionId: ME.permissionId};
    await reload(A);
    finished(await syncTap(A), 'the same account with a new address');
    assert((await noted(A)).email === 'teacher.new@example.com', 'the new address is not noted');
    noPageErrors(A);
  } finally { await A.close(); }
}

/* ---------- c: another account: asked, and nothing goes until the answer ---------- */
async function loopOther(ctx){
  const A = await openTablet(ctx, {fixtures: true, device: {deviceScaleFactor: 2}});
  const {page, google, context} = A;
  try{
    finished(await syncTap(A), 'the first Sync');
    /* something to send, so that a sync that ran would show */
    await page.evaluate(async () => { const st = await import('./js/store.js'); await st.load(); const s = st.state.songs[0]; s.version = 'changed before the other account'; await st.saveSong(s); });
    const lib = await libraryOf(A), files = driveFiles(google);
    google.account = SCHOOL;
    await reload(A);
    const lastSync = await page.evaluate(() => localStorage.getItem('ss-last-sync'));

    let box = await syncToBox(A, TITLE);
    assert(box.text === QUESTION(ME.emailAddress, SCHOOL.emailAddress), 'the question: ' + box.text);
    assert(JSON.stringify(box.buttons) === JSON.stringify(BUTTONS) && box.inside, 'its buttons or focus: ' + JSON.stringify(box));
    assert((await line(A)).includes(`as ${SCHOOL.emailAddress} until`), 'the line behind the question: ' + await line(A));
    await shot(A, 'different-account-1280x800.png');
    /* from here on, not one request until a button is pressed; Cancel sends none either */
    const n = google.requests.length;
    const quiet = async what => {
      await sleep(1200);
      assert(google.requests.length === n, `${what}: ${google.requests.slice(n).map(r => r.method + ' ' + r.path).join(', ')}`);
      assert((await noted(A)).id === ME.permissionId, `${what}: the other account was noted`);
      assert(JSON.stringify(driveFiles(google)) === JSON.stringify(files), `${what}: Drive changed`);
      assert(!diff(lib, await libraryOf(A)).length, `${what}: the library changed`);
      assert(await page.evaluate(() => localStorage.getItem('ss-last-sync')) === lastSync, `${what}: ss-last-sync changed`);
    };
    await quiet('while the question is up');
    await press(A, 'Cancel'); await noBox(A);
    await quiet('after Cancel');
    /* Escape is Cancel, and the next Sync asks again (no new question to Google: the account is known) */
    await driveTap(page, 'syncnow');
    await waitFor(async () => (await topBox(A))?.title === TITLE, 'the next Sync did not ask again');
    await page.keyboard.press('Escape'); await noBox(A);
    await quiet('after Escape');

    /* Use another account, then Cancel while Google is slow: the trip really stops */
    const slow = async r => { await sleep(1500); await r.fallback().catch(() => {}); };
    await context.route('https://accounts.google.com/**', slow);
    await driveTap(page, 'syncnow');
    await waitFor(async () => (await topBox(A))?.title === TITLE, 'no question');
    await page.evaluate(() => {
      window.__stayed = true;
      const b = [...document.querySelectorAll('.modal')].at(-1); b.querySelector('[data-choose]').click();
      setTimeout(() => b.querySelector('[data-x]').click(), 300);
    });
    await sleep(3000);
    if(process.env.SS_BROWSER !== 'webkit'){
      assert(await page.evaluate(() => window.__stayed === true && !document.querySelector('.modal:not(.drivebox)')), 'Cancel after "Use another account" did not stop the trip');
      assert(!(await page.evaluate(() => localStorage.getItem('ss-google-pending'))), 'the note of the stopped trip was kept');
    }
    await context.unroute('https://accounts.google.com/**', slow);

    /* Use another account: Google's list, then back to the first one: no question, the sync runs */
    await closeBoxes(A); await reload(A);
    await syncToBox(A, TITLE);
    google.account = ME;                                   // the person picks the first account in Google's list
    const before = auths(google).length;
    await press(A, 'Use another account');
    await waitFor(async () => auths(google).length > before, '"Use another account" did not go to Google');
    const q = auths(google).at(-1).query;
    assert(q.prompt === 'select_account' && JSON.stringify(Object.keys(q).sort()) === JSON.stringify(['client_id', 'prompt', 'redirect_uri', 'response_type', 'scope', 'state']), 'the address: ' + JSON.stringify(q));
    const r1 = await report(A);
    assert(/Sent 1 song/.test(r1.text), 'the sync with the first account: ' + r1.text);
    assert((await noted(A)).id === ME.permissionId, 'noted: ' + JSON.stringify(await noted(A)));

    /* Sync with this account: it runs, is noted, and is not asked about again */
    google.account = SCHOOL;
    await closeBoxes(A); await reload(A);
    await syncToBox(A, TITLE);
    await press(A, 'Sync with this account');
    await report(A);
    assert(JSON.stringify(await noted(A)) === JSON.stringify({id: SCHOOL.permissionId, email: SCHOOL.emailAddress}), 'the chosen account is not noted: ' + JSON.stringify(await noted(A)));
    await closeBoxes(A); await reload(A);
    finished(await syncTap(A), 'the next Sync with the same account (no question)');

    /* Connect alone asks nothing; an address Google would not give is called "another Google account" */
    google.account = {permissionId: '42'};
    await closeBoxes(A); await reload(A);
    await signIn(A); await sleep(500);
    assert(!(await topBox(A)) && /^Connected to Google Drive until /.test(await line(A)), 'Connect with another account: ' + await line(A));
    await driveTap(page, 'syncnow');
    box = await waitFor(async () => { const b = await topBox(A); return b?.title === TITLE && b; }, 'no question for an account with no address');
    assert(box.text === QUESTION(SCHOOL.emailAddress, 'another Google account', "that account's"), 'no new address: ' + box.text);
    await press(A, 'Cancel'); await noBox(A);
    await note(A, {id: '41', email: ''});
    google.account = ME;
    await closeBoxes(A); await reload(A);
    box = await syncToBox(A, TITLE);
    assert(box.text === QUESTION('another Google account', ME.emailAddress), 'no old address: ' + box.text);

    /* the sign-in runs out while the question is up: sign in again, nothing noted */
    await page.clock.setFixedTime(Date.now() + 4000e3);
    const n2 = google.requests.length;
    await press(A, 'Sync with this account');
    await waitFor(async () => (await topBox(A))?.title === 'Sign in to sync', 'an ended sign-in was not said after the question');
    assert(google.requests.length === n2 && (await noted(A)).id === '41', 'something was sent or noted with an ended sign-in');
    await press(A, 'Cancel');
    noPageErrors(A);
  } finally { await A.close(); }
}

/* ---------- d: an account that cannot be read never stops a sync, and nothing Google says is run ---------- */
async function loopRubbish(ctx){
  const A = await openTablet(ctx, {fixtures: true});
  const {page, google} = A;
  const about = r => r.path === '/drive/v3/about';
  try{
    finished(await syncTap(A), 'the first Sync');
    const kept = await noted(A);
    const fresh = async () => { await closeBoxes(A); await reload(A); await page.evaluate(async () => { (await import('./js/drive.js')).tuning.pauseMs = 5; window.__pwned = 0; }); };
    const run = async what => {
      await signIn(A);                                       // the question to Google that may fail
      await page.evaluate(async () => { (await import('./js/drive.js')).tuning.pauseMs = 5; });
      finished(await syncTap(A), what);
      assert((await line(A)).startsWith('Connected to Google Drive'), `${what}: the sign-in is gone: ${await line(A)}`);
    };
    const cases = [
      ['no user in the answer', () => { google.account = null; }],
      ['no id', () => { google.account = {emailAddress: SCHOOL.emailAddress}; }],
      ['an id with markup', () => { google.account = {emailAddress: SCHOOL.emailAddress, permissionId: '<b>1</b>'}; }],
      ['an id that is a number', () => { google.account = {emailAddress: SCHOOL.emailAddress, permissionId: 5}; }],
      ['a 500', () => { google.failNext(500, {times: 99, match: about}); }],
      ['not JSON', () => { google.failNext(200, {times: 99, match: about, body: Buffer.from('<html>oops</html>')}); }],
      ['a refusal', () => { google.failNext(403, {times: 99, match: about, reason: 'insufficientFilePermissions'}); }],
    ];
    for(const [what, set] of cases){
      google.account = SCHOOL; google.faults.length = 0;
      await fresh(); set();
      await run(what);
      assert(!(await line(A)).includes('@'), `${what}: an address is shown: ${await line(A)}`);
      assert(JSON.stringify(await noted(A)) === JSON.stringify(kept), `${what}: the noted account changed: ${JSON.stringify(await noted(A))}`);
    }
    google.faults.length = 0;

    /* an address with markup is text, never markup: in the line, the box and the question */
    const bad = '<img src=x onerror="window.__pwned=1">@example.com';
    google.account = {emailAddress: bad, permissionId: '900'};
    await fresh();
    await signIn(A); await connected(A, bad);
    await driveBox(page);
    await driveTap(page, 'syncnow');
    const box = await waitFor(async () => { const b = await topBox(A); return b?.title === TITLE && b; }, 'no question');
    assert(box.text === QUESTION(ME.emailAddress, bad), 'the question: ' + box.text);
    assert(await page.evaluate(() => !document.querySelector('.modal img, #libDriveLine img') && !window.__pwned), 'the address was drawn as markup');
    await press(A, 'Cancel'); await noBox(A);
    await note(A, {id: '900', email: '<img src=x onerror="window.__pwned=1">@stored'});
    google.account = ME;
    await fresh();
    const b2 = await syncToBox(A, TITLE);
    assert(b2.text.includes('@stored') && await page.evaluate(() => !document.querySelector('.modal img') && !window.__pwned), 'a noted address was drawn as markup: ' + b2.text);
    await press(A, 'Cancel'); await noBox(A);
    await note(A, kept);

    /* addresses that are not shown at all */
    for(const [what, email] of [['a line break', 'a@b\nc'], ['a turned-around name', 'a‮@b.example'], ['too long', 'a'.repeat(320) + '@b'], ['no @', 'teacher'], ['not text', 12]]){
      google.account = {emailAddress: email, permissionId: kept.id};
      await fresh();
      await signIn(A); await sleep(600);
      assert(/^Connected to Google Drive until /.test(await line(A)), `${what}: the line is "${await line(A)}"`);
      finished(await syncTap(A), what);
      assert(JSON.stringify(await noted(A)) === JSON.stringify(kept), `${what}: noted ${JSON.stringify(await noted(A))}`);
    }

    /* an answer that never comes is not waited for for ever, and Stop ends the wait at once */
    google.account = ME;
    await fresh();
    google.latency = 4000;
    const asked = () => google.requests.filter(r => r.method === 'GET' && r.path.endsWith('/about')).length, was = asked();
    await syncToBox(A, 'Syncing');
    await waitFor(async () => asked() > was, 'the account was not asked for');      // the box opens just before the question goes out: count only once it has
    const t0 = Date.now(), n = google.requests.length;
    await press(A, 'Stop');
    const done = await waitFor(async () => { const b = await topBox(A); return b && REPORT_TITLES.test(b.title) && b; }, 'Stop did not end the wait');
    assert(/stopped/i.test(done.title) && Date.now() - t0 < 3000, `Stop while asking for the account: "${done.title}" after ${Date.now() - t0} ms`);
    google.latency = 0;
    await press(A, 'OK'); await sleep(4500);
    assert(google.requests.length === n, 'something was sent after Stop: ' + google.requests.slice(n).map(r => r.method + ' ' + r.path).join(', '));
    noPageErrors(A);
  } finally { await A.close(); }
}

/* ---------- e: the address stays on this tablet ---------- */
async function loopPrivate(ctx){
  const A = await openTablet(ctx, {fixtures: true});
  const {page, google} = A;
  let B = null;
  try{
    finished(await syncTap(A), 'the first Sync');
    assert((await noted(A))?.email === ME.emailAddress, 'the account is not noted (the test is wrong)');
    for(const f of google.files.values()){
      const hay = [f.name, JSON.stringify(f.appProperties), f.content ? f.content.toString('latin1') : ''].join('\n');
      assert(!hay.includes(ME.emailAddress) && !hay.includes(ME.permissionId) && !hay.includes('ss-google'), `the Drive file "${f.name}" holds the account`);
    }
    const bk = await backupNow(page), zip = await JSZip.loadAsync(fs.readFileSync(bk.file));
    for(const n of Object.keys(zip.files)) if(!zip.files[n].dir){
      const txt = await zip.file(n).async('string');
      assert(!txt.includes(ME.emailAddress) && !txt.includes(ME.permissionId) && !txt.includes('ss-google'), `the backup file ${n} holds the account`);
    }
    const url = await page.evaluate(() => location.href);
    assert(!url.includes('teacher'), 'the address is in the page address');
    assert(google.requests.every(r => !JSON.stringify([r.path, r.query]).includes(ME.emailAddress)), 'the address was sent to Google in an address');
    assert(!(await page.evaluate(() => localStorage.getItem('ss-problems') || '')).includes('@'), 'the address is in the problem log');
    /* a tablet that never taps Drive never asks who is signed in */
    const n = abouts(google).length;
    B = await openTablet(ctx, {name: 'B', share: A, fixtures: true});
    await B.page.click('#tSets'); await B.page.click('#tLib');
    await B.page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); dispatchEvent(new Event('online')); dispatchEvent(new Event('focus')); });
    await reload(B); await sleep(2000);
    assert(abouts(google).length === n && await noted(B) === null, 'a tablet that never tapped Drive asked who is signed in');
    noPageErrors(A); noPageErrors(B);
  } finally { await A.close(); if(B) await B.close(); }
}

/* ---------- f: a long address fits a phone ---------- */
async function loopPhone(ctx){
  const A = await openTablet(ctx, {device: PHONE});
  const {page, google} = A;
  const fits = () => page.evaluate(() => {
    const over = [];
    if(document.documentElement.scrollWidth > innerWidth) over.push('the page scrolls sideways: ' + document.documentElement.scrollWidth);
    for(const m of document.querySelectorAll('.modal .box')){
      if(m.scrollWidth > m.clientWidth + 1) over.push('a box scrolls sideways: ' + m.scrollWidth + ' > ' + m.clientWidth);
      for(const e of m.querySelectorAll('p, button, h2')){ const r = e.getBoundingClientRect(); if(r.width && (r.left < -0.5 || r.right > innerWidth + 0.5)) over.push(e.tagName + ' is off the screen'); }
    }
    return over;
  });
  try{
    google.account = LONG;
    await signIn(A); await connected(A, LONG.emailAddress);
    await driveBox(page);
    assert(await page.locator('#driveCtl [data-drivestatus]').textContent() === await line(A), 'the box and the line differ');
    let over = await fits();
    assert(!over.length, 'the Google Drive box with a long address: ' + over.join(' | '));
    await shot(A, 'drive-box-long-address-360.png');
    /* the question with two long addresses, upright and sideways: every button on screen */
    await note(A, {id: '8', email: 'old.' + LONG.emailAddress});
    await driveTap(page, 'syncnow');
    await waitFor(async () => (await topBox(A))?.title === 'Sync your tablets', 'no first-time note');
    await press(A, 'Continue');
    await waitFor(async () => (await topBox(A))?.title === TITLE, 'no question');
    for(const [w, h] of [[360, 640], [800, 360]]){
      await page.setViewportSize({width: w, height: h}); await sleep(300);
      over = await fits();
      assert(!over.length, `the question at ${w}x${h}: ${over.join(' | ')}`);
      for(const b of BUTTONS){
        const r = await page.locator('.modal').last().getByRole('button', {name: b, exact: true}).boundingBox();
        assert(r && r.y >= 0 && r.y + r.height <= h + 0.5 && r.height >= 44, `the question at ${w}x${h}: the button "${b}" is off the screen or small: ${JSON.stringify(r)}`);
      }
      await shot(A, `different-account-long-${w}x${h}.png`);
    }
    await press(A, 'Cancel');
    noPageErrors(A);
  } finally { await A.close(); }
}

export const loops = [
  {name: 'sync account a: the address is shown after Connect, in the box and the bottom line, only as long as the sign-in; asked once per sign-in', run: loopShown},
  {name: 'sync account b: a first sync notes the account without asking; the same account is never asked about, also with a new address', run: loopSame},
  {name: 'sync account c: another account is asked about and nothing is sent, noted or changed until the answer; Cancel and Escape; "Use another account" goes to Google\'s list; "Sync with this account" syncs and is remembered', run: loopOther},
  {name: 'sync account d: an account that cannot be read (missing, rubbish, 500, refused, odd addresses, slow) never stops a sync, and nothing Google says is run as markup', run: loopRubbish},
  {name: 'sync account e: the address is in no backup, no Drive file and no address; a tablet that never taps Drive never asks who is signed in', run: loopPrivate},
  {name: 'sync account f: a long address wraps at 360 px; the question fits a phone upright and sideways', run: loopPhone},
];
