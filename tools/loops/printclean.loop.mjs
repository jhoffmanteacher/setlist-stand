/*
 * Print-clean loops: Download PDF (js/print.js) and Split (js/songpdf.js) leave scripts, actions, links, attached files and
 * players out of the PDFs they make, and every visible mark stays as it was. The stored chart is never changed.
 *
 * The chart is made here with one of each thing. Every PDF produced is opened again with pdf-lib and EVERY object in it is
 * walked for what must not be there, its streams unpacked and searched for the attached file's text, and it is drawn with
 * pdf.js next to the stored original: the two pictures must be the same, pixel for pixel. The page's own form and picture
 * names include A, AA and JS, so names are never taken for actions.
 *
 *   1  Download PDF, through buildSetPdf in the app
 *   2  Split's makeSongPdf (no browser), and then drawn with pdf.js against the original
 *   3  a book with none of these things gives byte for byte the songs it gave before (a hash decides what is a duplicate)
 *   4  a font or setting of the page that happens to be called JavaScript or OpenAction stays
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {FIX, TMP, PDFLib, PDFDocument, assert, sha256, fileHashes} from './harness.mjs';

const {PDFName, PDFString, PDFDict, PDFArray, PDFRawStream} = PDFLib;
const SECRET = 'the words inside the attached file';

async function richPdf(){
  const doc = await PDFDocument.create({updateMetadata: false}), ctx = doc.context, font = await doc.embedFont('Helvetica');
  const page = doc.addPage([612, 792]), second = doc.addPage([612, 792]);
  page.drawText('A chart with one of each', {x: 40, y: 740, size: 24, font});
  second.drawText('page two', {x: 40, y: 740, size: 24, font});
  const n = k => PDFName.of(k), str = s => PDFString.of(s);
  const reg = o => ctx.register(ctx.obj(o));
  const form = ops => ctx.register(ctx.flateStream(ops, {Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 30]}));
  const look = colour => ({N: form(`${colour} rg 0 0 100 30 re f 0 0 0 rg 10 10 80 6 re f`)});
  const js = () => ({S: 'JavaScript', JS: str('app.alert(1)')});
  const file = ctx.register(ctx.flateStream(SECRET, {Type: 'EmbeddedFile'}));
  const spec = () => reg({Type: 'Filespec', F: str('notes.txt'), EF: {F: file}});
  const annots = [];
  const annot = (o, y) => { const r = reg({Type: 'Annot', Rect: [40, y, 140, y + 30], P: page.ref, ...o}); annots.push(r); return r; };
  /* links */
  annot({Subtype: 'Link', A: {S: 'URI', URI: str('https://example.invalid/')}}, 700);
  annot({Subtype: 'Link', A: {S: 'Launch', F: str('x.exe')}}, 660);
  annot({Subtype: 'Link', PA: {S: 'URI', URI: str('https://example.invalid/pa')}, Dest: [second.ref, 'Fit']}, 640);
  annot({Subtype: 'Link', AP: look('0.7 0.9 0.7'), A: {S: 'GoToR', F: str('other.pdf'), D: [0, 'Fit']}}, 600);       // a link with a picture of its own: the picture stays
  const pin = annot({Subtype: 'FileAttachment', FS: spec(), Contents: str('a file')}, 560);
  annot({Subtype: 'Screen', A: {S: 'Rendition', JS: str('x')}, AA: {PO: js()}}, 520);
  for(const [i, kind] of ['Movie', 'Sound', 'RichMedia', '3D'].entries()) annot({Subtype: kind, A: {S: 'JavaScript', JS: str('y')}}, 480 - i);
  /* marks that stay, with actions on them */
  const note = annot({Subtype: 'Text', Contents: str('play it twice'), AP: look('1 1 0'), A: js(), AA: {E: js()}, AF: [spec()]}, 420);
  annot({Subtype: 'Stamp', AP: look('1 0.6 0.6'), Name: 'Approved'}, 370);
  annot({Subtype: 'Text', Contents: str('a reply'), IRT: pin, AP: look('0.6 0.8 1')}, 320);
  annots.push(reg({Type: 'Annot', Subtype: 'Popup', Rect: [300, 300, 400, 360], Parent: note, A: js()}));
  /* form fields: one on its own, one under a parent that holds the field's actions, and a button */
  annot({Subtype: 'Widget', FT: 'Tx', T: str('key'), V: str('G'), AP: look('0.8 0.8 0.8'), AA: {K: js(), F: js()}, A: {S: 'SubmitForm', F: str('https://example.invalid/send')}}, 270);
  const parent = ctx.nextRef(), sibling = reg({Type: 'Annot', Subtype: 'Widget', Rect: [40, 100, 140, 130], Parent: parent, AP: look('0.9 0.7 1'), A: {S: 'ImportData', F: str('d.fdf')}});
  const kid = annot({Subtype: 'Widget', Parent: parent, AP: look('0.7 1 1')}, 220);
  ctx.assign(parent, ctx.obj({FT: 'Tx', T: str('tempo'), V: str('120'), Kids: [kid, sibling], AA: {V: js()}, A: js()}));
  annot({Subtype: 'Widget', FT: 'Btn', Ff: 65536, T: str('go'), AP: look('1 0.8 0.5'), A: {S: 'GoToE', F: spec(), D: [0, 'Fit']}}, 170);
  page.node.set(n('Annots'), ctx.obj(annots));
  page.node.set(n('AA'), ctx.obj({O: js(), C: {S: 'Launch', F: str('y.exe')}}));
  page.node.set(n('AF'), ctx.obj([spec()]));
  /* the page's own pictures are called A, AA and JS: names, not actions */
  page.node.setXObject(n('A'), form('0 0.5 0 rg 0 0 100 30 re f')); page.node.setXObject(n('AA'), form('0.5 0 0 rg 0 0 100 30 re f'));
  page.node.setXObject(n('JS'), form('0 0 0.5 rg 0 0 100 30 re f'));
  page.node.addContentStream(ctx.register(ctx.flateStream('q 1 0 0 1 300 600 cm /A Do Q q 1 0 0 1 300 550 cm /AA Do Q q 1 0 0 1 300 500 cm /JS Do Q')));
  doc.catalog.set(n('OpenAction'), ctx.obj(js()));
  doc.catalog.set(n('Names'), ctx.obj({JavaScript: {Names: [str('a'), js()]}, EmbeddedFiles: {Names: [str('notes.txt'), spec()]}}));
  return Buffer.from(await doc.save());
}

/* Everything in a PDF that must not be in one the app made: each finding as "where what". */
const BANNED = new Set(['/JS', '/JavaScript', '/Launch', '/URI', '/SubmitForm', '/GoToR', '/GoToE', '/ImportData', '/EmbeddedFile', '/EmbeddedFiles', '/Filespec', '/OpenAction', '/AA', '/A', '/PA', '/EF', '/FS', '/AF', '/Rendition',
  '/FileAttachment', '/Movie', '/Sound', '/Screen', '/RichMedia', '/3D']);
async function leftovers(bytes){
  const doc = await PDFDocument.load(bytes, {updateMetadata: false}), bad = [];
  const isResourceName = v => { const o = doc.context.lookup(v); return o instanceof PDFRawStream && String(o.dict.get(PDFName.of('Subtype'))) === '/Form' && o.dict.get(PDFName.of('BBox')); };
  const walk = (o, at) => {
    if(o instanceof PDFName){ if(BANNED.has(o.toString())) bad.push(`${at} ${o}`); return; }
    if(o instanceof PDFArray){ for(let i = 0; i < o.size(); i++) walk(o.get(i), at); return; }
    const d = o instanceof PDFDict ? o : o && o.dict instanceof PDFDict ? o.dict : null; if(!d) return;
    for(const [k, v] of d.entries()){
      if(BANNED.has(k.toString()) && !isResourceName(v)) bad.push(`${at} ${k}`);
      walk(v, at);
    }
    if(o instanceof PDFRawStream){
      let text = Buffer.from(o.contents); try{ text = zlib.inflateSync(text); }catch(e){}
      if(text.includes(SECRET)) bad.push(`${at} the attached file's bytes`);
    }
  };
  for(const [ref, o] of doc.context.enumerateIndirectObjects()) walk(o, String(ref));
  return bad;
}
/* Page 1 of both PDFs drawn with pdf.js in the app's page: how many pixels differ, and how many are not white. */
const compare = (page, a, b) => page.evaluate(async ([a, b]) => {
  const draw = async b64 => {
    const t = pdfjsLib.getDocument({data: Uint8Array.from(atob(b64), ch => ch.charCodeAt(0))});
    const pg = await (await t.promise).getPage(1), vp = pg.getViewport({scale: 1}), cv = document.createElement('canvas');
    cv.width = vp.width; cv.height = vp.height;
    await pg.render({canvasContext: cv.getContext('2d'), viewport: vp}).promise;
    const px = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    t.destroy();
    return px;
  };
  const x = await draw(a), y = await draw(b);
  let differ = 0, ink = 0;
  for(let i = 0; i < x.length; i += 4){ if(x[i] !== y[i] || x[i + 1] !== y[i + 1] || x[i + 2] !== y[i + 2]) differ++; if(x[i] + x[i + 1] + x[i + 2] < 720) ink++; }
  return {differ, ink, same: x.length === y.length};
}, [a.toString('base64'), b.toString('base64')]);

/* The songs the songbook fixture gave before anything was taken out of anything: [from, to, SHA-256]. */
const BEFORE = [[1, 1, 'affbaac05e3719badfbcea12d937567065ca95d72b270e32ddc08d5391c6f1f5'], [2, 2, 'f48e2e44f7c13cec49417a8d56973b90b986dab1037a998b089ca70d4e085b19'],
  [3, 3, 'c0132ed9c84c7a12b425ea45a5298f4d2b22e328dd7aee3fc0a6665df781ae7e'], [4, 4, 'a7b4df6f776914471c9ac3803f06e4e223f41e9fe6f648accde54776397e1b65'],
  [1, 12, 'a87c377c714ff92acbc787e11d1a5852828aeb15c66d97ae71b2d8b8071c70d7'], [2, 3, '0cbdcdc4841c50c77863d73938a315b30d86052f8ff2641bddf33071f1713d93'],
  [3, 5, 'e874791269f3a94fd9213dc9b21e6eace988e0e4560b6134067346e0f3fcc71b']];
const songpdf = async ctx => { globalThis.PDFLib = PDFLib; return import(pathToFileURL(path.join(ctx.root, 'js', 'songpdf.js')).href); };

async function withChart(ctx, run){
  const bytes = await richPdf(), f = path.join(TMP, 'Rich printclean.pdf');
  fs.writeFileSync(f, bytes);
  const made = await leftovers(bytes);
  for(const want of ['/JavaScript', '/Launch', '/URI', '/SubmitForm', '/GoToR', '/EmbeddedFile', '/Filespec', '/OpenAction', '/AA', '/FileAttachment', 'attached file'])
    assert(made.some(x => x.includes(want)), 'test setup: the made chart has no ' + want);
  const s = await ctx.session({serviceWorkers: 'block'});
  try{
    await s.goto();
    await s.page.setInputFiles('#file', f);
    await s.page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 1);
    await run(s, bytes);
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

export const loops = [
{
  name: 'printclean 1: Download PDF holds no script, action, link or attached file, and notes and form fields look as they did',
  run: ctx => withChart(ctx, async ({page}, bytes) => {
    const out = Buffer.from(await page.evaluate(async () => {
      const {buildSetPdf} = await import('./js/print.js'), {state} = await import('./js/store.js');
      const r = await buildSetPdf([state.songs[0].id], true);
      return new Promise(ok => { const f = new FileReader(); f.onload = () => ok(f.result.split(',')[1]); f.readAsDataURL(new Blob([r.bytes])); });
    }), 'base64');
    const bad = await leftovers(out);
    assert(!bad.length, 'left in the downloaded PDF: ' + bad.slice(0, 12).join(', ') + (bad.length > 12 ? ` and ${bad.length - 12} more` : ''));
    const d = await compare(page, bytes, out);
    assert(d.same && d.ink > 15000, 'test setup: the marks do not show on the original: ' + JSON.stringify(d));
    assert(d.differ === 0, `${d.differ} pixels of page 1 look different in the downloaded PDF`);
    assert(Object.values(await fileHashes(page))[0] === sha256(bytes), 'the stored chart was changed');
  })
},
{
  name: 'printclean 2: a song split off holds no script, action, link or attached file, and looks as it did',
  run: ctx => withChart(ctx, async ({page}, bytes) => {
    const {makeSongPdf} = await songpdf(ctx);
    const src = await PDFDocument.load(bytes, {updateMetadata: false});
    const out = Buffer.from((await makeSongPdf(src, 1, 1)).bytes);
    const bad = await leftovers(out);
    assert(!bad.length, 'left in the split song: ' + bad.slice(0, 12).join(', ') + (bad.length > 12 ? ` and ${bad.length - 12} more` : ''));
    /* Split has always dropped every link; what shows is compared without the one link that had a picture */
    const plain = await PDFDocument.load(bytes, {updateMetadata: false});
    const list = plain.getPage(0).node.Annots();
    for(let i = list.size() - 1; i >= 0; i--) if(String(list.lookup(i).get(PDFName.of('Subtype'))) === '/Link') list.remove(i);
    const out2 = await PDFDocument.load(out, {updateMetadata: false});
    const kept = out2.getPage(0).node.Annots(), want = list.size() - 6;      // the pin, the screen and the four players are gone
    assert(kept.size() === want, `${kept.size()} annotations in the split song, want ${want}`);
    const d = await compare(page, Buffer.from(await plain.save()), out);
    assert(d.same && d.ink > 12000 && d.differ === 0, 'the split song looks different: ' + JSON.stringify(d));
  })
},
{
  name: 'printclean 3: a songbook with none of these gives byte for byte the songs it gave before',
  async run(ctx){
    const {makeSongPdf} = await songpdf(ctx);
    const src = await PDFDocument.load(fs.readFileSync(path.join(FIX, 'songbook.pdf')), {updateMetadata: false});
    for(const [from, to, want] of BEFORE){
      const got = sha256(Buffer.from((await makeSongPdf(src, from, to)).bytes));
      assert(got === want, `pages ${from}-${to} of the songbook now give other bytes`);
    }
  }
},
{
  name: 'printclean 4: a page\'s own font or setting keeps its name, whatever the name is',
  run: async ctx => {
    const doc = await PDFDocument.create({updateMetadata: false}), ctx2 = doc.context, n = k => PDFName.of(k);
    const font = await doc.embedFont('Helvetica'), page = doc.addPage([612, 792]);
    page.node.setFontDictionary(n('JavaScript'), font.ref);
    page.node.setExtGState(n('OpenAction'), ctx2.obj({Type: 'ExtGState', ca: .5}));
    page.node.addContentStream(ctx2.register(ctx2.flateStream('/OpenAction gs BT /JavaScript 40 Tf 60 600 Td (words in a named font) Tj ET')));
    const bytes = Buffer.from(await doc.save()), f = path.join(TMP, 'Named printclean.pdf');
    fs.writeFileSync(f, bytes);
    const kept = async b => {
      const d = await PDFDocument.load(b, {updateMetadata: false}), res = d.getPage(0).node.Resources();
      return [['Font', 'JavaScript'], ['ExtGState', 'OpenAction']].every(([kind, name]) => !!res.lookup(n(kind), PDFDict).get(n(name)));
    };
    assert(await kept(bytes), 'test setup: the made chart lacks the named resources');
    const {makeSongPdf} = await songpdf(ctx);
    assert(await kept((await makeSongPdf(await PDFDocument.load(bytes, {updateMetadata: false}), 1, 1)).bytes), 'split took a named font or setting off the page');
    const s = await ctx.session({serviceWorkers: 'block'});
    try{
      await s.goto();
      await s.page.setInputFiles('#file', f);
      await s.page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 1);
      const out = Buffer.from(await s.page.evaluate(async () => {
        const {buildSetPdf} = await import('./js/print.js'), {state} = await import('./js/store.js');
        const r = await buildSetPdf([state.songs[0].id], true);
        return new Promise(ok => { const fr = new FileReader(); fr.onload = () => ok(fr.result.split(',')[1]); fr.readAsDataURL(new Blob([r.bytes])); });
      }), 'base64');
      assert(await kept(out), 'Download PDF took a named font or setting off the page');
      const d = await compare(s.page, bytes, out);
      assert(d.same && d.ink > 500 && d.differ === 0, 'the downloaded page looks different: ' + JSON.stringify(d));
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }
},
];
