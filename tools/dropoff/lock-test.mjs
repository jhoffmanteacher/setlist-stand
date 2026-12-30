/*
 * Is the drop-off's lock (firestore.rules) what we think it is? Runs the table in cases.mjs against Google's own Firestore
 * emulator, so the rules are judged by Google's code and not by ours.
 *
 *   node tools/dropoff/lock-test.mjs                 the emulator (needs java; downloads it once into the temp folder)
 *   node tools/dropoff/lock-test.mjs --rules <file>  the same with another rules file
 *   node tools/dropoff/lock-test.mjs --live          the real project named in js/dropconfig.js (no owner cases)
 *   node tools/dropoff/lock-test.mjs --print         the rules text, to paste into Firebase
 *
 * --live only ever writes under ids it made up for this run, and deletes what it wrote, also when a case fails.
 */
import {spawn} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {makeCases} from './cases.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JAR_URL = 'https://storage.googleapis.com/firebase-preview-drop/emulator/cloud-firestore-emulator-v1.19.8.jar';
const JAR_SHA = '9d43599ed6151199e8d604dc87fac51218e49e5f3a48519b1ae560bbe5e3382d';
const JAR = path.join(os.tmpdir(), 'chartshark-firestore-emulator-v1.19.8.jar');
const args = process.argv.slice(2);
const live = args.includes('--live');
const rulesAt = args.indexOf('--rules');
const rules = path.resolve(rulesAt < 0 ? path.join(HERE, 'firestore.rules') : args[rulesAt + 1] || '');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function getJar(){
  if(fs.existsSync(JAR) && sha(JAR) === JAR_SHA) return;
  console.log('Downloading the Firestore emulator (once)...');
  const res = await fetch(JAR_URL);
  if(!res.ok) throw new Error(`the download answered ${res.status}`);
  const tmp = `${JAR}.${process.pid}`;
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  const got = sha(tmp);
  if(got !== JAR_SHA){ fs.rmSync(tmp); throw new Error(`the downloaded emulator is not the expected file (SHA-256 ${got})`); }
  fs.renameSync(tmp, JAR);
}
const freePort = () => new Promise(res => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const {port} = s.address(); s.close(() => res(port)); }); });

async function startEmulator(project){
  await getJar();
  if(!fs.existsSync(rules)) throw new Error('no rules file at ' + rules);
  const port = await freePort();
  const env = {...process.env}; delete env.JAVA_TOOL_OPTIONS; delete env._JAVA_OPTIONS;
  const java = spawn('java', ['-jar', JAR, '--host', '127.0.0.1', '--port', String(port), '--rules', rules, '--project_id', project], {env, stdio: ['ignore', 'pipe', 'pipe']});
  let log = '', failed = null;
  java.stdout.on('data', d => { log += d; }); java.stderr.on('data', d => { log += d; });
  java.on('error', e => { failed = e; }); java.on('exit', code => { failed = failed || new Error('the emulator stopped, code ' + code); });
  const stop = () => { java.kill(); };
  process.on('exit', stop);
  for(const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));
  for(let i = 0; i < 240; i++){
    if(failed) throw new Error(`${failed.message}\n${log.slice(-2000)}`);
    try{ await fetch(`http://127.0.0.1:${port}/`); return {root: `http://127.0.0.1:${port}/v1/projects/${project}/databases/(default)`, stop}; }catch(e){ await sleep(250); }
  }
  stop();
  throw new Error('the emulator did not start in 60 s\n' + log.slice(-2000));
}

async function send(root, {method, path: p, body, owner}){
  try{
    const res = await fetch(root + p, {method, headers: {'Content-Type': 'application/json', ...(owner ? {Authorization: 'Bearer owner'} : {})},
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body), signal: AbortSignal.timeout(60000)});
    const text = await res.text();
    let json = text; try{ json = JSON.parse(text); }catch(e){}
    return {status: res.status, json};
  }catch(e){ return {status: 0, json: String(e.cause?.message || e.message)}; }
}

/* What this run may have written under drops/: every name it asked to write, whatever the answer (an answer can be lost). */
function noteWrites(made, c){
  for(const w of (c.body && c.body.writes) || []){
    const m = /\/documents\/drops\/([^/]+)(?:\/parts\/(0|[1-9][0-9]?))?$/.exec((w.update && w.update.name) || '');
    if(!m) continue;
    if(!made.has(m[1])) made.set(m[1], {name: w.update.name.split('/documents/')[0] + '/documents/drops/' + m[1], parts: new Set()});
    if(m[2] !== undefined) made.get(m[1]).parts.add(Number(m[2]));
  }
}
/* Parts from the last to the first, ten at a time, then the header: the only order the lock allows. */
async function removeMade(root, made){
  let left = 0;
  const commit = writes => send(root, {method: 'POST', path: '/documents:commit', body: {writes}});
  for(const d of made.values()){
    const names = [...d.parts].sort((a, b) => b - a).map(n => `${d.name}/parts/${n}`).concat(d.name);
    for(let i = 0; i < names.length; i += 10){
      const chunk = names.slice(i, i + 10);
      if((await commit(chunk.map(n => ({delete: n})))).status === 200) continue;
      for(const n of chunk) if((await commit([{delete: n}])).status !== 200) left++;
    }
  }
  return left;
}

async function main(){
  if(args.includes('--print')){ process.stdout.write(fs.readFileSync(rules, 'utf8')); return 0; }
  let project = 'demo-x', target;
  if(live){
    const {DROP_API} = await import('../../js/dropconfig.js');
    project = /\/projects\/([^/]+)\//.exec(DROP_API)[1];
    target = {root: DROP_API + '(default)', stop(){}};
  }else target = await startEmulator(project);

  const all = makeCases({project}), cases = live ? all.filter(c => c.live !== false) : all;
  const made = new Map(), statuses = [];
  let failed = 0;
  /* nothing at all got through (a request that is wrong in itself may still be told so, and an empty commit asks for nothing) */
  const shut = () => live && statuses.every((s, i) => [400, 403, 404].includes(s) || cases[i].what === 'an empty commit');
  try{
    for(const c of cases){
      noteWrites(made, c);
      const r = await send(target.root, c);
      statuses.push(r.status);
      let why = r.status === c.want ? null : `wanted ${c.want}, got ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`;
      if(!why && c.check){ try{ why = c.check(r.json) || null; }catch(e){ why = 'the check broke: ' + e.message; } }
      if(why) failed++;
      console.log(`${why ? 'FAIL' : 'PASS'}  ${c.want}  ${c.what}${why ? '\n      | ' + why : ''}`);
    }
  }finally{
    if(live){
      const left = await removeMade(target.root, made);
      if(left && !shut()) console.log(`${left} documents this run made could not be deleted. They stop working after 24 hours.`);
    }
    target.stop();
  }
  if(shut()) console.log(`\nThe project "${project}" refused every request: it does not exist yet, or its database or rules are not set up.`);
  console.log(`\n${failed ? failed + ' of ' + cases.length + ' cases FAILED' : 'all ' + cases.length + ' cases passed'}${live ? ` (${all.length - cases.length} left out: they need the owner)` : ''}`);
  return failed ? 1 : 0;
}
main().then(code => process.exit(code), e => { console.error('lock-test: ' + e.message); process.exit(1); });
