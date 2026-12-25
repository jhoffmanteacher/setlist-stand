# Getting charts from chord websites into ChartShark

ChartShark can't download from Ultimate Guitar or other chord sites by itself. Those sites have no way for an app to ask
for a song, Ultimate Guitar's rules forbid copying their site by program, and a web page can't read another site's
pages. ChartShark works with what **you** copy or share from the page you are looking at. It never contacts the site.

## Paste chords (every tablet and phone)

1. On the chord site, select the chords and words (touch and hold, then drag the handles), and tap **Copy**.
2. In ChartShark: Menu (☰, top left) → **Import** → **Paste chords**.
3. Tap **Paste** (an iPad shows a small "Paste" bubble: tap it). Or touch and hold in the box and tap Paste.
4. Check the **Song** and **Artist** names, then set the **Key** with − and + and pick a **Text size** (Fit picks the
   biggest size that keeps every line on the page). The pages below the settings show the chart exactly as it will be
   saved.
5. Tap **Add to library**. The chart is saved as a PDF like any other song, in the collection that is showing (or your
   default collection). You can draw on it, crop it and add it to setlists.

It reads chords written above the words (how almost every site shows them), ChordPro (`[G]Today is [D]gonna`,
`{title: ...}`), and Ultimate Guitar's `[ch]` markup. Section names like `[Chorus]` print in bold, chords print in bold
dark blue, and guitar tab lines are kept as they are (they are not transposed). Pasting the same song with the same
settings a second time gives the same PDF, so ChartShark asks before adding it twice.

## Android: Share to ChartShark

Once ChartShark is installed on the Home Screen (Chrome menu → **Add to Home screen** or **Install app**), it appears
in Android's Share list.

- **Chords from a web page:** select the chords and words, tap **Share**, and pick **ChartShark**. The Paste chords
  box opens with the text in it (the song and artist come from the page's title when Chrome sends it, or from a first line like
  "Lantern Song - Kettle Hill"). Check them, set the key, and
  tap Add to library.
- **A whole page:** Chrome menu → Share → ChartShark sends only the page's address, and ChartShark can't open web pages,
  so the box opens empty with a note. Select the chords and share them instead.
- **A PDF** (from Files, Chrome's Downloads, Gmail, or Drive with **Send a copy**): Share → ChartShark names it and
  adds it when you tap Add. A PDF open in Chrome may share only its address: download it first.
- **A share package** (`... - ChartShark share.pdf` or `.zip`) someone sent you: Share → ChartShark opens Import a share package.

If ChartShark doesn't show up in the Share list, remove it from the Home Screen and install it again. Android adds it
to the Share list when the app is installed.

## iPad: what's possible

An iPad can't list a Home Screen app like ChartShark in its Share sheet. Apple allows that only for App Store apps.
There are three routes, best first:

### 1. Copy and Paste (no setup)

Select the chords on the page, **Copy**, switch to ChartShark, Menu (☰, top left) → Import → Paste chords → **Paste**. This is the
same on every site.

### 2. A Shortcut in Safari's Share sheet (set up once, about 3 minutes)

This adds **Chords to ChartShark** to Safari's Share sheet. It copies the chords on the page (what you selected, or
the page's chord block if you selected nothing) together with the song's name, ready to paste.

1. Settings → **Apps** → **Shortcuts** → **Advanced** → turn on **Allow Running Scripts**. (On iPadOS 16 and 17 it is
   Settings → Shortcuts → Advanced.)
2. Open the **Shortcuts** app and tap **+** to make a new shortcut. Name it **Chords to ChartShark**.
3. Tap the **ⓘ** button (or the name at the top → Details) and turn on **Show in Share Sheet**. Then tap the top
   line of the shortcut (**Receive … from Share Sheet**) and tick only **Safari web pages**.
4. Add the action **Run JavaScript on Web Page**. Delete the example code in it and paste this in its place:

   ```js
   var text = String(window.getSelection() || '').trim();
   if (!text) {
     var best = '';
     document.querySelectorAll('pre').forEach(function (p) {
       var t = p.innerText || '';
       if (t.length > best.length) best = t;
     });
     text = best;
   }
   completion(text ? '{title: ' + document.title + '}\n' + text : '');
   ```

5. Add the action **Copy to Clipboard**.
6. Add the action **Show Notification** and type: *Chords copied. In ChartShark: Menu, Import, Paste chords, Paste.*

To use it: on a chord page in Safari, tap **Share** → **Chords to ChartShark** (the first time, tap **Allow**). Then
open ChartShark → Menu (☰, top left) → Import → Paste chords → **Paste**. The song and artist fill themselves in from the page's
title.

The Shortcut can't open ChartShark for you. A Shortcut can only open a web address in Safari, and Safari keeps its own
separate copy of ChartShark with no library in it. So you switch to ChartShark yourself.

The Shortcut runs on your iPad only, on the page you are looking at, and reads what is on your screen, like Copy does.
It sends nothing anywhere.

### 3. PDFs

No setup: Share → **Save to Files**, then in ChartShark: Menu (☰, top left) → Import → **PDFs from Files** (or Add PDFs) and pick it.

Or set up the **PDF to ChartShark** Shortcut once, so a PDF goes to one folder in one tap:

1. In the **Files** app (iCloud Drive or On My iPad), make a folder named **ChartShark Inbox**.
2. Shortcuts app → **+**. Name it **PDF to ChartShark**. In its details (ⓘ) turn on **Show in Share Sheet**. Then tap
   the top line (**Receive … from Share Sheet**) and tick only **PDFs** and **Files**.
3. Add the action **Save File**. Turn **Ask Where to Save** off and pick the **ChartShark Inbox** folder.
4. Add the action **Show Notification**: *Saved. In ChartShark: Menu, Import, PDFs from Files.*

To use it: open the PDF in Safari (or Mail, or Files) → Share → **PDF to ChartShark**. Then ChartShark → Menu (☰, top left) → Import →
**PDFs from Files** → ChartShark Inbox, and pick them (Select lets you take several). ChartShark can't empty that folder:
delete the PDFs in Files once they are added (if you pick one again, ChartShark asks before adding it twice).

**Why not Google Drive?** ChartShark's Google Drive permission lets it see only the files it saved there itself. That
keeps the rest of your Drive private from the app, but it also means a PDF a Shortcut saves into the ChartShark folder in
Drive would never reach a sync. Files is the drop-off that works.

## In the app

Menu (☰, top left) → **Import** → **From a website or another app** shows these same steps, with a **Copy script** button for the
chords Shortcut.
