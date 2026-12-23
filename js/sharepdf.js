/* A share package inside a one-page PDF, which is what js/share.js sends: Chrome on Android will share a PDF but not a zip. The page only says
   what the file is; the package is the SAME zip js/sharepack.js makes, stored raw (no filter) as a standard PDF embedded file whose
   stream dictionary carries /ChartSharkPackage 1, so the receiver can cut it out without reading the whole file.
   packageInPdf() only finds those bytes: everything about them is still checked by readPackage() (js/shareimport.js). */

const HEAD = 65536;                                      // the package's dictionary and first bytes are near the start of the file
const PAGE = [612, 792], MARGIN = 56;
const plural = (n, w) => `${n} ${w}${n == 1 ? '' : 's'}`;

export async function wrapPackage(zipBlob, {count, setName = ''}){
  const {PDFDocument, StandardFonts, PDFName, PDFString, PDFRawStream} = PDFLib;
  const doc = await PDFDocument.create({updateMetadata:false}), ctx = doc.context;
  const bytes = new Uint8Array(await zipBlob.arrayBuffer());
  /* registered before the page and its fonts, so it is written near the start of the file */
  const file = ctx.register(PDFRawStream.of(ctx.obj({Type:'EmbeddedFile', Subtype:'application/zip', ChartSharkPackage:1, Length:bytes.length}), bytes));
  const spec = ctx.register(ctx.obj({Type:'Filespec', F:PDFString.of('package.zip'), UF:PDFString.of('package.zip'), EF:{F:file}}));
  doc.catalog.set(PDFName.of('Names'), ctx.obj({EmbeddedFiles:{Names:[PDFString.of('package.zip'), spec]}}));
  const bold = await doc.embedFont(StandardFonts.HelveticaBold), plain = await doc.embedFont(StandardFonts.Helvetica);
  const known = new Set(plain.getCharacterSet());        // the built-in fonts draw Western European text only (as js/chordpdf.js)
  const safe = s => [...String(s)].map(c => known.has(c.codePointAt(0)) ? c : '?').join('');
  const room = PAGE[0] - 2 * MARGIN, page = doc.addPage(PAGE);
  let y = PAGE[1] - MARGIN;
  const line = (text, {size = 14, font = plain, gap = 8} = {}) => {
    let t = safe(text);
    if(font.widthOfTextAtSize(t, size) > room){ while(t.length > 1 && font.widthOfTextAtSize(t + '...', size) > room) t = t.slice(0, -1); t += '...'; }
    y -= size;
    page.drawText(t, {x:MARGIN, y, size, font});
    y -= gap;
  };
  line('ChartShark share', {size:30, font:bold, gap:18});
  if(setName) line('Setlist: ' + setName, {size:18, font:bold});
  line(plural(count, 'song'), {size:18, gap:28});
  line('This file holds charts for the ChartShark app.');
  line('In ChartShark open the menu (top left), Import, Import a share package.');
  line('Then pick this file.');
  line('On Android you can also Share this file to ChartShark.', {gap:28});
  line('If ChartShark adds this page as a song, update the app and import again.', {size:12});
  return new Blob([await doc.save({useObjectStreams:false})], {type:'application/pdf'});
}

/* The package inside a wrapped PDF (a slice of `file`, not read), null for a file without the mark, or `file` itself when it has the
   mark but the package can't be cut out (cut off, damaged, a failed read). The file is from somebody else. It says it is a
   package, so it must never be added as a song (pdf.js repairs a cut-off one by finding a chart inside); readPackage() refuses it plainly. */
export async function packageInPdf(file){
  let text, mark;
  try{
    text = new TextDecoder('latin1').decode(await file.slice(0, HEAD).arrayBuffer());      // one character for each byte
    const pdf = text.indexOf('%PDF-');
    if(text.startsWith('PK') || pdf < 0 || pdf > 1024) return null;      // a zip can hold a stored PDF near its start
    mark = /\/ChartSharkPackage 1(?![\d.])/.exec(text);
  }catch(e){ return null; }
  if(!mark) return null;
  try{ return await cutOut(file, text, mark.index) || file; }
  catch(e){ return file; }
}

/* The embedded file whose dictionary holds the mark, or null when it isn't all there and as wrapPackage() writes it. */
async function cutOut(file, text, at){
  const open = text.lastIndexOf('<<', at), close = text.indexOf('>>', at);
  if(open < 0 || close < 0 || close - open > 500) return null;
  const dict = text.slice(open, close + 2);
  const len = /\/Length (\d{1,10})(?=\s*(?:\/|>>))/.exec(dict);      // a direct whole number; "12 0 R" does not match
  const word = /^\s{0,4}stream\r?\n/.exec(text.slice(close + 2, close + 20));
  if(!len || !word || dict.includes('/Filter')) return null;
  const start = close + 2 + word[0].length, end = start + Number(len[1]);
  if(end > file.size || end - start < 4) return null;
  const sig = new Uint8Array(await file.slice(start, start + 4).arrayBuffer());
  if(sig[0] !== 0x50 || sig[1] !== 0x4b || sig[2] !== 3 || sig[3] !== 4) return null;
  if(!/^\s{0,2}endstream/.test(await file.slice(end, end + 12).text())) return null;
  return file.slice(start, end, 'application/zip');
}
