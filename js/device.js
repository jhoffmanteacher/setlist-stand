/* What kind of device this is (Jonathan, 2026-11-23). A phone is a device whose SCREEN's shorter side is under 600 CSS px: never
   the user agent (an iPad can call itself a Mac, a phone can ask for the desktop site; tools/checks.mjs refuses any sniffing) and
   never the window (an iPad in Split View is still a tablet). Layout follows the window (css/app.css); features follow this.
   On a phone the viewer offers no Annotate and no Crop; marks and crops made on a tablet still show. */
export function isPhone(){
  const w = screen.width, h = screen.height;
  return w > 0 && h > 0 && Math.min(w, h) < 600;
}
