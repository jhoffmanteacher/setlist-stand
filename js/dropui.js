/* The boxes of "send charts with a code": the progress of a send, a get or a Stop sharing, "Your code", "Get charts with a
   code", and the list of codes sent that still work. The work is js/dropsend.js; what arrives is an ordinary share package (js/shareimport.js).
   Nothing talks to the drop-off except inside a tap on Get a code, Get charts or Stop sharing (and the tidying those start),
   and after a scan: a code that the camera found gets the charts as if Get charts were tapped.
   A code goes on the screen, into localStorage `ss-codes` and into the share sheet: never into a toast or the Problem log. */
import {$, esc, toast, modal, busy, armed, swallowSecondTap} from './util.js';
import {explainError} from './errors.js';
import {awakeHold} from './awake.js';
import {readCode, showCode, qrText, MAX_PARTS} from './dropcode.js';
import {qrSvg} from './qr.js';
import {scanCode} from './scan.js';
import {removeDrop} from './drop.js';
import {sendDrop, fetchDrop} from './dropsend.js';
import {importPackage, importRunning} from './shareimport.js';

/* ---------- the codes sent (this tablet only; not in backups) ---------- */
const KEY = 'ss-codes', KEPT = 50;
const okEntry = e => !!e && typeof e === 'object' && typeof e.code === 'string' && /^[0-9A-HJKMNP-TV-Z]{8}$/.test(e.code)
  && typeof e.id === 'string' && /^[0-9a-f]{32}$/.test(e.id) && Number.isInteger(e.parts) && e.parts >= 1 && e.parts <= MAX_PARTS
  && typeof e.label === 'string' && Number.isFinite(e.until);
/* Newest first, only those that still work. Anything may be in storage, so every entry is checked. */
function codes(){
  try{
    const v = JSON.parse(localStorage.getItem(KEY) || '[]'), now = Date.now();
    return Array.isArray(v) ? v.filter(e => okEntry(e) && e.until > now && e.until < now + 48 * 3600e3).slice(0, KEPT) : [];
  }catch(e){ return []; }
}
function keep(list){ try{ localStorage.setItem(KEY, JSON.stringify(list.slice(0, KEPT))); }catch(e){} }

const until = t => { const d = new Date(t); return `${d.toLocaleDateString([], {weekday:'long'})} ${d.toLocaleTimeString([], {hour:'numeric', minute:'2-digit'})}`; };
const whole = n => Math.round(n / 1e6);

/* One send, get or Stop sharing at a time: the progress box, the screen kept on, and Stop turned into an abort. */
let running = false;
async function run(title, first, work){
  running = true;
  const job = busy(title, first), letGo = awakeHold(), ac = new AbortController();
  const watch = setInterval(() => { if(job.stopped) ac.abort(); }, 150);
  let value, error = null;
  try{ value = await work(ac.signal, job); }
  catch(err){ error = err; }
  clearInterval(watch); job.close(); letGo(); running = false;
  return {value, error, stopped:job.stopped};
}

/* Stop sharing takes two taps, and the second counts only AGAIN ms after the first: one quick double tap ends no code.
   Resolves to true when the code no longer works; a failure is written into `line`, the box's own error line. */
const AGAIN = 400, armedAt = new WeakMap();
async function stopSharing(btn, entry, line){
  if(running || (btn.dataset.armed && Date.now() - armedAt.get(btn) < AGAIN)) return false;
  if(!armed(btn)){ armedAt.set(btn, Date.now()); return false; }
  line.hidden = true;
  const {error, stopped} = await run('Ending the code', 'Taking those charts away…', signal => removeDrop(entry.id, entry.parts, {signal}));
  if(error){
    if(stopped) toast('Stopped. That code may still work.');
    else{ line.textContent = explainError(error, 'Could not stop sharing. Try again.'); line.hidden = false; line.scrollIntoView({block:'nearest'}); }
    return false;
  }
  keep(codes().filter(e => e.code !== entry.code));
  toast('Sharing stopped. That code no longer works.');
  return true;
}

/* ---------- send ---------- */
/* Resolves to true when a code was shown. before() is called first when it will be (the box underneath is closed then, so that
   "Your code" gives the focus back to what opened that one). */
export async function sendByCode(blob, label, before = () => {}){
  if(running) return false;
  const {value, error, stopped} = await run('Sending', 'Getting ready…', (signal, job) => sendDrop(blob, {signal,
    say:(done, total) => { if(!job.stopped) job.say(total < 1e6 ? 'Sending…' : `${whole(done)} of ${whole(total)} MB sent`); }}));
  if(stopped){
    if(value) removeDrop(value.id, value.parts).catch(() => {});      // Stop was tapped as the last part arrived
    toast('Stopped. No code was made.'); return false;
  }
  if(error){
    const m = modal(`<h2>Not sent</h2><p>${esc(explainError(error, 'Could not send the charts. Nothing in your library was changed.'))}</p><div class="btns"><button class="pri" data-x>OK</button></div>`);
    m.querySelector('[data-x]').onclick = () => m.remove();
    return false;
  }
  const entry = {code:value.code, id:value.id, parts:value.parts, label:String(label).slice(0, 200), until:value.until};
  keep([entry, ...codes()]);                           // kept before it shows: a closed app must not lose it
  before();
  codeBox(entry);
  return true;
}

function codeBox(entry){
  const shown = showCode(entry.code), when = until(entry.until);
  const message = `Charts for you: ${entry.label}. Open ChartShark, tap the menu (☰), then Get charts with a code, and type ${shown}. It works until ${when}. If your menu does not have that line, update ChartShark first: open it with internet, wait a minute and tap "Updated. Tap to reload".`;
  const canShare = !!navigator.share, canCopy = !!(navigator.clipboard && navigator.clipboard.writeText);
  const m = modal(`<h2>Your code</h2><div class="codetop"><div class="qrbox" data-qr></div><p class="dropcode" data-code>${esc(shown)}</p></div>
    <p>On the other tablet: open ChartShark, tap the menu (☰), then <b>Get charts with a code</b>. Type the code, or tap <b>Scan</b> and point it at this screen.</p>
    <p class="hint">Scan it inside ChartShark, not with the camera app. Not in their menu? They need to update first: open ChartShark with internet and tap "Updated. Tap to reload".</p>
    <p class="hint">Works until ${esc(when)}, for anyone who has it. To see it again: Menu, Get charts with a code.</p>
    <p class="hint warnline" role="alert" data-err hidden></p>
    <div class="btns"><button data-stop>Stop sharing</button>${canShare || canCopy ? `<button data-sendcode>${canShare ? 'Send the code…' : 'Copy the code'}</button>` : ''}<button class="pri" data-x>Done</button></div>`);
  m.classList.add('codebox');
  const letGo = awakeHold(), remove = m.remove;         // the other tablet is looking at this screen: it must not go dark
  m.remove = () => { remove(); letGo(); };
  const qr = m.querySelector('[data-qr]');              // its place is kept until the picture is drawn; the letters work without it
  qrSvg(qrText(entry.code)).then(svg => { qr.innerHTML = svg; }, () => { qr.remove(); });
  m.querySelector('[data-x]').onclick = () => m.remove();
  const stop = m.querySelector('[data-stop]');
  stop.onclick = async () => { if(await stopSharing(stop, entry, m.querySelector('[data-err]'))) m.remove(); };
  const send = m.querySelector('[data-sendcode]');
  if(!send) return m;
  const failed = () => toast("Couldn't send it from here. Write the code down, or read it out.");
  const copy = (text, done) => { if(canCopy) navigator.clipboard.writeText(text).then(() => toast(done), failed); else failed(); };
  let sending = false;                                 // share() throws while a share sheet is already open
  send.onclick = () => {
    if(!canShare){ copy(shown, 'Copied'); return; }
    if(sending) return;
    sending = true;
    let p;                                             // called in the tap itself, with no wait before it: the browser insists
    try{ p = navigator.share({text:message}); }
    catch(e){ p = Promise.reject(e); }
    p.then(() => { sending = false; }, e => {
      sending = false;
      if(!e || e.name !== 'AbortError') copy(message, 'Message copied. Paste it into a text or email.');
    });
  };
  return m;
}

/* ---------- get ---------- */
export function openGetCode(){
  if(document.querySelector('.modal.getcode')) return;
  const sent = codes();
  const rows = sent.map(e => `<div class="mrow"><div class="sent"><div class="mname">${esc(e.label)}</div><div class="hint"><b>${esc(showCode(e.code))}</b> until ${esc(until(e.until))}</div></div><div class="acts"><button data-showcode="${esc(e.code)}">Show</button><button data-stopcode="${esc(e.code)}">Stop sharing</button></div></div>`).join('');
  const m = modal(`<h2>Get charts with a code</h2><label class="fld"><span>The code, like KX4P-7MTR</span><input type="text" data-codein autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go"></label>
    <p class="hint">Or tap Scan and point the camera at the QR code on the other screen.</p>
    <p class="hint warnline" role="alert" data-err hidden></p>${rows ? `<div class="codes"><h3>Codes you sent</h3>${rows}</div>` : ''}
    <div class="btns"><button data-x>Cancel</button><button data-scan>Scan</button><button class="pri" data-ok>Get charts</button></div>`);
  m.classList.add('getcode');
  const input = m.querySelector('[data-codein]'), err = m.querySelector('[data-err]'), ok = m.querySelector('[data-ok]');
  const say = text => { err.textContent = text; err.hidden = false; input.focus(); };
  input.oninput = () => { err.hidden = true; };
  input.onkeydown = e => { if(e.key === 'Enter'){ e.preventDefault(); ok.click(); } };
  m.querySelector('[data-x]').onclick = () => m.remove();
  for(const b of m.querySelectorAll('[data-showcode]')){
    const entry = sent.find(e => e.code === b.dataset.showcode);
    b.onclick = () => { if(running) return; m.remove(); swallowSecondTap(codeBox(entry)); };     // closed first: the focus goes on to the menu button
  }
  let scanning = false;
  m.querySelector('[data-scan]').onclick = async () => {
    if(running || scanning) return;
    scanning = true; err.hidden = true;
    const code = await scanCode(m);                     // called in the tap itself: the camera is asked for at once
    scanning = false;
    if(!m.isConnected) return;
    if(!code){ input.focus(); return; }
    input.value = showCode(code);
    ok.click();
  };
  for(const b of m.querySelectorAll('[data-stopcode]')){
    const entry = sent.find(e => e.code === b.dataset.stopcode);
    b.onclick = async () => {
      if(!(await stopSharing(b, entry, err))) return;
      const list = m.querySelector('.codes');
      b.closest('.mrow').remove();
      if(list && !list.querySelector('.mrow')) list.remove();
      input.focus();
    };
  }
  ok.onclick = async () => {
    if(running) return;
    err.hidden = true;
    const code = readCode(input.value);
    if(!code){ say('That does not look like a code. It is 8 letters and numbers, like KX4P-7MTR.'); return; }
    const BUSY = 'An import is still running. Try again when it has finished.';      // importPackage's own words, before any download
    if(importRunning()){ toast(BUSY); return; }
    const {value, error, stopped} = await run('Getting the charts', 'Looking for that code…', (signal, job) => fetchDrop(code, {signal,
      say:(done, total) => { if(!job.stopped) job.say(total < 1e6 ? 'Getting them…' : `${Math.min(whole(done), whole(total))} of about ${whole(total)} MB`); }}));
    if(stopped){ input.focus(); return; }
    if(error){ say(explainError(error, 'Something went wrong while getting the charts. Nothing was changed.')); return; }
    m.remove();
    if(!document.activeElement || document.activeElement === document.body){ const b = $('#menuBtn'); if(b) b.focus(); }
    await importPackage(value);
  };
}
