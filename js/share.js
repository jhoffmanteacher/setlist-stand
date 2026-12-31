/* The Share screens: pick songs (Menu -> Share songs), one song (its menu) or a setlist, ask With or Without annotations when a song has some,
   make the package, then hand it on: with a code the other person types (js/dropui.js), from the share sheet (the zip inside a
   one-page PDF, on every device: js/sharepdf.js; a very big one as the zip itself), or saved as a file. */
import {esc, toast, modal, pick, fileName, saveBlob, canShareFile} from './util.js';
import {state, songById} from './store.js';
import {explainError} from './errors.js';
import {menuBox} from './menubox.js';
import {makePackage, songIdsOf} from './sharepack.js';
import {wrapPackage} from './sharepdf.js';
import {readMarks} from './shareink.js';
import {INK_LIMITS} from './syncink.js';
import {MAX_DROP} from './dropcode.js';
import {sendByCode} from './dropui.js';
import {awayLine} from './print.js';

const plural = (n, w) => `${n} ${w}${n == 1 ? '' : 's'}`;

const names = list => list.slice(0, 8).join(', ') + (list.length > 8 ? ` and ${list.length - 8} more` : '');
const leftOut = (list, why) => list.length ? `<p class="hint">${esc(`${plural(list.length, 'song')} ${why} and ${list.length == 1 ? 'was' : 'were'} left out: ${names(list)}.`)}</p>` : '';

/* Library: tick songs, then make the package. */
export async function shareSongs(){
  if(!state.songs.length){ toast('Add some songs first'); return; }
  const ids = await pick(state.songs.map(s => ({id:s.id, title:s.title, archived:s.archived, song:s.song, artist:s.artist, version:s.version})), {title:'Share songs', button:'Share', needOne:true});
  if(ids.length) await sharePackage(ids, null, 'Songs', null);
}

/* One song, from its menu in the Library. */
export async function shareSong(id){
  const s = songById(id); if(s) await sharePackage([id], null, s.title, s.title);
}

/* Setlist: every song it uses once, with its order and breaks. */
export async function shareSet(set){
  const ids = songIdsOf(set);
  if(!ids.length){ toast(['This setlist has no songs to share.', awayLine(set)].filter(Boolean).join(' ')); return; }
  await sharePackage(ids, set, set.name, set.name);
}

/* A share sheet refuses files over 50 MB in Chrome, and canShare() does not say so. The PDF wrapper is a second copy of the zip plus
   a page, so above this it is not built and the zip is offered instead (an iPad can send it; where Chrome refuses, the toast says
   to use Save file). maxDrop: the biggest package a code can carry. An object so a test can lower them. */
export const limits = {maxZipShare:45 * 1024 * 1024, maxDrop:MAX_DROP};

/* What to hand the share sheet: the zip inside a PDF, else the zip, else null. PDF first on every device: Chrome's canShare() never
   looks at the type, so it says yes to a zip that share() then rejects. The wrapper is only built when a small dummy PDF says a
   PDF can be shared, so a computer that shares nothing spends no memory on it. */
async function shareable(r, base, set){
  if(r.blob.size <= limits.maxZipShare && canShareFile(new Blob(['%PDF-1.7'], {type:'application/pdf'}), base + '.pdf')){
    try{
      const blob = await wrapPackage(r.blob, {count:r.count, setName:set ? set.name : ''});
      if(canShareFile(blob, base + '.pdf')) return {blob, name:base + '.pdf'};
    }catch(e){}                                          // no room for a second copy: the zip itself is tried
  }
  return canShareFile(r.blob, base + '.zip') ? {blob:r.blob, name:base + '.zip'} : null;
}

/* codeLabel: what the code is called in its message and in "Codes you sent"; null: "N songs". */
async function sharePackage(ids, set, label, codeLabel){
  const base = fileName(label) + ' - ChartShark share';
  let stopped = false;
  const m = modal(`<h2>Making the package</h2><p class="hint" role="status">${esc(plural(ids.length, 'song'))}…</p><div class="btns"><button data-x>Cancel</button></div>`);
  m.querySelector('[data-x]').onclick = () => { stopped = true; m.remove(); };
  let r, send = null, marks = false, box = m, have = 0, chosen = 0;
  try{
    const songs = [...new Set(ids)].map(songById).filter(Boolean);
    chosen = songs.length;
    for(const s of songs){
      if(stopped) return;
      const got = await readMarks(s);
      if(got.pages.size || got.failed || got.over) have++;
    }
    if(stopped) return;
    if(have){
      m.remove();
      marks = await askMarks(songs.length, have);
      if(marks == null) return;
      box = modal(`<h2>Making the package</h2><p class="hint" role="status">${esc(plural(ids.length, 'song'))}…</p><div class="btns"><button data-x>Cancel</button></div>`);
      box.querySelector('[data-x]').onclick = () => { stopped = true; box.remove(); };
    }
    r = await makePackage(ids, set, {cancelled:() => stopped, marks});
    if(!stopped && !r.cancelled && r.count) send = await shareable(r, base, set);
  }catch(err){ box.remove(); if(!stopped) toast(explainError(err, 'Could not make the package. Nothing was changed.')); return; }
  if(stopped || r.cancelled) return;
  box.remove();
  if(r.tooMuch){ tooMuchDialog(r.tooMuch); return; }
  if(!r.count){ toast(r.unread.length ? `Nothing to share. Could not be read on this tablet: ${names(r.unread)}.` : 'None of those songs has a PDF to share'); return; }
  /* a crop only hides on screen: the PDF goes as it is stored, whole pages */
  const left = (r.cropped ? '<p class="hint">Crops travel with the charts, but the whole page is in the file: the other person can see what you cropped away.</p>' : '')
    + leftOut(r.missing, 'had no PDF') + leftOut(r.unread, 'could not be read on this tablet')
    + (set && awayLine(set) ? `<p class="hint">${esc(awayLine(set))}</p>` : '')
    + (r.failed ? `<p class="hint">${plural(r.failed, 'mark')} could not be sent.</p>` : '');
  const annot = r.marked ? ', with your annotations.' : have ? ', without your annotations.' : `. You have no annotations on ${chosen === 1 ? 'this song' : 'these songs'}.`;
  readyDialog(r, annot, left, send, base + '.zip', codeLabel || plural(r.count, 'song'));
}

/* Asked only when a chosen song has marks, and never remembered: two buttons, neither picked, and one tap goes on.
   Resolves to true (With annotations) or false (Without), or null for Cancel. */
async function askMarks(count, have){
  const some = have === count ? `All ${count} songs have some.` : `${have} of these ${count} songs ${have === 1 ? 'has' : 'have'} some.`;
  const one = count === 1;
  const id = await menuBox({title:`Share ${plural(count, 'song')}`, items:[
    {id:'with', label:'With annotations', hint:one ? 'Your pen marks, highlighter and notes go with it.' : 'Your pen marks, highlighter and notes go too. ' + some},
    {id:'without', label:'Without annotations', hint:one ? 'Just the chart.' : 'Just the charts.'}]});
  return id == null ? null : id === 'with';
}
function tooMuchDialog({why, title}){
  const text = why === 'note' ? `A note in ${title} is too long to send (over ${INK_LIMITS.text} characters). Shorten it, or share without annotations.`
    : why === 'song' ? `${title} has too many annotations to send. Share without them.`
    : why === 'marks' ? 'Those annotations are more than another ChartShark can take in one package. Share again without them, or share fewer songs.'
    : 'Those songs are more than another ChartShark can take in one package. Share fewer songs.';
  const m = modal(`<h2>Too much to send</h2><p>${esc(text)}</p><div class="btns"><button class="pri" data-x>OK</button></div>`);
  m.querySelector('[data-x]').onclick = () => m.remove();
}

/* send: what the share sheet takes, or null (then there is no Send file button and Save file saves the zip, `zipName`). */
function readyDialog({count, marked, blob}, annot, left, send, zipName, label){
  const code = blob.size <= limits.maxDrop;
  const m = modal(`<h2>Ready to send</h2><p>${esc(plural(count, 'song'))} ready for another ChartShark user. They get their own copy${annot}</p>${left}
    <p class="hint">${code ? '<b>Get a code</b>: the charts wait online for up to 24 hours, scrambled, and the other person types the code in their ChartShark to get them. You both need the internet.' : 'Too big for a code (over 100 MB).'}</p>
    <div class="btns"><button data-x>Cancel</button><button${code || send ? '' : ' class="pri"'} data-save>Save file</button>${send ? `<button${code ? '' : ' class="pri"'} data-send>Send file…</button>` : ''}${code ? '<button class="pri" data-getcode>Get a code</button>' : ''}</div>`);
  m.querySelector('[data-x]').onclick = () => m.remove();
  m.querySelector('[data-save]').onclick = () => {
    if(send){ saveBlob(send.blob, send.name); m.remove(); toast('Saved ' + send.name); return; }
    saveBlob(blob, zipName); m.remove();
    savedDialog(count, marked, left, zipName);
  };
  if(code) m.querySelector('[data-getcode]').onclick = async () => { if(await sendByCode(blob, label, () => m.remove())) m.remove(); };
  if(!send) return;
  let sending = false;                                   // share() throws while a share sheet is already open
  m.querySelector('[data-send]').onclick = () => {
    if(sending) return;
    sending = true;
    let p;                                               // called in the tap itself, with no wait before it: the browser insists
    try{ p = navigator.share({files:[new File([send.blob], send.name, {type:send.blob.type})], title:send.name}); }
    catch(e){ p = Promise.reject(e); }
    p.then(() => m.remove(), e => {
      sending = false;
      if(m.isConnected && (!e || e.name !== 'AbortError')) toast("Couldn't send it from here. Tap Save file, then attach it to a message.");
    });
  };
}
function savedDialog(count, marked, left, name){
  const done = modal(`<h2>Package saved</h2><p>${esc(plural(count, 'song'))} ${count == 1 ? 'is' : 'are'} in <b>${esc(name)}</b>. Send it to the other person by AirDrop, email, Drive or any way you like.</p>${marked ? '<p>Your annotations are in it.</p>' : ''}${left}
    <div class="btns"><button class="pri" data-x>Done</button></div>`);
  done.querySelector('[data-x]').onclick = () => done.remove();
}
