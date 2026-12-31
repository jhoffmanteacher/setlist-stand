import {$} from './util.js';
import {state, newestChange, newestRecordChange} from './store.js';
import {LAST_BACKUP} from './backup.js';
import {lastSync} from './sync.js';
import {undoButtonHtml, undoLabel} from './undo.js';

/* The backup reminder (Jonathan, 2026-11-21): shown when something has CHANGED since the last backup, and only then (not by days).
   "Changed" is any record in any store but `files` whose `updated` is later than the time of the last backup (`ss-last-backup`):
   songs, setlists, collections, ink pages and deletion markers; settings in localStorage do not count. A record dated ahead of the
   last backup (another tablet's clock) that was in it does not count either (`ss-backup-ahead`, js/store.js). js/store.js keeps the
   newest `updated` in memory (newestChange) as writes happen, so working this out costs nothing, and fires `ss-changed` when it
   moves, so the line below appears after any save without a reload. With songs and no backup ever it says so. A restore counts
   as a backup (js/backup.js sets `ss-last-backup`), so the restored library is not reported as changed until the next change.
   It is drawn into #libNudge, in the slim status row of the header (#status, index.html) with the Undo button (Jonathan, 2026-12-03:
   the reminder and Undo rows were too big; one slim row, as high as it can go). The header is under the viewer, so it never shows there.
   The same line also says when something has changed since this tablet's last SYNC (`ss-last-sync`, set by js/sync.js; only once
   this tablet has synced) and offers a Sync button next to Back up now. The two are kept apart in the words: a sync is not a
   backup, so syncing never clears the backup reminder and backing up never clears the sync one. */
export function lastBackup(){ try{ const t = Number(localStorage.getItem(LAST_BACKUP)); return t > 0 && t <= Date.now() + 864e5 ? t : null; }catch(e){ return null; } }       // a time saved while the clock was ahead counts as never: it must not hide later changes
export function daysAgo(t){
  const day = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
  return Math.max(0, Math.round((day(Date.now()) - day(t)) / 864e5));
}
export const agoText = n => n == 0 ? 'today' : n == 1 ? 'yesterday' : `${n} days ago`;
/* True when the reminder is showing: songs, and no backup ever or a change since the last one. */
export function backupDue(){
  const t = lastBackup();
  return state.songs.length > 0 && (t == null || newestChange() > t);
}
/* True when this tablet has synced before and something has changed since. */
export function syncDue(){
  const t = lastSync();
  return t > 0 && newestRecordChange() > t;       // songs, setlists, collections and marks (ink pages): what a sync carries
}
/* A tablet that has synced before and whose last sync was SYNC_STALE_DAYS or more calendar days ago: the other tablet may have changes
   (decision 2026-11-23: no request to Google without a tap, ever, so this is worked out from the clock alone). It does not depend on
   songs here: it is about the other tablet. */
export const SYNC_STALE_DAYS = 7;
export function syncStale(){ const t = lastSync(); return t > 0 && daysAgo(t) >= SYNC_STALE_DAYS; }
export function renderNudge(){
  const el = $('#libNudge'); if(!el) return;
  const t = lastBackup(), b = backupDue(), s = syncDue(), st = lastSync(), old = !s && syncStale();
  const sync = `your last sync (${agoText(daysAgo(st))})`;
  const lastLine = `Last synced ${agoText(daysAgo(st))}.`;
  const back = t == null ? 'You have not backed up yet.' : `Changes since your last backup (${agoText(daysAgo(t))}).`;
  const text = b && s ? (t == null ? `You have not backed up yet. Changes since ${sync}.` : `Changes since your last backup (${agoText(daysAgo(t))}) and ${sync}.`)
    : s ? `Changes since ${sync}.`
    : b ? back + (old ? ' ' + lastLine : '')
    : old ? lastLine : '';
  const syncBtn = s || old;
  el.innerHTML = text ? `<div class="nudge"><span role="status">${text}</span>${b ? '<button data-backupnow>Back up now</button>' : ''}${syncBtn ? '<button data-syncnow>Sync</button>' : ''}</div>` : '';
  const last = $('#libLastBackup');
  if(last) last.textContent = !backupDue() && t != null ? `Last backup: ${agoText(daysAgo(t))}.` : '';
  renderStatus();
}
/* The status row (#status in the header): the reminder and the Undo button. With nothing to remind about, only Undo shows and it sits
   in the title line beside the tabs; with a reminder, the row takes its own slim line under the title (`wide`). On a phone the greyed
   Undo is left out, so with nothing to say the row takes no room at all (css: the phone layer). Drawn after every screen draw
   (js/main.js) and every save (`ss-changed` above), so the Undo button's name (title and aria-label) is always the newest change. */
export function renderStatus(){
  const s = $('#status'), slot = $('#undoSlot'); if(!s || !slot) return;
  slot.innerHTML = undoButtonHtml();
  s.classList.toggle('wide', !!s.querySelector('.nudge'));
  s.classList.toggle('canundo', !!undoLabel());
}
addEventListener('ss-changed', renderNudge);
/* The line depends on the date too: draw it again when the tablet is picked up after a while (no reload needed). Nothing is sent anywhere. */
document.addEventListener('visibilitychange', () => { if(!document.hidden) renderNudge(); });
addEventListener('pageshow', e => { if(e.persisted) renderNudge(); });
