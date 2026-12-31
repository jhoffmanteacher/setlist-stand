/* "Ready for the gig" (2026-11-23): the ready check of a setlist, and the "Works offline" line.

   readyCheck(setOrId): a modal() that opens every distinct chart of the setlist from this tablet's own storage (the `files`
   store and pdf.js; no network), ONE at a time, each pdf.js document destroyed before the next (no worker left behind), draws
   every page small (on one canvas, emptied after each page: opening alone does not show that a page will ever draw), and
   lists each chart as "N pages. OK", "Missing" (no PDF stored for it), "Will not open", "Too much to draw" (a page with more on it
   than js/drawguard.js allows) or "Slow to draw on this tablet" (a page over its time: the chart is good, and nothing says to
   replace it). The last
   line says "All N charts are ready." or names the charts with a problem in plain words (and how many songs of the setlist
   are not on this tablet yet). Stop ends it at once (the drawing
   under way is cancelled). It writes nothing, anywhere. Resolves to {ok, missing, bad, heavy, slow, placeholders, notHere, stopped} (titles; notHere a number) when the box closes.

   readyLine(): the plain line for the Library: "Works offline." / "Offline copy incomplete: ..." / '' while unknown. The
   state comes from js/boot.js (window.ssBoot.offline(), the service worker's answer to its refill request 'ss-heal'), which
   fires 'ss-offline-state' on window when it changes. readyLineHtml() is the element to put on a screen; it is kept up to
   date in place, so the screen needs no redraw. Unknown (no service worker yet, the app opened without internet, or
   js/boot.js failed) shows nothing: the line never nags. */
import {esc, modal, killDoc, MAX_PAGES} from './util.js';
import {get, state, songById, liveItems, setRows, isMissing} from './store.js';
import {drawn} from './drawguard.js';

/* open: a chart that takes longer than this to open counts as one that will not open. page: a page that takes longer than this to
   draw ends the chart's check (the viewer gives a page as long: TUNE.ahead in js/prerender.js). px: the long side of the little
   picture drawn. (An object so a loop can change them.) */
export const CHECK = {open: 30000, page: 45000, px: 300};

/* ---------- the offline line ---------- */
export function offlineState(){
  try{ const b = window.ssBoot; return b && typeof b.offline === 'function' ? b.offline() : null; }catch(e){ return null; }
}
export function readyLine(){
  const s = offlineState();
  return s === 'ok' ? 'Works offline.'
    : s === 'incomplete' ? 'Offline copy incomplete: keep the app open with internet for a minute.'
    : '';
}
const lineClass = () => 'hint readyline' + (offlineState() === 'incomplete' ? ' warnline' : '');
export function readyLineHtml(){
  const t = readyLine();
  return `<p class="${lineClass()}" data-readyline aria-live="polite"${t ? '' : ' hidden'}>${esc(t)}</p>`;
}
function refreshLine(){
  for(const el of document.querySelectorAll('[data-readyline]')){
    const t = readyLine();
    if(el.textContent !== t) el.textContent = t;
    el.hidden = !t; el.className = lineClass();
  }
}
addEventListener('ss-offline-state', refreshLine);

/* ---------- the ready check ---------- */
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/* Settles with the promise, or rejects after `ms` (a chart that hangs pdf.js must not hang the check) or as soon as Stop is
   pressed (pdf.js does not always settle a loading task that is destroyed half-way). Time with the app off screen is not counted:
   pdf.js draws nothing then. */
function within(p, ms, job){
  let t;
  const late = new Promise((_, rej) => {
    let used = 0, last = Date.now();
    t = setInterval(() => {
      const now = Date.now(), d = Math.min(now - last, 1000); last = now;
      if(!document.hidden) used += d;
      if(used >= ms) rej(Object.assign(new Error('too slow'), {slow:true}));
    }, Math.max(20, Math.min(250, ms / 4)));
  });
  return Promise.race([p, job.stop, late]).finally(() => clearInterval(t));
}

/* Page n drawn small on cv, which is emptied again whatever happens. job.render is the pdf.js task while it runs, for Stop. */
async function drawSmall(doc, n, cv, job){
  let task = null, done = false;
  const draw = (async () => {
    const pg = await doc.getPage(n);
    if(job.stopped || done) return;
    const v1 = pg.getViewport({scale:1}), vp = pg.getViewport({scale:CHECK.px / Math.max(v1.width, v1.height)});
    cv.width = Math.max(1, Math.round(vp.width)); cv.height = Math.max(1, Math.round(vp.height));
    task = job.render = pg.render({canvasContext:cv.getContext('2d'), viewport:vp});
    await drawn(pg, task);
    pg.cleanup();
  })();
  try{ await within(draw, CHECK.page, job); }
  finally{
    done = true; job.render = null;
    if(task) try{ task.cancel(); }catch(e){}          // over its time or stopped; a finished drawing ignores it
    cv.width = cv.height = 0;
  }
}

/* One chart: 'missing' (no stored PDF), 'bad' (stored but pdf.js cannot open it or one of its pages, or it claims a page count no
   chart has), 'heavy' (a page with too much to draw), 'slow' (a page over its time) or 'ok' with its page count. job.task is the pdf.js loading task while it runs, so Stop
   can drop it at once. onPage(page, pages) is told before each page. */
async function checkChart(id, job, onPage){
  let blob;
  try{ blob = await get('files', id); }catch(e){ return {state:'bad'}; }
  if(!blob) return {state:'missing'};
  let buf;
  try{ buf = await blob.arrayBuffer(); }catch(e){ return {state:'bad'}; }
  if(job.stopped) return {state:'stopped'};
  const task = pdfjsLib.getDocument({data:new Uint8Array(buf)});
  job.task = task;
  let doc = null;
  try{
    doc = await within(task.promise, CHECK.open, job);
    if(!(doc.numPages >= 1 && doc.numPages <= MAX_PAGES)) return {state:'bad'};
    const cv = document.createElement('canvas');
    for(let p = 1; p <= doc.numPages; p++){
      if(job.stopped) return {state:'stopped'};
      onPage(p, doc.numPages);
      await drawSmall(doc, p, cv, job);
    }
    return {state:'ok', pages:doc.numPages};
  }catch(e){
    return job.stopped ? {state:'stopped'} : {state:doc && e && e.heavy ? 'heavy' : doc && e && e.slow ? 'slow' : 'bad'};
  }finally{
    job.task = null;
    /* waited for (one chart's worker at a time), but never for long: a destroy that does not settle must not hang the check */
    await Promise.race([killDoc(task).catch(() => {}), new Promise(r => setTimeout(r, 2000))]);
  }
}

/* The charts of a setlist, each once, in setlist order (a song that is in it twice is checked once). */
function chartsOf(st){
  const seen = new Set(), out = [];
  for(const it of liveItems(st)){
    if(it.type !== 'song' || seen.has(it.id)) continue;
    const s = songById(it.id); if(!s) continue;
    seen.add(it.id); out.push(s);
  }
  return out;
}

/* The placeholders of a setlist (an imported line that matched no song, js/setlisttext.js): songs with no chart yet, by name, each once. */
function placeholdersOf(st){
  const out = [];
  for(const it of liveItems(st)) if(it.type === 'break' && it.placeholder === true && !out.includes(it.name)) out.push(it.name);
  return out;
}
/* The songs of a setlist that have not arrived on this tablet (their rows keep their places, js/store.js setRows), each once. */
const notHereOf = st => new Set(setRows(st).filter(isMissing).map(it => it.id)).size;
const awayLine = n => !n ? '' : `${n} song${n === 1 ? '' : 's'} of this setlist ${n === 1 ? 'is' : 'are'} not on this tablet yet.`;
const phLine = phs => !phs.length ? '' : phs.length === 1 ? `${phs[0]} is not in your Library yet: it has no chart.` : `${phs.length} songs are not in your Library yet, so they have no chart: ${names(phs)}.`;

function rowHtml(s, r){
  const what = r.state === 'ok' ? `${plural(r.pages, 'page')}. OK` : r.state === 'missing' ? 'Missing: no PDF on this tablet' : r.state === 'heavy' ? 'Too much to draw' : r.state === 'slow' ? 'Slow to draw on this tablet' : 'Will not open';
  return `<li class="row rc-${r.state}" data-rc="${r.state}"><span class="t">${esc(s.title)}</span><span class="s">${esc(what)}</span></li>`;
}
const names = list => list.length <= 5 ? list.join(', ') : list.slice(0, 5).join(', ') + ` and ${list.length - 5} more`;
function summary(total, res, stopped, phs = [], away = 0){
  const ok = res.filter(r => r.state === 'ok').length;
  const missing = res.filter(r => r.state === 'missing').map(r => r.title), bad = res.filter(r => r.state === 'bad').map(r => r.title);
  const heavy = res.filter(r => r.state === 'heavy').map(r => r.title), slow = res.filter(r => r.state === 'slow').map(r => r.title);
  const parts = [];
  if(stopped) parts.push(`Stopped after ${res.length} of ${plural(total, 'chart')}.`);
  if(!missing.length && !bad.length && !heavy.length && !slow.length){
    if(!stopped && (phs.length || away)) parts.push(total === 1 ? 'The one chart is ready.' : `The ${total} charts are ready.`);      // never "All ready" while songs have no chart
    else if(!stopped) parts.push(total === 1 ? 'The chart is ready.' : `All ${total} charts are ready.`);
    else if(ok) parts.push(ok === 1 ? 'That one is ready.' : `Those ${ok} are ready.`);
  }else{
    if(missing.length) parts.push(`No PDF on this tablet for ${names(missing)}.`);
    if(bad.length) parts.push(`${bad.length === 1 ? 'This chart' : 'These charts'} will not open: ${names(bad)}.`);
    if(heavy.length) parts.push(`${heavy.length === 1 ? 'This chart has a page' : 'These charts have pages'} with too much to draw: ${names(heavy)}.`);
    if(res.length > 1 && bad.length === res.length) parts.push('Every chart failed, so the app\u2019s own copy may be incomplete: open ChartShark with internet for a minute and check again.');
    else if(missing.length || bad.length) parts.push('Give each one its PDF again with New version (the song’s ⋯ menu in the Library), or restore a backup.');
    else if(heavy.length) parts.push('Give each one a simpler PDF with New version (the song’s ⋯ menu in the Library).');
    /* last, so no advice to replace a PDF reads as if it meant these */
    if(slow.length) parts.push(`${slow.length === 1 ? 'This chart is' : 'These charts are'} slow to draw on this tablet, so ${slow.length === 1 ? 'it' : 'they'} can take a while to show: ${names(slow)}.`);
  }
  if(away) parts.push(awayLine(away));
  if(phs.length) parts.push(phLine(phs));
  return parts.join(' ');
}

export function readyCheck(setOrId){
  const id = typeof setOrId === 'string' ? setOrId : setOrId && setOrId.id;
  const st = state.sets.find(x => x.id === id) || (typeof setOrId === 'object' ? setOrId : null);
  return new Promise(resolve => {
    const charts = st ? chartsOf(st) : [], phs = st ? placeholdersOf(st) : [], away = st ? notHereOf(st) : 0;
    const m = modal(`<h2>Ready check</h2><p class="hint rcname">${esc(st ? st.name : '')}</p>
      <p class="hint" role="status" data-rcstatus></p><p class="hint" data-rcpage aria-hidden="true" hidden></p><ul class="list rclist" data-rclist></ul>
      <div class="btns"><button data-x>Stop</button></div>`);
    const line = m.querySelector('[data-rcstatus]'), list = m.querySelector('[data-rclist]'), x = m.querySelector('[data-x]');
    let stopNow;
    const job = {stopped:false, task:null, render:null, done:false, stop:new Promise((_, rej) => { stopNow = rej; })};
    const pageLine = m.querySelector('[data-rcpage]');
    /* which page is being drawn, so a long chart does not look stuck; not read out page by page (aria-hidden) */
    const onPage = (p, n) => { pageLine.hidden = n < 2; pageLine.textContent = n < 2 ? '' : `Page ${p} of ${n}`; };
    job.stop.catch(() => {});
    const res = [];
    const say = t => { if(line.textContent !== t) line.textContent = t; };
    const finish = () => {
      job.done = true;
      x.textContent = 'Close';
      x.onclick = () => { m.remove(); resolve(result()); };
    };
    const result = () => ({ok:res.filter(r => r.state === 'ok').map(r => r.title), missing:res.filter(r => r.state === 'missing').map(r => r.title),
      bad:res.filter(r => r.state === 'bad').map(r => r.title), heavy:res.filter(r => r.state === 'heavy').map(r => r.title), slow:res.filter(r => r.state === 'slow').map(r => r.title), placeholders:phs, notHere:away, stopped:job.stopped});
    x.onclick = () => {
      if(job.done) return;
      job.stopped = true; say('Stopping…'); stopNow(new Error('stopped'));
      if(job.render) try{ job.render.cancel(); }catch(e){}
      if(job.task) Promise.resolve().then(() => job.task && job.task.destroy()).catch(() => {});      // the chart being read is dropped at once
    };
    if(!charts.length){ say(away || phs.length ? ['This setlist has no charts here yet.', awayLine(away), phLine(phs)].filter(Boolean).join(' ') : 'This setlist has no songs.'); finish(); return; }
    if(!window.pdfjsLib){ say('The PDF reader did not load. Reload the page, then check again.'); finish(); return; }
    (async () => {
      for(let i = 0; i < charts.length && !job.stopped; i++){
        const s = charts[i];
        say(`Checking ${i + 1} of ${plural(charts.length, 'chart')}: ${s.title}`);
        const r = await checkChart(s.id, job, onPage);
        if(r.state === 'stopped') break;
        res.push({...r, title:s.title});
        if(m.isConnected) list.insertAdjacentHTML('beforeend', rowHtml(s, r));
      }
      pageLine.hidden = true;
      say(summary(charts.length, res, job.stopped, phs, away));
      finish();
    })();
  });
}
