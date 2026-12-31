/*
 * ChartShark service worker.
 *
 * - Precaches every app file under a versioned cache (bump VERSION whenever
 *   any precached file changes: `node tools/checks.mjs --bump`).
 * - A new worker waits until the page posts 'skip-waiting' (no auto-update
 *   mid-gig); activate then removes old setlist-stand-* caches.
 * - Fetch: same-origin GET only (and the share target's POST, below). A stored answer is used ONLY for a file in PRECACHE whose stored bytes have the SHA-256
 *   written in HASHES below (checked on every use, nothing remembered), and it is sent as a NEW response made from those
 *   bytes with this file's own Content-Type: no header of the stored entry is passed on. Anything else (a path not in
 *   PRECACHE, a stored entry that fails, a miss) goes to the network and is NOT stored; navigations then fall back to the
 *   cached index.html, if it passes the same check, so the app opens offline.
 * - install and heal() check bytes too (see below). Cache Storage belongs to the whole github.io address, so another site
 *   there can write into this cache; HASHES lives here because the browser keeps sw.js outside Cache Storage.
 * - 'ss-heal' (from js/boot.js): refetch missing or wrong precached files when the
 *   server still has this same VERSION (another site may have wiped or changed them).
 * - A stored file that fails the check is deleted and named to the page ('ss-bad-file'; js/main.js writes one quiet line
 *   in the Problem log).
 * - Share target (manifest.webmanifest `share_target`; Android shares a page, text or files "to ChartShark"): the one POST
 *   handled here. The form is put in its own cache, INBOX (data only: never served to a fetch, never run), and the
 *   answer is a redirect to ./?shared=1, where js/sharein.js reads the inbox once and empties it. Limits: SHARE_LIMITS.
 * - All URLs are relative because the app is served from /setlist-stand/.
 */
const VERSION = '2026-12-31-6';
const CACHE = `setlist-stand-${VERSION}`;

const PRECACHE = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/util.js',
  'js/pedal.js',
  'js/autocrop.js',
  'js/capocopy.js',
  'js/device.js',
  'js/desktopmode.js',
  'js/store.js',
  'js/recdate.js',
  'js/drawguard.js',
  'js/drop.js',
  'js/dropcode.js',
  'js/dropconfig.js',
  'js/dropsend.js',
  'js/dropui.js',
  'js/qr.js',
  'js/scan.js',
  'js/library.js',
  'js/newversion.js',
  'js/chartfile.js',
  'js/chartupdate.js',
  'js/menubox.js',
  'js/appmenu.js',
  'js/copysong.js',
  'js/collections.js',
  'js/gigdate.js',
  'js/gigui.js',
  'js/readycheck.js',
  'js/songjump.js',
  'js/songsets.js',
  'js/downloadall.js',
  'js/nudge.js',
  'js/saving.js',
  'js/undo.js',
  'js/setlists.js',
  'js/viewer.js',
  'js/zoom.js',
  'js/backnav.js',
  'js/pagecache.js',
  'js/prerender.js',
  'js/awake.js',
  'js/ink.js',
  'js/print.js',
  'js/names.js',
  'js/nextlabel.js',
  'js/azstrip.js',
  'js/libsort.js',
  'js/importname.js',
  'js/crop.js',
  'js/songlist.js',
  'js/songpdf.js',
  'js/split.js',
  'js/sharepack.js',
  'js/sharepdf.js',
  'js/shareink.js',
  'js/share.js',
  'js/shareimport.js',
  'js/zipread.js',
  'js/restoreplan.js',
  'js/restoreask.js',
  'js/setlisttext.js',
  'js/setlistpdf.js',
  'js/backup.js',
  'js/driveconfig.js',
  'js/googleauth.js',
  'js/drive.js',
  'js/syncui.js',
  'js/driveops.js',
  'js/driveaccount.js',
  'js/drivebackup.js',
  'js/syncmerge.js',
  'js/sync.js',
  'js/syncplan.js',
  'js/syncapply.js',
  'js/syncink.js',
  'js/syncmarks.js',
  'js/synckeep.js',
  'js/syncdialogs.js',
  'js/deleteops.js',
  'js/errors.js',
  'js/boot.js',
  'js/chordtext.js',
  'js/chordpdf.js',
  'js/chordfix.js',
  'js/pdftext.js',
  'js/ocr.js',
  'js/chordswap.js',
  'js/chordpanel.js',
  'js/reformat.js',
  'js/reopen.js',
  'js/chartscan.js',
  'js/pasteimport.js',
  'js/sharein.js',
  'js/importhelp.js',
  'js/main.js',
  'vendor/pdf.min.js',
  'vendor/pdf.worker.min.js',
  'vendor/pdf-lib.min.js',
  'vendor/jszip.min.js',
  'vendor/qr/index.js',
  'vendor/qr/decode.js',
  'vendor/tesseract/tesseract.min.js',
  'vendor/tesseract/worker.min.js',
  'vendor/tesseract/tesseract-core-lstm.js',
  'vendor/tesseract/tesseract-core-lstm.wasm',
  'vendor/tesseract/eng.traineddata',
  'vendor/fonts/barlow-400.ttf',
  'vendor/fonts/barlow-500.ttf',
  'vendor/fonts/barlow-600.ttf',
  'vendor/fonts/barlowcondensed-600.ttf',
  'vendor/fonts/barlowcondensed-700.ttf',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
];

/* SHA-256 of every PRECACHE file, as the server must send it: the committed bytes. WRITTEN BY `node tools/checks.mjs --bump`
   (VERSION and this table together); never edit by hand. tools/checks.mjs fails when it is not exactly right. Keyed by the
   path as written in PRECACHE, so './' and 'index.html' (the same file) are two lines. */
const HASHES = {
  './': '6bf597948d4ac1131ede82803d88aa4b0c8ecdf44696e74c045512e443ad8e90',
  'css/app.css': '6da751c192ead59b15fba1236617883d77ac31a77a0ac41bed662ca12c9681e7',
  'icons/apple-touch-icon.png': 'b8e5bdb080ce8ec1117ad06b15ff7b4eb9b0cb6ee03d27de7099c4137466b573',
  'icons/icon-192.png': '09c8de4951894e45244aad76b586f20b3213410b4e8cf721d053d6ae0d405311',
  'icons/icon-512.png': 'f8b571ad44241adf748fef5fd47cc1aeb87bc4a2a08317a7178c819a2d1b106a',
  'icons/icon-maskable-512.png': '5c54bb1736fc0d4941b24b85aed9e9f1729e23f70bf6806903e06b58775ea4be',
  'index.html': '6bf597948d4ac1131ede82803d88aa4b0c8ecdf44696e74c045512e443ad8e90',
  'js/appmenu.js': '6170dcddd91f9c1492b845120ede1f5bba8397a3f37b29a886459ac89aa2e82c',
  'js/autocrop.js': '484850d46faa7b4954cb7e12ef3fa850b777e0bb0c29e459d9ceebefdc71af0d',
  'js/awake.js': 'c6cb017db3f202560a0b7a0f89437b3645edaee8883d86934ad15a9d55dc1b7a',
  'js/azstrip.js': '59ed96b60694ab504c163f9aaf8fac0cdee5554b54cb23b1249404c59a0d1e2f',
  'js/backnav.js': 'ce1de8c3462786d6c529261f3d4079720eb03d6ba000c44cff8ea5ad59ef36ed',
  'js/backup.js': '80e90451f41a63f650d299109508aee1af3ee37ca0508ea545b388cf053d468f',
  'js/boot.js': '638cf5d14df3670586b713150c0e7057e1603ca8f33a4e9c90c4022bc87afdb3',
  'js/capocopy.js': '186ac0e33484b6c19fbc798a24c7fca999c684b70b6d0ab7fbf47574855435af',
  'js/chartfile.js': 'dc66261fa48b4bf29ae2bfbdf33a304ae5da9d22fb38732d80a8a4cce3f30f90',
  'js/chartscan.js': '2004eabfc79bcbcb43949e84820d1e11abc0d6de093651f0a82183569e3a004d',
  'js/chartupdate.js': 'b797dd30c0af9448840f3488800d892b1108374b5ed2b6d0cda6cb02bbced201',
  'js/chordfix.js': 'ec94edd46571ad29310be17198820c5efc0afe3d88c374520901de6a3d9bfe43',
  'js/chordpanel.js': '930f4be3861b9419db7dae7c6585ed3dba53598df960ac2aa51ff45e443ba076',
  'js/chordpdf.js': 'febed05cc573e6c852ac49897322178422c6edf636652db3e2b9807eee2f0e2c',
  'js/chordswap.js': '038957b03c31286332ac62d66569bdf916abde0a187f3d7af4b9711ebc755c3c',
  'js/chordtext.js': '3dc4566c2ff175a1657e89558b43b1cb407ae34760c069f356bfb722f1dc6214',
  'js/collections.js': 'e8e289ffb90365bf164563d9eff0d0a32e13deb78ead9974be352a74e1592e26',
  'js/copysong.js': '0b67cf0175691de5b0303ee3b57953054be524d86583a449b9d173f3d15d61d3',
  'js/crop.js': 'b179cb1f87ccd177cb6bee07a056b5c7725766916e4b564260c76743b62b050c',
  'js/deleteops.js': '472db987220feb8588dc67226b44e4a46d4f47a4dd806b2321c37447e52f29b9',
  'js/desktopmode.js': '7a58074f7d7066627a93e6a4746aef233a3e3c3e822493c755aa83998be7fbee',
  'js/device.js': 'f040a45b500dc82aa5d64886368891d481a1a74cdd32b1098cdf658041a94e4d',
  'js/downloadall.js': '800a4df93d718a7d1d351b0ebd607d9638194d436aba1d87cfa8affde027303d',
  'js/drawguard.js': '1dafa212080eb146af2fe4636c94d6d02da35206f454fff93d023c73e954665d',
  'js/drive.js': '25261083d1bc431f9865de4f01bc666c7abf88f478f91b01c7568c4d14ba8afd',
  'js/driveaccount.js': '046e1c303c8749f9215b85df42e76f6a4e994fefdfc09bed0ff99c325d3a5463',
  'js/drivebackup.js': '4212dafd06d3d9096aed2c494549092c64676e2054be33502275b97a28c2f00a',
  'js/driveconfig.js': '40d2d34a011e08376794c6b50996c4ce05df8d379f1432620296e6277347bea0',
  'js/driveops.js': '34566ea8c68d755def91d4decd6146a947281a04e1942357dd58a9cc1272194f',
  'js/drop.js': 'f8de9b606aaae72032bc68feae316a06bd956c40044bb1430ada72aba0f3e5cf',
  'js/dropcode.js': '557ab6bd6dfaf3826fc42e8ec89b9c815be326feab7c0c5efc3d4af6cf0325c5',
  'js/dropconfig.js': 'd1a972d07148762c7956ea62f7037e9f3c2814bf6bf90f2819f3b1b178f1c69c',
  'js/dropsend.js': '69e6f7b2e5fd25cc76569b8a7d72ac54709e6d3ee3ad3151c65362d3d9145878',
  'js/dropui.js': 'a900a6fa4c96ec069ad48d5cea8576df08b74b35af71cd912c4c3924b7e027eb',
  'js/errors.js': 'e8f19ffeab37a2200e2931e3f6a8a014b1ded0fe1b83ec2778626210d481a5d0',
  'js/gigdate.js': 'ac6988a931863caa93369b5bdf9d51989578cd42cc631e1ae2b4510e67fecd29',
  'js/gigui.js': '8d0bb7b7a36eba5584f73f7e3e4dc1c6d60cb83ee280d8bd2d3b7ec6ff156ebe',
  'js/googleauth.js': 'af35a8811b67dfa8266d75951c04f5ab16a73516a1b4ec902c8adc1a591b5799',
  'js/importhelp.js': 'bda7d6519a2e5c5de056bce05b7dd7437d0c759aeeb05eb5a5f62c8b4ba89ed5',
  'js/importname.js': 'd93f36bb749efe31daa2cb9663a073214fe1b1e49fc8ab2ec5980c50f5b3dd77',
  'js/ink.js': 'e96768bd824d66187070c1b6c76107db09f395edf629e1741b931e72831591d6',
  'js/library.js': 'd047fa8a553069c84ddfecfd892054fec2931327d4f7819d003431d0ed7a8ffc',
  'js/libsort.js': '89bc6f740abec2ce2ad48db226403d62b9308c589c306ee43701945762ceabe5',
  'js/main.js': 'aab51215c4c53acd04125b15ceb835d88872858e1d50db7477ab4f4f131eb1dc',
  'js/menubox.js': 'ec510f480d04acab2952ba8af23c18110e1969b3f87ddb571edfc022dd1c3a60',
  'js/names.js': 'adac5fe74ef1220ffa91723bd95d79d527a1a11818c1b73da459139adb3f3ea2',
  'js/newversion.js': 'df97c5b5a4776ef4bf29f7e211c8b6e78b95cadb1355027d9f4ce4395d44f64b',
  'js/nextlabel.js': 'd2e6432c606a1ba24b1c6554928d1847890f297824cd655decaefc26ebf33701',
  'js/nudge.js': 'f1ca240ba2782ad3e6ea95b7efdd92ab3b0db1bd62a71ce9ef5f9861d45882dd',
  'js/ocr.js': '1149979b3708b924ee479ebd208330daa61d32531d0685a233a75e25043539ba',
  'js/pagecache.js': '796c611c1435ca8560cc8bb3fce6afcc08e27cff42e6ef4f8f70eecf6048f5d1',
  'js/pasteimport.js': '3067d002ccc3f361a21b2829a66eb9387d0cbb4371ce4abefc43f270df13ecd0',
  'js/pdftext.js': 'b7ace49d9dbf0a2c59becd5864845165d1772a7e0461fea9d9b4a1339d6957e0',
  'js/pedal.js': 'efdd5dd64abc278da22faa359a183aef91f4e8aff02dddd3c8318b7b1d6c6214',
  'js/prerender.js': '1ce6280869b648377013b5b9a37ab7b80853f6c25b1c4b5e710cc9d5a6947405',
  'js/print.js': 'c9ff3e017d0d8d48f348901696d0c1fd2f1a6acc0ec91238ddd7b5ab981e5346',
  'js/qr.js': 'f872a5783558ada70ec7540334c0062a887c01cbfef0b80345038df656df0573',
  'js/readycheck.js': 'e1a41046bd27f9f570d5c8ce33630dd8c068c3b8897ce7bbf88ecac0c0874144',
  'js/recdate.js': 'ff05ffb15cbdd1da70f482f3c1d98de5b391723fa383363e5a602bd098758e2a',
  'js/reformat.js': '2c3fa8c2c76604a16410d34fb4839212aa55b34b3f7fd105f4fb32e5ecc0dac0',
  'js/reopen.js': '95de2f430646085406cfc6b2530d129797d59ca590a613f4683b4429ffb581e7',
  'js/restoreask.js': '5a455f521fb06481df08a1ac328eddb0d5f07a7cb32d26023a64ebcd23407fe6',
  'js/restoreplan.js': '326672ed948d5165cab38b30f576902549e51d046732e74bf58f00f81f070715',
  'js/saving.js': 'eb705557d869ec9ab1fe19fa055ee2e6865c73a5d9d53c3e10dcda82dd863a8d',
  'js/scan.js': '74a561004cef9d603163a71bfa36e5ab8b8b822a4fdee97805dc6e0450751583',
  'js/setlistpdf.js': '2b334b276cb5e2e132a7340dbe1a7dd07e42b0526aa8c3f6583f752b00be5c4d',
  'js/setlists.js': '21c627d3c9ed4d67f3cc14c3c3be89beaef93fa6b841712bd75835a99fea8dc9',
  'js/setlisttext.js': '7826d86980ed3d2e732bce19f202a324d8106bc01bcbf05efe303affb20907c9',
  'js/share.js': '9a6758610ae8928c4b319e389216bf24289a4215b5c58953261b73fdda27aaa4',
  'js/shareimport.js': 'b5652065aeec584b74c9688e0f332d2bb4200352c8ae7b6639959d6f467c1b45',
  'js/sharein.js': '05011315edc974bf742ff2e49aa44663e50f1fa89d4efb2dd4b6084ca0bbb3da',
  'js/shareink.js': 'ad78f52fc6f62d4f8732a4c04c2287096fc7b0ae1c155e03f9b36acb8dbf885b',
  'js/sharepack.js': '574431add3f63cda26133004c55a1b16e4a2be378a5096cbe13f2513c9551f36',
  'js/sharepdf.js': 'aee6804e9b08e654caa22351354bd1bcea075ea73afc891091780ec1698ef943',
  'js/songjump.js': 'efb9350ac38b9d9863f737a3fb6f1cd0604b3cf933fb847453b58b15ce07d012',
  'js/songlist.js': '0b7d22a612618f60a708af3e6d9283c9aceac2ffeeeafdc4000d315deb6128fe',
  'js/songpdf.js': 'e3386c63732c4d280a5f91ed168c6e5774c7005e15e72d749eebdf6f300131b0',
  'js/songsets.js': '7a5d10ba71b56ce2b5ab2e9b850f229a3896139ab96d8b7c383bdc101f011646',
  'js/split.js': '5d0727a7a1aa8f24fbf61f2261b85609cca3671ec4ad76cf3b78149e36167ce8',
  'js/store.js': 'aac2796c2b454d4147451eb717876cad195c88230257ca0c21174209240b48ab',
  'js/sync.js': '4e26c83291d42bfff6966910fcc312677d444af8512055ebd7e7700fe581151f',
  'js/syncapply.js': '798ff8c114aefa7d6961da8afcd29d597e88d38d53915bbea481757ee59becf8',
  'js/syncdialogs.js': 'cac66124dff60349c5bd2af50131989b998f1658bab16e599423feac6f00a052',
  'js/syncink.js': 'bb138ade0557f6c4c9d48c5c431aa9cc99b2aada4ab93f0cb750fd157e36d5ea',
  'js/synckeep.js': 'ea58fb105ff2ca5503c005c7153dde375e448fe9da24c3431dd2a2ec1ae4ebad',
  'js/syncmarks.js': 'f822c83e66a4cbd331bf07d4cb407c631ec33840771d67a34765d568cbe5d7e3',
  'js/syncmerge.js': '318a65f8882358cce4960500264cfa7e4ed8b706f30ac04a59896ff87536a78a',
  'js/syncplan.js': '2f3700099636d75e7635f5191f91c9e265be3c1f8b146cae1a98a8cbef67fea5',
  'js/syncui.js': '31678532cbd02bc16c1871a6e33feaf343fce114a79c69e506a27cc411f4c2f7',
  'js/undo.js': '10bcc5c27a5dd4ac91532ae92abfdb3b1e18828e004a532879672630b0b368a8',
  'js/util.js': '288b725780510e90519a075f8c9f2a38508fe16d8f6fe490e948198a1f98e6c3',
  'js/viewer.js': '0e12866ef286c08fc12b7de99d1ac87ba7e660923246e08223d80ac7e7890986',
  'js/zipread.js': '09d35e57ac8cc8a19425e6aecd2bfcb4eef9219775c28764b2c05ba5ef3ecec9',
  'js/zoom.js': '5d379fb316befc2a6c00a646f8b071a20e48ac4951fdcacd6d37083b6e1e03c7',
  'manifest.webmanifest': '79ec15330b282c216abfa4faef09f4ebf090a49bfbc5272c21220dfca9dd7b82',
  'vendor/fonts/barlow-400.ttf': 'a35caa4687f434d66453c1fe423d7074cfa9fd7ab80c19b0780f3862887d2fc9',
  'vendor/fonts/barlow-500.ttf': '91c841fdfa8e7b94ffedbb983a363947ba6ed720f3bbf0c71d48b618053655bc',
  'vendor/fonts/barlow-600.ttf': 'c15439e7a03af5714282ec1780ff7b0214ec6a7db96300b54928dbcd2569ca0c',
  'vendor/fonts/barlowcondensed-600.ttf': '0d85af813fc3ed87db0c6265515689b2eef5cbaf7aab17922528dfc95a2cd73f',
  'vendor/fonts/barlowcondensed-700.ttf': '7dde307fa887fc65ff5830cfada77a7decc5dae8d3c816c9d39ba3f1af1c4ed7',
  'vendor/jszip.min.js': 'acc7e41455a80765b5fd9c7ee1b8078a6d160bbbca455aeae854de65c947d59e',
  'vendor/pdf-lib.min.js': '0f9a5cad07941f0826586c94e089d89b918c46e5c17cf2d5a3c6f666e3bc694f',
  'vendor/pdf.min.js': '5b5799e6f8c680663207ac5b42ee14eed2a406fa7af48f50c154f0c0b1566946',
  'vendor/pdf.worker.min.js': 'feabdf309770ed24bba31a5467836cdc8cf639c705af27d52b585b041bb8527b',
  'vendor/qr/decode.js': '9d7c0bb9a53cf58db5499b437a92512847d560d2ac20eebfb17b1e3820552f29',
  'vendor/qr/index.js': '3e3d38c37ecc5691b1edcc5b0dd6882b78280dc7f2130168bd7df074d1b21e47',
  'vendor/tesseract/eng.traineddata': '5dc5d8d640a212c9d6184921ba103b186f50e0fed9ee716c53e6b312b400d747',
  'vendor/tesseract/tesseract-core-lstm.js': '48a3ee8e00924cb8c7f0cc0d099b1318fea120af56b3ee8fb3a70dd2311806c2',
  'vendor/tesseract/tesseract-core-lstm.wasm': '220e2e87551edccb85519796a170469f8ab2a8055216789e3b8b1ada18b7bc2b',
  'vendor/tesseract/tesseract.min.js': '9a4661785817fa85e73085494f15a90273783d55a6cced31815b76ab5713b074',
  'vendor/tesseract/worker.min.js': '16720b5be911600547e1c61ba781e9e9c387566cabc2983aab0a88cd7f0b678d',
};

/* The Content-Type this worker answers with, by file extension. Never copied from a stored entry: a stored entry can carry
   any header (a Refresh, a wrong type) with correct bytes. tools/checks.mjs fails when a PRECACHE extension has no line here. */
const TYPES = {
  css: 'text/css; charset=utf-8',
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  png: 'image/png',
  ttf: 'font/ttf',
  traineddata: 'application/octet-stream',
  wasm: 'application/wasm',
  webmanifest: 'application/manifest+json',
};

const BASE = new URL('./', self.location.href);   // this worker's own folder (the app lives under /setlist-stand/)
const typeOf = (key) => TYPES[(/\.([a-z0-9]+)$/i.exec(key === './' ? 'index.html' : key) || [])[1]] || 'application/octet-stream';
const urlOf = (key) => new URL(key, BASE).href;

/* The PRECACHE entry a request is for, or null. Only the path counts (a ?query is ignored); './' is the folder itself. */
function fileKey(url) {
  const u = new URL(url);
  if (u.origin !== BASE.origin || !u.pathname.startsWith(BASE.pathname)) return null;
  const rel = u.pathname.slice(BASE.pathname.length);
  const key = rel === '' ? './' : rel;
  return Object.prototype.hasOwnProperty.call(HASHES, key) ? key : null;
}

async function sha256(buf) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  let hex = '';
  for (const b of d) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/* What is stored for `key`: {} when nothing is (or the cache cannot be read), else {hit, bytes, ok} where ok says the bytes
   have the SHA-256 in HASHES. Looked at again on EVERY use: another page can change an entry between two requests. */
async function look(cache, key) {
  let hit;
  try { hit = await cache.match(urlOf(key), { ignoreVary: true }); } catch { return {}; }
  if (!hit) return {};
  try {
    const bytes = await hit.arrayBuffer();
    return { hit, bytes, ok: (await sha256(bytes)) === HASHES[key] };
  } catch {
    return { hit, bytes: null, ok: false, unreadable: true };      // stored, but it cannot be read now: not used, and not deleted (a good file must not be lost to one failed read; heal() writes over it)
  }
}

/* Every entry stored for that path (a ?query variant, and one stored with a Vary header, too). */
async function drop(cache, key) {
  try {
    for (const k of await cache.keys(urlOf(key), { ignoreSearch: true, ignoreVary: true })) await cache.delete(k, { ignoreVary: true });
  } catch { /* nothing more can be done here; the entry is still never used */ }
}

/* A stored file that is not the file: every entry for that path is deleted, so heal() sees it as missing, and the page is
   told (best effort: no page may be listening yet, or the worker may stop first; the file is never used either way). */
async function dropBad(cache, key) {
  await drop(cache, key);
  try {
    for (const c of await self.clients.matchAll({ includeUncontrolled: true, type: 'window' })) {
      if (c.url.startsWith(BASE.href)) c.postMessage({ type: 'ss-bad-file', file: key });      // this app's pages only, not the other sites on the address
    }
  } catch { /* the Problem log line is best effort */ }
}

/* The answer for `key` from the cache, or null: a NEW response made from the stored bytes, status 200, this worker's own
   Content-Type, no other header. */
async function fromCache(key) {
  try {
    const cache = await caches.open(CACHE);
    const got = await look(cache, key);
    if (got.bytes && got.ok) return new Response(got.bytes, { status: 200, headers: { 'Content-Type': typeOf(key) } });
    if (got.hit && !got.unreadable) await dropBad(cache, key);
  } catch { /* the cache cannot be read at all: the network answers */ }
  return null;
}

/* {cache:'reload'}: every file comes from the server, never from the browser's HTTP cache. GitHub Pages sends
   max-age=600, so a plain addAll() during a second deploy within ten minutes could store the OLD files under the NEW
   VERSION. addAll() still fails the whole install if any file does not arrive. Then every stored file is read back and
   must have the SHA-256 this version was made with: a deploy that is only half out (a stale copy at the server's edge, a
   login page for a file) fails the install, so the old version keeps running. */
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })));
    const wrong = [];
    for (const key of PRECACHE) {
      const got = await look(cache, key);
      if (!got.bytes || !got.ok) wrong.push(key);
    }
    if (wrong.length) {
      /* what failed goes, so the next try starts clean: another page can write into the cache of the NEXT version (its name is a date)
         an entry that addAll() does not replace (one stored with a Vary header, in Safari's engine), and every later try would fail */
      for (const key of wrong) await drop(cache, key);
      throw new Error(`stored files do not match the table: ${wrong.join(', ')}`);
    }
  })());
});

/* The offline copy refills itself (2026-11-23). Another site on the same github.io address can delete this app's cache
   (guitar-class's worker did: Cache Storage belongs to the whole address, not to a folder). js/boot.js asks for a check
   ('ss-heal') once per page load and after each update check, only when online. Missing files are fetched again ONLY
   when the server still has THIS version (its sw.js holds the same VERSION): otherwise a newer version is out, its own
   install fills its own cache, and this cache is left alone (no files of another version under this version's name).
   The cache is only (re)created once the version matched. (A newer worker activating in the middle of a refill could
   still see this cache come back; it reads only its own cache, and its next activate deletes this one again.)
   One refill at a time: a second request while one runs joins it (a load, a return to the screen and an 'online' burst
   close together must not fetch everything three times).
   Bytes too (2026-11-24): a stored file counts as present only when its bytes have the SHA-256 in HASHES; one that does not
   is deleted and counts as missing. 'whole' and 'healed' therefore mean every file is there AND is the file. Every file
   fetched must match the table before anything is stored. */
async function heal() {
  const have = (await caches.has(CACHE)) ? await caches.open(CACHE) : null;
  const looks = have ? await Promise.all(PRECACHE.map((key) => look(have, key))) : [];
  const missing = [];
  for (let i = 0; i < PRECACHE.length; i++) {
    const got = looks[i] || {};
    if (got.bytes && got.ok) continue;
    if (got.hit && !got.unreadable) await dropBad(have, PRECACHE[i]);
    missing.push(PRECACHE[i]);
  }
  if (!missing.length) return 'whole';
  let live;
  try {
    const res = await fetch('sw.js', { cache: 'no-store' });
    if (!res.ok) return 'offline';
    live = await res.text();
  } catch {
    return 'offline';
  }
  const m = /const\s+VERSION\s*=\s*'([^']+)'/.exec(live);
  if (!m || m[1] !== VERSION) return 'newer';
  /* Every answer is checked before ANY is stored: a hotel or school Wi-Fi login page can answer in place of a file (by a
     redirect, or as a page with status 200), and a refill never replaces a file already present, so a bad file would
     stay. Then nothing is stored, and the next time the app is on screen it tries again. The bytes are checked last: a
     file the server sends with the right type but other bytes is as bad as a login page. */
  let got;
  try {
    got = await Promise.all(missing.map(async (u) => {
      const res = await fetch(new Request(u, { cache: 'reload' }));
      const type = res.headers.get('content-type') || '';
      const bad = !res.ok || res.redirected || (/\.(js|css)$/.test(u) && /text\/html/i.test(type));
      if (bad) return null;
      const bytes = await res.arrayBuffer();
      return (await sha256(bytes)) === HASHES[u] ? [u, bytes] : null;
    }));
  } catch {
    return 'offline';
  }
  if (got.some((g) => !g)) return 'refused';
  /* A deploy can land while the files are arriving, and some of them would then be of the new version. Ask the server's
     VERSION again now that all have arrived: if it moved (or cannot be read), store nothing. */
  try {
    const again = await fetch('sw.js', { cache: 'no-store' });
    const m2 = again.ok && /const\s+VERSION\s*=\s*'([^']+)'/.exec(await again.text());
    if (!m2 || m2[1] !== VERSION) return 'newer';
  } catch {
    return 'offline';
  }
  const cache = await caches.open(CACHE);
  await Promise.all(got.map(([u, bytes]) => cache.put(urlOf(u), new Response(bytes, { status: 200, headers: { 'Content-Type': typeOf(u) } }))));
  return 'healed';
}

let healing = null;
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
  else if (event.data === 'ss-heal') {
    healing = healing || heal().finally(() => { healing = null; });
    event.waitUntil(healing.then(
      (r) => { if (event.source) event.source.postMessage({ type: 'ss-heal', result: r }); },
      () => {}));
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((k) => k.startsWith('setlist-stand-') && k !== CACHE)
      .map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

/* ---------- share target ---------- */
const INBOX = 'ss-share-inbox';         // not a setlist-stand-* name: activate's clean-up and the file check leave it alone
const SHARE_PATH = new URL('share-target', self.registration.scope).pathname;
const SHARE_LIMITS = { files: 20, bytes: 300e6, text: 1e6 };
const inboxUrl = (name) => new URL('ss-inbox/' + name, self.registration.scope).href;
/* Takes what was shared, keeps it in INBOX and sends the app to ./?shared=1. Only the newest share is kept. A file past the
   limits is left out and counted; anything that goes wrong sends ./?shared=failed (the app says so plainly). */
async function takeShare(req) {
  const back = (q) => Response.redirect(new URL('./?shared=' + q, self.registration.scope).href, 303);
  try {
    const form = await req.formData();
    const text = (k) => { const v = form.get(k); return typeof v === 'string' ? v.slice(0, SHARE_LIMITS.text) : ''; };
    await caches.delete(INBOX);
    const cache = await caches.open(INBOX);
    const meta = { title: text('title'), text: text('text'), url: text('url'), files: [], left: 0 };
    let total = 0;
    for (const f of form.getAll('files')) {
      if (!f || typeof f === 'string' || !f.size) continue;
      if (meta.files.length >= SHARE_LIMITS.files || total + f.size > SHARE_LIMITS.bytes) { meta.left++; continue; }
      total += f.size;
      await cache.put(inboxUrl('file-' + meta.files.length), new Response(f, { headers: { 'Content-Type': 'application/octet-stream' } }));
      meta.files.push({ name: String(f.name || '').slice(0, 200), type: String(f.type || '').slice(0, 100) });
    }
    await cache.put(inboxUrl('meta'), new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
    return back('1');
  } catch (err) {
    await caches.delete(INBOX).catch(() => {});
    return back('failed');
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (new URL(req.url).origin !== self.location.origin) return;
  if (req.method === 'POST' && new URL(req.url).pathname === SHARE_PATH) { event.respondWith(takeShare(req)); return; }
  if (req.method !== 'GET') return;

  event.respondWith((async () => {
    const key = fileKey(req.url);
    if (key) {
      const stored = await fromCache(key);
      if (stored) return stored;
    }
    /* A miss (or a stored file that failed, or a path that is not an app file) is answered from the network and NOT
       stored: after another site wiped this cache, the server may already hold a newer version, and its files must not
       land under this version's name. heal() is the one refill. */
    try {
      return await fetch(req);
    } catch (err) {
      if (req.mode === 'navigate') {
        const shell = await fromCache('index.html');
        if (shell) return shell;
      }
      throw err;
    }
  })());
});
