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
   Drive sync: the list is emptied when a sync starts and when a backup is restored, so an Undo never reaches back past a sync (nothing that
   Drive has already seen deleted is brought back by an Undo, and a deletion question from the other tablet is never mixed with one). It is
   kept in memory only: closing or reloading the app empties it too. */
import {get, putAll, load, stamp, inkEntries, inkRecord, MAX_U} from './store.js';
import {esc, toast, hooks} from './util.js';
import {explainError} from './errors.js';
import {once} from './saving.js';

export const MAX = 20;
let steps = [], seq = 0, tries = 0;
export const undoLabel = () => steps.length ? steps[steps.length - 1].label : '';
export const lastStep = () => steps.length ? steps[steps.length - 1].id : 0;
export function clearUndo(){ steps = []; }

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
    if(k.store === 'files' && value) value = {buf:await value.arrayBuffer(), type:value.type || 'application/pdf'};
    add(k.store, k.key, value);
  }
  return out;
}
const uOf = v => v && typeof v === 'object' && !(v.buf) && Number.isFinite(Number(v.updated)) && v.updated != null ? Number(v.updated) : null;

/* Runs write() (which must throw when the save fails) and, when it went through, keeps an Undo step called `label`.
   Use it INSIDE commit()'s write function (js/saving.js), so it runs under the same once() as the change itself. */
export async function track(label, keys, write){
  const before = await readKeys(keys);
  const r = await write();
  /* the pages a song had are put back even though the write removed them: their keys came from the reads above */
  const entries = [];
  for(const b of before){
    const after = await get(b.store, b.key);
    entries.push({store:b.store, key:b.key, before:b.value, afterU:b.store === 'files' ? null : uOf(after), hadAfter:after !== undefined && after !== null});
  }
  steps.push({id:++seq, label, entries});
  if(steps.length > MAX) steps.shift();
  return r;
}

/* The putAll ops that put one step back. */
function undoOps(step){
  const ops = [];
  for(const e of step.entries){
    const b = e.before;
    if(e.store === 'files'){
      if(b) ops.push({store:'files', key:e.key, value:new Blob([b.buf.slice(0)], {type:b.type})});
      else if(e.hadAfter) ops.push({store:'files', key:e.key, delete:true});
      continue;
    }
    const guard = {ifUpdated:e.afterU};
    if(e.store === 'ink'){
      if(b) ops.push({store:'ink', key:e.key, value:inkRecord(Array.isArray(b.strokes) ? b.strokes : [], {...b, updated:Math.max(uOf(b) || 0, e.afterU || 0)}), ...guard});
      else if(e.hadAfter) ops.push({store:'ink', key:e.key, delete:true, ...guard});
      continue;
    }
    const over = {updated:Math.max(uOf(b) || 0, e.afterU || 0)};        // the new time beats both the version undone and the one put back
    if(b) ops.push({store:e.store, key:e.key, value:{...b, updated:Math.min(MAX_U, stamp(over))}, ...guard});
    else if(e.hadAfter) ops.push({store:e.store, key:e.key, value:{id:e.key, deleted:true, updated:Math.min(MAX_U, stamp(over))}, ...guard});
  }
  return ops;
}

/* Puts back the newest step (or, with `id`, only that step and only while it is still the newest: the toast after a Remove). */
export async function undo(id){
  for(let i = 0; i < 20; i++){                 // another save still running (a drag that ended a moment ago): wait for it rather than drop the Undo
    let ran = false;
    await once('undo' + (++tries), () => { ran = true; return run(id); });
    if(ran) return;
    await new Promise(r => setTimeout(r, 150));
  }
  toast('Could not undo: another change was still being saved. Nothing was changed.');
}
async function run(id){
  const step = steps[steps.length - 1];
  if(!step || (id && step.id !== id)){ toast(step ? 'Something else changed since. Use the Undo button to step back one change at a time.' : 'Nothing to undo.'); return false; }
  const ops = undoOps(step);
  let ok = false;
  try{ await putAll(ops); ok = true; }
  catch(err){
    if(err && err.name === 'StaleWrite'){
      steps.pop();                               // it can never go through now: the next tap tries the change before it
      toast(`Could not undo “${step.label}”: it was changed again since (in another tab or window). Nothing was changed.`);
    } else toast(explainError(err, 'Could not undo that. Nothing was changed.'));
  }
  if(ok){
    steps.pop();
    /* An older step that left a record exactly as this one found it now finds it as this Undo wrote it. */
    for(const o of ops){
      if(o.store === 'files') continue;
      const e = step.entries.find(x => x.store === o.store && x.key === o.key), was = uOf(e.before);
      const now = o.delete ? null : uOf(o.value);
      for(const s of steps) for(const x of s.entries) if(x.store === o.store && x.key === o.key && x.afterU === was){ x.afterU = now; x.hadAfter = !o.delete; }
    }
    toast(`Undone: ${step.label}.`);
  }
  try{ await load(); }catch(e){}
  hooks.render();
  return ok;
}

/* The button, for a screen's bar. Greyed when there is nothing to undo; its name says what it would undo. */
export const undoButtonHtml = () => {
  const l = undoLabel();
  return `<button data-undo ${l ? `aria-label="Undo: ${esc(l)}" title="Undo: ${esc(l)}"` : 'disabled aria-label="Undo (nothing to undo)"'}>Undo</button>`;
};
