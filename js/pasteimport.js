/* Paste chords (Menu -> Import; also where shared text lands, js/sharein.js): chords and words copied from any web page
   become a clean chart PDF, added to the library like any other PDF.

   The box: the text (a Paste button reads the clipboard where the browser lets it; otherwise touch and hold, Paste; what the
   button pastes is a new song, so the key change, the capo picked and the Play as boxes start over), the
   song, artist and version, the key with - and + (transpose by semitones), the capo (None to 9) with an Easiest capo button
   (the capo whose shapes are easiest while the song sounds the same, js/chordtext.js; the key shown is the SOUNDING key),
   the text size (Fit, or a size), and a picture of the pages as they will be. On a wide, tall enough landscape window the box
   is two columns (css/app.css): the text and settings on the left, the pages on the right; else one column in the same order. A
   new window width draws the pages again at that width. In Paste chords only, a first line "Song - Artist" (chordtext
   nameFromFirstLine) fills Song and Artist while they are empty or still hold what that rule put there; the line stays in the
   text and is left off the printed chart while both fields say the same as it does.

   Cancel, Escape and back ask "Throw away this chart?" when the text is no longer what the box opened with and is not empty;
   settings and names alone never ask. While the text is like that the browser also asks before it leaves or reloads the page
   (beforeunload: the last net under the back gesture, a reload, a share arriving). A tap in the box right after the question
   closes is not a press. The box is a layer for the back gesture (js/backnav.js).

   Add makes the PDF (js/chordpdf.js) and saves it exactly as Add PDFs saves a file: the duplicate question when the same PDF is
   already in the library, then the song and its PDF in ONE putAll, in the collection shown (or the default). The PDF is never
   changed after that (it is the song's chart, marks go on top).
   Nothing is fetched from any site: the app only sees what was copied or shared to it.

   Try a capo (js/capocopy.js, from a library row's menu) opens the same box with `from` (the song
   record): the chart's own text is in the box, the heading says "Capo: <song>", the box opens at the chart's own capo (Easiest capo
   is not pressed for the person), the Version follows the capo once one is chosen, until the field is typed in, and Add keeps the result as a NEW song in the original's collections. The original
   is never touched; Cancel throws the copy away.

   A Chords panel lists the chords as they will be printed, each with a "Play as" box (Simplify chords fills them), js/chordpanel.js.
   With a `target` song (Reformat, js/reformat.js) the box holds the text read from that song's own chart: the song's name
   fields are not shown, and Save as new version makes the clean chart that song's New version (the old chart and its marks
   move to Archived, exactly as New version does) instead of adding a song.
   */
import {esc, toast, modal, hooks} from './util.js';
import {putAll, load, state, newSong, sha256, ensureHashes} from './store.js';
import {joinColls} from './collections.js';
import {explainError} from './errors.js';
import {askDuplicates, saveNewVersionBytes} from './library.js';
import {readChart, transposeRows, moveKey, speller, nameFromTitle, nameFromFirstLine, looksLikeChords, bestCapo} from './chordtext.js';
import {sync as syncHistory} from './backnav.js';
import {makeChartPdf, SIZES} from './chordpdf.js';
import {clearUndo} from './undo.js';
import {swapRows, chordsIn} from './chordswap.js';
import {panelHtml, chordPanel} from './chordpanel.js';
import {drawn as whenDrawn} from './drawguard.js';      // this file has a counter called drawn

export const MAX_TEXT = 200000, MAX_LINES = 3000, PREVIEW_PAGES = 3;
const SWAPS_CLEARED = 'The key or the capo changed, so the Play as boxes were cleared.';
const release = c => { c.width = 0; c.height = 0; };
let open = false;

const capoOptions = () => `<option value="0">None</option>${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<option value="${n}">${n}</option>`).join('')}`;
const sizeOptions = () => `<option value="0">Fit</option>${SIZES.map(s => `<option value="${s}">${s} pt</option>`).join('')}`;

/* A words line that looks like chords (a chord line with a stray word in it): it is not moved with the rest. */
const mixed = r => r.kind === 'words' && looksLikeChords(r.text);

/* The first line that named the song is the heading already: while Song and Artist still say what it says, it is not printed a
   second time (nor the blank rows that would then lead the page). Never left with nothing to print. */
function headless(rows, first, n){
  if(!first || n.song !== first.song || n.artist !== first.artist) return rows;
  const i = rows.findIndex(r => r.kind === 'words' && r.text === first.line);
  if(i < 0) return rows;
  const rest = rows.filter((r, j) => j !== i);
  while(rest.length && rest[0].kind === 'blank') rest.shift();
  return rest.length ? rest : rows;
}

/* openPaste({text, title, note, song, artist, version, colls, from, target}): text to start with, a page title to take the song
   and artist from, a note shown above the box (a shared web address). With `from` (a song record: try a capo on its chart) song,
   artist and version are the original's, colls are what Add puts the copy in. With `target` (a song record to reformat, see
   above) Save makes the chart that song's New version. Resolves when the box closes (true when a song was added or saved). */
export function openPaste({text = '', title = '', note = '', song = '', artist = '', version = '', colls = [], from = null, target = null} = {}){
  if(open){ toast('The Paste chords box is already open.'); return Promise.resolve(false); }
  open = true;
  const guess = nameFromTitle(title);
  return new Promise(res => {
    const m = modal(`<h2>${target ? 'Reformat' : from ? `Capo/Transpose: ${esc(from.title)}` : 'Paste chords'}</h2>
      ${note ? `<p class="warnline" role="note">${esc(note)}</p>` : ''}
      <p class="hint">${target ? 'Check the text, then save: this becomes the song’s chart and the current chart and its marks move to Archived.'
        : from ? 'A copy to try capos on. Your chart stays as it is. Cancel throws the copy away; Add keeps it as a new song.'
        : 'Copy the chords and words from a web page, then paste them here. Chords above the words, ChordPro and [ch] markup all work.'}</p>
      <div class="pastecols"><div class="pasteleft">
      <div class="pastetop"${from || target ? ' hidden' : ''}><button type="button" data-clip>Paste</button><span class="hint" data-cliphint>or touch and hold in the box, then tap Paste</span></div>
      <textarea class="pastetext" data-text rows="9" wrap="off" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" aria-label="Chords and words" placeholder="[Verse]&#10;G              D&#10;Today is gonna be the day"></textarea>
      <div class="pastenames"${target ? ' hidden' : ''}>
        <label class="fld"><span>Song</span><input type="text" maxlength="200" data-k="song"></label>
        <label class="fld"><span>Artist</span><input type="text" maxlength="200" data-k="artist"></label>
        <label class="fld"><span>Version</span><input type="text" maxlength="200" data-k="version" placeholder="optional"></label>
      </div>
      <div class="pasterow">
        <span class="pastekey"><span>Key</span><button type="button" data-down aria-label="Down a semitone">−</button><output data-key aria-live="polite">–</output><button type="button" data-up aria-label="Up a semitone">+</button></span>
        <label class="pastecapo"><span>Capo</span><select data-capo>${capoOptions()}</select></label>
        <button type="button" data-bestcapo>Easiest capo</button>
        <label class="pastesize"><span>Text size</span><select data-size>${sizeOptions()}</select></label>
      </div>
      <p class="hint" data-capomsg role="status"></p>
      ${panelHtml()}
      </div><div class="pasteright">
      <p class="hint" data-sum role="status"></p>
      <p class="hint warnline" role="alert" data-err hidden></p>
      <div class="pasteprev" data-prev aria-label="How the chart will look"></div>
      </div></div>
      <div class="btns"><button type="button" data-x>Cancel</button><button type="button" class="pri" data-ok>${target ? 'Save as new version' : 'Add to library'}</button></div>`);
    m.classList.add('pastebox');
    const ta = m.querySelector('[data-text]'), prev = m.querySelector('[data-prev]'), sum = m.querySelector('[data-sum]');
    const err = m.querySelector('[data-err]'), keyOut = m.querySelector('[data-key]'), sizeSel = m.querySelector('[data-size]');
    const capoSel = m.querySelector('[data-capo]'), capoMsg = m.querySelector('[data-capomsg]');
    const field = k => m.querySelector(`[data-k="${k}"]`);
    /* namedFrom, namedArtist: what a {title} or {artist} line last wrote in Song and Artist (the Paste button takes it off) */
    let steps = 0, capo = 0, readCapo = 0, chart = null, made = null, timer = 0, drawn = 0, saving = false, namedFrom = '', namedArtist = '', typedVersion = false, pickedCapo = false;
    /* the first-line name: `put` is what that rule wrote in Song and Artist (null once a person types there), `looked` the
       line it last acted on, so fields cleared by hand are not filled again */
    let put = null, looked = null, asking = false, answered = -Infinity, drawnAt = 0, resized = 0;
    ta.value = text;
    const opened = ta.value;                                     // read back, so line ends compare equal
    const unsaved = () => ta.value !== opened && !!ta.value.trim();   // text that would be lost: what Cancel and the browser ask about
    if(target){ field('song').value = target.song; field('artist').value = target.artist || ''; field('version').value = target.version || ''; }   // the chart's own heading
    else{ field('song').value = from ? song : guess.song; field('artist').value = from ? artist : guess.artist; if(from) field('version').value = version || ''; }   // a copy keeps its version until a capo is picked
    const panel = chordPanel(m.querySelector('[data-chords]'), () => later(0));
    const clip = m.querySelector('[data-clip]');
    if(!(navigator.clipboard && navigator.clipboard.readText)){ clip.hidden = true; m.querySelector('[data-cliphint]').textContent = 'Touch and hold in the box, then tap Paste.'; }

    const say = t => { err.textContent = t; err.hidden = !t; };
    /* What the text says, read again after every change; the name fields are filled from a {title} line only while empty
       (or still holding what the last {title} or the first line put there), else from a "Song - Artist" first line. */
    function read(){
      const t = ta.value;
      if(t.length > MAX_TEXT || t.split('\n').length > MAX_LINES){ chart = null; return 'That is too long for one chart. Paste one song at a time.'; }
      chart = readChart(t);
      if(chart.capo !== readCapo){ readCapo = chart.capo; capo = chart.capo; capoSel.value = String(capo); capoMsg.textContent = capoSay(); panel.reset(SWAPS_CLEARED); }   // text that says "Capo 2" starts there
      const s = field('song'), a = field('artist');
      if(target) return '';                                      // the song keeps its own name, artist and version
      const mine = (f, k) => !!put && f.value === put[k];
      if(chart.title && mine(s, 'song')){ s.value = ''; if(nameFromTitle(chart.title, false).artist && mine(a, 'artist')) a.value = ''; }   // a {title} beats the first line
      if(chart.artist && mine(a, 'artist')) a.value = '';
      if(chart.title && (!s.value.trim() || s.value === namedFrom)){ const n = nameFromTitle(chart.title, false); s.value = n.song; namedFrom = n.song; if(n.artist && !a.value.trim()) a.value = namedArtist = n.artist; }
      if(chart.artist && !a.value.trim()) a.value = namedArtist = chart.artist;
      const first = !from && !chart.title && !chart.artist ? nameFromFirstLine(t) : null;
      if(first && first.line !== looked){
        looked = first.line;
        if((!s.value.trim() && !a.value.trim()) || (mine(s, 'song') && mine(a, 'artist'))){ s.value = first.song; a.value = first.artist; put = {song:first.song, artist:first.artist}; }
      }
      return '';
    }
    /* Try a capo: once a capo is chosen (by hand or Easiest capo) the version follows it ("Capo 3", "in G, capo 3", "No capo")
       until the person types in the field. */
    const syncVersion = () => {
      if(!from || typedVersion || !pickedCapo) return;
      const was = (version || '').trim(), c = capo ? `capo ${capo}` : 'no capo';
      field('version').value = was ? `${was}, ${c}` : c[0].toUpperCase() + c.slice(1);
    };
    /* how far the written chords move to be played at the chosen capo, and the key that sounds */
    const shiftNow = () => steps + (chart ? chart.capo : 0) - capo;
    function keyText(){
      if(!chart || !chart.key) return steps ? (steps > 0 ? '+' : '−') + Math.abs(steps) : '–';
      const to = moveKey(chart.key, (chart.capo || 0) + steps);
      return steps ? `${to} (${steps > 0 ? '+' : '−'}${Math.abs(steps)})` : to;
    }
    async function build(){
      const r = read();
      keyOut.textContent = keyText();
      if(r){ say(r); made = null; clearPrev(); sum.textContent = ''; return null; }
      say('');
      if(!chart.rows.length){ made = null; clearPrev(); sum.textContent = 'Paste a song to see the chart here.'; return null; }
      const shift = shiftNow();
      const moved = transposeRows(chart.rows, shift, speller(chart.key, shift));
      panel.show(chordsIn(moved));
      syncVersion();
      /* the swaps are made on the chords as printed (after the key and the capo); a key change is printed like a section name,
         moved with the key */
      const rows = swapRows(moved, panel.map()).map(r => r.kind === 'key' ? {kind:'section', text:'Key: ' + moveKey(r.text, steps)} : r);
      const n = {song:field('song').value.trim(), artist:field('artist').value.trim(), version:field('version').value.trim()};
      const printed = from || target ? rows : headless(rows, nameFromFirstLine(ta.value), n);
      made = await makeChartPdf({...n, key:chart.key ? moveKey(chart.key, chart.capo + steps) : '', capo, rows:printed, size:+sizeSel.value});
      made.name = n;
      const chords = chart.rows.filter(x => x.kind === 'chords').length;
      const odd = shift ? chart.rows.filter(mixed).length : 0;
      sum.textContent = `${made.pages} ${made.pages == 1 ? 'page' : 'pages'}, ${made.size} pt.` + (chords ? '' : ' No chord lines found: it will be words only.')
        + (odd ? ` ${odd == 1 ? 'One line looks' : `${odd} lines look`} like chords mixed with words and ${odd == 1 ? 'was' : 'were'} not moved to the new key: check the pages below.` : '');
      return made;
    }
    /* The picture of the pages: drawn with pdf.js from the very bytes Add would save. A newer change wins over a slower draw. */
    async function draw(){
      const mine = ++drawn;
      let b; try{ b = await build(); }catch(e){ say(explainError(e, 'This text could not be made into a chart.')); return; }
      if(!b || mine !== drawn) return;
      const task = pdfjsLib.getDocument({data:b.bytes.slice(0)}), cs = [];
      try{
        const doc = await task.promise;
        drawnAt = prev.offsetWidth;                                // not clientWidth: a scrollbar of its own must not count as a new width
        const width = Math.max(200, prev.clientWidth - 2), dpr = Math.min(2, window.devicePixelRatio || 1);
        for(let p = 1; p <= Math.min(PREVIEW_PAGES, doc.numPages); p++){
          const page = await doc.getPage(p), vp0 = page.getViewport({scale:1}), vp = page.getViewport({scale:width / vp0.width * dpr});
          const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
          c.style.width = width + 'px';
          await whenDrawn(page, page.render({canvasContext:c.getContext('2d'), viewport:vp}));
          cs.push(c);
          if(mine !== drawn){ cs.forEach(release); return; }
        }
        clearPrev();
        prev.append(...cs);
        if(doc.numPages > PREVIEW_PAGES){ const more = document.createElement('p'); more.className = 'hint'; more.textContent = `The first ${PREVIEW_PAGES} of ${doc.numPages} pages are shown.`; prev.append(more); }
      }catch(e){ cs.forEach(release); /* the picture is a help only: Add still checks the PDF */ }
      finally{ task.destroy(); }
    }
    /* A tablet has little memory for pictures (js/pagecache.js keeps a budget): every canvas taken off is emptied at once. */
    const clearPrev = () => { prev.querySelectorAll('canvas').forEach(release); prev.textContent = ''; };
    const later = (ms = 350) => { clearTimeout(timer); timer = setTimeout(draw, ms); };
    /* () => later(): the event itself must not arrive as the delay, which would draw at once on every letter */
    ta.addEventListener('input', () => later());
    for(const k of ['song', 'artist', 'version']) field(k).addEventListener('input', () => later());
    for(const k of ['song', 'artist']) field(k).addEventListener('input', () => { put = null; });   // typed by hand: the first line has no more say
    /* a turned tablet or a resized window: the pages are drawn again, only when their width really changed */
    const onResize = () => { clearTimeout(resized); resized = setTimeout(() => { if(!saving && drawnAt && prev.offsetWidth !== drawnAt) draw(); }, 200); };
    addEventListener('resize', onResize);
    /* a box opened without a tap (text shared to ChartShark, a slow reading) has no history entry: the first tap or key in
       it gives it one (js/backnav.js; not Escape, which is no tap, nor the back gesture's own made-up Escape) */
    const entry = e => { if(e.isTrusted && e.key !== 'Escape') syncHistory(); };
    for(const k of ['pointerup', 'keydown', 'input']) m.addEventListener(k, entry);
    field('version').addEventListener('input', () => { typedVersion = true; });
    sizeSel.onchange = () => later(0);
    /* "Capo 3: play G shapes." (the shapes' key), or nothing at no capo */
    const capoSay = () => { const k = chart && chart.key ? moveKey(chart.key, shiftNow()) : ''; return capo ? `Capo ${capo}${k ? `: play ${k} shapes` : ''}.` : ''; };
    capoSel.onchange = () => { panel.reset(SWAPS_CLEARED); capo = +capoSel.value; pickedCapo = true; keyOut.textContent = keyText(); capoMsg.textContent = capoSay(); syncVersion(); later(0); };
    const easiest = () => {
      const r = read();
      if(r){ say(r); return; }
      if(!chart.rows.some(x => x.kind === 'chords')){ capoMsg.textContent = 'Paste a song with chords first.'; return; }
      pickedCapo = true;
      const b = bestCapo(chart.rows, chart.key, chart.capo + steps);
      panel.reset(SWAPS_CLEARED); capo = b.capo; capoSel.value = String(capo); keyOut.textContent = keyText();
      capoMsg.textContent = (capo ? capoSay() : 'No capo.') + (b.hard.length ? ` Still a harder shape: ${b.hard.join(', ')}.` : ' Every chord is an open shape.');
      syncVersion(); later(0);
    };
    m.querySelector('[data-bestcapo]').onclick = easiest;
    /* the key line changes at once; the pages follow when the taps stop */
    m.querySelector('[data-up]').onclick = () => { panel.reset(SWAPS_CLEARED); steps = Math.min(11, steps + 1); keyOut.textContent = keyText(); capoMsg.textContent = capoSay(); later(250); };
    m.querySelector('[data-down]').onclick = () => { panel.reset(SWAPS_CLEARED); steps = Math.max(-11, steps - 1); keyOut.textContent = keyText(); capoMsg.textContent = capoSay(); later(250); };
    clip.onclick = async () => {
      try{
        const t = await navigator.clipboard.readText();
        if(!t || !t.trim()){ toast('There is no text on the clipboard. Copy the chords first.'); return; }
        /* a new song: what the first line or a {title} or {artist} line put in the names goes with the old one */
        for(const [k, named] of [['song', namedFrom], ['artist', namedArtist]]) if((put && field(k).value === put[k]) || (named && field(k).value === named)) field(k).value = '';
        put = looked = null; namedFrom = namedArtist = '';
        /* and its key change and Play as boxes; the capo starts at what the new text says (read() sees a capo it has not read) */
        steps = 0; readCapo = -1; panel.reset('');
        ta.value = t; ta.scrollTop = 0; draw();
      }catch(e){ toast('The browser did not let ChartShark read the clipboard. Touch and hold in the box, then tap Paste.'); ta.focus(); }
    };
    /* Enter in the box makes a new line; Escape is Cancel (modal() presses data-x). */
    /* Leaving or reloading the page with unsaved text: the browser asks first. */
    const leaving = e => { if(unsaved()){ e.preventDefault(); e.returnValue = ''; } };
    addEventListener('beforeunload', leaving);
    const done = v => { clearTimeout(timer); clearTimeout(resized); removeEventListener('resize', onResize); removeEventListener('beforeunload', leaving); drawn++; open = false; clearPrev(); m.remove(); res(v); };
    /* The second tap of a double tap on Keep editing lands on the box, on whatever is under the finger: a pointer's click
       (detail above 0; a key's is 0) made within 400 ms of the answer is not a press. */
    m.addEventListener('click', e => { if(e.detail > 0 && e.timeStamp - answered < 400){ e.preventDefault(); e.stopPropagation(); } }, true);
    const throwAsk = () => {
      asking = true;
      const kept = [m.firstElementChild, m.querySelector('.pasteleft'), ta].map(el => [el, el.scrollTop, el.scrollLeft]);
      const q = modal(`<h2>Throw away this chart?</h2><p class="hint">The text in the box will be lost${from || target ? '; the song’s own chart stays as it is' : ''}.</p>
        <div class="btns"><button data-x>Keep editing</button><button class="pri" data-throw>Throw away</button></div>`);
      q.classList.add('throwask');
      const at = performance.now();
      q.querySelector('[data-x]').onclick = () => { asking = false; answered = performance.now(); q.remove(); for(const [el, top, left] of kept){ el.scrollTop = top; el.scrollLeft = left; } };
      /* The second tap of a double tap on Cancel lands on this question, which has just opened under the finger, and
         js/util.js's guard lets taps inside dialogs through: a press made in the first 400 ms is not an answer. The tap's own
         time counts, so one held up by a slow redraw is still the second half of a double tap. */
      q.querySelector('[data-throw]').onclick = e => { if(e.timeStamp - at < 400) return; q.remove(); done(false); };
    };
    m.querySelector('[data-x]').onclick = () => {
      if(saving || asking) return;
      if(unsaved()) throwAsk(); else done(false);
    };
    m.querySelector('[data-ok]').onclick = async () => {
      if(saving) return;
      saving = true;                                             // from the first tap: a second tap or Cancel meanwhile does nothing
      clearTimeout(timer);
      let ok = false;
      try{
        drawn++;
        const b = await build();
        if(!b){ if(!err.textContent) say('Paste the chords and words first.'); ta.focus(); return; }
        if(!b.name.song){ say('Type the song’s name.'); field('song').focus(); return; }
        ok = target ? await saveNewVersionBytes(target, b.bytes, b.pages) : await addChart(b, from ? {colls, from} : null);
      }catch(e){ say(explainError(e, 'This text could not be made into a chart.')); }
      finally{ saving = false; }
      if(!ok){ draw(); return; }
      done(true);
      /* the new song's row, AFTER the box has closed: closing gives focus back to the menu button at the top of the page,
         which would scroll there again (and js/backnav.js keeps the step back from restoring the old place) */
      const row = target ? null : document.querySelector(`#libList [data-open="${CSS.escape(ok)}"]`); if(row) row.scrollIntoView({block:'center'});
    };
    if(text) draw(); else{ sum.textContent = 'Paste a song to see the chart here.'; ta.focus(); }
  });
}
/* Saved like Add PDFs saves a file: the duplicate question, then the song and its PDF in one putAll. Gives the new song's id,
   or false when nothing was saved. */
async function addChart({bytes, pages, name}, copyOf = null){
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const hash = await sha256(buf);
  await ensureHashes().catch(() => {});
  const same = state.songs.find(s => !s.deleted && s.hash === hash);
  if(same && !(await askDuplicates([same.title]))) return false;
  const s = newSong(name, pages, hash, copyOf ? copyOf.colls : joinColls());
  try{ await putAll([{store:'files', key:s.id, value:new Blob([buf], {type:'application/pdf'})}, {store:'songs', key:s.id, value:s}]); clearUndo(); }
  catch(e){ toast(explainError(e)); return false; }
  /* the song is saved: a failed redraw must not send the person back to Add (that would make a second copy) */
  try{ await load(); hooks.render(); }catch(e){ toast(`Added ${s.title}. Reload the page to see it.`); return s.id; }
  toast(`Added ${s.title}.` + (copyOf ? ' Your chart is unchanged.' : ''));
  return s.id;
}
