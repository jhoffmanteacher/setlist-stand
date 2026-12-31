/* The code of a drop-off and the scrambling that goes with it. No screen and no network here.
   A code is 8 characters of Crockford's alphabet (no I, L, O, U). From it come the name of the stored delivery and the key that
   scrambles it; the code itself is never sent. The key derivation is slow on purpose: it is what stands between somebody who
   holds the stored bytes and the charts. Changing anything here breaks deliveries made by the version before. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE = new RegExp(`^[${ALPHABET}]{8}$`);
const SALT = 'ChartShark drop-off 1', ROUNDS = 600000;

/* A part as stored is 12 bytes of iv, the scrambled bytes and a 16-byte tag: at most 1,000,000 (the database's rule). */
export const PLAIN = 1000000 - 28, MAX_PARTS = 100, MAX_DROP = PLAIN * MAX_PARTS;

export const newCode = () => [...crypto.getRandomValues(new Uint8Array(8))].map(b => ALPHABET[b & 31]).join('');
export const showCode = code => code.slice(0, 4) + '-' + code.slice(4);

/* What the QR code beside a code says, and the only thing Scan takes. A made-up address on purpose: a camera app finds nothing
   to search for or visit, so the code is not handed to a search engine. Capitals and a colon only, which QR codes store compactly. */
const QR_HEAD = 'CHARTSHARK:';
const QR = new RegExp(`^${QR_HEAD}([${ALPHABET}]{8})$`);
export const qrText = code => QR_HEAD + code;
/* -> the 8 characters, or null for anything that is not exactly qrText() of a code. */
export const readQr = text => { const m = typeof text === 'string' && QR.exec(text); return m ? m[1] : null; };

const swap = s => s.replace(/O/g, '0').replace(/[IL]/g, '1');
const DASH = '\\u002D\\u2010-\\u2015';
const EDGE = `\\p{L}\\p{N}${DASH}`;      // what a code inside a message must not touch
const INSIDE = new RegExp(`(^|[^${EDGE}])([A-Z0-9]{4}[${DASH}][A-Z0-9]{4})(?![${EDGE}])`, 'gu');
const GAPS = new RegExp(`[\\s${DASH}]`, 'gu');
const ENDS = /^\p{P}+|\p{P}+$/gu;       // punctuation around a code typed on its own

/* What the person typed or pasted -> the 8 characters, or null. A whole code may be typed any way, also with a full stop,
   brackets or quotes around it; a code inside a message has to look like one (XXXX-XXXX in capitals). The last one after "type "
   wins (our own message), so that a setlist named like a code, earlier in the message, is not taken for it. */
export function readCode(text){
  const t = String(text == null ? '' : text).slice(0, 2000);
  const whole = swap(t.toUpperCase().replace(GAPS, '').replace(ENDS, ''));
  if(CODE.test(whole)) return whole;
  let first = null, typed = null;
  for(const m of t.matchAll(INSIDE)){
    const code = swap(m[2].slice(0, 4) + m[2].slice(5));
    if(!CODE.test(code)) continue;
    if(/type\s+$/i.test(t.slice(0, m.index + m[1].length))) typed = code;
    first = first || code;
  }
  return typed || first;
}

const utf8 = s => new TextEncoder().encode(s);
/* {id: the delivery's name (32 hex characters), key: an AES-256-GCM key}. */
export async function keysFor(code){
  const password = await crypto.subtle.importKey('raw', utf8(code), 'PBKDF2', false, ['deriveBits']);
  const master = await crypto.subtle.deriveBits({name:'PBKDF2', hash:'SHA-256', salt:utf8(SALT), iterations:ROUNDS}, password, 256);
  const base = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveBits']);
  const derive = (info, bits) => crypto.subtle.deriveBits({name:'HKDF', hash:'SHA-256', salt:new Uint8Array(0), info:utf8(info)}, base, bits);
  const id = [...new Uint8Array(await derive('id', 128))].map(b => b.toString(16).padStart(2, '0')).join('');
  const key = await crypto.subtle.importKey('raw', await derive('key', 256), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return {id, key};
}

/* Each part is tied to its delivery, its place and the number of parts, so parts cannot be swapped, dropped or recounted. */
const gcm = (iv, id, n, total) => ({name:'AES-GCM', iv, additionalData:utf8(`${SALT}|${id}|${n}|${total}`)});
export async function seal(key, id, n, total, bytes){
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(gcm(iv, id, n, total), key, bytes));
  const out = new Uint8Array(12 + sealed.length);
  out.set(iv); out.set(sealed, 12);
  return out;
}
/* Throws when the bytes are not exactly what seal() made for this id, place and count. */
export async function open(key, id, n, total, bytes){
  return new Uint8Array(await crypto.subtle.decrypt(gcm(bytes.subarray(0, 12), id, n, total), key, bytes.subarray(12)));
}
