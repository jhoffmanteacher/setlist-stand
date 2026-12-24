/* Import a share package: songs (and maybe a setlist) from another person's ChartShark.
   The file comes from somebody else, so everything in it is untrusted. It is read and checked completely BEFORE anything is
   written: the file (its size, and its zip directory: size, padding, zip64), share.json (against the CRC-32 the zip records for it; ours,
   not from a newer version, plain ids, short text, a required hash, a setlist that only
   names songs in the package), every PDF (present, its SHA-256 equal to the one recorded, opens in pdf.js, counted as it is
   read so a small file that inflates huge is stopped at a cap), every crop (bad parts are dropped, the rest kept). Songs the
   library already has (same SHA-256) are matched and left exactly as they are; nothing in this library is ever changed or
   replaced. A song that comes with pen marks and notes (ink/<id>.json, js/shareink.js; every mark rebuilt and checked) is matched
   only when the song here has the same marks too; otherwise it is added as a song of its own. Then ONE putAll() writes the new
   songs, their PDFs, their marks and the setlist: all or nothing. */
import {esc, toast, modal, unique, hooks, pdfPageCount} from './util.js';
import {state, putAll, load, newSong, sha256, ensureHashes, cleanCrop, inkRecord} from './store.js';
import {displayName, cutName, compareSongs, MAX_NAME} from './names.js';
import {readMarks, checkMarks, marksPrint} from './shareink.js';
import {explainError} from './errors.js';
import {joinColls} from './collections.js';
import {ID_RE, LIMITS, okText as okName} from './backup.js';
import {SHARE_VERSION} from './sharepack.js';
import {crc32, readCapped, mb, directoryProblem as zipDirectoryProblem, NOT_PACKAGE, TOO_MANY} from './zipread.js';
import {clearUndo} from './undo.js';
import {packageInPdf} from './sharepdf.js';
export {crc32, readCapped, mb, NOT_PACKAGE, TOO_MANY};         // chartfile.js and the tests read them from here

/* maxPdfBytes: the PDFs of one package together; maxJson: share.json; maxInk: all its pen marks and notes together; maxSongs:
   songs in one package; maxDirectory: the zip's list of files, in bytes (a real package needs a few hundred KB). Changeable by
   the tests. */
export const limits = {maxPdfBytes:500e6, maxJson:20e6, maxInk:50e6, maxSongs:5000, maxDirectory:2e6};
const plural = (n, w) => `${n} ${w}${n == 1 ? '' : 's'}`;
export const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
export const okText = v => typeof v === 'string' && v.length <= 200;
export const short = v => typeof v === 'string' || typeof v === 'number' ? JSON.stringify(String(v)).slice(0, 40) : '(not text)';
/* The zip's list of files is checked against this package's limit (the reading itself is js/zipread.js). */
export const directoryProblem = file => zipDirectoryProblem(file, limits.maxDirectory);

/* Returns null when share.json is fine, else a short reason. */
function checkShare(d){
  if(d.songs.length > limits.maxSongs) return `more than ${limits.maxSongs} songs`;
  const ids = new Set();
  for(const s of d.songs){
    if(!isObj(s)) return 'a song that is not a record';
    if(typeof s.id !== 'string' || !ID_RE.test(s.id)) return 'a song id ' + short(s.id);
    if(ids.has(s.id)) return `the song id ${s.id} twice`;
    ids.add(s.id);
    if(typeof s.song !== 'string' || !s.song.trim() || s.song.length > LIMITS.text) return `song ${s.id} has no usable title`;
    for(const k of ['artist', 'version']) if(s[k] != null && !okName(s[k])) return `song ${s.id} has a ${k} that is not short text`;
    if(!(typeof s.hash === 'string' && /^[0-9a-f]{64}$/i.test(s.hash))) return `song ${s.id} has no valid hash`;      // required: it is how a damaged PDF is noticed
    if(s.marks != null && !(Number.isInteger(s.marks) && s.marks > 0)) return `song ${s.id} has a count of marks that is not a number`;
  }
  const st = d.setlist;
  if(st != null){
    if(!isObj(st)) return 'a setlist that is not a record';
    if(!okText(st.name)) return 'a setlist name that is not short text';
    if(!Array.isArray(st.items)) return 'setlist items that are not a list';
    if(st.items.length > LIMITS.items) return `more than ${LIMITS.items} setlist items`;
    for(const it of st.items){
      if(!isObj(it)) return 'a setlist item that is not a record';
      if(it.type === 'song'){ if(typeof it.id !== 'string' || !ids.has(it.id)) return 'a setlist item for a song that is not in the package'; }
      else if(it.type === 'break'){ if(!okText(it.name)) return 'a break name that is not short text'; if(it.placeholder != null && it.placeholder !== true) return 'a placeholder mark that is not true'; }
      else return 'a setlist item of type ' + short(it.type);
    }
  }
  return null;
}

/* Reads and checks a package. Resolves to {error} (a plain sentence; nothing was changed) or a plan:
   {fresh:[{ps, bytes, hash, pages, crop, title, version, marks, second}], matched, dropped, droppedMarks, setlist, target}
   fresh: songs to add (marks: Map page -> marks, or null; second: this library has the chart, so it goes in as another version);
   matched: how many of the package's songs it already has; dropped, droppedMarks: crops and marks thrown away; target: package
   song id -> {id} (a song already here) or {fresh: index into `fresh`}. */
export async function readPackage(file, isStopped = () => false){
  const bad = msg => ({error:msg + ' Nothing was changed.'});
  const damaged = err => /crc|corrupt/i.test(String(err && err.message));
  /* A file bigger than the PDFs and share.json may be together is refused before it is read at all. */
  if(file.size > limits.maxPdfBytes + limits.maxJson + limits.maxInk) return bad(`That package is too big: more than ${mb(limits.maxPdfBytes)}.`);
  const dir = await directoryProblem(file);
  if(dir) return bad(dir);
  let zip;
  /* No checkCRC32: with it JSZip inflates every entry completely just to open the zip, which would defeat the cap in readCapped.
     A damaged PDF is caught anyway: every song's recorded SHA-256 is required and compared below. */
  try{ zip = await JSZip.loadAsync(file); }
  catch(err){ return bad(damaged(err) ? 'That package is damaged.' : 'That file is not a ChartShark share package.'); }
  const entry = zip.file('share.json');
  if(!entry) return bad(zip.file('library.json') ? 'That is a backup, not a share package. Use Restore from backup.'
    : zip.file('update.json') ? 'That is a chart update file, not a share package. Use Import chart updates.' : 'That file is not a ChartShark share package.');
  /* with no CRC check at load, an entry we parse is checked against the CRC-32 the zip recorded for it (a missing one fails too) */
  const crcOk = (e, raw) => { const want = e._data && e._data.crc32; return typeof want === 'number' && crc32(raw) === want >>> 0; };
  try{
    let data;
    try{
      const raw = await readCapped(entry, limits.maxJson);
      if(!raw) return bad('That package is too big to read.');
      if(!crcOk(entry, raw)) return bad('That package is damaged.');
      data = JSON.parse(new TextDecoder().decode(raw));
    }catch(err){ return bad(damaged(err) ? 'That package is damaged.' : 'That file is not a ChartShark share package.'); }
    if(!isObj(data) || data.app !== 'setlist-stand' || data.kind !== 'share' || !Array.isArray(data.songs)) return bad('That file is not a ChartShark share package.');
    if(Number(data.version) > SHARE_VERSION) return bad('That package was made by a newer version of ChartShark. Update the app, then try again.');
    const problem = checkShare(data);
    if(problem) return bad(`That package has something the app can't read (${problem}).`);
    if(!data.songs.length && !data.setlist) return bad('That package is empty.');
    await ensureHashes().catch(() => {});
    const known = new Map();                              // SHA-256 -> the songs of this library that hold that chart
    for(const s of state.songs) if(s.hash){ if(!known.has(s.hash)) known.set(s.hash, []); known.get(s.hash).push(s); }
    const prints = new Map();                             // this library's song id -> marksPrint() of its live marks
    const printOf = async s => { if(!prints.has(s.id)) prints.set(s.id, await marksPrint(await readMarks(s))); return prints.get(s.id); };
    const markedHashes = new Set(data.songs.filter(s => s.marks).map(s => s.hash.toLowerCase()));
    const fresh = [], byKey = new Map(), target = new Map(), matchedIds = new Set();
    let room = limits.maxPdfBytes, inkRoom = limits.maxInk, dropped = 0, droppedMarks = 0;
    for(const ps of data.songs){
      if(isStopped()) return {error:'stopped'};                // Cancel was tapped: stop reading, so a retry does not hold two packages
      const label = displayName({song:cutName(ps.song.trim()), artist:cutName(String(ps.artist || '').trim()), version:cutName(String(ps.version || '').trim())});
      const pdf = zip.file('files/' + ps.id + '.pdf');
      if(!pdf) return bad(`That package is missing the PDF for "${label}".`);
      const bytes = await readCapped(pdf, room);
      if(!bytes) return bad(`That package is too big: its PDFs add up to more than ${mb(limits.maxPdfBytes)}.`);
      room -= bytes.length;
      const hash = await sha256(bytes);
      if(hash !== ps.hash.toLowerCase()) return bad(`That package is damaged ("${label}" does not match).`);
      let pages = null, marks = null, print = '', lost = 0;
      const countPages = async () => {
        try{ pages = await pdfPageCount(bytes); }catch(err){ return `"${label}" in that package is not a PDF this app can open.`; }
        if(!(pages >= 1)) return `"${label}" in that package has no pages.`;
        return pages > LIMITS.pages ? `"${label}" in that package has ${pages} pages, which is more than the app takes.` : null;
      };
      if(ps.marks){                                            // it says it has marks: they must be there and readable
        const wrong = await countPages(); if(wrong) return bad(wrong);
        const ink = zip.file('ink/' + ps.id + '.json');
        if(!ink) return bad(`That package is missing the pen marks for "${label}".`);
        const raw = await readCapped(ink, inkRoom);
        if(!raw) return bad(`That package is too big: its pen marks add up to more than ${mb(limits.maxInk)}.`);
        inkRoom -= raw.length;
        if(!crcOk(ink, raw)) return bad('That package is damaged.');
        let parsed;
        try{ parsed = JSON.parse(new TextDecoder().decode(raw)); }catch(err){ return bad(`That package is damaged (the pen marks of "${label}").`); }
        const got = checkMarks(parsed, pages);
        if(got.error) return bad(`That package has something the app can't read (${got.error}).`);
        lost = got.dropped;
        if(got.pages.size){ marks = got.pages; print = await marksPrint(marks); }
      }
      /* Already here? A song without marks: any song with that chart (when the package also sends a marked version of it, one
         without marks of its own comes first). A song with marks: only one with that chart AND exactly those marks. */
      let here = known.get(hash) || [], match = null;
      const likeness = s => compareSongs({...s, id:''}, {song:ps.song, artist:ps.artist || '', version:ps.version || '', id:''}) === 0;
      if(marks){
        for(const s of [...here].sort((a, b) => likeness(b) - likeness(a))) if(await printOf(s) === print){ match = s; break; }
      }else if(here.length){
        if(here.length > 1 && markedHashes.has(hash)) for(const s of here) if(!(await printOf(s))){ match = s; break; }
        if(!match) match = here[here.length - 1];
      }
      if(match){ target.set(ps.id, {id:match.id}); matchedIds.add(match.id); continue; }
      const key = hash + ' ' + print;                       // the same PDF with the same marks twice in one package: one song
      if(byKey.has(key)){ target.set(ps.id, {fresh:byKey.get(key)}); continue; }
      if(pages == null){ const wrong = await countPages(); if(wrong) return bad(wrong); }
      const {crop, dropped:d} = cleanCrop(ps.crop, pages);
      dropped += d; droppedMarks += lost;
      byKey.set(key, fresh.length); target.set(ps.id, {fresh:fresh.length});
      const second = !!marks && here.length > 0;
      const version = second ? markedVersion(ps, fresh) : String(ps.version || '').trim();
      fresh.push({ps, bytes, hash, pages, crop, marks, second, version,
        title:second ? displayName({song:cutName(ps.song.trim()), artist:cutName(String(ps.artist || '').trim()), version}) : label});
    }
    return {fresh, matched:matchedIds.size, dropped, droppedMarks, setlist:data.setlist || null, target};
  }catch(err){ return bad(damaged(err) ? 'That package is damaged.' : 'That package could not be read.'); }
}

/* The version of a marked song whose chart is already here: "<version>, with marks" ("With marks" when it has none), then
   "... 2", "... 3" until no song of the same name and artist, here or among those being added, has it. Never over 200 long:
   the sender's own version is what is cut. */
function markedVersion(ps, fresh){
  const of = (song, artist, version) => ({song:String(song || ''), artist:String(artist || ''), version:String(version || ''), id:''});
  const song = cutName(ps.song.trim()), artist = cutName(String(ps.artist || '').trim()), own = String(ps.version || '').replace(/\s+/g, ' ').trim();
  const taken = [...state.songs.map(s => of(s.song || s.title, s.artist, s.version)), ...fresh.map(f => of(f.ps.song.trim(), String(f.ps.artist || '').trim(), f.version))];
  for(let n = 1; ; n++){
    const tail = (own ? ', with marks' : 'With marks') + (n > 1 ? ' ' + n : '');
    const v = own.slice(0, MAX_NAME - tail.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + tail;
    if(!taken.some(t => compareSongs(t, of(song, artist, v)) === 0)) return v;
  }
}

/* The name the imported setlist will get: its own, or "<name> (2)", "(3)" when a setlist here already has that name.
   A setlist imported from a text file (js/setlisttext.js) is named by it too. */
export function freeSetName(setlist){
  const names = new Set(state.sets.map(x => x.name)), base = setlist.name.trim() || 'Shared setlist';
  let name = base;
  for(let n = 2; names.has(name); n++) name = `${base} (${n})`;
  return name;
}

/* One question before anything is written. Resolves true for Add. */
function confirmDialog(plan){
  return new Promise(res => {
    const shown = plan.fresh.slice(0, 8).map(f => `<li>${esc(f.title)}</li>`).join('') + (plan.fresh.length > 8 ? `<li>and ${plan.fresh.length - 8} more</li>` : '');
    const lines = [plan.fresh.length ? `${plural(plan.fresh.length, 'new song')} will be added` : 'No new songs',
      plan.matched ? `${plural(plan.matched, 'song')} already in your library will stay as they are` : ''].filter(Boolean);
    const set = plan.setlist ? `<p>It also adds the setlist <b>${esc(freeSetName(plan.setlist))}</b>, as a new setlist.</p>` : '';
    const crops = plan.dropped ? `<p class="hint">${plural(plan.dropped, 'crop')} in the package could not be used and ${plan.dropped == 1 ? 'was' : 'were'} left out.</p>` : '';
    const marked = plan.fresh.filter(f => f.marks).length, second = plan.fresh.filter(f => f.second).length;
    const withMarks = marked ? `<p>${plural(marked, 'song')} ${marked == 1 ? 'comes' : 'come'} with the sender's pen marks and notes.</p>` : '';
    const seconds = second ? `<p>${second == 1 ? '1 song you already have is added as a second version, because it comes with marks. Yours stays as it is.'
      : `${second} songs you already have are added as second versions, because they come with marks. Yours stay as they are.`}</p>` : '';
    const lost = plan.droppedMarks ? `<p class="hint">${plural(plan.droppedMarks, 'mark')} in the package could not be used and ${plan.droppedMarks == 1 ? 'was' : 'were'} left out.</p>` : '';
    const m = modal(`<h2>Import share package</h2><p>${esc(lines.join('. '))}.</p>${withMarks}${seconds}${shown ? `<ul class="duplist">${shown}</ul>` : ''}${set}${crops}${lost}
      <div class="btns"><button data-x>Cancel</button><button class="pri" data-ok>Add</button></div>`);
    m.querySelector('[data-x]').onclick = () => { m.remove(); res(false); };
    m.querySelector('[data-ok]').onclick = () => { m.remove(); res(true); };
  });
}
function notice(title, text){
  const m = modal(`<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="btns"><button class="pri" data-x>OK</button></div>`);
  m.querySelector('[data-x]').onclick = () => m.remove();
}

/* Writes the plan in ONE transaction: every new song's PDF, record (fresh ids) and marks (fresh mark ids, stamped now) and the setlist (a fresh id, fresh break
   ids, a name that does not collide with a setlist already here). Resolves to {added, setName}. */
/* unique(taken): an id nobody has used (js/util.js, where New version's and a restore's copies get theirs too). */
export {unique};

async function commit(plan){
  const t = Date.now(), ops = [], ids = [];
  const taken = new Set([...state.songs.map(s => s.id), ...state.sets.map(s => s.id)]), markIds = new Set();
  for(const f of plan.fresh){
    const s = newSong({song:f.ps.song.trim(), artist:String(f.ps.artist || '').trim(), version:f.version}, f.pages, f.hash, joinColls());
    if(f.crop) s.crop = f.crop;
    s.id = unique(taken);
    ids.push(s.id);
    ops.push({store:'files', key:s.id, value:new Blob([f.bytes], {type:'application/pdf'})}, {store:'songs', key:s.id, value:s});
    for(const [pn, list] of f.marks || []) ops.push({store:'ink', key:s.id + ':' + pn, value:inkRecord(list.map(m => ({...m, id:unique(markIds), updated:t})))});
    f.bytes = f.marks = null;                       // the Blob has its own copy: do not hold every PDF twice while the write runs
  }
  let setName = null;
  if(plan.setlist){
    setName = freeSetName(plan.setlist);
    const items = plan.setlist.items.map(it => {
      if(it.type === 'break') return {type:'break', id:unique(taken), name:it.name.trim() || 'Break', ...(it.placeholder === true ? {placeholder:true} : {})};
      const g = plan.target.get(it.id);
      return {type:'song', id:g.id || ids[g.fresh]};
    });
    const id = unique(taken);
    ops.push({store:'sets', key:id, value:{id, name:setName, items, colls:joinColls(), created:t, updated:t}});
  }
  await putAll(ops); clearUndo();       // not on the Undo list (js/undo.js)
  return {added:plan.fresh.length, setName};
}

/* One import at a time, from the moment a file is picked until the screen shows the result. A second one started while the
   first is writing would read the library as it was before the first (so it would add every song again) and, once Cancel is
   tapped on the reading box, would hold two packages in memory. */
let running = false;
export const importRunning = () => running;
export async function importPackage(file){
  if(!file) return;
  if(running){ toast('An import is still running. Try again when it has finished.'); return; }
  running = true;
  try{ await runImport(file); }
  finally{ running = false; }
}

async function runImport(file){
  let stopped = false;
  const m = modal('<h2>Reading the package</h2><p class="hint" role="status">Checking every song…</p><div class="btns"><button data-x>Cancel</button></div>');
  m.querySelector('[data-x]').onclick = () => { stopped = true; m.remove(); };
  let plan;
  try{ plan = await readPackage((await packageInPdf(file)) || file, () => stopped); }       // a package may come inside a PDF (js/sharepdf.js)
  catch(err){ m.remove(); if(!stopped) notice("Can't import that package", explainError(err, 'That package could not be read. Nothing was changed.')); return; }
  if(stopped) return;
  m.remove();
  if(plan.error){ notice("Can't import that package", plan.error); return; }
  if(!plan.fresh.length && !plan.setlist){ toast(`Nothing new: ${plural(plan.matched, 'song')} ${plan.matched == 1 ? 'is' : 'are'} already in your library.`); return; }
  if(!(await confirmDialog(plan))) return;
  /* the hidden [data-x] is what Escape clicks (modal() would otherwise close the box mid-write and the screen behind would come alive) */
  const w = modal('<h2>Adding songs</h2><p class="hint" role="status">Saving the package…</p><button data-x hidden></button>');       // the screen behind stays inert until it is written
  let r;
  try{ r = await commit(plan); }
  catch(err){ w.remove(); notice('Nothing was added', explainError(err, 'Something went wrong while adding the package. Nothing was changed.')); return; }
  try{ await load(); hooks.render(); }
  catch(err){ w.remove(); toast('The package was added, but the screen did not update. Reload the app to see it.'); return; }
  w.remove();
  const parts = [r.added ? `Added ${plural(r.added, 'song')}` : '', plan.matched ? `${plan.matched} already in your library` : '', r.setName ? `the setlist ${r.setName}` : ''].filter(Boolean);
  toast(parts.join(', ') + '.');
}
