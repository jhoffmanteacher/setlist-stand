import {compareSongs} from './names.js';

/* The Library's sort choice (Jonathan, 2026-12-12: "sort song view by date added"). One job: which order the Library is drawn in,
   remembered on THIS tablet (localStorage `ss-lib-sort`; never in the library, a backup or a sync), and the order itself.
   'az' (the default): A to Z by song name, compareSongs. 'added': newest added first, by the song's `added`. Nothing is written to a song.
   A song with no usable `added` (0 or missing: a MobileSheets song with no creation date, a damaged record) has no date: it goes after
   every dated song, A to Z among themselves. A MobileSheets date in seconds rather than milliseconds is read as seconds. */
const KEY = 'ss-lib-sort';
export const SORTS = [{id: 'az', label: 'A to Z'}, {id: 'added', label: 'Newest added'}];
let mode = null;
export function libSort(){
  if(mode) return mode;
  let v = null;
  try{ v = localStorage.getItem(KEY); }catch(e){}
  return mode = SORTS.some(s => s.id === v) ? v : 'az';
}
export function setLibSort(v){
  mode = SORTS.some(s => s.id === v) ? v : 'az';
  try{ localStorage.setItem(KEY, mode); }catch(e){}
}
/* When the song was added (ms), or 0 for none. */
export function addedAt(s){
  const n = Number(s && s.added);
  if(!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e11 ? n * 1000 : n;      // 1e11 ms is 1973: a smaller number is seconds
}
export const compareAdded = (a, b) => {
  const x = addedAt(a), y = addedAt(b);
  if(x !== y) return !x ? 1 : !y ? -1 : y - x;
  return compareSongs(a, b);
};
export const songOrder = () => libSort() === 'added' ? compareAdded : compareSongs;
/* "Added Dec 12, 2026" for a row's second line while sorted by date; '' when there is no date. */
export function addedLabel(s){
  const t = addedAt(s);
  if(!t) return '';
  try{ return 'Added ' + new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric', year: 'numeric'}); }catch(e){ return ''; }
}
