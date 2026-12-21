import {$, toast} from './util.js';

/* Keeps the screen on while a song is open, and while a Google Drive sync runs (a first sync can take minutes, and a dimmed
   screen makes Android freeze the page). Tells the truth about it.
   Preference: localStorage `ss-awake` ('0' = off, anything else = on). The button's state:
     held       the browser gave us the lock                -> aria-pressed true
     off        the preference is off                      -> aria-pressed false
     dim        the preference is on but there is no lock  -> aria-pressed false, amber, "may dim"
   (no navigator.wakeLock, the request was refused, the system took the lock back: the sentinel's 'release' event, or a Home
                                                          Screen app that would be given a lock which does nothing) */
const KEY = 'ss-awake';
const MAY_DIM = 'This tablet may dim the screen. Set Auto-Lock to Never in Settings.';
let sentinel = null, pending = null, isOpen = false, warned = false;
/* Syncs running now. They need the lock whatever the preference says: that is only the viewer's button. */
let holds = 0;
/* The choice made in this page load wins; storage may be blocked (Safari "Block all cookies") or fail to save. */
let chosen = null;

const wanted = () => { if(chosen !== null) return chosen; try{ return localStorage.getItem(KEY) !== '0'; }catch(e){ return true; } };
const needed = () => (isOpen && wanted()) || holds > 0;
const state = () => !wanted() ? 'off' : sentinel ? 'held' : 'dim';     // the viewer's button: a sync's lock does not make it say "held"
/* A Home Screen app on iOS or iPadOS before 18.4 is given the lock and the screen dims anyway (seen on Jonathan's iPad,
   17.7.11, 2026-11-27; Safari 18.4 fixed it). Without reading the user agent: only iOS sets `navigator.standalone`, and
   Safari got `Iterator.prototype.map` in that same 18.4. */
const lockIgnored = () => navigator.standalone === true && typeof globalThis.Iterator?.prototype?.map !== 'function';

function render(){
  const b = $('#vAwake'); if(!b) return;
  const s = state();
  b.dataset.state = s;
  b.setAttribute('aria-pressed', s === 'held' ? 'true' : 'false');
  b.setAttribute('aria-label', s === 'dim' ? 'Keep screen on (this tablet may dim the screen)' : 'Keep screen on');
  b.title = s === 'held' ? 'Screen stays on. Tap to let it dim.' : s === 'off' ? 'Screen can dim. Tap to keep it on.' : 'This tablet may dim the screen. Tap to stop trying.';
}

/* Asks for the lock if the viewer is open and the preference is on, or a sync runs. Resolves to true when we hold it. */
function acquire(){
  if(sentinel) return Promise.resolve(true);
  if(!needed()) return Promise.resolve(false);
  return pending || (pending = ask().finally(() => { pending = null; }));
}
async function ask(){
  let got = null;
  if(!lockIgnored()) try{ got = await navigator.wakeLock.request('screen'); }catch(e){}      // missing, refused, or the page is hidden
  if(got && !needed()){ try{ got.release(); }catch(e){} got = null; }   // closed, switched off or the sync ended while we waited
  if(got){
    sentinel = got;
    got.addEventListener('release', () => { if(sentinel === got){ sentinel = null; render(); } });   // the system took it back
  }
  render();
  return !!sentinel;
}
function release(){
  const s = sentinel; sentinel = null;
  try{ s && s.release(); }catch(e){}
  render();
}

/* The viewer opened: ask for the lock, and say so once per page load if this tablet will not keep the screen on. */
export async function awakeOpen(){
  isOpen = true; render();
  const ok = await acquire();
  if(!ok && isOpen && wanted() && !warned){ warned = true; toast(MAY_DIM); }
}
export function awakeClose(){ isOpen = false; if(!needed()) release(); }

/* A Drive sync starts: keep the screen on until the returned function is called (once is enough; more do nothing). Never throws, no toast. */
export function awakeHold(){
  holds++;
  acquire().catch(() => {});
  let done = false;
  return () => { if(done) return; done = true; holds--; if(!needed()) release(); };
}

/* A hidden page loses its lock; get it back when the page is shown again, if one is still needed. Once, at load, so a sync
   works even when the viewer never started. */
document.addEventListener('visibilitychange', () => { if(document.visibilityState === 'visible') acquire(); });

export function initAwake(){
  const b = $('#vAwake');
  b.onclick = async () => {
    if(state() === 'off'){
      chosen = true;
      try{ localStorage.setItem(KEY, '1'); }catch(e){}
      render();
      if(await acquire()) toast('Screen stays on'); else if(isOpen){ warned = true; toast(MAY_DIM); }
    }else{
      chosen = false;
      try{ localStorage.setItem(KEY, '0'); }catch(e){}
      if(!needed()) release(); else render();
      toast('Screen can dim');
    }
  };
  render();
}
