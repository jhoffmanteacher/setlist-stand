/* A thin client for the drop-off: a Firestore database over fetch(), with no Google code, no key and no sign-in (the address is
   in js/dropconfig.js). Every call can be aborted (signal). Failures become a DropError that carries one plain sentence
   (`plain`, read by explainError() in errors.js). The name of a delivery is worked out from the code, so neither it nor any
   address ever goes into the Problem log or a message. Every request here is safe to send twice. */
import {DROP_API} from './dropconfig.js';
import {logProblem} from './errors.js';
import {MAX_PARTS} from './dropcode.js';

/* `retries` more tries for no answer or a busy server, pausing pauseMs, then twice that, and so on; timeoutMs is the longest
   one try may take. A part (1 MB, maybe over a poor connection) has partRetries and partTimeoutMs, so that a short loss of
   Wi-Fi does not end a send or a get. undoMs is the wait before a failed send is tidied a second time (js/dropsend.js).
   A loop makes them small. */
export const tuning = {retries:3, partRetries:5, pauseMs:1000, timeoutMs:20000, partTimeoutMs:180000, undoMs:5000};

const OTHER = 'The online drop-off did not work as expected. Try again later. Until then, charts can be shared as a file.';
const MESSAGES = {
  offline: 'Cannot reach the online drop-off. Check the internet connection, then try again.',
  full:    'The online drop-off has used up its free amount for now. It usually works again the next day. Until then, charts can be shared as a file.',
  busy:    'The online drop-off is busy right now. Wait a minute, then try again.',
  none:    'There are no charts for that code. Check each letter and number. A code works for 24 hours, so if it is older, ask for a new one.',
  ended:   'That code no longer works. A code lasts 24 hours, so ask for a new one.',
  partial: 'Those charts are not all there. The sender may have stopped sharing them. Ask for a new code.',
  damaged: 'Those charts arrived damaged. Try again, or ask for a new code.',
  newer:   'Those charts were sent from a newer ChartShark. Update this one, then try again.',
};
export class DropError extends Error {
  constructor(kind, {status = 0} = {}){
    super(`Drop-off ${kind}${status ? ' ' + status : ''}`);
    this.name = 'DropError'; this.kind = kind; this.status = status;
    this.plain = MESSAGES[kind] || OTHER;
  }
}
/* A failure the person cannot fix leaves one quiet line: the kind and the status, nothing else. */
function fail(err){
  if(err instanceof DropError && (err.kind === 'odd' || err.kind === 'refused')) logProblem('drop', `Drop-off ${err.kind} ${err.status}`, {quiet:true});
  throw err;
}
const odd = () => new DropError('odd', {status:200});

const DOCS = DROP_API.slice(DROP_API.indexOf('projects/')) + '(default)/documents';      // how documents are named inside a request
const HEX = /^[0-9a-f]{32}$/;
const docName = (id, n) => {
  if(!HEX.test(id)) throw new DropError('odd');
  return `${DOCS}/drops/${id}` + (n === undefined ? '' : `/parts/${n}`);
};
/* A whole number of parts from a header's fields, or 0. */
function partsOf(fields){
  const s = fields && fields.parts && fields.parts.integerValue, n = typeof s === 'string' && /^\d{1,3}$/.test(s) ? Number(s) : 0;
  return n >= 1 && n <= MAX_PARTS ? n : 0;
}

const aborted = () => new DOMException('Aborted', 'AbortError');
/* An AbortController that also follows `signal`; end() lets go of it (and of the time limit, when one is given). */
export function follow(signal, ms){
  const ac = new AbortController(), stop = () => ac.abort();
  if(signal){ if(signal.aborted) stop(); else signal.addEventListener('abort', stop, {once:true}); }
  const t = ms ? setTimeout(stop, ms) : 0;
  return {ac, end:() => { clearTimeout(t); if(signal) signal.removeEventListener('abort', stop); }};
}
function pause(ms, signal){
  return new Promise((res, rej) => {
    if(signal && signal.aborted) return rej(aborted());
    const t = setTimeout(() => { if(signal) signal.removeEventListener('abort', stop); res(); }, ms);
    const stop = () => { clearTimeout(t); rej(aborted()); };
    if(signal) signal.addEventListener('abort', stop, {once:true});
  });
}

/* What a 409 means: the document is there already, or (ABORTED) too much contention, which another try gets past. */
async function conflict(res){
  try{ return (await res.json()).error.status === 'ALREADY_EXISTS' ? 'exists' : 'busy'; }
  catch(e){ return 'busy'; }
}

/* One request (GET, or POST when there is `json`), with its retries. Resolves to the answer's JSON; throws a DropError (its
   `again` says an earlier try was made) or an AbortError. `part`: it carries a part, which is waited for longer and tried more
   often, also while the tablet says it is offline; anything else gives up at once when it is offline before the first try. */
async function call(path, {json, signal, part = false} = {}){
  const url = DROP_API + '(default)/documents' + path;
  if(!url.startsWith(DROP_API)) throw new DropError('odd');
  const retries = part ? tuning.partRetries : tuning.retries;
  let refusals = 0;
  for(let attempt = 0; ; attempt++){
    if(signal && signal.aborted) throw aborted();
    let kind = 'offline', status = 0;
    if(navigator.onLine === false){
      if(!part && !attempt) throw new DropError('offline');
    }else{
      const one = follow(signal, part ? tuning.partTimeoutMs : tuning.timeoutMs);
      try{
        const res = await fetch(url, {method:json ? 'POST' : 'GET', signal:one.ac.signal, credentials:'omit', referrerPolicy:'no-referrer',
          cache:'no-store', redirect:'error', ...(json ? {headers:{'Content-Type':'application/json'}, body:JSON.stringify(json)} : {})});
        status = res.status;
        if(res.ok) return await res.json();
        kind = status === 429 ? 'full' : status >= 500 ? 'busy' : status === 409 ? await conflict(res) : status === 404 ? 'missing'
          : status === 403 || status === 401 ? 'refused' : 'odd';
      }catch(err){
        if(signal && signal.aborted) throw aborted();
        kind = err && err.name === 'SyntaxError' ? 'odd' : 'offline';      // else no answer (or none in time)
      }finally{ one.end(); }
    }
    /* The real database once refused a perfectly good part, minutes after its rules were published (one write in some 900):
       a refused WRITE of a part gets two more tries, so that this does not end a send. Nothing else refused is tried again. */
    const oddRefusal = status === 403 && part && !!json && ++refusals <= 2;
    if((kind === 'offline' || kind === 'full' || kind === 'busy' || oddRefusal) && attempt < retries){ await pause(tuning.pauseMs * 2 ** attempt, signal); continue; }
    const e = new DropError(kind, {status}); e.again = attempt > 0;
    throw e;
  }
}
async function commit(writes, signal, part){
  const j = await call(':commit', {json:{writes}, signal, part});
  if(!j || typeof j.commitTime !== 'string') throw odd();
}

/* The header of a delivery. The server writes the time itself. Throws `exists` when the name is taken. */
export async function createDrop(id, parts, {signal} = {}){
  try{
    await commit([{update:{name:docName(id), fields:{v:{integerValue:'1'}, parts:{integerValue:String(parts)}}}, currentDocument:{exists:false},
      updateTransforms:[{fieldPath:'made', setToServerValue:'REQUEST_TIME'}]}], signal);
  }catch(err){ fail(err); }
}
/* bytes -> base64, in pieces (one call with a million arguments would not fit the stack). */
function toBase64(bytes){
  let s = '';
  for(let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export async function putPart(id, n, bytes, {signal} = {}){
  try{
    await commit([{update:{name:docName(id, n), fields:{data:{bytesValue:toBase64(bytes)}}}, currentDocument:{exists:false}}], signal, true);
  }catch(err){
    /* `exists` is our own piece, on any try: a browser sends a POST again by itself when the connection dies before the answer.
       Pieces only go up after our own createDrop() made their header under a random name. */
    if(err.kind !== 'exists') fail(err);
  }
}
export async function readDrop(id, {signal} = {}){
  try{
    const j = await call('/drops/' + docName(id).split('/').pop(), {signal});
    const fields = j && j.fields, s = fields && fields.v && fields.v.integerValue, v = typeof s === 'string' ? Number(s) : 0;
    if(!Number.isInteger(v) || v < 1) throw odd();
    if(v > 1) throw new DropError('newer');
    const parts = partsOf(fields);
    if(!parts) throw odd();
    return {v, parts};
  }catch(err){
    if(err.kind === 'missing') throw new DropError('none', {status:err.status});
    if(err.kind === 'refused') throw new DropError('ended', {status:err.status});
    fail(err);
  }
}
export async function getPart(id, n, {signal} = {}){
  try{
    const j = await call(`/drops/${docName(id).split('/').pop()}/parts/${n}`, {signal, part:true});
    const s = j && j.fields && j.fields.data && j.fields.data.bytesValue;
    if(typeof s !== 'string') throw odd();
    if(s.length > 1333336 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4) throw new DropError('damaged');
    const raw = atob(s);
    if(raw.length > 1000000) throw new DropError('damaged');
    const out = new Uint8Array(raw.length);
    for(let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }catch(err){
    if(err.kind === 'missing' || err.kind === 'refused') throw new DropError('partial', {status:err.status});
    fail(err);
  }
}

/* The header alone. The database refuses it while part 0 is there. No Problem log line: the caller decides what a failure means. */
export async function removeHeader(id, {signal} = {}){
  await commit([{delete:docName(id)}], signal);
}
/* Parts from the last to the first, ten to a commit, the header in the last one: the order the database's rules allow. */
async function erase(id, parts, signal){
  for(let top = parts - 1; top >= 0; top -= 10){
    const writes = [];
    for(let n = top; n >= 0 && n > top - 10; n--) writes.push({delete:docName(id, n)});
    if(top < 10) writes.push({delete:docName(id)});
    await commit(writes, signal);
  }
}
/* `quiet`: no Problem log line, for a try that will be made again. */
export async function removeDrop(id, parts, {signal, quiet = false} = {}){
  try{
    if(!(Number.isInteger(parts) && parts >= 1 && parts <= MAX_PARTS)) throw new DropError('odd');
    await erase(id, parts, signal);
  }catch(err){ if(quiet) throw err; fail(err); }
}

/* Takes away a few deliveries whose day is over, so they do not pile up. 10 minutes of clock difference is fine; a tablet whose
   clock is far ahead is refused by the database and tidies nothing. Never throws, never logs. */
export async function sweepOld({signal} = {}){
  const run = follow(signal, 30000);
  try{
    const j = await call(':runQuery', {signal:run.ac.signal, json:{structuredQuery:{from:[{collectionId:'drops'}],
      where:{fieldFilter:{field:{fieldPath:'made'}, op:'LESS_THAN', value:{timestampValue:new Date(Date.now() - 24 * 3600e3 - 600e3).toISOString()}}}, limit:20}}});
    let done = 0;
    for(const row of Array.isArray(j) ? j : []){
      const doc = row && row.document, id = doc && String(doc.name).split('/').pop(), parts = doc && partsOf(doc.fields);
      if(!doc || !HEX.test(id) || doc.name !== docName(id) || !parts) continue;
      /* The header first: a stranger's empty one that claims 100 parts then costs one request, not eleven. */
      try{ await removeHeader(id, {signal:run.ac.signal}); }
      catch(e){ if(e.kind !== 'refused') throw e; await erase(id, parts, run.ac.signal); }
      if(++done >= 5) break;
    }
  }catch(e){}
  finally{ run.end(); }
}
