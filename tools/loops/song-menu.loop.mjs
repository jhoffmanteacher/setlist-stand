/*
 * The song row's one ⋯ button (Jonathan, 2026-11-23). Each Library row is the title and ONE button that opens a menu with every
 * action the row used to show as its own button. Read from the SCREEN, in a library made from a backup built here:
 *  - a row holds exactly one button besides the title button, named "Actions for <title>" (the title is escaped: a title with quotes and
 *    tags cannot add an attribute or an element); the button is the same size on a short and a very long title and is centred on the row
 *  - a long title is never cut: the whole text is in the page, wraps inside the row and does not run under the ⋯ button
 *  - the menu lists Edit, Copy, New version, Reformat, Archive, Delete for a live song and Restore, Delete for an archived one (no Reformat or New version); Cancel and
 *    Escape close it and give the focus back to the ⋯ button, and change nothing
 *  - Delete is two steps: the menu item changes nothing, the confirm's Cancel (and Escape) change nothing, its Delete deletes (the song
 *    becomes a deletion marker, its PDF goes), and the focus is not left on the page body
 *  - Archive then Restore through the menu move the song between the lists; Edit through the menu opens the same form as before
 *  - the menu's layout (Jonathan, 2026-12-25): two columns in a window wide and tall enough, read left to right then down, one column on a
 *    phone either way up; every item and Cancel on screen with no scrolling; Delete's words red (4.5:1, dark and light), nothing else;
 *    the other menus (☰, Import, a setlist's More) keep one column and no red
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {FIX, TMP, assert, sha256, idbAll, snapshot, diff, restoreZip, JSZip, openAppMenu} from './harness.mjs';
import {openSongMenu, songAct, answerDelete} from './songrow.mjs';

const LONG = 'A very long song title ' + 'that keeps going and going '.repeat(3) + 'Supercalifragilisticexpialidocious_and_one_more_very_long_unbroken_word "quoted" <b>bold</b>';
const SONGS = [
  {song: LONG, artist: 'Long Artist', version: '', archived: false},
  {song: 'Short', artist: 'Band', version: '', archived: false},
  {song: 'Put Away', artist: 'Band', version: 'old', archived: true},
];
const titleOf = s => s.song + (s.version ? ` (${s.version})` : '') + (s.artist ? ` - ${s.artist}` : '');

async function backupFile(sets = []){
  const zip = new JSZip(), base = fs.readFileSync(path.join(FIX, 'one-page.pdf')), tag = Date.now().toString(36), songs = [];
  SONGS.forEach((x, i) => {
    const id = `smn${i}x${tag}`, bytes = Buffer.concat([base, Buffer.from(`\n% song menu ${i}\n`)]);
    zip.file(`files/${id}.pdf`, bytes);
    songs.push({id, title: titleOf(x), song: x.song, artist: x.artist, version: x.version, archived: x.archived, pages: 1, hash: sha256(bytes), added: 1700000000000 + i, updated: 1700000000000 + i});
  });
  zip.file('library.json', JSON.stringify({app: 'setlist-stand', version: 2, saved: new Date().toISOString(), songs, sets: sets.map(x => ({...x, items: [{type: 'song', id: songs[1].id}]})), ink: {}}));
  const f = path.join(TMP, 'song-menu-backup.zip');
  await fsp.writeFile(f, await zip.generateAsync({type: 'nodebuffer'}));
  return f;
}
const labelsOf = page => page.$$eval('.modal.menubox [data-item]', bs => bs.map(b => b.dataset.item));
const closeMenu = async (page, how) => {
  if(how === 'cancel') await page.click('.modal.menubox [data-x]'); else await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 5000});
};
const focusOn = page => page.evaluate(() => { const a = document.activeElement; return a ? (a.dataset.songmenu ? 'songmenu:' + a.dataset.songmenu : a.tagName + (a.id ? '#' + a.id : '')) : null; });

async function loopSongMenu(ctx){
  const f = await backupFile();
  const s = await ctx.session();
  try{
    const {page} = s;
    await page.setViewportSize({width: 820, height: 1180});
    await s.goto();
    await restoreZip(page, f);
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 2, null, {timeout: 10000});
    const recs = await idbAll(page, 'songs'), idOf = x => Object.values(recs).find(r => r.title === titleOf(x)).id;
    const longId = idOf(SONGS[0]), shortId = idOf(SONGS[1]), oldId = idOf(SONGS[2]);

    /* the row: one button beside the title button; named; the title whole and inside the row; the button the same everywhere */
    const rows = await page.$$eval('#libList li.row', lis => lis.map(li => {
      const main = li.querySelector('.main'), more = li.querySelector('[data-songmenu]'), r = li.getBoundingClientRect(), mr = main.getBoundingClientRect(), br = more.getBoundingClientRect();
      return {buttons: li.querySelectorAll('button').length, acts: !!li.querySelector('.acts'), label: more.getAttribute('aria-label'), id: more.dataset.songmenu, text: li.querySelector('.t').textContent,
        mainW: mr.width, mainRight: mr.right, moreLeft: br.left, moreW: br.width, moreH: br.height, centred: Math.abs((br.top + br.height / 2) - (r.top + r.height / 2)),
        rowH: r.height, extra: [...li.querySelectorAll('[data-x], [style], [onclick]')].length, tall: li.querySelector('.t').getBoundingClientRect().height};
    }));
    assert(rows.length === 2, 'rows: ' + rows.length);
    for(const r of rows){
      assert(r.buttons === 2 && !r.acts, `a row has ${r.buttons} buttons / .acts ${r.acts}`);
      assert(r.label === 'Actions for ' + r.text, `the ⋯ button is named ${JSON.stringify(r.label)}`);
      assert(r.extra === 0, 'a title made an attribute or an element: ' + JSON.stringify(r.text));
      assert(r.mainRight <= r.moreLeft + 0.5, `the title runs under the ⋯ button (${r.mainRight} > ${r.moreLeft})`);
      assert(r.moreW >= 44 && r.moreH >= 44, `the ⋯ button is too small: ${r.moreW} x ${r.moreH}`);
      assert(r.centred <= 1.5, `the ⋯ button is ${r.centred}px off the middle of its row`);
    }
    const long = rows.find(r => r.id === longId), short = rows.find(r => r.id === shortId);
    assert(long.text === titleOf(SONGS[0]), 'the long title is not whole on the screen: ' + long.text);
    assert(long.moreW === short.moreW && long.moreH === short.moreH, `the ⋯ button changes size with the title: ${long.moreW}x${long.moreH} / ${short.moreW}x${short.moreH}`);
    assert(long.tall > short.tall * 1.5, 'the long title did not wrap onto more lines');
    console.log(`    song menu: at 820 px the title has ${Math.round(long.mainW)} px; ⋯ button ${long.moreW}x${long.moreH}; long title ${long.text.length} characters`);

    const before = await snapshot(page);
    /* the menu: items, title, Cancel / Escape, focus back, nothing changed */
    await openSongMenu(page, shortId);
    assert((await labelsOf(page)).join() === 'edit,addset,share,copy,capo,newversion,reformat,archive,del', 'live menu: ' + (await labelsOf(page)).join());
    assert((await page.textContent('.modal.menubox h2')) === 'Short - Band', 'menu title: ' + await page.textContent('.modal.menubox h2'));
    await closeMenu(page, 'cancel');
    assert((await focusOn(page)) === 'songmenu:' + shortId, 'after Cancel the focus is on ' + await focusOn(page));
    await openSongMenu(page, longId);
    assert(/…$/.test(await page.textContent('.modal.menubox h2')), 'a long title is cut with … in the menu heading');
    await closeMenu(page, 'escape');
    assert((await focusOn(page)) === 'songmenu:' + longId, 'after Escape the focus is on ' + await focusOn(page));
    await page.check('#showArch'); await page.waitForSelector('#libList h2');
    await openSongMenu(page, oldId);
    assert((await labelsOf(page)).join() === 'restore,del', 'archived menu: ' + (await labelsOf(page)).join());
    await closeMenu(page, 'cancel');
    await page.uncheck('#showArch');
    assert(diff(before, await snapshot(page)).length === 0, 'opening and closing menus changed the library');

    /* Delete: the item, then the question. Nothing is written until its Delete. */
    await songAct(page, 'del', shortId);
    assert((await page.textContent('.modal.delask h2')).startsWith('Delete Short'), 'delete question: ' + await page.textContent('.modal.delask h2'));
    assert(diff(before, await snapshot(page)).length === 0, 'the Delete menu item alone changed the library');
    await answerDelete(page, false);
    assert(diff(before, await snapshot(page)).length === 0, 'Cancel on the delete question changed the library');
    /* a quick second tap on the menu's Delete must not land on the question's Delete: checked in the same turn as the first tap, so no timing is involved */
    await openSongMenu(page, shortId);
    const armedAtOnce = await page.evaluate(() => { document.querySelector('.modal.menubox [data-item=del]').click(); const ok = document.querySelector('.modal.delask [data-ok]'); return !!ok && ok.disabled; });
    assert(armedAtOnce, 'the delete question\'s Delete button works the moment it appears: a double tap on the menu\'s Delete would delete');
    await page.waitForFunction(() => { const ok = document.querySelector('.modal.delask [data-ok]'); return ok && !ok.disabled; }, null, {timeout: 3000});
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 5000});
    assert(diff(before, await snapshot(page)).length === 0, 'Escape on the delete question changed the library');
    await songAct(page, 'del', shortId);
    await answerDelete(page, true);
    await page.waitForFunction(id => !document.querySelector(`[data-songmenu="${id}"]`), shortId, {timeout: 5000});
    const after = await idbAll(page, 'songs'), files = await idbAll(page, 'files');
    assert(after[shortId] && after[shortId].deleted === true, 'no deletion marker for the deleted song: ' + JSON.stringify(after[shortId]));
    assert(!files[shortId], 'the deleted song kept its PDF');
    assert(long.id === longId && after[longId] && !after[longId].deleted, 'another song was touched by the delete');
    assert((await focusOn(page)) !== 'BODY', 'after the delete the focus is on the page body');

    /* Archive and Restore, Edit */
    await songAct(page, 'archive', longId);
    await page.waitForFunction(() => !document.querySelector('#libList li.row'), null, {timeout: 5000});
    assert((await idbAll(page, 'songs'))[longId].archived === true, 'Archive did not archive');
    await page.check('#showArch'); await page.waitForSelector('#libList h2');
    await songAct(page, 'restore', longId);
    await page.waitForFunction(id => { const li = document.querySelector(`[data-songmenu="${id}"]`)?.closest('li'); return li && !/Archived/.test(li.querySelector('.s').textContent); }, longId, {timeout: 5000});
    assert((await idbAll(page, 'songs'))[longId].archived === false, 'Restore did not restore');
    await songAct(page, 'edit', longId);
    await page.waitForSelector('.modal input[data-k=song]');
    assert((await page.inputValue('.modal input[data-k=song]')) === SONGS[0].song, 'Edit opened with the wrong title');
    await page.click('.modal [data-x]');
    await page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 5000});
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* What the open song menu looks like: its items' boxes in page order, the box, and whether anything in it needs a scroll. */
const menuShape = page => page.evaluate(() => {
  const m = document.querySelector('.modal.menubox'), box = m.querySelector('.box'), rect = e => { const r = e.getBoundingClientRect(); return {l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width}; };
  return {cls: m.className, box: rect(box), scroll: box.scrollHeight - box.clientHeight, vw: innerWidth, vh: innerHeight,
    items: [...box.querySelectorAll('[data-item]')].map(e => ({id: e.dataset.item, ...rect(e)})), cancel: rect(box.querySelector('[data-x]'))};
});
function checkShape(d, columns, ids, at){
  assert(d.items.map(i => i.id).join() === ids, `${at}: items ${d.items.map(i => i.id).join()}`);
  const lefts = [...new Set(d.items.map(i => Math.round(i.l)))].sort((a, b) => a - b);
  assert(lefts.length === columns, `${at}: ${lefts.length} column(s), expected ${columns}`);
  const read = [...d.items].sort((a, b) => Math.round(a.t) - Math.round(b.t) || a.l - b.l).map(i => i.id).join();
  assert(read === ids, `${at}: reading row by row gives ${read}`);
  if(columns === 2){
    assert(d.items.every(i => Math.abs(i.w - d.items[0].w) <= 1), `${at}: the two columns are not equal`);
    for(let i = 0; i + 1 < d.items.length; i += 2) assert(Math.abs(d.items[i].t - d.items[i + 1].t) <= 1 && Math.abs(d.items[i].b - d.items[i + 1].b) <= 1, `${at}: a row does not stretch: ${d.items[i].id}, ${d.items[i + 1].id}`);
  }
  assert(d.box.l >= 0 && d.box.r <= d.vw + 0.5 && d.box.t >= 0 && d.box.b <= d.vh + 0.5, `${at}: the box is off the window`);
}
const allInView = (d, at) => {
  assert(d.scroll <= 0, `${at}: the box scrolls by ${d.scroll} px`);
  for(const i of [...d.items, {id: 'Cancel', ...d.cancel}]) assert(i.t >= d.box.t - 0.5 && i.b <= d.box.b + 0.5 && i.l >= d.box.l - 0.5 && i.r <= d.box.r + 0.5 && i.b <= d.vh + 0.5, `${at}: ${i.id} is not on screen`);
};
/* Every item's label and hint colour, and the background it sits on. */
const menuColours = page => page.evaluate(() => [...document.querySelectorAll('.modal.menubox [data-item]')].map(b => {
  const rgb = c => c.match(/[\d.]+/g).map(Number);
  return {id: b.dataset.item, danger: b.classList.contains('danger'), word: rgb(getComputedStyle(b.querySelector('b')).color), bg: rgb(getComputedStyle(b).backgroundColor), border: getComputedStyle(b).borderTopColor};
}));
const contrast = (a, b) => { const L = c => { const [r, g, bl] = c.slice(0, 3).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * bl; }; const x = L(a), y = L(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
const isRed = ([r, g, b]) => r > 150 && r > g * 1.5 && r > b * 1.5;
const LIVE = 'edit,addset,share,copy,capo,newversion,reformat,archive,del';

async function loopLayout(ctx){
  const f = await backupFile([{id: 'smnset', name: 'Menu Gig', colls: [], created: 1700000000000, updated: 1700000000000}]);
  const s = await ctx.session();
  try{
    const {page} = s;
    await s.goto();
    await restoreZip(page, f);
    await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 2, null, {timeout: 10000});
    const recs = await idbAll(page, 'songs'), idOf = x => Object.values(recs).find(r => r.title === titleOf(x)).id;
    const shortId = idOf(SONGS[1]), oldId = idOf(SONGS[2]);
    for(const [w, h, columns] of [[1280, 800, 2], [800, 1280, 2], [412, 915, 1], [915, 412, 1]]){
      const at = `${w}x${h}`;
      await page.setViewportSize({width: w, height: h});
      await openSongMenu(page, shortId);
      let d = await menuShape(page);
      checkShape(d, columns, LIVE, at);
      if(columns === 2) allInView(d, at);
      await closeMenu(page, 'cancel');
      await page.check('#showArch'); await page.waitForSelector('#libList h2');
      await openSongMenu(page, oldId);
      d = await menuShape(page);
      checkShape(d, columns, 'restore,del', `${at} archived`);
      allInView(d, `${at} archived`);
      await closeMenu(page, 'cancel');
      await page.uncheck('#showArch');
    }
    await page.setViewportSize({width: 1280, height: 800});
    for(const colorScheme of ['dark', 'light']){
      await page.emulateMedia({colorScheme});
      await openSongMenu(page, shortId);
      const c = await menuColours(page), del = c.find(x => x.id === 'del'), other = c.find(x => x.id === 'archive');
      const ratio = contrast(del.word, del.bg);
      console.log(`    song menu layout: ${colorScheme}: Delete rgb(${del.word}) on rgb(${del.bg}) = ${ratio.toFixed(2)}:1`);
      assert(del.danger && isRed(del.word), `${colorScheme}: Delete's words are not red: ${del.word}`);
      assert(ratio >= 4.5, `${colorScheme}: Delete reads at ${ratio.toFixed(2)}:1`);
      assert(String(del.bg) === String(other.bg) && del.border === other.border, `${colorScheme}: Delete has a red fill or border`);
      assert(c.every(x => x.id === 'del' || (!x.danger && !isRed(x.word))), `${colorScheme}: another item is red`);
      await closeMenu(page, 'escape');
    }
    /* Delete still asks first, and still offers Archive */
    const before = await snapshot(page);
    await songAct(page, 'del', shortId);
    await page.locator('.modal.delask').waitFor();
    assert(await page.locator('.modal.delask button', {hasText: /Archive/}).count() === 1, 'the delete question no longer offers Archive');
    await answerDelete(page, false);
    assert(diff(before, await snapshot(page)).length === 0, 'the delete question wrote something');
    /* the other menus */
    const plain = async name => {
      const d = await page.$eval('.modal.menubox:last-of-type', m => ({cols: m.classList.contains('cols2'), red: m.querySelectorAll('.danger').length, lefts: new Set([...m.querySelectorAll('[data-item]')].map(e => Math.round(e.getBoundingClientRect().left))).size}));
      assert(!d.cols && !d.red && d.lefts === 1, `${name}: ${JSON.stringify(d)}`);
      await closeMenu(page, 'escape');
    };
    await openAppMenu(page); await plain('the app menu');
    await openAppMenu(page, 'import'); await page.locator('.modal.menubox:not(.side)').waitFor(); await plain('Import');
    await page.click('#tSets'); await page.click('#view [data-set="smnset"]'); await page.click('#view [data-setmenu]');
    await page.locator('.modal.menubox').waitFor(); await plain('a setlist\'s More');
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

export const loops = [
  {name: 'song menu layout: two columns where there is room, one on a phone, Delete in red, other menus unchanged', run: loopLayout},
  {name: 'song menu: one ⋯ button per row, a long title whole beside it, the menu, Delete as menu item then confirm, focus', run: loopSongMenu},
];
