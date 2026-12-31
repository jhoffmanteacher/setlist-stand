/*
 * sync keep: a sync never throws away a chart or marks that only Google Drive holds (js/synckeep.js), a small edit never undoes a
 * New version, what a sync takes off Drive goes to the Drive bin, and the deletion question names newer marks.
 * Two real tablets, one stand-in Drive; New version, Copy, delete and the deletion box are the app's own screens.
 *   sync keep a..b  one tablet's New version and the other's later edit: the new chart and the newer details, both ways round
 *   sync keep c..e  a chart or marks only Drive holds are saved (an archived copy, or the copy already here) before they are replaced
 *   sync keep f     what cannot be saved first is not replaced: the song waits
 *   sync keep g     records with no `chartAt` behave as before, and still no chart is lost
 *   sync keep h..i  the Drive bin instead of deleting for good; the deletion question
 *   sync keep j     a PDF with junk before its header is a chart like any other: saved, not written over, and received
 *   sync keep k     the saved copy does not go up: the chart it keeps is not replaced until it has
 *   sync keep l     marks drawn on the old chart that reach Drive after the New version end on its archived copy
 *   sync keep m     marks on the archived copy survive a sync cut off between its pages, or a page of it that cannot be read
 *   sync keep n     a mark erased before a New version that drops its page stays erased
 */
import fs from 'node:fs';
import {assert, sleep, diff, sha256} from './harness.mjs';
import {openTablet, syncTap, tapSync, finishSync, libraryOf, readDrive} from './sync-two.mjs';
import {startPair, roles, live, libOnly, saveSong, deleteSongUi, addMark, marksOn, pageErrors, showAll, waitBox, noModal} from './sync-kit.mjs';
import {newVersionUi, makePdf, readMarks, plantPage, pageOf, eraseIds, liveIds, markerIds} from './sync-ink-kit.mjs';
import {songAct} from './songrow.mjs';

const THERE = 'changed on both tablets. It plays the newer chart from your other tablet and keeps the newer details from here.';
const HERE = 'changed on both tablets. It keeps the newer chart from here and takes the newer details from your other tablet.';
const KEPT = 'Google Drive had a different chart for it. That chart is in Archived, and the song keeps the one from here.';
const SAVED1 = 'Saved marks from your other tablet on 1 archived page.';
const WAITS = 'Google Drive has a different chart for it that could not be saved first, so it waits for the next sync';

const sync = async (t, opts) => {
  const r = await syncTap(t, opts);
  assert(r.state === 'finished', `${t.name}: the sync did not finish: ${r.text}`);
  return r;
};
const upToDate = async t => { const r = await sync(t); assert(/Everything is up to date/.test(r.text), `${t.name}: there was still something to do: ${r.text}`); };
const copiesOf = (lib, hash) => live(lib).filter(s => s.archived && s.hash === hash);
/* where a mark is live: ["songId:page"] */
const where = (lib, sid) => Object.entries(lib.ink).filter(([, p]) => liveIds(p).includes(sid)).map(([k]) => k).sort();
const oneCopy = (lib, hash, what) => { const c = copiesOf(lib, hash); assert(c.length === 1, `${what}: ${c.length} archived copies of that chart (one expected): ${c.map(s => s.title)}`); return c[0]; };
function same(x, y, what){ const d = diff(libOnly(x), libOnly(y)); assert(!d.length, `${what}: the two tablets differ: ${d.slice(0, 6).join(' | ')}`); }
function driveSound(google, what){ const p = [...readDrive(google).problems, ...readMarks(google).problems]; assert(!p.length, `${what}: Drive is not as laid out: ${p.slice(0, 5).join(' | ')}`); }
const inkFiles = (google, sid) => [...google.files.values()].filter(f => f.appProperties.k === 'ink' && google.fileBytes(f.id).toString('utf8').includes(`"${sid}"`));
const noErrors = (...tablets) => { for(const t of tablets) assert(!pageErrors(t).length, `${t.name}: ${pageErrors(t).join(' | ')}`); };
const noDeletes = google => { const d = google.requests.filter(e => e.method === 'DELETE' && e.kind !== 'preflight'); assert(!d.length, 'something was deleted from Drive for good: ' + d.map(e => e.path).join(', ')); };
const nudge = t => t.page.evaluate(() => (document.querySelector('#libNudge') || {}).textContent || '');
/* A record changed as a version of the app before `chartAt` / `copyOf` would have left it. */
const forget = (t, id, field) => t.page.evaluate(async ({id, field}) => {
  const st = await import('./js/store.js'), s = await st.get('songs', id);
  delete s[field]; await st.put('songs', id, s); await st.load();
}, {id, field});
async function pair(ctx, fn){
  const {A, B} = await startPair(ctx), more = [];
  try{
    const {a, b, c} = roles(await libraryOf(A));
    await fn({A, B, a, b, c, fresh: async () => { const C = await openTablet(ctx, {name: 'C', share: A}); more.push(C); return C; }});
    noErrors(A, B, ...more);
  }finally{ for(const t of [A, B, ...more]) await t.close(); }
}

/* a) A's New version is synced, then B (not synced since) renames: both play the new chart with B's name */
const laterEdit = ctx => pair(ctx, async ({A, B, a}) => {
  const p = await makePdf(2, 'keep-a.pdf');
  await newVersionUi(A, a.id, p.file); await addMark(A, a.id, 1, 'mNew');
  let LA = await libraryOf(A);
  assert(LA.songs[a.id].chartAt > 0 && oneCopy(LA, a.hash, 'after New version').copyOf === a.id, 'New version must say when the chart changed, and whose old chart the copy is');
  await sync(A);
  await saveSong(B, a.id, {artist: 'Renamed on B'});
  const rb = await sync(B);
  assert(rb.text.includes(THERE), 'B was not told it plays the newer chart and keeps its details: ' + rb.text);
  await sync(A);
  LA = await libraryOf(A); const LB = await libraryOf(B);
  for(const [lib, n] of [[LA, 'A'], [LB, 'B']]){
    const s = lib.songs[a.id];
    assert(s.hash === p.hash && lib.files[a.id] === p.hash && s.pages === 2, `${n}: the small edit undid the New version`);
    assert(s.artist === 'Renamed on B', `${n}: the newer name is gone (${s.artist})`);
    assert(marksOn(lib, a.id, 1).includes('mNew'), `${n}: the mark drawn on the new chart is not on it`);
    oneCopy(lib, a.hash, n);
  }
  same(LA, LB, 'after the three syncs');
  await upToDate(A); await upToDate(B);
  driveSound(A.google, 'the end');
  /* Copy song carries neither of the two new fields, though the song it copies has `chartAt` */
  await showAll(A.page);
  await songAct(A.page, 'copy', a.id);
  await A.page.fill('.modal.copyask input', 'band two'); await A.page.click('.modal.copyask [data-ok]'); await noModal(A.page); await sleep(300);
  const twin = live(await libraryOf(A)).find(s => s.version === 'band two');
  assert(twin && twin.chartAt === undefined && twin.copyOf === undefined, 'Copy song must carry neither chartAt nor copyOf: ' + JSON.stringify(twin));
});

/* b) A's New version is not synced yet when B edits and syncs */
const earlierChart = ctx => pair(ctx, async ({A, B, a}) => {
  const p = await makePdf(2, 'keep-b.pdf');
  await addMark(B, a.id, 1, 'mOldB');
  await newVersionUi(A, a.id, p.file); await addMark(A, a.id, 1, 'mNewA');
  await sleep(50);
  await saveSong(B, a.id, {artist: 'Edited on B'});
  await sync(B);
  const ra = await sync(A);
  assert(ra.text.includes(HERE), 'A was not told it keeps its newer chart and takes the details: ' + ra.text);
  assert(ra.text.includes(SAVED1), 'A did not say it saved the mark B had drawn on the old chart: ' + ra.text);
  await sync(B); await sync(A);          // B's erase markers for the old chart's marks on the new one go up, and A takes them
  const LA = await libraryOf(A), LB = await libraryOf(B);
  for(const [lib, n] of [[LA, 'A'], [LB, 'B']]){
    const s = lib.songs[a.id];
    assert(s.hash === p.hash && lib.files[a.id] === p.hash && s.artist === 'Edited on B', `${n}: expected the new chart with B's details, got ${s.hash.slice(0, 8)} "${s.artist}"`);
    assert(marksOn(lib, a.id, 1).join() === 'mNewA', `${n}: the new chart's marks are ${marksOn(lib, a.id, 1)}`);
    const copy = oneCopy(lib, a.hash, n);
    assert(where(lib, 'mOldB').join() === copy.id + ':1', `${n}: B's mark on the old chart is at ${where(lib, 'mOldB')}`);
  }
  same(LA, LB, 'after the syncs');
  await upToDate(A); await upToDate(B);
  driveSound(A.google, 'the end');
});

/* c) two New versions of one song: A's is synced, then A is gone; B's is later */
const twoVersions = ctx => pair(ctx, async ({A, B, a, fresh}) => {
  const pa = await makePdf(2, 'keep-c-a.pdf'), pb = await makePdf(1, 'keep-c-b.pdf');
  await newVersionUi(A, a.id, pa.file); await addMark(A, a.id, 1, 'mA'); await addMark(A, a.id, 2, 'mA2');
  await sync(A);
  await sleep(50);
  await newVersionUi(B, a.id, pb.file); await addMark(B, a.id, 1, 'mB');
  const rb = await sync(B);
  assert(rb.text.includes(KEPT), 'B did not say it kept the chart Drive had: ' + rb.text);
  const holds = async (t, n) => {
    const lib = await libraryOf(t), copy = oneCopy(lib, pa.hash, n);
    assert(lib.files[copy.id] === pa.hash && copy.pages === 2 && copy.copyOf === a.id && /replaced \d{4}-\d\d-\d\d/.test(copy.version), `${n}: the copy of A's chart is wrong: ${JSON.stringify(copy)}`);
    assert(where(lib, 'mA').join() === copy.id + ':1' && where(lib, 'mA2').join() === copy.id + ':2', `${n}: A's marks are at ${where(lib, 'mA')} and ${where(lib, 'mA2')}`);
    assert(lib.songs[a.id].hash === pb.hash && marksOn(lib, a.id, 1).join() === 'mB', `${n}: the song does not play B's chart with B's mark`);
    return copy;
  };
  const copy = await holds(B, 'B');
  const D = readDrive(B.google);
  assert(D.pdfs.get(copy.id) && D.pdfs.get(copy.id).hash === pa.hash && liveIds(readMarks(B.google).pages.get(copy.id + ':1')).includes('mA'), 'A\'s chart and marks are not on Drive under the copy');
  assert(inkFiles(B.google, 'mA').some(f => f.trashed && f.appProperties.id === a.id), 'the old page file of A\'s chart should be in the Drive bin, not written over');
  const C = await fresh(); await sync(C); await holds(C, 'C');
  await upToDate(B);
  driveSound(B.google, 'the end'); noDeletes(B.google);
});

/* d) B draws and syncs, then is gone; A (not synced since) makes a New version */
const unseenMarks = ctx => pair(ctx, async ({A, B, a, fresh}) => {
  await addMark(B, a.id, 1, 'mB');
  await sync(B);
  const old = readMarks(B.google).files.get(a.id + ':1'), before = sha256(B.google.fileBytes(old.id));
  const p = await makePdf(2, 'keep-d.pdf');
  await newVersionUi(A, a.id, p.file);
  const ra = await sync(A);
  assert(ra.text.includes(SAVED1) && !ra.text.includes(KEPT), 'A should save the mark into its own old copy, not make another: ' + ra.text);
  let LA = await libraryOf(A);
  const copy = oneCopy(LA, a.hash, 'A');
  assert(where(LA, 'mB').join() === copy.id + ':1', 'B\'s mark is not on A\'s archived copy: ' + where(LA, 'mB'));
  assert(liveIds(readMarks(A.google).pages.get(copy.id + ':1')).includes('mB'), 'B\'s mark did not go up with the copy');
  assert(await nudge(A).then(x => !/your last sync/.test(x)), 'a finished sync must not say there are changes since the last sync: ' + await nudge(A));
  const C = await fresh(); await sync(C);
  assert(where(await libraryOf(C), 'mB').join() === copy.id + ':1', 'a fresh tablet does not get the mark on the copy');
  /* A now draws on page 1 of the new chart: the old chart's page file goes to the bin as it was */
  await addMark(A, a.id, 1, 'mA');
  await sync(A);
  const gone = A.google.files.get(old.id), now = readMarks(A.google).files.get(a.id + ':1');
  assert(gone && gone.trashed && sha256(A.google.fileBytes(old.id)) === before, 'the page drawn on the old chart was not kept in the bin as it was');
  assert(now && now.id !== old.id && liveIds(readMarks(A.google).pages.get(a.id + ':1')).join() === 'mA', 'the new chart\'s page was not sent as a new file');
  driveSound(A.google, 'the end'); noDeletes(A.google);
});

/* e) a mark erased on A just before its New version is not brought back; a copy made before `copyOf` is known by its marks */
const erasedStays = ctx => pair(ctx, async ({A, B, a}) => {
  await addMark(A, a.id, 1, 'm1'); await addMark(A, a.id, 1, 'm2');
  await sync(A); await sync(B);
  await addMark(B, a.id, 1, 'm3'); await sync(B);
  await eraseIds(A, a.id, 1, ['m1']);
  const p = await makePdf(2, 'keep-e.pdf');
  await newVersionUi(A, a.id, p.file);
  const made = oneCopy(await libraryOf(A), a.hash, 'A');
  await forget(A, made.id, 'copyOf');
  const ra = await sync(A);
  assert(ra.text.includes(SAVED1), 'the mark A never saw was not saved: ' + ra.text);
  const check = async (t, n) => {
    const lib = await libraryOf(t), copy = oneCopy(lib, a.hash, n);
    assert(!where(lib, 'm1').length, `${n}: the erased mark came back at ${where(lib, 'm1')}`);
    assert(marksOn(lib, copy.id, 1).join() === 'm2,m3', `${n}: the copy holds ${marksOn(lib, copy.id, 1)} (m2,m3 expected)`);
  };
  await check(A, 'A');
  await sync(B); await check(B, 'B');
  await upToDate(A); await upToDate(B);
});

/* f) Google refuses the download of Drive's chart: nothing of it is replaced */
const waits = ctx => pair(ctx, async ({A, B, a}) => {
  const pa = await makePdf(2, 'keep-f-a.pdf'), pb = await makePdf(2, 'keep-f-b.pdf'), g = B.google;
  await newVersionUi(A, a.id, pa.file); await addMark(A, a.id, 1, 'mA');
  await sync(A);
  await sleep(50);
  await newVersionUi(B, a.id, pb.file); await addMark(B, a.id, 1, 'mB');
  const file = readDrive(g).pdfs.get(a.id).fileId, page = readMarks(g).files.get(a.id + ':1').id, pageWas = sha256(g.fileBytes(page));
  g.failNext(403, {reason: 'cannotDownloadFile', match: e => e.by === 'B' && e.kind === 'download' && e.path.endsWith('/' + file)});
  const r1 = await sync(B);
  assert(r1.text.includes(WAITS), 'the song was not listed as waiting: ' + r1.text);
  let D = readDrive(g);
  assert(D.pdfs.get(a.id).fileId === file && sha256(g.fileBytes(file)) === pa.hash, 'the chart Drive held was replaced though it could not be saved first');
  assert(D.recs.song.get(a.id).hash === pa.hash, 'the record went up though its PDF did not');
  assert(!g.files.get(page).trashed && sha256(g.fileBytes(page)) === pageWas, 'a waiting song\'s marks were sent over Drive\'s page');
  assert(/your last sync/.test(await nudge(B)), 'a song that waits is a change still to sync: ' + await nudge(B));
  const r2 = await sync(B);
  assert(r2.text.includes(KEPT), 'the next sync did not finish the job: ' + r2.text);
  D = readDrive(g);
  const lib = await libraryOf(B), copy = oneCopy(lib, pa.hash, 'B');
  assert(D.pdfs.get(a.id).hash === pb.hash && D.recs.song.get(a.id).hash === pb.hash && D.pdfs.get(copy.id).hash === pa.hash, 'Drive does not hold B\'s chart for the song and A\'s for the copy');
  assert(where(lib, 'mA').join() === copy.id + ':1', 'A\'s mark is not on the copy: ' + where(lib, 'mA'));
  assert(!/your last sync/.test(await nudge(B)), 'nothing is left to sync: ' + await nudge(B));
  driveSound(g, 'the end');
});

/* g) no `chartAt` on either record: the newer record wins whole, as before, and the other chart is still kept */
const noChartAt = ctx => pair(ctx, async ({A, B, a}) => {
  const p = await makePdf(2, 'keep-g.pdf');
  await newVersionUi(A, a.id, p.file);
  await forget(A, a.id, 'chartAt');
  await sync(A);
  await sleep(50);
  await saveSong(B, a.id, {artist: 'Renamed on B'});
  const rb = await sync(B);
  assert(!rb.text.includes(THERE) && rb.text.includes(KEPT), 'with no chartAt the newer record wins whole, and the other chart is kept: ' + rb.text);
  await sync(A);
  for(const [t, n] of [[A, 'A'], [B, 'B']]){
    const lib = await libraryOf(t);
    assert(lib.songs[a.id].hash === a.hash && lib.songs[a.id].artist === 'Renamed on B', `${n}: the newer record did not win whole`);
    assert(live(lib).some(s => s.archived && s.hash === p.hash && lib.files[s.id] === p.hash), `${n}: the other chart is lost`);
  }
  await upToDate(A); await upToDate(B);
});

/* h) pages past a shorter chart's end and a deleted song's files go to the Drive bin, never deleted */
const bin = ctx => pair(ctx, async ({A, B, b}) => {
  const g = A.google;
  await addMark(A, b.id, 2, 'mPage2');
  await sync(A); await sync(B);
  const p = await makePdf(1, 'keep-h.pdf');
  await newVersionUi(A, b.id, p.file);
  await sync(A);
  assert(inkFiles(g, 'mPage2').some(f => f.trashed && f.appProperties.id === b.id && f.appProperties.p === '2'), 'the page past the new chart\'s end is not in the Drive bin');
  await addMark(A, b.id, 1, 'mNew');
  await sync(A);
  const ofSong = () => [...g.files.values()].filter(f => f.appProperties.id === b.id && ['pdf', 'ink'].includes(f.appProperties.k));
  const files = ofSong().map(f => ({id: f.id, sha: sha256(g.fileBytes(f.id))}));
  assert(files.length >= 2, 'the song has no PDF and page on Drive to begin with');
  await deleteSongUi(A, b.id);
  await sync(A);
  for(const f of files){
    const now = g.files.get(f.id);
    assert(now && now.trashed && sha256(g.fileBytes(f.id)) === f.sha, `a file of the deleted song is not in the bin as it was: ${now ? now.name : f.id}`);
  }
  const patched = () => g.requests.filter(e => e.method === 'PATCH' && files.some(f => e.path.endsWith('/' + f.id))).length;
  const n = patched();
  await upToDate(A);
  assert(patched() === n, 'a second sync touched the files already in the bin');
  await sync(B, {answers: {[b.title]: 'delete'}});
  assert(!ofSong().some(f => !f.trashed), 'a file of the deleted song is back out of the bin, or a new one was made');
  noDeletes(g);
});

/* i) the deletion question says when this tablet has newer marks */
const question = ctx => pair(ctx, async ({A, B, a, b}) => {
  await deleteSongUi(A, a.id); await deleteSongUi(A, b.id);
  await sync(A);
  await sleep(1100);
  await addMark(B, a.id, 1, 'mLate');
  await tapSync(B);
  await waitBox(B, /^Deleted on your other tablet/);
  const rows = await B.page.evaluate(() => [...document.querySelectorAll('.modal .syncdel li')].map(li => ({
    name: li.querySelector('.t').textContent, warn: (li.querySelector('.warnline') || {}).textContent || '', text: li.textContent})));
  const row = s => rows.find(r => r.name === s.title);
  assert(rows.length === 2 && row(a) && row(b), 'the question does not list both songs: ' + JSON.stringify(rows));
  assert(row(a).warn === 'You have newer marks on 1 page here. Delete here removes them too.', 'no warning for the song with newer marks: ' + JSON.stringify(row(a)));
  assert(!row(b).warn && !/newer marks/.test(row(b).text), 'a warning for a song whose marks are all older: ' + JSON.stringify(row(b)));
  const r = await finishSync(B, {answers: {}});
  assert(r.state === 'finished' && marksOn(await libraryOf(B), a.id, 1).includes('mLate'), 'leaving the question alone must delete nothing');
});

/* o) the deletion question says when this tablet has a newer chart than the one the other tablet deleted */
const newerChart = ctx => pair(ctx, async ({A, B, a, b, c}) => {
  await sleep(50);
  const pa = await makePdf(1, 'keep-o-a.pdf'), pb = await makePdf(2, 'keep-o-b.pdf');
  await newVersionUi(B, a.id, pa.file);
  await newVersionUi(B, b.id, pb.file);
  await addMark(B, b.id, 1, 'mOne'); await addMark(B, b.id, 2, 'mTwo');
  await sleep(50);
  await deleteSongUi(A, a.id); await deleteSongUi(A, b.id); await deleteSongUi(A, c.id);
  await sync(A);
  await tapSync(B);
  await waitBox(B, /^Deleted on your other tablet/);
  const rows = await B.page.evaluate(() => [...document.querySelectorAll('.modal .syncdel li')].map(li => ({
    name: li.querySelector('.t').textContent, warn: (li.querySelector('.warnline') || {}).textContent || ''})));
  const warn = s => (rows.find(r => r.name === s.title) || {warn: 'not listed'}).warn;
  assert(warn(a) === 'You have a newer chart here. Delete here removes it too.', 'a newer chart is not said: ' + JSON.stringify(rows));
  assert(warn(b) === 'You have a newer chart here, and newer marks on 2 pages. Delete here removes them too.', 'a newer chart with newer marks is not said: ' + JSON.stringify(rows));
  assert(warn(c) === '', 'a warning for a song with nothing newer here: ' + JSON.stringify(rows));
  const r = await finishSync(B, {answers: {}});
  assert(r.state === 'finished' && (await libraryOf(B)).files[a.id] === pa.hash, 'leaving the question alone must delete nothing');
});

/* a PDF with a newline before its header, which pdf.js opens and the app takes */
async function leadPdf(pages, name){
  const p = await makePdf(pages, name), bytes = Buffer.concat([Buffer.from('\n'), p.bytes]);
  fs.writeFileSync(p.file, bytes);
  return {...p, bytes, hash: sha256(bytes)};
}

/* j) such a chart, only on Drive, is saved before the other tablet's New version replaces it; and the other tablet receives one */
const leading = ctx => pair(ctx, async ({A, B, a, b, fresh}) => {
  const lead = await leadPdf(2, 'keep-j-a.pdf'), other = await makePdf(1, 'keep-j-b.pdf'), sent = await leadPdf(1, 'keep-j-c.pdf');
  await newVersionUi(A, a.id, lead.file); await addMark(A, a.id, 1, 'mA');
  await sync(A);
  await sleep(50);
  await newVersionUi(B, a.id, other.file);
  const rb = await sync(B);
  assert(rb.text.includes(KEPT), 'B did not say it kept the chart Drive had: ' + rb.text);
  const holds = async (t, n) => {
    const lib = await libraryOf(t), copy = oneCopy(lib, lead.hash, n);
    assert(lib.files[copy.id] === lead.hash && where(lib, 'mA').join() === copy.id + ':1', `${n}: the chart with the newline, or its mark, is not whole (${where(lib, 'mA')})`);
    assert(lib.songs[a.id].hash === other.hash && lib.files[a.id] === other.hash, `${n}: the song does not play B's chart`);
    return copy;
  };
  const copy = await holds(B, 'B');
  assert(readDrive(B.google).pdfs.get(copy.id).hash === lead.hash, 'the chart with the newline is not on a live file in Drive');
  const C = await fresh(); await sync(C); await holds(C, 'C');
  await sync(A); await holds(A, 'A');
  /* the other way in: B renames a song whose new chart, with the newline, is on Drive, and receives it */
  await newVersionUi(A, b.id, sent.file);
  await sync(A);
  await sleep(50);
  await saveSong(B, b.id, {artist: 'Renamed on B'});
  const r = await sync(B);
  assert(r.text.includes(THERE) && !/is not a PDF/.test(r.text), 'B did not receive the chart with the newline: ' + r.text);
  await sync(A); await sync(B);
  const LA = await libraryOf(A), LB = await libraryOf(B);
  for(const [lib, n] of [[LA, 'A'], [LB, 'B']]) assert(lib.songs[b.id].hash === sent.hash && lib.files[b.id] === sent.hash && lib.songs[b.id].artist === 'Renamed on B', `${n}: expected the chart with the newline under B's name`);
  same(LA, LB, 'after the syncs');
  await upToDate(A); await upToDate(B);
  driveSound(A.google, 'the end'); noDeletes(A.google);
});

/* k) Google refuses the upload of the saved copy's PDF: the chart it keeps stays where it is on Drive */
const copyRefused = ctx => pair(ctx, async ({A, B, a}) => {
  const pa = await makePdf(2, 'keep-k-a.pdf'), pb = await makePdf(2, 'keep-k-b.pdf'), g = B.google;
  await newVersionUi(A, a.id, pa.file); await addMark(A, a.id, 1, 'mA');
  await sync(A);
  await sleep(50);
  await newVersionUi(B, a.id, pb.file);
  const file = readDrive(g).pdfs.get(a.id).fileId;
  g.failNext(400, {reason: 'badRequest', match: e => e.by === 'B' && e.kind === 'upload' && e.method === 'POST'});
  const r1 = await sync(B);
  const refused = g.requests.filter(e => e.status === 400);
  assert(refused.length === 1 && /"k":"pdf"/.test(refused[0].body) && !refused[0].body.includes(`"id":"${a.id}"`), 'the request refused was not the upload of the copy\'s PDF');
  assert(r1.text.includes(WAITS), 'the song was not listed as waiting: ' + r1.text);
  let D = readDrive(g);
  assert(!g.files.get(file).trashed && D.pdfs.get(a.id).fileId === file && sha256(g.fileBytes(file)) === pa.hash, 'the chart Drive held was replaced though its copy never went up');
  assert(D.recs.song.get(a.id).hash === pa.hash, 'the record went up though its PDF did not');
  assert(/your last sync/.test(await nudge(B)), 'a song that waits is a change still to sync: ' + await nudge(B));
  await sync(B);
  D = readDrive(g);
  const lib = await libraryOf(B), copy = oneCopy(lib, pa.hash, 'B');
  assert(D.pdfs.get(a.id).hash === pb.hash && D.recs.song.get(a.id).hash === pb.hash && D.pdfs.get(copy.id).hash === pa.hash, 'the next sync did not finish the job');
  assert(where(lib, 'mA').join() === copy.id + ':1', 'A\'s mark is not on the copy: ' + where(lib, 'mA'));
  assert(!/your last sync/.test(await nudge(B)), 'nothing is left to sync: ' + await nudge(B));
  driveSound(g, 'the end');
});

/* l) B's sync was under way when A's New version went up: its pages of the old chart land on Drive afterwards, one of them past the
   new chart's end. They are planted as B holds them. */
const lateMarks = ctx => pair(ctx, async ({A, B, b, fresh}) => {
  const g = A.google, ids = ['mLate1', 'mLate2'];
  await addMark(A, b.id, 1, 'm1'); await addMark(A, b.id, 2, 'm2');
  await sync(A); await sync(B);
  await addMark(B, b.id, 1, ids[0]); await addMark(B, b.id, 2, ids[1]);
  const pages = [await pageOf(B, b.id + ':1'), await pageOf(B, b.id + ':2')];
  const p = await makePdf(1, 'keep-l.pdf');
  await newVersionUi(A, b.id, p.file);
  await sync(A);
  const planted = pages.map((rec, i) => {
    const now = readMarks(g).files.get(b.id + ':' + (i + 1));
    if(now) now.trashed = true;
    return plantPage(g, b.id, i + 1, rec, {props: {h: b.hash}});
  });
  const were = planted.map(id => sha256(g.fileBytes(id)));
  const r = await sync(A);
  assert(r.text.includes('Saved marks from your other tablet on 2 archived pages.'), 'A did not say it saved the late marks: ' + r.text);
  const holds = async (t, n) => {
    const lib = await libraryOf(t), copy = oneCopy(lib, b.hash, n);
    ids.forEach((id, i) => assert(where(lib, id).join() === `${copy.id}:${i + 1}`, `${n}: ${id} is at ${where(lib, id)}, not on the archived copy`));
    assert(marksOn(lib, b.id, 1).length === 0, `${n}: the new chart has marks of the old one: ${marksOn(lib, b.id, 1)}`);
    return copy;
  };
  const copy = await holds(A, 'A');
  const D = readMarks(g);
  ids.forEach((id, i) => assert(liveIds(D.pages.get(`${copy.id}:${i + 1}`)).includes(id), `${id} did not go up with the copy in the same sync`));
  assert(planted.every((id, i) => g.files.get(id).trashed && sha256(g.fileBytes(id)) === were[i]), 'the late files should be in the Drive bin as they were');
  assert(D.h.get(b.id + ':1') === p.hash && !D.pages.get(b.id + ':2'), 'the song\'s own page was not put back, or a page past its end is left');
  assert(!/your last sync/.test(await nudge(A)), 'nothing is left to sync: ' + await nudge(A));
  await upToDate(A);
  const C = await fresh(); await sync(C); await holds(C, 'C');
  driveSound(g, 'the end'); noDeletes(g);
});

/* m) two tablets in step with marks on two pages; A takes New version. First history: A's sync is cut off exactly between the two
   pages of the archived copy. Second (another pair): A's sync finishes, and Drive refuses B the copy's second page once. Either way
   B, which has the old chart, must not take the copy's missing page for an erase. */
async function cutCopy(ctx){
  for(const how of ['cut', 'refused']) await pair(ctx, async ({A, B, b, fresh}) => {
    const g = A.google;
    await addMark(A, b.id, 1, 'm1'); await addMark(A, b.id, 2, 'm2');
    await sync(A); await sync(B);
    const p = await makePdf(2, `keep-m-${how}.pdf`);
    await newVersionUi(A, b.id, p.file);
    const copy = oneCopy(await libraryOf(A), b.hash, 'A');
    if(how === 'cut'){
      let cut = false;
      const host = 'https://www.googleapis.com/**';
      await A.page.route(host, route => {
        if((route.request().postData() || '').includes(`ink-${copy.id}-2.json`)) cut = true;
        return cut ? route.abort('internetdisconnected') : route.fallback();
      });
      const r = await syncTap(A);
      assert(cut && r.state !== 'finished', `A's sync was not cut at the copy's second page: ${r.state} ${r.text}`);
      await A.page.unroute(host);
      const D = readMarks(g);
      assert(liveIds(D.pages.get(copy.id + ':1')).includes('m1') && !D.pages.has(copy.id + ':2'), 'the cut is not between the copy\'s two pages: ' + [...D.pages.keys()]);
      assert([1, 2].every(n => D.h.get(`${b.id}:${n}`) === b.hash && liveIds(D.pages.get(`${b.id}:${n}`)).includes('m' + n)),
        'a page of the old chart was replaced in Drive before the archived copy held its marks there');
      await sync(B);
    }else{
      await sync(A);
      const file = readMarks(g).files.get(copy.id + ':2').id;
      g.failNext(400, {reason: 'badRequest', match: e => e.by === 'B' && e.kind === 'download' && e.path.endsWith('/' + file)});
      const rb = await sync(B);
      assert(!g.faults.length, 'B never asked for the copy\'s second page: ' + rb.text);
      await sync(B);
    }
    await sync(A); await sync(B);
    const C = await fresh(); await sync(C);
    for(const [t, n] of [[A, 'A'], [B, 'B'], [C, 'a fresh tablet']]){
      const lib = await libraryOf(t), kept = oneCopy(lib, b.hash, `${how}, ${n}`);
      for(const i of [1, 2]) assert(where(lib, 'm' + i).join() === `${kept.id}:${i}`, `${how}, ${n}: m${i} is at [${where(lib, 'm' + i)}], not live on page ${i} of the archived copy`);
    }
    await upToDate(A); await upToDate(B);
    driveSound(g, how); noDeletes(g);
  });
}

/* n) A erases a mark on page 2 (not synced) and takes a New version of one page: Drive's page 2 still shows the mark live */
const erasedDropped = ctx => pair(ctx, async ({A, B, b, fresh}) => {
  const g = A.google;
  await addMark(A, b.id, 1, 'm1'); await addMark(A, b.id, 2, 'm2');
  await sync(A); await sync(B);
  await eraseIds(A, b.id, 2, ['m2']);
  const erased = await pageOf(A, b.id + ':2');
  const p = await makePdf(1, 'keep-n.pdf');
  await newVersionUi(A, b.id, p.file);
  const copy = oneCopy(await libraryOf(A), b.hash, 'A');
  assert(JSON.stringify((await pageOf(A, copy.id + ':2') || {}).strokes) === JSON.stringify(erased.strokes), 'the archived copy does not carry the page\'s erase marker: ' + JSON.stringify(await pageOf(A, copy.id + ':2')));
  await sync(A); await sync(B); await sync(A);
  const C = await fresh(); await sync(C);
  for(const [t, n] of [[A, 'A'], [B, 'B'], [C, 'a fresh tablet']]){
    const lib = await libraryOf(t);
    assert(!where(lib, 'm2').length, `${n}: the erased mark came back at ${where(lib, 'm2')}`);
    assert(where(lib, 'm1').join() === copy.id + ':1' && markerIds(lib.ink[copy.id + ':2']).join() === 'm2', `${n}: the copy holds m1 at [${where(lib, 'm1')}], page 2 ${JSON.stringify(lib.ink[copy.id + ':2'])}`);
  }
  const D = readMarks(g);
  assert(markerIds(D.pages.get(copy.id + ':2')).join() === 'm2' && !D.pages.has(b.id + ':2'), 'Drive: ' + JSON.stringify([...D.pages]));
  await upToDate(A); await upToDate(B);
  driveSound(g, 'the end'); noDeletes(g);
});

export const loops = [
  {name: 'sync keep a: a New version synced, then a rename on the other tablet: both play the new chart with the new name, the old chart in Archived once, and it is said; Copy song carries neither chartAt nor copyOf', run: laterEdit},
  {name: 'sync keep b: a New version not synced yet, an edit synced meanwhile: the new chart stays with the newer details, the other tablet\'s old marks go on the old copy', run: earlierChart},
  {name: 'sync keep c: two New versions of one song: the chart and marks only Drive held are in Archived, on Drive and on a fresh tablet', run: twoVersions},
  {name: 'sync keep d: marks only Drive held go on this tablet\'s own old copy; the old page file goes to the bin, never written over', run: unseenMarks},
  {name: 'sync keep e: a mark erased just before New version stays erased; a copy with no copyOf is known by its marks', run: erasedStays},
  {name: 'sync keep f: Drive\'s chart cannot be downloaded: nothing of it is replaced, the song waits, the next sync finishes', run: waits},
  {name: 'sync keep g: with no chartAt the newer record wins whole and the other chart is kept', run: noChartAt},
  {name: 'sync keep h: pages past a shorter chart and a deleted song\'s files go to the Drive bin, nothing is deleted for good', run: bin},
  {name: 'sync keep i: the deletion question warns of newer marks here, and only then', run: question},
  {name: 'sync keep o: the deletion question says when this tablet has a newer chart, alone or with newer marks, and only then', run: newerChart},
  {name: 'sync keep j: a PDF with a newline before its header is saved, not written over, and is received by the other tablet', run: leading},
  {name: 'sync keep k: the saved copy\'s upload is refused once: the song waits with Drive\'s chart as it was, the next sync finishes', run: copyRefused},
  {name: 'sync keep l: marks drawn on the old chart that reach Drive after the New version end on its archived copy, then the files go to the bin', run: lateMarks},
  {name: 'sync keep m: a sync cut off between the archived copy\'s two pages, or a page of it refused to the other tablet: both marks stay live on the copy on both and on a fresh tablet', run: cutCopy},
  {name: 'sync keep n: a mark erased before a New version that drops its page stays erased, and the archived copy carries the erase marker', run: erasedDropped},
];
