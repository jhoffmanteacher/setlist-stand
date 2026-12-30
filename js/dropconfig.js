/* The ONE place that holds the address of the drop-off: the Firebase database where a scrambled share package waits for 24 hours
   so the other person can fetch it with a code (js/dropsend.js). It is exactly the source in the Content-Security-Policy's
   connect-src (index.html), and tools/checks.mjs fails when the two differ. Nothing else spells the project's name: js/drop.js
   works it out from this. No key and no sign-in: what protects a delivery is the database's own rules
   (tools/dropoff/firestore.rules) and the scrambling (js/dropcode.js).
   0-not-set-yet stands in until the real project exists: nobody can register that name, as it starts with a digit. */
export const DROP_API = 'https://firestore.googleapis.com/v1/projects/0-not-set-yet/databases/';
