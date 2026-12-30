/*
 * A stand-in for Cloud Firestore's REST API as the drop-off uses it, at the network edge only.
 *
 * Real Firestore cannot be reached from the loops. This file answers `https://firestore.googleapis.com/**` with
 * Playwright's context.route(); the app, its service worker and its Content-Security-Policy run for real. It enforces the
 * lock of tools/dropoff/firestore.rules, written again here in JavaScript (not read from the file), and copies the shapes of
 * answers and errors from Google's own emulator. The "drop fake" loop holds it to the same table of requests
 * (tools/dropoff/cases.mjs) that tools/dropoff/lock-test.mjs runs against the emulator. Anything it does not imitate is
 * answered 501, so a loop cannot pass on behaviour the real service does not have. What differs is listed at the end.
 *
 *   const drop  = await installFakeFirestore(context);                                 // the loop sets drop.offline, drop.full, ...
 *   const dropB = await installFakeFirestore(contextB, {share: drop, name: 'B'});      // a second tablet, the SAME server
 *   const core  = newDropServer({project: 'demo-x'});  await core.handle({method: 'GET', path: '/documents/drops/' + id});
 */

const HOST = 'https://firestore.googleapis.com';
const DAY = 24 * 3600e3, MAX_BYTES = 1000000, MAX_LOOKUPS = 20, MAX_WRITES = 500, MAX_COMMIT = 4 * 1024 * 1024;
const CORE = Symbol('fake-firestore shared state');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const STATUS = {400: 'INVALID_ARGUMENT', 401: 'UNAUTHENTICATED', 403: 'PERMISSION_DENIED', 404: 'NOT_FOUND', 409: 'ALREADY_EXISTS',
  429: 'RESOURCE_EXHAUSTED', 500: 'INTERNAL', 501: 'UNIMPLEMENTED', 502: 'UNAVAILABLE', 503: 'UNAVAILABLE', 504: 'DEADLINE_EXCEEDED'};
class Answer extends Error{
  constructor(code, message){ super(message); this.code = code; }
  get json(){ return {error: {code: this.code, message: this.message, status: STATUS[this.code] || 'UNKNOWN'}}; }
}
const invalid = (message = "Payload isn't valid for request.") => new Answer(400, message);
const denied = (message = '\nfalse') => new Answer(403, message);
const unmodelled = what => new Answer(501, `fake-firestore: ${what} is not modelled`);
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
/* Real field names this file does not imitate are 501; a name Firestore does not know is 400. */
function onlyKeys(o, modelled, real, where){
  if(!isObject(o)) throw invalid();
  for(const k of Object.keys(o)){
    if(modelled.includes(k)) continue;
    if(real.includes(k)) throw unmodelled(`'${k}' in ${where}`);
    throw invalid();
  }
}

/* ---------- values: what a client sends -> the one form Firestore sends back ---------- */
const RFC3339 = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/;
function stampText(ms, micro = 0){
  const whole = new Date(ms).toISOString().slice(0, 19);
  const all = String(((ms % 1000) + 1000) % 1000).padStart(3, '0') + String(micro).padStart(3, '0');
  const frac = all === '000000' ? '' : all.endsWith('000') ? '.' + all.slice(0, 3) : '.' + all;
  return whole + frac + 'Z';
}
/* milliseconds since 1970, with the microseconds as a fraction */
function stampMs(text){
  const m = typeof text === 'string' && RFC3339.exec(text);
  const base = m ? Date.parse(m[1] + m[3]) : NaN;
  if(Number.isNaN(base)) throw invalid();
  return base + Number(((m[2] || '') + '000000').slice(0, 6)) / 1000;
}
/* standard or url-safe base64 (not both), padding optional, no spaces */
function decodeBytes(text){
  if(typeof text !== 'string') throw invalid();
  const m = /^([A-Za-z0-9+/]*|[A-Za-z0-9_-]*)=*$/.exec(text);
  if(!m || m[1].length % 4 === 1) throw invalid();
  return Buffer.from(m[1], 'base64');
}
const KINDS_REAL = ['arrayValue', 'mapValue', 'referenceValue', 'geoPointValue'];
function value(v){
  if(!isObject(v)) throw invalid();
  const keys = Object.keys(v);
  if(keys.length === 0) throw unmodelled('an empty value');
  if(keys.length > 1) throw invalid();
  const k = keys[0], x = v[k];
  if(k === 'integerValue'){
    if(typeof x === 'string' && /^\s|\s$/.test(x)) throw invalid();
    if(!(Number.isInteger(x) || (typeof x === 'string' && /^-?\d+$/.test(x)))){
      if(typeof x === 'string' && x !== '' && Number.isInteger(Number(x))) throw unmodelled(`integerValue written as '${x}'`);
      throw invalid();
    }
    const n = BigInt(x);
    if(n >= 2n ** 63n || n < -(2n ** 63n)) throw invalid();
    return {integerValue: String(n)};
  }
  if(k === 'doubleValue'){ if(typeof x !== 'number') throw unmodelled('a doubleValue that is not a number'); return {doubleValue: x}; }
  if(k === 'stringValue'){ if(typeof x !== 'string') throw invalid(); return {stringValue: x}; }
  if(k === 'booleanValue'){ if(typeof x !== 'boolean') throw invalid(); return {booleanValue: x}; }
  if(k === 'nullValue') return {nullValue: null};
  if(k === 'timestampValue'){ const ms = stampMs(x), whole = Math.floor(ms); return {timestampValue: stampText(whole, Math.round((ms - whole) * 1000))}; }
  if(k === 'bytesValue') return {bytesValue: decodeBytes(x).toString('base64')};
  if(KINDS_REAL.includes(k)) throw unmodelled(k);
  throw invalid();
}
const intOf = v => (v && v.integerValue !== undefined ? Number(v.integerValue) : null);
const madeOf = d => { if(!d.fields.made || d.fields.made.timestampValue === undefined) throw denied('\nProperty made is undefined on object.'); return stampMs(d.fields.made.timestampValue); };
/* the rules' int(string) */
function ruleInt(s){
  if(!/^[+-]?\d+$/.test(s) || BigInt(s) >= 2n ** 63n || BigInt(s) < -(2n ** 63n)) throw denied(`\nType conversion error. Argument: [${s}], From type: [string], To type: [int].`);
  return BigInt(s);
}

/* ---------- where a path is ---------- */
const seg = rel => rel.split('/');
const isDrop = p => p.length === 2 && p[0] === 'drops';
const isPart = p => p.length === 4 && p[0] === 'drops' && p[2] === 'parts';

export function newDropServer({project} = {}){
  let skew = 0;
  const server = {
    project: project || null,
    docs: new Map(),                 // 'drops/<id>' or 'drops/<id>/parts/<n>' -> {fields, createTime, updateTime}
    requests: [], faults: [], lost: [], doubled: [], offline: false, full: false, latency: 0,
    now: () => Date.now() + skew,
    advance(ms){ skew += ms; },
    clearLog(){ server.requests.length = 0; },
    requestsBy(name){ return server.requests.filter(r => r.by === name); },
    /* `status`: an HTTP code, or 'ABORTED' (also {error: 'ABORTED'} with 409): Firestore's "too much contention", a 409 that is
       not ALREADY_EXISTS. Nothing is carried out. */
    failNext(status, {times = 1, match = () => true, error} = {}){ server.faults.push({status, error, times, match}); },
    /* The request is carried out (the part IS written) but its answer never arrives. */
    loseAnswerNext({times = 1, match = () => true} = {}){ server.lost.push({times, match}); },
    /* The request is carried out twice and the second answer arrives: a browser that sent a POST again by itself. */
    carryTwiceNext({times = 1, match = () => true} = {}){ server.doubled.push({times, match}); },
    /* Inspection for loops. */
    bytes(id, n){ const d = server.docs.get(`drops/${id}/parts/${n}`); if(!d) throw new Error(`fake-firestore: no part ${n} of ${id}`); return Buffer.from(d.fields.data.bytesValue, 'base64'); },
    drops(){
      const out = [];
      for(const [rel, d] of server.docs){
        const p = seg(rel);
        if(!isDrop(p)) continue;
        const have = [...server.docs.keys()].filter(k => k.startsWith(rel + '/parts/')).map(k => Number(k.slice(k.lastIndexOf('/') + 1))).sort((a, b) => a - b);
        out.push({id: p[1], v: intOf(d.fields.v), parts: intOf(d.fields.parts), made: d.fields.made?.timestampValue ?? null, have,
          bytes: have.reduce((s, n) => s + server.bytes(p[1], n).length, 0)});
      }
      return out;
    },
  };

  const fullName = rel => `projects/${server.project}/databases/(default)/documents/${rel}`;
  const relName = name => {
    const head = fullName('');
    if(typeof name !== 'string') throw invalid();
    if(!name.startsWith(head)){
      if(/^projects\/[^/]+\/databases\/[^/]+\/documents\//.test(name)) throw unmodelled('a document of another project or database');
      throw invalid(`Document name "${name}" is not valid.`);
    }
    const rel = name.slice(head.length), p = seg(rel);
    if(p.length % 2 || p.some(x => x === '')) throw invalid(`Document name "${name}" lacks "/" at index ${name.length}.`);
    return rel;
  };
  const asDocument = (rel, d) => ({name: fullName(rel), fields: structuredClone(d.fields), createTime: d.createTime, updateTime: d.updateTime});

  /* ---------- the lock ---------- */
  /* One get() or existsAfter() of a document: a request may look at no more than 20 different ones. */
  function looker(){
    const seen = new Set();
    return rel => { seen.add(rel); if(seen.size > MAX_LOOKUPS) throw denied('\nToo many documents looked up in one request.'); };
  }
  const tooOld = (made, time) => made < time - DAY;
  function mayGet(rel, time, look){
    const p = seg(rel);
    if(isDrop(p)){ const d = server.docs.get(rel); if(d && tooOld(madeOf(d), time)) throw denied(); return; }
    if(isPart(p)){
      const head = `drops/${p[1]}`; look(head);
      const d = server.docs.get(head);
      if(!d) throw denied('\nService call error. Function: [get]');
      if(tooOld(madeOf(d), time)) throw denied();
      return;
    }
    throw denied('No matching allow statements');
  }
  /* create of rel with these fields, at the server's time `time`; get() sees the state BEFORE the commit, existsAfter() (`after`) the one after it */
  function mayCreate(rel, fields, time, after, look){
    const p = seg(rel), keys = Object.keys(fields), no = () => { throw denied("\nfalse for 'create'"); };
    if(isDrop(p)){
      const v = intOf(fields.v), parts = intOf(fields.parts);
      if(!/^[0-9a-f]{32}$/.test(p[1]) || keys.some(k => !['v', 'made', 'parts'].includes(k))) no();
      if(!fields.made || fields.made.timestampValue === undefined || stampMs(fields.made.timestampValue) !== time) no();
      if(v === null || v < 1 || v > 99 || parts === null || parts < 1 || parts > 100) no();
      return;
    }
    if(isPart(p)){
      if(!/^(0|[1-9][0-9]?)$/.test(p[3])) no();
      const head = `drops/${p[1]}`; look(head);
      const d = server.docs.get(head);
      if(!d) throw denied('\nService call error. Function: [get]');
      const count = intOf(d.fields.parts) ?? d.fields.parts?.doubleValue;
      if(!(Number(p[3]) < count)) no();
      if(p[3] !== '0'){ const before = `${head}/parts/${Number(p[3]) - 1}`; look(before); if(!after(before)) no(); }   // no holes
      if(!(time < madeOf(d) + DAY / 12)) no();
      if(keys.some(k => k !== 'data') || !fields.data || fields.data.bytesValue === undefined) no();
      const n = Buffer.from(fields.data.bytesValue, 'base64').length;
      if(n < 1 || n > MAX_BYTES) no();
      return;
    }
    throw denied('No matching allow statements');
  }
  /* delete of rel, given which documents are there after the whole commit */
  function mayDelete(rel, after, look){
    const p = seg(rel);
    let next;
    if(isDrop(p)) next = `drops/${p[1]}/parts/0`;
    else if(isPart(p)) next = `drops/${p[1]}/parts/${ruleInt(p[3]) + 1n}`;
    else throw denied('No matching allow statements');
    look(next);
    if(after(next)) throw denied("\nfalse for 'delete'");
  }

  /* ---------- documents:commit: every write is judged, then all of them are done or none ---------- */
  function commit(body, owner){
    onlyKeys(body, ['writes'], ['transaction', 'labels'], 'the commit body');
    const writes = body.writes === undefined ? [] : body.writes;
    if(!Array.isArray(writes)) throw invalid();
    if(writes.length > MAX_WRITES) throw unmodelled(`more than ${MAX_WRITES} writes in one commit`);
    const clock = server.now(), time = Math.floor(clock);              // request.time and the server's time, in milliseconds
    let size = 0;
    const todo = writes.map(w => {
      onlyKeys(w, ['update', 'delete', 'currentDocument', 'updateTransforms'], ['transform', 'updateMask', 'verify'], 'a write');
      if((w.update === undefined) === (w.delete === undefined)) throw invalid();
      if(w.delete !== undefined){
        if(w.currentDocument !== undefined || w.updateTransforms !== undefined) throw unmodelled('a delete with a precondition or a transform');
        return {op: 'delete', rel: relName(w.delete)};
      }
      onlyKeys(w.update, ['name', 'fields'], ['createTime', 'updateTime'], 'a document');
      const rel = relName(w.update.name), fields = {};
      for(const [k, v] of Object.entries(w.update.fields || {})){ fields[k] = value(v); if(fields[k].bytesValue) size += Buffer.from(fields[k].bytesValue, 'base64').length; }
      let mustBeNew = false;
      if(w.currentDocument !== undefined){
        onlyKeys(w.currentDocument, ['exists'], ['updateTime'], 'a precondition');
        if(w.currentDocument.exists !== false) throw unmodelled('a precondition other than exists:false');
        mustBeNew = true;
      }
      let transforms = 0;
      for(const t of w.updateTransforms || []){
        onlyKeys(t, ['fieldPath', 'setToServerValue'], ['increment', 'maximum', 'minimum', 'appendMissingElements', 'removeAllFromArray'], 'a transform');
        if(t.fieldPath !== 'made' || t.setToServerValue !== 'REQUEST_TIME') throw unmodelled('a transform other than made = REQUEST_TIME');
        fields.made = {timestampValue: stampText(time)}; transforms++;
      }
      return {op: 'write', rel, fields, mustBeNew, transforms};
    });
    if(size > MAX_COMMIT) throw unmodelled('a commit of more than 4 MiB of bytes');

    const touched = new Map();
    for(const t of todo){
      if(touched.has(t.rel) && !(t.op === 'delete' && touched.get(t.rel) === 'delete')){
        if(t.op === 'write' && touched.get(t.rel) === 'write' && t.mustBeNew) throw invalid('Cannot insert then insert an entity in the same request.');
        throw unmodelled('the same document twice in one commit');
      }
      touched.set(t.rel, t.op);
    }
    if(!owner){
      const look = looker();
      const after = rel => (touched.has(rel) ? touched.get(rel) === 'write' : server.docs.has(rel));
      for(const t of todo){
        if(t.op === 'delete') mayDelete(t.rel, after, look);
        else if(server.docs.has(t.rel) && !t.mustBeNew) throw denied("\nfalse for 'update'");       // nothing may ever be changed
        else mayCreate(t.rel, t.fields, time, after, look);
      }
    }
    /* the rules first, then the preconditions, as the emulator does */
    for(const t of todo) if(t.mustBeNew && server.docs.has(t.rel)) throw new Answer(409, `entity already exists: ${t.rel}`);

    const commitTime = stampText(time, 1);
    const writeResults = todo.map(t => {
      if(t.op === 'delete'){ server.docs.delete(t.rel); return {}; }
      const had = server.docs.get(t.rel);
      server.docs.set(t.rel, {fields: t.fields, createTime: had ? had.createTime : commitTime, updateTime: commitTime});
      return {updateTime: commitTime, ...(t.transforms ? {transformResults: Array.from({length: t.transforms}, () => ({timestampValue: stampText(time)}))} : {})};
    });
    return writeResults.length ? {writeResults, commitTime} : {};
  }

  /* ---------- reading ---------- */
  function getDocument(rel, owner){
    const p = seg(rel);
    if(p.length % 2){ if(owner) throw unmodelled('listing documents'); throw denied("\nfalse for 'list'"); }   // a list has no filter, so the lock cannot allow it
    if(!owner) mayGet(rel, Math.floor(server.now()), looker());
    const d = server.docs.get(rel);
    if(!d) throw new Answer(404, `Document "${fullName(rel)}" not found.`);
    return asDocument(rel, d);
  }
  function batchGet(body, owner){
    onlyKeys(body, ['documents'], ['mask', 'transaction', 'newTransaction', 'readTime'], 'batchGet');
    if(!Array.isArray(body.documents) || body.documents.length > 10) throw unmodelled('batchGet of anything but up to 10 documents');
    const time = Math.floor(server.now()), readTime = stampText(time), look = looker();
    const rels = body.documents.map(relName);
    if(!owner) for(const rel of rels) mayGet(rel, time, look);
    return rels.map(rel => { const d = server.docs.get(rel); return d ? {found: asDocument(rel, d), readTime} : {missing: fullName(rel), readTime}; });
  }
  /* The one query modelled: drops made before a time, oldest (or newest) first. The lock allows it only when the filter itself
     proves every possible answer is over 24 hours old and the limit is at most 20: what is stored makes no difference. */
  function runQuery(body, owner){
    onlyKeys(body, ['structuredQuery'], ['transaction', 'newTransaction', 'readTime', 'explainOptions', 'parent'], 'runQuery');
    const q = body.structuredQuery;
    onlyKeys(q, ['from', 'where', 'orderBy', 'limit'], ['select', 'startAt', 'endAt', 'offset', 'findNearest'], 'a query');
    if(!Array.isArray(q.from) || q.from.length !== 1) throw unmodelled('a query without one collection');
    onlyKeys(q.from[0], ['collectionId', 'allDescendants'], [], 'from');
    if(owner) throw unmodelled('a query past the lock');
    if(q.from[0].collectionId !== 'drops' || q.from[0].allDescendants) throw denied("\nfalse for 'list'");
    if(q.limit !== undefined && !Number.isInteger(q.limit)) throw invalid();
    if(q.limit < 0) throw invalid('limit is negative');
    if(q.where === undefined) throw denied("\nProperty made is undefined on object. for 'list'");
    const f = q.where.fieldFilter;
    if(!f || Object.keys(q.where).length !== 1) throw unmodelled('a filter that is not one fieldFilter');
    if(f.field?.fieldPath !== 'made' || !f.value || f.value.timestampValue === undefined) throw unmodelled('a filter that is not on made and a time');
    if(!['LESS_THAN', 'LESS_THAN_OR_EQUAL', 'GREATER_THAN', 'GREATER_THAN_OR_EQUAL'].includes(f.op)) throw unmodelled(`the filter ${f.op}`);
    let dir = 1;
    if(q.orderBy !== undefined){
      const o = q.orderBy;
      if(!Array.isArray(o) || o.length !== 1 || o[0].field?.fieldPath !== 'made' || ![undefined, 'ASCENDING', 'DESCENDING'].includes(o[0].direction)) throw unmodelled('an orderBy other than made');
      if(o[0].direction === 'DESCENDING') dir = -1;
    }
    const time = Math.floor(server.now()), cut = stampMs(f.value.timestampValue);
    const proven = f.op === 'LESS_THAN' ? cut <= time - DAY : f.op === 'LESS_THAN_OR_EQUAL' && cut < time - DAY;
    if(!proven || q.limit === undefined || q.limit > 20) throw denied("\nevaluation error for 'list'");
    const readTime = stampText(time);
    const found = [...server.docs].filter(([rel, d]) => isDrop(seg(rel)) && d.fields.made?.timestampValue !== undefined)
      .map(([rel, d]) => ({rel, d, made: stampMs(d.fields.made.timestampValue)}))
      .filter(x => (f.op === 'LESS_THAN' ? x.made < cut : x.made <= cut))
      .sort((a, b) => dir * (a.made - b.made || (a.rel < b.rel ? -1 : 1))).slice(0, q.limit);
    if(!found.length) return [{readTime}];                 // as the real service: no `done` (the emulator adds done: true)
    return found.map(x => ({document: asDocument(x.rel, x.d), readTime}));
  }

  /* ---------- one request ---------- */
  function route(method, path, body, owner){
    let rest = path;
    const m = /^\/v1\/projects\/([^/]+)\/databases\/([^/]+)(\/.*)$/.exec(path);
    if(m){
      if(decodeURIComponent(m[2]) !== '(default)') throw unmodelled('a database other than (default)');
      if(server.project === null) server.project = m[1];
      if(m[1] !== server.project) throw unmodelled(`another project (${m[1]})`);
      rest = m[3];
    }else if(server.project === null) server.project = 'demo-x';
    if(rest.includes('?')) throw unmodelled('a query string');
    const json = () => {
      if(body === undefined || body === null || body === '') return {};
      let o = body;
      if(typeof body === 'string'){ try{ o = JSON.parse(body); }catch(e){ throw invalid(); } }
      if(!isObject(o)) throw invalid();
      return o;
    };
    if(method === 'POST' && rest === '/documents:commit') return commit(json(), owner);
    if(method === 'POST' && rest === '/documents:runQuery') return runQuery(json(), owner);
    if(method === 'POST' && rest === '/documents:batchGet') return batchGet(json(), owner);
    if(method === 'GET' && rest.startsWith('/documents/')) return getDocument(rest.slice('/documents/'.length).split('/').map(decodeURIComponent).join('/'), owner);
    throw unmodelled(`${method} ${rest}`);
  }
  /* {method, path, body (object or text), owner, headers, by} -> {status, json}. status is 'aborted' (offline) or 'answer lost'
     (carried out, loseAnswerNext) when no answer would arrive. Every call is logged in server.requests. */
  server.handle = async function({method, path, body, owner = false, headers = {}, by = 'direct'}){
    const text = body === undefined || body === null ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const e = {n: server.requests.length + 1, by, method, path, body: text, headers, status: null, t: server.now()};
    server.requests.push(e);
    const done = (status, json = null) => { e.status = status; return {status, json}; };
    if(server.offline) return done('aborted');
    if(server.latency) await sleep(server.latency);
    if(method === 'OPTIONS') return done(200);
    if(server.full) return done(429, new Answer(429, 'Quota exceeded.').json);
    const fault = server.faults.find(f => f.times > 0 && f.match(e));
    if(fault){
      fault.times--; server.faults = server.faults.filter(f => f.times > 0);
      const aborted = fault.status === 'ABORTED' || fault.error === 'ABORTED', code = aborted ? 409 : fault.status;
      const json = new Answer(code, `fake-firestore: failNext ${fault.status}`).json;
      if(aborted) json.error.status = 'ABORTED';
      return done(code, json);
    }
    let status = 200, json;
    const twice = server.doubled.find(f => f.times > 0 && f.match(e));
    if(twice){ twice.times--; server.doubled = server.doubled.filter(f => f.times > 0); }
    try{
      if(twice) route(method, path, body, owner);
      json = route(method, path, body, owner);
    }
    catch(err){ if(!(err instanceof Answer)) throw err; status = err.code; json = err.json; }
    const lost = server.lost.find(f => f.times > 0 && f.match(e));
    if(lost){ lost.times--; server.lost = server.lost.filter(f => f.times > 0); return done('answer lost'); }
    return done(status, json);
  };
  return server;
}

/* Routes a context's requests to firestore.googleapis.com to the server. `share`: what an earlier call returned (a second
   tablet on the same server). Returns the shared server, with this tablet's own `name` and `close()`. */
export async function installFakeFirestore(context, {share, name, project} = {}){
  if(share && !share[CORE]) throw new Error('installFakeFirestore: share must be what installFakeFirestore returned');
  const server = share ? share[CORE] : newDropServer({project});
  const label = name || (share ? 'B' : 'A');
  async function onRoute(route){
    const r = route.request(), u = new URL(r.url()), headers = await r.allHeaders(), method = r.method();
    const cors = {...(headers.origin ? {'access-control-allow-origin': headers.origin} : {}), vary: 'Origin, X-Origin, Referer'};
    const post = r.postDataBuffer(), announced = Number(headers['content-length'] || 0);
    let out;
    if(announced > 0 && (!post || post.length !== announced)){                  // never read an unseen body as an empty one
      out = {status: 501, json: unmodelled(`a body the browser did not hand over (${announced} bytes)`).json};
      server.requests.push({n: server.requests.length + 1, by: label, method, path: u.pathname + u.search, body: null, headers, status: 501, t: server.now()});
    }else out = await server.handle({method, path: u.pathname + u.search, body: post ? post.toString('utf8') : null,
      owner: headers.authorization === 'Bearer owner', headers, by: label});
    if(out.status === 'aborted') return route.abort('internetdisconnected');
    if(out.status === 'answer lost') return route.abort('connectionreset');
    if(method === 'OPTIONS') return route.fulfill({status: 200, body: '', headers: {...cors, 'access-control-allow-methods': 'DELETE, GET, OPTIONS, PATCH, POST, PUT',
      'access-control-allow-headers': headers['access-control-request-headers'] || '', 'access-control-max-age': '3600'}});
    return route.fulfill({status: out.status, body: JSON.stringify(out.json, null, 2), headers: {...cors, 'content-type': 'application/json; charset=UTF-8'}});
  }
  await context.route(HOST + '/**', onRoute);
  const own = {name: label, [CORE]: server, async close(){ await context.unroute(HOST + '/**', onRoute); }};
  return new Proxy(server, {get: (t, k) => (k in own ? own[k] : t[k]), set: (t, k, v) => { if(k in own) own[k] = v; else t[k] = v; return true; }, has: (t, k) => k in own || k in t});
}

/*
 * What this stand-in does and does not model
 *  - Modelled: documents:commit (update with no precondition or exists:false, delete, the one transform made = REQUEST_TIME),
 *    GET of one document, documents:batchGet (up to 10), documents:runQuery for `drops` filtered on `made` with LESS_THAN(_OR_EQUAL)
 *    (GREATER_THAN is refused, 403), ordered by made or not. Everything else is 501: other methods (PATCH, DELETE, createDocument,
 *    batchWrite, transactions), query strings (masks), other filters, offset, select, cursors, other projects and databases.
 *  - The lock is the rules file written again in JavaScript. A change to the rules must be copied here by hand; the "drop fake"
 *    loop and tools/dropoff/lock-test.mjs run the same table, so a table case that covers the change shows the gap.
 *  - Document lookups by the rules (get, existsAfter): at most 20 different documents in one request. The emulator does not
 *    count documents the same commit writes or deletes; this counts them too (stricter), because the real service may.
 *  - A runQuery answer has no `done`, like the real service's (seen 2026-12-30 for an empty one); the emulator has done: true.
 *  - Errors are {error:{code, message, status}} with the emulator's status codes; the message texts are not Google's. The real
 *    service may wrap a runQuery error in an array; the emulator does not, and neither does this.
 *  - No quota or size accounting (only `full`, a 429 for every request, and failNext), no indexes, no eventual consistency,
 *    no time difference between commitTime and the transform. A commit of over 4 MiB of bytes is 501 (the emulator refuses it
 *    with 429; the real limit is larger). Contention never happens by itself: failNext('ABORTED') gives its 409.
 *  - integerValue written as '3.0', '+3' or '3e0' is accepted by the emulator and is 501 here.
 *  - CORS: the origin is echoed. Playwright's Chromium answers the preflight of a fulfilled route itself, so the log usually
 *    holds no OPTIONS. Real preflight headers were not checked against Google.
 */
