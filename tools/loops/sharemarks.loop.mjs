/*
 * Share with pen marks and notes (js/shareink.js; Jonathan: "Share function should give option of sending with annotations").
 *
 * The share is made through the real buttons, the downloaded zip is opened in Node, and it is imported into another library,
 * whose ink records are compared with the sender's. Hostile packages are built in Node. Nothing is mocked (headless browsers
 * have no share sheet, so the package is saved as a zip).
 *
 * share 14  the box: only when a chosen song has marks, With or Without annotations with neither picked, asked every time, Cancel makes
 *           nothing; Without, no mark data travels; "Ready to send" says whether the annotations are in it
 * share 15  the round trip of a setlist and of one song into an empty library: the same marks on the same pages, fresh ids,
 *           nothing erased, crop kept, a second import adds nothing
 * share 16  a receiver who has the chart: their marks are never changed; other marks make a second version the setlist plays
 * share 17  two versions of one PDF with different marks in one setlist stay two songs
 * share 18  hostile marks are refused or dropped with nothing half written; the sender stops before the receiver's limits
 * share 19  an app from before marks (commit f454379) takes a package with marks and imports clean charts
 * share 20  an unmarked song in a package binds to the receiver's own song, never to their "with marks" copy, whatever either
 *           is called
 * share 21  the limits both sides share (points, one page's weight, long notes), marks that cannot travel, a line with no width,
 *           and a "with marks" version sent back again
 */
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {FIX, TMP, ROOT, JSZip, assert, sleep, sha256, idbAll, snapshot, normalise, diff, download, openShareMenu, openSetMenu, startServer, openSession} from './harness.mjs';
import {CROPS, NOTE, songsOf, importFixtures, buildLibrary, closeDone, readPackage, passMarks, saveFromReady, checkClean} from './share-lib.mjs';
import {songAct} from './songrow.mjs';

const dialog = (page, title) => page.locator('.modal [role=dialog]', {hasText: title});
const noModal = page => page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 10000});
const clearToast = page => page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
const waitToast = (page, re) => page.waitForFunction(re => new RegExp(re).test(document.querySelector('#toast').textContent), re.source, {timeout: 20000});
const liveSongs = async page => songsOf(page);
const liveSets = async page => Object.values(await idbAll(page, 'sets')).filter(x => !x.deleted);

/* the drawing content of a song's live marks: {page: sorted list}, written here, not read from the app */
const drawing = s => s.t === 'text' ? JSON.stringify([s.t, s.x, s.y, s.text, s.size, s.c]) : JSON.stringify([s.t, s.c, s.w, s.p]);
async function marksOf(page, id){
  const out = {};
  for(const [k, v] of Object.entries(await idbAll(page, 'ink'))){
    const [song, pn] = k.split(':'), live = v.strokes.filter(s => !s.deleted);
    if(song === id && live.length) out[pn] = live.map(drawing).sort();
  }
  return out;
}
const marksIds = async (page, id) => Object.entries(await idbAll(page, 'ink')).filter(([k]) => k.startsWith(id + ':')).flatMap(([, v]) => v.strokes.map(s => s.id));
const byName = (songs, start) => songs.find(x => x.title.toLowerCase().startsWith(start));

/* The fixture library, plus: a highlighter line and an erase marker on Two-page, a mark on Fixture Alpha, and ink on a page
   Two-page does not have. */
async function buildMarked(page){
  await buildLibrary(page);
  await page.evaluate(async () => {
    const st = await import('./js/store.js'), {uid} = await import('./js/util.js');
    const by = t => st.state.songs.find(s => s.title.toLowerCase().startsWith(t)), t = Date.now();
    await st.putInk(by('two-page').id, 2, [{id: uid(), t: 'hl', c: '#f2e14c', w: .02, p: [[.1, .5], [.8, .5]], updated: t}, {id: uid(), deleted: true, updated: t}]);
    await st.putInk(by('two-page').id, 9, [{id: uid(), t: 'pen', c: '#000000', w: .003, p: [[.5, .5]], updated: t}]);
    await st.putInk(by('fixture alpha').id, 1, [{id: uid(), t: 'pen', c: '#1f5fd6', w: .005, p: [[.3, .3], [.4, .4]], updated: t}]);
  });
  await page.reload(); await page.waitForSelector('#libList [data-open]');
}
/* runs `run` in a fresh library with the marked fixtures */
async function sender(ctx, run){
  const s = await ctx.session();
  try{
    await s.goto(); await importFixtures(s.page); await buildMarked(s.page);
    const out = await run(s.page, s);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    return out;
  } finally { await s.close(); }
}
async function receiver(ctx, run){
  const s = await ctx.session();
  try{
    await s.goto();
    await run(s.page, s);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}
const toSet = async page => { await page.click('#tSets'); await page.click('#view [data-set]'); await page.waitForSelector('#view [data-setmenu]'); };
/* share the open setlist, with annotations or without; resolves to {file, done} */
async function shareOpenSet(page, include){
  const dl = await download(page, async () => { await openSetMenu(page, 'share'); await passMarks(page, {include}); });
  return {file: dl.file, done: await closeDone(page)};
}
const send = (page, file) => page.setInputFiles('#shareFile', file);
/* import: resolves to the confirm box's text */
async function take(page, file){
  await send(page, file);
  const d = dialog(page, 'Import share package'); await d.waitFor({timeout: 30000});
  const text = await d.textContent();
  await clearToast(page);
  await page.click('.modal [data-ok]');
  await waitToast(page, /Added|the setlist/);
  await noModal(page);
  return text;
}
async function nothingNew(page, file){
  await clearToast(page); await send(page, file);
  await waitToast(page, /Nothing new/);
  assert(!(await page.locator('.modal').count()), 'a box opened for a package with nothing new');
}
/* a second import of a package with a setlist: only the setlist */
async function onlySetlist(page, file){
  const before = {songs: (await liveSongs(page)).length, ink: await idbAll(page, 'ink')};
  const text = await take(page, file);
  assert(/No new songs/.test(text) && !/pen marks|second version/.test(text), 'a second import: ' + text);
  assert((await liveSongs(page)).length === before.songs, 'a second import added songs');
  assert(!diff(before.ink, await idbAll(page, 'ink')).length, 'a second import changed the marks');
}
/* every ink page of the library is one a Drive sync takes */
const shapeProblems = page => page.evaluate(async () => {
  const {inkShapeProblem} = await import('./js/syncink.js'), {inkEntries} = await import('./js/store.js');
  return (await inkEntries()).map(([k, v]) => [k, inkShapeProblem(v)]).filter(x => x[1]);
});

/* ---------- share 14: the box ---------- */
async function loopBox(ctx){
  await receiver(ctx, async page => {                   // no marks anywhere: no box
    await importFixtures(page);
    const got = [];
    page.on('download', d => got.push(d));
    const one = (await liveSongs(page))[0];
    await saveFromReady(page, async () => {                // straight to "Ready to send": no marks box in the way
      await songAct(page, 'share', one.id);
      await page.locator('.modal [data-item="with"], .modal [data-save]').first().waitFor({timeout: 30000});
      assert(!(await page.locator('.modal [data-item="with"]').count()), 'the box appeared with no marks');
      const said = await dialog(page, 'Ready to send').textContent();
      assert(/They get their own copy\. You have no annotations on this song\./.test(said) && !/with(out)? your annotations/.test(said), 'no marks: ' + said);
    }, 'no marks');
    await page.click('.modal [data-x]'); await noModal(page);
    /* ink only on a page the song does not have, and an erase marker: still no box */
    await page.evaluate(async id => {
      const st = await import('./js/store.js');
      const n = st.songById(id).pages;
      await st.putInk(id, n + 3, [{id: 'x', t: 'pen', c: '#000000', w: .003, p: [[.5, .5]], updated: 1}]);
      await st.putInk(id, 1, [{id: 'y', deleted: true, updated: 1}]);
    }, one.id);
    await saveFromReady(page, () => songAct(page, 'share', one.id), 'ink on no page');
    await page.click('.modal [data-x]'); await noModal(page);
  });
  await sender(ctx, async page => {
    const got = [];
    page.on('download', d => got.push(d));
    const songs = await liveSongs(page), before = normalise(await snapshot(page));
    await songAct(page, 'share', byName(songs, 'two-page').id);
    const box = dialog(page, 'With annotations'); await box.waitFor();
    assert(/Share 1 song/.test(await box.textContent()) && /Your pen marks, highlighter and notes go with it\./.test(await box.textContent()), await box.textContent());
    const buttons = await box.locator('button b, .btns button').allTextContents();
    assert(JSON.stringify(buttons) === JSON.stringify(['With annotations', 'Without annotations', 'Cancel']) && await box.locator('button').count() === 3, 'buttons: ' + JSON.stringify(buttons));
    assert(!(await box.locator('input:checked, .pri, [aria-pressed="true"], [aria-checked="true"]').count()), 'something is picked to start');
    await box.locator('[data-x]').click(); await noModal(page);
    await sleep(500);
    assert(!got.length && !(await page.locator('.modal').count()), 'Cancel made a package');
    await songAct(page, 'share', byName(songs, 'two-page').id);
    await box.waitFor();
    await page.keyboard.press('Escape'); await noModal(page);
    await sleep(500);
    assert(!got.length && !(await page.locator('.modal').count()), 'Escape made a package');
    await toSet(page);
    await openSetMenu(page, 'share'); await box.waitFor();
    const text = await box.textContent();
    assert(/Share 3 songs/.test(text) && /2 of these 3 songs have some\./.test(text), 'setlist box: ' + text);
    await box.locator('[data-x]').click(); await noModal(page);
    /* the same setlist both ways: what "Ready to send" says and what the package holds; the second time still asks */
    const both = async include => {
      let said = '';
      const dl = await download(page, async () => {
        await openSetMenu(page, 'share'); await box.waitFor();
        await box.locator(`[data-item="${include ? 'with' : 'without'}"]`).click();
        const ready = dialog(page, 'Ready to send'); await ready.waitFor({timeout: 30000});
        said = await ready.textContent();
        await page.click('.modal [data-save]');
      });
      return {said, done: await closeDone(page), pk: await readPackage(dl.file)};
    };
    const no = await both(false);
    assert(/They get their own copy, without your annotations\./.test(no.said), 'Without: ' + no.said);
    assert(!/annotations are in it/.test(no.done), 'saved box: ' + no.done);
    checkClean(no.pk, 'Without annotations');
    assert(!no.pk.share.songs.some(x => 'marks' in x), 'a package without annotations says it has marks');
    const yes = await both(true);
    assert(/They get their own copy, with your annotations\./.test(yes.said), 'With: ' + yes.said);
    assert(/Your annotations are in it\./.test(yes.done), 'saved box: ' + yes.done);
    assert(yes.pk.names.some(n => /^ink\/s\d+\.json$/.test(n)) && yes.pk.share.songs.some(x => x.marks > 0), 'With: no ink in the package: ' + yes.pk.names);
    await openSetMenu(page, 'share'); await box.waitFor();           // not remembered
    await box.locator('[data-x]').click(); await noModal(page);
    assert(!diff(before, normalise(await snapshot(page))).length, 'sharing changed the library');
  });
}

/* ---------- share 15: the round trip ---------- */
async function loopRoundTrip(ctx){
  const a = await sender(ctx, async page => {
    const songs = await liveSongs(page), before = normalise(await snapshot(page)), marks = {}, ids = [];
    for(const x of songs){ marks[x.id] = await marksOf(page, x.id); delete marks[x.id]['9']; ids.push(...await marksIds(page, x.id)); }
    await songAct(page, 'share', byName(songs, 'two-page').id);
    const one = (await download(page, () => passMarks(page, {include: true}))).file;
    assert(/Your annotations are in it\./.test(await closeDone(page)), 'the saved box does not say marks went');
    await toSet(page);
    const {file: set} = await shareOpenSet(page, true);
    assert(!diff(before, normalise(await snapshot(page))).length, 'sharing with marks changed the library');
    return {songs, marks, ids, one, set};
  });
  const pk = await readPackage(a.set);
  assert(pk.names.join() === 'files/s1.pdf,files/s2.pdf,files/s3.pdf,ink/s1.json,ink/s2.json,share.json', 'entries: ' + pk.names);
  assert(pk.share.songs.map(x => x.marks || 0).join() === '1,3,0' && pk.share.version === 1, 'marks counts: ' + JSON.stringify(pk.share.songs.map(x => x.marks)));
  const zip = await JSZip.loadAsync(fs.readFileSync(a.set));
  for(const n of ['ink/s1.json', 'ink/s2.json']){
    const data = JSON.parse(await zip.file(n).async('string'));
    assert(Object.keys(data).join() === 'pages' && !('9' in data.pages), n + ': ' + Object.keys(data.pages));
    for(const m of Object.values(data.pages).flat()) assert(Object.keys(m).sort().join() === (m.t === 'text' ? 'c,size,t,text,x,y' : 'c,p,t,w'), n + ' carries ' + Object.keys(m));
  }
  const src = t => byName(a.songs, t);
  await receiver(ctx, async page => {
    const started = Date.now();
    const text = await take(page, a.set);
    assert(/2 songs come with the sender's pen marks and notes\./.test(text) && !/second version|could not be used/.test(text), 'confirm: ' + text);
    const songs = await liveSongs(page);
    assert(songs.length === 3, songs.length + ' songs');
    for(const name of ['fixture alpha', 'two-page', 'three-page']){
      const x = byName(songs, name), from = src(name);
      assert(x && x.hash === from.hash && x.version === from.version, name + ': ' + JSON.stringify(x));
      assert(!diff(a.marks[from.id], await marksOf(page, x.id)).length, name + ' marks: ' + JSON.stringify(await marksOf(page, x.id)));
      assert(JSON.stringify(x.crop) === JSON.stringify(CROPS[from.song]), name + ' crop: ' + JSON.stringify(x.crop));
    }
    const ink = Object.values(await idbAll(page, 'ink')), all = ink.flatMap(v => v.strokes);
    assert(all.length === 4 && !all.some(s => s.deleted), 'erased or extra marks: ' + all.length);
    assert(new Set(all.map(s => s.id)).size === 4 && !all.some(s => a.ids.includes(s.id)), 'mark ids are not fresh');
    assert(all.every(s => s.updated >= started && Object.keys(s).includes('id')), 'mark times are not now');
    assert(all.some(s => s.t === 'text' && s.text === NOTE) && all.some(s => s.t === 'hl'), 'the note or the highlighter is missing');
    assert(!(await shapeProblems(page)).length, 'a sync would refuse: ' + await shapeProblems(page));
    await onlySetlist(page, a.set);
    await nothingNew(page, a.one);
  });
  await receiver(ctx, async page => {
    const text = await take(page, a.one);
    assert(/1 song comes with the sender's pen marks and notes\./.test(text), 'confirm: ' + text);
    const [x] = await liveSongs(page);
    assert(!diff(a.marks[src('two-page').id], await marksOf(page, x.id)).length, 'one song: marks differ');
    await nothingNew(page, a.one);
  });
}

/* ---------- share 16: the receiver has the chart ---------- */
async function loopHere(ctx){
  const a = await sender(ctx, async page => {
    await toSet(page);
    const two = byName(await liveSongs(page), 'two-page');
    return {set: (await shareOpenSet(page, true)).file, marks: await marksOf(page, two.id)};
  });
  delete a.marks['9'];
  await receiver(ctx, async page => {
    await page.setInputFiles('#file', path.join(FIX, 'two-page.pdf'));
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 1, null, {timeout: 20000});
    await page.evaluate(async () => {
      const st = await import('./js/store.js'), s = st.state.songs[0];
      await st.putInk(s.id, 1, [{id: 'mine', t: 'pen', c: '#d62828', w: .003, p: [[.9, .9], [.8, .8]], updated: 5}]);
    });
    const [mine] = await liveSongs(page), ink = await idbAll(page, 'ink');
    const text = await take(page, a.set);
    assert(/You already have 1 of those charts, so it is added as a second version\. Yours stays as it is\./.test(text), 'confirm: ' + text);
    assert(/3 new songs will be added/.test(text), 'confirm counts: ' + text);
    const songs = await liveSongs(page);
    assert(!diff(mine, songs.find(x => x.id === mine.id)).length, 'the song here was changed');
    for(const [k, v] of Object.entries(ink)) assert(!diff(v, (await idbAll(page, 'ink'))[k]).length, 'the marks here were changed');
    assert((await marksIds(page, mine.id)).join() === 'mine', 'marks were added to the song here');
    const second = songs.find(x => x.hash === mine.hash && x.id !== mine.id);
    assert(second && second.version === 'With marks' && /With marks/.test(second.title), 'the second version: ' + JSON.stringify(second));
    assert(!diff(a.marks, await marksOf(page, second.id)).length, 'the second version has other marks');
    const [set] = await liveSets(page);
    assert(set.items.some(it => it.id === second.id) && !set.items.some(it => it.id === mine.id), 'the setlist does not play the marked version');
    await onlySetlist(page, a.set);
    /* their copy changes: the next import makes another, under a name no copy has */
    await page.evaluate(async id => { const st = await import('./js/store.js'); await st.put('ink', id + ':1', st.inkRecord([])); }, second.id);
    await take(page, a.set);
    const versions = (await liveSongs(page)).filter(x => x.hash === mine.hash).map(x => x.version).sort();
    assert(versions.join('|') === '|With marks|With marks 2', 'versions: ' + versions.join('|'));
  });
  /* a receiver with the same chart and the same marks, drawn in another order: matched */
  await receiver(ctx, async page => {
    await take(page, a.set);
    await page.evaluate(async () => {
      const st = await import('./js/store.js');
      for(const [k, v] of await st.inkEntries()){
        const [id, pn] = k.split(':');
        await st.put('ink', id + ':' + pn, st.inkRecord(v.strokes.map(s => ({...s, id: 'z' + s.id, updated: 7})).reverse()));      // the page replaced, not merged (putInk merges)
      }
    });
    await onlySetlist(page, a.set);
  });
}

/* ---------- share 17: versions of one PDF ---------- */
async function loopVersions(ctx){
  const a = await sender(ctx, async page => {
    await page.evaluate(async () => {
      const st = await import('./js/store.js'), {uid} = await import('./js/util.js');
      const two = st.state.songs.find(s => s.title.toLowerCase().startsWith('two-page')), file = await st.get('files', two.id);
      const make = async (version, strokes) => {
        const s = {...two, id: uid(), version, title: two.song + ' (' + version + ')'};
        await st.putAll([{store: 'files', key: s.id, value: file}, {store: 'songs', key: s.id, value: s}]);
        if(strokes) await st.putInk(s.id, 1, strokes);
        return s.id;
      };
      const bob = await make('for Bob', [{id: uid(), t: 'pen', c: '#000000', w: .003, p: [[.1, .1], [.2, .2]], updated: 1}]);
      const clean = await make('clean');
      const set = st.state.sets[0];
      await st.saveSet({...set, items: [two.id, bob, clean].map(id => ({type: 'song', id}))});
      await st.load();
    });
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    await toSet(page);
    const {file} = await shareOpenSet(page, true);
    const set = (await liveSets(page))[0], songs = await liveSongs(page), want = [];
    for(const it of set.items){ const m = await marksOf(page, it.id); delete m['9']; want.push([songs.find(x => x.id === it.id).version, m]); }
    return {file, want};
  });
  await receiver(ctx, async page => {
    await take(page, a.file);
    const songs = await liveSongs(page), [set] = await liveSets(page);
    assert(songs.length === 3, songs.length + ' songs');
    const got = [];
    for(const it of set.items) got.push([songs.find(x => x.id === it.id).version, await marksOf(page, it.id)]);
    assert(!diff(a.want, got).length && a.want.map(x => x[0]).join() === ',for Bob,clean', 'setlist: ' + JSON.stringify(got));
    await onlySetlist(page, a.file);
    const again = (await liveSets(page)).find(x => x.id !== set.id);
    assert(again.items.map(x => x.id).join() === set.items.map(x => x.id).join(), 'the second setlist points at other versions');
  });
}

/* ---------- share 18: hostile marks ---------- */
const PDF = fs.readFileSync(path.join(FIX, 'two-page.pdf'));
const LINE = {t: 'pen', c: '#000000', w: .003, p: [[.1, .1], [.2, .2]]};
const manifest = (songs = 1, over = {}) => JSON.stringify({app: 'setlist-stand', kind: 'share', version: 1, saved: 'x', setlist: null,
  songs: Array.from({length: songs}, (_, i) => ({id: 's' + (i + 1), song: 'Hostile ' + i, artist: '', version: i ? 'v' + i : '', pages: 2, hash: sha256(PDF), marks: 1, ...over}))});
async function pack(ink, {songs = 1, over, compression = 'DEFLATE'} = {}){
  const z = new JSZip();
  z.file('share.json', manifest(songs, over));
  for(let i = 1; i <= songs; i++){
    z.file(`files/s${i}.pdf`, PDF, {createFolders: false});
    if(ink != null) z.file(`ink/s${i}.json`, typeof ink === 'string' ? ink : JSON.stringify(ink), {createFolders: false});
  }
  return Buffer.from(await z.generateAsync({type: 'nodebuffer', compression}));
}
const named = buffer => ({name: 'package.zip', mimeType: 'application/zip', buffer});
const onPage = list => ({pages: {'1': list}});

async function loopHostile(ctx){
  const flipped = await pack(onPage([LINE]), {compression: 'STORE'});
  const at = flipped.indexOf('"w":0.003'); assert(at > 0, 'test setup'); flipped[at + 8] = '4'.charCodeAt(0);
  const REFUSED = [
    ['no ink entry', await pack(null), /missing the pen marks/],
    ['not JSON', await pack('{ nope'), /damaged/],
    ['no pages', await pack({strokes: []}), /can't read/],
    ['a page that is not a list', await pack({pages: {'1': 'x'}}), /can't read/],
    ['too many marks', await pack(onPage(Array(50001).fill(0))), /more than 50000 marks/],
    ['too many points', await pack(onPage([{...LINE, p: Array(200001).fill(0)}])), /more than 200000 points/],
    ['a 60 MB entry', await pack('{"pages":{}' + ' '.repeat(60e6) + '}'), /pen marks add up to more than/],
    ['a bad CRC', flipped, /damaged/],
    ['a marks count that is text', await pack(onPage([LINE]), {over: {marks: 'many'}}), /count of marks/],
  ];
  await receiver(ctx, async page => {
    const baseline = normalise(await snapshot(page));
    const unchanged = async what => assert(!diff(baseline, normalise(await snapshot(page))).length, what + ': the library changed');
    const refused = async (name, buf, want) => {
      await send(page, named(buf));
      const d = dialog(page, "Can't import that package"); await d.waitFor({timeout: 40000});
      const text = await d.textContent();
      assert(want.test(text) && /Nothing was changed/.test(text), name + ': ' + text);
      await page.click('.modal [data-x]'); await noModal(page);
      await unchanged(name);
    };
    for(const [name, buf, want] of REFUSED) await refused(name, buf, want);
    /* the limit is for all the marks of a package together */
    const two = await pack(onPage([LINE]), {songs: 2}), size = JSON.stringify(onPage([LINE])).length;
    await page.evaluate(async n => { (await import('./js/shareimport.js')).limits.maxInk = n; }, size + 5);
    await refused('two songs over the limit together', two, /pen marks add up to more than/);
    await page.evaluate(async () => { (await import('./js/shareimport.js')).limits.maxInk = 30e6; });

    /* dropped, mark by mark */
    const NOTE_HTML = '<img src=x onerror="window.__pwned=1">';
    const bad = [
      {...LINE, p: [['NaN', 'x'], [null, 1]]}, {...LINE, p: [[99, 99]]}, {...LINE, p: 'x'}, {...LINE, w: 7},
      {t: 'text', x: 'a', y: .1, text: 'no x', size: .018, c: '#000000'}, {t: 'text', x: .1, y: .1, text: 'x'.repeat(2001), size: .018, c: '#000000'},
      {t: 'text', x: .1, y: .1, text: 7, size: .018, c: '#000000'}, {t: 'circle', c: '#000000', w: .003, p: [[.1, .1]]}, {id: 'a', deleted: true}, null, 'mark'];
    const good = [
      {...LINE, c: 'red; drop', id: 'THEIRS', updated: 9e15, deleted: false, junk: 1},
      {t: 'text', x: .2, y: .3, text: NOTE_HTML, size: .018, c: '#d62828', __extra: 1},
      {...LINE, w: 'thick'}];                               // a width that is not one is given an ordinary one, as a restore does
    const raw = `{"pages":{"1":${JSON.stringify([...bad, ...good])},"0":[${JSON.stringify(LINE)}],"99":[${JSON.stringify(LINE)}],"__proto__":[${JSON.stringify(LINE)}],"constructor":[${JSON.stringify(LINE)}]}}`;
    await send(page, named(await pack(raw)));
    const d = dialog(page, 'Import share package'); await d.waitFor({timeout: 30000});
    const text = await d.textContent();
    assert(new RegExp(`${bad.length + 4} marks in the package could not be used and were left out`).test(text), 'dropped count: ' + text);
    await unchanged('before Add');
    await page.click('.modal [data-ok]'); await waitToast(page, /Added 1 song/); await noModal(page);
    const [song] = await liveSongs(page), ink = await idbAll(page, 'ink');
    assert(Object.keys(ink).join() === song.id + ':1', 'ink pages: ' + Object.keys(ink));
    const strokes = ink[song.id + ':1'].strokes;
    assert(strokes.length === 3 && strokes[0].c === '#000000' && strokes[0].id !== 'THEIRS' && strokes[0].updated < 9e15 && strokes[2].w === .003, JSON.stringify(strokes));
    assert(strokes.every(s => Object.keys(s).every(k => ['id', 'updated', 't', 'c', 'w', 'p', 'x', 'y', 'text', 'size'].includes(k))), 'an unknown field got in: ' + JSON.stringify(strokes));
    assert(strokes[1].text === NOTE_HTML, 'the note: ' + strokes[1].text);
    assert(!(await shapeProblems(page)).length, 'a sync would refuse: ' + await shapeProblems(page));
    await page.locator('#libList [data-open]').first().click();
    await page.waitForSelector('#stage .sheet canvas');
    await sleep(500);
    assert(await page.evaluate(() => !window.__pwned && !document.querySelector('img[src=x]')), 'a note was read as HTML');
  });

  /* the sender stops before making what the receiver would refuse */
  await sender(ctx, async page => {
    const got = [];
    page.on('download', x => got.push(x));
    await page.evaluate(async () => { (await import('./js/shareimport.js')).limits.maxInk = 50; });
    await songAct(page, 'share', byName(await liveSongs(page), 'two-page').id);
    await passMarks(page, {include: true}).catch(() => {});
    const d = dialog(page, 'Too much to send'); await d.waitFor({timeout: 30000});
    assert(/without them, or share fewer songs/.test(await d.textContent()), await d.textContent());
    await page.click('.modal [data-x]'); await noModal(page);
    assert(!got.length, 'a package was made all the same');
  });
}

/* ---------- share 19: an app from before marks ---------- */
async function loopOld(ctx){
  const a = await sender(ctx, async page => { await toSet(page); return (await shareOpenSet(page, true)).file; });
  const dir = path.join(TMP, 'old-importer-' + process.pid);
  fs.cpSync(ctx.root, dir, {recursive: true, filter: src => !['node_modules', '.git', 'Claude outputs'].includes(path.basename(src))});
  fs.writeFileSync(path.join(dir, 'js', 'shareimport.js'), execFileSync('git', ['show', 'f454379:js/shareimport.js'], {cwd: ROOT}));
  execFileSync(process.execPath, [path.join(dir, 'tools', 'checks.mjs'), '--rehash'], {cwd: dir, stdio: 'ignore'});
  const server = await startServer({root: dir});
  const s = await openSession(server.base, {browser: ctx.browser});
  try{
    const {page} = s;
    await s.goto();
    assert(!(await page.evaluate(async () => 'maxInk' in (await import('./js/shareimport.js')).limits)), 'test setup: the old importer is not being served');
    await take(page, a);
    assert((await liveSongs(page)).length === 3 && (await liveSets(page)).length === 1, 'the old app did not import the charts');
    assert(!Object.keys(await idbAll(page, 'ink')).length, 'the old app has marks');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); server.close(); fs.rmSync(dir, {recursive: true, force: true}); }
}

/* ---------- share 20: which copy an unmarked song binds to ---------- */
async function loopBinds(ctx){
  const a = await sender(ctx, async page => {
    await page.evaluate(async () => {
      const st = await import('./js/store.js'), {uid} = await import('./js/util.js');
      const two = st.state.songs.find(s => s.title.toLowerCase().startsWith('two-page')), file = await st.get('files', two.id);
      for(const pn of [1, 2, 9]) await st.put('ink', two.id + ':' + pn, st.inkRecord([]));      // the pages emptied (putInk merges)
      const bob = {...two, id: uid(), version: 'for Bob', title: two.song + ' (for Bob)'};
      await st.putAll([{store: 'files', key: bob.id, value: file}, {store: 'songs', key: bob.id, value: bob}]);
      await st.putInk(bob.id, 1, [{id: uid(), t: 'pen', c: '#000000', w: .003, p: [[.1, .1], [.2, .2]], updated: 1}]);
      await st.saveSet({...st.state.sets[0], items: [two.id, bob.id].map(id => ({type: 'song', id}))});
      await st.load();
    });
    await page.reload(); await page.waitForSelector('#libList [data-open]');
    await toSet(page);
    const marked = (await shareOpenSet(page, true)).file;
    return {marked, clean: (await shareOpenSet(page, false)).file};
  });
  await receiver(ctx, async page => {
    await page.setInputFiles('#file', path.join(FIX, 'two-page.pdf'));
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 1, null, {timeout: 20000});
    await page.evaluate(async () => {
      const st = await import('./js/store.js');
      await st.putInk(st.state.songs[0].id, 1, [{id: 'mine', t: 'pen', c: '#d62828', w: .003, p: [[.9, .9], [.8, .8]], updated: 5}]);
    });
    const [mine] = await liveSongs(page), seen = new Set();
    const slots = async (what, second) => {
      const set = (await liveSets(page)).find(x => !seen.has(x.id)); seen.add(set.id);
      const songs = await liveSongs(page), copy = songs.find(x => x.id !== mine.id);
      assert(songs.length === 2 && copy.version === 'for Bob, with marks', what + ': ' + JSON.stringify(songs.map(x => x.version)));
      assert(set.items[0].id === mine.id, what + ": slot 1 does not play the receiver's own song");
      assert(set.items[1].id === second(copy).id, what + ': slot 2 does not play ' + (second(copy).id === mine.id ? "the receiver's own song" : 'the marked copy'));
    };
    await take(page, a.marked); await slots('first import', copy => copy);
    await onlySetlist(page, a.marked); await slots('second import', copy => copy);
    /* without annotations, "for Bob" says nothing of marks: the receiver's own chart comes before a copy that is only alike in name */
    await onlySetlist(page, a.clean); await slots('import without annotations', () => mine);
  });
  /* the receiver calls the chart something else, with no artist */
  await receiver(ctx, async page => {
    await page.setInputFiles('#file', path.join(FIX, 'two-page.pdf'));
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 1, null, {timeout: 20000});
    await page.evaluate(async () => {
      const st = await import('./js/store.js');
      await st.saveSong({...st.state.songs[0], song: 'My own name', title: 'My own name', artist: '', version: ''});
      await st.load();
    });
    const [mine] = await liveSongs(page);
    await take(page, a.marked);
    const before = new Set((await liveSets(page)).map(x => x.id));
    await onlySetlist(page, a.clean);
    const set = (await liveSets(page)).find(x => !before.has(x.id));
    assert(set.items.map(x => x.id).join() === [mine.id, mine.id].join(), 'without annotations, a differently named chart: ' + JSON.stringify(set.items));
  });
}

/* ---------- share 21: the shared limits and what cannot travel ---------- */
async function loopLimits(ctx){
  const lower = (page, over) => page.evaluate(async o => {
    const {limits} = await import('./js/shareimport.js');
    window.__limits = window.__limits || {...limits};
    Object.assign(limits, window.__limits, o);
  }, over);
  await receiver(ctx, async page => {
    const real = await page.evaluate(async () => {
      const {limits} = await import('./js/shareimport.js'), pack = await import('./js/sharepack.js'), {PAGE_BYTES} = await import('./js/syncink.js');
      return {same: limits === pack.limits, ink: limits.maxInk, points: limits.maxPoints, page: limits.maxInkPage, sync: PAGE_BYTES};
    });
    assert(real.same && real.ink === 30e6 && real.points === 1e6 && real.page === 4e6 && real.page < real.sync, 'limits: ' + JSON.stringify(real));
    const baseline = normalise(await snapshot(page));
    const refused = async (over, buf, want) => {
      await lower(page, over);
      await send(page, named(buf));
      const d = dialog(page, "Can't import that package"); await d.waitFor({timeout: 30000});
      assert(want.test(await d.textContent()), await d.textContent());
      await page.click('.modal [data-x]'); await noModal(page);
      assert(!diff(baseline, normalise(await snapshot(page))).length, 'a refused package changed the library');
    };
    await refused({maxPoints: 5}, await pack(onPage([LINE]), {songs: 2}), /it has too many pen marks\. Nothing was changed/);
    /* every mark costs 1 too: ten one-point lines are 20, and so are entries that are dropped */
    const dot = {...LINE, p: [[.5, .5]]}, note = {t: 'text', x: .1, y: .1, text: 'n', size: .018, c: '#000000'};
    await refused({maxPoints: 19}, await pack(onPage(Array(10).fill(dot))), /too many pen marks/);
    await refused({maxPoints: 19}, await pack(onPage(Array(20).fill(note))), /too many pen marks/);
    await refused({maxPoints: 19}, await pack(onPage(Array(20).fill(null))), /too many pen marks/);
    await lower(page, {maxPoints: 20});
    await send(page, named(await pack(onPage(Array(10).fill(dot)))));
    await dialog(page, 'Import share package').waitFor({timeout: 30000});
    await page.click('.modal [data-x]'); await noModal(page);
    /* long versions that come out the same once cut (and once zero-width characters are ignored) are numbered quickly */
    const named2000 = await page.evaluate(async () => {
      const {markedNamer} = await import('./js/names.js'), t = performance.now(), got = new Set();
      for(const make of [i => 'v'.repeat(195) + i, i => 'w' + [...i.toString(2)].map(b => b === '1' ? '\u200b' : '\u200c').join('')]){
        const namer = markedNamer([]);
        for(let i = 0; i < 2000; i++){ const v = namer.next('S', 'A', make(i)); namer.add('S', 'A', v); got.add(v); }
      }
      return {n: got.size, ms: performance.now() - t};
    });
    assert(named2000.n === 4000 && named2000.ms < 3000, 'numbering long versions: ' + JSON.stringify(named2000));
    await refused({maxInkPage: 50}, await pack(onPage([LINE])), /one page of "Hostile 0" has more pen marks than the app takes/);
    await lower(page, {});
    /* a line with no width is kept at an ordinary one (pen .003, highlighter .02), and the same package is then known again */
    const thin = await pack(onPage([{...LINE, w: 0}, {t: 'hl', c: '#f2e14c', p: [[.3, .3], [.6, .3]]}]));
    await take(page, named(thin));
    const widths = Object.values(await idbAll(page, 'ink')).flatMap(v => v.strokes.map(s => s.w));
    assert(widths.join() === '0.003,0.02', 'widths: ' + widths);
    await nothingNew(page, named(thin));
    /* a "with marks" version sent back is numbered, never tailed twice */
    for(const x of [.3, .4]) await take(page, named(await pack(onPage([{...LINE, p: [[x, x]]}]), {over: {version: 'With marks'}})));
    const versions = (await liveSongs(page)).map(s => s.version).sort();
    assert(versions.join('|') === '|With marks|With marks 2', 'versions: ' + versions.join('|'));
  });
  await sender(ctx, async page => {
    const got = [];
    page.on('download', x => got.push(x));
    const two = byName(await liveSongs(page), 'two-page');
    const ink = list => page.evaluate(async ([id, l]) => { const st = await import('./js/store.js'); await st.put('ink', id + ':1', st.inkRecord(l)); }, [two.id, list]);      // page 1 replaced (putInk merges)
    const mark = (id, over) => ({...LINE, id, updated: 1, ...over});
    const stopped = async (over, want) => {
      await lower(page, over);
      await songAct(page, 'share', two.id);
      await passMarks(page, {include: true});
      const d = dialog(page, 'Too much to send'); await d.waitFor({timeout: 30000});
      assert(want.test(await d.textContent()), await d.textContent());
      await page.click('.modal [data-x]'); await noModal(page);
      assert(!got.length, 'a package was made all the same');
    };
    await stopped({maxInkPage: 100}, /has too many annotations to send/);
    await stopped({maxPoints: 1}, /without them, or share fewer songs/);
    await ink(Array.from({length: 10}, (_, i) => mark('d' + i, {p: [[.5, .5]]})));
    await stopped({maxPoints: 19}, /without them, or share fewer songs/);
    await stopped({maxPdfBytes: 10}, /Share fewer songs/);
    await ink([{id: 'n', t: 'text', x: .1, y: .1, text: 'x'.repeat(2001), size: .018, c: '#000000', updated: 1}]);
    await stopped({}, /A note in .*Two.* is too long to send \(over 2000 characters\)\. Shorten it, or share without annotations\./i);
    await ink([mark('a', {w: 7}), mark('b', {p: [[99, 99]]}), mark('c', {w: 0})]);
    await songAct(page, 'share', two.id);
    const {file} = await download(page, () => passMarks(page, {include: true}));
    const done = await closeDone(page);
    assert(/2 marks could not be sent\./.test(done), 'saved box: ' + done);
    const data = JSON.parse(await (await JSZip.loadAsync(fs.readFileSync(file))).file('ink/s1.json').async('string'));
    assert(data.pages['1'].length === 1 && data.pages['1'][0].w === .003, 'sent: ' + JSON.stringify(data.pages['1']));
  });
}

export const loops = [
  {name: 'share 14: With or Without annotations is asked only when there are marks, neither picked, each time; Cancel makes nothing; Without, no mark travels', run: loopBox},
  {name: 'share 15: a setlist and a song sent with marks arrive with the same pen, highlighter and notes, fresh ids, nothing erased; twice adds nothing', run: loopRoundTrip},
  {name: 'share 16: a receiver who has the chart keeps their own marks; other marks come in as a second version the setlist plays', run: loopHere},
  {name: 'share 17: versions of one PDF with different marks in one setlist stay separate songs', run: loopVersions},
  {name: 'share 18: hostile marks are refused or dropped with nothing half written; the sender stops at the receiver\'s limits', run: loopHostile},
  {name: 'share 19: an app from before marks takes a package with marks and imports clean charts', run: loopOld},
  {name: "share 20: an unmarked song in a package plays the receiver's own song, not their copy with marks, however often it comes", run: loopBinds},
  {name: 'share 21: both sides keep one list of limits; marks that cannot travel are counted; a line with no width and a "with marks" version survive a round trip', run: loopLimits},
];
