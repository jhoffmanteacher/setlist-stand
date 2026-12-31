/* Sync plan: the reading and deciding half of one sync run (js/sync.js runs it). It lists both sides (one listing of each Drive
   folder, this tablet's records), asks js/syncmerge.js what to do, settles ties, reads and checks Drive's record files
   (fetchRecord) and says which deletions made elsewhere must be asked about. It writes nothing on this tablet or in Drive; doing
   is js/syncapply.js. A song whose chart and details are newer on different sides becomes a download of the two together
   (mixSong() in js/synckeep.js), unless this run found that chart's file in Drive damaged (ctx.badChart): then the newer record wins
   whole. Everything a run shares (the report, the listings, the counters) is in the run's `ctx` (see js/sync.js). */
import {all, get, upgradeSong, upgradeSet, upgradeColl, upgradeInk, stamp, MAX_U} from './store.js';
import {KINDS, canon, digest, indexOf, plan, breakTie} from './syncmerge.js';
import {songProblem, setProblem, collProblem} from './backup.js';
import {MAX_READ} from './syncink.js';
import {listLibrary, downloadJson, TooBig} from './driveops.js';
import {DriveError} from './drive.js';
import {mixSong} from './synckeep.js';
import {chartTime} from './newversion.js';

const lower = h => String(h || '').toLowerCase();
export const PROBLEM = {coll:collProblem, song:songProblem, set:setProblem};      // also asked before a record is sent (js/syncapply.js)
const NAME = {coll:r => r.name, song:r => r.title || r.song, set:r => r.name};
export const nameOf = (kind, rec) => String((rec && NAME[kind](rec)) || (rec && rec.id) || '').slice(0, 120);
/* Drive's record made the way this app keeps its own: the same upgrade load() applies (a derived title, `colls` cleaned, `archived`
   a boolean, setlist rows tidied, bad times put right). Nothing else is changed: a record is kept WHOLE, every field, so both tablets hold the same
   record (a damaged crop is not cleaned here: cropOf() in store.js ignores a damaged rectangle). The listing's hash is of what Drive
   holds; THIS is what is compared with this tablet's record and what is written, so an upgrade that load() does later changes
   nothing (otherwise the same `updated` with other content would look like a new tie at every sync). */
export function normalize(kind, rec){
  const r = structuredClone(rec);
  if(kind === 'song') upgradeSong(r); else if(kind === 'set') upgradeSet(r); else upgradeColl(r);
  return r;
}
/* An error about ONE file (Google would not give or take it) skips that file; an error about the whole run (the sign-in, the
   network, a busy Google, a full Drive, the API switched off) ends it. Five refusals in a row mean it is not about one file. */
export const perFile = err => err instanceof DriveError && (err.kind === 'other' || err.kind === 'big' || err.kind === 'denied');
export const refusedText = err => `Google would not give or take it${err.status ? ' (' + err.status + (err.reason ? ' ' + err.reason : '') + ')' : ''}`;

/* This tablet's records, live ones and deletion markers, by kind and id, and the index syncmerge compares. A record whose
   `updated` is not a date (a restore of something odd) is left out and listed: one such record must not stop every sync. */
async function readLocal(){
  const rec = {coll:await all('colls'), song:await all('songs'), set:await all('sets')}, byId = {}, index = {}, bad = [];
  for(const k of KINDS){
    byId[k] = new Map();
    for(const r of rec[k]){
      if(!r || typeof r.id !== 'string') continue;
      if(typeof r.updated !== 'number' || !(r.updated >= 0 && r.updated <= MAX_U)){ bad.push({kind:k, rec:r}); continue; }
      byId[k].set(r.id, r);
    }
    index[k] = new Map();
    for(const [id, r] of [...byId[k]]){          // one at a time: a record canon() refuses is left out and listed, it must not stop every sync
      try{ for(const [i, e] of await indexOf([r])) index[k].set(i, e); }
      catch(err){ byId[k].delete(id); bad.push({kind:k, rec:r}); }
    }
  }
  return {byId, index, bad};
}
const remoteIndex = lib => Object.fromEntries(KINDS.map(k => [k, new Map([...lib.records[k]].map(([id, e]) => [id, {u:e.u, c:e.c, d:e.d}]))]));

/* What "newer here" means for a song asked about because it was deleted elsewhere: since the marker's time, or since this tablet
   last synced when that is earlier (the other tablet's clock may be ahead). */
const sinceDeletion = (marker, synced) => synced && synced < marker.updated ? synced : marker.updated;
/* The pages of such a song with a mark made here since then. */
async function newerMarks(song, since){
  let n = 0;
  for(let p = 1; p <= song.pages; p++) if(upgradeInk(await get('ink', song.id + ':' + p)).record.strokes.some(s => !s.deleted && s.updated > since)) n++;
  return n;
}

/* Both sides hold different versions of a live record (entries `li` here, `ri` on Drive) and the one dated `loser` is about to
   be thrown away. To be said when BOTH changed it since the time they last agreed on (ctx.agreed). With none for this record
   (the first sync of this version, or another Drive folder): when the loser was edited since this tablet last synced; a time
   more than a day ahead says nothing about when that was. A side OLDER than the agreed time did not change it: that is a restore
   of an old backup. */
function changedOnBoth(ctx, key, li, ri, loser){
  const base = ctx.agreed.get(key);
  if(base !== undefined) return li.u > base && ri.u > base;
  return !!ctx.synced && loser > ctx.synced && loser <= ctx.startedAt + 864e5;
}

/* Songs a setlist here names that were deleted elsewhere before this tablet ever had them. A deletion is not otherwise brought to a
   tablet without the song, so the row would wait for it for ever (setRows() in js/store.js). The marker is brought: nothing here is
   deleted, and once it is here it is not asked for again. A song record here that cannot be read is left alone. */
function ghostRows(local, lib){
  const bad = new Set(local.bad.filter(b => b.kind === 'song').map(b => b.rec.id));
  const rows = [...local.byId.set.values()].flatMap(st => !st.deleted && Array.isArray(st.items) ? st.items : []);
  return new Set(rows.filter(it => it && it.type === 'song' && !local.byId.song.has(it.id) && !bad.has(it.id)
    && (lib.records.song.get(it.id) || {}).d).map(it => it.id));
}

/* The state of both sides now, and what to do about it: {work: [{op:'up'|'down', kind, id, rec?, mixed?, clash?, ghost?}], asks: [{kind, id, name, marker, here, marks, chart}]}.
   `mixed` ('here' | 'there'): `rec` is one side's record with the other's chart, which is from the side named.
   `ghost`: a deletion marker brought only to clear a setlist row (ghostRows); it is not counted and not in the report.
   `clash`: the line for rep.both, added by the apply half only once this item is really written.
   It sets ctx.startedAt, ctx.lib and ctx.local (what the apply half then works from), and notes in ctx.agreed every record
   both sides hold as it is. */
export async function survey(ctx, deferred){
  const {rep, check, signal, synced} = ctx, CAP = ctx.cap;
  check(); ctx.startedAt = Date.now(); const lib = ctx.lib = await listLibrary(ctx.layout, {signal}); const local = ctx.local = await readLocal();
  const p = plan(local.index, remoteIndex(lib), {now:Date.now()});
  rep.future = p.future; rep.strays = lib.strays;
  for(const k of KINDS) if(lib.records[k].size > CAP[k]){
    throw Object.assign(new Error('too many records'), {plain:`Your Google Drive folder holds far more ${k === 'coll' ? 'collections' : k === 'set' ? 'setlists' : 'songs'} than this app made (${lib.records[k].size}). Nothing was changed. Look at the "Library data" folder in your Drive.`});
  }
  if(lib.ink.size > CAP.ink) throw Object.assign(new Error('too many pages of marks'), {plain:`Your Google Drive folder holds far more pages of marks than this app made (${lib.ink.size}). Nothing was changed. Look at the "Marks" folder in your Drive.`});
  const work = [], asks = [], survived = [], skips = new Map(), holdOff = new Set();
  const clashOf = (kind, rec, side) => ({kind, name:nameOf(kind, rec), kept:side});
  for(const k of KINDS) for(const [id, l] of local.index[k]){
    const key = k + ':' + id, r = lib.records[k].get(id), sent = ctx.out.get(key);
    /* An upload whose answer never came: Drive holding exactly what was sent means it took it. Any other version: that note is done. */
    if(sent && r){
      if(r.u === sent.u && r.c === sent.c){ ctx.agreed.set(key, r.u); if(sent.clash) rep.both.push(sent.clash); }
      ctx.out.delete(key);
    }
    if(r && r.c === l.c) ctx.agreed.set(key, l.u);
  }
  ctx.saveAgreed();                 // now: what is in the report is not said again, however this run ends
  const sskip = (kind, rec, why) => skips.set(kind + ':' + (rec && rec.id), {kind, name:nameOf(kind, rec), why});
  for(const b of local.bad) sskip(b.kind, b.rec, 'it could not be read here (its time is not a date, or it is damaged), so it is not synced');
  const ask = async (kind, id, marker) => {
    if(deferred.has(kind + ':' + id)) return;
    const here = local.byId[kind].get(id), since = sinceDeletion(marker, synced), song = kind === 'song';
    asks.push({kind, id, name:nameOf(kind, here), marker, here, marks:song ? await newerMarks(here, since) : 0, chart:song && chartTime(here) > since});
  };
  for(const a of p.actions){
    check();
    const here = local.byId[a.kind].get(a.id), li = local.index[a.kind].get(a.id), ri = lib.records[a.kind].get(a.id);
    if(a.op === 'up' || a.op === 'down'){
      /* A live song whose chart differs: the newer record must not take back a newer chart (js/synckeep.js). Drive's record is read to
         tell; refused, or not naming the PDF that is listed, nothing changes. */
      let read = null;
      const pf = a.kind === 'song' && li && ri && !li.d && !ri.d ? lib.pdfs.get(a.id) : null;
      if(pf && pf.h !== lower(here.hash)){
        const refusals = ctx.recRefusals, r = await fetchRecord(ctx, a.kind, a.id);
        if(r.skip){ if(a.op === 'down') ctx.recRefusals = refusals; }          // the download reads it again: one refusal, counted once
        else{
          read = r.rec;
          const there = normalize(a.kind, read);
          const mix = lower(there.hash) === pf.h ? mixSong(here, there, a.op === 'up' ? 'here' : 'there') : null;
          if(mix && !(mix.side === 'there' && ctx.badChart.has(a.id + ':' + pf.h))){
            work.push({op:'down', kind:a.kind, id:a.id, mixed:mix.side, rec:{...mix.rec, updated:stamp({updated:Math.max(here.updated, there.updated)})}});
            continue;
          }
        }
      }
      /* both sides live, different content: one of them is thrown away */
      const clash = li && ri && !li.d && !ri.d && li.c !== ri.c && changedOnBoth(ctx, a.kind + ':' + a.id, li, ri, a.op === 'up' ? ri.u : li.u)
        ? clashOf(a.kind, here, a.op === 'up' ? 'here' : 'there') : null;
      /* changed here after it was deleted on the other tablet: it stays, and the report says so */
      if(a.op === 'up' && li && ri && !li.d && ri.d && li.u > ri.u) survived.push({kind:a.kind, name:nameOf(a.kind, here), key:a.kind + ':' + a.id});
      work.push({op:a.op, kind:a.kind, id:a.id, clash, ...(a.op === 'down' && read ? {rec:read} : {})});
    }else if(a.op === 'askDelete'){
      const r = await fetchRecord(ctx, a.kind, a.id);
      if(r.skip){ sskip(a.kind, here, r.skip); holdOff.add(a.kind + ':' + a.id); }
      else if(r.rec.deleted !== true) sskip(a.kind, here, 'its file in Drive was changed outside the app');
      else await ask(a.kind, a.id, r.rec);
    }else if(a.op === 'tie'){
      const r = await fetchRecord(ctx, a.kind, a.id);
      if(r.skip){ sskip(a.kind, here, r.skip); continue; }
      if(!r.rec.deleted && !here.deleted && canon(normalize(a.kind, r.rec)) === canon(here)){ ctx.agreed.set(a.kind + ':' + a.id, here.updated); continue; }     // only an upgrade apart: the same record
      const win = breakTie(here, r.rec);          // the same `updated` and other content that is not just an upgrade: two real edits made at the same time
      const clash = !r.rec.deleted && !here.deleted ? clashOf(a.kind, here, win === 'local' ? 'here' : 'there') : null;
      if(win === 'local') work.push({op:'up', kind:a.kind, id:a.id, clash});
      else if(r.rec.deleted && !here.deleted) await ask(a.kind, a.id, r.rec);          // a deletion is never done without the tap, even one that won a tie
      else work.push({op:'down', kind:a.kind, id:a.id, rec:r.rec, clash});
    }
  }
  for(const id of ghostRows(local, lib)) work.push({op:'down', kind:'song', id, ghost:true});
  ctx.saveAgreed();
  return {work, asks, skips, survived, local, lib, holdOff};
}

/* Drive's record, read and checked: {rec} or {skip: why}. Checked like a restore: id, lengths, counts; its own id and
   `updated` agree with the properties that were listed, and its canonical hash is the listed one (a file changed by hand,
   or half written, is not trusted). Counts what it reads (ctx.recBytes) and Google's refusals in a row (ctx.recRefusals). */
export async function fetchRecord(ctx, kind, id){
  const {signal} = ctx, LIMIT = ctx.limit;
  const e = ctx.lib.records[kind].get(id);
  if(ctx.recBytes > LIMIT.records) return {skip:'this sync has already read as much as it will; sync again for the rest'};
  if(e.u > MAX_READ) return {skip:'its file in Drive is dated too far in the future (a tablet\'s clock or the file is wrong), so it is not taken'};       // (later than MAX_U is not listed at all: not ours)
  let rec;
  try{ rec = await downloadJson(e.fileId, {signal, maxBytes:LIMIT.record}); }
  catch(err){
    if(err instanceof TooBig) return {skip:'its file in Drive is too big'};
    if(err instanceof DriveError && err.status === 404) return {skip:'its file is no longer in Drive'};
    if(perFile(err)){ if(++ctx.recRefusals >= 5) throw err; return {skip:refusedText(err)}; }
    throw err;
  }
  ctx.recRefusals = 0;
  if(rec.id !== id) return {skip:'its file in Drive belongs to another record'};
  if(typeof rec.updated !== 'number' || !Number.isFinite(rec.updated) || rec.updated !== e.u) return {skip:'its file in Drive was changed outside the app'};
  if((rec.deleted === true) !== e.d) return {skip:'its file in Drive was changed outside the app'};
  const prob = PROBLEM[kind](rec);
  if(prob) return {skip:'its file in Drive is not valid (' + prob + ')'};
  let c;
  try{ c = await digest(canon(rec)); ctx.recBytes += JSON.stringify(rec).length; }catch(err){ return {skip:'its file in Drive could not be read'}; }       // (a record nested too deep for the browser is skipped, never fatal)
  if(c !== e.c) return {skip:'its file in Drive was changed outside the app'};
  return {rec};
}
