/*
 * The report's "changed on both tablets" line: "sync both a" .. "sync both e". Two real tablets on the stand-in Drive.
 * What decides it is what the tablet and Drive last AGREED on (localStorage ss-sync-agreed), not when this tablet last synced,
 * and the line is in the report of a run that stopped or failed exactly when that run had already replaced something.
 *
 *   a  an edit made offline, the other tablet edits its older copy: said, whichever tablet syncs first, and said once
 *   b  a sync cut off or stopped right after it replaced something says so; cut off before, it does not
 *   c  not a change on both: a restored old backup, Delete here, Keep, a new chart with newer details (said its own way)
 *   d  with no record of what was agreed (deleted, another Drive folder, damaged) the older rule; a full storage fails no sync
 *      and keeps no stale record that would call later one-sided edits changes on both
 *   e  random edits, syncs and cut-off syncs on two tablets against a model of what each side last agreed on
 *   f  Drive took an upload and its answer was lost: the next sync names what was replaced, and calls no later edit a change on both
 *   g  a second tab whose sync fails after the first one synced leaves the record of what was agreed alone
 *   h  a second tab that goes on after the first one synced reads what was agreed again: no false "changed on both"
 */
import {assert, sleep, backupNow, restoreZip, idbAll} from './harness.mjs';
import {syncTap, tapSync, finishSync, libraryOf, readDrive, reportCounts} from './sync-two.mjs';
import {startPair, roles, addCopies, deleteSongUi, waitBox, pageErrors} from './sync-kit.mjs';
import {canon} from './sync-model.mjs';
import {makePdf, newVersionUi} from './sync-ink-kit.mjs';

const KEY = 'ss-sync-agreed';
const noErrors = (...ts) => { for(const t of ts){ const e = pageErrors(t); assert(!e.length, `${t.name}: page errors: ${e.join(' | ')}`); } };
const both = r => reportCounts(r.text).both;
const fin = async (t, what, opts) => { const r = await syncTap(t, opts); assert(r.state === 'finished', `${what}: the sync did not finish: ${r.title}: ${r.text.slice(0, 500)}`); return r; };
/* The report names exactly this one record as changed on both, from the side given. */
const says = (r, name, from, what) => {
  const want = `1 changed on both tablets (the newer one was kept: '${name}' ${from === 'here' ? 'from here' : 'from your other tablet'}).`;
  assert(both(r) === want, `${what}: the report should say "${want}"; it says "${both(r)}" in "${r.text.slice(0, 500)}"`);
};
const quiet = (r, what) => assert(!both(r), `${what}: nothing was changed on both tablets, but the report says "${both(r)}"`);

/* An edit made as the app makes one: a break added at the end of a setlist; a collection renamed; a song's artist. */
const note = (t, id, name) => t.page.evaluate(async ({id, name}) => {
  const st = await import('./js/store.js'); await st.load();
  const s = structuredClone(st.state.sets.find(x => x.id === id));
  s.items.push({type: 'break', id: 'b' + name.replace(/\W/g, ''), name});
  await st.saveSet(s); await st.load();
}, {id, name});
const notes = async (t, id) => (await libraryOf(t)).sets[id].items.filter(i => i.type === 'break').map(i => i.name);
const renameColl = (t, id, name) => t.page.evaluate(async ({id, name}) => {
  const st = await import('./js/store.js'), c = await st.get('colls', id);
  await st.putAll([{store: 'colls', key: id, value: {...c, name, updated: st.stamp(c)}}]); await st.load();
}, {id, name});
const artist = (t, id, value) => t.page.evaluate(async ({id, value}) => {
  const st = await import('./js/store.js'); await st.load();
  const s = structuredClone(st.state.songs.find(x => x.id === id));
  s.artist = value; await st.saveSong(s); await st.load();
}, {id, value});
const lsGet = (t, k) => t.page.evaluate(k => localStorage.getItem(k), k);
const lsSet = (t, k, v) => t.page.evaluate(([k, v]) => v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v), [k, v]);

async function withPair(ctx, fn){
  const {A, B} = await startPair(ctx);
  try{ await fn(A, B); noErrors(A, B); }
  finally { await A.close(); await B.close(); }
}

/* ---------- a: Friday at the gig, Monday on the other tablet ---------- */
async function loopStory(ctx){
  await withPair(ctx, async (A, B) => {
    const {gig, reh} = roles(await libraryOf(A));
    /* the tablet with the older edit syncs first: the other one is the only one that can say it */
    await note(A, gig.id, 'friday one');
    quiet(await fin(B, 'Saturday, B'), 'Saturday, B (nothing to do)');
    quiet(await fin(A, 'Sunday, A'), 'Sunday, A (its edit goes up)');
    await note(B, gig.id, 'monday one');
    says(await fin(B, 'Monday, B'), gig.name, 'here', 'Monday, B (it replaces the Friday edit on Drive, made before B last synced)');
    quiet(await fin(A, 'Tuesday, A'), 'Tuesday, A (it gets B\'s version; it was said once, on B)');
    assert(!(await notes(A, gig.id)).includes('friday one') && (await notes(A, gig.id)).includes('monday one'), 'the newer setlist is not what A holds');
    /* the tablet with the newer edit syncs first: the other one says it when it takes that version */
    await note(A, reh.id, 'friday two');
    await note(B, reh.id, 'monday two');
    quiet(await fin(B, 'B first'), 'B syncs first (Drive is as both left it)');
    says(await fin(A, 'A second'), reh.name, 'there', 'A syncs second');
    const last = await fin(B, 'B again');
    assert(/Everything is up to date/.test(last.text), 'B has something to do after both synced: ' + last.text);
    /* one side only */
    await note(A, gig.id, 'only a');
    quiet(await fin(A, 'A sends'), 'a change on one tablet, sent');
    quiet(await fin(B, 'B gets'), 'a change on one tablet, received');
    /* what is kept: per tablet, by record, for this Drive folder */
    const kept = JSON.parse(await lsGet(A, KEY)), home = readDrive(A.google).home.id, u = (await libraryOf(A)).sets[gig.id].updated;
    assert(kept.home === home && kept.at['set:' + gig.id] === u, `ss-sync-agreed does not hold this folder and the setlist's time: ${JSON.stringify(kept).slice(0, 300)}`);
  });
}

/* ---------- b: cut off, stopped ---------- */
/* Fails (401) the nth request of tablet `by` that `match` accepts. */
function failAt(g, by, match, nth = 1){
  let n = 0;
  g.failNext(401, {match: e => e.by === by && match(e) && ++n === nth});
}
const isUpload = e => e.kind === 'upload';
async function cut(t, what){
  const r = await syncTap(t);
  t.google.faults.length = 0;
  assert(r.state === 'failed' && /sign-in ran out/.test(r.text), `${what}: the sync was not cut off: ${r.title}: ${r.text.slice(0, 400)}`);
  return r;
}
async function loopCut(ctx){
  await withPair(ctx, async (A, B) => {
    const g = A.google, {gig} = roles(await libraryOf(A));
    /* 1. replaced here by a download, then an upload of something else fails */
    await note(B, gig.id, 'b older'); await note(A, gig.id, 'a newer');
    await fin(A, 'A');
    await addCopies(B, 1, 'ct');
    failAt(g, 'B', isUpload);
    const r1 = await cut(B, '1: download, then cut');
    assert((await notes(B, gig.id)).includes('a newer'), '1: the setlist was not replaced on B (the test is wrong)');
    says(r1, gig.name, 'there', '1: cut off after the setlist here was replaced');
    quiet(await fin(B, '1: again'), '1: the next Sync (it was said already)');
    await fin(A, 'A');

    /* 2. replaced on Drive by an upload, then the next upload fails */
    await renameColl(A, 'cband', 'Band older'); await fin(A, 'A');
    await renameColl(B, 'cband', 'Band newer');
    await addCopies(B, 1, 'cu');
    failAt(g, 'B', isUpload, 2);
    const r2 = await cut(B, '2: upload, then cut');
    assert(readDrive(g).recs.coll.get('cband').name === 'Band newer', '2: Drive\'s collection was not replaced (the test is wrong)');
    says(r2, 'Band newer', 'here', '2: cut off after Drive\'s version was replaced');
    quiet(await fin(B, '2: again'), '2: the next Sync (it was said already)');
    await fin(A, 'A');

    /* 3. cut BEFORE the replacement: nothing is said, and the next run says it */
    await note(B, gig.id, 'b older 3'); await note(A, gig.id, 'a newer 3'); await fin(A, 'A');
    failAt(g, 'B', e => e.kind === 'download');
    const r3 = await cut(B, '3: cut before the download');
    assert((await notes(B, gig.id)).includes('b older 3'), '3: the setlist was replaced (the test is wrong)');
    quiet(r3, '3: cut off before anything was replaced');
    says(await fin(B, '3: again'), gig.name, 'there', '3: the next Sync');
    await fin(A, 'A');

    /* 4. the same for an upload Drive did not take */
    await renameColl(A, 'cband', 'Band four old'); await fin(A, 'A');
    await renameColl(B, 'cband', 'Band four');
    failAt(g, 'B', isUpload);
    const r4 = await cut(B, '4: the upload refused');
    assert(readDrive(g).recs.coll.get('cband').name === 'Band four old', '4: Drive took the upload (the test is wrong)');
    quiet(r4, '4: Drive did not take the upload');
    says(await fin(B, '4: again'), 'Band four', 'here', '4: the next Sync');
    await fin(A, 'A');

    /* 5. Stop, pressed after the replaced record was written */
    await renameColl(B, 'cband', 'Band five old'); await renameColl(A, 'cband', 'Band five');
    await addCopies(A, 3, 'st'); await fin(A, 'A');
    g.latency = 600;
    await tapSync(B);
    await waitBox(B, /^Syncing/);
    const end = Date.now() + 30000;
    while(!/Getting [2-9] of/.test(await B.page.locator('.modal p[role=status]').textContent().catch(() => ''))){ assert(Date.now() < end, '5: the box never said "Getting 2 of"'); await sleep(40); }
    await B.page.locator('.modal').last().getByRole('button', {name: 'Stop', exact: true}).click();
    const r5 = await finishSync(B);
    g.latency = 0;
    assert(r5.state === 'stopped', '5: Stop did not stop the sync: ' + r5.text);
    assert((await libraryOf(B)).colls.cband.name === 'Band five', '5: the collection was not replaced before the Stop (the test is wrong)');
    says(r5, 'Band five old', 'there', '5: stopped after the collection here was replaced');
    quiet(await fin(B, '5: again'), '5: the next Sync');
  });
}

/* ---------- c: what only looks like a change on both ---------- */
async function loopNot(ctx){
  await withPair(ctx, async (A, B) => {
    const {a, b, gig} = roles(await libraryOf(A));
    /* a restored old backup, the other tablet unchanged since */
    const old = await backupNow(B.page);
    await note(A, gig.id, 'after the backup'); await fin(A, 'A'); await fin(B, 'B');
    await restoreZip(B.page, old.file);
    assert(!(await notes(B, gig.id)).includes('after the backup'), 'the restore did not bring the old setlist back (the test is wrong)');
    quiet(await fin(B, 'B after a restore'), 'after a restore of an old backup');
    assert((await notes(B, gig.id)).includes('after the backup'), 'Drive\'s newer setlist did not come back after the restore');
    await fin(A, 'A');

    /* the same, when the other tablet HAS changed it since this one last synced */
    await note(A, gig.id, 'since B synced'); await fin(A, 'A');
    await restoreZip(B.page, old.file);
    quiet(await fin(B, 'B after a restore, A moved on'), 'after a restore of an old backup, with a newer version on Drive');
    assert((await notes(B, gig.id)).includes('since B synced'), 'Drive\'s newer setlist did not come down after the restore');
    await fin(A, 'A');

    /* Delete here edits a setlist this tablet changed (and Drive did not) */
    await B.page.evaluate(async () => { const st = await import('./js/store.js'), t = Date.now(); await st.saveSet({id: 'sonlyb', name: 'Only B', created: t, colls: [], items: []}); await st.load(); });
    await fin(B, 'B'); await fin(A, 'A');
    await B.page.evaluate(async id => { const st = await import('./js/store.js'); await st.load(); const s = structuredClone(st.state.sets.find(x => x.id === 'sonlyb')); s.items.push({type: 'song', id}); await st.saveSet(s); }, a.id);
    await deleteSongUi(A, a.id); await fin(A, 'A');
    const del = await fin(B, 'B, Delete here', {answers: {[a.title]: 'delete'}});
    assert(del.asked.length === 1 && !(await libraryOf(B)).sets.sonlyb.items.length, 'Delete here did not happen: ' + del.text);
    quiet(del, 'Delete here in a run that also sends a setlist edited here');
    quiet(await fin(A, 'A'), 'A after Delete here on B');

    /* Keep */
    await deleteSongUi(A, b.id); await fin(A, 'A');
    const keep = await fin(B, 'B, Keep', {answers: {[b.title]: 'keep'}});
    assert(keep.asked.length === 1 && readDrive(B.google).recs.song.get(b.id).deleted !== true, 'Keep did not happen: ' + keep.text);
    quiet(keep, 'Keep'); quiet(await fin(A, 'A'), 'A after Keep on B');

    /* a new chart on A, newer details on B: the song has its own line, not a second one here or at the next run */
    await addCopies(A, 2, 'mx'); await fin(A, 'A'); await fin(B, 'B');
    const one = await makePdf(1, 'both-mix-1.pdf'), two = await makePdf(1, 'both-mix-2.pdf');
    await newVersionUi(A, 'cpmx0', one.file); await fin(A, 'A');
    await artist(B, 'cpmx0', 'details from B');
    const m = await fin(B, 'B, the mix');
    assert(/changed on both tablets\. It plays the newer chart/.test(m.text), 'the two were not mixed (the test is wrong): ' + m.text);
    quiet(m, 'a new chart and newer details (the song has its own line)');
    await fin(A, 'A');
    /* the same, cut off after the mix was written and before it went up */
    await newVersionUi(A, 'cpmx1', two.file); await fin(A, 'A');
    await artist(B, 'cpmx1', 'details from B');
    failAt(B.google, 'B', isUpload);
    const m2 = await cut(B, 'the mix, cut off');
    assert(/changed on both tablets\. It plays the newer chart/.test(m2.text), 'the cut run did not write the mix (the test is wrong): ' + m2.text);
    quiet(m2, 'the cut run of the mix');
    quiet(await fin(B, 'B, the mix goes up'), 'the run that sends the mix (it was said already)');
  });
}

/* ---------- d: no record of what was agreed ---------- */
async function loopFallback(ctx){
  await withPair(ctx, async (A, B) => {
    const g = A.google, {gig} = roles(await libraryOf(A));
    let n = 0;
    /* The older rule says it here: A's edit is newer than A's last sync and loses to B's. */
    const lose = async (plant, what) => {
      n++;
      await note(A, gig.id, 'lose a' + n); await note(B, gig.id, 'lose b' + n);
      await fin(B, what + ': B');
      await plant();
      says(await fin(A, what), gig.name, 'there', what);
      await fin(B, what + ': B after');
    };
    const home = readDrive(g).home.id, mine = async () => (await libraryOf(A)).sets[gig.id].updated;
    await lose(() => lsSet(A, KEY, null), 'the record deleted');
    /* a record for another folder that would say A changed nothing */
    await lose(async () => lsSet(A, KEY, JSON.stringify({home: 'another-folder', at: {['set:' + gig.id]: await mine()}})), 'a record of another Drive folder');
    for(const [what, text] of [['not JSON', 'not json{'], ['null', 'null'], ['a number', '42'], ['no list', JSON.stringify({home})],
      ['a list that is null', JSON.stringify({home, at: null})], ['a list that is text', JSON.stringify({home, at: 'abc'})],
      ['a time that is no number', JSON.stringify({home, at: {['set:' + gig.id]: 'soon', ['coll:cband']: null}})]])
      await lose(() => lsSet(A, KEY, text), 'a damaged record (' + what + ')');

    /* The older rule does NOT say it here: B replaces on Drive an edit older than B's last sync. With no record that is what is used. */
    await note(A, gig.id, 'older a'); await fin(B, 'B'); await fin(A, 'A'); await note(B, gig.id, 'older b');
    await lsSet(B, KEY, null);
    quiet(await fin(B, 'no record, the older rule'), 'with no record, an edit older than the last sync (the older rule)');
    assert(JSON.parse(await lsGet(B, KEY)).home === home, 'the record was not made again');

    /* a full storage: the record cannot be written, and the sync finishes all the same */
    await note(B, gig.id, 'full storage');
    await B.page.evaluate(KEY => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function(k, v){ if(k === KEY){ window.__refused = (window.__refused || 0) + 1; throw new DOMException('full', 'QuotaExceededError'); } return set.call(this, k, v); }; }, KEY);
    await fin(B, 'a full storage');
    assert(await B.page.evaluate(() => window.__refused > 0), 'nothing tried to write the record (the test is wrong)');
    /* only B edits from here on: a record left over from before the storage filled would call each of these a change on both */
    for(const k of [1, 2, 3]){
      await note(B, gig.id, 'full storage ' + k);
      quiet(await fin(B, 'a full storage, edit ' + k), 'a full storage, a change on one tablet only (' + k + ')');
    }
    assert(await lsGet(B, KEY) === null, 'the record that could not be written again is still there');
  });
}

/* ---------- e: random histories ---------- */
function rng(seed){
  let a = seed >>> 0;
  const r = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  r.int = n => Math.floor(r() * n);
  return r;
}
/* One sync without the screen (the tablet is signed in already): what rep.both holds, however the run ended. */
const runSync = t => t.page.evaluate(async () => {
  const {runSync} = await import('./js/sync.js'), {tuning} = await import('./js/drive.js');
  tuning.pauseMs = 1;
  try{ const rep = await runSync(); return {ok: true, both: rep.both}; }
  catch(e){ return {ok: false, why: String((e.cause && e.cause.message) || e.message), both: (e.report && e.report.both) || []}; }
});
async function loopRandom(ctx){
  const seed = ctx.opts.seed, R = rng(seed * 7919 + 3), SYNCS = 140;
  await withPair(ctx, async (A, B) => {
    const g = A.google, T = {A, B}, ids = [0, 1, 2, 3, 4, 5].map(i => 'shist' + i), name = id => 'Hist ' + id.slice(5);
    await A.page.evaluate(async ids => {
      const st = await import('./js/store.js'), t = Date.now();
      await st.putAll(ids.map(id => ({store: 'sets', key: id, value: {id, name: 'Hist ' + id.slice(5), items: [], colls: [], created: t, updated: t}}))); await st.load();
    }, ids);
    await fin(A, 'setup A'); await fin(B, 'setup B');
    const local = async t => { const all = await idbAll(t.page, 'sets'); return new Map(ids.map(id => [id, all[id]])); };
    const onDrive = () => { const recs = readDrive(g).recs.set; return new Map(ids.map(id => [id, recs.get(id)])); };
    /* base[tablet][id]: the content that tablet and Drive last both had */
    const base = {};
    for(const t of [A, B]) base[t.name] = new Map([...(await local(t))].map(([id, r]) => [id, canon(r)]));
    const count = {clashes: 0, cutSaid: 0, cutNotSaid: 0}, log = [];
    let edits = 0;
    for(let step = 0; step < SYNCS; step++){
      for(let k = R.int(4); k > 0; k--){
        const t = R() < .5 ? A : B, id = ids[R.int(ids.length)];
        await note(t, id, `edit ${++edits}`); log.push(`${t.name} edits ${name(id)}`);
      }
      const t = R() < .5 ? A : B, isCut = R() < .35, at = 4 + R.int(12);
      const L0 = await local(t), D0 = onDrive();
      if(isCut){ let n = 0; g.failNext(599, {match: e => { if(e.by === t.name && ++n === at) g.offline = true; return false; }}); }
      const r = await runSync(t);
      g.offline = false; g.faults.length = 0;
      const L1 = await local(t), D1 = onDrive();
      log.push(`${t.name} syncs${isCut ? `, cut after request ${at}` : ''}: ${r.ok ? 'ok' : r.why}; named ${r.both.map(x => x.name + ' ' + x.kept).join(', ') || 'nothing'}`);
      const where = () => `seed ${seed}, sync ${step}:\n    ${log.slice(-14).join('\n    ')}\n    replay: node tools/loops.mjs --only "sync both e" --seed ${seed}`;
      assert(r.ok || isCut, `a sync with no fault failed. ${where()}`);
      /* changed on both since they last agreed, and this run threw one version away */
      const clash = ids.filter(id => { const l = canon(L0.get(id)), d = canon(D0.get(id)), was = base[t.name].get(id); return l !== d && l !== was && d !== was; });
      const gone = clash.filter(id => canon(L1.get(id)) !== canon(L0.get(id)) || canon(D1.get(id)) !== canon(D0.get(id)));
      const want = gone.map(id => `${name(id)} ${L0.get(id).updated > D0.get(id).updated ? 'here' : 'there'}`).sort();
      const got = r.both.map(x => `${x.name} ${x.kept}`).sort();
      assert(JSON.stringify(got) === JSON.stringify(want), `the report named [${got.join(', ')}]; changed on both and replaced: [${want.join(', ')}]. ${where()}`);
      count.clashes += gone.length;
      if(isCut && gone.length) count.cutSaid++;
      if(isCut && clash.length > gone.length) count.cutNotSaid++;
      for(const id of ids) if(canon(L1.get(id)) === canon(D1.get(id))) base[t.name].set(id, canon(L1.get(id)));
    }
    if(ctx.opts.verbose) console.log('    ' + JSON.stringify(count));
    assert(seed !== 1 || (count.clashes >= 40 && count.cutSaid >= 3 && count.cutNotSaid >= 3), 'the random histories did not reach enough cases: ' + JSON.stringify(count));
  });
}

/* ---------- f: the upload arrived, the answer did not ---------- */
const uploadOf = (by, id) => e => e.by === by && e.kind === 'upload' && !!e.body && e.body.includes(`"id":"${id}"`);
async function lostAnswer(t, what){
  const r = await syncTap(t);
  assert(r.state === 'failed' && /connection to Google was lost/.test(r.text), `${what}: the answer was not lost: ${r.title}: ${r.text.slice(0, 400)}`);
  assert(!t.google.lost.length, `${what}: the fault did not fire`);
  return r;
}
const waiting = async t => Object.keys(JSON.parse(await lsGet(t, KEY)).out || {});
async function loopLost(ctx){
  await withPair(ctx, async (A, B) => {
    const g = A.google, {gig, reh} = roles(await libraryOf(A));
    const onDrive = id => readDrive(g).recs.set.get(id).items.filter(i => i.type === 'break').map(i => i.name);
    /* one tablet's own edit: the next one must not be called a change on both */
    await note(A, gig.id, 'v1');
    A.google.loseAnswerNext({match: uploadOf('A', gig.id)});
    await lostAnswer(A, 'v1');
    assert(onDrive(gig.id).includes('v1'), 'Drive did not take v1 (the test is wrong)');
    await note(A, gig.id, 'v2');
    quiet(await fin(A, 'v2'), 'only A edited, after an upload whose answer was lost');
    assert(!(await waiting(A)).length, 'the note stayed after Drive answered');
    await fin(B, 'B');

    /* the lost upload replaced the other tablet's edit: the next sync says it, once */
    await note(B, reh.id, 'from B'); await fin(B, 'B sends');
    await sleep(50); await note(A, reh.id, 'from A');
    A.google.loseAnswerNext({match: uploadOf('A', reh.id)});
    quiet(await lostAnswer(A, 'from A'), 'the run whose answer was lost');
    assert(!onDrive(reh.id).includes('from B'), 'B\'s edit is still on Drive (the test is wrong)');
    says(await fin(A, 'A again'), reh.name, 'here', 'the sync after the answer was lost');
    quiet(await fin(A, 'A once more'), 'it was said already');
    quiet(await fin(B, 'B gets it'), 'B takes A\'s version');

    /* a note whose upload Drive then does not hold is dropped, and says nothing */
    await note(A, gig.id, 'w1');
    A.google.loseAnswerNext({match: uploadOf('A', gig.id)});
    await lostAnswer(A, 'w1');
    await fin(B, 'B gets w1'); await note(B, gig.id, 'w2'); await fin(B, 'B sends w2');
    await syncTap(A);
    assert(!(await waiting(A)).length, 'a note outlived its use: Drive holds another version');

    /* what comes back from storage goes into the report: only a line of the right shape, and never as markup */
    const plant = async clash => {
      const m = JSON.parse(await lsGet(A, KEY)), u = (await libraryOf(A)).sets[gig.id].updated;
      const c = [...g.files.values()].find(f => !f.trashed && f.appProperties.k === 'set' && f.appProperties.id === gig.id).appProperties.c;
      m.out = {['set:' + gig.id]: {u, c, clash}};
      await lsSet(A, KEY, JSON.stringify(m));
    };
    await fin(A, 'A in step');
    for(const clash of [{kind: 'set', name: {toString: 'no'}, kept: 'here'}, {kind: 'set'}, 'text', null]){
      await plant(clash);
      quiet(await fin(A, 'a damaged note'), 'a damaged note ' + JSON.stringify(clash));
    }
    await plant({kind: 'set', name: '<img src=x onerror="window.__ran=1">', kept: 'here'});
    says(await fin(A, 'a note with markup'), '<img src=x onerror="window.__ran=1">', 'here', 'a note with markup in the name');
    assert(!(await A.page.evaluate(() => window.__ran)), 'the name from storage ran as markup');
  });
}

/* ---------- g: two tabs ---------- */
async function loopTabs(ctx){
  await withPair(ctx, async (A, B) => {
    const {gig, spare} = roles(await libraryOf(A));
    await B.page.evaluate(async id => { const st = await import('./js/store.js'), d = await import('./js/deleteops.js'); await st.putAll(await d.deleteOps('set', id)); await st.load(); }, spare.id);
    await fin(B, 'B sends a deletion');
    /* a second tab of tablet A stands at the deletion question while the first tab syncs */
    const page = await A.context.newPage();
    await page.goto(ctx.base); await page.waitForSelector('#libList [data-open]');
    const T2 = {...A, page};
    const box = await tapSync(T2);
    assert(/^Deleted on your other tablet/.test(box.title), 'the second tab is not at the deletion question: ' + box.title);
    await note(A, gig.id, 'x1'); await fin(A, 'tab 1');
    /* the second tab then fails before it looks again */
    A.google.failNext(401, {match: e => e.by === 'A'});
    await page.locator('.modal').last().getByRole('button', {name: 'Done', exact: true}).click();
    const r = await finishSync(T2);
    assert(r.state === 'failed', 'the second tab did not fail: ' + r.title + ': ' + r.text.slice(0, 300));
    await page.close();
    await note(A, gig.id, 'x2');
    quiet(await fin(A, 'tab 1 again'), 'only this tablet edited, after another tab\'s sync failed');
  });
}

async function loopTabsGoOn(ctx){
  await withPair(ctx, async (A, B) => {
    const {gig, spare} = roles(await libraryOf(A));
    await B.page.evaluate(async id => { const st = await import('./js/store.js'), d = await import('./js/deleteops.js'); await st.putAll(await d.deleteOps('set', id)); await st.load(); }, spare.id);
    await fin(B, 'B sends a deletion');
    /* a second tab of tablet A waits at the deletion question; the first tab syncs an edit; one more is made; the second tab goes on */
    const page = await A.context.newPage();
    await page.goto(ctx.base); await page.waitForSelector('#libList [data-open]');
    const T2 = {...A, page};
    const box = await tapSync(T2);
    assert(/^Deleted on your other tablet/.test(box.title), 'the second tab is not at the deletion question: ' + box.title);
    await note(A, gig.id, 'x1'); await fin(A, 'tab 1');
    await note(A, gig.id, 'x2');
    await page.locator('.modal').last().getByRole('button', {name: 'Done', exact: true}).click();
    const r = await finishSync(T2);
    assert(r.state === 'finished', 'the second tab did not finish: ' + r.title + ': ' + r.text.slice(0, 300));
    quiet(r, 'only this tablet edited, while the second tab waited at its question');
    await page.close();
    quiet(await fin(A, 'tab 1 again'), 'after both tabs');
    assert((await notes(A, gig.id)).slice(-2).join() === 'x1,x2', 'an edit was lost: ' + await notes(A, gig.id));
  });
}

export const loops = [
  {name: 'sync both a: an edit made offline and then replaced is named, whichever tablet syncs first, once; a change on one tablet is not', run: loopStory},
  {name: 'sync both b: a sync cut off or stopped after it replaced something names it; cut off before, it does not, and the next one does', run: loopCut},
  {name: 'sync both c: a restored old backup, Delete here, Keep and a new chart with newer details are not reported as changed on both', run: loopNot},
  {name: 'sync both d: with no record of what was agreed (deleted, another folder, damaged) the older rule is used; a full storage fails no sync', run: loopFallback},
  {name: 'sync both e: random edits, syncs and cut-off syncs on two tablets name exactly what was changed on both and replaced', run: loopRandom},
  {name: 'sync both f: Drive took an upload and its answer was lost: the next sync names what was replaced, once; a later edit on one tablet is not a change on both', run: loopLost},
  {name: 'sync both g: a second tab that fails after the first one synced does not put the older record of what was agreed back', run: loopTabs},
  {name: 'sync both h: a second tab that waited at the deletion question while the first one synced calls no one-sided edit a change on both', run: loopTabsGoOn},
];
