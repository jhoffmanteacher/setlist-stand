/* The QR code beside a code (js/dropui.js): text -> an SVG string. The encoder is vendored (vendor/qr/index.js) and loaded only
   when a picture is wanted. Always black on white, also in the dark theme: readers expect it, and need the white edge. */
const EDGE = 4;                                          // white modules all round

/* text: capitals, digits and the few signs of a QR code's compact kind (qrText() in js/dropcode.js). */
export async function qrSvg(text){
  const {default: encodeQR} = await import('../vendor/qr/index.js');
  const rows = encodeQR(text, 'raw', {ecc:'high', encoding:'alphanumeric', border:EDGE}), size = rows.length;
  let d = '';
  rows.forEach((row, y) => {                             // one path: each run of black modules in a row is one rectangle
    for(let x = 0; x < size; x++){
      if(!row[x]) continue;
      const from = x;
      while(row[x + 1]) x++;
      d += `M${from} ${y}h${x - from + 1}v1h-${x - from + 1}z`;
    }
  });
  return `<svg viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${size}" height="${size}" fill="#fff"/><path fill="#000" d="${d}"/></svg>`;
}
