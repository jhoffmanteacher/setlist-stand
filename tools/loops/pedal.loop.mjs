/*
 * The foot pedal (js/pedal.js): a pedal is a keyboard, so every key here is a real key press. Closed loops: what the box STORED
 * (localStorage ss-pedal) is fed back through a reload and a press, and the page the viewer SHOWS is read back.
 * The charts are made here with pdf-lib (text only, no music).
 */
import fs from 'node:fs';
import path from 'node:path';
import {TMP, assert, sleep, idbAll, PDFLib, annotSettled} from './harness.mjs';

const {PDFDocument, StandardFonts} = PDFLib;
async function chart(name, pages){
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.HelveticaBold);
  for(let i = 1; i <= pages; i++) doc.addPage([612, 792]).drawText(`${name} page ${i}`, {x: 60, y: 700, size: 36, font});
  const f = path.join(TMP, `pd-${name}.pdf`);
  fs.writeFileSync(f, await doc.save());
  return f;
}
const noErrors = s => assert(s.errors.length === 0, 'page errors: ' + s.errors.join(' | '));
async function waitFor(fn, what, ms = 8000){
  const end = Date.now() + ms;
  while(Date.now() < end){ if(await fn()) return; await sleep(80); }
  throw new Error(typeof what === 'function' ? await what() : what);
}
const sub = page => page.locator('#vSub').textContent();
const pageNo = async page => +((/Page (\d+)/.exec(await sub(page)) || [])[1] || 0);
const modals = page => page.locator('.modal').count();
const stored = page => page.evaluate(() => localStorage.getItem('ss-pedal'));
const says = page => page.locator('#pedalSays').textContent();
const ask = page => page.locator('.pedalbox .pedalask').textContent();
const at = (page, n, what) => waitFor(async () => await pageNo(page) === n, async () => `${what}: want page ${n}, shows "${await sub(page)}"`);
/* a key that must do nothing: give a wrong turn time to happen */
async function stays(page, n, what){ await sleep(400); assert(await pageNo(page) === n, `${what}: the page went to ${await pageNo(page)} (${n} expected)`); }
async function press(page, key, n, what = key){ await page.keyboard.press(key); await at(page, n, what); }

async function toLibrary(page){
  if(await page.locator('#viewer.on').count()) await page.click('#vBack');
  await page.click('#tLib');
  await page.waitForSelector('#libList');
}
/* imports one chart, opens it one page at a time; returns its song id */
async function open(page, pages, name = 'Long'){
  await toLibrary(page);
  if(!(await page.locator('#libList [data-open]').count())){
    await page.setInputFiles('#file', [await chart(name, pages)]);
    await page.waitForSelector('#libList [data-open]', {timeout: 20000});
  }
  const id = await page.locator('#libList [data-open]').first().getAttribute('data-open');
  await page.click(`#libList [data-open="${id}"]`);
  await page.waitForSelector('#stage .sheet');
  await oneUp(page);
  await at(page, 1, 'opening the chart');
  return id;
}
async function oneUp(page){
  await page.evaluate(() => document.querySelector('#viewer').classList.remove('hide'));
  if(await page.getAttribute('#v2up', 'aria-pressed') !== 'true') return;
  if(await page.locator('#v2up').isVisible()) await page.click('#v2up');
  else await page.evaluate(() => document.querySelector('#v2up').click());
}
async function openBox(page){
  if(await page.locator('#vPedal').isVisible()) await page.click('#vPedal');
  else { await page.click('#vMore'); await page.click('.modal.menubox [data-item="#vPedal"]'); }
  await page.waitForSelector('.modal.pedalbox');
}
const closeBox = async page => { await page.click('.pedalbox [data-x]'); await waitFor(async () => !(await modals(page)), 'the box did not close'); };
/* teach through the box: prev null = "I have only one pedal" */
async function teach(page, next, prev){
  await openBox(page);
  await page.click('.pedalbox [data-setup]');
  await page.keyboard.press(next);
  if(prev === null) await page.click('.pedalbox [data-one]'); else await page.keyboard.press(prev);
  assert((await says(page)).startsWith('Saved.'), 'set up did not say Saved: ' + await says(page));
  await closeBox(page);
}
async function tabTo(page, sel){
  for(let i = 0; i < 30; i++){
    await page.keyboard.press('Tab');
    if(await page.evaluate(sel => !!document.activeElement?.matches(sel), sel)) return;
  }
  throw new Error('Tab never reached ' + sel);
}
/* the box (heading, buttons) is inside the window */
async function fits(page, w, h, what){
  const r = await page.evaluate(() => { const m = document.querySelector('.modal .box'), b = e => e.getBoundingClientRect(), o = b(m);
    return {box: [o.left, o.top, o.right, o.bottom], parts: [m.querySelector('h2'), ...m.querySelectorAll('.btns button')].map(e => { const x = b(e); return [x.left, x.top, x.right, x.bottom]; })}; });
  for(const [l, t, rr, bb] of [r.box, ...r.parts]) assert(l >= -.5 && t >= -.5 && rr <= w + .5 && bb <= h + .5, `${what}: does not fit ${w}x${h}: ${JSON.stringify(r)}`);
}

export const loops = [

{name: 'pedal 1: every usual key turns, Enter too; Enter and Space turn with the focus left on Tools after its menu; Enter on a Tabbed-to button presses it', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await s.goto();
    await open(page, 10);
    let n = 1;
    for(const key of ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter']) await press(page, key, ++n);
    for(const key of ['ArrowLeft', 'ArrowUp', 'PageUp']) await press(page, key, --n);
    await page.keyboard.press('Control+ArrowRight'); await page.keyboard.press('F8');
    await stays(page, n, 'Ctrl+Right or an unknown key');
    /* an iPad leaves the focus in the Library's search box when a song is tapped: the pedal must turn all the same */
    await page.evaluate(() => { const i = document.createElement('input'); i.id = 'tmpq'; document.body.append(i); i.focus(); });
    assert(await page.evaluate(() => document.activeElement?.id) === 'tmpq', 'setup: the focus is not in the text box');
    await press(page, 'ArrowRight', ++n, 'a pedal with the focus left in a text box');
    await page.evaluate(() => document.querySelector('#tmpq').remove());
    await page.setViewportSize({width: 900, height: 800}); await sleep(500);
    for(const key of ['Enter', ' ']){
      await page.click('#vMore'); await page.waitForSelector('.modal.menubox');
      await page.click('.modal.menubox [data-x]');
      await waitFor(async () => !(await modals(page)), 'the Tools menu did not close');
      assert(await page.evaluate(() => document.activeElement?.id) === 'vMore', 'setup: the focus is not back on Tools');
      await press(page, key, ++n, `${JSON.stringify(key)} with the focus on Tools after a tap`);
      await sleep(300);
      assert(!(await modals(page)), `${JSON.stringify(key)} reopened Tools`);
    }
    /* the menu's last item is the pedal box */
    await page.click('#vMore');
    const last = await page.locator('.modal.menubox [data-item]').last().textContent();
    assert(last.includes('Foot pedal') && last.includes('Test it or set it up'), 'the last Tools item is not Foot pedal: ' + last);
    await page.click('.modal.menubox [data-item="#vPedal"]');
    await page.waitForSelector('.modal.pedalbox');
    await closeBox(page);
    await press(page, 'Enter', ++n, 'Enter after the pedal box');
    /* a keyboard user */
    await tabTo(page, '#vMore');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.modal.menubox');
    await stays(page, n, 'Enter on the Tabbed-to Tools button');
    await page.keyboard.press('Escape');
    await page.setViewportSize({width: 1280, height: 800}); await sleep(500);
    await tabTo(page, '#vPedal');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.modal.pedalbox');
    await stays(page, n, 'Enter on the Tabbed-to Foot pedal button');
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'pedal 2: teach Space = back and Enter = next; the box turns no page; the same pedal twice is refused; it survives a reload; the usual keys come back; Cancel saves nothing; swapped arrows', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await s.goto();
    await open(page, 6);
    await press(page, 'ArrowRight', 2);
    await openBox(page);
    assert(await ask(page) === 'Press a pedal to test it.' && !(await page.locator('.pedalbox [data-usual]').count()), 'the box did not open ready to try: ' + await ask(page));
    for(const [key, want] of [['ArrowRight', 'Next page ›'], ['PageUp', '‹ Previous page'], ['F8', 'That pedal is not set up yet. Tap Set up.'], [' ', 'Next page ›']]){
      await page.keyboard.press(key);
      assert(await says(page) === want, `trying ${JSON.stringify(key)}: "${await says(page)}", want "${want}"`);
    }
    await stays(page, 2, 'keys pressed in the box');
    await page.click('.pedalbox [data-setup]');
    assert(await ask(page) === 'Press the pedal for the NEXT page.', 'step 1: ' + await ask(page));
    /* held down: one press */
    await page.keyboard.down('Enter'); await page.keyboard.down('Enter'); await page.keyboard.up('Enter');
    assert(await ask(page) === 'Now press the pedal for the PREVIOUS page.' && await says(page) === '', 'a held pedal counted twice: ' + await ask(page) + ' / ' + await says(page));
    await page.keyboard.press('Enter');
    assert(await says(page) === 'That was the same pedal. Press the other one.' && await stored(page) === null, 'the same pedal twice: ' + await says(page));
    await page.keyboard.press(' ');
    assert(await says(page) === 'Saved. Press each pedal to test it.', 'after step 2: ' + await says(page));
    assert(await stored(page) === JSON.stringify({next: 'Enter', prev: ' '}), 'stored: ' + await stored(page));
    await page.keyboard.press(' ');
    assert(await says(page) === '‹ Previous page', 'Space after teaching: ' + await says(page));
    await stays(page, 2, 'keys pressed during set up');
    await closeBox(page);
    await press(page, 'Enter', 3); await press(page, ' ', 2, 'taught Space'); await press(page, 'ArrowRight', 3, 'a usual key');
    await page.reload(); await page.waitForSelector('#view');
    if(!(await page.locator('#viewer.on').count())) await open(page, 6);
    await oneUp(page);
    let n = await pageNo(page);
    await press(page, 'Enter', ++n, 'Enter after a reload'); await press(page, ' ', --n, 'taught Space after a reload');
    await openBox(page);
    await page.click('.pedalbox [data-usual]');
    assert(await stored(page) === null && !(await page.locator('.pedalbox [data-usual]').count()) && (await says(page)).includes('usual keys'), 'the usual keys did not come back: ' + await stored(page));
    await closeBox(page);
    await press(page, ' ', ++n, 'Space with the usual keys');
    /* Cancel and Escape part-way through */
    for(const how of ['cancel', 'escape']){
      await openBox(page);
      await page.click('.pedalbox [data-setup]');
      await page.keyboard.press('F8');
      if(how === 'cancel') await page.click('.pedalbox [data-x]'); else await page.keyboard.press('Escape');
      await waitFor(async () => !(await modals(page)), how + ' did not close the box');
      assert(await stored(page) === null, how + ' part-way through saved something: ' + await stored(page));
    }
    await press(page, ' ', ++n, 'Space after Cancel');
    await teach(page, 'ArrowLeft', 'ArrowRight');          // the two pedals the wrong way round
    await press(page, 'ArrowRight', --n, 'swapped'); await press(page, 'ArrowLeft', ++n, 'swapped');
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'pedal 3: one pedal; odd and nameless keys can be taught; garbage in storage is ignored; a held taught key turns once; no turn under a held stroke; the note box takes Space and Enter', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await s.goto();
    const id = await open(page, 6);
    await teach(page, 'F8', null);
    assert(await stored(page) === JSON.stringify({next: 'F8', prev: null}), 'one pedal stored: ' + await stored(page));
    await press(page, 'F8', 2); await press(page, 'ArrowLeft', 1);
    await page.keyboard.down('F8'); for(let i = 0; i < 4; i++) await page.keyboard.down('F8'); await page.keyboard.up('F8');
    await at(page, 2, 'a held F8'); await stays(page, 2, 'a held F8');
    const nameless = () => page.evaluate(() => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', {key: 'Unidentified', code: 'BracketRight', bubbles: true, cancelable: true})));
    await openBox(page);
    await page.click('.pedalbox [data-setup]'); await nameless(); await page.click('.pedalbox [data-one]');
    assert(await stored(page) === JSON.stringify({next: 'BracketRight', prev: null}), 'a key with no name stored: ' + await stored(page));
    await closeBox(page);
    await nameless(); await at(page, 3, 'the nameless key');
    for(const bad of ['garbage{', '{"next":5,"prev":null}', '{"next":"a","prev":"a"}', '{"next":"Escape","prev":null}', 'null']){
      await page.evaluate(v => localStorage.setItem('ss-pedal', v), bad);
      await page.reload(); await page.waitForSelector('#view');
      if(!(await page.locator('#viewer.on').count())) await open(page, 6);
      await oneUp(page);
      const n = await pageNo(page);
      await press(page, ' ', n + 1, 'Space with ' + bad + ' stored');
      await press(page, 'ArrowLeft', n, 'Left with ' + bad + ' stored');
      await openBox(page);
      assert(!(await page.locator('.pedalbox [data-usual]').count()), bad + ' was taken for a taught pedal');
      await closeBox(page);
    }
    await teach(page, 'Enter', ' ');
    let n = await pageNo(page);
    await page.click('#vAnn'); await annotSettled(page);
    await page.click('#tools [data-tool=pen][data-color="#d62828"]');
    const b = await page.locator('#stage .sheet').boundingBox();
    await page.mouse.move(b.x + b.width * .5, b.y + b.height * .3); await page.mouse.down(); await page.mouse.move(b.x + b.width * .5, b.y + b.height * .5, {steps: 8});
    await page.keyboard.press('Enter');
    await stays(page, n, 'a taught key under a held stroke');
    await page.mouse.up();
    await page.click('#tools [data-tool=text]');
    await page.mouse.click(b.x + b.width * .3, b.y + b.height * .6);
    await page.waitForSelector('.modal textarea');
    await page.keyboard.type('a b'); await page.keyboard.press('Enter'); await page.keyboard.type('c');
    assert(await page.inputValue('.modal textarea') === 'a b\nc', 'the note box lost Space or Enter: ' + JSON.stringify(await page.inputValue('.modal textarea')));
    await stays(page, n, 'typing a note');
    await page.click('.modal [data-x]');
    assert((await idbAll(page, 'ink'))[id + ':' + n], 'setup: the stroke was not saved');
    noErrors(s);
  } finally { await s.close(); }
}},

{name: 'pedal 4: the box fits a phone both ways and closes by Escape and Back with the song open; the jump list and the song title with a pedal and with a keyboard; the bar has no overlap', async run(ctx){
  const s = await ctx.session(), page = s.page;
  try{
    await s.goto();
    await toLibrary(page);
    await page.setInputFiles('#file', [await chart('One', 3), await chart('Two', 3)]);
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 2, null, {timeout: 20000});
    const ids = await page.locator('#libList [data-open]').evaluateAll(a => a.map(e => e.dataset.open));
    await page.evaluate(ids => new Promise((res, rej) => {
      const r = indexedDB.open('setlist-stand'), now = Date.now();
      r.onsuccess = () => { const d = r.result, tx = d.transaction('sets', 'readwrite');
        tx.objectStore('sets').put({id: 'pd4', name: 'Pedal', colls: [], created: now, updated: now, items: ids.map(id => ({type: 'song', id}))}, 'pd4');
        tx.oncomplete = () => { d.close(); res(); }; tx.onerror = () => rej(tx.error); };
    }), ids);
    await page.reload(); await page.waitForSelector('#view');
    await page.click('#tSets'); await page.click('#view [data-play="pd4"]');
    await page.waitForSelector('#stage .sheet');
    await oneUp(page);
    await at(page, 1, 'the set did not start');
    for(const w of [1280, 1024]){
      await page.setViewportSize({width: w, height: 800}); await sleep(500);
      const bar = await page.evaluate(() => ({h: document.querySelector('#vtop').getBoundingClientRect().height,
        b: [...document.querySelectorAll('#vtop button, #vtop .ttl')].filter(e => e.getClientRects().length).map(e => { const r = e.getBoundingClientRect(); return [e.id || 'title', r.left, r.right, r.width, r.height]; })}));
      assert(bar.b.some(x => x[0] === 'vPedal' && x[3] >= 43.5 && x[4] >= 43.5), `at ${w} the Foot pedal button is not on the bar at 44 px: ` + JSON.stringify(bar));
      assert(bar.h <= 52, `at ${w} the bar is more than one row: ${bar.h}`);
      const xs = bar.b.sort((a, b) => a[1] - b[1]);
      for(let i = 0; i < xs.length; i++) assert(xs[i][2] <= w + .5 && (!i || xs[i][1] >= xs[i - 1][2] - .5), `at ${w} the bar's controls overlap or leave the screen: ` + JSON.stringify(xs));
    }
    for(const [w, h] of [[360, 640], [800, 360]]){
      await page.setViewportSize({width: w, height: h}); await sleep(500);
      assert(!(await page.locator('#vPedal').isVisible()), `at ${w} the button should be in Tools`);
      await openBox(page);
      await fits(page, w, h, 'trying');
      await page.click('.pedalbox [data-setup]'); await page.keyboard.press('F8');
      await fits(page, w, h, 'step 2');
      await page.keyboard.press('Escape');
      await waitFor(async () => !(await modals(page)) && await page.locator('#viewer.on').count(), 'Escape did not close only the box');
      await openBox(page);
      await sleep(300);
      await page.goBack();
      await waitFor(async () => !(await modals(page)) && await page.locator('#viewer.on').count(), 'Back did not close only the box');
    }
    await page.setViewportSize({width: 1280, height: 800}); await sleep(500);
    await teach(page, 'Enter', ' ');
    /* the list opened by a stray tap: the pedal closes it and turns */
    await page.click('#vtop .ttl'); await page.waitForSelector('.modal .jump');
    await press(page, 'Enter', 2, 'a taught Enter on the jump list');
    assert(!(await modals(page)), 'the jump list stayed');
    /* the focus on the title without Tab: the pedal turns, the list does not open */
    await page.click('#vSub');
    await page.focus('#vtop .ttl');
    await press(page, 'Enter', 3, 'Enter with the focus on the title'); await press(page, ' ', 2, 'Space with the focus on the title');
    assert(!(await modals(page)), 'a pedal opened the jump list from the title');
    /* a keyboard user chooses the second song */
    await tabTo(page, '#vtop .ttl');
    await page.keyboard.press('Enter'); await page.waitForSelector('.modal .jump');
    await tabTo(page, '.jump [data-qi="1"]');
    await page.keyboard.press('Enter');
    await waitFor(async () => !(await modals(page)) && (await sub(page)).startsWith('Song 2 of 2') && await pageNo(page) === 1, async () => 'choosing a song with the keyboard: ' + await sub(page));
    noErrors(s);
  } finally { await s.close(); }
}},
];
