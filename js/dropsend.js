/* A share package to the drop-off and back (no screen here). Sending: a new code, a header, then the zip cut into parts, each
   scrambled (js/dropcode.js) and stored (js/drop.js), one after another in order: the database's rules take a part only when the
   one before it is there, so what is stored never has a hole that could not be cleared away. Getting: the same backwards, three at a
   time. Only the parts on their way are held a second time, never the whole package. say(done, total) is told the bytes after each part. */
import {PLAIN, MAX_PARTS, newCode, keysFor, seal, open} from './dropcode.js';
import {DropError, tuning, follow, createDrop, putPart, readDrop, getPart, removeDrop, removeHeader, sweepOld} from './drop.js';

const aborted = () => new DOMException('Aborted', 'AbortError');
const stopIf = signal => { if(signal && signal.aborted) throw aborted(); };

/* job(n, signal) for n = 0 .. count-1, three at a time. The first failure stops the others; it is thrown when all have settled. */
async function each(count, signal, job){
  const all = follow(signal);
  let next = 0, failed = null;
  const run = async () => {
    while(next < count && !all.ac.signal.aborted){
      try{ await job(next++, all.ac.signal); }
      catch(e){ failed = failed || e; all.ac.abort(); }
    }
  };
  await Promise.all([run(), run(), run()]);
  all.end();
  stopIf(signal);
  if(failed) throw failed;
}

/* Resolves to {code, id, parts, until}. On any failure what was stored is taken away again. */
export async function sendDrop(blob, {signal, say = () => {}} = {}){
  const parts = Math.ceil(blob.size / PLAIN);
  if(parts < 1 || parts > MAX_PARTS) throw new DropError('odd');
  let code, id, key, until;
  /* Not waited for, and Stop does not stop it. A part still on its way can land between the tidy-up's own commits, and the
     delete of the part before it is then refused: so one more try a little later. */
  const undo = () => {
    removeDrop(id, parts, {quiet:true}).catch(() => setTimeout(() => removeDrop(id, parts).catch(() => {}), tuning.undoMs));
  };
  for(let tries = 1; ; tries++){
    code = newCode();
    ({id, key} = await keysFor(code));
    stopIf(signal);
    try{ await createDrop(id, parts, {signal}); }
    catch(e){
      if(e.kind === 'exists'){
        /* The name is taken, almost surely by our own header, sent twice by us or by the browser. The database refuses this
           delete while the header has a part, so a delivery that holds anything cannot be hurt. */
        removeHeader(id).catch(() => {});
        if(tries < 3) continue;
      }
      else if(e.again || !e.kind || e.kind === 'offline' || e.kind === 'busy') undo();   // Stop, no answer: the header may have landed
      throw e;
    }
    until = Date.now() + 24 * 3600e3;
    break;
  }
  try{
    let done = 0;
    say(0, blob.size);
    for(let n = 0; n < parts; n++){
      stopIf(signal);
      const plain = await blob.slice(n * PLAIN, (n + 1) * PLAIN).arrayBuffer();
      await putPart(id, n, await seal(key, id, n, parts, plain), {signal});
      say(done += plain.byteLength, blob.size);
    }
  }catch(e){ undo(); throw e; }
  sweepOld();
  return {code, id, parts, until};
}

/* Resolves to the zip, as a Blob. */
export async function fetchDrop(code, {signal, say = () => {}} = {}){
  const {id, key} = await keysFor(code);
  stopIf(signal);
  const {parts} = await readDrop(id, {signal}), got = new Array(parts);
  let done = 0;
  say(0, parts * PLAIN);
  await each(parts, signal, async (n, sig) => {
    const stored = await getPart(id, n, {signal:sig});
    let plain;
    try{ plain = await open(key, id, n, parts, stored); }catch(e){ throw new DropError('damaged'); }
    got[n] = new Blob([plain]);
    say(done += plain.length, parts * PLAIN);
  });
  sweepOld();
  return new Blob(got, {type:'application/zip'});
}
