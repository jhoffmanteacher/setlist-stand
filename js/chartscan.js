/* Read a song's own chart as chord-over-lyric text, scans included: the one reader behind Reformat (js/reformat.js) and Try a capo
   (js/capocopy.js), so both treat a picture the same way (Jonathan, 2026-12-20).
   - a chart with a text layer: its words and chords are read straight from the PDF (js/pdftext.js);
   - a chart that is a picture (a scan, or one with a scanned page in it): the page limit, then one question ("Read the picture"), then
     the text is recognised on this tablet (js/ocr.js; takes a while, gets some chords wrong), in a box with "Reading page N of M"
     and Cancel;
   - then the usual clean-up of what a scan or a web print leaves behind (js/chordfix.js).
   readSongChart(s, {heading}) resolves {text, scanned, fixed, note}, or null when it stopped or refused: it has already said so in a
   toast ending "Nothing was changed.", or the person chose Cancel. `heading` titles the boxes ('Reformat', 'Try a capo'); `note` is
   the line for the Paste chords box ("Read from a picture, so check the words and chords."), empty when there is nothing to check.
   Only reads: the stored PDF, the song and its marks are never written. */
import {toast, modal, busy, esc} from './util.js';
import {get} from './store.js';
import {explainError} from './errors.js';
import {pdfText} from './pdftext.js';
import {fixChartText} from './chordfix.js';
import {scanText} from './ocr.js';

export const PICTURE_CHARS = 20, SCAN_MAX_PAGES = 12;          // under 20 letters in the text layer: the chart is a picture; js/ocr.js reads 12 pages at most

/* "This chart is a picture": resolves true for Read the picture. */
function askScan(heading, s, pages){
  return new Promise(res => {
    const m = modal(`<h2>${esc(heading)}</h2><p><b>${esc(s.title)}</b> is a picture (a scan), or has pages that are, so ChartShark cannot read all its words straight from it. ChartShark can read the words from the picture itself. It takes a while (${pages} ${pages == 1 ? 'page' : 'pages'}), it gets some chords wrong, and you check the text afterwards.</p>
      <div class="btns"><button data-x>Cancel</button><button class="pri" data-ok>Read the picture</button></div>`);
    m.querySelector('[data-x]').onclick = () => { m.remove(); res(false); };
    m.querySelector('[data-ok]').onclick = () => { m.remove(); res(true); };
  });
}

/* The waiting box while the picture is read: "Reading page 2 of 3", and Cancel (also Escape) stops it. */
function scanBox(heading){
  const m = modal(`<h2>${esc(heading)}</h2><p class="hint" role="status" data-line>Getting ready…</p><div class="btns"><button data-x>Cancel</button></div>`);
  const ctl = new AbortController(), line = m.querySelector('[data-line]');
  document.body.classList.add('busy');                         // holds back an update reload, as busy() does
  m.querySelector('[data-x]').onclick = () => { ctl.abort(); line.textContent = 'Stopping…'; };
  return {signal:ctl.signal, say:t => { if(line.textContent !== t) line.textContent = t; }, close:() => { document.body.classList.remove('busy'); m.remove(); }};
}

export async function readSongChart(s, {heading}){
  const drop = [s.song, s.artist];                               // the chart's own heading prints these, so the text leaves them out (js/pdftext.js)
  const job = busy(heading, `Reading ${s.title}…`);
  let bytes, got;
  try{
    let f;
    try{ f = await get('files', s.id); }catch(e){ f = null; }
    if(!f){ toast('The chart could not be read on this tablet. Nothing was changed.'); return null; }
    bytes = new Uint8Array(await f.arrayBuffer());
    try{ got = await pdfText(bytes.slice(0), {drop}); }catch(e){ toast('The words in this chart could not be read. Nothing was changed.'); return null; }
    if(job.stopped){ toast('Stopped. Nothing was changed.'); return null; }
  } finally { job.close(); }

  let text = got.text, scanned = false;
  /* one scanned page in a typed chart would be lost from the new chart: then the whole chart is read as a picture */
  if(got.chars < PICTURE_CHARS || got.pictures.some(Boolean)){
    if(got.pages > SCAN_MAX_PAGES){ toast(`This chart is a picture of ${got.pages} pages. ChartShark reads up to ${SCAN_MAX_PAGES} pages from a picture. Nothing was changed.`); return null; }
    if(!(await askScan(heading, s, got.pages))) return null;
    const box = scanBox(heading);
    scanned = true;
    try{ text = (await scanText(bytes.slice(0), {drop, signal:box.signal, onProgress:p => box.say(`Reading page ${p.page} of ${p.pages}…`)})).text; }
    catch(e){
      if(e && e.name === 'AbortError') toast('Stopped. Nothing was changed.');
      else toast(explainError(e, 'The words could not be read from this picture. Nothing was changed.'));
      return null;
    } finally { box.close(); }
  }
  if(!String(text || '').trim()){ toast('No words or chords could be found in this chart. Nothing was changed.'); return null; }

  const fixed = fixChartText(text);
  const note = [scanned ? 'Read from a picture, so check the words and chords.' : '', fixed.fixed ? `${fixed.fixed} chord ${fixed.fixed == 1 ? 'name was' : 'names were'} misread and fixed. Check the chords.` : ''].filter(Boolean).join(' ');
  return {text:fixed.text, scanned, fixed:fixed.fixed, note};
}
