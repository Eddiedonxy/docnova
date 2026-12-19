/*
 * DocNova web: the conversion engines. Everything runs inside the browser on this device;
 * no file is uploaded anywhere.
 *  - pdf-lib (MIT) builds and edits PDFs: Image to PDF, Merge, Split, Text to PDF.
 *  - PDF.js (Apache 2.0) reads PDFs: PDF to Image, PDF to Text, PDF to Word, and the viewer.
 *  - JSZip (MIT) writes Excel and Word files: CSV to Excel, PDF to Word.
 * The same tools, messages and file names as the Android app (core/convert/Engines.kt).
 *
 * Every engine takes (files, options, progress) and returns {outputs: [{name, mime, blob}], note}.
 * progress(fraction, message) may throw "cancelled" to stop between steps.
 */
(() => {
  const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
  let pdfjs = null;
  async function pdfjsLib() {
    if (!pdfjs) {
      pdfjs = await import('./vendor/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', location.href).href;
    }
    return pdfjs;
  }
  const baseName = n => n.includes('.') ? n.slice(0, n.lastIndexOf('.')) : n;
  const PAGE = { A4: [595, 842], Letter: [612, 792] };
  const MARGIN = { None: 0, Small: 24, Normal: 48 };
  const QUALITY = { High: [2480, 0.92], Medium: [1754, 0.80], Small: [1240, 0.60] };
  const DPI = { High: 200, Medium: 150, Low: 100 };
  const FONT_SIZE = { Small: 10, Medium: 12, Large: 14 };
  const SEPARATOR = { Comma: ',', Semicolon: ';', Tab: '\t' };

  // Errors meant for the user are marked "friendly"; anything else shows a general message.
  const fail = msg => Object.assign(new Error(msg), { friendly: true });
  const unreadable = f => fail(`“${f.name}” couldn't be read. It may be damaged or password-protected.`);

  async function loadPdf(file) {
    try { return await PDFDocument.load(await file.arrayBuffer(), { ignoreEncryption: false }); }
    catch { throw unreadable(file); }
  }
  async function openPdfJs(file) {
    const lib = await pdfjsLib();
    try { return await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise; }
    catch { throw unreadable(file); }
  }
  const pdfBlob = bytes => new Blob([bytes], { type: 'application/pdf' });

  /** Decodes a picture and shrinks it so its longest side is at most maxSide, as a JPEG. */
  async function jpegOf(file, maxSide, quality) {
    let bitmap;
    try { bitmap = await createImageBitmap(file); }
    catch {
      // Older Safari: fall back to an <img>
      bitmap = await new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = () => rej(fail('A picture couldn\'t be read.')); img.src = URL.createObjectURL(file); });
    }
    const w = bitmap.width, h = bitmap.height, scale = Math.min(1, maxSide / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale)); canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); // transparent PNGs get a white background
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', quality));
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
  }

  // ------------------------------------------------------------ Image to PDF
  async function imagesToPdf(files, o, progress) {
    const doc = await PDFDocument.create();
    const [maxSide, q] = QUALITY[o.imageQuality];
    const m = MARGIN[o.margin];
    for (let i = 0; i < files.length; i++) {
      await progress(i / files.length, `Adding image ${i + 1} of ${files.length}`);
      const img = await jpegOf(files[i], maxSide, q);
      const image = await doc.embedJpg(img.bytes);
      let pw, ph;
      if (o.pageSize === 'Fit') { pw = img.width * 0.75 + 2 * m; ph = img.height * 0.75 + 2 * m; }
      else { const [a, b] = PAGE[o.pageSize]; [pw, ph] = img.width > img.height ? [b, a] : [a, b]; }
      const scale = Math.min((pw - 2 * m) / img.width, (ph - 2 * m) / img.height);
      const w = img.width * scale, h = img.height * scale;
      doc.addPage([pw, ph]).drawImage(image, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
    }
    await progress(0.98, 'Saving PDF');
    const name = files.length === 1 ? `${baseName(files[0].name)}.pdf` : `Images (${files.length} pages).pdf`;
    return { outputs: [{ name, mime: 'application/pdf', blob: pdfBlob(await doc.save()) }] };
  }

  // ------------------------------------------------------------ Merge
  async function merge(files, o, progress) {
    const out = await PDFDocument.create();
    let pages = 0;
    for (const f of files) {
      await progress(files.indexOf(f) / files.length, `Adding ${f.name}`);
      const src = await loadPdf(f);
      const copied = await out.copyPages(src, src.getPageIndices());
      copied.forEach(p => out.addPage(p));
      pages += copied.length;
    }
    await progress(0.98, 'Saving merged PDF');
    return { outputs: [{ name: `${baseName(files[0].name)} (merged).pdf`, mime: 'application/pdf', blob: pdfBlob(await out.save()) }], note: `${pages} pages from ${files.length} files` };
  }

  // ------------------------------------------------------------ Split
  function parseRanges(text, pageCount) {
    const parts = text.split(',').map(s => s.trim()).filter(Boolean);
    if (!parts.length) return null;
    const ranges = [];
    for (const part of parts) {
      const b = part.split('-').map(s => Number.parseInt(s.trim(), 10));
      if (b.some(Number.isNaN) || b.length > 2) return null;
      const r = b.length === 1 ? [b[0], b[0]] : b;
      if (r[0] < 1 || r[1] < r[0] || r[1] > pageCount) return null;
      ranges.push(r);
    }
    return ranges;
  }
  async function split(files, o, progress) {
    const outputs = [];
    for (const f of files) {
      const src = await loadPdf(f);
      const n = src.getPageCount();
      const ranges = o.splitMode === 'EveryPage' ? Array.from({ length: n }, (_, i) => [i + 1, i + 1]) : parseRanges(o.ranges, n);
      if (!ranges) throw fail(`“${f.name}” has ${n} pages. Check the page ranges and try again.`);
      for (let k = 0; k < ranges.length; k++) {
        await progress(k / ranges.length, `Making part ${k + 1} of ${ranges.length}`);
        const [a, b] = ranges[k];
        const part = await PDFDocument.create();
        (await part.copyPages(src, Array.from({ length: b - a + 1 }, (_, i) => a - 1 + i))).forEach(p => part.addPage(p));
        outputs.push({ name: `${baseName(f.name)} - ${a === b ? `page ${a}` : `pages ${a}-${b}`}.pdf`, mime: 'application/pdf', blob: pdfBlob(await part.save()) });
      }
    }
    return { outputs };
  }

  // ------------------------------------------------------------ PDF to Image
  async function pdfToImages(files, o, progress) {
    const outputs = [];
    const png = o.imageFormat === 'Png';
    for (const f of files) {
      const doc = await openPdfJs(f);
      for (let p = 1; p <= doc.numPages; p++) {
        await progress((p - 1) / doc.numPages, `Page ${p} of ${doc.numPages}`);
        const page = await doc.getPage(p);
        const viewport = page.getViewport({ scale: DPI[o.renderQuality] / 72 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport }).promise;
        const blob = await new Promise(r => canvas.toBlob(r, png ? 'image/png' : 'image/jpeg', 0.9));
        outputs.push({ name: `${baseName(f.name)} - page ${p}.${png ? 'png' : 'jpg'}`, mime: png ? 'image/png' : 'image/jpeg', blob });
        canvas.width = canvas.height = 0; // free the memory straight away (iPhones are strict about this)
      }
      doc.destroy();
    }
    return { outputs };
  }

  // ------------------------------------------------------------ PDF text (shared by PDF to Text and PDF to Word)
  async function pageTexts(file) {
    const doc = await openPdfJs(file);
    const pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const content = await (await doc.getPage(p)).getTextContent();
      pages.push(content.items.map(it => it.str + (it.hasEOL ? '\n' : '')).join(''));
    }
    doc.destroy();
    return pages;
  }
  const scannedNote = n => `No text found in ${n} ${n === 1 ? 'file' : 'files'}. Scanned PDFs need OCR, which arrives in Phase 4.`;

  async function pdfToText(files, o, progress) {
    const outputs = []; let empty = 0;
    for (const f of files) {
      await progress(files.indexOf(f) / files.length, `Reading ${f.name}`);
      const text = (await pageTexts(f)).join('\n\n');
      if (!text.trim()) { empty++; continue; }
      outputs.push({ name: `${baseName(f.name)}.txt`, mime: 'text/plain', blob: new Blob([text], { type: 'text/plain' }) });
    }
    return { outputs, note: empty ? scannedNote(empty) : null };
  }

  /** Same rule as the app: a line clearly shorter than a full line ends a paragraph. */
  function joinIntoParagraphs(text) {
    const lines = text.split('\n').map(l => l.trimEnd());
    const lengths = lines.map(l => l.length).filter(n => n > 0).sort((a, b) => a - b);
    const full = lengths.length ? lengths[Math.min(lengths.length - 1, Math.floor(lengths.length * 0.8))] : 0;
    const paragraphs = []; let cur = '';
    const flush = () => { if (cur.trim()) paragraphs.push(cur.trim()); cur = ''; };
    for (const line of lines) {
      if (!line.trim()) { flush(); continue; }
      if (cur) cur = cur.endsWith('-') ? cur.slice(0, -1) : cur + ' ';
      cur += line.trim();
      if (line.length < full * 0.7) flush();
    }
    flush();
    return paragraphs;
  }
  const xmlEsc = s => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  async function pdfToWord(files, o, progress) {
    const outputs = []; let empty = 0;
    for (const f of files) {
      await progress(files.indexOf(f) / files.length, `Reading ${f.name}`);
      const pages = (await pageTexts(f)).map(joinIntoParagraphs);
      if (pages.every(p => !p.length)) { empty++; continue; }
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
      zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
      let body = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>';
      pages.forEach((paras, i) => {
        if (i > 0) body += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
        paras.forEach(t => { body += `<w:p><w:pPr><w:spacing w:after="160"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEsc(t)}</w:t></w:r></w:p>`; });
      });
      body += '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>';
      zip.file('word/document.xml', body);
      const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      outputs.push({ name: `${baseName(f.name)}.docx`, mime, blob: await zip.generateAsync({ type: 'blob', mimeType: mime }) });
    }
    const notes = ['Text only: the words and paragraphs are kept, one Word page per PDF page. Pictures and exact layout are not.'];
    if (empty) notes.push(scannedNote(empty));
    return { outputs, note: notes.join(' ') };
  }

  // ------------------------------------------------------------ Text to PDF
  let poppins = null;
  async function textFont(doc) {
    // Poppins (the app's font) covers most Latin languages; it is embedded so any phone shows it the same.
    doc.registerFontkit(window.fontkit);
    if (!poppins) poppins = await (await fetch('./fonts/Poppins-Regular.ttf')).arrayBuffer();
    return doc.embedFont(poppins, { subset: true });
  }
  async function textToPdf(files, o, progress) {
    const outputs = [];
    for (const f of files) {
      await progress(files.indexOf(f) / files.length, `Typesetting ${f.name}`);
      const text = (await f.text()).slice(0, 2000000).replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
      const doc = await PDFDocument.create();
      const font = await textFont(doc);
      const size = FONT_SIZE[o.fontSize], lineH = size * 1.4;
      const [pw, ph] = PAGE[o.pageSize === 'Letter' ? 'Letter' : 'A4'];
      const m = Math.max(MARGIN[o.margin] ?? 24, 36), width = pw - 2 * m;
      const safe = s => [...s].map(ch => { try { font.encodeText(ch); return ch; } catch { return '?'; } }).join('');
      // Wrap each paragraph into lines that fit the page width.
      const lines = [];
      for (const para of text.split('\n')) {
        let line = '';
        for (const word of safe(para).split(/(\s+)/)) {
          const tryLine = line + word;
          if (font.widthOfTextAtSize(tryLine, size) <= width || !line) { line = tryLine; continue; }
          lines.push(line.trimEnd()); line = word.trimStart();
        }
        lines.push(line);
      }
      let page = null, y = 0;
      for (const line of lines) {
        if (!page || y < m + size) { page = doc.addPage([pw, ph]); y = ph - m - size; }
        if (line) page.drawText(line, { x: m, y, size, font, color: rgb(0, 0, 0) });
        y -= lineH;
      }
      if (!page) doc.addPage([pw, ph]);
      outputs.push({ name: `${baseName(f.name)}.pdf`, mime: 'application/pdf', blob: pdfBlob(await doc.save()) });
    }
    return { outputs };
  }

  // ------------------------------------------------------------ CSV to Excel
  function parseCsv(text, sep) {
    const rows = []; let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  const column = i => { let n = i + 1, s = ''; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
  async function csvToExcel(files, o, progress) {
    const outputs = [];
    for (const f of files) {
      await progress(files.indexOf(f) / files.length, `Reading ${f.name}`);
      const rows = parseCsv(await f.text(), SEPARATOR[o.separator]);
      const zip = new JSZip();
      const sheetName = xmlEsc(baseName(f.name).replace(/[\\/?*\[\]:]/g, ' ').slice(0, 31) || 'Sheet1');
      zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
      zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
      zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`);
      zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
      let sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
      rows.forEach((cells, r) => {
        sheet += `<row r="${r + 1}">`;
        cells.forEach((value, c) => {
          const v = value.trim(), ref = column(c) + (r + 1);
          if (!v) return;
          sheet += /^-?\d+(\.\d+)?$/.test(v) ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(value)}</t></is></c>`;
        });
        sheet += '</row>';
      });
      zip.file('xl/worksheets/sheet1.xml', sheet + '</sheetData></worksheet>');
      const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      outputs.push({ name: `${baseName(f.name)}.xlsx`, mime, blob: await zip.generateAsync({ type: 'blob', mimeType: mime }) });
    }
    return { outputs };
  }

  /** Renders PDF pages for the viewer into the given container, one canvas per page. */
  async function renderPdfInto(blob, container, onCount) {
    const lib = await pdfjsLib();
    const doc = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
    onCount && onCount(doc.numPages);
    const width = container.clientWidth - 24;
    for (let p = 1; p <= doc.numPages; p++) {
      if (!container.isConnected) break; // the user left the viewer
      const page = await doc.getPage(p);
      const base = page.getViewport({ scale: 1 });
      const scale = (width / base.width) * Math.min(2, window.devicePixelRatio || 1);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
      canvas.className = 'pdfpage'; canvas.style.width = '100%'; canvas.style.height = 'auto';
      container.appendChild(canvas);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    }
    return doc.numPages;
  }

  window.Engines = {
    image_to_pdf: imagesToPdf,
    merge_pdf: merge,
    split_pdf: split,
    pdf_to_image: pdfToImages,
    pdf_to_text: pdfToText,
    pdf_to_word: pdfToWord,
    txt_to_pdf: textToPdf,
    csv_to_excel: csvToExcel,
    renderPdfInto,
  };
})();
