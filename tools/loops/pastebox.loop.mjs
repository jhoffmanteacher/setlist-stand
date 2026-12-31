/*
 * The Paste chords box itself (js/pasteimport.js; pastechords.loop.mjs has the chart it makes).
 *
 * What is closed here:
 * - the Song and Artist taken from a "Song - Artist" first line: a table written BY HAND in Node, then through the screen,
 *   with the PDF that was STORED read back with pdf.js (the name once; twice when the fields say something else);
 * - "Throw away this chart?": what asks and what closes at once, that Keep editing loses nothing and Throw away writes
 *   nothing (the transactions are counted), and a real double tap on Keep editing at phone size presses nothing under it;
 * - the browser's own question before a reload (beforeunload): with changed text only, never unchanged or after Add;
 * - the back gesture with the box open (page.goBack(), history.length and history.state), from a tap, over a dialog, after
 *   a reload, from the song menu, and for a box that opened without a tap (text shared to ChartShark). The box counts two
 *   entries: Back asks on the second and nothing is pushed until the next tap, so two backs in a row keep the box.
 *   page.goBack() never skips an entry the way Chrome's own Back button does, so a skip is played with history.go(-2);
 * - the two columns on a wide window and the one column elsewhere, and the pages drawn again when the width changes.
 */
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {assert, sleep, snapshot, diff, throwAway, openAppMenu, PDFDocument, ROOT, WEBKIT} from './harness.mjs';
import {songAct} from './songrow.mjs';
import {TX_PROBE, writes, songs, storedText, openBox, share} from './pastechords.loop.mjs';

const C = await import(pathToFileURL(path.join(ROOT, 'js', 'chordtext.js')).href);

/* ---------- the first line, by hand ---------- */
const LS = ['Lantern Song', 'Kettle Hill'];
const FILLS = [
  ['Lantern Song - Kettle Hill', ...LS], ['Lantern Song – Kettle Hill\nG D', ...LS], ['Lantern Song — Kettle Hill', ...LS],
  ['   Lantern Song    -    Kettle Hill   ', ...LS], ['\n\nLantern Song - Kettle Hill\nG D', ...LS], ['Capo 2\nLantern Song - Kettle Hill', ...LS],
  ['{soc}\nNo capo\nKey: Em\nTuning: E A D G B E\nTempo 96\nLantern Song - Kettle Hill', ...LS],
  ['Jean-Luc - Rock-n-Roll Band', 'Jean-Luc', 'Rock-n-Roll Band'], ['Key Largo - Bertie Higgins', 'Key Largo', 'Bertie Higgins'],
  ['Bridge Over Troubled Water - Simon & Garfunkel', 'Bridge Over Troubled Water', 'Simon & Garfunkel'],
  ['Break On Through - The Doors', 'Break On Through', 'The Doors'], ['Intro to Rain - Mara Lane', 'Intro to Rain', 'Mara Lane'],
  ['Tuning Out - Sam Reed', 'Tuning Out', 'Sam Reed'], ['Tempo of Love - Sam Reed', 'Tempo of Love', 'Sam Reed'],
  ['Song for Mara - Sam Reed', 'Song for Mara', 'Sam Reed'], ['Time After Midnight - Sam Reed', 'Time After Midnight', 'Sam Reed'],
  ['Title Fight - Sam Reed', 'Title Fight', 'Sam Reed'], ['Time - Kettle Hill', 'Time', 'Kettle Hill'], ['Level - The Lanterns', 'Level', 'The Lanterns'],
];
const NOT = ['G - D', 'e|--0--2 - 3------', 'Chorus:', '[Chorus - all]', 'Lyrics at www.example.com - free', 'Chords - ultimate-guitar.com',
  'x'.repeat(121) + ' - Kettle Hill', 'Lantern Song - Kettle Hill - Live', '- Kettle Hill', 'Lantern Song -', '*** - Kettle Hill', 'Lantern Song - G D',
  'Intro - G D', 'Verse 1 - quietly', 'Chorus - all', 'Chorus x2 - softly', 'Capo 2 - G shapes', 'No capo - open chords', 'Key: Em - slow', 'Key - G',
  'Key of G - slow', 'Tuning - Drop D', 'Standard tuning - EADGBE', 'Tempo 96 - swing', 'BPM: 96 - swing', 'Lantern Song-Kettle Hill',
  'Today is gonna be the day', 'Today is gonna be the day\nLantern Song - Kettle Hill', '[G]Walking [D]home - late', 'G              D\nLantern Song - Kettle Hill', '',
  /* a left side that is only a field's label, and more ways to write a note or a section */
  'Song - Wagon Wheel', 'Title - Wagon Wheel', 'Artist: - Kettle Hill', 'Band - Kettle Hill', 'By - Sam Reed', 'Strumming - slow', 'Strumming Pattern: - D DU',
  'Time - 4/4', 'Time signature - 3/4', 'Difficulty - easy', 'Level - 2', 'Tabbed by - Sam Reed', 'Transcribed by: - Sam Reed', 'Words by - Sam Reed',
  'Music by - Sam Reed', 'Written by - Sam Reed', 'Key of C major - slow', 'Key of A minor - slow', 'Capo II - G shapes', 'Tuned down - half step',
  'Pre Chorus - quietly', 'Verse one - quietly', 'Level - beginner'];

function tableLoop(){
  const bad = [];
  let fills = 0, nots = 0;
  for(const [t, song, artist] of FILLS){
    const got = C.nameFromFirstLine(t);
    if(got && got.song === song && got.artist === artist && C.readChart(t).rows.some(r => r.kind === 'words' && r.text === got.line)) fills++;
    else bad.push(`fill ${JSON.stringify(t)} -> ${JSON.stringify(got)}`);
  }
  for(const t of NOT){ const got = C.nameFromFirstLine(t); if(got === null) nots++; else bad.push(`no name ${JSON.stringify(t)} -> ${JSON.stringify(got)}`); }
  /* a very long odd line is given up on at once, not read for seconds */
  const t0 = Date.now(), slow = ['Key' + ' '.repeat(4000) + 'x - y', '{a:' + ' '.repeat(4000) + 'b - c'].filter(t => C.nameFromFirstLine(t));
  if(slow.length || Date.now() - t0 > 500) bad.push(`a very long line: ${slow.length} read as names, ${Date.now() - t0} ms`);
  console.log(`  first line: ${fills} of ${FILLS.length} fill, ${nots} of ${NOT.length} do not`);
  assert(!bad.length && FILLS.length >= 8 && NOT.length >= 14, bad.length + ' wrong:\n  ' + bad.join('\n  '));
}

/* ---------- shared steps ---------- */
const box = page => page.evaluate(() => {
  const q = s => document.querySelector('.pastebox ' + s);
  return {text: q('[data-text]').value, song: q('[data-k=song]').value, artist: q('[data-k=artist]').value, version: q('[data-k=version]').value,
    key: q('[data-key]').textContent, capo: q('[data-capo]').value, size: q('[data-size]').value,
    swaps: [...document.querySelectorAll('.pastebox [data-chordgrid] input')].map(i => i.dataset.name + '=' + i.value), top: q('[data-text]').scrollTop};
});
const drawn = page => page.waitForFunction(() => document.querySelectorAll('.pastebox [data-prev] canvas').length > 0, null, {timeout: 10000});
/* the debounce, then the pages of what is in the box now */
const settle = async page => { await sleep(600); await drawn(page); };
const type = async (page, sel, v) => { await page.locator('.pastebox ' + sel).fill(v); };
const paste = async (page, text) => { await type(page, '[data-text]', text); await settle(page); };
const names = async page => { const b = await box(page); return [b.song, b.artist]; };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const gone = page => page.locator('.modal').waitFor({state: 'detached', timeout: 15000});
const add = async page => { await page.click('.pastebox [data-ok]'); await gone(page); };
const byName = async (page, song) => { const s = (await songs(page)).filter(x => x.song === song && !x.archived); assert(s.length === 1, `${s.length} songs named ${song}`); return s[0]; };
/* Cancel closes with no question */
async function closesAtOnce(page, what){
  await page.click('.pastebox [data-x]');
  await sleep(150);
  assert(!(await page.locator('.modal').count()), `${what}: Cancel did not close the box at once`);
}
const fromMenu = async (page, act, id) => { await sleep(500); await page.click('#tLib'); await songAct(page, act, id); await page.locator('.modal.pastebox').waitFor({timeout: 10000}); await drawn(page); };

/* ---------- Song and Artist from the first line, through the screen ---------- */
const LANTERN = 'Lantern Song - Kettle Hill\n\n[Verse]\nG       D\nWalking home tonight';
async function namesLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    if(!WEBKIT) await s.context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await s.goto();

    /* the line fills the fields, stays in the box, and is on the stored page once */
    await openBox(page);
    await paste(page, LANTERN);
    assert(eq(await names(page), LS), 'the first line did not fill Song and Artist: ' + JSON.stringify(await names(page)));
    assert((await box(page)).text === LANTERN, 'the line was taken out of the box');
    await add(page);
    let lines = await storedText(page, (await byName(page, 'Lantern Song')).id);
    assert(lines.filter(l => l.includes('Lantern Song')).length === 1 && lines.filter(l => l.includes('Kettle Hill')).length === 1,
      'the stored chart does not hold the name once:\n' + lines.join('\n'));
    assert(lines.includes('[Verse]') && lines.includes('Walking home tonight'), 'the stored chart lost the song:\n' + lines.join('\n'));

    /* a changed Artist: the line prints again (a Tuning line above it prints either way) */
    await openBox(page);
    await paste(page, 'Tuning: Drop D\n' + LANTERN.replace('Lantern', 'Harbor'));
    await type(page, '[data-k=artist]', 'Someone Else'); await settle(page);
    await add(page);
    lines = await storedText(page, (await byName(page, 'Harbor Song')).id);
    assert(lines.includes('Harbor Song - Kettle Hill') && lines.includes('Someone Else') && lines.includes('Tuning: Drop D'),
      'with the Artist changed the first line is not printed:\n' + lines.join('\n'));

    /* a name line and nothing else: it is printed, never an empty page */
    await openBox(page);
    await paste(page, 'Only Line - Nobody');
    await add(page);
    lines = await storedText(page, (await byName(page, 'Only Line')).id);
    assert(lines.includes('Only Line - Nobody'), 'a chart of one name line prints nothing:\n' + lines.join('\n'));

    /* fields the rule filled follow the line while it is edited, stay when it is deleted, and stay empty once cleared by hand */
    await openBox(page);
    await paste(page, LANTERN);
    await paste(page, LANTERN.replace('Kettle Hill', 'Kettle Hills'));
    assert(eq(await names(page), ['Lantern Song', 'Kettle Hills']), 'the fields did not follow the line: ' + JSON.stringify(await names(page)));
    await paste(page, '[Verse]\nG D\nWalking home');
    assert(eq(await names(page), ['Lantern Song', 'Kettle Hills']), 'deleting the line cleared the names: ' + JSON.stringify(await names(page)));
    await paste(page, LANTERN);
    await type(page, '[data-k=song]', ''); await type(page, '[data-k=artist]', ''); await settle(page);
    await paste(page, LANTERN + '\nmore words');
    assert(eq(await names(page), ['', '']), 'names cleared by hand were filled again: ' + JSON.stringify(await names(page)));
    await throwAway(page);

    /* names typed by hand survive a new paste; a {title} wins over the line */
    await openBox(page);
    await type(page, '[data-k=song]', 'My Own'); await type(page, '[data-k=artist]', 'Me');
    await paste(page, LANTERN);
    assert(eq(await names(page), ['My Own', 'Me']), 'hand-typed names were written over: ' + JSON.stringify(await names(page)));
    await throwAway(page);
    await openBox(page);
    await paste(page, LANTERN);
    await paste(page, '{title: Real Title}\n{artist: Real Band}\n' + LANTERN);
    assert(eq(await names(page), ['Real Title', 'Real Band']), '{title} did not win: ' + JSON.stringify(await names(page)));
    await throwAway(page);

    /* the Paste button: the old name goes with the old song */
    if(!WEBKIT){
      const clip = async t => { await page.evaluate(t => navigator.clipboard.writeText(t), t); await page.click('.pastebox [data-clip]'); await settle(page); };
      await openBox(page);
      await clip(LANTERN);
      assert(eq(await names(page), LS), 'the Paste button did not fill the names: ' + JSON.stringify(await names(page)));
      await clip('[Verse]\nG D\nAnother song with no name line');
      assert(eq(await names(page), ['', '']), 'an old name stuck to a new song: ' + JSON.stringify(await names(page)));
      await clip(LANTERN.replace('Lantern', 'Paper'));
      assert(eq(await names(page), ['Paper Song', 'Kettle Hill']), 'the next name line did not fill: ' + JSON.stringify(await names(page)));
      await type(page, '[data-k=artist]', 'Typed');
      await clip(LANTERN);
      assert(eq(await names(page), ['Paper Song', 'Typed']), 'a paste wrote over names touched by hand: ' + JSON.stringify(await names(page)));
      await throwAway(page);

      /* names a {title} or {artist} line filled in go with the old song too; a hand-typed one stays */
      await openBox(page);
      await clip('{title: Old Title}\n{artist: Old Band}\nG D\nwords');
      assert(eq(await names(page), ['Old Title', 'Old Band']), '{title} did not fill the names: ' + JSON.stringify(await names(page)));
      await clip('[Verse]\nG D\nAnother song with no name line');
      assert(eq(await names(page), ['', '']), "a {title}'s name stuck to a new song: " + JSON.stringify(await names(page)));
      await clip('{title: Old Title - Old Band}\nG D\nwords');
      await clip(LANTERN);
      assert(eq(await names(page), LS), 'after a {title} the next name line did not fill: ' + JSON.stringify(await names(page)));
      await clip('{title: Old Title}\n{artist: Old Band}\nG D\nwords');
      await type(page, '[data-k=artist]', 'Typed');
      await clip('[Verse]\nG D\nAnother song with no name line');
      assert(eq(await names(page), ['', 'Typed']), 'the Paste button took a hand-typed name, or left a {title}: ' + JSON.stringify(await names(page)));
      await throwAway(page);
    }

    /* Capo/Transpose and Reformat keep the song's own names and print a line that looks like a name */
    await openBox(page);
    await type(page, '[data-k=song]', 'Real Name'); await type(page, '[data-k=artist]', 'Real Artist');
    await paste(page, 'Other Line - Person\nG       D\nWalking home tonight');
    await add(page);
    const src = await byName(page, 'Real Name');
    await fromMenu(page, 'capo', src.id);
    assert(eq(await names(page), ['Real Name', 'Real Artist']), 'Capo/Transpose took names from the first line: ' + JSON.stringify(await names(page)));
    assert(/^Key: G\s+Other Line - Person/.test((await box(page)).text), 'the line is not the first of the song read back: ' + (await box(page)).text);
    await type(page, '[data-k=song]', 'Other Line'); await type(page, '[data-k=artist]', 'Person');
    await page.locator('.pastebox [data-capo]').selectOption('2'); await settle(page);
    await add(page);
    lines = await storedText(page, (await byName(page, 'Other Line')).id);
    assert(lines.includes('Other Line - Person'), 'Capo/Transpose left the first line off:\n' + lines.join('\n'));
    await fromMenu(page, 'reformat', src.id);
    await paste(page, 'Real Name - Real Artist\n' + (await box(page)).text);
    await add(page);
    const after = await byName(page, 'Real Name');
    assert(after.artist === 'Real Artist', 'Reformat changed the names: ' + JSON.stringify(after));
    lines = await storedText(page, after.id);
    assert(lines.includes('Real Name - Real Artist') && lines.includes('Other Line - Person'), 'Reformat left a line off:\n' + lines.join('\n'));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- "Throw away this chart?" ---------- */
const LONG = 'G   C   D\n' + Array.from({length: 30}, (_, i) => `Cmaj7       F\nLine number ${i} of the song`).join('\n');
async function askLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await page.addInitScript(TX_PROBE);
    if(!WEBKIT) await s.context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await s.goto();
    const asked = () => page.locator('.modal.throwask').count();
    const start = await snapshot(page);

    await openBox(page);
    await paste(page, LONG);
    await type(page, '[data-k=song]', 'Long One'); await type(page, '[data-k=artist]', 'Band'); await type(page, '[data-k=version]', 'v2');
    await page.click('.pastebox [data-up]');
    await page.locator('.pastebox [data-capo]').selectOption('3');
    await page.locator('.pastebox [data-size]').selectOption({index: 2});
    await settle(page);
    await page.click('.pastebox [data-chords] summary');
    await page.locator('.pastebox [data-chordgrid] input').first().fill('C');
    await settle(page);
    await page.evaluate(() => { const t = document.querySelector('.pastebox [data-text]'); t.focus(); t.scrollTop = 120; window.__tx.length = 0; });
    const was = await box(page);
    assert(was.top === 120 && was.swaps[0].endsWith('=C') && was.capo === '3', 'the settings were not set up: ' + JSON.stringify(was));

    for(const how of ['cancel', 'escape', 'back']){
      for(const keep of ['button', 'escape', 'back']){
        if(how === 'cancel') await page.click('.pastebox [data-x]'); else if(how === 'escape') await page.keyboard.press('Escape'); else await page.goBack();
        await page.locator('.modal.throwask').waitFor({timeout: 5000});
        assert(await asked() === 1, `${how}: the question is there ${await asked()} times`);
        const words = await page.locator('.throwask h2, .throwask p, .throwask button').allTextContents();
        assert(eq(words, ['Throw away this chart?', 'The text in the box will be lost.', 'Keep editing', 'Throw away']), 'the question reads ' + JSON.stringify(words));
        await page.evaluate(() => document.querySelector('.pastebox [data-x]').click());
        assert(await asked() === 1, 'the question opened twice');
        if(keep === 'button') await page.click('.throwask [data-x]'); else if(keep === 'escape') await page.keyboard.press('Escape'); else await page.goBack();
        await page.locator('.modal.throwask').waitFor({state: 'detached', timeout: 5000});
        await sleep(450);                                       // a tap in the box just after the answer is not a press
        const now = await box(page);
        assert(eq(now, was), `${how} then Keep editing (${keep}) changed the box:\n${JSON.stringify(was)}\n${JSON.stringify(now)}`);
        assert(await page.evaluate(() => !!document.activeElement.closest('.pastebox')), `${how}, ${keep}: focus did not come back into the box`);
      }
    }
    await throwAway(page);
    assert(!(await writes(page)).length && !diff(start, await snapshot(page)).length, 'Throw away wrote something');

    /* what never asks */
    await openBox(page); await closesAtOnce(page, 'an empty box');
    await openBox(page); await paste(page, 'G D\nwords'); await type(page, '[data-text]', '  \n '); await closesAtOnce(page, 'emptied text');
    await openBox(page);
    await type(page, '[data-k=song]', 'Name'); await page.click('.pastebox [data-up]'); await page.locator('.pastebox [data-capo]').selectOption('2');
    await page.locator('.pastebox [data-size]').selectOption({index: 1}); await closesAtOnce(page, 'only names and settings changed');

    /* the Paste button's text asks */
    if(!WEBKIT){
      await openBox(page);
      await page.evaluate(() => navigator.clipboard.writeText('G D\nfrom the clipboard'));
      await page.click('.pastebox [data-clip]'); await settle(page);
      await throwAway(page);
    }

    /* a double tap on Cancel throws nothing away: the second press lands on the question that has just opened */
    await openBox(page);
    await paste(page, 'G D\nkeep these words');
    await page.evaluate(() => { document.querySelector('.pastebox [data-x]').click(); document.querySelector('.throwask [data-throw]').click(); });
    assert(await asked() === 1 && (await box(page)).text === 'G D\nkeep these words', 'a double tap threw the chart away');
    await page.click('.throwask [data-x]');
    await sleep(500);
    await page.locator('.pastebox [data-x]').dblclick();
    await sleep(200);
    assert(await page.locator('.modal.pastebox').count() === 1 && (await box(page)).text === 'G D\nkeep these words', 'a double click on Cancel threw the chart away');
    if(await asked()) await page.click('.throwask [data-x]');

    /* Cancel while saving does nothing (the duplicate question holds the save open); a save never asks */
    await type(page, '[data-k=song]', 'Saved One'); await settle(page);
    await add(page);
    await openBox(page);
    await paste(page, 'G D\nkeep these words'); await type(page, '[data-k=song]', 'Saved One'); await settle(page);
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal.dupask').waitFor({timeout: 10000});
    await page.evaluate(() => document.querySelector('.pastebox [data-x]').click());
    await sleep(200);
    assert(!(await asked()) && await page.locator('.modal.pastebox').count() === 1, 'Cancel while saving did something');
    await page.click('.modal.dupask [data-dupskip]');
    await throwAway(page);

    /* Capo/Transpose and Reformat: unchanged or only settings close at once; changed text asks and says the chart stays */
    const id = (await byName(page, 'Saved One')).id;
    for(const act of ['capo', 'reformat']){
      await page.evaluate(() => { window.__tx.length = 0; });
      await fromMenu(page, act, id); await closesAtOnce(page, act + ' unchanged');
      await fromMenu(page, act, id);
      await page.click('.pastebox [data-up]'); await page.locator('.pastebox [data-capo]').selectOption('4'); await page.locator('.pastebox [data-size]').selectOption({index: 1});
      await closesAtOnce(page, act + ', only key, capo and size changed');
      await fromMenu(page, act, id); await type(page, '[data-text]', ''); await closesAtOnce(page, act + ', emptied');
      await fromMenu(page, act, id);
      await paste(page, (await box(page)).text + '\nchanged');
      await page.click('.pastebox [data-x]');
      await page.locator('.modal.throwask').waitFor();
      const said = await page.locator('.throwask p').textContent();
      assert(said === 'The text in the box will be lost; the song’s own chart stays as it is.', `${act}: the question says ${said}`);
      await page.click('.throwask [data-x]');
      await throwAway(page, 'escape');
      assert(!(await writes(page)).length, act + ': something was written');
    }
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- the back gesture ---------- */
const at = page => page.evaluate(() => ({url: location.href, len: history.length, mark: history.state && history.state.ss || null, d: history.state && history.state.d || 0,
  box: !!document.querySelector('.modal.pastebox'), modals: document.querySelectorAll('.modal').length}));
async function isAt(page, d, modals, what){
  const t0 = Date.now();
  let st;
  do{
    st = await at(page);
    if(st.d === d && st.modals === modals && (st.mark === null) === (d === 0)) return st;
    await sleep(80);
  }while(Date.now() - t0 < 5000);
  throw new Error(`${what}: wanted depth ${d} with ${modals} boxes, got ${JSON.stringify(st)}`);
}
const back = async page => { await page.goBack({timeout: 10000}).catch(e => { if(!/about:blank|net::ERR_ABORTED/.test(e.message)) throw e; }); await sleep(250); };
/* What the browser asks when the page is reloaded; each question is answered No (accept false: the page stays) or Yes.
   Gives the kinds of question asked and whether the page that asked is still the one on screen. */
async function reload(page, accept){
  const asked = [], answer = d => { asked.push(d.type()); return accept ? d.accept() : d.dismiss(); };
  page.on('dialog', answer);
  try{
    await page.evaluate(() => { window.__same = true; setTimeout(() => location.reload(), 0); });
    await sleep(1200);
    await page.waitForSelector('#libList', {state: 'attached'});
    return {asked, stayed: await page.evaluate(() => window.__same === true)};
  }finally{ page.off('dialog', answer); }
}
const leaves = async (page, what) => { await back(page); assert(page.url() === 'about:blank', `${what}: Back from the Library did not leave the app: ${page.url()}`); };

async function backLoop(ctx){
  const s = await ctx.session();
  try{
    const {page, base} = s;
    await s.goto(); await s.swReady();
    /* thirty songs, so the list scrolls */
    const files = [];
    for(let i = 10; i < 40; i++){ const d = await PDFDocument.create(); d.addPage([300, 300]).drawText('Chart ' + i, {x: 20, y: 150, size: 12}); files.push({name: `Song ${i}.pdf`, mimeType: 'application/pdf', buffer: Buffer.from(await d.save())}); }
    await page.setInputFiles('#file', files);
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 30, null, {timeout: 30000});
    await openAppMenu(page);
    await isAt(page, 0, 1, 'the app menu over the Library');
    await page.click('.modal.menubox [data-x]');
    assert((await at(page)).len === 2, 'the Library added a history entry');

    /* unchanged: two entries (the second a spare), one Back closes the box and the other entry is stepped off */
    await openBox(page);
    let st = await isAt(page, 2, 1, 'the box open');
    assert(st.len === 4, 'the box did not add two entries: ' + JSON.stringify(st));
    await back(page);
    await isAt(page, 0, 0, 'Back on an unchanged box');
    await openBox(page); await isAt(page, 2, 1, 'the box again');
    await page.click('.pastebox [data-x]');
    await isAt(page, 0, 0, 'Cancel takes the entry off');

    /* changed text: Back takes the spare and asks, the box stays; nothing is pushed without a tap; Back again keeps editing */
    await openBox(page);
    await paste(page, 'G D\nback words');
    await back(page);
    await sleep(300);
    await isAt(page, 1, 2, 'Back on changed text');
    await page.click('.throwask [data-x]');
    await isAt(page, 2, 1, 'a tap on Keep editing brings the spare back');
    await sleep(450);                                         // a tap in the box just after an answer is not a press
    await back(page);
    await isAt(page, 1, 2, 'Back on changed text again');
    await back(page);
    await isAt(page, 2, 1, 'Back on the question');
    assert((await box(page)).text === 'G D\nback words', 'Back lost text');
    /* two in a row with nothing between */
    await page.goBack(); await page.goBack(); await sleep(400);
    await isAt(page, 2, 1, 'two backs in a row');
    assert((await box(page)).text === 'G D\nback words', 'two backs in a row lost text');
    /* as a Back button that skips an entry does: two entries at once, still ONE Escape */
    await page.evaluate(() => history.go(-2)); await sleep(400);
    await isAt(page, 2, 2, 'a back that lands past the spare, on the box: one question');
    await page.evaluate(() => history.go(-2)); await sleep(400);
    await isAt(page, 2, 1, 'a back that lands past the spare, on the question: Keep editing and no more');
    assert((await box(page)).text === 'G D\nback words', 'a skipping back lost text');
    await sleep(450);                                         // a tap in the box just after an answer is not a press
    await page.click('.pastebox [data-x]'); await isAt(page, 2, 2, 'Cancel asks');
    await page.click('.throwask [data-x]'); await isAt(page, 2, 1, 'Keep editing');
    await sleep(450);
    await throwAway(page);
    st = await isAt(page, 0, 0, 'Throw away takes both entries off');
    assert(st.url === base || st.url === base + 'index.html', 'the address changed: ' + st.url);

    /* Add: the entry goes and the list stays scrolled to the new song */
    await page.evaluate(() => scrollTo(0, 0));
    await openBox(page);
    await paste(page, 'G       D\nWalking home tonight');
    await type(page, '[data-k=song]', 'Zzz Last');
    await add(page);
    await isAt(page, 0, 0, 'after Add');
    await sleep(600);
    const id = (await byName(page, 'Zzz Last')).id;
    const row = await page.evaluate(id => { const r = document.querySelector(`#libList [data-open="${id}"]`).getBoundingClientRect(); return {top: r.top, bottom: r.bottom, h: innerHeight, y: scrollY}; }, id);
    assert(row.y > 100 && row.top >= 0 && row.bottom <= row.h, 'the step back after Add undid the scroll to the new song: ' + JSON.stringify(row));

    /* the duplicate question over the box */
    await openBox(page);
    await paste(page, 'G       D\nWalking home tonight');
    await type(page, '[data-k=song]', 'Zzz Last'); await settle(page);
    await page.click('.pastebox [data-ok]');
    await page.locator('.modal.dupask').waitFor({timeout: 10000});
    await isAt(page, 2, 2, 'the duplicate question');
    await back(page);
    await isAt(page, 1, 1, 'Back on the duplicate question');
    await throwAway(page, 'escape');
    await isAt(page, 0, 0, 'after the duplicate question');

    /* Capo/Transpose and Reformat, from the song menu */
    for(const act of ['capo', 'reformat']){
      await fromMenu(page, act, id);
      await isAt(page, 2, 1, act);
      await back(page);
      await isAt(page, 0, 0, `Back on ${act}`);
      await fromMenu(page, act, id);
      await paste(page, (await box(page)).text + '\nchanged');
      await back(page);
      await isAt(page, 1, 2, `Back on changed text in ${act}`);
      await sleep(450);
      await page.click('.throwask [data-throw]');
      await isAt(page, 0, 0, `after ${act}`);
    }

    /* a reload with the box open (the browser asks first: the text is changed) leaves no entry behind */
    await openBox(page); await paste(page, 'G D\ngone with the reload');
    await isAt(page, 2, 1, 'before the reload');
    const r = await reload(page, true);
    assert(eq(r, {asked: ['beforeunload'], stayed: false}), 'a reload with changed text: ' + JSON.stringify(r));
    await page.waitForSelector('#libList [data-open]');
    await isAt(page, 0, 0, 'after a reload with the box open');
    await leaves(page, 'after all of it');

    /* text shared to ChartShark: the box opens without a tap, so without an entry; the first tap or key gives it one */
    for(const how of ['tap', 'key']){
      await s.goto(); await s.swReady();
      await share(page, {text: 'G D\nshared words'});
      await page.goto(base + '?shared=1');
      await sleep(2500);                                      // Playwright's own calls count as taps: none while the box opens
      await drawn(page);
      await isAt(page, 0, 1, 'a box opened by a share');
      if(how === 'tap') await page.click('.pastebox [data-text]'); else { await page.locator('.pastebox [data-text]').focus(); await page.keyboard.press('End'); }
      await isAt(page, 2, 1, `the first ${how} in the box`);
      await back(page);
      await isAt(page, 0, 0, `Back after the ${how}`);
      assert(page.url() !== 'about:blank', 'Back left the app');
    }
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- a double tap on Keep editing, at phone size ---------- */
async function keepTapLoop(ctx){
  const s = await ctx.session({viewport: {width: 412, height: 915}, hasTouch: true});
  try{
    const {page} = s;
    await s.goto();
    await openBox(page);
    await paste(page, 'Capo 1\nA          D\nOne two three four\nE      F#m\nFive six seven');
    const mid = sel => page.evaluate(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2}; }, sel);
    const capo = () => page.locator('.pastebox [data-capo]').inputValue();
    await page.click('.pastebox [data-x]');
    /* a point on Keep editing that Easiest capo, beside it sideways, can be scrolled under */
    const spot = await page.evaluate(() => { const r = s => document.querySelector(s).getBoundingClientRect(), a = r('.throwask [data-x]'), b = r('.pastebox [data-bestcapo]');
      return {x: (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2, over: Math.min(a.right, b.right) - Math.max(a.left, b.left)}; });
    assert(spot.over > 8, 'Keep editing and Easiest capo do not share a column: ' + JSON.stringify(spot));
    const keep = {x: spot.x, y: (await mid('.throwask [data-x]')).y};
    await page.click('.throwask [data-x]');
    /* scroll the box until Easiest capo is where Keep editing comes up */
    await sleep(500);
    await page.evaluate(y => { const r = document.querySelector('.pastebox [data-bestcapo]').getBoundingClientRect(); document.querySelector('.pastebox .box').scrollTop += r.y + r.height / 2 - y; }, keep.y);
    const best = await page.evaluate(() => document.querySelector('.pastebox [data-bestcapo]').getBoundingClientRect().toJSON());
    assert(keep.x >= best.left && keep.x <= best.right && keep.y >= best.top && keep.y <= best.bottom, 'Easiest capo is not under Keep editing: ' + JSON.stringify({keep, best}));
    assert(await capo() === '1', 'the capo is not 1 to start with');
    for(let i = 0; i < 2; i++){
      const cancel = await mid('.pastebox [data-x]');          // tapped where it is: a locator's tap would scroll the box to reach a sticky button
      await page.touchscreen.tap(cancel.x, cancel.y);
      await page.locator('.modal.throwask').waitFor({timeout: 5000});
      await sleep(450);
      await page.touchscreen.tap(keep.x, keep.y);
      await page.touchscreen.tap(keep.x, keep.y);
      await sleep(450);
      assert(!(await page.locator('.modal.throwask').count()), 'the double tap did not answer Keep editing');
      assert(await capo() === '1', 'the second tap of a double tap on Keep editing pressed Easiest capo');
    }
    /* later taps there are presses again, and keys are never held back */
    await sleep(500);
    await page.touchscreen.tap(keep.x, keep.y);
    await sleep(200);
    assert(await capo() === '3', 'a later tap on Easiest capo did nothing: capo ' + await capo());
    await page.locator('.pastebox [data-capo]').selectOption('1');
    await page.click('.pastebox [data-x]');
    await page.locator('.modal.throwask').waitFor({timeout: 5000});
    await page.keyboard.press('Escape');
    await page.locator('.pastebox [data-bestcapo]').focus();
    await page.keyboard.press('Enter');
    await sleep(200);
    assert(await capo() === '3', 'a key press right after Keep editing was ignored');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- the browser asks before the page is left ---------- */
async function unloadLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await s.goto();
    const silent = async what => {
      const r = await reload(page, false);
      assert(eq(r, {asked: [], stayed: false}), `${what}: ` + JSON.stringify(r));
    };
    await openBox(page);
    await silent('an empty box');
    await openBox(page); await paste(page, 'G D\nwords'); await type(page, '[data-text]', ' \n ');
    await silent('emptied text');

    /* changed text: asked; No keeps the box and every character (with the question up too), Yes leaves */
    await openBox(page);
    const words = 'G       D\nWalking home tonight';
    await paste(page, words);
    let r = await reload(page, false);
    assert(eq(r, {asked: ['beforeunload'], stayed: true}) && (await box(page)).text === words, 'a reload with changed text: ' + JSON.stringify(r));
    await page.click('.pastebox [data-x]');
    r = await reload(page, false);
    assert(eq(r, {asked: ['beforeunload'], stayed: true}) && (await box(page)).text === words, 'a reload with the question up: ' + JSON.stringify(r));
    await page.click('.throwask [data-x]');
    r = await reload(page, true);
    assert(eq(r, {asked: ['beforeunload'], stayed: false}), 'a reload answered Yes: ' + JSON.stringify(r));

    /* after Add and after Throw away nothing is asked */
    await openBox(page); await paste(page, words); await type(page, '[data-k=song]', 'Kept'); await settle(page);
    await add(page);
    await silent('after Add');
    await openBox(page); await paste(page, words);
    await throwAway(page);
    await silent('after Throw away');

    /* a chart's own text, unchanged */
    await fromMenu(page, 'capo', (await byName(page, 'Kept')).id);
    await silent('Capo/Transpose, unchanged');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* ---------- two columns, one column, and the pages at the width there is ---------- */
const layout = page => page.evaluate(() => {
  const r = s => { const e = document.querySelector('.pastebox ' + s); return e && e.getClientRects().length ? e.getBoundingClientRect().toJSON() : null; };
  const b = document.querySelector('.pastebox .box'), p = document.querySelector('.pastebox [data-prev]'), c = p.querySelector('canvas');
  return {w: innerWidth, h: innerHeight, scrolled: b.scrollTop + document.querySelector('.pastebox .pasteleft').scrollTop + p.scrollTop,
    wide: b.scrollWidth - b.clientWidth, page: document.documentElement.scrollWidth - innerWidth,
    left: r('.pasteleft'), right: r('.pasteright'), pic: c && c.getBoundingClientRect().toJSON(), prev: r('[data-prev]'), prevW: p.clientWidth,
    cancel: r('[data-x]'), ok: r('[data-ok]'), ta: r('[data-text]'), sum: r('[data-sum]'),
    order: ['[data-clip]', '[data-text]', '[data-k=song]', '[data-key]', '[data-capomsg]', '[data-chords]', '[data-sum]', '[data-prev]'].map(s => r(s)).filter(Boolean).map(x => Math.round(x.top))};
});
const onScreen = (r, l) => r && r.top >= 0 && r.left >= 0 && r.bottom <= l.h + .5 && r.right <= l.w + .5;
/* the pages are as wide as the column they are in */
const fitted = page => page.waitForFunction(() => { const p = document.querySelector('.pastebox [data-prev]'), c = p.querySelector('canvas'); return !!c && Math.abs(parseFloat(c.style.width) - (p.clientWidth - 2)) <= 1; }, null, {timeout: 8000});

async function layoutLoop(ctx){
  const PAGES = Array.from({length: 60}, (_, i) => `G        D        Em\nLine number ${i} of the long song`).join('\n');
  for(const [w, h, two] of [[1280, 800, true], [1180, 820, true], [1024, 768, true], [800, 1280, false], [412, 915, false], [915, 412, false], [1040, 480, false]]){
    const s = await ctx.session({viewport: {width: w, height: h}, hasTouch: true}), what = `${w}x${h}`;
    try{
      const {page} = s;
      await s.goto();
      await openBox(page);
      await paste(page, PAGES);
      await type(page, '[data-k=song]', 'Layout'); await settle(page);
      await page.evaluate(() => { for(const e of document.querySelectorAll('.pastebox .box, .pastebox .pasteleft')) e.scrollTop = 0; });
      let l = await layout(page);
      assert(l.wide <= 0 && l.page <= 0, `${what}: something is wider than the window: ` + JSON.stringify(l));
      if(two){
        assert(l.left.right <= l.right.left + .5 && Math.abs(l.left.top - l.right.top) < 2, `${what}: not two columns: ` + JSON.stringify(l));
        assert(!l.scrolled && l.pic.top >= 0 && l.pic.top < Math.min(l.h, l.prev.bottom) - 100, `${what}: the top of the chart is not on screen: ` + JSON.stringify(l));
        assert(onScreen(l.cancel, l) && onScreen(l.ok, l), `${what}: Cancel or Add is off screen: ` + JSON.stringify(l));
        assert(l.ta.height >= 219, `${what}: the text box is ${l.ta.height} px high`);
        const scroll = await page.evaluate(() => { const p = document.querySelector('.pastebox [data-prev]'), s = document.querySelector('.pastebox [data-sum]'), y = s.getBoundingClientRect().top;
          p.scrollTop = 500; const out = {moved: p.scrollTop, sum: s.getBoundingClientRect().top - y}; p.scrollTop = 0; return out; });
        assert(scroll.moved === 500 && scroll.sum === 0, `${what}: the pages do not scroll alone under the summary: ` + JSON.stringify(scroll));
      }else{
        assert(Math.abs(l.left.left - l.right.left) < 2 && l.left.bottom <= l.right.top + .5, `${what}: not one column: ` + JSON.stringify(l));
        assert(l.order.length === 8 && l.order.every((y, i) => !i || y >= l.order[i - 1]), `${what}: the order is not today's: ` + JSON.stringify(l.order));
      }
      await fitted(page);
      if(w === 1280){
        const wide = (await layout(page)).pic.width;
        await page.setViewportSize({width: 800, height: 1280});
        await fitted(page);
        const tall = (await layout(page)).pic.width;
        assert(Math.abs(tall - wide) > 50, `turned: the pages are still ${tall} px wide (were ${wide})`);
        await page.setViewportSize({width: 1280, height: 800});
        await fitted(page);
        assert(Math.abs((await layout(page)).pic.width - wide) <= 1, 'turned back: the pages are not as wide as before');
        /* a height alone draws nothing again; a closed box listens no more */
        await page.evaluate(() => { const D = PDFLib.PDFDocument, create = D.create; window.__made = 0; D.create = function(...a){ window.__made++; return create.apply(this, a); }; });
        await page.setViewportSize({width: 1280, height: 760}); await sleep(600);
        assert(await page.evaluate(() => window.__made) === 0, 'a change of height alone drew the pages again');
        await throwAway(page);
        await page.setViewportSize({width: 800, height: 1280}); await sleep(600);
        assert(await page.evaluate(() => window.__made) === 0, 'a closed box still draws on a resize');
      }
      assert(!s.errors.length, what + ': page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }
}

/* ---------- the Paste button: a new song does not keep the last one's key change, capo or swaps ---------- */
async function freshLoop(ctx){
  if(WEBKIT) return;                                            // WebKit gives no clipboard to the test
  const s = await ctx.session();
  try{
    const {page} = s;
    await s.context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await s.goto();
    const clip = async t => { await page.evaluate(t => navigator.clipboard.writeText(t), t); await page.click('.pastebox [data-clip]'); await settle(page); };
    const change = async () => {
      await page.click('.pastebox [data-up]'); await page.click('.pastebox [data-up]');
      await page.locator('.pastebox [data-capo]').selectOption('5');
      await settle(page);
      if(!(await page.locator('.pastebox [data-chords][open]').count())) await page.click('.pastebox [data-chords] summary');
      await page.locator('.pastebox [data-chordgrid] input').first().fill('E');
      await settle(page);
    };
    const now = async () => { const b = await box(page); return {key: b.key, capo: b.capo, swaps: b.swaps.filter(x => !x.endsWith('=')), said: await page.textContent('.pastebox [data-capomsg]')}; };

    await openBox(page);
    await clip('Capo 2\nG   C   D\nfirst made up words');
    await change();
    /* typing in the box is an edit of the same song: nothing is reset */
    await paste(page, 'Capo 2\nG   C   D\nfirst made up words, mended');
    assert((await now()).capo === '5' && (await box(page)).key.endsWith('(+2)'), 'typing in the box reset the key or the capo: ' + JSON.stringify(await now()));
    /* the same capo in the new text */
    await clip('Capo 2\nA   D   E\nsecond made up words');
    let got = await now();
    assert(eq(got, {key: 'B', capo: '2', swaps: [], said: 'Capo 2: play A shapes.'}), 'a second song with the same capo kept the first one\'s settings: ' + JSON.stringify(got));
    /* no capo in the new text */
    await change();
    await clip('C   F   G\nthird made up words');
    got = await now();
    assert(eq(got, {key: 'C', capo: '0', swaps: [], said: ''}), 'a third song with no capo kept the second one\'s settings: ' + JSON.stringify(got));
    await type(page, '[data-k=song]', 'Third One'); await settle(page);
    await add(page);
    const lines = await storedText(page, (await byName(page, 'Third One')).id);
    assert(lines.includes('C F G') && lines.includes('Third One Key: C'), 'the third song was saved moved:\n' + lines.join('\n'));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

export const loops = [
  {name: 'paste box 1: the Song and Artist read from a first line agree with a table written by hand (dashes, notes above it, section words, chord and tab lines, addresses)', run: tableLoop},
  {name: 'paste box 2: a "Song - Artist" first line fills the fields and is on the stored chart once (again when they differ); hand-typed names and {title} are kept; the Paste button leaves no old name; Capo/Transpose and Reformat keep their names and print the line', run: namesLoop},
  {name: 'paste box 3: "Throw away this chart?" on changed text (Cancel, Escape, Back), Keep editing loses nothing, Throw away writes nothing, unchanged, emptied or settings-only closes at once, a double tap and a save never throw away', run: askLoop},
  {name: 'paste box 4: the back gesture closes the box or asks, on the second of its two entries with nothing pushed until the next tap, so two backs in a row keep it; the list stays at the new song after Add; a reload asks and leaves no entry; a box opened by a share gets its entries at the first tap or key', run: backLoop},
  {name: 'paste box 5: two columns at 1280x800, 1180x820 and 1024x768 with the chart and buttons on screen, one column upright, on a phone and in a window too low for two; a turned window draws the pages again', run: layoutLoop},
  {name: 'paste box 6: a real double tap on Keep editing at 412x915 presses nothing under it; a later tap and a key do', run: keepTapLoop},
  {name: 'paste box 7: the browser asks before a reload with changed text (No keeps every character), never with an empty or unchanged box or after Add or Throw away', run: unloadLoop},
  {name: 'paste box 8: the Paste button starts a new song at its own key and capo, with the Play as boxes empty; typing in the box resets nothing', run: freshLoop},
];
