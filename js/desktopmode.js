/* "Desktop site" on a phone (Jonathan, 2026-12-12: on his Android phone the app was tiny and charts off centre whatever text size the
   app used). With Chrome's Desktop site on, the browser lays the page out about 980 px wide on a ~412 px phone and shrinks it all to
   fit, so the phone layout never applies. A web page cannot switch that off, so a note at the top of the screen says how. It is told
   by sizes alone (a phone's screen, a window wider than that screen's longer side), never by the user agent. Nothing is stored. */
import {isPhone} from './device.js';

export const desktopSite = () => isPhone() && window.innerWidth > Math.max(screen.width, screen.height) + 20;

export function initDesktopNote(){
  const el = document.getElementById('deskNote'); if(!el) return;
  const show = () => { el.hidden = !desktopSite(); };
  show();
  addEventListener('resize', show);
}
