/* Exam Tool - render an online worksheet record from a class site onto page images, so the normal scan pipeline
   (EGLib.readPage / CV) reads it like a scanned paper. Ported from the class sites' worksheet code (wsPages, wsMount draw(),
   wsText, wsNote, wsStroke, handParts): same blank pages (the printable PDF drawn by pdf.js at 1275 px wide), same bubble fill,
   same typed-text style, same pen lines.

   WSRender.ready() -> Promise   loads jsPDF / pdf.js when missing and the font (call before your own Layout.compute)
   WSRender.pages(def, rec, opts?) -> Promise<HTMLCanvasElement[]>   one canvas per page, Layout.RW x Layout.RH (1275 x 1650)
     def  : the worksheet / quiz definition (EGLib exam definition, as the class server's wsdef / egSubmissions return it)
     rec  : the stored online record. Fields used (all optional):
            mc  {qid: 'A'..'E' | ''}                      chosen bubbles
            sa  {qid: {t | text: string, ink: b64 | bool}}  typed answer per written question; ink as a JPEG base64 string is
                                                            the student's answer-box picture (pen + typed), drawn into the box
            crops / inkCrops {qid: jpegB64}               answer-box pictures (the class server's "written answers.json")
            tx {qid: text}, tn [{p, q, x, y, t, pitch}], ops [{p, k:'s', pts:[[xmm, ymm]...]}], id ['1','2'..] | '12..', name
                                                            the worksheet editor's own state (drafts), drawn as the editor does
     opts : {sid, name, crops}  student ID / name to print on page 1 (bubbles filled) and extra answer-box pictures
   Classic script; needs Layout and U loaded (EGLib too, when present). pdf.js and jsPDF are loaded from cdnjs when missing
   (same versions as the Exam Tool and the class sites). */
'use strict';

const WSRender = (() => {
  const me = document.currentScript && document.currentScript.src;
  const BASE = me ? new URL('../', me).href : new URL('./', location.href).href;
  const LET = 'ABCDE', FS = 3.7, INK = '#1a2c8f', BUB = '#1b1b1b';
  const PG = {};

  const CDN = { pdf: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', worker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
    jspdf: 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js' };
  const LOADING = {};
  function loadJS(src) {
    if (!LOADING[src]) LOADING[src] = new Promise((ok, no) => {
      const sc = document.createElement('script'); sc.src = src; sc.crossOrigin = 'anonymous';
      sc.onload = () => ok(true); sc.onerror = () => { delete LOADING[src]; no(new Error('Could not load ' + src)); };
      document.head.appendChild(sc);
    });
    return LOADING[src];
  }
  async function libsReady() {
    if (!(window.jspdf && window.jspdf.jsPDF)) await loadJS(CDN.jspdf);
    if (!window.pdfjsLib) await loadJS(CDN.pdf);
    if (window.pdfjsLib && !pdfjsLib.GlobalWorkerOptions.workerSrc) pdfjsLib.GlobalWorkerOptions.workerSrc = CDN.worker;
  }
  function fontReady() {
    if (window.EGLib && EGLib.init) return EGLib.init();
    return Layout.fontReady() ? Promise.resolve(true) : Layout.loadFont(BASE + 'fonts/DejaVuSans.ttf');
  }

  // blank printed pages as canvases 1275 px wide (the class site's wsPages, kept as canvases); cached per definition
  function blankPages(def, L) {
    const k = def.id + '|' + def.version + '|' + JSON.stringify(def).length;
    if (!PG[k]) {
      PG[k] = (async () => {
        const buf = Layout.buildPDF(def, L).output('arraybuffer');
        const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
        const out = [];
        for (let n = 1; n <= doc.numPages; n++) {
          const pg = await doc.getPage(n);
          const v = pg.getViewport({ scale: Layout.RW / pg.getViewport({ scale: 1 }).width });
          const c = document.createElement('canvas');
          c.width = Math.round(v.width); c.height = Math.round(v.height);
          const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
          await pg.render({ canvasContext: x, viewport: v }).promise;
          out.push(c);
        }
        return out;
      })();
      PG[k].catch(() => { delete PG[k]; });
    }
    return PG[k];
  }

  // H_2O, Ca^2+ -> [[0,'H'],[-1,'2'],[0,'O']] (class site handParts)
  function handParts(t) {
    const out = []; let i = 0, buf = '';
    const fl = () => { if (buf) { out.push([0, buf]); buf = ''; } };
    t = String(t);
    while (i < t.length) {
      const ch = t[i], rest = t.slice(i + 1); let m = null;
      if (ch === '^') m = /^(\{[^}]*\}|[+\-−]?\d+[+\-−]?|[+\-−]|[A-Za-z]+)/.exec(rest);
      else if (ch === '_') m = /^(\{[^}]*\}|\d+|[A-Za-z]+)/.exec(rest);
      if (m) { fl(); out.push([ch === '^' ? 1 : -1, m[1].replace(/^\{|\}$/g, '').replace(/-/g, '−')]); i += 1 + m[1].length; }
      else { buf += ch; i++; }
    }
    fl(); return out;
  }
  function wd(x, s, fs) { let w = 0; handParts(s).forEach(p => { x.font = (p[0] ? Math.round(fs * 0.66) : fs) + 'px Arial,sans-serif'; w += x.measureText(p[1]).width; }); return w; }
  function wrapLines(x, t, fs, W) {
    const lines = [];
    String(t).split('\n').forEach(par => { let cur = ''; par.split(' ').forEach(w => { const n = cur ? cur + ' ' + w : w; if (cur && wd(x, n, fs) > W) { lines.push(cur); cur = w; } else cur = n; }); lines.push(cur); });
    return lines;
  }
  function drawLine(x, l, px, py, fs) {
    handParts(l).forEach(p => { const f = p[0] ? Math.round(fs * 0.66) : fs; x.font = f + 'px Arial,sans-serif'; x.fillText(p[1], px, py + (p[0] > 0 ? -fs * 0.38 : p[0] < 0 ? fs * 0.22 : 0)); px += x.measureText(p[1]).width; });
    return px;
  }
  // typed text in a box (class site wsText): wraps, shrinks when it would overflow
  function text(x, t, b, k) {
    let lines = [], fs = FS * k; const pad = 1.5 * k, W = b.w * k - 2 * pad, H = b.h * k - 2 * pad;
    for (let tries = 0; tries < 8; tries++) { lines = wrapLines(x, t, fs, W); if (lines.length * fs * 1.3 <= H || fs < FS * k * 0.55) break; fs *= 0.88; }
    x.fillStyle = INK; x.textBaseline = 'alphabetic';
    lines.forEach((l, i) => drawLine(x, l, b.x * k + pad, b.y * k + pad + fs * (1 + i * 1.3), fs));
  }
  // typed note placed where the student clicked (class site wsNote)
  function note(x, n, b, k) {
    const fs = FS * k, W = Math.max(10 * k, (b.x + b.w - 1.5 - n.x) * k), lines = wrapLines(x, n.t, fs, W), lh = (n.pitch || FS * 1.3) * k;
    x.fillStyle = INK; x.textBaseline = 'alphabetic';
    lines.forEach((l, i) => drawLine(x, l, n.x * k, n.y * k + i * lh, fs));
  }
  // pen line (class site wsStroke), points in mm
  function stroke(x, op, k) {
    if (op.k === 'e' || !op.pts || !op.pts.length) return;
    x.save(); x.strokeStyle = INK; x.lineWidth = 0.45 * k; x.lineCap = 'round'; x.lineJoin = 'round'; x.beginPath();
    op.pts.forEach((q, j) => { if (j) x.lineTo(q[0] * k, q[1] * k); else x.moveTo(q[0] * k, q[1] * k); });
    if (op.pts.length === 1) x.lineTo(op.pts[0][0] * k + 0.1, op.pts[0][1] * k);
    x.stroke(); x.restore();
  }
  function dot(x, cx, cy, r) { x.fillStyle = BUB; x.beginPath(); x.arc(cx, cy, r, 0, 7); x.fill(); }
  function loadImg(b64) {
    return new Promise(ok => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => ok(null); im.src = /^data:/.test(b64) ? b64 : 'data:image/jpeg;base64,' + b64; });
  }

  async function pages(def, rec, opts = {}) {
    rec = rec || {}; opts = opts || {};
    await libsReady();
    await fontReady();
    const L = Layout.compute(def);
    const blanks = await blankPages(def, L);
    const mc = rec.mc || {}, sa = rec.sa || {}, tx = rec.tx || {}, tn = Array.isArray(rec.tn) ? rec.tn : [], ops = Array.isArray(rec.ops) ? rec.ops : [];
    // answer-box pictures (pen + typed, cut from the student's composed page): drawn into the box instead of re-typing the text
    const crops = Object.assign({}, rec.inkCrops || {}, rec.crops || {}, opts.crops || {});
    Object.keys(sa).forEach(q => { const v = sa[q] && sa[q].ink; if (typeof v === 'string' && v.length > 100 && !crops[q]) crops[q] = v; });
    const imgs = {};
    await Promise.all(Object.keys(crops).filter(q => crops[q]).map(async q => { imgs[q] = await loadImg(crops[q]); }));
    let id = rec.id != null && rec.id !== '' ? rec.id : (opts.sid != null ? String(opts.sid) : '');
    if (typeof id === 'string') id = id.replace(/\D/g, '');
    const name = rec.name || opts.name || '';
    const nd = L.cover && L.cover.id ? L.cover.id.cols.length : 0;
    if (typeof id === 'string' && id) {
      if (L.cover && L.cover.idText) id = id.split('');
      else if (id.length <= nd) id = ('000000000000' + id).slice(-nd).split('');
      else id = id.slice(-nd).split('');
    }
    if (!Array.isArray(id)) id = [];
    const saOf = q => L.sa.find(s => s.qid === q);

    return blanks.map((bl, i) => {
      const c = document.createElement('canvas'); c.width = Layout.RW; c.height = Layout.RH;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(bl, 0, 0, c.width, c.height);
      const k = c.width / 215.9;
      // multiple choice bubbles
      L.mc.forEach(q => { if (q.page !== i + 1) return; const v = String(mc[q.qid] || '').toUpperCase(); const ch = v ? q.choices[LET.indexOf(v)] : null; if (ch) dot(x, ch.x * k, ch.y * k, q.r * k * 0.82); });
      // written answers
      L.sa.forEach(s => {
        if (s.page !== i + 1) return;
        const im = imgs[s.qid];
        if (im) { x.drawImage(im, s.box.x * k, s.box.y * k, s.box.w * k, s.box.h * k); return; }
        const a = sa[s.qid] || {}, t = tx[s.qid] || a.t || a.text || '';
        if (t) text(x, t, s.box, k);
      });
      tn.forEach(n => { if (n.p !== i || !n.t || imgs[n.q]) return; const s = saOf(n.q); if (s) note(x, n, s.box, k); });
      // page 1: name and student ID (written digits and filled bubbles)
      const cv = L.cover;
      if (i === 0 && cv) {
        if (name && cv.name) text(x, name, { x: cv.name.x + 12, y: cv.name.y - 0.6, w: cv.name.w - 12, h: cv.name.h }, k);
        if (cv.idCells && id.join('')) {
          x.fillStyle = INK; x.font = Math.round(5 * k) + 'px Arial,sans-serif'; x.textAlign = 'center';
          id.forEach((d, j) => { const cc = cv.idCells[j]; if (cc && d != null && d !== '') x.fillText(String(d), (cc.x + cc.w / 2) * k, (cc.y + cc.h / 2 + 1.8) * k); });
          x.textAlign = 'start';
        } else if (cv.idText && id.join('')) text(x, id.join(''), { x: cv.idText.x + 1.5, y: cv.idText.y + 0.6, w: cv.idText.w - 2, h: cv.idText.h }, k);
        if (cv.id) cv.id.cols.forEach((col, ci) => {
          const d = id[ci]; if (d === undefined || d === null || d === '') return;
          const bb = col.bubbles[+d]; if (bb) dot(x, bb.x * k, bb.y * k, cv.id.r * k * 0.82);
          const w = col.write; if (!w) return;
          x.fillStyle = INK; x.font = Math.round(4.4 * k) + 'px Arial,sans-serif'; x.textAlign = 'center';
          x.fillText(String(d), (w.x + w.w / 2) * k, (w.y + w.h / 2 + 1.6) * k); x.textAlign = 'start';
        });
      }
      // pen lines
      ops.forEach(op => { if (op.p === i) stroke(x, op, k); });
      return c;
    });
  }

  // jsPDF, pdf.js and the font loaded (Layout.compute needs jsPDF and the font)
  async function ready() { await libsReady(); await fontReady(); return true; }

  return { pages, ready, handParts };
})();
window.WSRender = WSRender;
