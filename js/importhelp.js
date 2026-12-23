/* Menu -> Import -> From a website or another app: how to get chords and PDFs from a browser into ChartShark, on Android and on
   iPad, with the two iPad Shortcuts' setup steps and a Copy button for the chords Shortcut's script. Words only: nothing
   here reads or fetches anything. docs/SHARE-AND-PASTE.md says the same for reading outside the app (the pastechords loop
   checks that its script is CHORDS_SCRIPT, character for character).

   Why the iPad PDF route goes through Files and not Google Drive: the app's Drive permission (drive.file) lets it see only
   files it made itself, so a PDF a Shortcut saves into the ChartShark folder in Drive would never reach a sync. */
import {modal, toast, esc} from './util.js';

export const CHORDS_SCRIPT = `var text = String(window.getSelection() || '').trim();
if (!text) {
  var best = '';
  document.querySelectorAll('pre').forEach(function (p) {
    var t = p.innerText || '';
    if (t.length > best.length) best = t;
  });
  text = best;
}
completion(text ? '{title: ' + document.title + '}\\n' + text : '');`;

export const INBOX_FOLDER = 'ChartShark Inbox';

const html = () => `<h2>From a website or another app</h2>
<p class="hint">ChartShark never opens chord sites itself. It takes what you copy or share from the page you are looking at.</p>
<details class="howto" open><summary>Android</summary>
<ul>
<li><b>Chords:</b> on the page, select the chords and words, tap <b>Share</b>, then <b>ChartShark</b>. They open in Paste chords; check the song's name.</li>
<li><b>A PDF:</b> Share it to <b>ChartShark</b> from Files, Chrome's Downloads, Gmail, or Drive (<b>Send a copy</b>). ChartShark names it and adds it when you tap Add. Sharing a PDF that is open in Chrome may send only its address: download it first.</li>
<li>No ChartShark in the Share list? Install it from Chrome's menu (<b>Add to Home screen</b>), or remove it and install it again.</li>
</ul></details>
<details class="howto" open><summary>iPad: chords</summary>
<p>Easiest: select the chords, <b>Copy</b>, then here: Menu (☰, top left) → <b>Import</b> → <b>Paste chords</b> → <b>Paste</b>.</p>
<p>Or set up the <b>Chords to ChartShark</b> Shortcut once, so Share in Safari copies the chords and the song's name for you:</p>
<ol>
<li>Settings → Apps → Shortcuts → Advanced: turn on <b>Allow Running Scripts</b> (iPadOS 16 and 17: Settings → Shortcuts → Advanced).</li>
<li>Shortcuts app → <b>+</b>. Name it <b>Chords to ChartShark</b>. In its details (ⓘ) turn on <b>Show in Share Sheet</b>. Then tap the top line (<b>Receive … from Share Sheet</b>) and tick only <b>Safari web pages</b>.</li>
<li>Add <b>Run JavaScript on Web Page</b>. Delete the example code and paste the script (tap Copy script below).</li>
<li>Add <b>Copy to Clipboard</b>, then <b>Show Notification</b>: <i>Chords copied. In ChartShark: Menu, Import, Paste chords, Paste.</i></li>
</ol>
<pre class="howtoscript">${esc(CHORDS_SCRIPT)}</pre>
<div class="howtobtns"><button type="button" data-copyscript>Copy script</button></div>
<p class="hint">To use it: Safari → Share → <b>Chords to ChartShark</b> (the first time, tap <b>Allow</b>), then open ChartShark → Menu (☰, top left) → Import → Paste chords → Paste. A Shortcut can't open ChartShark for you (it would open Safari's own copy, which has no library).</p>
</details>
<details class="howto" open><summary>iPad: PDFs</summary>
<p>Without setup: Share → <b>Save to Files</b>, then here: Menu (☰, top left) → <b>Import</b> → <b>PDFs from Files</b>.</p>
<p>Or set up the <b>PDF to ChartShark</b> Shortcut once, so every PDF goes to one folder in one tap:</p>
<ol>
<li>Files app → iCloud Drive (or On My iPad): make a folder named <b>${INBOX_FOLDER}</b>.</li>
<li>Shortcuts app → <b>+</b>. Name it <b>PDF to ChartShark</b>. In its details (ⓘ) turn on <b>Show in Share Sheet</b>. Then tap the top line (<b>Receive … from Share Sheet</b>) and tick only <b>PDFs</b> and <b>Files</b>.</li>
<li>Add <b>Save File</b>. Turn <b>Ask Where to Save</b> off and pick the <b>${INBOX_FOLDER}</b> folder.</li>
<li>Add <b>Show Notification</b>: <i>Saved. In ChartShark: Menu, Import, PDFs from Files.</i></li>
</ol>
<p class="hint">To use it: open the PDF in Safari (or Mail, or Files) → Share → <b>PDF to ChartShark</b>. Then ChartShark → Menu (☰, top left) → Import → <b>PDFs from Files</b> → ${INBOX_FOLDER}, and pick them (Select lets you take several). ChartShark can't empty the folder: delete the PDFs there in Files once they are added (if you pick one again, ChartShark asks before adding it twice).</p>
<p class="hint">Google Drive can't be the drop-off: ChartShark's Drive permission only lets it see the files it saved there itself.</p>
</details>
<div class="btns"><button type="button" class="pri" data-x>Done</button></div>`;

export function openImportHelp(){
  return new Promise(res => {
    const m = modal(html());
    m.classList.add('importhelp');
    const done = () => { m.remove(); res(); };
    m.querySelector('[data-x]').onclick = done;
    const copy = m.querySelector('[data-copyscript]');
    if(!(navigator.clipboard && navigator.clipboard.writeText)) copy.hidden = true;
    copy.onclick = async () => {
      try{ await navigator.clipboard.writeText(CHORDS_SCRIPT); toast('Script copied. Paste it into Run JavaScript on Web Page.'); }
      catch(e){ toast('The browser did not let ChartShark copy. Touch and hold the script above, then Select All and Copy.'); }
    };
    m.firstElementChild.focus();
  });
}
