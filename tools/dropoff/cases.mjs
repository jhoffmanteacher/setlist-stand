/*
 * One table of requests to the drop-off, each with the status the lock (firestore.rules) must give it.
 *
 * tools/dropoff/lock-test.mjs runs it against Google's own Firestore emulator (and, with --live, the real project);
 * the "drop fake" loop runs it against the stand-in (tools/loops/fake-firestore.mjs). One table, so the two cannot drift.
 * The statuses are written by hand from the rules and were then confirmed against the emulator.
 *
 *   makeCases({project, now}) -> [{what, method, path, body, want, owner?, live?, check?}]
 *
 * The cases run in order and build on each other. `path` is relative to .../databases/(default). `owner`: written past the
 * lock (drops made to look old). `live: false`: needs the owner, so it cannot run against the real project. `check(json)`
 * returns what is wrong with the answer, or nothing. Every id is new on every call.
 */
import crypto from 'node:crypto';

const HOUR = 36e5, DAY = 24 * HOUR;
export const newId = (bytes = 16) => crypto.randomBytes(bytes).toString('hex');

export function makeCases({project, now = Date.now()}){
  const cases = [];
  const c = (what, want, method, path, body, extra = {}) => { cases.push({what, method, path, body, want, ...extra}); };
  const name = p => `projects/${project}/databases/(default)/documents/${p}`;
  const get = (what, want, p, extra) => c(what, want, 'GET', '/documents/' + p, undefined, extra);
  const commit = (what, want, writes, extra) => c(what, want, 'POST', '/documents:commit', {writes}, extra);
  const query = (what, want, q, extra) => c(what, want, 'POST', '/documents:runQuery', q, extra);
  const at = t => ({timestampValue: new Date(t).toISOString()});
  const int = n => ({integerValue: String(n)});
  const MADE = [{fieldPath: 'made', setToServerValue: 'REQUEST_TIME'}];
  const doc = (p, fields) => ({name: name(p), fields});
  const header = (id, parts, extra = {}, transform = true) => ({update: doc('drops/' + id, {v: int(1), parts: int(parts), ...extra}),
    currentDocument: {exists: false}, ...(transform ? {updateTransforms: MADE} : {})});
  const bytes = (n, fill = 7) => Buffer.alloc(n, fill).toString('base64');
  const part = (id, n, data = bytes(10)) => ({update: doc(`drops/${id}/parts/${n}`, {data: {bytesValue: data}}), currentDocument: {exists: false}});
  const del = p => ({delete: name(p)});
  const delParts = (id, from, to) => Array.from({length: from - to + 1}, (_, i) => del(`drops/${id}/parts/${from - i}`));
  const where = (t, op = 'LESS_THAN') => ({fieldFilter: {field: {fieldPath: 'made'}, op, value: at(t)}});
  const q = (t, limit = 20, more = {}) => ({structuredQuery: {from: [{collectionId: 'drops'}], where: where(t), ...(limit === null ? {} : {limit}), ...more}});
  const OLD = now - DAY - 6e4;                 // "older than this" is allowed: every answer is over 24 h old
  const A = newId(), B = newId(), O = newId(), T = newId(), H = newId(), W = newId();

  const same = (got, want) => (JSON.stringify(got) === JSON.stringify(want) ? null : `${JSON.stringify(got)} instead of ${JSON.stringify(want)}`);
  const errorShape = status => j => same([j?.error?.status, typeof j?.error?.message, typeof j?.error?.code], [status, 'string', 'number']);
  /* The emulator ends an answer with done: true; the real service sends no `done` at all. */
  const emptyQuery = j => (Array.isArray(j) && j.length === 1 && j[0].readTime && [undefined, true].includes(j[0].done) && !j[0].document ? null : 'not the shape of an empty query: ' + JSON.stringify(j).slice(0, 200));

  get('get a missing drop', 404, 'drops/' + A, {check: errorShape('NOT_FOUND')});
  get('get a part of a missing drop', 403, `drops/${A}/parts/0`, {check: errorShape('PERMISSION_DENIED')});
  commit('header and part 0 in one commit (the part rule cannot see the header yet)', 403, [header(A, 3), part(A, 0)]);
  get('neither was written', 404, 'drops/' + A);
  commit('create header', 200, [header(A, 3)], {check: j => (j.commitTime && j.writeResults?.length === 1 && j.writeResults[0].updateTime
    && j.writeResults[0].transformResults?.[0]?.timestampValue ? null : 'not a commit answer: ' + JSON.stringify(j))});
  commit('create header again', 409, [header(A, 3)], {check: errorShape('ALREADY_EXISTS')});
  commit('overwrite header without a precondition', 403, [{update: doc('drops/' + A, {v: int(1), parts: int(9)}), updateTransforms: MADE}]);
  get('get header', 200, 'drops/' + A, {check: j => same([j.name, j.fields?.v, j.fields?.parts, typeof j.fields?.made?.timestampValue, typeof j.createTime, typeof j.updateTime],
    [name('drops/' + A), {integerValue: '1'}, {integerValue: '3'}, 'string', 'string', 'string'])});
  get('get a part that is not there, header there', 404, `drops/${A}/parts/0`, {check: errorShape('NOT_FOUND')});
  commit('made by the client, not the server', 403, [header(B, 3, {made: at(now)}, false)]);
  commit('made in the future', 403, [header(B, 3, {made: at(now + HOUR)}, false)]);
  commit('bad id', 403, [header(newId(2), 3)]);
  commit('33-character id', 403, [header(newId() + '0', 3)]);
  commit('31-character id', 403, [header(newId().slice(1), 3)]);
  commit('upper-case id', 403, [header('A' + newId().slice(1), 3)]);
  commit('id with %0A on the end', 403, [header(newId() + '%0A', 3)]);
  commit('101 parts', 403, [header(B, 101)]);
  commit('0 parts', 403, [header(B, 0)]);
  commit('extra field', 403, [header(B, 3, {x: {stringValue: 'hi'}})]);
  commit('parts as a double', 403, [header(B, 3, {parts: {doubleValue: 2.5}})]);
  commit('parts as a string', 403, [header(B, 3, {parts: {stringValue: '3'}})]);
  commit('v 100', 403, [header(B, 3, {v: int(100)})]);
  commit('no v', 403, [{update: doc('drops/' + B, {parts: int(2)}), currentDocument: {exists: false}, updateTransforms: MADE}]);
  commit('an unknown field in a write', 400, [{...header(B, 3), foo: 1}], {check: errorShape('INVALID_ARGUMENT')});
  c('an unknown field in the body', 400, 'POST', '/documents:commit', {writes: [], foo: 1});
  c('a body that is not JSON', 400, 'POST', '/documents:commit', '{nope');
  commit('an empty commit', 200, [], {check: j => same(j, {})});
  commit('a batch with one refused part (3 of 3)', 403, [part(A, 0), part(A, 3)]);
  get('the good one of that batch was not written', 404, `drops/${A}/parts/0`);
  commit('part 0', 200, [part(A, 0)]);
  commit('a batch of a new part and one that exists', 409, [part(A, 1), part(A, 0)]);
  get('the new one of that batch was not written', 404, `drops/${A}/parts/1`);
  for(const n of [1, 2]) commit('part ' + n, 200, [part(A, n)]);
  commit('part 3 of 3', 403, [part(A, 3)]);
  commit('part 01', 403, [part(A, '01')]);
  commit('part of no drop', 403, [part(B, 0)]);
  commit('part that is not base64', 400, [part(A, 2, '!!!!')], {check: errorShape('INVALID_ARGUMENT')});
  commit('part that is not base64 (one letter)', 400, [part(A, 2, 'A')]);
  get('get part', 200, `drops/${A}/parts/0`, {check: j => same(j.fields, {data: {bytesValue: bytes(10)}})});
  commit('update part', 403, [{update: doc(`drops/${A}/parts/0`, {data: {bytesValue: 'AAAA'}})}]);
  commit('other collection', 403, [{update: doc('x/' + newId(), {a: {stringValue: '1'}})}]);
  get('list all drops', 403, 'drops');
  get('list parts', 403, `drops/${A}/parts`);
  query('query all, fresh too', 403, q(now + HOUR), {check: j => errorShape('PERMISSION_DENIED')([j].flat()[0])});   // the real service may wrap a query's error in an array
  query('query older than 23 h', 403, q(now - DAY + HOUR));
  query('query newer than a time', 403, {structuredQuery: {from: [{collectionId: 'drops'}], where: where(OLD, 'GREATER_THAN'), limit: 20}});
  query('query with no filter', 403, {structuredQuery: {from: [{collectionId: 'drops'}], limit: 5}});
  query('query old', 200, q(OLD), {check: j => (Array.isArray(j) && !j.some(e => e.document?.name === name('drops/' + A)) ? null : 'a live drop was listed')});
  query('query old, ordered by made', 200, q(OLD, 20, {orderBy: [{field: {fieldPath: 'made'}, direction: 'ASCENDING'}]}));
  query('query old, newest first', 200, q(OLD, 20, {orderBy: [{field: {fieldPath: 'made'}, direction: 'DESCENDING'}]}));
  query('query with no result', 200, q(Date.parse('2001-01-01T00:00:00Z')), {check: emptyQuery});
  query('query old, no limit', 403, q(OLD, null));
  query('query old, limit 21', 403, q(OLD, 21));
  query('query every parts collection', 403, {structuredQuery: {from: [{collectionId: 'parts', allDescendants: true}], limit: 5}});

  /* A drop from yesterday, made past the lock. */
  const old = (id, age, parts = 3) => ({update: doc('drops/' + id, {v: int(1), parts: int(parts), made: at(now - age)})});
  const OWNER = {owner: true, live: false}, SEEDED = {live: false};
  commit('(seed) a drop 25 h old', 200, [old(O, DAY + HOUR), ...[0, 1, 2].map(n => ({update: doc(`drops/${O}/parts/${n}`, {data: {bytesValue: 'AAAA'}})}))], OWNER);
  get('get old header', 403, 'drops/' + O, SEEDED);
  get('get old part', 403, `drops/${O}/parts/0`, SEEDED);
  query('query old finds it', 200, q(OLD), {...SEEDED, check: j => (j.some(e => e.document?.name === name('drops/' + O))
    && j.every(e => e.readTime) ? null : 'the old drop is not in the answer: ' + JSON.stringify(j).slice(0, 300))});
  c('batchGet of a live header', 200, 'POST', '/documents:batchGet', {documents: [name('drops/' + A)]});
  commit('delete old header before its parts', 403, [del('drops/' + O)], SEEDED);
  commit('delete old part 0 first', 403, [del(`drops/${O}/parts/0`)], SEEDED);
  commit('delete old part 2', 200, [del(`drops/${O}/parts/2`)], SEEDED);
  commit('delete the rest of the old drop in one commit', 200, [del(`drops/${O}/parts/1`), del(`drops/${O}/parts/0`), del('drops/' + O)], SEEDED);
  get('the old drop is gone', 404, 'drops/' + O, SEEDED);
  commit('(seed) a drop just over 2 h old', 200, [old(H, 2 * HOUR + 6e4)], OWNER);
  commit('part for a drop over 2 h old', 403, [part(H, 0)], SEEDED);
  get('that drop can still be read', 200, 'drops/' + H, SEEDED);

  /* The order of deleting, on a live drop. */
  commit('delete a live header before its parts', 403, [del('drops/' + A)]);
  commit('delete a live part 0 first', 403, [del(`drops/${A}/parts/0`)]);
  commit('delete a part named x', 403, [del(`drops/${A}/parts/x`)]);
  commit('delete a live drop whole, in one commit', 200, [del('drops/' + A), ...[0, 1, 2].map(n => del(`drops/${A}/parts/${n}`))]);
  get('it is gone', 404, 'drops/' + A);
  commit('delete a missing part', 200, [del(`drops/${A}/parts/2`)]);
  commit('delete a missing drop', 200, [del('drops/' + A)]);
  commit('21 lookups in one commit', 403, Array.from({length: 21}, () => del('drops/' + newId())));

  commit('create header of 100 parts', 200, [header(B, 100)]);
  for(let i = 0; i < 100; i += 10) commit(`parts ${i} to ${i + 9} in one commit`, 200, Array.from({length: 10}, (_, k) => part(B, i + k)));
  commit('delete the last 20 parts in one commit', 200, delParts(B, 99, 80));
  commit('create header of 10 parts', 200, [header(T, 10)]);
  commit('its 10 parts in one commit', 200, Array.from({length: 10}, (_, k) => part(T, k)));
  commit('delete 10 parts and the header in one commit', 200, [...delParts(T, 9, 0), del('drops/' + T)]);
  get('gone', 404, 'drops/' + T);
  commit('create header of 1 part', 200, [header(W, 1)]);
  commit('a part of 1,000,001 bytes', 403, [part(W, 0, bytes(1000001))]);
  commit('a part of no bytes', 403, [part(W, 0, '')]);
  commit('a part of exactly 1,000,000 bytes', 200, [part(W, 0, bytes(1000000))]);
  get('it comes back whole', 200, `drops/${W}/parts/0`, {check: j => (j.fields?.data?.bytesValue === bytes(1000000) ? null : 'other bytes came back')});
  commit('url-safe base64 goes in', 200, [part(B, 80, '-_8')]);
  get('and comes back as ordinary base64', 200, `drops/${B}/parts/80`, {check: j => same(j.fields, {data: {bytesValue: '+/8='}})});

  /* What a part and a header may hold. */
  const X = newId();
  commit('create header of 2 parts', 200, [header(X, 2)]);
  commit('a part with an extra field', 403, [{update: doc(`drops/${X}/parts/0`, {data: {bytesValue: bytes(10)}, note: {stringValue: 'x'}}), currentDocument: {exists: false}}]);
  commit('a part whose data is text', 403, [{update: doc(`drops/${X}/parts/0`, {data: {stringValue: 'not bytes'}}), currentDocument: {exists: false}}]);
  commit('header with v 0', 403, [header(newId(), 3, {v: int(0)})]);
  commit('header with v as text', 403, [header(newId(), 3, {v: {stringValue: '1'}})]);

  /* No holes: a part goes in only when the one before it is there, so no piece can be left that the delete order cannot reach. */
  const G = newId(), R = newId(), S = newId();
  commit('create header of 3 parts', 200, [header(G, 3)]);
  commit('part 1 before part 0', 403, [part(G, 1)]);
  commit('parts 0 and 2 without 1, in one commit', 403, [part(G, 0), part(G, 2)]);
  get('part 0 of that commit was not written', 404, `drops/${G}/parts/0`);
  get('nor part 2', 404, `drops/${G}/parts/2`);
  commit('part 0 alone', 200, [part(G, 0)]);
  commit('part 2 when only part 0 is there', 403, [part(G, 2)]);
  commit('another header of 3 parts', 200, [header(R, 3)]);
  commit('parts 1 and 0 in one commit, listed in that order', 200, [part(R, 1), part(R, 0)]);
  commit('create part 2 and delete part 1 in one commit', 403, [part(R, 2), del(`drops/${R}/parts/1`)]);
  get('part 1 is still there', 200, `drops/${R}/parts/1`);
  get('and part 2 was not written', 404, `drops/${R}/parts/2`);
  commit('a third header', 200, [header(S, 3)]);
  commit('delete the header and create part 0 in one commit', 403, [del('drops/' + S), part(S, 0)]);
  get('the header is still there', 200, 'drops/' + S);
  get('and there is no part 0', 404, `drops/${S}/parts/0`);
  return cases;
}
