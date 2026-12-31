/* The one menu (Jonathan, 2026-12-23: less stuff in the top bar): the three lines at the top left, on both tabs. It holds what used to be
   buttons on the Library (Import, Share songs, Back up / Sync, Collections) and on the Setlists list (Import from a file, Download all),
   and the Foot pedal box. It is a menuBox() drawn as a side panel (js/menubox.js); this file says what is in it and what each item does.
   A new item is one more entry in menuItems() and one more line in run(); tests open one through openAppMenu() in
   tools/loops/harness.mjs. Every item runs inside the tap that chose it (a file chooser needs that). */
import {$} from './util.js';
import {state, liveItems} from './store.js';
import {menuBox} from './menubox.js';
import {shareSongs} from './share.js';
import {openPaste} from './pasteimport.js';
import {openImportHelp} from './importhelp.js';
import {driveSetUp, syncNow, openDriveBox} from './syncui.js';
import {backupNow} from './backup.js';
import {openManager, inShown, shownColl} from './collections.js';
import {downloadAll} from './downloadall.js';
import {chooseTextFile} from './setlisttext.js';
import {pedalBox} from './pedal.js';
import {openGetCode} from './dropui.js';

/* Import (Jonathan, 2026-11-28: every way in, in one menu). It opens as a second box over nothing: the menu has closed. */
const IMPORT_ITEMS = [
  {id: 'files', label: 'PDFs from Files', hint: 'Pick PDF charts on this tablet (the same as Add PDFs)'},
  {id: 'paste', label: 'Paste chords', hint: 'Make a clean chart from chords copied off a web page'},
  {id: 'web', label: 'From a website or another app', hint: 'Share chords or PDFs from a browser: Android, and iPad Shortcuts'},
  {id: 'split', label: 'Split a songbook', hint: 'Cut one big PDF into separate songs'},
  {id: 'getcode', label: 'Get charts with a code', hint: 'Type or scan a code from another ChartShark'},
  {id: 'import', label: 'Import a share package', hint: 'Add songs from a file someone sent you'},
  {id: 'chartupdate', label: 'Import chart updates', hint: 'Replace charts with cleaned-up versions from one file'},
  {id: 'setlist', label: 'Setlist from a file', hint: 'Make a setlist from a text file or PDF list'},
];

const shownSets = () => state.sets.filter(inShown);
/* Made each time the menu opens: the Sync hint depends on whether Drive has been used here, Download all on the collection shown. */
function menuItems(){
  const coll = shownColl(), anySongs = shownSets().some(st => liveItems(st).some(it => it.type === 'song'));
  const songs = 'Songs', back = 'Back up and sync', more = 'Setlists and more';
  return [
    {group: songs, id: 'import', label: 'Import', hint: 'PDFs, pasted chords, a songbook, a share package, a setlist'},
    {group: songs, id: 'share', label: 'Share songs', hint: 'Send charts to another ChartShark user'},
    {group: songs, id: 'getcode', label: 'Get charts with a code', hint: 'Type or scan a code from another ChartShark'},
    {group: back, id: 'sync', label: 'Sync with Google Drive', hint: driveSetUp() ? 'Keep your tablets the same' : 'Connect Google Drive first'},
    {group: back, id: 'backup', label: 'Back up everything', hint: 'Save one file with every PDF, setlist and note'},
    {group: back, id: 'restore', label: 'Restore from backup', hint: 'Bring your library back from a backup file'},
    {group: back, id: 'drive', label: 'Google Drive settings', hint: 'Connect or disconnect'},
    {group: more, id: 'colls', label: 'Collections', hint: 'Make, rename or delete a collection'},
    {group: more, id: 'dlall', label: 'Download all setlists', hint: coll ? `Charts and song lists of ${coll.name}, in one zip file` : 'Setlist charts and song lists, in one zip file', disabled: !anySongs},
    {group: more, id: 'pedal', label: 'Foot pedal', hint: 'Test or set up a Bluetooth page-turn pedal'},
  ];
}

function importBox(opener){
  return menuBox({title: 'Import', items: IMPORT_ITEMS, opener, run: name => {
    if(name === 'files') $('#file').click();
    else if(name === 'split') $('#splitFile').click();
    else if(name === 'import') $('#shareFile').click();
    else if(name === 'getcode') openGetCode();
    else if(name === 'chartupdate') $('#chartUpdateFile').click();
    else if(name === 'setlist') chooseTextFile();
    else if(name === 'paste') return openPaste();
    else if(name === 'web') return openImportHelp();
  }});
}

/* `opener` is the menu button: it has focus, so every box opened from here gives the focus back to it. */
export function openAppMenu(opener){
  return menuBox({title: 'Menu', side: true, items: menuItems(), opener, run: name => {
    if(name === 'import') return importBox(opener);
    else if(name === 'share') return shareSongs();
    else if(name === 'getcode') openGetCode();
    else if(name === 'sync') return syncNow();                       // sync, or the sign-in dialog first
    else if(name === 'backup') return backupNow();                   // the same backup as the reminder's Back up now
    else if(name === 'restore') $('#restoreFile').click();
    else if(name === 'drive') openDriveBox();
    else if(name === 'colls') openManager();
    else if(name === 'dlall') downloadAll(shownSets(), shownColl());
    else if(name === 'pedal') pedalBox(opener);
  }});
}
