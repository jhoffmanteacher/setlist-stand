/*
 * Framed loop: the app shown inside another page's frame does not run there (js/boot.js; js/main.js returns early on ssFramed).
 * The other page is served by a second small server on another port (another origin). What is watched from outside the app:
 * the frame's own calls to indexedDB.open and serviceWorker.register (counted before any script of the app runs), the requests
 * the app's server gets, and what is visible in the frame. The same browser then opens the app on its own, and it runs as always.
 */
import http from 'node:http';
import path from 'node:path';
import {FIX, assert, sleep, snapshot, diff} from './harness.mjs';

export const loops = [{
  name: 'framed: inside another page the app shows one message and a link, reads no library and registers no worker; on its own it runs',
  async run(ctx){
    const outer = http.createServer((req, res) => res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'})
      .end(`<!DOCTYPE html><title>Another page</title><iframe src="${ctx.base}index.html" style="width:1000px;height:700px"></iframe>`));
    await new Promise(r => outer.listen(0, '127.0.0.1', r));
    const s = await ctx.session();
    try{
      const {page, context} = s;
      await context.addInitScript(() => {
        window.__seen = {db: 0, sw: 0};
        const open = indexedDB.open.bind(indexedDB);
        indexedDB.open = (...a) => { window.__seen.db++; return open(...a); };
        if(navigator.serviceWorker){ const reg = navigator.serviceWorker.register.bind(navigator.serviceWorker); navigator.serviceWorker.register = (...a) => { window.__seen.sw++; return reg(...a); }; }
      });
      /* a library first, so there is something a framed copy could read */
      await s.goto();
      await s.swReady();
      await page.setInputFiles('#file', path.join(FIX, 'one-page.pdf'));
      await page.waitForFunction(() => document.querySelectorAll('#libList [data-open]').length === 1);
      const before = await snapshot(page);
      ctx.server.hits.length = 0;
      await page.goto(`http://127.0.0.1:${outer.address().port}/`);
      const frame = await (await page.waitForSelector('iframe')).contentFrame();
      await frame.waitForSelector('.framedmsg', {timeout: 8000}).catch(() => { throw new Error('no "does not run inside another page" message in the frame'); });
      await sleep(9500);                                       // past the "did not start" box's 8 s
      const got = await frame.evaluate(() => ({
        seen: window.__seen, framed: window.ssFramed,
        shown: [...document.body.querySelectorAll('*')].filter(e => e.getClientRects().length).map(e => e.tagName + (e.id ? '#' + e.id : '') + (e.className ? '.' + e.className : '')),
        text: document.body.innerText.replace(/\s+/g, ' ').trim(),
        link: (a => a && {href: a.href, target: a.target, rel: a.rel})(document.querySelector('.framedmsg a'))}));
      assert(got.seen.db === 0, `the framed app opened its library ${got.seen.db} time(s)`);
      assert(got.seen.sw === 0, `the framed app registered a worker ${got.seen.sw} time(s)`);
      assert(got.framed === true && got.text === 'ChartShark does not run inside another page. Open ChartShark', 'the frame reads: ' + got.text);
      assert(JSON.stringify(got.shown) === '["DIV.framedmsg","P","A"]', 'on screen in the frame: ' + got.shown.join(', '));
      assert(got.link && got.link.href === ctx.base && got.link.target === '_top' && got.link.rel === 'noopener', 'the link: ' + JSON.stringify(got.link));
      /* the link takes the whole window to the app, which runs */
      await frame.click('.framedmsg a');
      await page.waitForURL(ctx.base);
      await page.waitForSelector('#libList [data-open]');
      const own = await page.evaluate(() => ({seen: window.__seen, framed: !!window.ssFramed, msg: !!document.querySelector('.framedmsg')}));
      assert(!own.framed && !own.msg && own.seen.db >= 1 && own.seen.sw === 1, 'on its own the app did not start as usual: ' + JSON.stringify(own));
      const d = diff(before, await snapshot(page));
      assert(!d.length, 'the library changed: ' + d.join('; '));
      assert(!s.errors.length, 'page errors: ' + s.errors.join(' | '));
    } finally { await s.close(); outer.close(); }
  }
}];
