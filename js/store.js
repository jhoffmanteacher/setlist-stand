import {splitName, displayName, compareSongs, cutName} from './names.js';
import {uid, MAX_PAGES} from './util.js';
import {isQuota} from './errors.js';
import {MAX_U, timeOf, readTime, repairTimes} from './recdate.js';
export {MAX_U};                      // defined in js/recdate.js

/* Storage: IndexedDB `setlist-stand`, with an in-memory fallback. STORE_NAMES is the ONE list of stores: the upgrade, the
   memory fallback, backup, restore and the tests all read it, so a store added later is carried everywhere.
   Version 1 had songs, files, sets, ink; version 2 adds colls (collections). An upgrade only creates the stores that are
   missing, so a version 1 library keeps every record. */
/* Ids end up in the page's HTML and in storage keys, so they are held to a plain set of characters (js/backup.js checks every id with it). */
export const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
export const STORE_NAMES = ['songs', 'files', 'sets', 'ink', 'colls'];
export const DB_VERSION = 2;
export let MEM = null;
let dbp, upgrading = false, opened = false;
/* A connection that failed or closed is forgotten, so the next call opens a new one. */
const forget = p => { if(dbp === p) dbp = null; };
function db(){
  if(dbp) return dbp;
  const p = new Promise((res, rej) => {
    const r = indexedDB.open('setlist-stand', DB_VERSION);
    r.onupgradeneeded = () => { upgrading = true; for(const n of STORE_NAMES) if(!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n); };
    /* A tab still running the older app (version 1) keeps the database open and cannot be told to let go: the upgrade waits
       until that tab is closed. Say so (main.js shows it); when the tab closes, onsuccess follows and the message goes. */
    r.onblocked = () => dispatchEvent(new Event('ss-db-blocked'));
    r.onsuccess = () => {
      const d = r.result;
      /* A newer app in another tab wants to upgrade the database: let go at once so it is never blocked by this tab. */
      d.onversionchange = () => { d.close(); forget(p); dispatchEvent(new Event('ss-db-changed')); };
      d.onclose = () => forget(p);      // the browser closed it (WebKit, after a while in the background)
      opened = true;
      dispatchEvent(new Event('ss-db-open'));
      res(d);
    };
    r.onerror = () => rej(r.error);
  });
  p.catch(() => forget(p));      // one failed open must not be remembered for ever
  dbp = p;
  return p;
}
/* A failed request reports its error on the request (e.target.error); the transaction's own `error` is still null at that
   moment in Safari, which would hide a "tablet is full" error behind a generic one. */
const txErr = (t, e) => (e && e.target && e.target.error) || t.error || new Error('The save failed');
const isGone = e => !!e && (e.name === 'InvalidStateError' || (e.name === 'UnknownError' && /connection|lost/i.test(String(e.message || ''))));
/* EVERY transaction goes through here. body(t, resolve, reject) is called at once with the new transaction (no await before its first
   request). When the connection is gone it is opened once more and the body run again, but only when nothing can have been written:
   transaction() itself threw, or it only reads. A write that had started is never repeated (it could have been saved). */
async function withTx(stores, mode, body){
  for(let again = false;; again = true){
    const p = db();
    let d = null, started = false;
    try{
      d = await p;
      return await new Promise((res, rej) => { const t = d.transaction(stores, mode); started = true; body(t, res, rej); });
    }catch(e){
      const gone = isGone(e);
      if(gone){ forget(p); if(d) try{ d.close(); }catch(err){} }
      if(!again && gone && (!started || mode === 'readonly')) continue;
      /* explainError (js/errors.js) says for this: the storage stopped answering, reload */
      if(e && opened && (gone || !d) && e.name !== 'VersionError' && e.name !== 'QuotaExceededError') e.storageGone = true;
      throw e;
    }
  }
}
const tx = (store, mode, fn) => withTx(store, mode, (t, res, rej) => {
  const r = fn(t.objectStore(store));
  t.oncomplete = () => res(r && r.result); t.onerror = e => rej(txErr(t, e));
  t.onabort = () => rej(t.error || new Error('aborted'));     // a full disk at commit aborts without an error event
});
/* The newest `updated` of any record in any store but `files` (songs, setlists, collections, ink pages, and deletion markers): what
   the backup reminder compares with the time of the last backup (js/nudge.js). It is kept in memory as writes happen: put(),
   putAll() and update() here are the only write paths, so each one tells seen() what it wrote, and load() / initChanged() read it
   from the database at start. A record written with an `updated` that is not newer (a restore of old records, a hash filled in,
   `colls: []` added by the upgrade) changes nothing; a plain delete (no marker, no `updated`) counts as now. */
let newest = 0, newestRec = 0;
export const newestChange = () => newest;
/* The same for what a Drive sync carries (songs, setlists, collections and, since Part 3, ink pages), for the sync reminder. What a sync
   itself writes is in step with Drive and does not count (putAll's fromSync); syncPending() is the one way a sync says it left
   something here that still has to go up. Its time is kept in localStorage too (this tablet only): the record it is about can be older
   than the run's `ss-last-sync`, so after a reload the records alone would say all is sent. Nothing clears it: a later sync's
   `ss-last-sync` is newer. */
const PENDING = 'ss-sync-pending';
const pendingAt = () => { try{ const t = Number(localStorage.getItem(PENDING)); return t > 0 && t <= Date.now() ? t : 0; }catch(e){ return 0; } };
export const newestRecordChange = () => Math.max(newestRec, pendingAt());
const RECORD_STORES = new Set(['songs', 'sets', 'colls', 'ink']);
/* A record dated in the future (it came from a tablet with a wrong clock): READING it (at start, after a reload of the library) says
   nothing about when anything changed here, so it is ignored; WRITING it is a change made now, so any date ahead counts as now.
   Either way it can never sit above every real change and hide them, and it cannot keep a reminder on. */
function seen(u, isRecord, read, backedUp){
  const now = Date.now();
  u = timeOf(u);
  if(u > now){ if(read) return; u = now; }       // a date still in the future cannot be a change that already happened: reading it counts for nothing
  let moved = false;
  if(!backedUp && u > newest){ newest = u; moved = true; }
  if(isRecord && u > newestRec){ newestRec = u; moved = true; }
  if(moved) dispatchEvent(new Event('ss-changed'));
}
/* Records dated ahead of a backup are in it, and their time comes later: without a note of them the reminder would come back then, with
   nothing changed. `ss-backup-ahead` is {"store:key": updated} for those of the last backup; one read with that very `updated` is no change
   to back up (the sync reminder is not touched). More than MAX_AHEAD: none are kept. */
const AHEAD_KEY = 'ss-backup-ahead', MAX_AHEAD = 500;
let ahead = {};
function readAhead(){
  try{ const v = JSON.parse(localStorage.getItem(AHEAD_KEY) || '{}'); ahead = isObj(v) ? v : {}; }catch(e){ ahead = {}; }
}
/* The records dated later than `since`, read before (or as) a backup is made. Never throws: at worst none are noted. */
export async function aheadOf(since){
  const list = {};
  try{
    for(const st of ['songs', 'sets', 'colls']) for(const r of await all(st)) if(r && timeOf(r.updated) > since) list[st + ':' + r.id] = r.updated;
    for(const [k, v] of await inkEntries()) if(v && timeOf(v.updated) > since) list['ink:' + k] = v.updated;
  }catch(e){ return {}; }
  return list;
}
/* Kept with the time of a complete backup; replaces what the one before noted. */
export function saveAhead(list){
  const n = Object.keys(list).length;
  try{ if(n && n <= MAX_AHEAD) localStorage.setItem(AHEAD_KEY, JSON.stringify(list)); else localStorage.removeItem(AHEAD_KEY); }catch(e){}
}
const seenRec = (st, v, read, key) => {
  if(st !== 'files' && v && typeof v === 'object') seen(v.updated, RECORD_STORES.has(st), read, read && v.updated !== undefined && ahead[st + ':' + (key === undefined ? v.id : key)] === v.updated);
};
/* A sync wrote here, or kept here, something of this tablet's own that is not on Drive yet (a merged page of marks it could not send,
   or one it sends only later in the run): a change to SYNC made now, so the sync reminder is honest if the run ends before it goes up.
   It is not a change to back up (the backup reminder's time does not move). */
export const syncPending = () => {
  const t = Date.now();
  try{ localStorage.setItem(PENDING, String(t)); }catch(e){}
  if(t > newestRec){ newestRec = t; dispatchEvent(new Event('ss-changed')); }
};
export const put = async (st, k, v) => { await (MEM ? (MEM[st].set(k, v), Promise.resolve()) : tx(st, 'readwrite', s => s.put(v, k))); seenRec(st, v); };
export const get = (st, k) => MEM ? Promise.resolve(MEM[st].get(k)) : tx(st, 'readonly', s => s.get(k));
export const del = async (st, k) => { await (MEM ? (MEM[st].delete(k), Promise.resolve()) : tx(st, 'readwrite', s => s.delete(k))); if(st !== 'files') seen(Date.now(), RECORD_STORES.has(st)); };
export const all = st => MEM ? Promise.resolve([...MEM[st].values()]) : tx(st, 'readonly', s => s.getAll());

/* Every ink page key of a song ("id:1", "id:2", …). */
const inkRange = songId => [songId + ':', songId + ':￿'];
/* Writes many records in ONE transaction: all of them are saved or none are (a reload, a full disk or a crash
   part-way leaves the stores exactly as they were). Runs in order. ops:
   {store, key, value} saves, {store, key, delete:true} removes, {deleteInkFor:songId} removes every ink page of that song.
   A save or remove may carry `ifUpdated` (a number, or null for "not there"): the record at (store, key) must, at the moment of
   writing, have exactly that `updated` (null: no record, or one with no `updated`). It is checked inside the same transaction,
   before anything is written; one that does not match writes NOTHING and putAll rejects with an Error named 'StaleWrite' (sync:
   a record changed by another tab or another tablet's run since it was read is never written over). */
export async function putAll(ops, {fromSync = false} = {}){
  await putAllRaw(ops);
  /* What a sync itself writes (records that came down) is in step with Drive already, so it is not a change to sync; it IS a change since the last
     backup, made now whatever date the record carries. */
  if(fromSync){ if(ops.some(o => o.store !== 'files' && o.deleteInkFor == null)) seen(Date.now(), false); return; }
  for(const o of ops){ if(o.deleteInkFor != null) seen(Date.now(), false); else if(o.delete && o.store !== 'files') seen(Date.now(), RECORD_STORES.has(o.store)); else if(!o.delete) seenRec(o.store, o.value); }       // only a write that went through counts
}
const hasCheck = o => o.deleteInkFor == null && o.ifUpdated !== undefined;
const fresh = (o, cur) => o.ifUpdated === null ? cur === undefined || cur === null || cur.updated == null : !!cur && cur.updated === o.ifUpdated;
function staleWrite(o){ const e = new Error(`${o.store} ${o.key} changed since it was read. Nothing was written.`); e.name = 'StaleWrite'; return e; }
async function putAllRaw(ops){
  const storeOf = o => o.deleteInkFor != null ? 'ink' : o.store;
  if(MEM){
    for(const o of ops) if(hasCheck(o) && !fresh(o, MEM[o.store].get(o.key))) throw staleWrite(o);     // every check before any write
    for(const o of ops){
      if(o.deleteInkFor != null){ const [lo, hi] = inkRange(o.deleteInkFor); for(const k of [...MEM.ink.keys()]) if(k >= lo && k <= hi) MEM.ink.delete(k); }
      else if(o.delete) MEM[o.store].delete(o.key);
      else MEM[o.store].set(o.key, o.value);
    }
    return;
  }
  if(!ops.length) return;
  await withTx([...new Set(ops.map(storeOf))], 'readwrite', (t, res, rej) => {
    let stale = null;
    t.oncomplete = () => res();
    t.onerror = e => rej(stale || txErr(t, e));
    t.onabort = () => rej(stale || t.error || new Error('aborted'));
    /* A key range delete is one request, so it stays in order with the puts around it (a cursor would not).
       A request that throws (say a value that cannot be stored) aborts the whole transaction: the earlier ops are undone too. */
    try{
      /* The checks are the first requests of the transaction, so each read sees the records as they were before any op here;
         a mismatch aborts the transaction, which undoes every write queued after it. */
      for(const o of ops) if(hasCheck(o)){
        const r = t.objectStore(o.store).get(o.key);
        r.onsuccess = () => { if(!stale && !fresh(o, r.result)){ stale = staleWrite(o); try{ t.abort(); }catch(e){} rej(stale); } };
      }
      for(const o of ops){
        const st = t.objectStore(storeOf(o));
        if(o.deleteInkFor != null) st.delete(IDBKeyRange.bound(...inkRange(o.deleteInkFor)));
        else if(o.delete) st.delete(o.key);
        else st.put(o.value, o.key);
      }
    }catch(err){ try{ t.abort(); }catch(e){} rej(err); }
  });
}
/* Reads one record and writes fn(record) back in ONE transaction, so nothing written in between is lost.
   fn returns the new record, or undefined to leave it as it is. Resolves to what was written (or undefined). */
export async function update(store, key, fn){
  if(MEM){ const v = fn(MEM[store].get(key)); if(v !== undefined){ seenRec(store, v); MEM[store].set(key, v); } return v; }
  return withTx(store, 'readwrite', (t, res, rej) => {
    const st = t.objectStore(store);
    let out;
    t.oncomplete = () => { if(out !== undefined) seenRec(store, out); res(out); };
    t.onerror = e => rej(txErr(t, e));
    t.onabort = () => rej(t.error || new Error('aborted'));
    const r = st.get(key);
    r.onsuccess = () => {
      try{ out = fn(r.result); if(out !== undefined) st.put(out, key); }
      catch(err){ try{ t.abort(); }catch(e){} rej(err); }
    };
  });
}

const HAD = 'ss-had-library';
/* A library was here before: the mark below, or any other setting of the app (a version from before the mark). The problem log alone
   is not one (a browser that never stored anything writes it too). */
function hadLibrary(){
  try{ for(let i = 0; i < localStorage.length; i++){ const k = localStorage.key(i); if(k.startsWith('ss-') && k !== 'ss-problems') return true; } }catch(e){}
  return false;
}
/* Returns true when on-device storage works, false when this browser gives none and never had a library (kept in memory then). A
   library that cannot be opened throws 'NoStorage' (js/main.js offers Reload): it must never look empty. */
export async function openStore(){
  let err;
  for(const wait of [200, 500, 1000, 0]){      // one try, then three more: WebKit can fail and work a moment later
    try{ await db(); try{ localStorage.setItem(HAD, '1'); }catch(e){} return true; }
    catch(e){
      /* A database made by a NEWER version of the app (this code was rolled back): never fall back to memory, where whatever is
         added or restored is lost on reload. main.js says so and stops; a reload after the next update opens it. */
      if(e && (e.name === 'VersionError' || upgrading)) throw e;      // ...or an upgrade that was started and failed (a full tablet): the library is still on disk
      err = e;
      if(wait) await new Promise(r => setTimeout(r, wait));
    }
  }
  if(hadLibrary()){
    const e = new Error('storage could not be opened: ' + ((err && err.message) || err));
    e.name = 'NoStorage';
    e.plain = isQuota(err) ? 'The tablet is full. Free up some space, then reload. Your music is still stored on it.'
      : 'ChartShark could not open its storage on this tablet. Your music is still stored on it. Reload to try again.';
    throw e;
  }
  MEM = Object.fromEntries(STORE_NAMES.map(n => [n, new Map()])); return false;
}

/* ---------- records ----------
   song  {id, title (derived: "Song (version) - Artist"), song, artist, version, archived, colls:[collection ids], pages, hash, added, updated}
   set   {id, name, items:[...], colls:[collection ids], created, updated}
   coll  {id, name, created, updated}   (a collection: the band a song or setlist is played with; songs and sets list their collections in `colls`)
   ink   key "songId:page" -> {updated, strokes:[{id, t, c, w, p, updated} | {id, deleted:true, updated}]}
   A deleted song, set or stroke stays behind as {id, deleted:true, updated} so a later sync can tell
   "deleted" from "never had it". The UI never shows them. */
export const state = {songs:[], sets:[], colls:[],   // live (not deleted) records only
  gone:new Set()};                                   // and the ids of the songs deleted here (their markers), for setRows() below
const now = () => Date.now();

/* A deletion marker whose time is not one gets time 0: it then loses to everything, which is the safe side. */
function repairMarker(m){
  if(m.updated === undefined || (readTime(m.updated) !== null && readTime(m.updated) === m.updated)) return false;
  m.updated = timeOf(m.updated);
  return true;
}
/* A record that had an `updated` which is no time, and has no other time, gets 1 rather than now: a damaged copy must not count
   as newer than a good one (or than a deletion) on the other tablet. One that never had any gets now. */
const badTime = r => r.updated !== undefined && readTime(r.updated) === null;
/* Fills in missing fields and puts bad times right (js/recdate.js). Returns true when the record changed (so it should be saved).
   Throws for a record that cannot be read at all (a field the screens show that cannot be turned into words): load() leaves it out. */
export function upgradeSong(s){
  if(s.deleted) return repairMarker(s);
  const before = JSON.stringify(s), bad = badTime(s);
  const repaired = repairTimes(s, ['added', 'chartAt', 'updated']);
  String(s.pages);
  if(Number(s.pages) > MAX_PAGES) s.pages = MAX_PAGES;      // no chart has more, and New version, Copy and Share go through every page
  if(typeof s.song !== 'string'){ const n = splitName(s.title || ''); s.song = cutName(n.song); s.artist = cutName(n.artist); s.version = cutName(n.version); }
  s.artist = s.artist || ''; s.version = s.version || '';
  s.archived = !!s.archived;
  s.colls = cleanColls(s.colls);
  if(!s.updated) s.updated = s.added || (bad ? 1 : now());
  s.title = displayName(s);
  return repaired || JSON.stringify(s) !== before;
}
export function upgradeSet(st){
  if(st.deleted) return repairMarker(st);
  const before = JSON.stringify(st), bad = badTime(st);
  const repaired = repairTimes(st, ['created', 'updated']);
  String(st.name);
  if(!Array.isArray(st.items)) st.items = (Array.isArray(st.songs) ? st.songs : []).map(id => ({type:'song', id}));
  delete st.songs;
  st.items = st.items.filter(it => it && (it.type === 'break' || (it.type === 'song' && it.id)))
    .map(it => it.type === 'break' ? {...it, type:'break', id:it.id || uid(), name:it.name || 'Break'} : {...it, type:'song', id:it.id});    // a row keeps any field this version does not know
  for(const it of st.items) if(it.type === 'break') String(it.name);
  st.colls = cleanColls(st.colls);
  if(!st.updated) st.updated = st.created || (bad ? 1 : now());
  return repaired || JSON.stringify(st) !== before;
}
export function upgradeColl(c){
  if(c.deleted) return repairMarker(c);
  const bad = badTime(c), repaired = repairTimes(c, ['created', 'updated']);
  if(c.updated) return repaired;
  c.updated = c.created || (bad ? 1 : now());
  return true;
}
/* A record's `colls`: a list of collection ids (strings, each once). Anything else (missing, not a list) is []. Ids of
   collections that are gone or unknown are left in the record (another tablet's collection may not have arrived yet) and
   ignored when a list is drawn (collsOf in js/collections.js). */
export const cleanColls = v => Array.isArray(v) ? [...new Set(v.filter(x => typeof x === 'string' && ID_RE.test(x)))] : [];
/* A sync can bring a setlist before one of its songs (or without it). That row keeps its place, so there are two lists:
   liveItems() is what is PLAYED, printed, shared and counted: the set's items minus songs that are not here. Never save it.
   setRows() is what is SHOWN and SAVED: every break, every song here, and every song that is not here and was not deleted here.
   A row whose song was deleted here goes at the next edit. Breaks always stay. */
export const liveItems = st => st.items.filter(it => it.type === 'break' || songById(it.id));
export const setRows = st => st.items.filter(it => it.type === 'break' || songById(it.id) || !state.gone.has(it.id));
export const isMissing = it => it.type === 'song' && !songById(it.id);
/* Reads the library into `state`. A record that cannot be read (an upgrade throws) is left out of `state` and left in storage as
   it is: one damaged record must never keep the rest from opening. Resolves to the number left out (js/main.js says so). */
export async function load(){
  const songs = await all('songs'), sets = await all('sets'), colls = await all('colls');
  /* Records that needed filling in (a library from before collections gets `colls: []` on every song and setlist) are saved
     together in ONE transaction; `updated` is not touched unless it was missing or bad, since nothing the person did changed. */
  const ops = [];
  let unread = 0;
  const upgraded = (store, list, upgrade) => list.filter(r => {
    try{ if(upgrade(r)) ops.push({store, key:r.id, value:r}); return true; }
    catch(e){ unread++; return false; }
  });
  const okSongs = upgraded('songs', songs, upgradeSong), okSets = upgraded('sets', sets, upgradeSet), okColls = upgraded('colls', colls, upgradeColl);
  /* A failed write here (a full tablet) must not stop the app from starting: the records are already upgraded in memory and the
     write is tried again on the next load. */
  if(ops.length) await putAll(ops).catch(() => {});
  state.songs = okSongs.filter(s => !s.deleted).sort(compareSongs);     // the lists sort again when they are drawn (compareSongs in js/names.js)
  state.gone = new Set(okSongs.filter(s => s.deleted).map(s => s.id));   // a record that could not be read is in neither: it counts as not here, not as deleted
  state.sets = okSets.filter(s => !s.deleted).sort((a, b) => timeOf(b.created) - timeOf(a.created));
  state.colls = okColls.filter(c => !c.deleted && typeof c.name === 'string').sort(compareColls);
  readAhead();
  for(const [st, list] of [['songs', okSongs], ['sets', okSets], ['colls', okColls]]) for(const r of list) seenRec(st, r, true);        // the newest change among the records read here (ink pages: initChanged)
  return unread;
}
/* Reads the ink pages' newest `updated` once at start (after the first draw: it must not slow the Library down). */
export async function initChanged(){
  const pages = await inkEntries();
  readAhead();
  for(const [k, v] of pages) seenRec('ink', v, true, k);
}
/* Collections A to Z by name (case and accents ignored, numbers as numbers), the same ties as everywhere: by id. */
const COLL_COLLATOR = new Intl.Collator(undefined, {sensitivity:'base', numeric:true});
export const compareColls = (a, b) => COLL_COLLATOR.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
export const songById = id => state.songs.find(s => s.id === id);
/* The `updated` of an edit to a record that already exists: now, or one millisecond after the version it was made from when
   that one is later (a copy from a tablet whose clock is ahead), so an edit always beats the version it was made from.
   A brand-new record has nothing to beat (stamp(null) is now). Every edit of an existing song, setlist or collection uses it. */
export const stamp = prev => Math.min(MAX_U, Math.max(Date.now(), timeOf(prev && prev.updated) + 1));
/* Writes a song or setlist over the version it was made from, checked and written in ONE transaction. Another window may have saved
   it since (or deleted it): then nothing is written and this rejects 'StaleWrite' (js/saving.js says so and draws the newest). A stored
   time that is no time (a repair that could not be saved yet) does not count. */
async function saveOver(store, rec){
  const was = rec.updated;
  rec.updated = stamp(rec);
  try{
    await update(store, rec.id, cur => {
      if(cur && cur.updated !== was && (cur.deleted || (cur.updated > 0 && readTime(cur.updated) === cur.updated))) throw staleWrite({store, key:rec.id});
      return rec;
    });
  }catch(e){ rec.updated = was; throw e; }      // the copy in hand still stands for the version it was made from
}
export const saveSong = s => { s.title = displayName(s); return saveOver('songs', s); };
/* The record for a new song whose PDF (pages, hash) is about to be saved under its id. name: {song, artist, version};
   colls: the collections it joins (joinColls() in js/collections.js; [] by default). */
export function newSong(name, pages, hash, colls = []){
  const t = now(), s = {id:uid(), ...name, song:cutName(name.song), artist:cutName(name.artist), version:cutName(name.version), archived:false, colls:[...colls], pages, hash, added:t, updated:t};
  s.title = displayName(s);
  return s;
}
export const saveSet = st => saveOver('sets', st);
/* The marker is stamped over the record as it is stored, read and written in one transaction. */
export const markDeleted = async (store, id) => { await update(store, id, prev => ({id, deleted:true, updated:stamp(prev)})); };

/* SHA-256 of the PDF bytes, as hex. Used later to spot the same chart twice. */
export async function sha256(buf){
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return [...h].map(b => b.toString(16).padStart(2, '0')).join('');
}
/* Songs that came from an older backup or the converter have no hash yet. */
export async function ensureHashes(){
  let n = 0;
  for(const s of state.songs){
    if(s.hash) continue;
    const f = await get('files', s.id); if(!f) continue;
    const hash = await sha256(await f.arrayBuffer());
    /* Hashing takes a while: write onto the record as it is NOW (an edit made meanwhile stays), and never revive a deleted song. */
    /* ...and only onto the same record (same `updated`): a restore that replaced the PDF meanwhile must not get the old file's hash. */
    const saved = await update('songs', s.id, cur => cur && !cur.deleted && !cur.hash && cur.updated === s.updated ? {...cur, hash} : undefined);
    if(saved){ s.hash = hash; n++; }
  }
  return n;
}

/* ---------- ink ---------- */
export const liveStrokes = arr => (arr || []).filter(s => !s.deleted);
/* A page record. Its `updated` is now, or later when it must be: never below the newest entry on it (a stroke stamped past now, see
   stamp()) and always above the page record it replaces (`prev`, the stored record, when there is one), so the page as a whole
   also beats the version it was made from on a tablet whose clock is behind. */
const finiteU = x => timeOf(x && x.updated);
/* Fields of the page other than `updated` and `strokes` (a later version's) are kept from `prev`, as a sync's merge keeps them. */
export const inkRecord = (strokes, prev) => ({...(isObj(prev) ? prev : {}), updated:Math.min(MAX_U, strokes.reduce((m, s) => Math.max(m, finiteU(s)), Math.max(Date.now(), prev ? finiteU(prev) + 1 : 0))), strokes});
/* Older data stored a bare array of strokes with no ids. Give them ids and save once.
   Anything else that is not {updated, strokes:[...]} (a damaged or hand-made record) becomes an empty page;
   stroke entries that are not objects are dropped, the page's `updated` is always a good time, and so is a stroke's when it
   has one (a bad one becomes 0: any real edit or erase wins over it). */
/* A mark whose time is there and is not a good one, with the time put right; every other mark as it is (not copied). */
const goodTime = s => s.updated === undefined || (readTime(s.updated) !== null && readTime(s.updated) === s.updated) ? s : {...s, updated:timeOf(s.updated)};
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
/* The id an old stroke without one gets: from its place in the list and its content (FNV-1a of its JSON), so every tablet and every
   restore of the same old page gives it the SAME id (a random one would make the page double when two tablets sync it). */
export const oldId = (s, i) => { let h = 0x811c9dc5; for(const ch of JSON.stringify(s)){ h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; } return 'l' + i + '-' + h.toString(16).padStart(8, '0'); };
export function upgradeInk(v){
  if(!v) return {record:{updated:0, strokes:[]}, changed:false};
  if(Array.isArray(v)){
    const t = now();
    return {record:{updated:t, strokes:v.map((s, i) => [s, i]).filter(([s]) => isObj(s)).map(([s, i]) => ({...s, id:s.id || oldId(s, i), updated:timeOf(s.updated)}))}, changed:true};      // no time: 0, the same on every tablet (any real edit or erase wins)
  }
  if(!isObj(v) || !Array.isArray(v.strokes)) return {record:{updated:timeOf(isObj(v) && v.updated), strokes:[]}, changed:true};
  const list = v.strokes.filter(isObj), strokes = list.map(goodTime), updated = timeOf(v.updated);
  if(list.length === v.strokes.length && updated === v.updated && strokes.every((s, i) => s === list[i])) return {record:v, changed:false};
  return {record:{...v, updated, strokes}, changed:true};
}
/* A mark that cannot be DRAWN is taken out, one whose colour is not "#rrggbb" is drawn black and a line whose width is not a number
   above 0 gets an ordinary one (the mark stays; without a width the eraser could not find it). cleanMark(s) returns
   the mark as it should be kept, or null when nothing of it can be drawn: a note needs a text string and numbers for x, y and size; a pen
   or highlighter line keeps its good points (a point is two numbers) and goes only when none is left; an erase marker is kept as it is.
   Used by restore (js/backup.js) on the backup's pages and by the restore question (js/restoreplan.js) on this tablet's, so both sides of
   the comparison are the same. */
const finite = v => typeof v === 'number' && Number.isFinite(v);
const PEN_WIDTH = .003, HL_WIDTH = .02;      // what js/ink.js draws a new line with (PEN_W.medium, HL_W)
export function cleanMark(s){
  if(!isObj(s)) return null;
  s = goodTime(s);
  if(s.deleted) return s;
  let out = s;
  if(s.t === 'text'){
    if(typeof s.text !== 'string' || !finite(s.x) || !finite(s.y) || !finite(s.size)) return null;
  }else{
    if(!Array.isArray(s.p)) return null;
    const pts = s.p.filter(pt => Array.isArray(pt) && pt.length >= 2 && finite(pt[0]) && finite(pt[1]));
    if(!pts.length) return null;
    if(pts.length !== s.p.length) out = {...out, p:pts};
    if(!(finite(s.w) && s.w > 0)) out = {...out, w:s.t === 'hl' ? HL_WIDTH : PEN_WIDTH};
  }
  if(typeof s.c !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(s.c)) out = {...out, c:'#000000'};      // the type first: not everything can be made into text
  return out;
}
export async function getInk(songId, pn){
  const key = songId + ':' + pn, v = await get('ink', key);
  const {record, changed} = upgradeInk(v);
  if(changed) await put('ink', key, record);
  return record.strokes;
}
/* How far to go through a song's pages of marks: its page count, or the last page with marks stored when that is later (a record
   with a missing or too small `pages`: the chart has more), never past MAX_PAGES. Only the keys are read, in one transaction. */
export async function pageSpan(song){
  const keys = MEM ? [...MEM.ink.keys()].filter(k => k.startsWith(song.id + ':')) : await tx('ink', 'readonly', s => s.getAllKeys(IDBKeyRange.bound(...inkRange(song.id))));
  let n = Math.min(MAX_PAGES, Number(song.pages) || 0);
  for(const k of keys){ const p = Number(String(k).slice(song.id.length + 1)); if(Number.isInteger(p) && p > n && p <= MAX_PAGES) n = p; }
  return n;
}
/* The strokes of pages 1..n of a song in ONE read transaction (not n awaited reads one after another): Map page -> strokes,
   each page upgraded and saved back exactly as getInk() would (keep:false: nothing is saved back). */
export async function getInkPages(songId, n, {keep = true} = {}){
  const keys = Array.from({length:n}, (_, i) => songId + ':' + (i + 1));
  let recs;
  if(MEM) recs = keys.map(k => MEM.ink.get(k));
  else {
    recs = await withTx('ink', 'readonly', (t, res, rej) => {
      const st = t.objectStore('ink'), reqs = keys.map(k => st.get(k));
      t.oncomplete = () => res(reqs.map(r => r.result)); t.onerror = e => rej(txErr(t, e));
      t.onabort = () => rej(t.error || new Error('aborted'));
    });
  }
  const out = new Map();
  for(let i = 0; i < n; i++){
    const {record, changed} = upgradeInk(recs[i]);
    if(changed && keep) await put('ink', keys[i], record);
    out.set(i + 1, record.strokes);
  }
  return out;
}
/* Every ink page as [key, stored value], in ONE read (a sync compares them with Drive; nothing is upgraded or written here). */
export async function inkEntries(){
  if(MEM) return [...MEM.ink.entries()];
  return withTx('ink', 'readonly', (t, res, rej) => {
    const st = t.objectStore('ink'), ks = st.getAllKeys(), vs = st.getAll();     // the same key order
    t.oncomplete = () => res(ks.result.map((k, i) => [k, vs.result[i]])); t.onerror = e => rej(txErr(t, e));
    t.onabort = () => rej(t.error || new Error('aborted'));
  });
}
/* Removes every ink page record of a song, whatever its page count was. */
export async function delInkFor(songId){
  const [lo, hi] = inkRange(songId);
  if(MEM){ for(const k of [...MEM.ink.keys()]) if(k >= lo && k <= hi) MEM.ink.delete(k); return; }
  await withTx('ink', 'readwrite', (t, res, rej) => {
    const st = t.objectStore('ink');
    st.openKeyCursor(IDBKeyRange.bound(lo, hi)).onsuccess = e => { const c = e.target.result; if(c){ st.delete(c.key); c.continue(); } };
    t.oncomplete = res; t.onerror = e => rej(txErr(t, e));
    t.onabort = () => rej(t.error || new Error('aborted'));
  });
}
/* A page's marks to save over what is stored, which another window may have drawn or erased on since this one read it. A stored entry
   this window does not know is kept (under its own marks); for one both have, the later `updated` wins, the erase marker on a tie (as
   mergePage in js/syncink.js). js/ink.js always passes its erase markers too, so an erased mark cannot come back this way. */
function mergeMarks(stored, strokes){
  const kept = new Map();
  for(const s of upgradeInk(stored).record.strokes) if(s.id != null) kept.set(s.id, s);
  const out = strokes.map(s => {
    const p = kept.get(s.id); if(!p) return s;
    kept.delete(s.id);
    return finiteU(p) > finiteU(s) || (finiteU(p) === finiteU(s) && p.deleted && !s.deleted) ? p : s;
  });
  return [...kept.values(), ...out];
}
/* Read, merged and written in one transaction (marks are never refused), so the page's `updated` is stamped over the record as it is stored. */
export const putInk = (songId, pn, strokes) => update('ink', songId + ':' + pn, prev => inkRecord(mergeMarks(prev, strokes), prev));
/* Makes `next` the page's strokes: strokes that vanished become deletion markers,
   strokes that came back (undo) or a note put back as it was get a new time so they beat their old marker or version.
   Every such time is stamp()ed over the entry it replaces (and over the one it brings back), never plain now: an entry dated
   ahead (a tablet whose clock is ahead) is still beaten by the change made here. Of two markers for one stroke, the later stays. */
export function reconcile(prev, next){
  const pm = new Map((prev || []).map(s => [s.id, s])), seen = new Set(), out = [];
  for(const s of next){
    seen.add(s.id); const p = pm.get(s.id);
    const edited = p && !p.deleted && s.t === 'text' && ['text', 'x', 'y', 'size', 'c'].some(k => p[k] !== s[k]);
    if(p && ((p.deleted && !s.deleted) || edited)) out.push({...s, updated:Math.max(stamp(p), stamp(s))});
    else out.push(p && p.deleted && s.deleted && finiteU(p) > finiteU(s) ? p : s);
  }
  for(const p of prev || []) if(!seen.has(p.id)) out.push(p.deleted ? p : {id:p.id, deleted:true, updated:stamp(p)});
  return out;
}

/* Crop: a song has `crop: {all: rect|null, pages: {"2": rect}}` where rect = {x, y, w, h} as fractions of the full page
   (x, y = the top-left corner of the part that is kept). A page's own crop wins over the song-wide one. */
/* A usable crop rectangle: numbers inside the page, at least CROP_MIN wide and high (the editor cannot make a smaller one), ending no
   later than the page edge (give or take rounding). The one rule, for cropOf below and for cleanCrop. */
const saneRect = r => isObj(r) && [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.x >= 0 && r.y >= 0 && r.x <= 1 && r.y <= 1
  && r.w >= CROP_MIN && r.h >= CROP_MIN && r.x + r.w <= 1.001 && r.y + r.h <= 1.001;
/* A damaged rectangle (from a restore or a sync: records are kept whole, never cleaned) is ignored, never drawn: the page shows
   uncropped instead of blank. A page's own crop that is damaged falls back to the song-wide one. */
export const cropOf = (song, pn) => {
  const c = song && song.crop;
  if(!c) return null;
  const own = c.pages && c.pages[pn];
  return saneRect(own) ? own : saneRect(c.all) ? c.all : null;
};

/* The smallest part of a page a crop may keep: the editor in js/crop.js cannot make a box smaller than this. */
export const CROP_MIN = .08;
/* A crop that came from outside (a share package) made safe to use: {crop, dropped}. A rectangle is kept only if x, y, w and h
   are finite numbers inside the page (x and y from 0 to 1, w and h from CROP_MIN, the box ending no later than the page edge,
   give or take rounding); a page key is kept only if it is a page of the song (1 to `pages`). Anything else is dropped and
   counted, and the song keeps its other crops (a bad margin must not cost a whole package). crop is null if nothing is left. */
export function cleanCrop(c, pages){
  let dropped = 0;
  const rect = r => saneRect(r) ? {x:r.x, y:r.y, w:r.w, h:r.h} : null;
  if(c == null) return {crop:null, dropped:0};
  if(!isObj(c)) return {crop:null, dropped:1};
  const all = c.all == null ? null : rect(c.all);
  if(c.all != null && !all) dropped++;
  const out = {};
  if(c.pages != null){
    if(!isObj(c.pages)) dropped++;
    else for(const [k, r] of Object.entries(c.pages)){
      const q = /^[1-9]\d*$/.test(k) && +k <= pages ? rect(r) : null;
      if(q) out[k] = q; else dropped++;
    }
  }
  return {crop: all || Object.keys(out).length ? {all, pages:out} : null, dropped};
}
