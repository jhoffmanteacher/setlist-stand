/* Share packages: chosen songs, or a whole setlist, as one zip for another person's ChartShark.
   The zip holds share.json and files/<id>.pdf. The PDFs are the stored bytes, copied as they are (never saved again), so a
   song's SHA-256 is the same on both tablets: that is how the receiver spots songs they already have. A package carries
   each song's title parts, page count and crop, and for a setlist its order and breaks. When the sender ticks the box it also
   carries pen marks and notes as ink/<id>.json (js/shareink.js), and the song's record says how many (`marks`). It never carries
   archive flags, timestamps or this library's ids (songs are numbered s1, s2... inside the package). */
import {songById, liveItems, sha256, cleanCrop} from './store.js';
import {storedChart} from './print.js';
import {cutName} from './names.js';
import {readMarks, pageTooBig, pointCount, marksBytes, markCount} from './shareink.js';
import {LIMITS} from './backup.js';
import {PAGE_BYTES} from './syncink.js';

export const SHARE_VERSION = 1;

/* What one package may hold: ONE list, read by the sender here and by the receiver (js/shareimport.js), so a package made here
   is never refused there. maxPdfBytes: its PDFs together; maxJson: share.json; maxInk: all its pen marks and notes together;
   maxPoints: its pen marks, 1 for each mark plus 1 for each point of a line (pointCount); maxInkPage: one page's marks as stored (under what a Drive sync takes);
   maxPagePoints: one page's marks counted as for maxPoints (more makes every turn to the page slow; about what the 4 MB of
   maxInkPage holds, so nothing drawn by hand is refused and packages from older versions are still taken); maxSongs;
   maxDirectory: the zip's list of files, in bytes (a real package needs a few hundred KB). ratio, slack: the PDFs together, and the pen marks together,
   may also unpack to no more than the file's own size times `ratio` plus `slack` (the PDFs are stored as they are, so ours never
   come near it; `slack` is restoreLimits' in js/backup.js, for a package someone re-zipped on a computer, which can shrink a lot).
   Changeable by the tests. */
export const limits = {maxPdfBytes:500e6, maxJson:20e6, maxInk:30e6, maxPoints:1e6, maxInkPage:PAGE_BYTES * .8, maxPagePoints:2.5e5, maxSongs:5000, maxDirectory:2e6, ratio:10, slack:100e6};
/* The most that may be unpacked from a file of this size, under the fixed cap `max` (js/shareimport.js, js/chartfile.js and the sender below). */
export const unpacked = (size, max) => Math.min(max, size * limits.ratio + limits.slack);

/* A crop with something in it, copied; null when there is none (a song with {all:null, pages:{}} has no crop). Only
   rectangles with four finite numbers go in, and only those four numbers: a damaged crop in this library (a restore does
   not check crops) must not travel to somebody else's. */
const num = v => typeof v === 'number' && Number.isFinite(v);
const rectOf = r => r && typeof r === 'object' && !Array.isArray(r) && [r.x, r.y, r.w, r.h].every(num) ? {x:r.x, y:r.y, w:r.w, h:r.h} : null;
function cropOf(song){
  const c = song.crop;
  if(!c || typeof c !== 'object') return null;
  const all = rectOf(c.all), pages = {};
  if(c.pages && typeof c.pages === 'object' && !Array.isArray(c.pages))
    for(const [k, r] of Object.entries(c.pages)){ const q = rectOf(r); if(q && /^[1-9]\d*$/.test(k) && +k <= song.pages) pages[k] = q; }      // a real page of this song
  return all || Object.keys(pages).length ? {all, pages} : null;
}

/* The songs a setlist uses, each once, in order of first use (archived ones too: the setlist needs them). */
export function songIdsOf(set){
  const ids = [];
  for(const it of liveItems(set)) if(it.type === 'song' && !ids.includes(it.id)) ids.push(it.id);
  return ids;
}

/* songIds: the songs to put in, in order. set: null, or the setlist whose order and breaks go with them.
   opts.cancelled() stops early (resolves to {blob:null, cancelled:true}).
   opts.marks: put the songs' pen marks and notes in too.
   Over one of `limits` nothing is made: resolves to {blob:null, tooMuch:{why, title}}, why 'note' or 'song' (that song's marks),
   'marks' (all of them together) or 'package' (the songs themselves).
   Else {blob, count, missing, unread, marked, failed, cropped}: cropped: a song went with a crop that hides part of a page; missing and unread are the titles of songs left out, with no stored PDF
   or one that will not read (a setlist then lacks them too);
   marked songs went with marks; failed marks could not be sent. */
export async function makePackage(songIds, set, opts = {}){
  const zip = new JSZip(), songs = [], local = new Map();
  const tooMuch = (why, song) => ({blob:null, tooMuch:{why, title:song ? song.title : ''}});
  const missing = [], unread = [];
  let marked = 0, failed = 0, cropped = false, pdfRoom = limits.maxPdfBytes, inkRoom = limits.maxInk, points = limits.maxPoints;
  if(new Set(songIds).size > limits.maxSongs) return tooMuch('package');
  for(const id of songIds){
    if(opts.cancelled && opts.cancelled()) return {blob:null, cancelled:true};
    const s = songById(id); if(!s || local.has(id)) continue;
    const c = await storedChart(id);
    if(!c || c.unreadable){ (c ? unread : missing).push(s.title); continue; }
    const buf = c.buf, pid = 's' + (songs.length + 1);
    if((pdfRoom -= buf.byteLength) < 0) return tooMuch('package');
    zip.file('files/' + pid + '.pdf', buf, {createFolders:false});       // no "files/" folder entry: the zip holds only share.json and the PDFs
    const rec = {id:pid, song:cutName(s.song), artist:cutName(s.artist), version:cutName(s.version), pages:s.pages, hash:await sha256(buf)};
    const crop = cropOf(s); if(crop){ rec.crop = crop; cropped = cropped || !!cleanCrop(crop, s.pages).crop; }
    if(opts.marks){
      const got = await readMarks(s), pages = got.pages;
      failed += got.failed;
      if(got.over === 'note') return tooMuch('note', s);
      if(got.over || [...pages.values()].some(list => pageTooBig(list, limits.maxInkPage, limits.maxPagePoints))) return tooMuch('song', s);
      if(pages.size){
        const bytes = marksBytes(pages);
        inkRoom -= bytes.length; points -= pointCount(pages);
        if(inkRoom < 0 || points < 0) return tooMuch('marks');
        zip.file('ink/' + pid + '.json', bytes, {createFolders:false, compression:'DEFLATE'});
        rec.marks = markCount(pages); marked++;
      }
    }
    songs.push(rec); local.set(id, pid);
  }
  let setlist = null;
  if(set) setlist = {name:cutName(set.name), items:liveItems(set).filter(it => it.type === 'break' || local.has(it.id))
    .map(it => it.type === 'break' ? {type:'break', name:cutName(it.name), ...(it.placeholder === true ? {placeholder:true} : {})} : {type:'song', id:local.get(it.id)})};   // a placeholder stays one (an older app reads it as a break)
  if(setlist && setlist.items.length > LIMITS.items) return tooMuch('package');
  const manifest = JSON.stringify({app:'setlist-stand', kind:'share', version:SHARE_VERSION, saved:new Date().toISOString(), songs, setlist});
  if(new TextEncoder().encode(manifest).length > limits.maxJson) return tooMuch('package');
  zip.file('share.json', manifest);
  const blob = await zip.generateAsync({type:'blob'});
  /* the receiver's size rule, on the file as made: marks are compressed, so a very repetitive set could pass it */
  if(limits.maxInk - inkRoom > unpacked(blob.size, limits.maxInk)) return tooMuch('marks');
  if(limits.maxPdfBytes - pdfRoom > unpacked(blob.size, limits.maxPdfBytes)) return tooMuch('package');
  return {blob, count:songs.length, missing, unread, marked, failed, cropped};
}
