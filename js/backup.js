import {esc, toast, saveBlob, hooks, busy, modal, pdfPageCount, MAX_PAGES} from './util.js';
import {explainError} from './errors.js';
import {gigOf} from './gigdate.js';
import {get, all, inkEntries, load, state, upgradeSong, upgradeSet, upgradeColl, upgradeInk, liveStrokes, cleanMark, oldId, ensureHashes, putAll, sha256, ID_RE, aheadOf, saveAhead} from './store.js';
import {timeOf} from './recdate.js';
import {crc32, readCapped, directoryProblem, willNotRead, cannotRead, NOT_PACKAGE, TOO_MANY, mb} from './zipread.js';
import {planRestore, buildKeeps, ifUpdatedOf} from './restoreplan.js';
import {askRestore, restoredText, showRestored} from './restoreask.js';
import {clearUndo} from './undo.js';

/* Backup version 3: library.json has songs, sets, colls (collections) and ink (with their deletion markers); files/<id>.pdf holds
   each live song's PDF. Version 2 (no colls) and version 1 (the prototype and the MobileSheets converter) are still read, and
   restore with no collections. A backup with a higher version is refused. The version is only a gate for restoreFrom(); the
   per-record checks below (ID_RE, LIMITS, okId, okText, okPage) do not depend on it. */
export const BACKUP_VERSION = 3;
export const LAST_BACKUP = 'ss-last-backup';     // localStorage: time (ms) of the last backup that was saved
/* The file name of a backup made at time t: the LOCAL date and time, "ChartShark-backup-2026-11-23-2115.zip" (the UTC date
   named an evening backup in California for tomorrow). Restore takes any .zip, so only people read this name. */
export function backupName(t){
  const d = new Date(t), two = n => String(n).padStart(2, '0');
  return `ChartShark-backup-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.zip`;
}
/* A backup must always restore. Restore is strict (every live song has its PDF, the PDF matches the recorded hash, and every
   record passes the checks below), so the file is made to pass: each song's hash is computed from the PDF actually stored, a
   live song with no stored PDF is left out (counted in `skipped`), a page count restore would refuse is written as the one the
   PDF has, or more when there are marks further on (the record here is not changed), and anything else it would refuse is left
   out and named in `left`, never silently. A chart that cannot be read (twice) is left out and named in `unread`: one damaged
   chart must not stop every backup. But when more charts cannot be read than can, storage is failing and nothing is made. A backup
   with anything in `unread` is saved but does not count as a backup (the reminder stays). The songs counted in `skipped` are named
   in `noPdf`. The whole is then checked as restore checks it: nothing is saved that would not restore.
   Resolves to {blob, listBytes (library.json), skipped, noPdf:[names], unread:[names], left:[names]}. */
export async function makeBackup(job){
  const zip = new JSZip(), ink = {}, out = [], sets = [], colls = [], left = [], noPdf = [], unread = [];
  let skipped = 0, k = 0, inkPages = 0, read = 0;
  const stored = async (st, max) => trimmed((await all(st)).filter(isObj), max);
  const songs = await stored('songs', LIMITS.songs), total = songs.filter(s => !s.deleted).length;
  const pages = new Map(await inkEntries());             // every page of marks in ONE read: page by page took a minute for long charts
  const ids = new Map([[out, new Set()], [sets, new Set()], [colls, new Set()]]);
  const inked = new Map();                               // song id -> [page number, key] of its stored pages of marks
  for(const key of pages.keys()){ const [id, p] = String(key).split(':'); if(!inked.has(id)) inked.set(id, []); inked.get(id).push([Number(p), key]); }
  /* puts record `r` in `list` when a restore will take it; else names it */
  const take = (r, list, problem, what, max) => {
    if(r.deleted && r.updated != null) r = {...r, updated:timeOf(r.updated)};          // as restore puts a marker's time right
    if(problem(r) || sizeProblem(r, what) || ids.get(list).has(r.id) || list.length >= max){ left.push(named(r, what)); return false; }
    ids.get(list).add(r.id); list.push(r);
    return true;
  };
  for(const s of songs){
    if(job && job.stopped) return null;                    // Stop: nothing is made
    if(s.deleted){ take(s, out, songProblem, 'deleted song', LIMITS.songs); continue; }
    if(job) job.say(`Packing song ${++k} of ${total}…`);
    if(!okId(s.id)){ left.push(named(s, 'song')); continue; }
    let chart;
    try{ chart = await readChart(s.id); }
    catch(e){
      /* Is it this chart, or storage as a whole? The song's own record is read again: if that fails too, a backup now would be nearly empty. */
      try{ await get('songs', s.id); }catch(e2){ throw noStorage(); }
      unread.push(named(s, 'song'));                         // its marks cannot go in either (a restore needs the PDF): its name is enough
      continue;
    }
    if(!chart){ skipped++; noPdf.push(named(s, 'song')); continue; }
    read++;
    const {buf, hash} = chart;
    /* the pages that have marks on them now (only erase markers do not count) */
    const marked = (inked.get(s.id) || []).filter(([, key]) => liveStrokes(upgradeInk(pages.get(key)).record.strokes).length).map(([p]) => p);
    let n = s.pages;
    /* A missing or impossible page count: ask the PDF, and never say fewer pages than have marks, or those marks would be left out */
    if(!okPage(n)){
      try{ n = await pdfPageCount(buf); }catch(e){ n = Math.round(timeOf(s.pages)); }      // it cannot be opened: the song and its marks still go in
      n = Math.min(MAX_PAGES, marked.reduce((m, p) => p <= MAX_PAGES ? Math.max(m, p) : m, Math.max(1, n || 1)));
    }else if(marked.some(p => p > n && p <= MAX_PAGES)){
      /* marks past the count: it goes up as far as the PDF really has pages (as far as the marks when it cannot be opened) */
      let real = MAX_PAGES;
      try{ real = await pdfPageCount(buf); }catch(e){}
      n = marked.reduce((m, p) => p <= Math.min(real, MAX_PAGES) ? Math.max(m, p) : m, n);
    }
    if(!take({...s, pages:n, hash}, out, songProblem, 'song', LIMITS.songs)) continue;
    zip.file('files/' + s.id + '.pdf', buf);
    for(let p = 1; p <= n; p++){
      const key = s.id + ':' + p; if(!pages.has(key)) continue;
      const {record} = upgradeInk(pages.get(key));
      if(!record.strokes.length) continue;
      if(inkProblem(key, record) || inkPages >= LIMITS.ink) left.push(`the marks on page ${p} of ${named(s, 'song')}`);
      else { ink[key] = record; inkPages++; }
    }
    if(marked.some(p => p > n)) left.push(`the marks past page ${n} of ${named(s, 'song')}`);
  }
  if(unread.length > read) throw noStorage();                // most charts could not be read: this would be a nearly empty backup
  for(const st of await stored('sets', LIMITS.sets)) take(st, sets, setProblem, 'setlist', LIMITS.sets);
  for(const c of await stored('colls', LIMITS.colls)) take(c, colls, collProblem, 'collection', LIMITS.colls);
  if(job && job.stopped) return null;
  const data = {app:'setlist-stand', version:BACKUP_VERSION, saved:new Date().toISOString(), songs:out, sets, colls, ink};
  const refused = validateBackup(data);
  if(refused) throw Object.assign(new Error(refused), {plain:`The backup could not be made, because it could not have been restored (${refused}). Nothing was saved.`});
  const json = JSON.stringify(data);
  zip.file('library.json', json);
  /* its size in bytes, counted only when it could be near what restore reads (no character is more than 3 bytes) */
  const listBytes = json.length * 3 > restoreLimits.maxJson ? new Blob([json]).size : json.length;
  if(job) job.say('Making the backup file…');
  const blob = await zip.generateAsync({type:'blob'}, job ? m => job.say(`Making the backup file… ${Math.round(m.percent)}%`) : undefined);
  if(job && job.stopped) return null;                     // pressed during the last step, which cannot be interrupted: the file is thrown away
  return {blob, listBytes, skipped, noPdf, unread, left};
}
/* One stored chart's bytes and their SHA-256, or null when the song has none. A tablet's storage can fail once and then answer,
   so a read that fails is tried once more after a short pause; then it throws. */
const RETRY_MS = 300;
async function readChart(id){
  for(let again = false;; again = true){
    try{
      const f = await get('files', id);
      if(!f) return null;
      const buf = await f.arrayBuffer();
      return {buf, hash:await sha256(buf)};
    }catch(e){
      if(again) throw e;
      await new Promise(r => setTimeout(r, RETRY_MS));
    }
  }
}
const noStorage = () => Object.assign(new Error('storage is not answering'), {plain:"This tablet's storage is not answering, so no backup was made. Reload ChartShark and try again."});
/* Restore refuses more records of a kind than LIMITS says. A deletion marker is only a note that something is gone, so the
   oldest of those are left out first; a live record over the count is named like any other that cannot go in. */
function trimmed(list, max){
  if(list.length <= max) return list;
  const markers = list.filter(r => r.deleted).sort((a, b) => timeOf(b.updated) - timeOf(a.updated));
  const drop = new Set(markers.slice(Math.max(0, max - (list.length - markers.length))));
  return list.filter(r => !drop.has(r));
}
/* How a record left out of a backup is named: a song by its title in quotes, another kind with what it is. */
function named(r, what){
  const t = [r.title, r.song, r.name].find(v => typeof v === 'string' && v);
  if(!t) return `a ${what} with no name`;
  return (what === 'song' ? '' : `the ${what} `) + `"${t.length > 60 ? t.slice(0, 60) + '…' : t}"`;
}
/* What could not go into a backup is said in a box that stays until OK. `unread`: the charts that could not be read. They come
   first in the list, and a backup without them does not count, so the box says how to fix that: a reload often mends a read, and deleting
   a song takes its pen marks and setlist places with it, so that comes last. */
function showLeft(others, unread){
  const left = [...unread.map(n => n + ' (its chart could not be read)'), ...others];
  const one = left.length === 1, songs = left.every(n => n.startsWith('"'));
  const count = one ? `1 ${songs ? 'song' : 'thing'}` : `${left.length} ${songs ? 'songs' : 'things'}`;
  const m = modal(`<h2>Not everything is in this backup</h2><p>Backup saved, but ${count} could not be put in it:</p>
    <ul class="duplist">${left.slice(0, 12).map(n => `<li>${esc(n)}</li>`).join('')}${left.length > 12 ? `<li>and ${left.length - 12} more</li>` : ''}</ul>
    <p>Nothing on this tablet was changed. ${unread.length ? 'This backup does not clear the reminder to back up, because a chart could not be read. Reload ChartShark and back up again first. If it still cannot be read: add its PDF again with Add PDFs (tap Add anyway if it asks), put the new copy in its setlists, then delete the damaged one. Its pen marks go with it.'
      : 'For a song or its marks: add its PDF again with Add PDFs, check the new copy, then back up again.'}</p>
    <div class="btns"><button class="pri" data-x>OK</button></div>`);
  m.classList.add('backupleft');
  m.querySelector('[data-x]').onclick = () => m.remove();
}

/* Everything here is in a backup as of now: the time, and the records dated ahead of it (js/store.js saveAhead). */
async function noteBackup(){
  const at = Date.now();
  try{ localStorage.setItem(LAST_BACKUP, String(at)); }catch(e){}      // at once: the download has started
  saveAhead(await aheadOf(at));
}
/* Why restoreFrom() would refuse the file just made (its own limits), in words; '' when it will take it. */
async function whyTooBig({blob, listBytes}){
  const gb = (n, round) => n >= 1e9 ? `${round(n / 1e8) / 10} GB` : mb(n);       // the file's size rounds up: never "1.5 GB, up to 1.5 GB"
  const over = (what, size, max) => `${what} ${gb(size, Math.ceil)}, and ChartShark can restore up to ${gb(max, Math.floor)}.`;
  if(blob.size > restoreLimits.maxFile) return over('It is', blob.size, restoreLimits.maxFile);
  if(listBytes > restoreLimits.maxJson) return over('Its list of songs, setlists and pen marks is', listBytes, restoreLimits.maxJson);
  return await directoryProblem(blob, restoreLimits.maxDirectory) ? 'It has more files in it than ChartShark can restore.' : '';
}
/* A box that stays until OK. `whole`: nothing was left out of the file. */
function showTooBig(why, whole){
  const m = modal(`<h2>Backup too big</h2><p>This backup is too big to bring back. ${esc(why)} ${whole ? 'It still holds every PDF, and a computer can open it.' : 'A computer can still open it.'} Delete charts you no longer need, then back up again.</p>
    <div class="btns"><button class="pri" data-x>OK</button></div>`);
  m.classList.add('backupbig');
  m.querySelector('[data-x]').onclick = () => m.remove();
}

/* Back up: a box says what it is doing ("Packing song 12 of 74…", then the percentage of the file) and has Stop, which
   works at any point and saves nothing (and leaves "last backup" as it was). */
export async function backupNow(b){
  if(!state.songs.length && !state.sets.length){ toast('Nothing to back up yet'); return; }
  const label = b && b.textContent;                     // no button when it is started from the menu (the box below says what is happening)
  if(b){ b.disabled = true; b.textContent = 'Working…'; }
  const job = busy('Backing up', 'Getting ready…');      // before the first await
  let saved = false;
  try{
    const made = await makeBackup(job);
    const big = made ? await whyTooBig(made) : '';
    job.close();
    if(!made) toast('Backup stopped. Nothing was saved.');
    else if(saveBlob(made.blob, backupName(Date.now()))){
      const {skipped, noPdf, unread, left} = made;
      saved = true;
      /* a file restore would refuse is still saved, but it is not a backup: the reminder stays */
      if(!big) toast(skipped ? `Backup saved. ${skipped == 1 ? '1 song had' : skipped + ' songs had'} no PDF and ${skipped == 1 ? 'was' : 'were'} left out.` : 'Backup saved');
      if(!unread.length && !big) await noteBackup();
      if(left.length || noPdf.length || unread.length) showLeft([...noPdf, ...left], unread);
      if(big) showTooBig(big, !(left.length || noPdf.length || unread.length));
    }
  }
  catch(err){ job.close(); toast(explainError(err, 'Backup failed. Nothing was lost.')); }
  if(b){ b.disabled = false; b.textContent = label; }
  if(saved) hooks.render();         // the backup reminder on the Library changes
}

/* Caps for reading a backup (changeable by the tests). A backup made by the app or the converter is STORED (not compressed), so what
   it unpacks to is about its own size; `ratio` and `slack` leave room for a backup someone re-zipped on a computer. maxFile: the
   file itself; maxDirectory: the zip's list of files, in bytes (about 100000 files); maxJson: library.json; the PDFs together may
   unpack to the file's size times `ratio` plus `slack`, and never more than 3 GB. */
export const restoreLimits = {maxFile:1.5e9, maxDirectory:10e6, maxJson:200e6, ratio:10, slack:100e6};

/* Restore is all or nothing. First everything is checked (the zip is readable and undamaged, library.json is ours,
   every song has its PDF and the PDF matches the hash the backup recorded); then, on a tablet that holds anything, the person is
   asked, in plain words, what will be replaced (js/restoreask.js); only then is it written, in one transaction, together with the
   archived copies of every chart and mark it would otherwise lose and a copy of every setlist changed here since the backup
   (js/restoreplan.js). Any problem, a Cancel, a change made meanwhile in another tab, or an interrupted page, leaves the library
   exactly as it was. Restored records keep the backup's own `updated` (a later Sync brings back what the other tablet changed since).
   opts.drive: Google Drive is set up on this tablet (the question then says what the next Sync does). */
export async function restoreFrom(f, render, {drive = false} = {}){
  if(!f) return;
  /* A box says what is happening, opened before the first await so nothing looks frozen: "Opening the backup…", "Checking
     song 12 of 74…", "Comparing with this tablet…", then (after the question) "Keeping chart 1 of 2…", "Saving to this tablet…".
     Stop works while it is only reading, checking and copying (nothing has been written yet) and says "Restore stopped. Nothing
     was changed."; from the one write on, Stop is taken away. */
  let job = busy('Restoring a backup', 'Opening the backup…');
  const stop = msg => { job.close(); toast(msg); };
  const wasStopped = () => { if(!job.stopped) return false; stop('Restore stopped. Nothing was changed.'); return true; };
  let data, zip, room = 0;
  if(f.size > restoreLimits.maxFile) return stop('That backup is too big for this tablet to open. Nothing was changed.');
  try{
    /* The zip's list of files is measured before JSZip opens it (it builds memory for every record), and it is opened WITHOUT
       checkCRC32, which would inflate every entry just to open it: a small file of deflated zeros could ask for gigabytes.
       Instead every entry is read against a cap, library.json is checked against the CRC-32 the zip records, and each PDF
       against its recorded SHA-256 (or its CRC-32 when the backup has no hash, as a version 1 backup may not). */
    const dir = await directoryProblem(f, restoreLimits.maxDirectory);
    if(dir === TOO_MANY) return stop('That backup has too many files in it. Nothing was changed.');
    if(dir === NOT_PACKAGE) return stop('That file is not a ChartShark backup');
    zip = await JSZip.loadAsync(f);
    const entry = zip.file('library.json');
    if(!entry) throw new Error('not a backup');
    /* a first, cheap refusal from the sizes the zip says it holds (they can lie: the reads below are the real guard) */
    room = Math.min(3e9, f.size * restoreLimits.ratio + restoreLimits.slack);
    let declared = 0;
    for(const e of Object.values(zip.files)) if(!e.dir && (e.name === 'library.json' || /^files\/[^/]+\.pdf$/.test(e.name))) declared += Number(e._data && e._data.uncompressedSize) || 0;
    if(declared > room) return stop('That backup is too big to read. Nothing was changed.');
    const raw = await readCapped(entry, Math.min(restoreLimits.maxJson, room));
    if(!raw) return stop('That backup is too big to read. Nothing was changed.');
    const want = entry._data && entry._data.crc32;
    if(typeof want !== 'number' || crc32(raw) !== want >>> 0) return stop('That backup is damaged. Nothing was changed.');
    room -= raw.length;
    data = JSON.parse(new TextDecoder().decode(raw));
    if(data.app !== 'setlist-stand' || !Array.isArray(data.songs) || !Array.isArray(data.sets)) throw new Error('not a backup');
  }catch(err){
    if(await willNotRead(f, err)) return stop(cannotRead('file'));       // a good backup that is only out of reach is not "not a backup"
    if(zip && zip.file('share.json')) return stop('That is a share package, not a backup. Use Import a share package. Nothing was changed.');
    return stop(/crc|corrupt/i.test(String(err && err.message)) ? 'That backup is damaged. Nothing was changed.' : 'That file is not a ChartShark backup');
  }
  if(wasStopped()) return;
  /* From here on everything stays inside a try: whatever a file holds, the box closes with a message. */
  let n = 0, sets = 0, k = 0, badGig = 0, droppedMarks = 0, total = 0, plan, keep;
  const room0 = room, incoming = new Map();     // incoming: song id -> {blob, hash}
  /* each backup record's own `updated`, read before the upgrade fills a missing one with "now" (missing: 0): the plan compares with it */
  const raw = {songs:new Map(), sets:new Map(), colls:new Map()};
  try{
    const v = data.version;
    if(v !== undefined && typeof v !== 'number' && !(typeof v === 'string' && v.trim() && Number.isFinite(Number(v)))) return stop('That file is not a ChartShark backup');
    if(Number(v) > BACKUP_VERSION) return stop('That backup was made by a newer version of ChartShark. Update the app, then try again. Nothing was changed.');
    /* a deletion marker's time that is not one becomes 0 (it then deletes nothing newer), before the check that refuses it from Drive */
    for(const s of data.songs) if(isObj(s) && s.deleted && s.updated != null) s.updated = timeOf(s.updated);
    const bad = validateBackup(data);
    if(bad) return stop(`That backup has something the app can't read (${bad}). Nothing was changed.`);
    droppedMarks = cleanInk(data);                 // marks that cannot be drawn are left out (counted), the rest of the backup restores as it is
    total = data.songs.filter(s => !s.deleted).length;
    for(const [store, list] of [['songs', data.songs], ['sets', data.sets], ['colls', data.colls || []]]) for(const r of list) raw[store].set(r.id, timeOf(r.updated));
    for(const s of data.songs){
      if(wasStopped()) return;
      if(s.deleted) continue;
      job.say(`Checking song ${++k} of ${total}…`);
      const entry = zip.file('files/' + s.id + '.pdf');
      if(!entry) return stop(`That backup is missing the PDF for "${s.title || s.song || s.id}". Nothing was changed.`);
      const buf = await readCapped(entry, room);
      if(!buf) return stop(`That backup is too big to read: its PDFs add up to more than ${mb(room0)}. Nothing was changed.`);
      room -= buf.length;
      if(s.hash) s.hash = s.hash.toLowerCase();
      /* JSZip no longer checks CRCs: a PDF is checked against its recorded SHA-256, or against the zip's CRC-32 when there is none.
         The SHA-256 is kept either way: the plan compares the charts with it. */
      const h = await sha256(buf);
      if(s.hash ? h !== s.hash : crc32(buf) !== (entry._data && entry._data.crc32) >>> 0) return stop(`That backup is damaged ("${s.title || s.song || s.id}" does not match). Nothing was changed.`);
      upgradeSong(s);
      incoming.set(s.id, {blob:new Blob([buf], {type:'application/pdf'}), hash:h});
    }
    for(const st of data.sets){
      if(st.deleted) continue;
      /* A gig that is not a real date is dropped and counted (the rest of the setlist is kept, its `updated` as the backup has it);
         everywhere else a bad gig is just ignored when a list is drawn, and setProblem never refuses a set for it. */
      if(st.gig != null && !gigOf(st)){ delete st.gig; badGig++; }
      upgradeSet(st);
    }
    for(const c of data.colls || []) if(!c.deleted) upgradeColl(c);
    if(wasStopped()) return;
    job.say('Comparing with this tablet…');
    plan = await planRestore(data, incoming, {raw});
  }catch(err){ return stop(explainError(err, 'Could not restore that backup. Nothing was changed.')); }
  if(wasStopped()) return;
  /* An empty tablet (nothing live on it: deletion markers do not count) has nothing to lose, so it is not asked. Otherwise the box
     closes while the question is open (nothing has been written; an update reload there loses nothing) and a new one opens after.
     A chart the question promised to keep whose whole file cannot be read at the keep step: nothing is written, and the question
     comes again with that chart counted and named as one that cannot be kept. */
  let answer = 'keep';
  const unreadable = new Set();
  for(;;){
    if(!plan.empty){
      job.close();
      try{ answer = await askRestore(plan, data.saved, drive); }
      catch(err){ toast(explainError(err, 'Could not restore that backup. Nothing was changed.')); return; }
      if(!answer){ toast('Restore cancelled. Nothing was changed.'); return; }
      job = busy('Restoring a backup', 'Getting ready…');
    }
    try{ keep = await buildKeeps(plan, job, {copies:answer !== 'nokeep'}); break; }
    catch(err){
      if(!(err && err.unreadable) || unreadable.has(err.unreadable)) return stop(explainError(err, 'Could not restore that backup. Nothing was changed.'));
      unreadable.add(err.unreadable);
      job.say('Comparing with this tablet…');
      try{ plan = await planRestore(data, incoming, {raw, unreadable}); }
      catch(e){ return stop(explainError(e, 'Could not restore that backup. Nothing was changed.')); }
      if(wasStopped()) return;
    }
  }
  if(wasStopped() || !keep) return;
  try{
    const ops = [], here = plan.here;
    /* Every op that writes over or removes a record here carries the `updated` the plan read (null: there was none), so a change
       made while the question was open (another tab) refuses the whole write instead of being lost. A deletion marker only wins
       over a record here that is not newer than it. */
    /* The check for a record or page as read: none, or no `updated` (an old bare-list page): it must still have none; a number or text:
       exactly that; anything else (an object, NaN) cannot be compared once read again, so it is written over unguarded, as before. */
    const check = ifUpdatedOf;
    const guard = (store, id) => { const r = here[store].get(id); return r ? check(r.updated) : {ifUpdated:null}; };
    const newerHere = (store, m) => { const r = here[store].get(m.id); return !!r && !r.deleted && timeOf(r.updated) > timeOf(m.updated); };
    /* the pages of a live song here that the restore writes over or deletes: one guarded delete per page (a stroke drawn meanwhile,
       even on a blank page, makes the write stale), then {deleteInkFor} for any stray page */
    const inkGuards = id => {
      const t = here.songs.get(id), out = [];
      if(!t || t.deleted) return out;
      const n = Math.min(timeOf(t.pages), MAX_PAGES);
      const guarded = p => { const key = id + ':' + p, raw = plan.inkHere.get(key); out.push({store:'ink', key, delete:true, ...(raw == null ? {ifUpdated:null} : check(raw.updated))}); };
      for(let p = 1; p <= n; p++) guarded(p);
      for(const p of plan.inked.get(id) || []) if(p > n && p <= MAX_PAGES) guarded(p);      // stored pages past the record's count
      return out;
    };
    for(const s of data.songs){
      if(s.deleted){
        if(newerHere('songs', s)) continue;           // keep the newer song here, with its PDF and annotations
        /* a deleted song: its PDF and annotations on this tablet go too, in the same transaction (a copy is kept when they would be lost) */
        ops.push(...inkGuards(s.id), {store:'files', key:s.id, delete:true}, {deleteInkFor:s.id}, {store:'songs', key:s.id, value:marker(s), ...guard('songs', s.id)});
        continue;
      }
      /* this tablet's annotations of the song are replaced by the backup's (the ink puts come later in the same transaction) */
      ops.push(...inkGuards(s.id), {store:'files', key:s.id, value:incoming.get(s.id).blob}, {store:'songs', key:s.id, value:s, ...guard('songs', s.id)}, {deleteInkFor:s.id}); n++;
    }
    for(const st of data.sets){
      if(st.deleted){ if(!newerHere('sets', st)) ops.push({store:'sets', key:st.id, value:marker(st), ...guard('sets', st.id)}); continue; }
      ops.push({store:'sets', key:st.id, value:st, ...guard('sets', st.id)}); sets++;
    }
    for(const c of data.colls || []){                    // none in a version 1 or 2 backup
      if(c.deleted){ if(!newerHere('colls', c)) ops.push({store:'colls', key:c.id, value:marker(c), ...guard('colls', c.id)}); continue; }
      ops.push({store:'colls', key:c.id, value:c, ...guard('colls', c.id)});
    }
    /* only pages of the backup's live songs (a page for a song the backup does not list, or deletes, is left out: the page here of a
       song that "stays as it is" is not written over) */
    for(const [k, v] of Object.entries(data.ink || {})) if(incoming.has(k.split(':')[0])) ops.push({store:'ink', key:k, value:upgradeInk(v).record});
    if(wasStopped()) return;
    job.lock('Saving to this tablet…');                 // the one write: from here Stop is gone, and Escape does nothing
    await putAll([...keep.ops, ...ops]);
    clearUndo();                                         // the library was replaced: nothing before it can be undone (js/undo.js)
    /* A restored library counts as backed up until the next change: the restored records are not "changes since the last backup".
       Only when the backup holds everything now here: not when copies were kept, nor when songs, setlists or collections that are
       not in the backup stay on this tablet (they are in no backup yet). */
    if(!keep.charts && !keep.sets && !plan.anyStays) await noteBackup();
  }catch(err){
    return stop(err && err.name === 'StaleWrite' ? 'Something on this tablet changed while the restore was waiting. Nothing was changed. Try the restore again.'
      : explainError(err, 'Could not restore that backup. Nothing was changed.'));
  }
  /* The backup is written by now: a problem from here on must not say "Nothing was changed". */
  try{
    await load(); await ensureHashes(); job.close(); render();
    const shown = restoredText(n, sets, badGig, keep);
    if(droppedMarks) shown.more.push(`${droppedMarks == 1 ? '1 mark that' : droppedMarks + ' marks that'} could not be read ${droppedMarks == 1 ? 'was' : 'were'} left out.`);
    showRestored(shown);
  }catch(err){ stop('The backup was restored, but the screen did not update. Reload the app to see it.'); }
  job.close();
}

const marker = r => ({id:r.id, deleted:true, updated:timeOf(r.updated)});

/* ---------- what a backup may hold ----------
   Checked before anything is written. Returns null when the backup is fine, else a short reason (shown to the user).
   Ids end up in the page's HTML and in storage keys, so they are held to a plain set of characters. */
export {ID_RE};                  // defined in js/store.js (cleanColls needs it too)
/* songs, sets, colls and ink (pages of marks) are no more than a sync takes (CAP in js/sync.js), so a restored library can always
   sync; `record` is the longest one song, setlist or collection may be, written as text. */
export const LIMITS = {songs:20000, sets:5000, colls:2000, ink:100000, record:1e6, collRefs:1000, items:20000, text:2000, pages:MAX_PAGES, strokes:50000, points:200000};
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
export const okId = id => typeof id === 'string' && ID_RE.test(id);
export const okText = v => v === undefined || v === null || (typeof v === 'string' && v.length <= LIMITS.text);
export const okPage = p => Number.isInteger(p) && p >= 1 && p <= LIMITS.pages;
const cut = v => { try{ return JSON.stringify(String(v)).slice(0, 40); }catch(e){ return 'of an odd kind'; } };     // some values cannot even be turned into words
function sizeProblem(r, what){
  try{ return JSON.stringify(r).length > LIMITS.record ? `a ${what} of more than ${LIMITS.record} characters` : null; }
  catch(e){ return `a ${what} nested too deep`; }
}
/* A song's or setlist's `colls`: absent is fine (older backups); otherwise a list of plain ids. An id of a collection that is not in
   the backup is allowed (it is ignored when a list is drawn). Returns a reason, or null. */
function badColls(r, who){
  if(r.colls == null) return null;
  if(!Array.isArray(r.colls)) return `${who} has collections that are not a list`;
  if(r.colls.length > LIMITS.collRefs) return `${who} is in more than ${LIMITS.collRefs} collections`;
  for(const id of r.colls) if(!okId(id)) return `${who} has a collection id ${cut(id)}`;
  return null;
}
/* One record of each kind, checked on its own: null when it is fine, else the short reason. validateBackup() checks every record
   of a backup with them, and a sync checks every record that comes from Drive with them. A field this code does not know is
   allowed (a newer version may add one); a deletion marker needs only a plain id and `deleted: true`. */
export function songProblem(s){
  if(!isObj(s)) return 'a song that is not a record';
  if(!okId(s.id)) return 'a song id ' + cut(s.id);
  if(s.deleted){
    if(s.deleted !== true) return 'a deleted song marked ' + cut(s.deleted);
    if(s.updated != null && !((typeof s.updated === 'number' || typeof s.updated === 'string') && Number.isFinite(Number(s.updated)))) return 'a deleted song with time ' + cut(s.updated);
    return null;
  }
  if(!okPage(s.pages)) return `song ${s.id} has ${cut(s.pages)} pages`;
  for(const k of ['title', 'song', 'artist', 'version']) if(!okText(s[k])) return `song ${s.id} has a ${k} that is not short text`;
  const bad = badColls(s, `song ${s.id}`); if(bad) return bad;
  if(s.hash != null && !(typeof s.hash === 'string' && /^[0-9a-f]{64}$/.test(s.hash.toLowerCase()))) return `song ${s.id} has hash ${cut(s.hash)}`;
  return null;
}
export function setProblem(st){
  if(!isObj(st)) return 'a setlist that is not a record';
  if(!okId(st.id)) return 'a setlist id ' + cut(st.id);
  if(st.deleted){
    if(st.deleted !== true) return 'a deleted setlist marked ' + cut(st.deleted);
    return null;
  }
  if(typeof st.name !== 'string' || st.name.length > LIMITS.text) return `setlist ${st.id} has a name that is not short text`;
  const bad = badColls(st, `setlist ${st.id}`); if(bad) return bad;
  if(st.items != null){
    if(!Array.isArray(st.items)) return `setlist ${st.id} has items that are not a list`;
    if(st.items.length > LIMITS.items) return `setlist ${st.id} has more than ${LIMITS.items} items`;
    for(const it of st.items){
      if(!isObj(it)) return `setlist ${st.id} has an item that is not a record`;
      if(it.type === 'song'){ if(!okId(it.id)) return `setlist ${st.id} has a song id ${cut(it.id)}`; }
      else if(it.type === 'break'){
        if(!okId(it.id)) return `setlist ${st.id} has a break id ${cut(it.id)}`;
        if(typeof it.name !== 'string' || it.name.length > LIMITS.text) return `setlist ${st.id} has a break name that is not short text`;
      }
      else return `setlist ${st.id} has an item of type ${cut(it.type)}`;
    }
  } else if(st.songs != null){                       // version 1: songs:[ids]
    if(!Array.isArray(st.songs)) return `setlist ${st.id} has songs that are not a list`;
    if(st.songs.length > LIMITS.items) return `setlist ${st.id} has more than ${LIMITS.items} items`;
    for(const id of st.songs) if(!okId(id)) return `setlist ${st.id} has a song id ${cut(id)}`;
  }
  return null;
}
export function collProblem(c){
  if(!isObj(c)) return 'a collection that is not a record';
  if(!okId(c.id) || c.id === 'all') return 'a collection id ' + cut(c.id);       // "all" is the picker's own button
  if(c.deleted){
    if(c.deleted !== true) return 'a deleted collection marked ' + cut(c.deleted);
    return null;
  }
  if(typeof c.name !== 'string' || c.name.length > LIMITS.text) return `collection ${c.id} has a name that is not short text`;
  return null;
}
export function validateBackup(data){
  if(!isObj(data) || !Array.isArray(data.songs) || !Array.isArray(data.sets)) return 'no song or setlist list';
  if(data.songs.length > LIMITS.songs) return `more than ${LIMITS.songs} songs`;
  if(data.sets.length > LIMITS.sets) return `more than ${LIMITS.sets} setlists`;
  if(data.ink != null && !isObj(data.ink)) return 'the annotations are not a list of pages';
  if(data.ink && Object.keys(data.ink).length > LIMITS.ink) return `more than ${LIMITS.ink} pages of marks`;
  if(data.colls != null){                                  // a version 1 or 2 backup has none
    if(!Array.isArray(data.colls)) return 'the collections are not a list';
    if(data.colls.length > LIMITS.colls) return `more than ${LIMITS.colls} collections`;
  }
  for(const [list, what] of [[data.songs, 'song'], [data.sets, 'setlist'], [data.colls || [], 'collection']]){
    const seen = new Set();
    for(const r of list){ if(isObj(r) && okId(r.id)){ if(seen.has(r.id)) return `the ${what} id ${r.id} twice`; seen.add(r.id); } }
  }
  for(const [list, problem, what] of [[data.songs, songProblem, 'song'], [data.sets, setProblem, 'setlist'], [data.colls || [], collProblem, 'collection']])
    for(const r of list){ const bad = problem(r) || sizeProblem(r, what); if(bad) return bad; }
  for(const [k, v] of Object.entries(data.ink || {})){ const bad = inkProblem(k, v); if(bad) return bad; }
  return null;
}
/* One ink page (key "songId:page", value {updated, strokes} or an old bare list), checked as a restore checks it: the key
   and the counts. Nothing else (a restore keeps a page whole). A sync checks a page from Drive with this first, then with
   inkShapeProblem() in js/syncink.js. */
export function inkProblem(k, v){
  const m = /^([^:]*):(\d+)$/.exec(k);
  if(!m || !okId(m[1]) || !okPage(Number(m[2]))) return 'an annotation page ' + cut(k);
  const strokes = Array.isArray(v) ? v : isObj(v) && Array.isArray(v.strokes) ? v.strokes : [];
  if(strokes.length > LIMITS.strokes) return `page ${k} has more than ${LIMITS.strokes} strokes`;
  for(const s of strokes) if(isObj(s) && Array.isArray(s.p) && s.p.length > LIMITS.points) return `page ${k} has a stroke of more than ${LIMITS.points} points`;
  return null;
}

/* After validateBackup(): the marks on the pages of the backup's live songs that could not be DRAWN are taken out of `data`, and
   their number is returned (told to the person after the restore; the restore itself is not refused for them). A note needs a text
   string; a pen or highlighter line needs a list of points that are each two numbers; an erase marker is kept as it is. A colour
   that is not "#rrggbb" is replaced by black (the mark stays). Works on the page's own list in place, in either form (a bare list or
   {updated, strokes}). Sync checks the same things its own way (inkShapeProblem in js/syncink.js) and refuses a page instead. */
export function cleanInk(data){
  const live = new Set(data.songs.filter(s => !s.deleted).map(s => s.id));
  let dropped = 0;
  for(const [k, v] of Object.entries(data.ink || {})){
    if(!live.has(k.split(':')[0])) continue;
    const bare = Array.isArray(v);
    const list = bare ? v : isObj(v) && Array.isArray(v.strokes) ? v.strokes : null;
    if(!list) continue;
    const kept = [];
    list.forEach((s, i) => {
      if(!isObj(s)){ kept.push(s); return; }               // not a record: upgradeInk() drops it later, as it always did
      /* an old bare list gets its ids from each mark's place and content (oldId): fix them now, before a mark is taken out or its
         colour changed, so every mark keeps the id every other tablet gives it */
      const m = cleanMark(bare && !s.id ? {...s, id:oldId(s, i)} : s);
      if(!m) dropped++; else kept.push(m);
    });
    list.splice(0, list.length, ...kept);
  }
  return dropped;
}
