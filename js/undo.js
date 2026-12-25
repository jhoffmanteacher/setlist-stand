/* Undo (Jonathan, 2026-12-02: "I made changes to a set list by mistake, and I was wishing there was an undo button").
   The Undo button on the Library and Setlists screens takes back the newest change, one tap per change, up to MAX of them:
   setlist edits (add, remove, move, breaks, rename, gig date, collections), New / Duplicate / Delete / Import setlist, song details,
   Archive, Delete song (its PDF and marks come back too), Copy song, and collection edits. Pen marks have their own Undo in Annotate.

   How: track() reads every record a change is about to write (whole, as stored) BEFORE the write and its `updated` AFTER it. Undo
   writes the "before" records back in ONE putAll():
     - each op carries `ifUpdated` = the `updated` the change left, so if anything changed that record since (another tab, a New version,
       a chart update) NOTHING is written and the person is told; no newer edit is ever written over;
     - a record put back is stamped newer than what it replaces (stamp()), so it is an ordinary new edit to the rest of the app and to Drive
       sync: it beats the version it undoes on every tablet. A record the change made (a new setlist, a copied song) becomes a deletion marker.
   Drive sync: the list is emptied when a sync starts here and when a backup is restored, so an Undo never reaches back past a sync run in
   this window (and a sync in another window that changed a record makes `ifUpdated` refuse that Undo). Writes that are not on the list
   (Add PDFs, New version, chart updates, share import, split, Paste chords, Crop, the gig-date fill-in) empty it too, so Undo never jumps
   over them to an older change. It is kept in memory only: closing or reloading the app empties it too. */
import {get, putAll, load, stamp, inkEntries, inkRecord, upgradeInk, MAX_U} from './store.js';
import {esc, toast, hooks} from './util.js';
import {explainError} from './errors.js';
import {once} from './saving.js';

export const MAX = 20;
/* PDFs held for Delete song steps: past this many bytes the oldest steps go (a step never holds more than one change). */
export const MAX_BYTES = 120e6;
let steps = [], seq = 0, tries = 0;
export const undoLabel = () => steps.length ? steps[steps.length - 1].label : '';
export const lastStep = () => steps.length ? steps[steps.length - 1].id : 0;
let gen = 0;
export function clearUndo(){ steps = []; gen++; }

/* The keys a list of putAll() ops writes: {store, key}, or {inkFor: songId} for "every ink page of that song". */
export const keysOf = ops => ops.map(o => o.deleteInkFor != null ? {inkFor:o.deleteInkFor} : {store:o.store, key:o.key});

/* The stored values of `keys`, as [{store, key, value}]: an ink range is read as its pages; a PDF is kept as its bytes (a Blob read from
   `files` must never be stored again as it is: in Safari it still points at the stored data, see .claude/rules/drive-sync.md). */
async function readKeys(keys){
  const out = [], done = new Set();
  const add = (store, key, value) => { const k = store + '\u0000' + key; if(done.has(k)) return; done.add(k); out.push({store, key, value}); };
  for(const k of keys){
    if(k.inkFor != null){
      const lo = k.inkFor + ':';
      for(const [key, value] of await inkEntries()) if(typeof key === 'string' && key.startsWith(lo) && /^\d+$/.test(key.slice(lo.length))) add('ink', key, value);
      continue;
    }
    let value = await get(k.store, k.key);
    if(k.store === 'files' && value){
      /* a stored PDF that cannot be read must never stop the change (Delete is how a broken chart goes): that change is just not undoable */
      try{ value = {buf:await value.arrayBuffer(), type:value.type || 'application/pdf'}; }
      catch(e){ out.unreadable = true; value = null; }
    }
    add(k.store, k.key, value);
  }
  return out;
}
const uOf = v => v && typeof v === 'object' && !(v.buf) && Number.isFinite(Number(v.updated)) && v.updated != null ? Number(v.updated) : null;

/* Runs write() (which must throw when the save fails) and, when it went through, keeps an Undo step called `label`.
   While any tracked change is saving (`pending`), Undo waits or refuses: some changes run under commit() only, not once(). */
/* `onUndo` (optional) runs after the step was undone (a per-tablet setting the change cleared, e.g. the default collection). */
let pending = 0;
export async function track(label, keys, write, {onUndo} = {}){
  pending++;
  try{ return await trackNow(label, keys, write, onUndo); } finally { pending--; }
}
async function trackNow(label, keys, write, onUndo){
  const gen0 = gen;
  let before;
  try{ before = await readKeys(keys); }
  catch(e){ before = null; }                   // a read that fails never stops the change: it is just not undoable
  const r = await write();
  if(!before || before.unreadable){ clearUndo(); return r; }    // not undoable, and Undo must not jump over it to an older change
  /* the pages a song had are put back even though the write removed them: their keys came from the reads above */
  const entries = [];
  try{
    for(const b of before){
      const after = await get(b.store, b.key);
      entries.push({store:b.store, key:b.key, before:b.value, afterU:b.store === 'files' ? null : uOf(after), hadAfter:after !== undefined && after !== null});
    }
  }catch(e){ clearUndo(); return r; }          // the change is saved; only its Undo is lost (and Undo must not jump over it)
  if(gen !== gen0) return r;                   // the list was emptied while this change saved (a sync started): it stays empty
  steps.push({id:++seq, label, entries, onUndo, bytes:entries.reduce((n, e) => n + (e.store === 'files' && e.before ? e.before.buf.byteLength : 0), 0)});
  while(steps.length > MAX || (steps.length > 1 && steps.reduce((n, x) => n + x.bytes, 0) > MAX_BYTES)) steps.shift();
  return r;
}

const drop = step => { steps = steps.filter(x => x !== step); };
/* The putAll ops that put one step back. */
function undoOps(step){
  const ops = [];
  for(const e of step.entries){
    const b = e.before;
    if(e.store === 'files'){
      if(b) ops.push({store:'files', key:e.key, value:new Blob([b.buf], {type:b.type})});
      else if(e.hadAfter) ops.push({store:'files', key:e.key, delete:true});
      continue;
    }
    const guard = {ifUpdated:e.afterU};
    if(e.store === 'ink'){
      const r = b ? upgradeInk(b).record : null;           // a page in the old bare-array form comes back with its strokes
      if(r) ops.push({store:'ink', key:e.key, value:inkRecord(r.strokes, {...r, updated:Math.max(uOf(r) || 0, e.afterU || 0)}), ...guard});
      else if(e.hadAfter) ops.push({store:'ink', key:e.key, delete:true, ...guard});
      continue;
    }
    const over = {updated:Math.max(uOf(b) || 0, e.afterU || 0)};        // the new time beats both the version undone and the one put back
    /* a hash filled in since (ensureHashes, which leaves `updated` alone) is kept */
    if(b) ops.push({store:e.store, key:e.key, value:{...b, ...(e.store === 'songs' && !b.hash && e.hash ? {hash:e.hash} : {}), updated:Math.min(MAX_U, stamp(over))}, ...guard});
    else if(e.hadAfter) ops.push({store:e.store, key:e.key, value:{id:e.key, deleted:true, updated:Math.min(MAX_U, stamp(over))}, ...guard});
  }
  return ops;
}

/* Puts back the newest step (or, with `id`, only that step and only while it is still the newest: the toast after a Remove).
   The button's tap is one once('undo'): a double tap undoes ONE change (there is no Redo), and a tap while another save is still
   running does nothing. The toast's Undo (with `id`) waits for a save still running (a drag that ended a moment ago) instead. */
export async function undo(id){
  if(!id){ if(pending){ toast('Still saving the last change. Try Undo again in a moment.'); return; } await once('undo', () => run()); return; }
  for(let i = 0; i < 20; i++){                 // another save still running (a drag that ended a moment ago): wait for it rather than drop the Undo
    let ran = false;
    if(!pending) await once('undo' + (++tries), () => { ran = true; return run(id); });
    if(ran) return;
    await new Promise(r => setTimeout(r, 150));
  }
  toast('Could not undo: another change was still being saved. Nothing was changed.');
}
async function run(id){
  const step = steps[steps.length - 1];
  if(id && !steps.some(x => x.id === id)){ toast('That was already undone, or can no longer be undone.'); return false; }
  if(!step || (id && step.id !== id)){ toast(step ? 'Something else changed since. Use the Undo button to step back one change at a time.' : 'Nothing to undo.'); return false; }
  for(const e of step.entries) if(e.store === 'songs' && e.before && !e.before.hash){ const cur = await get('songs', e.key); e.hash = cur && !cur.deleted && cur.hash; }
  const ops = undoOps(step);
  /* A song the change MADE (Copy song) goes back to a deletion marker, and its marks with it: refuse when it has marks the step does not
     know (drawn on the copy since), so an Undo never throws away new work. Delete the copy from the Library instead (two taps). */
  for(const e of step.entries) if(e.store === 'songs' && !e.before && e.hadAfter){
    const known = new Set(step.entries.filter(x => x.store === 'ink').map(x => x.key)), lo = e.key + ':';
    const extra = (await inkEntries()).some(([k, v]) => typeof k === 'string' && k.startsWith(lo) && !known.has(k) && upgradeInk(v).record.strokes.some(x => !x.deleted));
    if(extra){ drop(step); toast(`Could not undo \u201c${step.label}\u201d: the copy has new marks. Delete it from the Library if you no longer want it. Nothing was changed.`); hooks.render(); return false; }
  }
  let ok = false;
  try{ await putAll(ops); ok = true; }
  catch(err){
    if(err && err.name === 'StaleWrite'){
      drop(step);                               // it can never go through now: the next tap tries the change before it
      toast(`Could not undo “${step.label}”: it was changed again since. Nothing was changed.`);
    } else toast(explainError(err, 'Could not undo that. Nothing was changed.'));
  }
  if(ok){
    drop(step);
    /* An older step that left a record exactly as this one found it now finds it as this Undo wrote it. */
    for(const o of ops){
      if(o.store === 'files') continue;
      const e = step.entries.find(x => x.store === o.store && x.key === o.key), was = uOf(e.before);
      const now = o.delete ? null : uOf(o.value);
      for(const s of steps) for(const x of s.entries) if(x.store === o.store && x.key === o.key && x.afterU === was){ x.afterU = now; x.hadAfter = !o.delete; }
    }
    if(step.onUndo) try{ step.onUndo(); }catch(e){}
    toast(`Undone: ${step.label}.`);
  }
  try{ await load(); }catch(e){}
  hooks.render();
  return ok;
}

/* The button, for a screen's bar. It always reads "Undo" (Jonathan, 2026-12-25, reversing 2026-12-03's "it names the change before the
   tap": a tablet shows no tooltips, so the name is seen after the tap, in "Undone: ..."). The change is still its title and aria-label.
   Greyed when there is nothing to undo. */
export const undoButtonHtml = () => {
  const l = undoLabel();
  return l ? `<button class="undobtn" data-undo title="Undo: ${esc(l)}" aria-label="Undo: ${esc(l)}">Undo</button>`
    : '<button class="undobtn" data-undo disabled aria-label="Undo (nothing to undo)">Undo</button>';
};
