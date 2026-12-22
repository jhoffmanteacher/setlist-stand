/* Shared to ChartShark (Android: the Share button of any app lists ChartShark once it is installed; manifest.webmanifest
   `share_target`). The service worker keeps what was shared in its INBOX cache and opens ./?shared=1 (sw.js takeShare);
   this file reads that inbox ONCE, empties it, takes `?shared` off the address and hands each thing to the screen that
   already deals with it:
   - PDFs: Add PDFs (the same duplicate question and saving); a PDF that holds a share package (js/sharepdf.js): Import a share package;
   - a .zip: Import a share package (its own checks; anything else is refused there in one sentence);
   - a text file (.txt, ChordPro) or shared text: the Paste chords box, filled in, the page's title as the song name;
   - only a web address: the Paste chords box with a note, because ChartShark cannot read a web page by itself.
   Everything in the inbox is treated as untrusted (another site on this address can write into Cache Storage): names and
   types are checked, sizes capped, and nothing is added without the person's own tap: any web page can send a form to
   share-target, so shared PDFs are named in a question first (Add / Cancel), a package has its own confirm, and text only
   fills the Paste chords box. iPad: Safari cannot share to a
   Home Screen app, so there this is never reached (docs/SHARE-AND-PASTE.md has the iPad routes). */
import {toast, modal, esc} from './util.js';
import {addFiles} from './library.js';
import {importPackage} from './shareimport.js';
import {packageInPdf} from './sharepdf.js';
import {openPaste, MAX_TEXT} from './pasteimport.js';
import {sharedText, isOnlyAddress} from './chordtext.js';

const INBOX = 'ss-share-inbox';
const inboxUrl = name => new URL('ss-inbox/' + name, document.baseURI).href;
const LIMITS = {files:20, text:1e6, textFile:1e6};
const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';

/* The address said ?shared: take it off (keeping the history entry's state), then read and empty the inbox.
   Returns null when nothing was shared, {failed:true}, or {title, text, url, files:[File], left}. */
export async function takeShared(){
  const u = new URL(location.href), flag = u.searchParams.get('shared');
  if(flag == null) return null;
  u.searchParams.delete('shared');
  try{ history.replaceState(history.state, '', u.pathname + u.search + u.hash); }catch(e){}
  if(flag === 'failed') return {failed:true};
  if(!('caches' in window)) return null;
  try{
    if(!(await caches.has(INBOX))) return null;
    const c = await caches.open(INBOX), r = await c.match(inboxUrl('meta'));
    const meta = r ? await r.json() : null;
    const out = {title:str(meta && meta.title, 500), text:str(meta && meta.text, LIMITS.text), url:str(meta && meta.url, 2000), files:[],
      left:meta && Number.isInteger(meta.left) && meta.left > 0 ? meta.left : 0};
    const list = meta && Array.isArray(meta.files) ? meta.files.slice(0, LIMITS.files) : [];
    for(let i = 0; i < list.length; i++){
      const f = list[i], got = await c.match(inboxUrl('file-' + i));
      if(!got || !f || typeof f !== 'object') continue;
      const name = str(f.name, 200).replace(/[\\/]/g, '-') || 'shared file';
      out.files.push(new File([await got.blob()], name, {type:str(f.type, 100)}));
    }
    return out;
  }catch(e){ return {failed:true}; }
  finally{ caches.delete(INBOX).catch(() => {}); }
}

const isPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isZip = f => /zip/i.test(f.type) || /\.zip$/i.test(f.name);
const isText = f => /^text\//i.test(f.type) || /\.(txt|cho|chopro|chordpro|crd)$/i.test(f.name);

/* Shared PDFs are named and added only on a tap of Add (Cancel and Escape add nothing). */
function askAdd(files){
  return new Promise(res => {
    const shown = files.slice(0, 8), more = files.length - shown.length;
    const m = modal(`<h2>Add shared ${files.length == 1 ? 'PDF' : 'PDFs'}?</h2><ul class="duplist">${shown.map(f => `<li>${esc(f.name)}</li>`).join('')}${more > 0 ? `<li>and ${more} more</li>` : ''}</ul>
      <div class="btns"><button data-x>Cancel</button><button class="pri" data-ok>Add</button></div>`);
    m.classList.add('shareask');
    const done = v => { m.remove(); res(v); };
    m.querySelector('[data-x]').onclick = () => done(false);
    m.querySelector('[data-ok]').onclick = () => done(true);
    m.querySelector('[data-ok]').focus();
  });
}

/* Hands what was shared to the screen for it. Runs after the library has been read and drawn. */
export async function handleShared(got){
  if(!got) return;
  if(got.failed){ toast('Something was shared to ChartShark, but it could not be read. Try sharing it again.'); return; }
  if(got.left) toast(`${got.left} shared ${got.left == 1 ? 'file was' : 'files were'} too many or too big and ${got.left == 1 ? 'was' : 'were'} left out.`);
  const pdfs = got.files.filter(isPdf), zips = got.files.filter(f => !isPdf(f) && isZip(f)), texts = got.files.filter(f => !isPdf(f) && !isZip(f) && isText(f));
  const other = got.files.length - pdfs.length - zips.length - texts.length;
  if(pdfs.length){
    const plain = [];
    for(const f of pdfs){ if(await packageInPdf(f)) await importPackage(f); else plain.push(f); }
    if(plain.length && await askAdd(plain)) await addFiles(plain);
    return;
  }
  if(zips.length){ await importPackage(zips[0]); return; }
  if(texts.length){
    const f = texts[0];
    if(f.size > LIMITS.textFile){ toast('That text file is too big for one chart.'); return; }
    const text = await f.text();
    await openPaste({text:text.slice(0, MAX_TEXT), title:got.title || f.name.replace(/\.[^.]+$/, '')});
    return;
  }
  if(other){ toast('ChartShark takes PDFs, share packages and chord text. What was shared is none of those.'); return; }
  const text = sharedText(got.text), addr = got.url || (isOnlyAddress(got.text) ? got.text.trim() : '');
  if(!text || isOnlyAddress(text)){
    if(!addr && !got.title) return;
    await openPaste({title:got.title, note:'ChartShark can’t open web pages by itself. On that page, select the chords and words, then Share them to ChartShark (or Copy, come back and tap Paste).'});
    return;
  }
  await openPaste({text:text.slice(0, MAX_TEXT), title:got.title});
}
