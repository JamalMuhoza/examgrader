/* Exam Tool - PDF / CSV / XLSX export and optional Google Apps Script cloud saving */
'use strict';

const Export = (() => {
  // Build one jsPDF document from rendered page canvases
  function newDoc() {
    const { jsPDF } = window.jspdf;
    return new jsPDF({ unit: 'pt', format: 'letter', compress: true });
  }
  function addCanvasPage(doc, canvas, first) {
    if (!first) doc.addPage('letter', 'portrait');
    const url = canvas.toDataURL('image/jpeg', 0.86);
    doc.addImage(url, 'JPEG', 0, 0, 612, 792, undefined, 'FAST');
  }

  // add a page from an already encoded JPEG data URL (used to build the class PDF from cached student pages)
  function addJpegPage(doc, url, first) {
    if (!first) doc.addPage('letter', 'portrait');
    doc.addImage(url, 'JPEG', 0, 0, 612, 792, undefined, 'FAST');
  }

  // pages: array of canvases (one per exam page, in order)
  function pdfFromCanvases(canvases, title) {
    const doc = newDoc();
    doc.setProperties({ title: title || 'Graded exam', creator: 'Exam Tool' });
    canvases.forEach((c, i) => addCanvasPage(doc, c, i === 0));
    return doc;
  }

  function csv(rows) {
    return rows.map(r => r.map(v => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',')).join('\r\n') + '\r\n';
  }

  function xlsx(header, rows, sheetName, stats) {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
    ws['!cols'] = header.map(h => ({ wch: Math.max(8, Math.min(28, String(h).length + 2)) }));
    XLSX.utils.book_append_sheet(wb, ws, (sheetName || 'Grades').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
    if (stats) {
      const ws2 = XLSX.utils.aoa_to_sheet(stats);
      XLSX.utils.book_append_sheet(wb, ws2, 'Item analysis');
    }
    return XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  }

  // ---------- multi-sheet workbook with Excel's own colour-scale rules ----------
  // sheets: [{ name, header, rows, scale: header => boolean (columns that get the red-yellow-green scale), footer: [[...], ...] (optional rows below, after one blank row) }]
  // Returns a Promise of the .xlsx bytes. The colour scale is a conditional-formatting rule (cfRule colorScale: red at the lowest value, yellow at the median, dark green at the highest),
  // not cell fills, so Excel and Sheets shade every value on a gradient and update it when a value is edited.
  const SCALE = { lo: 'FFF8696B', mid: 'FFFFEB84', hi: 'FF1E7B34' };   // red (lowest), yellow, dark green (highest)
  function colW(header, rows, i) {
    let w = String(header[i] === undefined ? '' : header[i]).length + 2;
    rows.slice(0, 60).forEach(r => { const v = r[i]; if (v !== null && v !== undefined) w = Math.max(w, String(v).length + 1); });
    return { wch: Math.max(8, Math.min(32, w)) };
  }
  async function book(sheets) {
    const wb = XLSX.utils.book_new(), used = new Set(), plan = [];
    sheets.forEach(sh => {
      const foot = sh.footer && sh.footer.length ? [[], ...sh.footer] : [];
      const ws = XLSX.utils.aoa_to_sheet([sh.header, ...sh.rows, ...foot]);
      ws['!cols'] = sh.header.map((h, i) => colW(sh.header, sh.rows, i));
      let nm = String(sh.name || 'Sheet').replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Sheet', k = 2;
      while (used.has(nm.toLowerCase())) { const suf = ' ' + (k++); nm = nm.slice(0, 31 - suf.length) + suf; }
      used.add(nm.toLowerCase());
      XLSX.utils.book_append_sheet(wb, ws, nm);
      const cols = [];
      if (sh.scale && sh.rows.length) sh.header.forEach((h, i) => { if (sh.scale(String(h))) cols.push(XLSX.utils.encode_col(i)); });
      plan.push({ name: nm, cols, n: sh.rows.length });
    });
    const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    return decorate(buf, plan);
  }
  async function decorate(buf, plan) {
    const z = await JSZip.loadAsync(buf);
    const xml = async p => (z.file(p) ? z.file(p).async('string') : '');
    const wbx = await xml('xl/workbook.xml'), rels = await xml('xl/_rels/workbook.xml.rels');
    const relTarget = {};
    (rels.match(/<Relationship\b[^>]*>/g) || []).forEach(t => { const id = (t.match(/\bId="([^"]+)"/) || [])[1], tg = (t.match(/\bTarget="([^"]+)"/) || [])[1]; if (id && tg) relTarget[id] = tg; });
    const unesc = t => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    const fileOf = {};
    (wbx.match(/<sheet\b[^>]*>/g) || []).forEach(t => { const n = (t.match(/\bname="([^"]*)"/) || [])[1], rid = (t.match(/\br:id="([^"]+)"/) || [])[1]; if (n !== undefined && relTarget[rid]) fileOf[unesc(n)] = 'xl/' + relTarget[rid].replace(/^\/?(xl\/)?/, ''); });
    const AFTER = ['<dataValidations', '<hyperlinks', '<printOptions', '<pageMargins', '<pageSetup', '<headerFooter', '<rowBreaks', '<colBreaks', '<customProperties', '<cellWatches', '<ignoredErrors', '<smartTags', '<drawing', '<legacyDrawing', '<legacyDrawingHF', '<picture', '<oleObjects', '<controls', '<webPublishItems', '<tableParts', '<extLst'];
    for (const p of plan) {
      const f = fileOf[p.name]; if (!f) continue;
      let x = await xml(f); if (!x) continue;
      // frozen header row
      x = x.replace(/<sheetView\b([^>]*?)\/>/, '<sheetView$1><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/></sheetView>');
      if (p.cols.length) {
        const cf = p.cols.map((c, i) => `<conditionalFormatting sqref="${c}2:${c}${p.n + 1}"><cfRule type="colorScale" priority="${i + 1}"><colorScale><cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/><color rgb="${SCALE.lo}"/><color rgb="${SCALE.mid}"/><color rgb="${SCALE.hi}"/></colorScale></cfRule></conditionalFormatting>`).join('');
        let at = -1;
        for (const tag of AFTER) { const i = x.indexOf(tag); if (i >= 0 && (at < 0 || i < at)) at = i; }
        if (at < 0) at = x.lastIndexOf('</worksheet>');
        x = x.slice(0, at) + cf + x.slice(at);
      }
      z.file(f, x);
    }
    return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  }

  // ---------- Cloud (Google Apps Script web app) ----------
  async function cloudPost(url, token, payload, opts) {
    const body = JSON.stringify({ ...Auth.fields(token), ...payload });
    const keep = !!(opts && opts.keepalive) && body.length < 60000;   // browsers allow keepalive requests up to 64 KB
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body, redirect: 'follow', keepalive: keep });
    const txt = await r.text();
    let j; try { j = JSON.parse(txt); } catch (e) { throw new Error('Server did not return JSON: ' + txt.slice(0, 120)); }
    if (!j.ok) { Auth.rejected(j); throw new Error(j.error || 'Server error'); }
    return j;
  }

  // one ZIP from [{ name, data (Blob | ArrayBuffer | string) }]
  async function zip(files) {
    const z = new JSZip();
    files.forEach(f => z.file(f.name, f.data));
    return z.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }

  return { pdfFromCanvases, newDoc, addCanvasPage, addJpegPage, csv, xlsx, book, cloudPost, zip };
})();
