/* The Share screens: pick songs (Library), one song (its menu) or a setlist, make the package, then send it from the share sheet
   (the zip, or where only a PDF can be shared, the zip inside a PDF: js/sharepdf.js) or, where nothing can be shared, save it. */
import {esc, toast, modal, pick, fileName, saveBlob, canShareFile} from './util.js';
import {state, songById} from './store.js';
import {explainError} from './errors.js';
import {makePackage, songIdsOf} from './sharepack.js';
import {wrapPackage} from './sharepdf.js';

const plural = (n, w) => `${n} ${w}${n == 1 ? '' : 's'}`;

/* Library: tick songs, then make the package. */
export async function shareSongs(){
  if(!state.songs.length){ toast('Add some songs first'); return; }
  const ids = await pick(state.songs.map(s => ({id:s.id, title:s.title, archived:s.archived, song:s.song, artist:s.artist, version:s.version})), {title:'Share songs', button:'Share', needOne:true});
  if(ids.length) await sharePackage(ids, null, 'Songs');
}

/* One song, from its menu in the Library. */
export async function shareSong(id){
  const s = songById(id); if(s) await sharePackage([id], null, s.title);
}

/* Setlist: every song it uses once, with its order and breaks. */
export async function shareSet(set){
  const ids = songIdsOf(set);
  if(!ids.length){ toast('This setlist has no songs to share'); return; }
  await sharePackage(ids, set, set.name);
}

/* What the share sheet will take: the zip, else the zip inside a PDF, else null. The wrapper is only built when a small dummy PDF
   says a PDF can be shared, so a computer that shares nothing spends no memory on it. */
async function shareable(r, base, set){
  if(canShareFile(r.blob, base + '.zip')) return {blob:r.blob, name:base + '.zip'};
  if(!canShareFile(new Blob(['%PDF-1.7'], {type:'application/pdf'}), base + '.pdf')) return null;
  try{
    const blob = await wrapPackage(r.blob, {count:r.count, setName:set ? set.name : ''});
    return canShareFile(blob, base + '.pdf') ? {blob, name:base + '.pdf'} : null;
  }catch(e){ return null; }                             // no room for a second copy: the zip is saved as before
}

async function sharePackage(ids, set, label){
  const base = fileName(label) + ' - ChartShark share';
  let stopped = false;
  const m = modal(`<h2>Making the package</h2><p class="hint" role="status">${esc(plural(ids.length, 'song'))}…</p><div class="btns"><button data-x>Cancel</button></div>`);
  m.querySelector('[data-x]').onclick = () => { stopped = true; m.remove(); };
  let r, send = null;
  try{
    r = await makePackage(ids, set, {cancelled:() => stopped});
    if(!stopped && !r.cancelled && r.count) send = await shareable(r, base, set);
  }catch(err){ m.remove(); if(!stopped) toast(explainError(err, 'Could not make the package. Nothing was changed.')); return; }
  if(stopped || r.cancelled) return;
  m.remove();
  if(!r.count){ toast('None of those songs has a PDF to share'); return; }
  const left = r.skipped ? `<p class="hint">${plural(r.skipped, 'song')} had no PDF and ${r.skipped == 1 ? 'was' : 'were'} left out.</p>` : '';
  if(send){ readyDialog(r.count, left, send); return; }
  const name = base + '.zip';
  saveBlob(r.blob, name);
  const done = modal(`<h2>Package saved</h2><p>${esc(plural(r.count, 'song'))} ${r.count == 1 ? 'is' : 'are'} in <b>${esc(name)}</b>. Send it to the other person by AirDrop, email, Drive or any way you like.</p>${left}
    <div class="btns"><button class="pri" data-x>Done</button></div>`);
  done.querySelector('[data-x]').onclick = () => done.remove();
}

function readyDialog(count, left, {blob, name}){
  const m = modal(`<h2>Ready to send</h2><p>${esc(plural(count, 'song'))} ready for another ChartShark user. They get their own copy, without your pen marks.</p>${left}
    <div class="btns"><button data-x>Cancel</button><button data-save>Save file</button><button class="pri" data-send>Send…</button></div>`);
  m.querySelector('[data-x]').onclick = () => m.remove();
  m.querySelector('[data-save]').onclick = () => { saveBlob(blob, name); m.remove(); toast('Saved ' + name); };
  let sending = false;                                   // share() throws while a share sheet is already open
  m.querySelector('[data-send]').onclick = () => {
    if(sending) return;
    sending = true;
    let p;                                               // called in the tap itself, with no wait before it: the browser insists
    try{ p = navigator.share({files:[new File([blob], name, {type:blob.type})], title:name}); }
    catch(e){ p = Promise.reject(e); }
    p.then(() => m.remove(), e => {
      sending = false;
      if(!e || e.name !== 'AbortError') toast("Couldn't send it from here. Tap Save file, then attach it to a message.");
    });
  };
}
