/* Sync keep: a sync never throws away a chart, or marks, that only Google Drive holds. The download side keeps this tablet's chart
   (keepOldChart, js/syncapply.js); this file is the upload side, and the rule for a song whose chart and details are newer on
   different tablets. js/sync.js runs it with the run's `ctx`.
   - mixSong() (asked by js/syncplan.js): the newer chart (`chartAt`, set by New version) and the newer details can come from
     different tablets, so a small edit never undoes a New version. With no `chartAt` on either, the newer record wins whole.
   - keepDriveCharts(): before a song is sent over a DIFFERENT chart in Drive, that chart and the marks this tablet never dealt with
     are saved here, as an archived copy or into the copy this tablet already has of it (`copyOf`). Drive's erase markers are never
     applied to that copy (one can be New version clearing the page). What cannot be saved first is not overwritten: the song
     waits. Only when nothing would be lost is (song id, that chart) put in ctx.mayReplace, which sendPdf() requires: with the
     song that keeps the chart here (`keeper`, whose PDF and record must be on Drive before the chart is replaced), and `bin` for a file that
     holds no chart (damaged, or gone): that one goes to the Drive bin and is never written over.
   - savePage() (asked by js/syncmarks.js): the same for one page of marks drawn on an old chart, before its file goes to the bin. */
import {all, get, putAll, upgradeInk, newSong, sha256, syncPending, ID_RE, MAX_U} from './store.js';
import {pdfPageCount, unique} from './util.js';
import {canon, indexOf} from './syncmerge.js';
import {mergePage} from './syncink.js';
import {downloadBlob, TooBig} from './driveops.js';
import {DriveError} from './drive.js';
import {fetchRecord, normalize, perFile, nameOf} from './syncplan.js';
import {replacedVersion, WAITS} from './syncapply.js';
import {drivePages, fetchPage, skipPage, pageProblem} from './syncmarks.js';
import {chartTime} from './newversion.js';

const HEX64 = /^[0-9a-f]{64}$/;
const lower = h => String(h || '').toLowerCase();
const json = v => JSON.parse(JSON.stringify(v));         // (a field holding undefined, which canon refuses, is left out as on Drive)
const time = v => Number(v) || 0;
const copyOf = x => typeof x.copyOf === 'string' && ID_RE.test(x.copyOf) ? x.copyOf : null;

/* One song, live on both sides with different charts. `detailsFrom`: the side whose record the usual rule keeps ('here' | 'there').
   null: that record is right as a whole (the same chart, no way to tell which chart is newer, or both from one side). Else
   {side: where the chart comes from, rec: the details side's record with the other's chart and its crop; `updated` is the caller's}. */
export function mixSong(here, there, detailsFrom){
  if(lower(here.hash) === lower(there.hash)) return null;
  const a = chartTime(here), b = chartTime(there);
  if(a === b) return null;                                  // both unknown (or the same moment): the whole record, as before
  const side = b > a ? 'there' : 'here';
  if(side === detailsFrom) return null;
  const chart = side === 'here' ? here : there;
  const {crop:_crop, ...rest} = structuredClone(detailsFrom === 'here' ? here : there);
  const rec = {...rest, hash:chart.hash, pages:chart.pages, chartAt:chart.chartAt};
  if(chart.crop !== undefined) rec.crop = structuredClone(chart.crop);
  return {side, rec};
}

/* A page of this tablet's as Map id -> entry. */
const entries = async (id, page) => new Map(upgradeInk(await get('ink', id + ':' + page)).record.strokes.map(s => [s.id, s]));
/* The stored PDF of a song, only when it really is chart `h` (a record's hash alone is not the chart), else null. */
async function storedChart(id, h){
  try{ const f = await get('files', id); if(!f) return null; const bytes = await f.arrayBuffer(); return await sha256(bytes) === h ? bytes : null; }
  catch(e){ return null; }
}
/* Drive's chart `pf`, downloaded with the limits of a download. {bytes} (their SHA-256 is pf.h; a PDF may have junk before its
   header, so nothing else is asked of them here), {garbage:true} (gone, or not the bytes its name says: nothing to keep) or
   {wait:true} (it is there and could not be had this time: refused, too big, or it did not arrive whole). */
async function driveChart(ctx, pf){
  const L = ctx.limit;
  if(pf.size > L.pdf || ctx.spent + pf.size > L.run) return {wait:true};
  let blob;
  try{ blob = await downloadBlob(pf.fileId, {signal:ctx.signal, maxBytes:L.pdf}); }
  catch(err){
    if(err instanceof DriveError && err.status === 404) return {garbage:true};
    if(err instanceof TooBig) return {wait:true};
    if(perFile(err)){ if(++ctx.refusals >= 5) throw err; return {wait:true}; }
    throw err;
  }
  ctx.spent += blob.size; ctx.refusals = 0;
  const bytes = await blob.arrayBuffer();
  if(await sha256(bytes) === pf.h) return {bytes};
  /* wrong bytes, and not as many as Drive lists: they did not arrive whole, which is never taken for damage */
  return pf.size && blob.size !== pf.size ? {wait:true} : {garbage:true};
}
/* The song that keeps the chart goes up before the song that replaces it in Drive. */
function first(s2, id){
  const i = s2.work.findIndex(w => w.op === 'up' && w.kind === 'song' && w.id === id);
  if(i > 0) s2.work.unshift(...s2.work.splice(i, 1));
}
/* A deletion made elsewhere that the person has not settled with Keep: such a song keeps nothing for another one. */
const openQuestion = (ctx, id) => ctx.askKeys.has('song:' + id) && !ctx.keptIds.has('song:' + id);
/* The live songs other than `song` whose record says chart `h` and that `ok` accepts. */
const holding = async (song, h, ok) => (await all('songs')).filter(x => x && !x.deleted && typeof x.id === 'string' && x.id !== song.id && lower(x.hash) === h && ok(x));
/* This song's own archived copy of chart `h`, or null: `copyOf` it, or (a copy made before `copyOf`) sharing marks with it. Its
   stored PDF really is that chart. */
async function holderOf(ctx, song, h, ok = x => !openQuestion(ctx, x.id)){
  const copies = (await holding(song, h, x => x.archived === true && (copyOf(x) === song.id || !copyOf(x)) && ok(x)))
    .sort((x, y) => (copyOf(y) === song.id) - (copyOf(x) === song.id) || (x.id < y.id ? -1 : 1));
  let ids = null;
  const shares = async x => {
    if(!ids){ ids = new Set(); for(let p = 1; p <= song.pages; p++) for(const id of (await entries(song.id, p)).keys()) ids.add(id); }
    for(let p = 1; p <= x.pages; p++) for(const id of (await entries(x.id, p)).keys()) if(ids.has(id)) return true;
    return false;
  };
  for(const x of copies){
    if(copyOf(x) !== song.id && !(await shares(x))) continue;
    if(await storedChart(x.id, h)) return x;
  }
  return null;
}
/* The live marks of `drive` (a page drawn on an old chart of `song`) that this tablet never dealt with; `holder`: its copy of that chart, or null. */
async function unseenOn(holder, song, page, drive){
  const held = holder ? await entries(holder.id, page) : new Map(), mine = await entries(song.id, page);
  return drive.strokes.filter(d => {
    if(d.deleted) return false;
    const a = held.get(d.id);
    if(a){                                                            // mergePage's rule: unseen only when Drive's wins and differs
      const [win] = mergePage({updated:0, strokes:[json(a)]}, {updated:0, strokes:[d]}).record.strokes;
      return canon(win) !== canon(json(a));
    }
    const m = mine.get(d.id);
    return !(m && m.deleted) || time(d.updated) > time(m.updated);    // erased here (before New version, say): it stays erased
  });
}
/* What is written here is dated when this run's survey began, not now: it goes up in this run, so a finished sync leaves no
   "changes since your last sync", and a run that ends first does. */
const stamped = (ctx, strokes, prev) => Math.min(MAX_U, strokes.reduce((t, s) => Math.max(t, time(s.updated)), Math.max(ctx.startedAt, prev)));
/* Those marks (Map page -> list) merged into `holder`'s pages, in one write. The keys written; null: nothing could be written. */
async function saveMarks(ctx, holder, unseen){
  const ops = [];
  for(const [page, list] of unseen){
    if(page > holder.pages) continue;
    const key = holder.id + ':' + page, raw = await get('ink', key), held = upgradeInk(raw).record;
    let m;
    try{ m = mergePage(json(held), {updated:0, strokes:list}); }catch(e){ return null; }
    if(pageProblem(key, m.record)) return null;                    // too many for one page: nothing is written, and Drive's stay where they are
    if(!m.changed.local) continue;
    const was = raw == null ? null : typeof raw.updated === 'number' ? raw.updated : raw.updated == null ? null : undefined;
    ops.push({store:'ink', key, value:{...m.record, updated:stamped(ctx, m.record.strokes, time(held.updated) + 1)}, ...(was === undefined ? {} : {ifUpdated:was})});
  }
  if(ops.length){
    try{ await putAll(ops); }catch(err){ if(err && err.name === 'StaleWrite') return null; throw err; }
    ctx.rep.keptMarks += ops.length;
  }
  return ops.map(o => o.key);
}
/* Whether Drive has chart `h` under another song (its PDF, and a record that is no deletion marker) of which this tablet has nothing,
   not even a marker: that can be the old chart's copy, not come down yet. A deleted copy's record is a marker (its PDF goes to the
   bin), and a PDF with no record is a stray: neither is waited for. */
async function notDownYet(ctx, song, h){
  const here = new Set((await all('songs')).map(x => x.id));
  return [...ctx.lib.pdfs].some(([id, pf]) => { const r = ctx.lib.records.song.get(id); return pf.h === h && id !== song.id && !here.has(id) && !!r && !r.d; });
}
/* Page `page` of `song` on Drive (`R`, as listed) was drawn on another chart and this run may put it in the bin: its marks this tablet
   never dealt with go on the song's archived copy of that chart first. {copy: that copy's id}: nothing would be lost once the copy's
   page is in Drive ({copy:null} when this tablet has no such copy: the bin keeps the file, or the file is not a page of marks). null:
   the file stays and this page waits. The keys written are noted in ctx.saved (js/syncmarks.js sends them; one it has already gone
   through, or never does, goes at the next sync). */
export async function savePage(ctx, song, page, R){
  const r = await fetchPage(ctx, song.id + ':' + page, R);
  if(r.bad) return {copy:null};
  if(!r.rec){ skipPage(ctx, song, page, r.skip, true); return null; }
  const holder = await holderOf(ctx, song, R.h), list = await unseenOn(holder, song, page, r.rec);
  const done = {copy:holder ? holder.id : null};
  if(!list.length) return done;
  if(!holder){
    if(!(await holderOf(ctx, song, R.h, () => true)) && !(await notDownYet(ctx, song, R.h))) return done;
    syncPending(); return null;                     // the copy is one the person is being asked about (not before they answer), or is still to come down
  }
  const keys = await saveMarks(ctx, holder, new Map([[page, list]]));
  if(!keys){ skipPage(ctx, song, page, 'marks drawn on its old chart could not be saved yet', true); return null; }
  for(const k of keys){ ctx.saved.add(k); ctx.upPages.delete(k); }
  return done;
}

/* Saves what Drive alone holds of chart `pf.h` of `song`. False: it could not be, the song waits. Else nothing would be lost by
   replacing it: {keeper, bin} (see ctx.mayReplace at the top). */
async function keepOne(ctx, s2, song, pf){
  const {rep, lib} = ctx, h = pf.h, bad = ctx.badChart.has(song.id + ':' + h), garbage = {keeper:null, bin:true};
  /* Drive's pages of marks drawn on that chart */
  const pages = [];
  for(const [page, e] of [...drivePages(lib, song.id)].sort((x, y) => x[0] - y[0])){
    if(e.h !== h) continue;
    ctx.check();
    const r = await fetchPage(ctx, song.id + ':' + page, e);
    if(r.rec) pages.push([page, r.rec]);
    else if(r.bad) skipPage(ctx, song, page, r.skip);          // a file that is not a page of marks: listed, nothing to keep of it
    else return false;
  }
  /* what this tablet has of that chart: `holder`, this song's own archived copy of it; `twin`, any other song with those bytes.
     Only one that Drive holds that chart under, or nothing yet: one whose own chart there is another could be waiting for this song. */
  const usable = x => { const d = lib.pdfs.get(x.id); return !openQuestion(ctx, x.id) && s2.local.byId.song.has(x.id) && (!d || d.h === h); };
  const holder = await holderOf(ctx, song, h, usable);
  let twin = null;
  if(!holder) for(const x of (await holding(song, h, usable)).sort((x, y) => lib.pdfs.has(y.id) - lib.pdfs.has(x.id))){
    const bytes = await storedChart(x.id, h);
    if(bytes){ twin = {id:x.id, pages:x.pages, bytes}; break; }
  }
  /* the marks Drive holds that this tablet never dealt with */
  const unseen = new Map();
  for(const [page, drive] of pages){
    const list = await unseenOn(holder, song, page, drive);
    if(list.length) unseen.set(page, list);
  }
  if(holder){
    if(!(await saveMarks(ctx, holder, unseen))) return false;
    first(s2, holder.id);
    return {keeper:holder.id, bin:bad};
  }
  if(twin && !unseen.size){ first(s2, twin.id); return {keeper:twin.id, bin:bad}; }          // the chart is on this tablet
  /* a new archived copy */
  let bytes = twin && twin.bytes;
  if(!bytes){
    if(bad) return garbage;                                             // a download of this run found it damaged
    const got = await driveChart(ctx, pf);
    if(got.wait) return false;
    if(got.garbage) return garbage;
    bytes = got.bytes;
  }
  let from = song, crop, n = 0;                                         // its names and pages: Drive's record's, when that names this chart
  const re = lib.records.song.get(song.id);
  if(re && !re.d){
    const r = await fetchRecord(ctx, 'song', song.id);
    if(!r.skip){ const there = normalize('song', r.rec); if(lower(there.hash) === h){ from = there; crop = there.crop; n = there.pages; } }
  }
  if(!n){
    try{ n = await pdfPageCount(bytes); }
    catch(e){ if(!twin) return garbage; n = twin.pages; }               // nothing names it and nothing can open it
  }
  const copy = normalize('song', {...newSong({song:from.song, artist:from.artist, version:replacedVersion(from.version)}, n, h, song.colls || []),
    archived:true, copyOf:song.id, added:ctx.startedAt, updated:ctx.startedAt});
  copy.id = unique(new Set([...(await all('songs')).map(x => x.id), ...(await all('sets')).map(x => x.id)]));
  if(crop !== undefined) copy.crop = structuredClone(crop);
  const ops = [{store:'files', key:copy.id, value:new Blob([bytes], {type:'application/pdf'}), ifUpdated:null}, {store:'songs', key:copy.id, value:copy, ifUpdated:null}];
  for(const [page, list] of unseen) if(page <= n) ops.push({store:'ink', key:copy.id + ':' + page, value:{updated:stamped(ctx, list, 0), strokes:list}, ifUpdated:null});
  try{ await putAll(ops); }catch(err){ if(err && err.name === 'StaleWrite') return false; throw err; }
  /* into this run, ahead of everything: it is on Drive before the chart it keeps is replaced there */
  s2.local.byId.song.set(copy.id, copy);
  s2.local.index.song.set(copy.id, (await indexOf([copy])).get(copy.id));
  s2.work.unshift({op:'up', kind:'song', id:copy.id});
  rep.keptCharts.push({name:nameOf('song', song)});
  return {keeper:copy.id, bin:bad};
}

/* Every song about to be sent over a different chart in Drive (`s2`: the run's second survey): the ones it sends, and the ones
   repairPdfs() puts back (the same record on both sides, another PDF). */
export async function keepDriveCharts(ctx, s2){
  const {lib, mayReplace} = ctx;
  const sending = new Set(s2.work.filter(w => w.op === 'up' && w.kind === 'song').map(w => w.id));
  const todo = [...s2.local.byId.song].filter(([id, s]) => {
    const h = lower(s.hash), pf = lib.pdfs.get(id), re = lib.records.song.get(id), li = s2.local.index.song.get(id);
    return !s.deleted && !!pf && HEX64.test(h) && pf.h !== h && (sending.has(id) || (!!re && !re.d && !!li && re.c === li.c));
  });
  for(const a of s2.asks) if(a.kind === 'song') ctx.askKeys.add('song:' + a.id);        // asked about since the first look: open too
  for(const [id, song] of todo){
    ctx.check();
    const pf = lib.pdfs.get(id), re = lib.records.song.get(id);
    const may = re && re.d ? {keeper:null, bin:false} : await keepOne(ctx, s2, song, pf);      // deleted there on purpose: nothing to keep
    if(may) mayReplace.set(id + ':' + pf.h, may);
    else { ctx.skip('song', song, WAITS); syncPending(); }
  }
}
