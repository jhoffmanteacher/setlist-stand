/* Reformat (the song menu's Reformat item): reads a song's own chart into the Paste chords box so it can be cleaned up and
   saved as the song's New version (js/pasteimport.js with a `target`; the save is saveNewVersionBytes() in js/library.js).
   The reading is js/chartscan.js, shared with Try a capo: a chart with a text layer is read straight from the PDF, a picture (a scan)
   is asked about first and then recognised on this tablet (takes a while, gets some chords wrong, so the person checks the text in
   the box), and the usual clean-up (js/chordfix.js) is done. This file only adds the checks that belong to Reformat and opens the box.
   Nothing is changed here: the song stays as it was until the person saves in the box. A PDF that cannot be read, or one with no
   words in it, is said plainly. Never changes the stored PDF. */
import {toast} from './util.js';
import {songById} from './store.js';
import {readSongChart} from './chartscan.js';
import {openPaste} from './pasteimport.js';
import {newVersionRunning} from './library.js';

export async function reformatSong(id){
  const s = songById(id);
  if(!s || s.archived || s.deleted) return;
  if(newVersionRunning()){ toast('A New version is already in progress.'); return; }
  const got = await readSongChart(s, {heading:'Reformat'});
  if(!got) return;
  if(songById(id) !== s){ toast('That song changed in the meantime. Nothing was changed.'); return; }
  await openPaste({text:got.text, note:got.note, target:s});
}
