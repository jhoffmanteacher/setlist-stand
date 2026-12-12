/* Auto crop: finds the music on a drawn page and gives the box around it (fractions of the page), with a small margin.
   Pure: works on pixels ({data, width, height}, RGBA like ImageData), no DOM, so tools/loops can run it in Node.
   Made for scans too: the paper colour is measured (a grey scan is not "all ink"), a dark band along an edge (the scanner lid,
   a shadow, a black border) is left out, and lone specks are ignored. When in doubt it keeps more, never less. */

export const PAD = .015;           // margin kept around the music, as a fraction of the page on each side
const EDGE = .12;                  // a dark band is only looked for within this much of each edge
const BAND = .5;                   // a line counts as part of an edge band when at least half of it is dark

/* The box around the music on one page: {x, y, w, h} as fractions of the page, or null when the page looks blank.
   min: the smallest width and height the box may have (the crop editor's minimum). */
export function contentBox(img, min = .08){
  const {data, width:W, height:H} = img;
  if(!W || !H || data.length < W * H * 4) return null;
  /* brightness of each pixel, laid on white (a see-through pixel is paper) */
  const lum = new Uint8Array(W * H), hist = new Uint32Array(256);
  for(let i = 0, p = 0; i < W * H; i++, p += 4){
    const a = data[p + 3] / 255, l = .299 * data[p] + .587 * data[p + 1] + .114 * data[p + 2];
    const v = Math.round(255 - a * (255 - l)); lum[i] = v; hist[v]++;
  }
  /* the paper: the brightness most of the page has (the median: music never covers half a page) */
  let paper = 255;
  for(let v = 0, seen = 0; v < 256; v++){ seen += hist[v]; if(seen >= W * H / 2){ paper = v; break; } }
  const cut = paper - Math.max(48, paper * .22);          // darker than this is ink
  if(cut <= 0) return null;                               // a page that is mostly black: leave it to the person
  const ink = new Uint8Array(W * H);
  for(let i = 0; i < W * H; i++) ink[i] = lum[i] < cut ? 1 : 0;

  const count = (horiz, from, to, a0, a1) => {           // ink per row (horiz) or column, counted only between a0 and a1 across
    const out = new Uint32Array(horiz ? H : W);
    for(let k = from; k < to; k++){
      let n = 0;
      if(horiz) for(let x = a0, i = k * W + a0; x < a1; x++, i++) n += ink[i];
      else for(let y = a0, i = a0 * W + k; y < a1; y++, i += W) n += ink[i];
      out[k] = n;
    }
    return out;
  };
  /* dark bands along the edges: from the edge inwards, lines that are mostly dark, within EDGE of the page */
  const bands = (c, len, span) => {
    const lim = Math.floor(len * EDGE);
    let lo = 0, hi = len;
    while(lo < lim && c[lo] >= span * BAND) lo++;
    while(hi > len - lim && c[hi - 1] >= span * BAND) hi--;
    return [lo, hi];
  };
  let [x0, x1] = bands(count(false, 0, W, 0, H), W, H);
  let [y0, y1] = bands(count(true, 0, H, x0, x1), H, x1 - x0);
  [x0, x1] = (b => [Math.max(x0, b[0]), Math.min(x1, b[1])])(bands(count(false, x0, x1, y0, y1), W, y1 - y0));
  if(x1 - x0 < 2 || y1 - y0 < 2) return null;
  const rows = count(true, y0, y1, x0, x1), cols = count(false, x0, x1, y0, y1);

  /* first and last line that holds music: enough ink to be more than a speck, and either a run of such lines (a note head,
     a letter) or a long line on its own (a staff line, a rule) */
  const ends = (c, from, to, span, len) => {
    const need = Math.max(2, Math.ceil(span * .004)), long = span * .05, run = Math.max(2, Math.round(len * .003));
    const real = k => {
      if(c[k] < need) return false;
      if(c[k] >= long) return true;
      let a = k, b = k;
      while(a > from && c[a - 1] >= need) a--;
      while(b < to - 1 && c[b + 1] >= need) b++;
      return b - a + 1 >= run;
    };
    let a = from, b = to - 1;
    while(a <= b && !real(a)) a++;
    while(b >= a && !real(b)) b--;
    return a <= b ? [a, b + 1] : null;
  };
  const ry = ends(rows, y0, y1, x1 - x0, H), rx = ends(cols, x0, x1, y1 - y0, W);
  if(!ry || !rx) return null;

  let l = rx[0] / W - PAD, r = rx[1] / W + PAD, t = ry[0] / H - PAD, b = ry[1] / H + PAD;
  const grow = (a, z) => { const d = (min - (z - a)) / 2; return d > 0 ? [a - d, z + d] : [a, z]; };
  [l, r] = grow(l, r); [t, b] = grow(t, b);
  const fit = (a, z) => a < 0 ? [0, Math.min(1, z - a)] : z > 1 ? [Math.max(0, a - (z - 1)), 1] : [a, z];  // keep the size, slide inside the page
  [l, r] = fit(l, r); [t, b] = fit(t, b);
  return {x:l, y:t, w:r - l, h:b - t};
}

/* The smallest box holding every box given (nulls, blank pages, are skipped); null when there is none. */
export function unionBox(boxes){
  const bs = boxes.filter(Boolean);
  if(!bs.length) return null;
  const l = Math.min(...bs.map(b => b.x)), t = Math.min(...bs.map(b => b.y));
  const r = Math.max(...bs.map(b => b.x + b.w)), d = Math.max(...bs.map(b => b.y + b.h));
  return {x:l, y:t, w:r - l, h:d - t};
}
