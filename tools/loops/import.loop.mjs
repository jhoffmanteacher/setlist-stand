/* Import loop: the bytes the app stores for an imported PDF are exactly the bytes of the file picked. */
import fs from 'node:fs';
import path from 'node:path';
import {FIX, TMP, PDFDocument, assert, sleep, sha256, idbAll, fileHashes} from './harness.mjs';

/* `n` different one-page PDFs on disk, named "<name> 1.pdf" and so on. */
async function batch(name, n){
  const out = [];
  for(let i = 1; i <= n; i++){
    const d = await PDFDocument.create();
    d.addPage([300, 400]).drawText(`${name} ${i}`, {x: 30, y: 300});
    const f = path.join(TMP, `${name} ${i}.pdf`);
    fs.writeFileSync(f, await d.save());
    out.push(f);
  }
  return out;
}
const said = page => page.evaluate(() => document.querySelector('#toast').textContent);
const clear = page => page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
async function toastIs(page, re, what){
  await page.waitForFunction(src => new RegExp(src).test(document.querySelector('#toast').textContent), re.source, {timeout: 20000})
    .catch(async () => { throw new Error(`${what}: the message is "${await said(page)}", expected ${re}`); });
}
/* The waiting box's status line, once it matches. */
const boxSays = (page, re, what) => page.waitForFunction(src => new RegExp(src).test(document.querySelector('.modal [role=status]')?.textContent || ''), re.source, {timeout: 10000})
  .catch(async () => { throw new Error(`${what}: no box saying ${re}; the message is "${await said(page)}"`); });
const count = async page => Object.keys(await idbAll(page, 'songs')).length;
const rows = (page, n) => page.waitForFunction(n => document.querySelectorAll('#libList [data-open]').length === n, n, {timeout: 20000});

export const loops = [{
  name: 'import: stored PDF bytes, page count and hash equal the file picked',
  async run(ctx){
    const s = await ctx.session();
    try{
      await s.goto();
      const files = ['one-page.pdf', 'two-page.pdf', 'three-page.pdf'];
      await s.page.setInputFiles('#file', files.map(f => path.join(FIX, f)));
      await s.page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 3, null, {timeout: 15000});
      const songs = Object.values(await idbAll(s.page, 'songs')), hashes = await fileHashes(s.page);
      const pages = {'one-page.pdf': 1, 'two-page.pdf': 2, 'three-page.pdf': 3};
      for(const f of files){
        const want = sha256(fs.readFileSync(path.join(FIX, f)));
        const song = songs.find(x => x.hash === want);
        assert(song, `${f}: no song record with the file's SHA-256`);
        assert(hashes[song.id] === want, `${f}: stored bytes hash ${hashes[song.id]} != file ${want}`);
        assert(song.pages === pages[f], `${f}: pages ${song.pages} != ${pages[f]}`);
      }
      assert(s.errors.length === 0, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }
},
{
  name: 'import: one batch at a time: the same files picked again while they are added are refused, a box counts them, Stop (or Escape) keeps what was added',
  async run(ctx){
    const s = await ctx.session(), {page} = s;
    try{
      await s.goto();
      /* each hash takes a moment longer, so the box can be read and tapped */
      await page.evaluate(() => { const d = crypto.subtle.digest.bind(crypto.subtle); crypto.subtle.digest = async (...a) => { await new Promise(r => setTimeout(r, 120)); return d(...a); }; });
      const first = await batch('First', 8);
      await page.setInputFiles('#file', first);
      await boxSays(page, /^Checking PDF \d of 8…$/, 'the first batch');
      assert(await page.evaluate(() => document.querySelector('.app').inert), 'the Library can still be tapped under the box');
      await page.setInputFiles('#file', first);
      await toastIs(page, /^PDFs are still being added\. Try again when that is done\.$/, 'the second pick');
      await boxSays(page, /^Adding PDF \d of 8…$/, 'the first batch, adding');
      await toastIs(page, /^Added 8 songs$/, 'the end of the first batch');
      await sleep(1500);                                       // a second batch would still be running
      assert(await count(page) === 8 && !(await page.locator('.modal').count()), `after picking the same files twice: ${await count(page)} songs, ${await page.locator('.modal').count()} dialogs`);
      await page.click('#libList [data-open]', {timeout: 3000});
      await page.waitForSelector('#viewer.on');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#viewer.on', {state: 'detached', timeout: 2000}).catch(() => {});

      /* Stop while adding: what was added stays */
      await clear(page);
      await page.setInputFiles('#file', await batch('Second', 8));
      await boxSays(page, /^Adding PDF 4 of 8…$/, 'the second batch');
      await page.click('.modal [data-x]');
      await toastIs(page, /^Stopped\. Added \d songs\.$/, 'Stop while adding');
      const added = Number(/Added (\d)/.exec(await said(page))[1]);
      assert(added >= 3 && added < 8, 'Stop at the fourth PDF added ' + added);
      await rows(page, 8 + added);
      assert(await count(page) === 8 + added && !(await page.locator('.modal').count()), `${await count(page)} songs stored, ${added} said to be added`);

      /* Escape while checking is Stop, and nothing was added yet */
      await clear(page);
      await page.setInputFiles('#file', await batch('Third', 6));
      await boxSays(page, /^Checking PDF 2 of 6…$/, 'the third batch');
      await page.keyboard.press('Escape');
      await toastIs(page, /^Stopped\. Nothing was added\.$/, 'Escape while checking');
      assert(await count(page) === 8 + added && !(await page.locator('.modal').count()), 'Escape while checking added something');

      /* the duplicate question is alone on the screen, and the box comes back after it */
      await clear(page);
      await page.setInputFiles('#file', [first[0], ...await batch('Fourth', 1)]);
      await page.waitForSelector('.modal.dupask');
      assert(await page.locator('.modal').count() === 1, 'a second dialog is under the duplicate question');
      await sleep(450);
      await page.click('.dupask [data-dupskip]');
      await boxSays(page, /^Adding PDF 1 of 1…$/, 'after the question');
      await toastIs(page, /^Added 1 song\. Skipped 1 already in your library\.$/, 'after the question');

      /* a full tablet closes the box, says so, and the next batch is taken */
      await page.evaluate(() => { window.__put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function(){ throw new DOMException('full', 'QuotaExceededError'); }; });
      await clear(page);
      const full = await batch('Fifth', 2);
      await page.setInputFiles('#file', full);
      await toastIs(page, /^The tablet is full\./, 'a full tablet');
      assert(!(await page.locator('.modal').count()), 'the box stayed after a full tablet');
      await page.evaluate(() => { IDBObjectStore.prototype.put = window.__put; });
      await clear(page);
      await page.setInputFiles('#file', full);
      await toastIs(page, /^Added 2 songs$/, 'the batch after the full tablet');
    } finally { await s.close(); }
  }
},
{
  name: 'import: Stop ends the box while a file never answers (checking and adding); what was added stays; a late answer changes nothing',
  async run(ctx){
    const s = await ctx.session(), {page} = s;
    try{
      await s.goto();
      /* a cloud file with no signal: the read of a file named in __stuck (name -> how many reads still answer) never settles */
      await page.evaluate(() => {
        const read = Blob.prototype.arrayBuffer;
        window.__stuck = {}; window.__late = [];
        Blob.prototype.arrayBuffer = function(){
          if(this.name in window.__stuck && window.__stuck[this.name]-- <= 0) return new Promise((res, rej) => window.__late.push({res:() => res(read.call(this)), rej}));
          return read.call(this);
        };
      });
      const stop = async (what, said) => {
        await page.waitForFunction(() => window.__late.length, null, {timeout: 10000});
        await clear(page);
        await page.click('.modal [data-x]');
        await page.waitForSelector('.modal', {state: 'detached', timeout: 3000}).catch(async () => { throw new Error(`${what}: Stop does not end the box: ${await page.locator('.modal').innerText()}`); });
        await toastIs(page, said, what);
        assert(!(await page.evaluate(() => document.body.classList.contains('busy') || document.querySelector('.app').inert)), `${what}: the app is still locked`);
      };
      /* a late answer and a late failure */
      const late = async (what, n) => {
        await page.evaluate(() => { const l = window.__late.shift(); l.res(); });
        await sleep(300);
        assert(await count(page) === n && !(await page.locator('.modal').count()), `${what}: a late answer changed something: ${await count(page)} songs`);
      };

      const a = await batch('Cloud', 3);
      await page.evaluate(() => { window.__stuck = {'Cloud 2.pdf': 0}; });
      await page.setInputFiles('#file', a);
      await boxSays(page, /^Checking PDF 2 of 3…$/, 'the stuck check');
      await stop('while checking', /^Stopped\. Nothing was added\.$/);
      await late('while checking', 0);

      const b = await batch('Signal', 3);
      await page.evaluate(() => { window.__stuck = {'Signal 2.pdf': 1}; });       // checked, then stuck when it is added
      await page.setInputFiles('#file', b);
      await boxSays(page, /^Adding PDF 2 of 3…$/, 'the stuck add');
      await stop('while adding', /^Stopped\. Added 1 song\.$/);
      await rows(page, 1);
      await late('while adding', 1);

      await page.evaluate(() => { window.__stuck = {'Signal 3.pdf': 0}; });
      await page.setInputFiles('#file', [b[2]]);
      await stop('a late failure', /^Stopped\. Nothing was added\.$/);
      await page.evaluate(() => window.__late.shift().rej(new DOMException('gone', 'NotReadableError')));
      await sleep(300);

      /* the next batch is taken */
      await page.evaluate(() => { window.__stuck = {}; });
      await clear(page);
      await page.setInputFiles('#file', a);
      await toastIs(page, /^Added 3 songs$/, 'the batch after');
      await rows(page, 4);
      assert(s.errors.length === 0, 'page errors: ' + s.errors.join(' | '));
      assert(!(await page.evaluate(() => localStorage.getItem('ss-problems'))), 'a problem was logged: ' + await page.evaluate(() => localStorage.getItem('ss-problems')));
    } finally { await s.close(); }
  }
},
{
  /* A source test: Chromium frees these bytes either way, so no screen test can see it (Safari's engine holds them). */
  name: 'import: what Stop is raced against never answers with a PDF\'s bytes (they would stay in memory until the box closes)',
  async run(ctx){
    const src = fs.readFileSync(path.join(ctx.root, 'js', 'library.js'), 'utf8');
    assert(src.includes('unlessStopped(job, inspect('), 'addPdfs no longer reads a PDF through unlessStopped: look at this test again');
    assert(!/unlessStopped\(job,\s*inspect\([^()]*\)\s*\)/.test(src), 'addPdfs races inspect() itself against Stop: its answer holds the whole PDF');
  }
},
{
  name: 'import: a PDF with no .pdf in its name is added by its first bytes; anything else picked is named "Not a PDF"',
  async run(ctx){
    const s = await ctx.session(), {page} = s;
    try{
      await s.goto();
      const one = fs.readFileSync(path.join(FIX, 'one-page.pdf'));
      const make = (name, bytes) => { const f = path.join(TMP, name); fs.writeFileSync(f, bytes); return f; };
      const tune = make('Scanned Tune', one);
      const docx = make('notes.docx', Buffer.from('PK\x03\x04 a document'));
      const txt = make('list.txt', Buffer.from('one, two'));
      /* a zip holding a stored PDF near its start is still a zip */
      const zip = make('charts.zip', Buffer.concat([Buffer.from('PK\x03\x04 '), one]));
      const blank = make('photo', Buffer.alloc(3000));
      await page.evaluate(() => { document.querySelector('#file').addEventListener('change', e => { window.__types = [...e.target.files].map(f => f.type); }, true); });
      await page.setInputFiles('#file', [docx]);
      await toastIs(page, /^Not a PDF: notes\.docx$/, 'only a document');
      assert(await count(page) === 0 && !(await page.locator('.modal').count()), 'a document was added, or a box stayed');
      await clear(page);
      await page.setInputFiles('#file', [tune, docx, txt, zip, blank]);
      await toastIs(page, /^Added 1 song\. Not a PDF: notes\.docx, list\.txt, charts\.zip and 1 more\.$/, 'a PDF with no extension among other files');
      const types = await page.evaluate(() => window.__types);
      assert(types[0] === '', 'the test file has a type, so nothing was proved: ' + types[0]);
      const songs = Object.values(await idbAll(page, 'songs'));
      assert(songs.length === 1 && songs[0].title === 'Scanned Tune' && songs[0].hash === sha256(one), 'stored: ' + JSON.stringify(songs));
      assert(Object.values(await fileHashes(page))[0] === sha256(one), 'the stored bytes are not the file picked');
      assert(s.errors.length === 0, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); }
  }
}];
