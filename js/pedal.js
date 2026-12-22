/* A Bluetooth foot pedal is a keyboard: it sends a key for each press. One job: which key turns which way, and the "Foot pedal"
   box where the player tests the pedal and, if it sends other keys (or the two are swapped), teaches it.
   The usual keys always work: next = Right, Down, Page Down, Space, Enter; back = Left, Up, Page Up. A taught key wins over them.
   Taught keys are remembered on THIS tablet (localStorage `ss-pedal`; never in the library, a backup or a sync: the pedal belongs
   to the tablet it is paired with). With storage blocked they hold until the app is closed. */
import {modal} from './util.js';

const KEY = 'ss-pedal';
const NEXT = ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'], BACK = ['ArrowLeft', 'ArrowUp', 'PageUp'];
/* never a pedal key: they close, move about or only change other keys (so Escape can never be taught) */
const NEVER = /^(Tab|Escape|Process|Dead|Unidentified|AltGraph|CapsLock|(Shift|Control|Alt|Meta|OS)(Left|Right)?)$/;

/* The key's name, or '' when it can never turn a page. A pedal that gives no name for its key still has a code. */
export function keyOf(e){
  if(e.ctrlKey || e.altKey || e.metaKey || e.isComposing || e.key === 'Process' || e.key === 'Dead') return '';
  let k = e.key;
  if(!k || k === 'Unidentified') k = e.code === 'Space' ? ' ' : e.code === 'NumpadEnter' ? 'Enter' : e.code;
  return !k || NEVER.test(k) ? '' : k;
}

let taught;                      // undefined: not read yet; null: not taught; {next, prev} (prev null: one pedal)
const usable = k => typeof k === 'string' && k !== '' && !NEVER.test(k);
function read(){
  if(taught !== undefined) return taught;
  taught = null;
  try{
    const v = JSON.parse(localStorage.getItem(KEY));
    if(v && usable(v.next) && (v.prev === null || usable(v.prev)) && v.next !== v.prev) taught = {next:v.next, prev:v.prev};
  }catch(e){}
  return taught;
}
function save(v){
  taught = v;
  try{ if(v) localStorage.setItem(KEY, JSON.stringify(v)); else localStorage.removeItem(KEY); }catch(e){}
}

/* 1: next page, -1: previous page, 0: not a page-turn key. */
export function turnOf(e){
  const k = keyOf(e); if(!k) return 0;
  const t = read();
  if(t){ if(k === t.next) return 1; if(k === t.prev) return -1; }
  return NEXT.includes(k) ? 1 : BACK.includes(k) ? -1 : 0;
}

/* Is the person moving about with the keyboard? From a Tab press until the next tap or click. Enter (and Space) then press the
   button that has the focus; otherwise they are a pedal's, even when a tap left the focus on a button. */
let tabbed = false;
addEventListener('keydown', e => { if(e.key === 'Tab') tabbed = true; }, true);
addEventListener('pointerdown', () => { tabbed = false; }, true);
export const tabbing = () => tabbed;

/* The box. It opens ready to try: a press says what it would do (the pages behind never turn). "Set up" asks for the next-page
   pedal, then the previous-page one. Its keys are taken before anything else on the page sees them. */
export function pedalBox(opener){
  const m = modal(`<h2>Foot pedal</h2><p class="pedalask"></p><p id="pedalSays" role="status" aria-live="polite"></p>
    <p class="hint">Pair the pedal in this tablet's Bluetooth settings first. If nothing shows here when you press it, switch the pedal to its arrow keys or Page Up / Page Down mode. Its manual says how.</p>
    <div class="btns"></div>`);
  m.classList.add('pedalbox');
  const box = m.firstElementChild, ask = m.querySelector('.pedalask'), says = m.querySelector('#pedalSays'), btns = m.querySelector('.btns');
  let step = 0, first = '';      // 0: trying; 1: waiting for the next-page pedal; 2: for the previous-page one
  const show = (s, line = '') => {
    step = s;
    ask.textContent = ['Press a pedal to test it.', 'Press the pedal for the NEXT page.', 'Now press the pedal for the PREVIOUS page.'][s];
    says.textContent = line;
    btns.innerHTML = s === 0 ? `<button data-setup>Set up</button>${read() ? '<button data-usual>Use the usual keys</button>' : ''}<button data-x class="pri">Done</button>`
      : `${s === 2 ? '<button data-one>I have only one pedal</button>' : ''}<button data-x>Cancel</button>`;
    box.focus();                 // never on a button: a pedal's Space or Enter must not press one
  };
  const taughtNow = prev => { save({next:first, prev}); show(0, prev === null ? 'Saved. Press the pedal to test it.' : 'Saved. Press each pedal to test it.'); };
  function press(e){
    if(!m.isConnected){ removeEventListener('keydown', press, true); return; }
    if([...document.querySelectorAll('.modal')].pop() !== m) return;
    const k = keyOf(e); if(!k) return;
    if((k === 'Enter' || k === ' ') && tabbing() && btns.contains(e.target)) return;      // a keyboard user pressing a button of the box
    e.preventDefault(); e.stopImmediatePropagation();
    if(e.repeat) return;         // a pedal held down is one press, also across the two steps of Set up
    if(step === 1){ first = k; show(2); }
    else if(step === 2){ if(k === first) says.textContent = 'That was the same pedal. Press the other one.'; else taughtNow(k); }
    else{ const t = turnOf(e); says.textContent = t > 0 ? 'Next page ›' : t < 0 ? '‹ Previous page' : 'That pedal is not set up yet. Tap Set up.'; }
  }
  addEventListener('keydown', press, true);
  const remove = m.remove;
  m.remove = () => {
    if(!m.isConnected) return;
    removeEventListener('keydown', press, true);
    remove.call(m);
    if(opener && opener.getClientRects().length) opener.focus();
  };
  btns.onclick = e => {
    const b = e.target.closest('button'); if(!b) return;
    if(b.hasAttribute('data-x')) m.remove();
    else if(b.hasAttribute('data-setup')) show(1);
    else if(b.hasAttribute('data-one')) taughtNow(null);
    else if(b.hasAttribute('data-usual')){ save(null); show(0, 'Using the usual keys.'); }
  };
  show(0);
  return m;
}
