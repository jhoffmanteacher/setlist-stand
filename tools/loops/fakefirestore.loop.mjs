/*
 * The drop-off stand-in itself (tools/loops/fake-firestore.mjs). "drop fake".
 *
 * Every drop-off loop leans on the stand-in, so its lock must be the real one. The table in tools/dropoff/cases.mjs holds
 * the statuses that Google's own emulator gives (tools/dropoff/lock-test.mjs checks that on GitHub); here the stand-in must
 * give the same, case by case. No app. The last loop: no browser the tools start can reach the real thing.
 */
import {assert, sleep} from './harness.mjs';
import {newDropServer, installFakeFirestore} from './fake-firestore.mjs';
import {UNREACHABLE} from './browser.mjs';
import {makeCases, newId} from '../dropoff/cases.mjs';

const PROJECT = 'chartshark-drop-fake';

async function table(){
  const server = newDropServer(), wrong = [];
  const root = `/v1/projects/${PROJECT}/databases/(default)`;          // the project's name is learnt from the first request
  const cases = makeCases({project: PROJECT});
  for(const c of cases){
    const r = await server.handle({method: c.method, path: root + c.path, body: c.body, owner: c.owner});
    let why = r.status === c.want ? null : `wanted ${c.want}, got ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`;
    if(!why && c.check){ try{ why = c.check(r.json) || null; }catch(e){ why = 'the check broke: ' + e.message; } }
    if(why) wrong.push(`${c.what}: ${why}`);
  }
  assert(cases.length > 90, 'the table has only ' + cases.length + ' cases');
  assert(!wrong.length, `${wrong.length} of ${cases.length} cases differ from the emulator's:\n${wrong.slice(0, 12).join('\n')}`);
}

/* The switches the other loops use, and that a commit is all or nothing when its answer is lost. */
async function switches(){
  const server = newDropServer({project: PROJECT}), id = newId();
  const name = `projects/${PROJECT}/databases/(default)/documents/drops/${id}`;
  const make = () => server.handle({method: 'POST', path: '/documents:commit', body: {writes: [{update: {name, fields: {v: {integerValue: '1'}, parts: {integerValue: '2'}}},
    currentDocument: {exists: false}, updateTransforms: [{fieldPath: 'made', setToServerValue: 'REQUEST_TIME'}]}]}});
  const read = () => server.handle({method: 'GET', path: '/documents/drops/' + id});
  const is = async (p, status, what) => { const r = await p; assert(r.status === status, `${what}: expected ${status}, got ${r.status}`); return r; };

  server.offline = true; await is(make(), 'aborted', 'offline'); server.offline = false;
  server.full = true; await is(make(), 429, 'full'); server.full = false;
  server.failNext(500, {times: 2, match: e => e.method === 'POST'});
  await is(read(), 404, 'failNext leaves what does not match alone');
  await is(make(), 500, 'failNext, first'); await is(make(), 500, 'failNext, second');
  assert(!server.docs.size, 'a failed request wrote something');
  server.loseAnswerNext(); await is(make(), 'answer lost', 'lost answer');
  await is(make(), 409, 'the lost create had been carried out');
  assert(server.drops()[0]?.id === id && server.drops()[0].parts === 2, 'drops() does not show the drop: ' + JSON.stringify(server.drops()));
  await is(read(), 200, 'fresh');
  server.advance(24 * 3600e3 + 1000); await is(read(), 403, 'a day later');
  assert(server.requests.length === 9 && server.requests.every(e => e.method && e.path && e.status !== null), 'the log: ' + server.requests.length);
  server.advance(-24 * 3600e3 - 1000); server.docs.clear();
  server.carryTwiceNext(); await is(make(), 409, 'carried out twice, the second answer');
  assert(server.docs.size === 1, 'carried out twice left ' + server.docs.size + ' documents');
  await is(server.handle({method: 'PATCH', path: '/documents/drops/' + id, body: {}}), 501, 'what is not modelled');
}

/* A plain session, no stand-in: the names of the drop-off and of Google do not resolve. Only GETs of made-up addresses, so
   nothing is written even if one did get through. With the stand-in installed the same request is answered by it. */
async function unreachable(ctx){
  const s = await ctx.session(), {page} = s;
  try{
    await page.goto(s.base + 'css/app.css');           // the app's own site, with no Content-Security-Policy to refuse the request first
    const failed = [];
    page.on('requestfailed', r => failed.push(r.failure().errorText));
    const path = `/v1/projects/chartshark-dropoff/databases/(default)/documents/drops/${'0'.repeat(32)}`;
    const ask = host => page.evaluate(url => fetch(url, {mode: 'no-cors'}).then(() => 'answered', () => 'failed'), `https://${host}${path}`);
    assert(UNREACHABLE.includes('firestore.googleapis.com'), 'the drop-off is not among the unreachable names: ' + UNREACHABLE);
    for(const host of UNREACHABLE) assert(await ask(host) === 'failed', `${host} answered: a loop could reach the real thing`);
    await sleep(200);
    assert(failed.length === UNREACHABLE.length && failed.every(e => e === 'net::ERR_NAME_NOT_RESOLVED'), 'not refused by the name lookup: ' + failed.join(', '));
    const drop = await installFakeFirestore(s.context);
    assert(await ask('firestore.googleapis.com') === 'answered' && drop.requests.length === 1, 'the stand-in did not get the request');
  } finally { await s.close(); }
}

export const loops = [
  {name: 'drop fake: the stand-in gives the table Google\'s emulator gives', run: table},
  {name: 'drop fake: offline, full, failNext, a lost answer and the clock', run: switches},
  {name: 'drop fake: a browser the loops start cannot reach the real drop-off or Google', run: unreachable},
];
