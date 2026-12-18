/* Reformat (the song menu's Reformat item): reads a song's own chart into the Paste chords box so it can be cleaned up and
   saved as the song's New version (js/pasteimport.js with a `target`; the save is saveNewVersionBytes() in js/library.js).
   - a chart with a text layer: its words and chords are read straight from the PDF (js/pdftext.js);
   - a chart that is a picture (a scan): asked first, then read by recognising the text on this tablet (js/ocr.js; takes a
     while, gets some chords wrong, so the person checks the text in the box);
   - then the usual clean-up of what a scan or a web print leaves behind (js/chordfix.js), and the box opens with the text.
   Nothing is changed here: the song stays as it was until the person saves in the box. A PDF that cannot be read, or one with no
   words in it, is said plainly. Never changes the stored PDF. */
import {toast, modal, busy, esc} from './util.js';
import {get, songById} from './store.js';
import {explainError} from './errors.js';
import {pdfText} from './pdftext.js';
import {fixChartText} from './chordfix.js';
import {scanText} from './ocr.js';
import {openPaste} from './pasteimport.js';
import {newVersionRunning} from './library.js';

export const PICTURE_CHARS = 20, SCAN_MAX_PAGES = 12;          // under 20 letters in the text layer: the chart is a picture; js/ocr.js reads 12 pages at most

/* "This chart is a picture": resolves true for Read the picture. */
function askScan(s, pages){
  return new Promise(res => {
    const m = modal(`<h2>Reformat</h2><p><b>${esc(s.title)}</b> is a picture (a scan), or has pages that are, so ChartShark cannot read all its words straight from it. ChartShark can read the words from the picture itself. It takes a while (${pages} ${pages == 1 ? 'page' : 'pages'}), it gets some chords wrong, and you check the text afterwards.</p>
      <div class="btns"><button data-x>Cancel</button><button class="pri" data-ok>Read the picture</button></div>`);
    m.querySelector('[data-x]').onclick = () => { m.remove(); res(false); };
    m.querySelector('[data-ok]').onclick = () => { m.remove(); res(true); };
  });
}

/* The waiting box while the picture is read: "Reading page 2 of 3", and Cancel (also Escape) stops it. */
function scanBox(){
  const m = modal(`<h2>Reformat</h2><p class="hint" role="status" data-line>Getting ready…</p><div class="btns"><button data-x>Cancel</button></div>`);
  const ctl = new AbortController(), line = m.querySelector('[data-line]');
  document.body.classList.add('busy');                         // holds back an update reload, as busy() does
  m.querySelector('[data-x]').onclick = () => { ctl.abort(); line.textContent = 'Stopping…'; };
  return {signal:ctl.signal, say:t => { if(line.textContent !== t) line.textContent = t; }, close:() => { document.body.classList.remove('busy'); m.remove(); }};
}

export async function reformatSong(id){
  const s = songById(id);
  if(!s || s.archived || s.deleted) return;
  if(newVersionRunning()){ toast('A New version is already in progress.'); return; }
  const drop = [s.song, s.artist];                               // the chart's own heading prints these, so the text leaves them out (js/pdftext.js)
  const job = busy('Reformat', `Reading ${s.title}…`);
  let bytes, got;
  try{
    let f;
    try{ f = await get('files', id); }catch(e){ f = null; }
    if(!f){ toast('The chart could not be read on this tablet. Nothing was changed.'); return; }
    bytes = new Uint8Array(await f.arrayBuffer());
    try{ got = await pdfText(bytes.slice(0), {drop}); }catch(e){ toast('The words in this chart could not be read. Nothing was changed.'); return; }
    if(job.stopped){ toast('Stopped. Nothing was changed.'); return; }
  } finally { job.close(); }

  let text = got.text, scanned = false;
  /* one scanned page in a typed chart would be lost from the new chart: then the whole chart is read as a picture */
  if(got.chars < PICTURE_CHARS || got.pictures.some(Boolean)){
    if(got.pages > SCAN_MAX_PAGES){ toast(`This chart is a picture of ${got.pages} pages. ChartShark reads up to ${SCAN_MAX_PAGES} pages from a picture. Nothing was changed.`); return; }
    if(!(await askScan(s, got.pages))) return;
    const box = scanBox();
    scanned = true;
    try{ text = (await scanText(bytes.slice(0), {drop, signal:box.signal, onProgress:p => box.say(`Reading page ${p.page} of ${p.pages}…`)})).text; }
    catch(e){
      if(e && e.name === 'AbortError') toast('Stopped. Nothing was changed.');
      else toast(explainError(e, 'The words could not be read from this picture. Nothing was changed.'));
      return;
    } finally { box.close(); }
  }
  if(!String(text || '').trim()){ toast('No words or chords could be found in this chart. Nothing was changed.'); return; }

  const fixed = fixChartText(text);
  const note = [scanned ? 'Read from a picture, so check the words and chords.' : '', fixed.fixed ? `${fixed.fixed} chord ${fixed.fixed == 1 ? 'name was' : 'names were'} misread and fixed. Check the chords.` : ''].filter(Boolean).join(' ');
  if(songById(id) !== s){ toast('That song changed in the meantime. Nothing was changed.'); return; }
  await openPaste({text:fixed.text, note, target:s});
}
