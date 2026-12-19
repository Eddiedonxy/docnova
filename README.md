# DocNova (web)

**Live: https://eddiedonxy.github.io/docnova/**

DocNova by DonxyTech: convert, merge, split and read documents, right in the browser.
Made for iPhone users (and anyone without the Android app). Add it to your home screen
to use it like an app; it also works offline after the first visit.

## Private by design
Every conversion runs **inside your browser, on your device**. Files are never uploaded.
Your library is kept in this browser (IndexedDB) until you delete it.

## Tools that work on the web
Image to PDF, Merge PDF, Split PDF, PDF to Image, PDF to Text, PDF to Word (text only),
Text to PDF, CSV to Excel. The viewer shows PDFs, images and text files.
More tools (Word/Excel/PowerPoint/HTML to PDF, OCR, scanning, editing) work in the Android app
and come to the web version step by step.

## Add to your home screen
- **iPhone (Safari):** Share button > Add to Home Screen > Add.
- **Android (Chrome):** menu > Add to Home screen / Install app.

## How it's built
- `index.html`: the app (screens, design, animations). Generated from the same design and tool list as the Android app.
- `engines.js`: the conversions. `storage.js`: the library. `sw.js`: offline support.
- Libraries (in `vendor/`): pdf-lib (MIT), PDF.js (Apache 2.0), JSZip (MIT/GPLv3, used under MIT), fontkit (MIT).
  Font: Poppins (SIL Open Font License). Licences are in `licenses/`.

© DonxyTech
