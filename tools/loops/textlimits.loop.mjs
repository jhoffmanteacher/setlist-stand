/*
 * Text from outside never holds up the app (js/chordtext.js, js/chordfix.js, js/pdftext.js, js/names.js, js/setlisttext.js,
 * js/setlistpdf.js): very long and very odd lines are read in a moment, by the page's own modules, with the right answers.
 *
 * textlimits 1  every reader on lines of 200,000 characters (spaces, digits, marks, brackets, accents) answers within the
 *               budget; ordinary chords, keys, capos and file names read as they always did; words millions of points apart
 *               in a PDF do not make millions of spaces
 * textlimits 2  the Paste chords box stays alive after such a paste, and text shared to ChartShark that way opens the box
 */
import {assert, sleep, openShareMenu, throwAway} from './harness.mjs';
import {share} from './pastechords.loop.mjs';

const BUDGET = 2500;                         // ms in the browser for one reader on one line (a few ms to a few hundred when it is right)
const N = 200000;
/* [what, module, the call (on a string s), how the line is made] */
const CASES = [
  ['chords: a long run of spaces', 'chordtext', 'm.readChart(s)', `'C' + ' '.repeat(N) + 'z'`],
  ['chords: a key line with a long run of spaces', 'chordtext', 'm.readChart(s)', `'Key' + ' '.repeat(N) + 'x'`],
  ['chords: a directive with a long run of spaces', 'chordtext', 'm.readChart(s)', `'{title:' + ' '.repeat(N) + 'x'`],
  ['chords: a long run of digits', 'chordtext', 'm.readChart(s)', `'C' + '1'.repeat(48) + 'z\\n' + 'C' + '1'.repeat(N) + 'z'`],
  ['chords: a long run of brackets', 'chordtext', 'm.readChart(s)', `'C' + ')'.repeat(N) + 'z'`],
  ['chords: many blank lines', 'chordtext', 'm.readChart(s)', `'\\n'.repeat(N) + 'x'`],
  ['chords: a long pile of accents', 'chordtext', 'm.readChart(s)', `'a' + '\\u0301\\u0316'.repeat(N / 2)`],
  ['chords: the name line', 'chordtext', 'm.nameFromFirstLine(s)', `' '.repeat(N) + '}'`],
  ['chords: one long chord line, every capo', 'chordtext', `m.bestCapo([{kind:'chords', text:s}], 'C', 0)`, `'C '.repeat(N / 2)`],
  ['chords: a label with a long run of spaces', 'chordtext', 'm.readChart(s)', `'Verse' + ' '.repeat(N) + 'x\\nIntro (x' + ' '.repeat(N) + 'x'`],
  ['chords: brackets full of digits and sus', 'chordtext', 'm.readChart(s)', `('C(' + '1'.repeat(36) + 'x C(' + 'sus4'.repeat(9) + 'x ').repeat(N / 80)`],
  ['chords: chords written together', 'chordtext', 'm.readChart(s)', `('G-'.repeat(19) + 'x |:'.repeat(1) + ':'.repeat(36) + ' ' + '('.repeat(19) + ')'.repeat(20) + 'G ').repeat(N / 120)`],
  ['chords: a line looked at for the message', 'chordtext', 'm.looksLikeChords && m.looksLikeChords(s)', `('Cmaj' + 'x'.repeat(30) + ' G (((((((((((((((((((G))))))))))))))))))) ').repeat(N / 80)`],
  ['chords: long runs with no spaces', 'chordtext', 'm.readChart(s)', `('|G'.repeat(199) + ' ').repeat(N / 399)`],
  ['chords: long runs of brackets and colons', 'chordtext', 'm.readChart(s)', `(('('.repeat(36) + 'H))|').repeat(10) + ' ' + ':'.repeat(399) + ' ').repeat(N / 800)`],
  ['chords: a long run looked at for the message', 'chordtext', 'm.looksLikeChords(s)', `(('|G'.repeat(198) + '|H1 ').repeat(N / 400))`],
  ['chords: the label of a list and of a form', 'chordtext', '(m.readChart(s), m.looksLikeChords(s))', `'Intro (' + ' '.repeat(N) + 'x\\n[intro' + ' '.repeat(N) + 'x\\nform' + ' '.repeat(N) + 'x\\nE' + ' '.repeat(N) + 'x'`],
  ['scan clean-up: spaces', 'chordfix', 'm.fixChartText(s)', `'C' + ' '.repeat(N) + 'C'`],
  ['scan clean-up: digits', 'chordfix', 'm.fixChartText(s)', `'C' + '1'.repeat(N) + 'z'`],
  ['PDF text: a long line', 'pdftext', `m.itemsToText([[{s, x:0, y:100, w:600, fs:10}, {s:'words here', x:0, y:88, w:60, fs:10}]], {drop:['a', 'b']})`, `'a' + ' '.repeat(N) + '-'.repeat(N) + 'z'`],
  ['PDF text: brackets in the title', 'pdftext', `m.itemsToText([[{s, x:0, y:100, w:600, fs:10}]], {drop:['a', 'b']})`, `'('.repeat(N)`],
  ['PDF text: 20,000 pieces with raised sevens', 'pdftext', `m.itemsToText([Array.from({length:20000}, (_, i) => ({s:i % 2 ? '7' : 'G', x:(i % 100) * 6, y:3000 - Math.floor(i / 200) * 14 + (i % 2) * 5, w:5, fs:i % 2 ? 7 : 12}))])`, `''`],
  ['PDF text: 20,000 pieces on one spot', 'pdftext', `m.itemsToText([Array.from({length:20000}, (_, i) => ({s:i % 2 ? '7' : 'G', x:10, y:i * 1e-4, w:5, fs:i % 2 ? 7 : 1e9}))])`, `''`],
  ['PDF text: 60,000 pieces, one line of them small under a line of chords, with words at its end', 'pdftext', `m.itemsToText([s])`, `Array.from({length:30000}, (_, i) => [{s:'G', x:i * 30, y:100, w:6, fs:14}, {s:'7', x:i * 30 + 6, y:88, w:5, fs:10}]).flat().concat([{s:'words', x:9e5, y:88, w:30, fs:10}])`],
  ['file names: spaces', 'names', 'm.splitName(s)', `'C' + ' '.repeat(N) + 'z'`],
  ['search: a long pile of accents', 'names', `m.songMatches({title:s}, 'a b')`, `'a' + '\\u0301\\u0316'.repeat(N / 2)`],
  ['search: long runs of marks typed', 'names', `m.songMatches({title:'a'}, s)`, `"' -.(".repeat(N / 5) + 'é' + ' '.repeat(N) + 'z'`],
  ['setlist PDF: a capo note', 'setlistpdf', 'm.capoOff(s)', `'(' + 'capo '.repeat(N / 5) + 'z'`],
  ['setlist file: numbers', 'setlisttext', `m.planText(s, [{id:'a', song:'a', artist:'b'}])`, `'#1' + ' '.repeat(N) + 'x\\n' + '1 a (capo 2)\\n'.repeat(400)`],
  ['setlist PDF: a tempo note', 'setlistpdf', 'm.stripNote(s)', `'(' + '1'.repeat(N) + 'z'`],
  ['setlist PDF: spaces', 'setlistpdf', 'm.stripNote(s)', `'x' + ' '.repeat(N) + 'z'`],
  ['setlist file', 'setlisttext', `m.planText(s, [{id:'a', song:'a', artist:'b'}])`, `'a - b\\n' + ' - '.repeat(N / 3)`],
];

async function loopReaders(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await s.goto();
    let worst = 0;
    for(const [what, mod, call, make] of CASES){
      /* a string, run by the test tool: the app's own policy (no eval) holds inside the page */
      const run = page.evaluate(`(async () => { const N = ${N}, m = await import('./js/${mod}.js'), s = ${make}; const t = performance.now(); ${call}; return performance.now() - t; })()`);
      run.catch(() => {});
      const ms = await Promise.race([run, sleep(BUDGET + 4000).then(() => Infinity)]);
      assert(ms < BUDGET, `${what}: ${ms === Infinity ? 'no answer' : Math.round(ms) + ' ms'} (the budget is ${BUDGET} ms)`);
      worst = Math.max(worst, ms);
    }
    console.log(`  ${CASES.length} long lines read, the slowest in ${Math.round(worst)} ms`);

    /* the same answers as ever on real charts, written by hand */
    const got = await page.evaluate(async () => {
      const c = await import('./js/chordtext.js'), n = await import('./js/names.js'), pt = await import('./js/pdftext.js'), sp = await import('./js/setlistpdf.js');
      const yes = ['C', 'C6/9', 'Cmaj7', 'E7#9', 'A7(b9)', 'Bb/D', 'F#m7b5', 'Dsus4', 'C**', 'G13', 'Am(add9)', 'Cmaj7#11', 'C/9'], no = ['H', 'Cz', 'Cat', 'C111111', 'Am7x'];
      const r = c.readChart('{title: One}Two}\n{ artist :  The   Testers  }\nKey:     Em\nCapo    2\nVerse   2:\n   C        G   \nwords   here');
      const apart = pt.itemsToText([[{s:'G', x:0, y:100, w:6, fs:10}, {s:'D', x:2e7, y:100, w:6, fs:10}], [{s:'left', x:0, y:100, w:24, fs:10}, {s:'right', x:3e7, y:88, w:30, fs:10}, {s:' ', x:6e7, y:88, w:4e7, fs:10}]]);
      return {yes:yes.filter(t => !c.isChord(t)), no:no.filter(t => c.isChord(t)), title:r.title, artist:r.artist, key:r.key, capo:r.capo, rows:r.rows,
        apart:apart.length, apartWords:apart.replace(/\s+/g, ' ').trim(),
        names:['Radiohead - Creep - Chords (1).pdf', 'Blackbird   in G.pdf', 'Song   OLD', 'Dont Stop - Band'].map(x => n.splitName(x)),
        notes:['Pam (116)', 'Vancouver  (6/8 175)  ', 'Song (Part 2)', 'Miracles (116, faster solo)', '(120)', 'Song [104]'].map(sp.stripNote)};
    });
    assert(!got.yes.length && !got.no.length, `chords misread: not taken ${got.yes}, wrongly taken ${got.no}`);
    assert(got.title === 'One}Two' && got.artist === 'The   Testers' && got.key === 'Dm' && got.capo === 2, 'the heading lines: ' + JSON.stringify([got.title, got.artist, got.key, got.capo]));
    assert(JSON.stringify(got.rows) === JSON.stringify([{kind: 'section', text: 'Verse   2:'}, {kind: 'chords', text: '   C        G'}, {kind: 'words', text: 'words   here'}]), 'the rows: ' + JSON.stringify(got.rows));
    assert(got.apart < 5000 && got.apartWords === 'G D left right', `words far apart made ${got.apart} characters: ${got.apartWords.slice(0, 80)}`);
    assert(JSON.stringify(got.names) === JSON.stringify([{song: 'Creep', artist: 'Radiohead', version: ''}, {song: 'Blackbird', artist: '', version: 'in G'}, {song: 'Song', artist: '', version: 'old'}, {song: 'Band', artist: "Don't Stop", version: ''}]), 'names: ' + JSON.stringify(got.names));
    assert(JSON.stringify(got.notes) === JSON.stringify(['Pam', 'Vancouver', 'Song (Part 2)', 'Miracles', '(120)', 'Song']), 'tempo notes: ' + JSON.stringify(got.notes));
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

/* A box that answers: its pages drawn, and Cancel closes it (after "Throw away this chart?" when the text was typed or pasted). */
async function alive(page, what){
  await page.waitForFunction(() => document.querySelectorAll('.pastebox [data-prev] canvas').length > 0 || !document.querySelector('.pastebox [data-err]').hidden, null, {timeout: 20000})
    .catch(() => { throw new Error(what + ': the box never showed its pages'); });
}

async function loopBox(ctx){
  const s = await ctx.session();
  try{
    const {page} = s;
    await s.goto(); await s.swReady();
    await page.reload(); await s.swReady();
    const long = 'C' + ' '.repeat(150000) + 'z';
    await page.click('#tLib');
    await openShareMenu(page, 'paste');
    await page.locator('.modal.pastebox').waitFor();
    const t0 = Date.now();
    await page.locator('.pastebox [data-text]').fill(long);
    await alive(page, 'a pasted line of spaces');
    assert(Date.now() - t0 < 20000, 'the box took ' + (Date.now() - t0) + ' ms');
    await throwAway(page);
    await page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 5000});

    /* shared to ChartShark, as Android sends it: the box opens with the text */
    for(const text of [long, 'Key' + ' '.repeat(150000) + 'x', 'C' + '1'.repeat(48) + 'z']){
      const r = await share(page, {title: 'A long one', text});
      assert(r.type === 'opaqueredirect', 'the worker did not answer the share with a redirect: ' + JSON.stringify(r));
      await page.goto(s.base + 'index.html?shared=1');
      await page.locator('.modal.pastebox').waitFor({timeout: 20000});
      await alive(page, 'shared text');
      assert((await page.locator('.pastebox [data-text]').inputValue()).length === text.length, 'the box does not hold the shared text');
      await page.click('.pastebox [data-x]');
      await page.waitForFunction(() => !document.querySelector('.modal'), null, {timeout: 5000});
    }
    assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
  } finally { await s.close(); }
}

export const loops = [
  {name: 'textlimits 1: very long and odd lines are read in a moment by every reader, with the same answers as ever', run: loopReaders},
  {name: 'textlimits 2: the Paste chords box stays alive after a very long line, pasted or shared to ChartShark', run: loopBox},
];
