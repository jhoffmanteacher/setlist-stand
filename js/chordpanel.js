/* The Chords panel of the Paste chords / Reformat box (js/pasteimport.js): every chord the chart will print, each with a
   "Play as" box to put another chord in its place, a Simplify chords button and Clear. The names are those printed (after the
   key and the capo), and the swaps are made on them just before the PDF is drawn (js/chordswap.js). The panel holds only what
   was typed; the box asks it for the swaps (map()) and tells it which chords there are now (show()).

   panelHtml() is the markup; chordPanel(root, onChange) -> {show(names), map(), reset(note)} works the <details> it made (`onChange`
   is called after every change a person makes there). */
import {isChord} from './chordtext.js';
import {simplifyChord} from './chordswap.js';

export const panelHtml = () => `<details class="chordpanel" data-chords hidden><summary>Chords</summary>
  <p class="hint">Each chord is shown as it will be printed. Type another chord in a box to play it that way instead (Cmaj7 as C, for example).</p>
  <div class="chordgrid" data-chordgrid></div>
  <div class="chordbtns"><button type="button" data-simplify>Simplify chords</button><button type="button" data-clearswaps>Clear</button></div>
  <p class="hint" data-chordmsg role="status"></p></details>`;

export function chordPanel(root, onChange){
  const grid = root.querySelector('[data-chordgrid]'), msg = root.querySelector('[data-chordmsg]');
  let names = [], typed = {};                                     // typed: printed name -> what was typed for it
  const inputs = () => [...grid.querySelectorAll('input')];
  function draw(){
    grid.textContent = '';
    for(const n of names){
      const l = document.createElement('label'), b = document.createElement('b'), i = document.createElement('input');
      l.className = 'chordrow'; b.textContent = n;
      i.type = 'text'; i.maxLength = 16; i.value = typed[n] || ''; i.dataset.name = n; i.placeholder = n;
      i.autocapitalize = 'off'; i.autocomplete = 'off'; i.spellcheck = false; i.setAttribute('aria-label', `Play ${n} as`);
      i.addEventListener('input', () => { typed[n] = i.value.trim(); check(i); onChange(); });
      l.append(b, ' play as ', i); grid.append(l); check(i);
    }
  }
  /* a box that holds something that is not a chord is marked and ignored */
  const check = i => { const v = i.value.trim(); i.setAttribute('aria-invalid', v && !isChord(v) ? 'true' : 'false'); };
  const map = () => {
    const out = {};
    for(const n of names){ const v = (typed[n] || '').trim(); if(v && v !== n && isChord(v)) out[n] = v; }
    return out;
  };
  const note = t => { msg.textContent = t; };
  root.querySelector('[data-simplify]').onclick = () => {
    let n = 0;
    for(const c of names){ const s = simplifyChord(c); typed[c] = s || ''; if(s) n++; }
    draw(); note(n ? `${n} ${n == 1 ? 'chord' : 'chords'} made plain.` : 'Every chord is already plain.'); onChange();
  };
  root.querySelector('[data-clearswaps]').onclick = () => { typed = {}; draw(); note(''); onChange(); };
  return {
    /* the chords there are now: the boxes are drawn again only when the list changed (typing must keep its place) */
    show(list){
      root.hidden = !list.length;
      if(list.join('\n') === names.join('\n')) return;
      names = list; typed = Object.fromEntries(Object.entries(typed).filter(([k]) => names.includes(k)));
      draw();
    },
    map,
    /* the key or the capo changed: the names above are different chords now, so what was typed no longer fits */
    reset(text){
      if(!Object.values(typed).some(Boolean)) return;
      typed = {}; draw(); note(text);
    },
  };
}
