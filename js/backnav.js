/* The back gesture (Android's back, the iPad's edge swipe) while a song is open: one browser-history entry per LAYER.

   The layers, bottom to top: the song, Annotate, the line-thickness menu, the Crop screen, each dialog; with no song open,
   the Paste chords box (js/pasteimport.js: it holds typed text that back must not lose) and each dialog over it (depth()). Each
   layer that a TAP opens gets one history entry ({ss:'viewer', d:<depth>}, same address), pushed while the tap's user
   activation is still on: Chrome's back button skips an entry that was left by a pushState made without one (its
   "history manipulation intervention"), so an entry pushed from code that runs by itself (popstate, a timer, a page load)
   could make the next back leave the app. A layer that opens without a tap gets no entry (the Paste chords box opened that
   way, by text shared to ChartShark at start-up or after a slow reading, calls sync() on the first tap or key inside it).

   Back means Escape: popstate presses Escape once for each entry the gesture took (a dialog's Cancel, the Crop screen,
   the menu, Annotate off, then the song: the viewer's own Escape). A layer closed any other way (its own button, Escape,
   a dialog closing after its write) takes its entry off with history.go(-n), once (`expect` counts our own steps back
   until their popstate arrives; nothing is pushed or popped meanwhile). The one exception: when a gesture leaves a layer
   open (a dialog that ignores Escape mid-write, or one that opened without a tap and so had no entry of its own), the
   entry is put back from popstate, without a tap: the song must never be left open with no entry under it.

   The Paste chords box counts as TWO entries from the start, both pushed in the tap that opens it (the second is a spare).
   Back on changed text takes the spare and asks "Throw away this chart?". Nothing is pushed then (`spent`): one pushed
   without a tap would make Chrome skip every entry, so the question stands on the entry that is left. The next tap or key
   brings the spare back, so with anything done in between Back always asks, keeps, asks, keeps. With no tap at all: the
   first Back asks; the second is Keep editing and puts the two entries back without a tap; a third finds only entries
   Chrome skips, so it goes to the page before the app, and the browser asks first while the text is changed (the box's
   beforeunload). With no page before the app (an installed app) what Android does then is not tested.

   No song and no Paste chords box open: no entry, no handling; back leaves the app from the Library and Setlists screens as
   it always did, and every other dialog over them adds no entry.

   An entry pushed with no song open sets scrollRestoration to manual: else the step back after Add would put the list back
   where it was when the box opened, undoing the scroll to the new song's row.
   Start-up: an entry left from before a reload is taken off before anything is drawn (dropLeftover), unless the song is
   being put back after an update reload: then that entry is reused, never doubled. */
import {$} from './util.js';

const MARK = 'viewer';
const depthOf = st => st && st.ss === MARK && Number.isInteger(st.d) && st.d > 0 ? st.d : 0;
const now = () => { try{ return depthOf(history.state); }catch(e){ return 0; } };

const viewerOn = () => { const v = $('#viewer'); return !!v && v.classList.contains('on'); };

export function depth(){
  if(!viewerOn()){
    const all = [...document.querySelectorAll('.modal')], at = all.findIndex(m => m.classList.contains('pastebox'));
    return at < 0 ? 0 : Math.max(2, all.length - at);        // the box counts two from the start (the spare: see the top)
  }
  const v = $('#viewer');
  let n = 1;
  if(v.classList.contains('annot')) n++;
  const wm = $('#wdMenu'); if(wm && !wm.hidden) n++;
  const cr = $('#cropper'); if(cr && !cr.hidden) n++;
  n += document.querySelectorAll('.modal').length;
  return n;
}

let lastInput = 0, expect = 0, last = 0, gen = 0, spent = false;   // spent: a back took the box's spare entry, no tap or key since
/* A tap is under way (or just was): Chrome and Safari 16.4+ say so; older Safari: an input in the last second. */
const active = () => navigator.userActivation ? navigator.userActivation.isActive : Date.now() - lastInput < 1000;
function push(){ try{ history.scrollRestoration = viewerOn() ? 'auto' : 'manual'; history.pushState({ss:MARK, d:now() + 1}, ''); }catch(e){} last = now(); }
/* Push until the depth is `want`, but never forever: a push the browser silently drops (a flood limit) must not freeze the tab. */
function pushTo(want){ for(let i = 0; now() < want && i < 10; i++){ const before = now(); push(); if(now() === before) break; } }
function stepBack(k){
  expect++; const g = ++gen;
  setTimeout(() => { if(g === gen && expect){ expect = 0; last = now(); sync(); } }, 1500);   // a popstate that never comes must not stop the next layer
  try{ history.go(-k); }catch(e){ expect = 0; }
}
/* Entries follow the layers: one off for each layer gone, one on for each layer a tap opened. */
export function sync(){
  if(expect) return;                     // our own step back is on its way
  const have = now(), want = depth();
  if(have > want) stepBack(have - want);
  else if(have < want && active() && !spent) pushTo(want);
  last = now();
}
/* Exactly what the Escape key does at this moment: sent to the top dialog (to its focused field, or to the dialog), or else
   to what has focus, so it reaches the same listeners a real key press would. */
function pressEscape(){
  const top = [...document.querySelectorAll('.modal')].pop(), a = document.activeElement;
  const to = top ? (top.contains(a) ? a : top.firstElementChild) : (a && a !== document.documentElement ? a : document.body);
  to.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', code:'Escape', bubbles:true, cancelable:true}));
}
function onPop(){
  const at = now(), was = last;
  last = at;
  if(expect){ expect--; return sync(); }                          // our own step back has arrived: catch up with anything opened or closed meanwhile
  if(at >= was) return sync();                                     // forward, or nothing taken: entries follow the layers again
  for(let i = 0; i < was - at && depth() > at; i++){ const d = depth(); pressEscape(); if(depth() >= d) break; }
  if(depth() <= at) return sync();
  /* A layer stayed open. The Paste chords box with an entry still under it stands on that one: pushing now, with no new tap,
     would make Chrome skip every entry. Else (and under a song) one entry goes back under each layer. */
  if(at && !viewerOn()) spent = true; else pushTo(depth());
}

let leftover = null;
/* Start-up, FIRST (before the library is read or anything drawn): an entry left from before a reload is taken off, unless the
   open song is being put back (an update reload: `ss-resume`), whose entry is then reused. Resolves when it is done. */
export function dropLeftover(resuming){
  const d = now();
  if(!d) return Promise.resolve();
  if(resuming){ last = d; return Promise.resolve(); }
  return leftover || (leftover = new Promise(res => {
    const done = () => { removeEventListener('popstate', done); clearTimeout(t); last = now(); res(); };
    const t = setTimeout(done, 1500);
    addEventListener('popstate', done);
    try{ history.go(-d); }catch(e){ done(); }
  }));
}

export function initBackNav(){
  last = now();
  for(const k of ['pointerdown', 'keydown', 'click', 'touchend']) addEventListener(k, e => { if(e.isTrusted) lastInput = Date.now(); }, true);   // not our own synthetic Escape or click
  /* a new tap or key, as Chrome counts them (not Escape, not a modifier alone, not a finger merely put down): the spare may
     come back */
  for(const k of ['pointerup', 'keydown', 'click']) addEventListener(k, e => { if(e.isTrusted && !/^(Escape|Shift|Control|Alt|Meta)$/.test(e.key || '')) spent = false; }, true);
  addEventListener('popstate', onPop);
  let queued = false;
  const later = () => { if(!queued){ queued = true; queueMicrotask(() => { queued = false; sync(); }); } };
  const mo = new MutationObserver(later);
  mo.observe(document.body, {childList:true});
  for(const s of ['#viewer', '#cropper', '#wdMenu']){ const el = $(s); if(el) mo.observe(el, {attributes:true, attributeFilter:['class', 'hidden']}); }
}
