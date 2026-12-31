/* The "Scan the QR code" box: reads another tablet's QR code with the camera, or from a photo taken with the tablet's own camera
   app (iPadOS has bugs that leave a live camera black, so the live picture is never the only way). Only a ChartShark code is taken
   (readQr); what any other QR code says is never shown, logged or put into the page. Nothing leaves the tablet here.

   The camera's life has one owner, this box. `gen` counts the starts and stops: whatever was asked for under an older number
   (a permission answer, a play(), a look, a photo being read) is stopped or dropped when it arrives. stop() is the only place
   the camera is turned off, and every way of closing the box goes through its m.remove(), which calls it. */
import {modal, swallowSecondTap} from './util.js';
import {awakeHold} from './awake.js';
import {readQr} from './dropcode.js';

/* ms: between two looks; for a picture to come once the camera was allowed, and then for a code to be found in it before Try the
   camera again is offered too; the "not from ChartShark" line. A loop makes them short. */
export const times = {look:120, start:8000, note:2500};

const FRAME = 960, PHOTO = [1200, 2400];                 // longest side a camera frame, and a photo, are read at
const TILE = 1300, LAP = 300;                            // a photo larger than TILE is read in pieces that overlap, so none takes long

/* Where the pieces of a side of `length` px start: at most TILE long each, neighbours sharing at least LAP. */
function starts(length){
  if(length <= TILE) return [0];
  const n = Math.ceil((length - LAP) / (TILE - LAP));
  return Array.from({length:n}, (_, i) => Math.round(i * (length - TILE) / (n - 1)));
}

const STARTING = 'Starting the camera…', POINT = 'Point the camera at the QR code on the other screen.';
const NOT_OURS = 'That QR code is not from ChartShark.';
const NOTHING = 'No code found yet. Hold it closer, try the camera again, or take a photo.';
const NO_READER = 'The QR reader could not be loaded. Try again, or go back and type the code.';
const NOT_ALLOWED = "ChartShark is not allowed to use the camera. Allow it in this device's settings, take a photo, or go back and type the code.";
const NONE = 'No camera was found. Go back and type the code.';
const IN_USE = 'Another app is using the camera. Close it and try again, or go back and type the code.';
const DEAD = 'The camera did not start. Try again, take a photo, or go back and type the code.';
const ERRORS = {NotAllowedError:NOT_ALLOWED, SecurityError:NOT_ALLOWED, NotFoundError:NONE, OverconstrainedError:NONE, NotReadableError:IN_USE, AbortError:IN_USE};

const loadImage = url => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url; });

/* The vendored decoder. A load that failed is forgotten, so that the next start or photo asks for it again. */
let decoder = null, failed = 0;
/* Chrome before 156 remembers a failed import until the page reloads, so the next try asks by another address. */
const load = () => decoder || (decoder = import('../vendor/qr/decode.js' + (failed ? '?again=' + failed : '')).catch(e => { decoder = null; failed++; throw e; }));

let open = null;                                         // the one box's promise

/* Resolves to a code (8 characters), or null when the box was closed. Call it inside a tap. `under`: the box this one opens over. */
export function scanCode(under){
  if(open) return open;
  return open = new Promise(done => {
    const m = modal(`<h2>Scan the QR code</h2><div class="scanview"><video data-cam playsinline muted autoplay></video></div>
      <p class="hint" role="status" data-say></p><p class="hint warnline" role="alert" data-err hidden></p>
      <input type="file" accept="image/*" capture="environment" hidden data-photofile>
      <div class="againrow"><button data-again hidden>Try the camera again</button></div>
      <div class="btns"><button data-x>Cancel</button><button data-photo>Take a photo</button></div>`);
    m.classList.add('scanbox');
    m.firstElementChild.focus();                         // not the hidden file field: Escape must reach the box
    const video = m.querySelector('[data-cam]'), line = m.querySelector('[data-say]'), err = m.querySelector('[data-err]');
    const file = m.querySelector('[data-photofile]'), again = m.querySelector('[data-again]');
    video.muted = true;                                  // the attribute alone does not mute a video made from text
    const canvas = document.createElement('canvas');     // one, reused for every frame and photo
    const hasCamera = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    const letGo = awakeHold();
    let gen = 0, stream = null, starting = false, closed = false, found = null, resume = false, stuck = false;
    let lookTimer = 0, watchTimer = 0, noteTimer = 0, quietTimer = 0;

    const say = text => { if(line.textContent !== text) line.textContent = text; };   // unchanged text is not read out again
    const idle = () => stuck ? NOTHING : POINT;
    /* The box follows the camera: off (no picture, Try again offered) or starting/live. Try again is offered on a live camera too
       once it has found nothing for a while (`stuck`): the picture may be black or frozen. */
    const show = () => {
      const off = !stream && !starting;
      m.classList.toggle('camoff', off);
      again.hidden = !(off || stuck) || !hasCamera;
    };

    function stop(){
      gen++; starting = false;
      clearTimeout(lookTimer); clearTimeout(watchTimer); clearTimeout(noteTimer); clearTimeout(quietTimer);
      lookTimer = watchTimer = noteTimer = quietTimer = 0; stuck = false;
      if(stream){ for(const t of stream.getTracks()){ t.onended = null; t.stop(); } stream = null; }
      video.srcObject = null;
      say('');
      show();
    }
    function fail(text){
      stop();
      err.textContent = text; err.hidden = false;
      err.scrollIntoView({block:'nearest'});
    }
    async function start(){
      if(closed || starting || stream) return;
      err.hidden = true;
      if(!hasCamera){ fail(DEAD); return; }
      if(document.visibilityState === 'hidden'){ resume = true; show(); return; }   // starts when the page is shown
      const reader = load();                             // fetched while the camera is being asked for
      reader.catch(() => {});                            // look() says what failed
      const my = ++gen;
      starting = true; say(STARTING); show();
      let got;
      try{
        got = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}, width:{ideal:1280}, height:{ideal:720}}, audio:false});
      }catch(e){
        if(my === gen) fail((e && ERRORS[e.name]) || DEAD);
        return;
      }
      if(my !== gen){ for(const t of got.getTracks()) t.stop(); return; }   // closed, hidden or started again while it was asking
      stream = got; starting = false;
      for(const t of got.getTracks()) t.onended = () => { if(my === gen) fail(DEAD); };
      watchTimer = setTimeout(() => { if(my === gen) fail(DEAD); }, times.start);   // counted from the answer, not from the question
      try{
        video.srcObject = got;
        const playing = video.play();
        if(playing) playing.catch(e => { if(my === gen && e && e.name !== 'AbortError') fail(DEAD); });
      }catch(e){ fail(DEAD); return; }
      show();
      next(my, reader);
    }

    function next(my, reader){ lookTimer = setTimeout(() => look(my, reader), times.look); }
    /* What a QR code says (null: none) in the picture, or in the piece of it at (x, y) that is cw by ch, after it was made k times
       as large. */
    function read(decodeQR, source, k, x, y, cw, ch){
      canvas.width = Math.max(1, cw); canvas.height = Math.max(1, ch);
      const g = canvas.getContext('2d', {willReadFrequently:true});
      g.drawImage(source, x / k, y / k, cw / k, ch / k, 0, 0, canvas.width, canvas.height);
      const image = g.getImageData(0, 0, canvas.width, canvas.height);
      try{ return decodeQR(image); }catch(e){ return null; }          // it throws when there is none
    }
    async function look(my, reader){
      if(my !== gen) return;
      if(!(video.readyState >= 2 && video.videoWidth)){ next(my, reader); return; }
      clearTimeout(watchTimer); watchTimer = 0;          // there is a picture, however long the decoder takes
      if(!noteTimer) say(idle());
      if(!quietTimer && !stuck) quietTimer = setTimeout(() => {   // runs while the reader is coming too: it may never answer
        quietTimer = 0; stuck = true;
        if(!noteTimer) say(NOTHING);
        show();
      }, times.start);
      let decodeQR;
      try{ decodeQR = (await reader).decodeQR; }catch(e){ if(my === gen) fail(NO_READER); return; }
      if(my !== gen) return;
      let text = null;
      try{
        const w = video.videoWidth, h = video.videoHeight, k = Math.min(1, FRAME / Math.max(w, h));
        text = read(decodeQR, video, k, 0, 0, Math.round(w * k), Math.round(h * k));
      }catch(e){}
      if(text !== null){
        const code = readQr(text);
        if(code){ finish(code); return; }
        say(NOT_OURS);
        clearTimeout(noteTimer);
        noteTimer = setTimeout(() => { noteTimer = 0; say(idle()); }, times.note);
      }
      next(my, reader);
    }

    const tell = text => { say(''); err.textContent = text; err.hidden = false; err.scrollIntoView({block:'nearest'}); };
    async function photo(picture){
      stop();                                            // a camera started while the picker was open
      const my = gen;
      err.hidden = true; say('Looking at the photo…');
      let decodeQR;
      try{ decodeQR = (await load()).decodeQR; }catch(e){ if(my === gen) tell(NO_READER); return; }
      if(my !== gen) return;
      const url = URL.createObjectURL(picture);
      let problem = 'No QR code was found in that photo. Hold the camera closer and straight, and try again.';
      try{
        const img = await loadImage(url);
        const w = img.naturalWidth, h = img.naturalHeight;
        if(!w || !h) throw new Error('empty');
        let last = 0;
        sizes: for(const side of PHOTO){
          const size = Math.min(side, Math.max(w, h));
          if(size === last) break;                       // a small photo: the second size is the first again
          last = size;
          const k = size / Math.max(w, h), sw = Math.round(w * k), sh = Math.round(h * k);
          const whole = side === PHOTO[0];               // the first look is at all of it at once
          for(const y of whole ? [0] : starts(sh)) for(const x of whole ? [0] : starts(sw)){
            await new Promise(r => setTimeout(r, 30));   // the screen is painted, and Cancel heard, between two reads
            if(my !== gen) return;
            const text = read(decodeQR, img, k, x, y, whole ? sw : Math.min(TILE, sw), whole ? sh : Math.min(TILE, sh));
            if(text === null) continue;
            const code = readQr(text);
            if(code){ finish(code); return; }
            problem = NOT_OURS;
            break sizes;
          }
        }
      }catch(e){ problem = 'That photo could not be read.'; }
      finally{ URL.revokeObjectURL(url); }
      if(my !== gen) return;
      tell(problem);
    }

    /* A hidden page does not keep the camera; it comes back with the page if it was on. */
    const hide = () => { if(stream || starting){ resume = true; stop(); } };
    const shown = () => {
      if(document.visibilityState !== 'visible'){ hide(); return; }
      if(resume){ resume = false; start(); }
    };
    document.addEventListener('visibilitychange', shown);
    addEventListener('pagehide', hide);
    addEventListener('pageshow', shown);

    let restart = false;                                 // the camera was on when the picker opened
    m.querySelector('[data-photo]').onclick = () => {
      restart = !!(stream || starting) || resume;
      resume = false;
      stop();
      err.hidden = true;
      file.value = '';
      file.click();                                      // in the tap itself
    };
    file.onchange = () => { const f = file.files && file.files[0]; if(f) photo(f); };
    /* A browser too old to say so (Chrome 100, iPadOS 16.0) leaves the camera off, with Try the camera again on screen. */
    file.addEventListener('cancel', e => { e.stopPropagation(); if(restart){ restart = false; start(); } });
    again.onclick = () => { swallowSecondTap(m); stop(); start(); m.firstElementChild.focus(); };    // the button goes: focus stays in the box
    m.querySelector('[data-x]').onclick = () => { if(under) swallowSecondTap(under, {anywhere:true}); m.remove(); };

    swallowSecondTap(m);                                 // a double tap on Scan: its second tap must not press a button here

    const remove = m.remove;
    m.remove = () => {
      if(closed) return;
      closed = true; resume = false;
      stop();
      document.removeEventListener('visibilitychange', shown);
      removeEventListener('pagehide', hide);
      removeEventListener('pageshow', shown);
      canvas.width = canvas.height = 0;                  // a photo's canvas is large
      remove();
      letGo();
      open = null;
      done(found);
    };
    function finish(code){ found = code; m.remove(); }

    start();
  });
}
