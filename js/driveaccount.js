/* Which Google account this tablet is signed in to, and which one it last synced with, so the app can show the address and ask
   before it sends the library to a different account (js/syncui.js does the showing and the asking).
     - The account signed in now is kept IN MEMORY ONLY and only as long as that sign-in: Disconnect, a refused or ended token
       and a new sign-in forget it.
     - localStorage `ss-google-account` {id, email} is the account this tablet last synced with. This tablet only: never in a
       backup, a sync or a share package.
     - It is read only when the person has just done something with Google (a sign-in they started, or Sync): never by itself.
       It never blocks a sync: when it cannot be read, the account is simply unknown.
   Everything Google says here is untrusted: it is checked, and whoever puts it on screen escapes it. The token is not touched
   here (js/drive.js adds it). */
import {call, readJson} from './drive.js';
import {signInNumber} from './googleauth.js';

const KEY = 'ss-google-account';
const WAIT_MS = 10e3;                 // an answer that has not come by now is not waited for: the sync goes on without it
let held = null;                      // {id, email, n}: the account of sign-in number n

const okId = s => typeof s === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(s);
const okEmail = s => typeof s === 'string' && s.length <= 320 && s.includes('@') && !/[\p{Cc}\p{Cf}]/u.test(s);     // no control or invisible direction characters
const account = (id, email) => okId(id) ? {id, email:okEmail(email) ? email : ''} : null;

/* Asks Google who is signed in: {id, email} (email '' when it gave none worth showing), or null when the answer is not usable.
   Throws as call() does (offline, sign-in ran out, busy...). */
export async function readAccount({signal} = {}){
  const res = await call('/about', {query:{fields:'user(emailAddress,permissionId)'}, signal});
  const u = (await readJson(res)).user;
  return u && typeof u === 'object' ? account(u.permissionId, u.emailAddress) : null;
}

/* The account of the sign-in held now, when it has been read; else null. */
export function signedInAccount(){
  return held && held.n === signInNumber() ? {id:held.id, email:held.email} : null;
}
/* signedInAccount(), reading it first when it is not known yet. Never throws: a failure leaves it unknown (a sync then meets the
   same failure itself and says so). */
export async function learnAccount({signal} = {}){
  const n = signInNumber();
  if(!n || signedInAccount()) return signedInAccount();
  const ac = new AbortController(), stop = () => ac.abort(), timer = setTimeout(stop, WAIT_MS);
  if(signal){ if(signal.aborted) stop(); else signal.addEventListener('abort', stop, {once:true}); }
  try{
    const a = await readAccount({signal:ac.signal});
    if(a && n === signInNumber()) held = {...a, n};
  }catch(e){}
  finally{ clearTimeout(timer); if(signal) signal.removeEventListener('abort', stop); }
  return signedInAccount();
}

/* The account this tablet last synced with, or null. */
export function lastAccount(){
  try{ const v = JSON.parse(localStorage.getItem(KEY) || 'null'); return v ? account(v.id, v.email) : null; }catch(e){ return null; }
}
/* A sync with account `a` starts. An answer without an address does not wipe the one already noted for the same account. */
export function rememberAccount(a){
  if(!a) return;
  const old = lastAccount();
  try{ localStorage.setItem(KEY, JSON.stringify({id:a.id, email:a.email || (old && old.id === a.id ? old.email : '')})); }catch(e){}
}
