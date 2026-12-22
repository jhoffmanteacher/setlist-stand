/* Try a capo (the Try a capo item of a library row's menu; not on an open chart, Jonathan 2026-12-18): reads the chart's text back
   (js/chartscan.js, shared with Reformat: js/pdftext.js reads a typed chart, the title, the song and artist lines and the page feet are
   left out, the heading's Key and Capo become lines; a picture, a scan, is asked about first and read on this tablet since Jonathan
   2026-12-20, so its chords can be wrong and the box says to check them)
   and opens the Paste chords box on a COPY of it (js/pasteimport.js, `from`): it opens at the chart's own capo (Easiest capo is not pressed for him, Jonathan
   2026-12-22), a capo is chosen by hand or with that button, Add keeps the result as a new song and Cancel throws it away. The song, its stored PDF and
   its marks are only read, never written (the PDF is never changed in this app). Text with no chord lines is said plainly.
   One at a time: a second tap while the
   chart is being read, or the box is open, does nothing. */
import {toast} from './util.js';
import {songById} from './store.js';
import {explainError} from './errors.js';
import {readChart} from './chordtext.js';
import {readSongChart} from './chartscan.js';
import {openPaste} from './pasteimport.js';

let working = false;

export async function tryCapo(id){
  if(working) return;
  const s = songById(id); if(!s || s.deleted) return;
  working = true;
  try{
    const got = await readSongChart(s, {heading:'Capo/Transpose'});
    if(!got) return;
    if(!readChart(got.text).rows.some(r => r.kind === 'chords')){ toast('ChartShark could not find chord lines in this chart.'); return; }
    await openPaste({text:got.text, note:got.note, song:s.song, artist:s.artist, version:s.version, colls:s.colls, from:s});
  }catch(e){ toast(explainError(e, 'This chart could not be read.')); }
  finally{ working = false; }
}
