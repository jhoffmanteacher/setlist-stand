/* When the tablet closes the app with a song open (to get memory back, say), the app opens on that song again, not on the
   Library (Jonathan, 2026-12-30). A plain reload does the same. A song that was closed stays closed.

   While a song is open, localStorage `ss-open` = {queue, qi, page, t}: what resumeState() gives, and the time. It is written 3 s
   after a page is shown and never sooner, so a chart that makes the tablet close the app is not opened again and again; and when
   the app goes to the background, if that page has been showing 3 s. Removed when the song closes. Song ids and the names of
   breaks only; per tablet, never backed up or synced.

   A song the app put back BY ITSELF (here, or after an update reload) is not stored again, by the timer or on going to the
   background, until the person has tapped or pressed a key; the 3 s start anew then. So one that closes the app later than 3 s
   after it shows comes back once, not for ever.

   A window with a song open holds the Web Lock `ss-open-song`, so a second window started meanwhile leaves it alone. */
import {viewer, openViewer, resumeState, chartFs} from './viewer.js';
import {sync as syncHistory} from './backnav.js';
import {songById, ID_RE} from './store.js';
import {MAX_PAGES} from './util.js';

const KEY = 'ss-open', LOCK = 'ss-open-song';
const SETTLE = 3000, TOO_OLD = 6 * 3600e3;

let shown = null;            // {state, at}: the page on the stage now, and since when
let timer = 0, unlock = null;
let untouched = false;       // the song was put back by itself and nobody has tapped or pressed a key yet

/* The viewer put a page up (js/viewer.js). The same page drawn again (the tablet turned) is not a new one. */
export function noteShown(){
  const state = resumeState(); if(!state) return;
  hold();
  const was = shown && shown.state;
  if(was && was.queue === state.queue && was.qi === state.qi && was.page === state.page) return;
  shown = {state, at:Date.now()};
  clearTimeout(timer); timer = setTimeout(write, SETTLE);
}
export function noteClosed(){
  clearTimeout(timer); shown = null;
  forget();
  if(unlock){ unlock(); unlock = null; }
}
function forget(){ try{ localStorage.removeItem(KEY); }catch(e){} }
/* Only the fields that are needed, built anew: the same on the way in and on the way out. */
const entry = e => e.type === 'break' ? {type:'break', id:e.id, name:e.name, ...(e.placeholder ? {placeholder:true} : {})} : {type:'song', id:e.id};
function write(){
  if(!shown || untouched) return;
  const {queue, qi, page} = shown.state;
  try{ localStorage.setItem(KEY, JSON.stringify({queue:queue.map(entry), qi, page, t:Date.now()})); }catch(e){}
}
const goingAway = () => { if(shown && Date.now() - shown.at >= SETTLE) write(); };
document.addEventListener('visibilitychange', () => { if(document.visibilityState === 'hidden') goingAway(); });
addEventListener('pagehide', goingAway);

function hold(){
  if(unlock || !navigator.locks) return;
  const until = new Promise(free => { unlock = free; });
  navigator.locks.request(LOCK, {mode:'shared'}, () => until).catch(() => {});
}
/* true when another window has a song open. Without Web Locks nothing can be told: false. */
async function elsewhere(){
  if(!navigator.locks) return false;
  try{ return await navigator.locks.request(LOCK, {ifAvailable:true}, lock => !lock); }catch(e){ return false; }
}
/* What was stored is only storage: every field is checked, and every song must still be in the library. */
function good(r){
  if(!r || typeof r !== 'object' || !Array.isArray(r.queue) || !Number.isFinite(r.t)) return false;
  const age = Date.now() - r.t;
  if(!(age > -60e3 && age < TOO_OLD)) return false;          // a minute of clock slack
  if(!Number.isInteger(r.qi) || r.qi < 0 || r.qi >= r.queue.length || !Number.isInteger(r.page) || r.page < 1 || r.page > MAX_PAGES) return false;
  const ok = e => !!e && typeof e === 'object' && typeof e.id === 'string' && (e.type === 'song' ? ID_RE.test(e.id) && !!songById(e.id)
    : e.type === 'break' && e.id.length <= 200 && typeof e.name === 'string' && e.name.length <= 2000);
  return r.queue.every(ok) && r.queue.some(e => e.type === 'song');
}

/* At start, after an update reload had its chance (`resumed`: it put a song back). `other`: the app was opened for something else
   (back from Google's sign-in, something shared to it), and nothing is opened then. What was stored is taken away before it is
   tried: if opening it closes the app again, the next start shows the Library. Nothing is said on the screen. */
export async function reopen(resumed, other){
  if(resumed){ forget(); waitForTap(); return; }
  if(await elsewhere() || viewer.classList.contains('on')) return;       // the other window's song is its own
  let r = null;
  try{ r = JSON.parse(localStorage.getItem(KEY) || 'null'); }catch(e){}
  forget();
  if(other || !good(r)) return;
  waitForTap();
  await openViewer(r.queue.map(entry), r.qi, r.page);
}
/* The person is here: the page showing is stored 3 s from now. */
function touched(){
  if(!untouched) return;
  untouched = false;
  if(shown) shown.at = Date.now();
  clearTimeout(timer); timer = setTimeout(write, SETTLE);
}
/* A song the app put back by itself had no tap: so it has no history entry (Android's Back would leave the app, js/backnav.js)
   and, in the installed app, no full screen. The first tap or key gives both, and still does what it always does. */
function waitForTap(){
  untouched = true;
  const types = ['pointerup', 'keydown', 'touchend', 'click'];      // Safari may count a touch only at its end or at the click
  const first = e => {
    if(!e.isTrusted || /^(Escape|Shift|Control|Alt|Meta)$/.test(e.key || '')) return;
    touched();                  // also for a pedal key the browser does not count below
    if(navigator.userActivation && !navigator.userActivation.isActive) return;     // not one the browser counts: wait for one that is
    for(const t of types) removeEventListener(t, first, true);
    if(!viewer.classList.contains('on')) return;
    syncHistory();                                                  // the entry first: asking for full screen can use up the tap
    if(!(e.target.closest && e.target.closest('#vBack, #vFull'))) chartFs();      // those two see to full screen themselves
  };
  for(const t of types) addEventListener(t, first, true);
}
