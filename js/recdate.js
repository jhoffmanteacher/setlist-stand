/* A record's times (`added`, `created`, `updated`, `chartAt`, a mark's `updated`): what a good one is, and how any other is put
   right. A record may come from a backup, from Drive or from a damaged library with anything in these fields, and Number(x) or
   a - b THROWS for some objects, so nothing reads a time except through here. No imports: it loads in Node too. */

/* The latest `updated` this tablet holds or sends: below the largest date JavaScript has; stamp() and inkRecord() never go above it.
   What a sync takes from Drive stops at the same time (MAX_READ in js/syncink.js), so everything made here from it is taken there too.
   js/syncink.js holds a copy of this (it loads in Node). */
export const MAX_U = 8.64e15 - 1e6;
/* A good time as it is, or the number in a text that holds one (old backups); null for everything else. Never throws. */
export function readTime(v){
  const n = typeof v === 'string' ? (v.trim() ? Number(v) : null) : v;
  return typeof n === 'number' && n >= 0 && n <= MAX_U ? n : null;
}
export const timeOf = v => readTime(v) ?? 0;
/* Puts right, in place, the named fields of record `r` that are there and are not already a good number: the number a text holds,
   or else the field goes (the upgrade in js/store.js then fills `updated` in). True when anything changed. */
export function repairTimes(r, fields){
  let changed = false;
  for(const k of fields){
    if(r[k] === undefined) continue;
    const n = readTime(r[k]);
    if(n !== null && n === r[k]) continue;
    if(n === null) delete r[k]; else r[k] = n;
    changed = true;
  }
  return changed;
}
