/*
 * Which browser engine the test tools drive. Default Chromium; SS_BROWSER=webkit runs the same tests in Playwright's
 * WebKit (the engine behind Safari on iPad). Install it once: node node_modules/playwright/cli.js install webkit
 * Everything that launches a browser (smoke.mjs, loops.mjs, harness.mjs) goes through launchBrowser().
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium, webkit} from 'playwright';

const want = (process.env.SS_BROWSER || 'chromium').toLowerCase();
if(want !== 'chromium' && want !== 'webkit') throw new Error(`SS_BROWSER must be "chromium" or "webkit", not "${process.env.SS_BROWSER}"`);
export const WEBKIT = want === 'webkit';
export const ENGINE = want;

/* Playwright's normal WebKit context is private (nothing on disk), and a private WebKit context cannot store a Blob in
   IndexedDB ("UnknownError: Error preparing Blob/File data to be stored in object store"); the app keeps every PDF as
   a Blob, so nothing could be added. Under WebKit each context is therefore a persistent one (a profile folder in the
   temp folder, deleted when the context closes). This object has the few Browser methods the tools use. */
function webkitBrowser(launchOpts){
  const open = new Set();
  return {
    async newContext(opts = {}){
      const {storageState, ...rest} = opts;
      if(storageState) throw new Error('WebKit contexts here are persistent profiles: storageState is not supported');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-webkit-'));
      const context = await webkit.launchPersistentContext(dir, {...launchOpts, ...rest});
      const close = context.close.bind(context);
      open.add(context);
      context.close = async () => { open.delete(context); try{ await close(); } finally{ try{ fs.rmSync(dir, {recursive: true, force: true}); }catch(e){} } };
      return context;
    },
    async close(){ for(const c of [...open]) await c.close().catch(() => {}); },
  };
}

/* No browser a test starts may reach the real drop-off or Google: a script that pressed "Get a code" with no stand-in once put a
   test package in the real database. These names do not resolve, for the page and its service worker alike, and a request that
   a stand-in routes never gets that far. A proxy would look the names up itself, so the browser gets none: --no-proxy-server,
   and no proxy variables (some builds read those whatever the switch says). `live` (the loops that need the deployed site) keeps
   the proxy, which may be the only way there. Not context.route() in every session: that switches the HTTP cache off and changes
   the update loops. Chromium only: WebKit has no such switch. */
export const UNREACHABLE = ['firestore.googleapis.com', 'www.googleapis.com', 'accounts.google.com'];
const RULES = '--host-resolver-rules=' + UNREACHABLE.map(h => `MAP ${h} ~NOTFOUND`).join(',');
const noProxy = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(https?|all|ftp)_proxy$/i.test(k)));
export const launchBrowser = ({live, ...opts} = {}) => WEBKIT ? Promise.resolve(webkitBrowser(opts))
  : chromium.launch({...opts, args: [...(opts.args || []), RULES, ...(live ? [] : ['--no-proxy-server'])], ...(live ? {} : {env: noProxy()})});
