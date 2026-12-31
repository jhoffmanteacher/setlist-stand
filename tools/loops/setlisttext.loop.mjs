/*
 * Text setlist loops: Menu -> Import -> Setlist from a file (text files and setlist PDFs).
 *
 * What is closed here: text files are written in Node, each with a setlist written down BY HAND beside it (song titles
 * and break names, in order: an independent expectation, not computed by the app's matcher). They go in through the real
 * screen (file chooser, review box, the choices tapped, Add), and the setlist is read back from IndexedDB and compared
 * item by item. Every import must be ONE write transaction (only the `sets` store, one put), and every other store
 * (songs, files, ink, colls) must be exactly as it was. Hostile files (too big, too many lines, binary, a script line,
 * a 100,000-character line, HTML in the file name) are refused or shown as text, and change nothing. The setlist made
 * survives a reload and a backup -> wipe -> restore.
 *
 * Setlist PDFs (2026-12-12): typed PDFs are drawn in Node with pdf-lib in the layout of Jonathan's real setlist (a title with
 * the date, SET 1 / SET 2 / SET 3 side by side, tempo notes in brackets in a smaller size, pieces of one name drawn apart, an
 * Alternates block and a Legend under the sets), with the expected setlist written by hand beside them; the gig date read
 * from the title (or the file name) is saved only while its box is ticked. A PDF with no text (a scan) is refused.
 */
import {PDFDocument, PDFLib, assert, sleep, snapshot, diff, idbAll, backupNow, wipe, restoreZip, openImport, openAppMenu} from './harness.mjs';
import {songAct, songActIn, songDelete, answerDelete} from './songrow.mjs';

/* Wraps IDBDatabase.prototype.transaction before the app starts (the same probe as the share import loop). */
const TX_PROBE = () => {
  window.__tx = [];
  const tx = IDBDatabase.prototype.transaction, put = IDBObjectStore.prototype.put, recs = new WeakMap();
  IDBDatabase.prototype.transaction = function(names, mode, ...rest){
    const t = tx.call(this, names, mode, ...rest);
    const rec = {stores: (typeof names === 'string' ? [names] : Array.from(names)).sort(), mode: mode || 'readonly', puts: 0};
    window.__tx.push(rec); recs.set(t, rec);
    return t;
  };
  IDBObjectStore.prototype.put = function(...a){ const r = recs.get(this.transaction); if(r) r.puts++; return put.apply(this, a); };
};

/* The library, by file name (title first: "Song (version) - Artist.pdf"). */
const LIB = ['Café del Mar - Energy 52', 'Don’t Stop Believin’ - Journey', 'War Pigs - Black Sabbath', 'War Pigs (in G) - Black Sabbath',
  'Hallelujah - Leonard Cohen', 'Hallelujah - Jeff Buckley', 'Old Song - Someone', 'Yesterday - The Beatles', '99 Luftballons - Nena',
  '1999 - Prince', 'Superstition - Stevie Wonder',
  'Brick Road (Part 1) - Builders', 'Night Train (Part 1) - Rails', 'Night Train (Part 2) - Rails'];
const COPY = 'Yesterday (for duo) - The Beatles';          // made with Copy song
const ARCHIVED = 'Old Song - Someone';

async function pdfFor(title){
  const d = await PDFDocument.create(); const p = d.addPage([300, 300]);
  p.drawText(title.replace(/[^\x20-\x7e]/g, '?'), {x: 20, y: 150, size: 10});
  return Buffer.from(await d.save());
}
/* A typed setlist PDF. texts: [x, y (from the TOP), text, size?]; a text given as an array is drawn piece by piece, each
   piece starting where the one before ended (as Word writes "Miracles (116," + "faster solo" + ")"). */
async function setlistPdf(texts, {w = 968, h = 888, more = []} = {}){      // more: the texts of further pages
  const d = await PDFDocument.create(), font = await d.embedFont(PDFLib.StandardFonts.Helvetica);
  for(const page of [texts, ...more]){
    const p = d.addPage([w, h]);
    for(const [x, y, t, size = 15] of page){
      let cx = x;
      for(const one of Array.isArray(t) ? t : [t]){
        const [piece, ps] = typeof one === 'string' ? [one, size] : one; p.drawText(piece, {x: cx, y: h - y, size: ps, font}); cx += font.widthOfTextAtSize(piece, ps);
      }
    }
  }
  return Buffer.from(await d.save());
}
async function waitFor(fn, what, ms = 10000){
  const t0 = Date.now();
  for(;;){ const v = await fn(); if(v) return v; if(Date.now() - t0 > ms) throw new Error(typeof what === 'function' ? await what() : what); await sleep(80); }
}
const liveSets = async page => Object.values(await idbAll(page, 'sets')).filter(s => !s.deleted);
const songsByTitle = async page => new Map(Object.values(await idbAll(page, 'songs')).filter(s => !s.deleted).map(s => [s.title, s]));
const writes = page => page.evaluate(() => window.__tx.filter(t => t.mode === 'readwrite'));
const enc = s => Buffer.from(s, 'utf8');

async function buildLibrary(page){
  await page.click('#tLib');
  await page.setInputFiles('#file', await Promise.all(LIB.map(async t => ({name: t + '.pdf', mimeType: 'application/pdf', buffer: await pdfFor(t)}))));
  await page.waitForFunction(n => document.querySelectorAll('#libList [data-open]').length === n, LIB.length, {timeout: 20000});
  const by = await songsByTitle(page);
  for(const t of LIB) assert(by.has(t), `the fixture "${t}" did not get that title: ` + [...by.keys()].join(' | '));
  /* Copy song (the real menu item) and Archive */
  await songAct(page, 'copy', by.get('Yesterday - The Beatles').id);
  await page.locator('.modal input[type=text]').fill('for duo');
  await page.click('.modal [data-ok]');
  await waitFor(async () => (await songsByTitle(page)).has(COPY), 'Copy song did not make the copy');
  await songAct(page, 'archive', by.get(ARCHIVED).id);
  await waitFor(async () => (await songsByTitle(page)).get(ARCHIVED).archived, 'the song was not archived');
}

/* Imports one file through the screen. opts.choices: {line text: option text | 'Leave this line out'}; opts.cancel: 'button' |
   'escape'; opts.button: pick the file through the button's file chooser. Returns {set (the new setlist or null), box (the
   review box's text), counts, rows, html}. */
async function importText(page, name, data, opts = {}){
  await page.click('#tSets');
  if(await page.locator('#view [data-allsets]').count()) await page.click('#view [data-allsets]');
  if(opts.fromLibrary) await page.click('#tLib');
  await page.evaluate(() => { window.__tx.length = 0; document.querySelector('#toast').textContent = ''; });
  const before = new Set((await liveSets(page)).map(s => s.id));
  const file = {name, mimeType: opts.type || 'text/plain', buffer: Buffer.isBuffer(data) ? data : enc(data)};
  if(opts.button){
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), openImport(page, 'setlist')]);
    await fc.setFiles(file);
  } else await page.setInputFiles('#setTextFile', file);
  await page.waitForFunction(() => { const h = document.querySelector('.modal h2'); return h && h.textContent !== 'Reading the PDF'; }, null, {timeout: 10000});   // a PDF is read first
  const title = await page.locator('.modal h2').first().textContent();
  if(title !== 'Import setlist'){
    const text = await page.locator('.modal').textContent();
    await page.click('.modal [data-x]');
    return {refused: text, set: null};
  }
  const box = page.locator('.modal.textimport');
  const res = {box: await box.textContent(), html: await box.innerHTML(), counts: await box.locator('[data-counts]').textContent(),
    rows: await box.locator('li.tl').evaluateAll(ls => ls.map(l => ({cls: l.className, in: l.querySelector('.tl-in').textContent, out: l.querySelector('.tl-out')?.textContent || ''})))};
  if(opts.cancel === 'escape'){ await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.modal')); res.set = null; return res; }
  if(opts.cancel){ await box.locator('[data-x]').click(); await page.waitForFunction(() => !document.querySelector('.modal')); res.set = null; return res; }
  res.gigLabel = await box.locator('label:has([data-gig])').count() ? await box.locator('label:has([data-gig])').textContent() : null;
  if(opts.untickGig) await box.locator('[data-gig]').uncheck();
  const choose = Object.entries(opts.choices || {});
  if(choose.length) assert(await box.locator('[data-ok]').isDisabled(), 'Add works before the choices are made');
  for(const [line, option] of choose){
    const li = box.locator('li.tl.choose').filter({has: page.locator('.tl-in', {hasText: line})}).first();
    await li.locator('label', {hasText: option}).first().locator('input').check();
  }
  await box.locator('[data-ok]').click();
  await page.waitForFunction(() => /^Added the setlist|No songs were chosen/.test(document.querySelector('#toast').textContent) || document.querySelector('.modal h2')?.textContent === 'Nothing was added', null, {timeout: 10000});
  res.toast = await page.locator('#toast').textContent();
  const made = (await liveSets(page)).filter(s => !before.has(s.id));
  assert(made.length <= 1, 'more than one setlist was made');
  res.set = made[0] || null;
  res.writes = await writes(page);
  return res;
}

/* An expected setlist written by hand: ['S', title] | ['B', break name] | ['P', placeholder name]. Compared item by item; break ids
   must be new and plain. A placeholder is a break marked placeholder:true and nothing else (never a song). */
function sameItems(set, want, by, what){
  for(const it of set.items) if('placeholder' in it) assert(it.type === 'break' && it.placeholder === true, `${what}: a placeholder mark on ${JSON.stringify(it)}`);
  const got = set.items.map(it => it.type === 'break' ? [it.placeholder ? 'P' : 'B', it.name] : ['S', [...by.values()].find(s => s.id === it.id)?.title || '?' + it.id]);
  const bad = [];
  for(let i = 0; i < Math.max(got.length, want.length); i++) if(JSON.stringify(got[i]) !== JSON.stringify(want[i])) bad.push(`#${i + 1}: got ${JSON.stringify(got[i])}, want ${JSON.stringify(want[i])}`);
  assert(!bad.length, `${what}: ${bad.slice(0, 5).join('; ')}`);
  for(const it of set.items) if(it.type === 'break') assert(/^[a-z0-9]+$/i.test(it.id), `${what}: a break id is not a plain id: ${it.id}`);
  return got.length;
}
const oneWrite = (r, what) => assert(r.writes.length === 1 && r.writes[0].stores.join() === 'sets' && r.writes[0].puts === 1,
  `${what}: the import must be ONE write transaction over sets with one put: ` + JSON.stringify(r.writes));
const others = s => ({songs: s.songs, files: s.files, ink: s.ink, colls: s.colls});

const CASES = [
  {name: 'numbers and bullets, case, accents, quotes.txt', want: [['S', 'Café del Mar - Energy 52'], ['S', 'Don’t Stop Believin’ - Journey'], ['S', 'Superstition - Stevie Wonder'], ['S', '99 Luftballons - Nena'], ['S', '1999 - Prince'], ['P', 'old song'], ['S', '99 Luftballons - Nena'], ['P', '12 Superstition'], ['S', 'Superstition - Stevie Wonder'], ['S', '99 Luftballons - Nena']],
    text: '1. cafe DEL mar\n2) Don\'t Stop Believin\' - Journey\n- superstition\n* 99 Luftballons\n• 1999\n(6) old  song\n99 Luftballons\n12 Superstition\nThe Superstition\nan 99 Luftballons - Nena\n'},
  {name: 'Song - Artist and choices.txt', want: [['S', 'War Pigs - Black Sabbath'], ['S', 'War Pigs (in G) - Black Sabbath'], ['S', 'Hallelujah - Jeff Buckley'], ['S', 'Hallelujah - Leonard Cohen'], ['S', 'Yesterday - The Beatles'], ['S', 'War Pigs (in G) - Black Sabbath'], ['P', 'Nothing Like This']],
    text: 'War Pigs - Black Sabbath\nWar Pigs (in G) - Black Sabbath\nHallelujah\nhallelujah - leonard cohen\nYesterday\nYesterday – The Beatles\nWar Pigs\nNothing Like This\n',
    choices: {'Hallelujah': 'Hallelujah - Jeff Buckley', 'Yesterday': 'Leave this line out', 'War Pigs': 'War Pigs (in G) - Black Sabbath'}, counts: '4 songs found, 3 to choose, 1 not in your Library (a placeholder)', left: 1},
  {name: 'breaks, CRLF.txt', want: [['S', 'Superstition - Stevie Wonder'], ['B', 'Break'], ['B', 'Break'], ['B', 'Set break 2'], ['B', 'Intermission'], ['P', 'Break My Stride'], ['B', 'Break'], ['S', 'Café del Mar - Energy 52']],
    text: 'Superstition\r\n---\r\nBreak\r\n[Set break 2]\r\n== Intermission ==\r\nBreak My Stride\r\n***\r\nCafé del Mar\r\n# a comment\r\n\r\n', counts: '2 songs found, 5 breaks, 1 not in your Library (a placeholder)'},
  {name: 'nothing found yet.txt', want: [['P', 'Nothing'], ['B', 'Break'], ['P', 'Also nothing']], text: '1. Nothing\n---\n2. Also nothing\n',
    counts: '0 songs found, 1 break, 2 not in your Library (placeholders)', nothingNote: true},
  /* a number with only a space after it is part of a placeholder's name; "1." and "2)" are numbering */
  {name: 'a number in the name.txt', want: [['P', '7 Nation Army'], ['P', 'Fifty Ways'], ['P', 'Ninety Nine'], ['S', '1999 - Prince']],
    text: '7 Nation Army\n1. Fifty Ways\n2) Ninety Nine\n3 1999\n', nothingNote: false},
  {name: 'CR and mixed line ends.txt', want: [['S', 'Superstition - Stevie Wonder'], ['S', 'Café del Mar - Energy 52'], ['S', 'War Pigs - Black Sabbath'], ['S', '1999 - Prince']],
    text: 'Superstition\rCafé del Mar\nWar Pigs - Black Sabbath\r\n1999'},
  {name: 'byte-order mark.txt', want: [['S', 'Superstition - Stevie Wonder'], ['S', 'Café del Mar - Energy 52']],
    data: Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), enc('Superstition\nCafé del Mar\n')])},
  {name: 'utf-16 le.txt', want: [['S', 'Café del Mar - Energy 52'], ['S', 'Don’t Stop Believin’ - Journey']],
    data: Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('Café del Mar\r\nDon’t Stop Believin’ - Journey\r\n', 'utf16le')])},
  {name: 'utf-16 be.txt', want: [['S', 'Superstition - Stevie Wonder'], ['S', 'Café del Mar - Energy 52']],
    data: (() => { const le = Buffer.from('Superstition\nCafé del Mar', 'utf16le'), be = Buffer.alloc(le.length); for(let i = 0; i < le.length; i += 2){ be[i] = le[i + 1]; be[i + 1] = le[i]; } return Buffer.concat([Buffer.from([0xFE, 0xFF]), be]); })()},
  {name: 'windows-1252.txt', want: [['S', 'Café del Mar - Energy 52'], ['S', 'Don’t Stop Believin’ - Journey']],
    data: Buffer.from([...Buffer.from('Caf', 'latin1'), 0xE9, ...Buffer.from(' del Mar\r\nDon', 'latin1'), 0x92, ...Buffer.from('t Stop Believin', 'latin1'), 0x92, ...Buffer.from(' - Journey\r\n', 'latin1')])},
  {name: 'a script line.txt', want: [['P', '<img src=x onerror="window.__xss=1">'], ['S', 'Superstition - Stevie Wonder'], ['P', '<script>window.__xss=2</script>']], script: true,
    text: '<img src=x onerror="window.__xss=1">\nSuperstition\n<script>window.__xss=2</script>\n'},
  {name: 'a long line.txt', want: [['S', 'Superstition - Stevie Wonder']], long: true, left: 1,
    text: 'a'.repeat(100000) + '\nSuperstition\n'},
  {name: 'exactly 1 MB.txt', want: [['S', 'Superstition - Stevie Wonder']],
    data: (() => { const head = enc('Superstition\n# '); return Buffer.concat([head, Buffer.alloc(1024 * 1024 - head.length, 0x61)]); })()},
  {name: 'Gig 12-18-26.txt', want: [['S', '1999 - Prince']], text: '1999\n', gig: '2026-12-18', gigLabel: /December 18, 2026/},
  {name: 'Unticked 12-18-26.txt', want: [['S', '1999 - Prince']], text: '1999\n', untickGig: true, gigLabel: /December 18, 2026/},
  /* Jonathan's layout: three sets side by side, drawn in a jumbled order (as his PDF stores them), tempo notes, a smaller note,
     a curly apostrophe drawn as its own piece, an archived-only song, a version in brackets kept, alternates and a legend */
  {name: 'Set List - Fake Club 3-7-27.pdf', type: 'application/pdf', setName: 'Fake Club - 3-7-27', gig: '2027-03-07', gigLabel: /March 7, 2027/,
    want: [['S', 'Superstition - Stevie Wonder'], ['S', 'Café del Mar - Energy 52'], ['S', 'Hallelujah - Jeff Buckley'], ['B', 'Set break'],
      ['S', 'Don’t Stop Believin’ - Journey'], ['S', 'War Pigs (in G) - Black Sabbath'], ['P', 'Mango Jam'], ['S', '99 Luftballons - Nena'], ['B', 'Set break'],
      ['S', '1999 - Prince'], ['S', 'Yesterday (for duo) - The Beatles'], ['P', 'Old Song']],
    pdf: () => setlistPdf([
      [400, 58, 'Fake Club - 3-7-27', 18],
      [140, 96, 'SET 1', 18], [460, 92, 'SET 2', 18], [770, 92, 'SET 3', 18],
      [700, 200, 'Yesterday (for duo) - The Beatles'],
      [110, 150, 'Superstition (102)'], [380, 150, ['Don', '’', 't Stop Believin’ - Journey (185)'], 13],
      [90, 250, 'Hallelujah - Jeff Buckley (6/8 160)'], [720, 150, '1999 (88)'],
      [400, 200, 'War Pigs (in G) - Black Sabbath'], [100, 200, [['Café del Mar (116,', 15], [' faster solo', 10], [')', 15]]],
      [420, 250, 'Mango Jam (2/4 121)'], [430, 300, '99 Luftballons'], [740, 250, 'Old Song (95)'],
      [230, 745, 'Alternates', 18], [220, 790, 'Seoul Kitchen'], [655, 747, 'Legend', 14], [545, 775, '= DH Tune', 14], [550, 803, '= Cover, CS lead voc', 14],
    ])},
  /* no SET headings: one column, read top to bottom */
  {name: 'one column.pdf', type: 'application/pdf', want: [['S', 'Superstition - Stevie Wonder'], ['S', '1999 - Prince'], ['B', 'Break']],
    pdf: () => setlistPdf([[60, 160, '1999 (120)'], [60, 120, 'Superstition'], [60, 200, '---']], {w: 400, h: 400})},
  /* sets in a grid (SET 1 | SET 2 above SET 3 | ENCORE) play in their numbered order; a tempo note set apart from its name is never a song */
  {name: 'grid.pdf', type: 'application/pdf', want: [['S', 'Superstition - Stevie Wonder'], ['B', 'Set break'], ['S', '1999 - Prince'], ['B', 'Set break'],
      ['S', 'Café del Mar - Energy 52'], ['B', 'Set break'], ['S', '99 Luftballons - Nena']],
    pdf: () => setlistPdf([[60, 60, 'SET 1'], [300, 60, 'SET 2'], [60, 90, 'Superstition'], [300, 90, '1999'], [370, 90, '(120)'],
      [60, 250, 'SET 3'], [300, 250, 'ENCORE'], [60, 280, 'Café del Mar'], [300, 280, '99 Luftballons']], {w: 500, h: 400})},
  /* two pages: the title printed again on page 2 and the page numbers are not songs */
  {name: 'two pages.pdf', type: 'application/pdf', setName: 'Two Pages Club 5-1-27', gig: '2027-05-01', gigLabel: /May 1, 2027/,
    want: [['S', 'Superstition - Stevie Wonder'], ['S', 'Café del Mar - Energy 52'], ['S', '1999 - Prince']],
    pdf: () => setlistPdf([[60, 30, 'Two Pages Club 5-1-27', 18], [60, 70, 'SET 1'], [60, 100, 'Superstition'], [60, 130, 'Café del Mar'], [200, 380, 'Page 1 of 2', 10]],
      {w: 500, h: 400, more: [[[60, 30, 'Two Pages Club 5-1-27', 18], [60, 100, '1999'], [240, 380, '2', 10]]]})},
  /* a leading The on the artist side of "Song - Artist" does not matter, as on the song side */
  {name: 'The on the artist side.txt', want: [['S', 'War Pigs - Black Sabbath']], text: 'War Pigs - The Black Sabbath\n',
    choices: {'War Pigs - The Black Sabbath': 'War Pigs - Black Sabbath'}, counts: '0 songs found, 1 to choose'},
  /* a bracket that says WHICH song stays (2026-12-21): Part 2 is never taken for Part 1; tempo notes still go */
  {name: 'Which part.pdf', type: 'application/pdf', setName: 'Parts Night',
    want: [['P', 'Brick Road (Part 2)'], ['S', 'Night Train (Part 2) - Rails'], ['S', 'Night Train (Part 1) - Rails'], ['S', 'Superstition - Stevie Wonder'], ['S', 'Superstition - Stevie Wonder']],
    pdf: () => setlistPdf([[60, 30, 'Parts Night', 18], [60, 70, 'SET 1'], [60, 100, 'Brick Road (Part 2)'], [60, 130, 'Night Train (Part 2)'],
      [60, 160, 'Night Train (Part 1) (116)'], [60, 190, 'Superstition (92 bpm)'], [60, 220, 'Superstition (no capo, 120)']], {w: 400, h: 400})},
  {name: '<b onmouseover=x>Html</b> name.txt', want: [['S', '1999 - Prince']], setName: '<b onmouseover=x>Html</b> name', text: '1999\n'},
];
const REFUSED = [
  {what: 'an empty file', name: 'empty.txt', data: Buffer.alloc(0), re: /has no song names in it\. Nothing was changed/},
  {what: 'a file of comments and blank lines', name: 'blank.txt', text: '# just a comment\n\n   \n', re: /has no song names in it/},
  {what: 'only breaks', name: 'only breaks.txt', text: '---\nBreak\nSet break 2\n', re: /only breaks in it, no song names\. Nothing was changed/},
  {what: '501 lines', name: '501.txt', text: 'Superstition\n'.repeat(501), re: /more than 500 lines/},
  {what: '1 MB and one byte', name: 'big.txt', data: Buffer.concat([enc('Superstition\n'), Buffer.alloc(1024 * 1024 - 12, 0x61)]), re: /too big for a setlist/},
  {what: 'a binary file named .txt', name: 'binary.txt', data: Buffer.from(Array.from({length: 4000}, (_, i) => (i * 37 + 11) % 256)), re: /not a plain text file/},
  {what: 'a broken PDF', name: 'chart.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4\n1 0 obj\n'), re: /PDF could not be opened/},
  {what: 'a PDF with no text (a scan)', name: 'scan.pdf', type: 'application/pdf', pdf: async () => { const d = await PDFDocument.create(); d.addPage([300, 300]).drawRectangle({x: 20, y: 20, width: 200, height: 100}); return Buffer.from(await d.save()); }, re: /no typed song names in it \(it may be a scan or a photo\)/},
  {what: 'a PDF named .txt with no text', name: 'scan.txt', pdf: async () => { const d = await PDFDocument.create(); d.addPage([300, 300]); return Buffer.from(await d.save()); }, re: /no typed song names/},
  {what: 'a text file named .pdf', name: 'list.pdf', type: 'application/pdf', text: 'Superstition\n', re: /PDF could not be opened/},
  {what: 'a picture', name: 'photo.png', type: 'image/png', data: Buffer.from([0x89, 0x50, 0x4E, 0x47, 0, 0, 0, 0]), re: /not a text file or a PDF/},
];

async function mainLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await page.addInitScript(TX_PROBE);
    await s.goto();
    await buildLibrary(page);
    /* a default collection: a text setlist joins it, as every new setlist does (joinColls) */
    await page.evaluate(async () => { const st = await import('./js/store.js'), t = Date.now(); await st.putAll([{store: 'colls', key: 'bandA', value: {id: 'bandA', name: 'Band A', created: t, updated: t}}]); localStorage.setItem('ss-default-coll', 'bandA'); });
    await page.reload(); await page.waitForFunction(() => document.querySelector('#tLib') && /Band A/.test(document.querySelector('#view')?.textContent || ''));   // the Library now shows Band A (empty): the import still matches every song
    const by = await songsByTitle(page);
    const start = await snapshot(page);
    let n = 0, items = 0;
    const made = [];

    /* Menu -> Import -> Setlist from a file opens a chooser for text files; the old button on the Setlists list is gone */
    await page.click('#tSets');
    assert(await page.locator('#view [data-importtext]').count() === 0, 'the Setlists list still has its Import from a file button');
    await openAppMenu(page, 'import');
    const btn = page.locator('.modal.menubox:not(.side) [data-item="setlist"]');
    assert(await btn.locator('b').textContent() === 'Setlist from a file' && await btn.locator('span').textContent() === 'Make a setlist from a text file or PDF list', 'the Import box item reads ' + await btn.textContent());
    const bb = await btn.boundingBox(); assert(bb.height >= 44, 'the item is smaller than a touch target: ' + bb.height);
    await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.modal'));
    assert(await page.getAttribute('#setTextFile', 'accept') === '.txt,text/plain,.pdf,application/pdf', 'the chooser does not ask for text files and PDFs');

    for(const [i, c] of CASES.entries()){
      const before = await snapshot(page);
      const r = await importText(page, c.name, c.pdf ? await c.pdf() : c.data || c.text, {choices: c.choices, button: i === 0, fromLibrary: i === 0, type: c.type, untickGig: c.untickGig});
      assert(!r.refused, `${c.name}: refused: ${r.refused}`);
      assert(r.set, `${c.name}: no setlist was made (toast: ${r.toast})`);
      oneWrite(r, c.name);
      items += sameItems(r.set, c.want, by, c.name); n++;
      const after = await snapshot(page);
      const d = diff(others(before), others(after));
      assert(!d.length, `${c.name}: songs, files, ink or collections changed: ` + d.join('; '));
      assert(Object.keys(after.sets).length === Object.keys(before.sets).length + 1, `${c.name}: other setlists changed`);
      for(const id of Object.keys(before.sets)) assert(!diff(before.sets[id], after.sets[id]).length, `${c.name}: setlist ${id} changed`);
      const want = c.setName || c.name.replace(/\.(txt|pdf)$/, '');
      assert(r.set.name === want, `${c.name}: the setlist is named "${r.set.name}", not "${want}"`);
      assert(c.gigLabel ? c.gigLabel.test(r.gigLabel || '') : r.gigLabel === null, `${c.name}: the gig date line says ${JSON.stringify(r.gigLabel)}`);
      assert((c.gig ? r.set.gig === c.gig : !('gig' in r.set)) && JSON.stringify(r.set.colls) === '["bandA"]' && r.set.created === r.set.updated, `${c.name}: gig, colls or dates: ` + JSON.stringify({gig: r.set.gig, colls: r.set.colls, c: r.set.created, u: r.set.updated}));
      const note = /None of these songs are in your Library yet/.test(r.box);
      assert(note === !!c.nothingNote, `${c.name}: the "none of these songs" note is ${note ? 'shown' : 'missing'}`);
      if(c.counts) assert(r.counts === c.counts + '.', `${c.name}: the counts say "${r.counts}", want "${c.counts}."`);
      if(c.left) assert(new RegExp(`${c.left} lines? left out`).test(r.toast), `${c.name}: toast "${r.toast}"`);
      const nph = c.want.filter(w => w[0] === 'P').length;
      assert(nph ? new RegExp(`${nph} placeholders?`).test(r.toast) : !/placeholder/.test(r.toast), `${c.name}: the toast does not count the placeholders: "${r.toast}"`);
      assert(await page.evaluate(() => document.querySelector('#view h2')?.textContent) === r.set.name, `${c.name}: the new setlist did not open`);
      assert(await page.getAttribute('#tSets', 'aria-selected') === 'true' && await page.getAttribute('#tLib', 'aria-selected') === 'false', `${c.name}: the Setlists tab is not the one selected${i === 0 ? ' after an import started from the Library' : ''}`);
      if(c.script){
        assert(await page.evaluate(() => window.__xss) === undefined, 'a line from the file ran as a script');
        assert(r.rows[0].in === '<img src=x onerror="window.__xss=1">' && !/<img|<script/i.test(r.html.replace(/&lt;/g, '')), 'a line from the file was put in the page as HTML: ' + r.rows[0].in);
        assert(r.rows[0].cls.includes('ph'), 'the script line was not a placeholder');
      }
      if(c.long) assert(r.rows[0].cls.includes('none') && r.rows[0].in.length < 100, 'the long line was not shortened and marked no match: ' + r.rows[0].in.length);
      if(i === 0){
        assert(/placeholder/.test(r.rows.find(x => /old/i.test(x.in)).out), 'the archived song was used instead of a placeholder');
        assert(r.rows.filter(x => !x.cls.includes('ok')).length === 2, 'case 1 rows: ' + JSON.stringify(r.rows.map(x => x.cls)));
      }
      if(c.name.startsWith('Song - Artist')){
        const ch = r.box;
        for(const t of ['Hallelujah - Leonard Cohen', 'Hallelujah - Jeff Buckley', 'Yesterday - The Beatles', COPY, 'Leave this line out']) assert(ch.includes(t), `the choice list lacks "${t}"`);
      }
      made.push(r.set.id);
    }

    /* the same file name twice: the "(2)" rule, the first setlist untouched */
    const first = (await liveSets(page)).find(x => x.name === 'breaks, CRLF');
    const r2 = await importText(page, 'breaks, CRLF.txt', 'Superstition\n');
    assert(r2.set && r2.set.name === 'breaks, CRLF (2)', 'a second import with the same name: ' + r2.set?.name);
    oneWrite(r2, 'second import');
    assert(!diff(first, (await liveSets(page)).find(x => x.id === first.id)).length, 'the first setlist changed when the second came in');
    made.push(r2.set.id); n++; items += 1;

    /* Cancel and Escape write nothing */
    for(const how of ['button', 'escape']){
      const before = await snapshot(page);
      await page.evaluate(() => { window.__tx.length = 0; });
      const r = await importText(page, 'cancel me.txt', 'Superstition\nCafé del Mar\n', {cancel: how});
      assert(!r.set, `${how}: a setlist was made`);
      assert(!(await writes(page)).length, `${how}: something was written: ` + JSON.stringify(await writes(page)));
      assert(!diff(before, await snapshot(page)).length, `${how}: the library changed`);
    }
    /* refusals: one plain sentence, nothing written */
    for(const c of REFUSED){
      const before = await snapshot(page);
      await page.evaluate(() => { window.__tx.length = 0; });
      const r = await importText(page, c.name, c.pdf ? await c.pdf() : c.data || c.text, {type: c.type});
      assert(r.refused && c.re.test(r.refused), `${c.what}: not refused as expected: ` + (r.refused || 'a review box opened'));
      assert(!(await writes(page)).length && !diff(before, await snapshot(page)).length, `${c.what}: something was written`);
    }

    /* everything else exactly as it started; the setlists survive a reload and a backup round trip */
    const end = await snapshot(page);
    const d = diff(others(start), others(end));
    assert(!d.length, 'songs, files, ink or collections changed over the run: ' + d.join('; '));
    await page.reload(); await page.waitForSelector('#libList, #view');
    const afterReload = await idbAll(page, 'sets');
    assert(!diff(end.sets, afterReload).length, 'the setlists changed over a reload');
    const {file} = await backupNow(page);
    await wipe(page);
    await s.goto();
    await restoreZip(page, file);
    const restored = await idbAll(page, 'sets');
    for(const id of made) assert(!diff(end.sets[id], restored[id]).length, `setlist ${end.sets[id].name} changed over backup, wipe and restore: ` + diff(end.sets[id], restored[id]).join('; '));
    if(ctx.opts.verbose) console.log(`  ${n} of ${n} text setlists matched (${items} items), each one write; ${REFUSED.length} of ${REFUSED.length} refusals and 2 cancels wrote nothing`);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* Pages, capo notes, "#" and numbers: made-up songs, each setlist written down by hand. */
const MORE_LIB = ['Wonderwall - Testers', 'Wonderwall (Capo 2) - Testers', 'Pam - Testers', 'Superstition - Stevie Wonder', 'Valerie - Testers', '#9 Dream - Testers',
  'Love - Testers', 'Years - Testers', '7 Years - Testers', 'Days - Testers'];
const paged = (name, setName, pages, want) => ({name, type: 'application/pdf', setName, want, pdf: () => setlistPdf(pages[0], {w: 700, h: 500, more: pages.slice(1)})});
const col = (x, y, ...names) => names.map((n, i) => [x, y + 30 * i, n]);
const P = (...names) => names.map(n => ['P', n]), SB = ['B', 'Set break'];
const MORE = [
  /* three sets side by side that run on to page 2: each goes on in its own column */
  paged('side by side.pdf', 'Side Night', [
    [[280, 30, 'Side Night', 18], [60, 70, 'SET 1'], [300, 70, 'SET 2'], [520, 70, 'SET 3'], ...col(60, 110, 'Ant', 'Bee'), ...col(300, 110, 'Cat', 'Dog'), ...col(520, 110, 'Eel', 'Fox')],
    [[280, 30, 'Side Night', 18], ...col(520, 80, 'Owl'), ...col(60, 80, 'Gnu', 'Hen'), ...col(300, 80, 'Jay'), [330, 470, 'Page 2 of 2', 10]],
  ], [...P('Ant', 'Bee', 'Gnu', 'Hen'), SB, ...P('Cat', 'Dog', 'Jay'), SB, ...P('Eel', 'Fox', 'Owl')]),
  /* one column over three pages: lines above page 2's heading end Set 1; page 3 (no heading) ends Set 2 */
  paged('one long column.pdf', 'Long Night', [
    [[60, 30, 'Long Night', 18], [60, 70, 'SET 1'], ...col(60, 100, 'Ant', 'Bee')],
    [...col(60, 40, 'Cat', 'Dog'), [60, 120, 'SET 2'], ...col(60, 150, 'Eel')],
    [...col(60, 40, 'Fox', 'Gnu'), [60, 120, 'Alternates'], ...col(60, 150, 'Spare One')],
  ], [...P('Ant', 'Bee', 'Cat', 'Dog'), SB, ...P('Eel', 'Fox', 'Gnu')]),
  paged('alternates on page two.pdf', 'Spare Night', [
    [[60, 30, 'Spare Night', 18], [60, 70, 'SET 1'], ...col(60, 100, 'Ant')],
    [[60, 40, 'Alternates'], ...col(60, 70, 'Spare One', 'Spare Two')],
    [...col(60, 40, 'Spare Three')],
  ], P('Ant')),
  /* page 1 ends in Alternates: they go on over the page until a set heading */
  paged('a set after the spares.pdf', 'Late Night', [
    [[60, 30, 'Late Night', 18], [60, 70, 'SET 1'], ...col(60, 100, 'Ant'), [60, 300, 'Alternates'], ...col(60, 330, 'Spare One')],
    [...col(60, 40, 'Spare Two'), [60, 100, 'SET 2'], ...col(60, 130, 'Bee')],
  ], [...P('Ant'), SB, ...P('Bee')]),
  /* no set heading anywhere: as before, every line of every page */
  paged('no headings.pdf', 'no headings', [[...col(60, 100, 'Ant', 'Bee')], [[60, 40, 'Notes'], ...col(60, 70, 'Cat')]], P('Ant', 'Bee', 'Cat')),
  /* what stands above page 1's first heading is printed on every page: never a song there */
  paged('a header on every page.pdf', 'Green Mill', [
    [[60, 30, 'Green Mill', 18], [60, 60, 'Friday, doors 7 pm'], [60, 110, 'SET 1'], ...col(60, 140, 'Ant', 'Bee')],
    [[60, 30, 'Green Mill', 18], [60, 60, 'Friday, doors 7 pm'], [60, 110, 'SET 2'], ...col(60, 140, 'Cat', 'Dog')],
  ], [...P('Ant', 'Bee'), SB, ...P('Cat', 'Dog')]),
  paged('a numbered header.pdf', 'The Band - page 1', [
    [[60, 30, 'The Band - page 1'], [60, 70, 'SET 1'], ...col(60, 100, 'Ant')],
    [[60, 30, 'The Band - page 2'], [60, 70, 'SET 2'], ...col(60, 100, 'Bee')],
  ], [...P('Ant'), SB, ...P('Bee')]),
  paged('a date and a name.pdf', 'Friday', [
    [[60, 30, 'Friday'], [480, 30, 'The Night Owls'], [60, 90, 'SET 1'], ...col(60, 120, 'Ant')],
    [[60, 30, 'Friday'], [480, 30, 'The Night Owls'], [60, 90, 'SET 2'], ...col(60, 120, 'Bee')],
  ], [...P('Ant'), SB, ...P('Bee')]),
  /* a song named like a header line, lower down, stays: over page 2's heading and under it; a page with no heading too */
  paged('a song like the header.pdf', 'Blue Door', [
    [[60, 30, 'Blue Door', 18], [60, 60, 'Open Stage'], [60, 110, 'SET 1'], ...col(60, 140, 'Ant')],
    [[60, 30, 'Blue Door', 18], [60, 60, 'Open Stage'], [60, 100, 'Open Stage'], [60, 160, 'SET 2'], ...col(60, 190, 'Open Stage')],
    [[60, 30, 'Blue Door', 18], [60, 60, 'Open Stage'], ...col(60, 100, 'Bee', 'Open Stage')],
  ], [...P('Ant', 'Open Stage'), SB, ...P('Open Stage', 'Bee', 'Open Stage')]),
  /* a capo note stays in a PDF: it picks that version; without one in the Library the line still finds the song */
  paged('capo.pdf', 'capo', [[[60, 70, 'SET 1'], ...col(60, 100, 'Wonderwall (Capo 2)', 'Pam (capo 2)')]], [['S', 'Wonderwall (Capo 2) - Testers'], ['S', 'Pam - Testers']]),
  {name: 'capo.txt', setName: 'capo (2)', text: 'Wonderwall (Capo 2)\nPam (capo 2)\n', want: [['S', 'Wonderwall (Capo 2) - Testers'], ['S', 'Pam - Testers']]},
  /* "#1" is a number; "# " is a comment; "#9 Dream" is a song */
  {name: 'hash.txt', text: '# the first half\n#1 Superstition\n#2. Valerie\n#hashtag\n#9 Dream\n', want: [['S', 'Superstition - Stevie Wonder'], ['S', 'Valerie - Testers'], ['S', '#9 Dream - Testers']]},
  {name: 'one hash.txt', text: '#1 Superstition\n', want: [['S', 'Superstition - Stevie Wonder']]},
  /* the file counts (also across a break): the number comes off; a whole line that is another song is asked about */
  {name: 'counting.txt', text: '6 Love\n7 Years\nBreak\n8 Days\n9 Unknown One\n', choices: {'7 Years': '7 Years - Testers'},
    want: [['S', 'Love - Testers'], ['S', '7 Years - Testers'], ['B', 'Break'], ['S', 'Days - Testers'], ['P', 'Unknown One']]},
  /* a number is missing, and "01": still numbering */
  {name: 'gap.txt', text: '1 Valerie\n2 Love\n4 Pam\n9 Unknown One\n', want: [['S', 'Valerie - Testers'], ['S', 'Love - Testers'], ['S', 'Pam - Testers'], ['P', 'Unknown One']]},
  {name: 'zero.txt', text: '01 Pam\n05 Unknown One\n', want: [['S', 'Pam - Testers'], ['P', 'Unknown One']]},
  /* it does not count: a number with only a space is part of the name */
  {name: 'loose.txt', text: '7 Years\nKites\n12 Days\nLanterns\n7. Years\nHarbours\n99 Nothing\nMeadows\n',
    want: [['S', '7 Years - Testers'], ...P('Kites'), ['P', '12 Days'], ...P('Lanterns'), ['S', 'Years - Testers'], ...P('Harbours', '99 Nothing', 'Meadows')]},
  /* numbering wherever the numbers stand: two columns read across, a countdown, steps of ten or two or four */
  {name: 'two columns.txt', text: '1 Valerie\n4 Kites\n2 Love\n5 Lanterns\n3 Pam\n6 Harbours\n', want: [['S', 'Valerie - Testers'], ...P('Kites'), ['S', 'Love - Testers'], ...P('Lanterns'), ['S', 'Pam - Testers'], ...P('Harbours')]},
  {name: 'countdown.txt', text: '4 Valerie\n3 Love\n2 Pam\n1 Kites\n', want: [['S', 'Valerie - Testers'], ['S', 'Love - Testers'], ['S', 'Pam - Testers'], ['P', 'Kites']]},
  {name: 'tens.txt', text: '10 Valerie\n20 Love\n30 Kites\n', want: [['S', 'Valerie - Testers'], ['S', 'Love - Testers'], ['P', 'Kites']]},
  {name: 'odd.txt', text: '1 Valerie\n3 Love\n5 Kites\n', want: [['S', 'Valerie - Testers'], ['S', 'Love - Testers'], ['P', 'Kites']]},
  {name: 'fours.txt', text: '2 Valerie\n6 Love\n10 Kites\n', want: [['S', 'Valerie - Testers'], ['S', 'Love - Testers'], ['P', 'Kites']]},
  /* a tempo in front of every line; the set names are not counted against the numbered lines */
  {name: 'tempos.txt', text: '120 Valerie\n98 Love\n134 Pam\n', want: [['S', 'Valerie - Testers'], ['S', 'Love - Testers'], ['S', 'Pam - Testers']]},
  {name: 'tempos in sets.txt', text: 'Set 1\n120 Valerie\nSet 2\n98 Love\nEncore\n134 Kites\n', want: [...P('Set 1'), ['S', 'Valerie - Testers'], ...P('Set 2'), ['S', 'Love - Testers'], ...P('Encore'), ['P', 'Kites']]},
  /* one song in each set, each numbered 1 */
  {name: 'one a set.txt', text: 'Set 1\n1 Valerie\nSet 2\n1 Love\n', want: [...P('Set 1'), ['S', 'Valerie - Testers'], ...P('Set 2'), ['S', 'Love - Testers']]},
  /* a run from 1 is numbering for a placeholder's name too */
  {name: 'one and two.txt', text: '1 Valerie\n2 Kites\n', want: [['S', 'Valerie - Testers'], ['P', 'Kites']]},
  /* neighbours among other lines count, but two of them are not enough to cut a name that may be theirs */
  {name: 'neighbours.txt', text: '7 Rivers\nKites\nLanterns\n8 Nights a Week\nHarbours\n', want: P('7 Rivers', 'Kites', 'Lanterns', '8 Nights a Week', 'Harbours')},
  {name: 'apart.txt', text: '4 Valerie\n7 Years\n5 Love\nKites\nLanterns\nHarbours\nMeadows\nOrchards\n',
    want: [['S', 'Valerie - Testers'], ['S', '7 Years - Testers'], ['S', 'Love - Testers'], ...P('Kites', 'Lanterns', 'Harbours', 'Meadows', 'Orchards')]},
  /* "7 Years" alone among lines with no number is that song, never "Years" */
  {name: 'alone.txt', text: 'Valerie\n7 Years\nKites\n', want: [['S', 'Valerie - Testers'], ['S', '7 Years - Testers'], ['P', 'Kites']]},
  /* proof: two lines or more that name a song only without their number are numbering, however few and wherever they stand */
  {name: 'proof among notes.txt', text: 'Green Mill\nLoad in at five\n120 Valerie\n98 Love\n134 Pam\n',
    want: [...P('Green Mill', 'Load in at five'), ['S', 'Valerie - Testers'], ['S', 'Love - Testers'], ['S', 'Pam - Testers']]},
  {name: 'proof with two lines.txt', text: '120 Valerie\n98 Love\n', want: [['S', 'Valerie - Testers'], ['S', 'Love - Testers']]},
  {name: 'proof across sets.txt', text: 'Set 1\n5 Valerie\nSet 2\n5 Love\n', want: [...P('Set 1'), ['S', 'Valerie - Testers'], ...P('Set 2'), ['S', 'Love - Testers']]},
  /* one such line alone proves nothing: it stays the whole name */
  {name: 'one proof.txt', text: 'Valerie\n120 Love\nKites\n', want: [['S', 'Valerie - Testers'], ...P('120 Love', 'Kites')]},
  /* "1." and "2)" lines are numbering by themselves: they say nothing about a number with only a space after it */
  {name: 'dots and a name.txt', text: '1. Valerie\n2. Love\n3. Pam\n7 Nation Army\n', want: [['S', 'Valerie - Testers'], ['S', 'Love - Testers'], ['S', 'Pam - Testers'], ['P', '7 Nation Army']]},
  {name: 'dots and a song.txt', text: '1. Valerie\n2. Love\n3. Pam\n7 Years\n', want: [['S', 'Valerie - Testers'], ['S', 'Love - Testers'], ['S', 'Pam - Testers'], ['S', '7 Years - Testers']]},
  /* most of the file is numbered, but nothing proves it and no number follows another: the names keep them */
  {name: 'numbers in every name.txt', text: '7 Rivers\n21 Guns\n99 Balloons\n', want: P('7 Rivers', '21 Guns', '99 Balloons')},
  /* the number of a break line counts as a neighbour */
  {name: 'a numbered break.txt', text: '1 Valerie\n2 Break\n3 Love\n', want: [['S', 'Valerie - Testers'], ['B', 'Break'], ['S', 'Love - Testers']]},
];
async function moreLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await page.addInitScript(TX_PROBE);
    await s.goto();
    await page.setInputFiles('#file', await Promise.all(MORE_LIB.map(async t => ({name: t + '.pdf', mimeType: 'application/pdf', buffer: await pdfFor(t)}))));
    await page.waitForFunction(n => document.querySelectorAll('#libList [data-open]').length === n, MORE_LIB.length, {timeout: 20000});
    const by = await songsByTitle(page);
    for(const t of MORE_LIB) assert(by.has(t), `the fixture "${t}" did not get that title: ` + [...by.keys()].join(' | '));
    const bad = [];
    for(const c of MORE){
      try{
        const r = await importText(page, c.name, c.pdf ? await c.pdf() : c.text, {choices: c.choices, type: c.type});
        assert(!r.refused, `${c.name}: refused: ${r.refused}`);
        assert(r.set, `${c.name}: no setlist was made (toast: ${r.toast})`);
        oneWrite(r, c.name);
        sameItems(r.set, c.want, by, c.name);
        assert(r.set.name === (c.setName || c.name.replace(/\.(txt|pdf)$/, '')), `${c.name}: the setlist is named "${r.set.name}"`);
      }catch(e){
        bad.push(e.message);
        if(await page.locator('.modal').count()){ await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.modal')); }
      }
    }
    assert(!bad.length, `${bad.length} of ${MORE.length} wrong:\n    ` + bad.join('\n    '));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* A song really called "Break" is a song, never a break; a second pick while the box is open is turned away. */
async function songWinsLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await page.addInitScript(TX_PROBE);
    await s.goto();
    await page.setInputFiles('#file', await Promise.all(['Break - Garbage', 'Superstition - Stevie Wonder'].map(async t => ({name: t + '.pdf', mimeType: 'application/pdf', buffer: await pdfFor(t)}))));
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 2, null, {timeout: 15000});
    const by = await songsByTitle(page);
    const r = await importText(page, 'song wins.txt', 'Break\n---\nSuperstition\n');
    oneWrite(r, 'song wins');
    sameItems(r.set, [['S', 'Break - Garbage'], ['B', 'Break'], ['S', 'Superstition - Stevie Wonder']], by, 'a song called Break');

    /* a second file picked while the review box is open: turned away, the first import still works */
    await page.click('#tSets');
    await page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
    await page.setInputFiles('#setTextFile', {name: 'one.txt', mimeType: 'text/plain', buffer: enc('Superstition\n')});
    await page.locator('.modal.textimport').waitFor();
    await page.setInputFiles('#setTextFile', {name: 'two.txt', mimeType: 'text/plain', buffer: enc('Break\n')});
    await waitFor(async () => /still running/.test(await page.locator('#toast').textContent()), 'a second file was not turned away');
    assert(await page.locator('.modal').count() === 1, 'a second review box opened');
    await page.click('.modal.textimport [data-ok]');
    await waitFor(async () => (await liveSets(page)).some(x => x.name === 'one'), 'the first import did not finish');
    assert(!(await liveSets(page)).some(x => x.name === 'two'), 'the second file made a setlist');

    /* 500 lines: the list scrolls, Cancel and Add stay on the screen, at both sizes */
    for(const vp of [{width: 1280, height: 800}, {width: 800, height: 1280}]){
      await page.setViewportSize(vp);
      await page.click('#tSets');
      await page.setInputFiles('#setTextFile', {name: 'long.txt', mimeType: 'text/plain', buffer: enc('Superstition\nBreak\n'.repeat(250))});
      const box = page.locator('.modal.textimport'); await box.waitFor();
      const g = await box.evaluate(m => { const l = m.querySelector('.tlines'), r = b => m.querySelector(b).getBoundingClientRect();
        return {scrolls: l.scrollHeight > l.clientHeight + 10, ok: r('[data-ok]').bottom, x: r('[data-x]').bottom, rows: m.querySelectorAll('li.tl').length, h: innerHeight}; });
      assert(g.rows === 500 && g.scrolls && g.ok <= g.h && g.x <= g.h, `500 lines at ${vp.width}x${vp.height}: ` + JSON.stringify(g));
      await box.locator('[data-x]').click(); await page.waitForFunction(() => !document.querySelector('.modal'));
    }
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* A placeholder is swapped for the real song: the picker opens already searched for its name, the song takes its place in ONE
   write, Undo puts the placeholder back (same id), and the viewer shows a break page that says it is not in the Library. */
async function swapLoop(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await page.addInitScript(TX_PROBE);
    await s.goto();
    await page.setInputFiles('#file', await Promise.all(['Superstition - Stevie Wonder', 'Zebra Tune - Nobody'].map(async t => ({name: t + '.pdf', mimeType: 'application/pdf', buffer: await pdfFor(t)}))));
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 2, null, {timeout: 15000});
    const r = await importText(page, 'swap.txt', 'Superstition\nMango Jam\n');
    const set = r.set;
    assert(set.items.length === 2 && set.items[1].placeholder === true && set.items[1].type === 'break', 'no placeholder made: ' + JSON.stringify(set.items));
    const phId = set.items[1].id;
    /* the viewer: the placeholder page names the song and says it is not in the Library */
    await page.click('#view [data-play]');
    await page.waitForSelector('#viewer.on #stage .sheet canvas', {timeout: 15000});
    await page.click('#vNext');
    await page.waitForSelector('#stage .breakpage', {timeout: 10000});
    assert(/Not in your Library yet/.test(await page.locator('#stage .breakpage').textContent()), 'the placeholder page does not say it is not in the Library');
    assert(/Mango Jam/.test(await page.locator('#stage .breakpage h1').textContent()), 'the placeholder page does not show the name');
    await page.click('#vBack');
    await page.waitForSelector('#view [data-swapph]');
    /* swap: the picker has nothing found for "Mango Jam", so the search is empty; find the song and Use it */
    await page.click('#view [data-swapph]');
    await page.locator('.modal .pickq').fill('zebra');
    await page.locator('.modal .pick label').first().click();
    await page.click('.modal [data-ok]');
    const sets = async () => (await liveSets(page)).find(x => x.id === set.id);
    await waitFor(async () => (await sets()).items[1].type === 'song', 'the placeholder was not replaced');
    const by = await songsByTitle(page);
    assert((await sets()).items.length === 2 && (await sets()).items[1].id === by.get('Zebra Tune - Nobody').id, 'the wrong song took its place');
    /* Undo puts the placeholder back exactly */
    await page.click('#view button.undobtn, button.undobtn');
    await waitFor(async () => { const it = (await sets()).items[1]; return it.type === 'break' && it.placeholder === true && it.id === phId && it.name === 'Mango Jam'; }, 'Undo did not bring the placeholder back');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

export const loops = [
  {name: 'setlisttext: text files become the setlists written down by hand, each in one write; refusals and Cancel write nothing; reload and backup keep them', run: mainLoop},
  {name: 'setlisttext: sets that run over pages, capo notes, "#" and numbers in front of songs', run: moreLoop},
  {name: 'setlisttext: a song called Break is a song; a second file while the box is open is turned away', run: songWinsLoop},
  {name: 'setlisttext: a placeholder is swapped for the real song in one step, Undo brings it back, the viewer shows it', run: swapLoop},
];
