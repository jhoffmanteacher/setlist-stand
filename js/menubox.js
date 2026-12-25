/* One box for every menu (the app's menu, Import, a song's, a setlist's): a heading, big buttons each with a one-line hint under
   the label, and Cancel. This file only draws the box and says which item was tapped; what an item does is up to the caller.
   menuBox({title, items:[{id, label, hint, disabled?, group?, danger?}], opener, run, side?, columns?}) resolves with the chosen id, or null when the
   box was cancelled (Cancel or Escape; focus goes back to `opener`). `run(id)` is called in the very tap that chose the
   item, after the box has closed, so the browser still treats a file chooser opened from it as the person's own tap;
   the promise then waits for whatever run() returns.
   `side:true` draws it as a panel on the left edge (the app's menu, js/appmenu.js): its button says Close and a tap on the dark
   area beside it closes it too. An item's `group` puts that heading above the first item of each run of the same group.
   `columns:2` (the song's menu) lays the items in two columns where the window is wide and tall enough (css .modal.cols2), read left
   to right then down. An item's `danger:true` writes its label in the app's red for words (no red fill or border). */
import {modal, esc} from './util.js';

export function menuBox({title, items, opener, run, side = false, columns = 1}){
  return new Promise(res => {
    const m = modal(`<h2>${esc(title)}</h2><div class="menulist">${items.map((i, n) =>
      (i.group && (!n || items[n - 1].group !== i.group) ? `<h3 class="menugroup">${esc(i.group)}</h3>` : '') +
      `<button class="menuitem${i.danger ? ' danger' : ''}" data-item="${esc(i.id)}"${i.disabled ? ' disabled' : ''}><b>${esc(i.label)}</b><span>${esc(i.hint)}</span></button>`).join('')}</div>
      <div class="btns"><button data-x>${side ? 'Close' : 'Cancel'}</button></div>`);
    m.classList.add('menubox');
    if(columns === 2) m.classList.add('cols2');
    if(side){
      m.classList.add('side');
      /* a tap on the dark area: press and release both outside the panel, so a scroll that ends out there closes nothing */
      let outside = false;
      m.addEventListener('pointerdown', e => { outside = e.target === m; });
      m.addEventListener('click', e => { if(e.target === m && outside) m.querySelector('[data-x]').onclick(); });      // onclick(), not click(): the close must happen inside the person's own tap, so the second tap of a double tap is kept off the page (armGuard in js/util.js)
    }
    m.querySelector('[data-x]').onclick = () => { m.remove(); if(opener && opener.isConnected) opener.focus(); res(null); };
    for(const b of m.querySelectorAll('[data-item]')) b.onclick = () => {
      const id = b.dataset.item;
      m.remove();                                            // focus goes back to the button that opened the box
      res(Promise.resolve(run ? run(id) : null).then(() => id));
    };
  });
}
