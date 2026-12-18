import {toast} from './util.js';
import {get, songById} from './store.js';
import {explainError} from './errors.js';
import {chartText} from './chartread.js';
import {readChart} from './chordtext.js';
import {openPaste} from './pasteimport.js';

/* Try a capo (the viewer's Capo button and the Try a capo item of a library row's menu): reads the chart's typed text back
   (js/chartread.js) and opens the Paste chords box on a COPY of it (js/pasteimport.js, `from`): Easiest capo is pressed at
   once, a capo can be chosen by hand, Add keeps the result as a new song and Cancel throws it away. The song, its stored PDF and
   its marks are only read, never written (the PDF is never changed in this app). A scan has no text to read: said plainly.
   The back gesture needs nothing here: the box is a modal(), which counts as one layer over the viewer (js/backnav.js pushes
   its entry from the tap's user activation, still on a moment after this quick read). One at a time: a second tap while the
   chart is being read, or the box is open, does nothing. */
let working = false;

export async function tryCapo(id){
  if(working) return;
  const s = songById(id); if(!s || s.deleted) return;
  working = true;
  try{
    const f = await get('files', id);
    if(!f){ toast('This song has no PDF stored on this tablet, so a capo cannot be tried.'); return; }
    const {text, chars} = await chartText(await f.arrayBuffer(), {drop:[s.song, s.artist]});
    if(chars < 20){ toast('This chart is a picture (a scan), so its chords cannot be read. Paste the song’s chords instead.'); return; }
    if(!readChart(text).rows.some(r => r.kind === 'chords')){ toast('ChartShark could not find chord lines in this chart.'); return; }
    await openPaste({text, song:s.song, artist:s.artist, version:s.version, colls:s.colls, from:s});
  }catch(e){ toast(explainError(e, 'This chart could not be read.')); }
  finally{ working = false; }
}
