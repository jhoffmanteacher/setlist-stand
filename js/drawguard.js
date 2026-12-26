/* A limit on what one page may ask the tablet to hold.

   pdf.js first turns a page into a list of drawing operations and keeps the whole list (and the page's decoded pictures) while it
   draws. A page with millions of them takes gigabytes, and the tablet then reloads the app or closes it. The time a page takes says
   nothing about this (a good scan on an old tablet is slow too), so the list itself is watched: drawn() looks at it every
   LIMITS.tick ms while a page draws, and over a limit ends the drawing, which also lets the list go. Real charts have a few
   thousand operations a page. Every page.render() in the app is awaited through here.

   The list is read from pdf.js 3.11.174's own insides (page._intentStates); a pdf.js without them means no guard, not an error. */

/* ops: drawing operations on one page (a million cost about 300 MB; a line of a path about a quarter
   of that, a curve about a half, so they count as less than one: a page of thousands of outlined shapes is a real page). pixels: of all the pictures on one page together.
   (An object so a loop can lower them; onStop is for a loop too: it is told which page was ended.) */
export const LIMITS = {ops: 1e6, pixels: 4e8, tick: 250, onStop: null};

/* Settles as task.promise does; or, over a limit, cancels the task and rejects with an Error whose `heavy` is true.
   page: the pdf.js page, task: what its render() returned. */
export function drawn(page, task){
  return new Promise((ok, no) => {
    const seen = new Map(), pictures = new Set();       // seen: list -> entries counted at an earlier look
    let ops = 0, pixels = 0;
    const picture = (w, h) => { if(w > 0 && h > 0) pixels += w * h; };
    const over = () => {
      try{
        const OPS = pdfjsLib.OPS;
        for(const state of page._intentStates.values()){
          const {fnArray, argsArray} = state.operatorList;
          for(let i = seen.get(state.operatorList) || 0; i < fnArray.length; i++){
            const fn = fnArray[i], a = argsArray[i];
            ops++;
            if(fn === OPS.constructPath) ops += (a[0].length + a[1].length) / 12;       // one entry can hold millions of path steps: a line counts a quarter, a curve (six numbers) a bit over a half, as in memory
            else if(fn === OPS.paintImageXObject && !pictures.has(a[0])){ pictures.add(a[0]); picture(a[1], a[2]); }
            else if(fn === OPS.paintInlineImageXObject) picture(a[0].width, a[0].height);
          }
          seen.set(state.operatorList, fnArray.length);
        }
      }catch(e){}
      return ops > LIMITS.ops || pixels > LIMITS.pixels;
    };
    const timer = setInterval(() => {
      if(!over()) return;
      clearInterval(timer);
      no(Object.assign(new Error('This page has too much to draw.'), {heavy:true, plain:'This page has too much to draw. Nothing was changed.'}));
      try{ task.cancel(); }catch(e){}
      try{ page.cleanup(); }catch(e){}       // a list that had all arrived goes now; one still arriving goes a moment after the cancel
      if(LIMITS.onStop) LIMITS.onStop(page);
    }, LIMITS.tick);
    task.promise.then(v => { clearInterval(timer); ok(v); }, e => { clearInterval(timer); no(e); });
  });
}
