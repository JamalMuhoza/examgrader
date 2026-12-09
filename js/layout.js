/* Exam Tool - layout manifest (mm) and print-ready template PDF (jsPDF) */
'use strict';

const Layout = (() => {
  // Physical page: US Letter, all geometry in millimetres, origin top-left.
  const PAGE = { w: 215.9, h: 279.4 };
  const DPI = 150;
  const PX = DPI / 25.4;                 // px per mm on the rectified canvas
  const RW = Math.round(PAGE.w * PX);   // 1275
  const RH = Math.round(PAGE.h * PX);   // 1650
  const MK = { size: 8, inset: 10 };
  const MKC = MK.inset + MK.size / 2;   // marker centre offset from the page edge
  const MARKERS = [                      // TL, TR, BR, BL centres
    { x: MKC, y: MKC }, { x: PAGE.w - MKC, y: MKC },
    { x: PAGE.w - MKC, y: PAGE.h - MKC }, { x: MKC, y: PAGE.h - MKC }
  ];
  // Page code: 20 small squares on the top edge between the markers.
  const CODE = { n: 20, cell: 3.0, pitch: 4.2, y: 11.5 };
  CODE.x0 = (PAGE.w - ((CODE.n - 1) * CODE.pitch + CODE.cell)) / 2;
  const SAFE = { x0: 11, x1: 204.9, y0: 26, y1: 258 };
  const CONTENT = { top: 29, bottom: 256, left: 24, right: 196 };
  const BUB_R = 2.4;
  const LETTERS = ['A', 'B', 'C', 'D', 'E'];

  function codeBits(hash, page) {
    const bits = [1, 0];
    for (let i = 7; i >= 0; i--) bits.push((hash >> i) & 1);
    for (let i = 5; i >= 0; i--) bits.push((page >> i) & 1);
    const chk = (hash * 3 + page * 5 + 7) & 15;
    for (let i = 3; i >= 0; i--) bits.push((chk >> i) & 1);
    return bits;
  }
  function decodeBits(bits) {
    if (bits.length !== CODE.n || bits[0] !== 1 || bits[1] !== 0) return null;
    let hash = 0, page = 0, chk = 0;
    for (let i = 2; i < 10; i++) hash = (hash << 1) | bits[i];
    for (let i = 10; i < 16; i++) page = (page << 1) | bits[i];
    for (let i = 16; i < 20; i++) chk = (chk << 1) | bits[i];
    if (((hash * 3 + page * 5 + 7) & 15) !== chk || page < 1) return null;
    return { hash, page };
  }
  function codeCells() {
    const out = [];
    for (let i = 0; i < CODE.n; i++) out.push({ x: CODE.x0 + i * CODE.pitch + CODE.cell / 2, y: CODE.y + CODE.cell / 2 });
    return out;
  }
  // Bottom page code (Dec 2026): 20 cells mirrored below, [0,1] start + 16 bit hash16 (MSB first) + 2 bit check
  function codeBits2(hash16) {
    const bits = [0, 1];
    for (let i = 15; i >= 0; i--) bits.push((hash16 >> i) & 1);
    let pc = 0; for (let i = 0; i < 16; i++) pc += (hash16 >> i) & 1;
    const chk = (pc + 1) & 3;
    bits.push((chk >> 1) & 1, chk & 1);
    return bits;
  }
  function decodeBits2(bits) {
    if (!bits || bits.length !== CODE.n || bits[0] !== 0 || bits[1] !== 1) return null;
    let h = 0, pc = 0;
    for (let i = 2; i < 18; i++) { h = (h << 1) | bits[i]; pc += bits[i]; }
    const chk = (bits[18] << 1) | bits[19];
    if (((pc + 1) & 3) !== chk) return null;
    return { hash16: h };
  }
  const CODE2_Y = PAGE.h - CODE.y - CODE.cell;   // top edge of the bottom strip cells
  function codeCells2() {
    const out = [];
    for (let i = 0; i < CODE.n; i++) out.push({ x: CODE.x0 + i * CODE.pitch + CODE.cell / 2, y: CODE2_Y + CODE.cell / 2 });
    return out;
  }
  function examHash16(exam) { return U.hash16(exam.id + '|' + (exam.version || '')); }
  function examHash(exam) { return U.hash8(exam.id + '|' + (exam.version || '')); }

  const PTMM = 0.3528; // mm per point
  function lh(pt, k = 1.22) { return pt * PTMM * k; }

  // ---------- Unicode font (DejaVu Sans) for typed text with symbols the standard PDF fonts lack (⁻ ² ₂ × − →) ----------
  let UNI = null, uniLoading = null;
  function loadFont(url = 'fonts/DejaVuSans.ttf') {
    if (UNI) return Promise.resolve(true);
    if (!uniLoading) uniLoading = fetch(url).then(r => { if (!r.ok) throw new Error('font ' + r.status); return r.arrayBuffer(); }).then(buf => {
      const b = new Uint8Array(buf); let bin = '';
      for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
      UNI = btoa(bin); return true;
    }).catch(() => { uniLoading = null; return false; });
    return uniLoading;
  }
  const NONLATIN = /[^\x00-\xff]/;
  function needsUni(...texts) { return !!UNI && texts.some(t => NONLATIN.test(String(t || ''))); }
  function uniFont(doc) {
    if (!doc.__uni) { doc.addFileToVFS('DejaVuSans.ttf', UNI); doc.addFont('DejaVuSans.ttf', 'DejaVu', 'normal'); doc.__uni = true; }
    return 'DejaVu';
  }
  function setF(doc, style, uni) { if (uni) doc.setFont(uniFont(doc), 'normal'); else doc.setFont('helvetica', style); }
  const imgFmt = src => /^data:image\/png/.test(src) ? 'PNG' : 'JPEG';

  // ---------- rich text: ^{..} superscript, _{..} subscript ----------
  const MARK = /\^\{([^{}]*)\}|_\{([^{}]*)\}|\$([^$\n]+)\$/g;
  const mathCache = new Map();   // LaTeX -> { src (png data URL), wEx, hEx, vEx } filled by prepareMath
  const EXEM = 0.431;            // MathJax ex height in em
  const hasMarkup = t => /\^\{[^{}]*\}|_\{[^{}]*\}/.test(String(t || '')) || (mathCache.size > 0 && [...String(t || '').matchAll(/\$([^$\n]+)\$/g)].some(m => mathCache.has(m[1])));
  const SCRIPT = 0.68;
  function runsOf(text) {
    const out = []; let last = 0, m;
    text = String(text || ''); MARK.lastIndex = 0;
    while ((m = MARK.exec(text))) {
      if (m[3] !== undefined && !mathCache.has(m[3])) { MARK.lastIndex = m.index + 1; continue; }   // a dollar sign pair that is not rendered math stays text
      if (m.index > last) out.push({ t: text.slice(last, m.index), k: 0 });
      if (m[3] !== undefined) out.push({ t: '', k: 3, m: mathCache.get(m[3]), tex: m[3] });
      else out.push({ t: m[1] !== undefined ? m[1] : m[2], k: m[1] !== undefined ? 1 : -1 });
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push({ t: text.slice(last), k: 0 });
    return out;
  }
  // rendered math: size in mm at a font size (never taller than about 1.3 text lines)
  function mathBox(r, size) {
    const e = r.m, u = EXEM * size * PTMM, k = Math.min(1, lh(size) * 1.3 / (e.hEx * u));
    return { w: e.wEx * u * k, h: e.hEx * u * k, d: -e.vEx * u * k };
  }
  function runW(doc, r, size) { if (r.k === 3) return mathBox(r, size).w + 0.4; doc.setFontSize(r.k ? size * SCRIPT : size); return doc.getTextWidth(r.t); }
  // greedy word wrap of runs; a word may hold several runs ("H_{2}O"); lines are { runs: [...] }
  function richWrap(doc, text, width, size, style, uni) {
    setF(doc, style, uni);
    const lines = [];
    String(text || '').replace(/\r/g, '').split('\n').forEach(par => {
      if (!par.trim()) { lines.push(''); return; }
      const words = []; let cur = [];
      runsOf(par).forEach(r => {
        const t = uni ? r.t : U.pdfText(r.t);
        if (r.k === 3) { cur.push(r); return; }
        if (r.k) { cur.push({ t, k: r.k }); return; }
        t.split(/(\s+)/).forEach(seg => {
          if (!seg) return;
          if (/^\s+$/.test(seg)) { if (cur.length) words.push(cur); cur = []; }
          else cur.push({ t: seg, k: 0 });
        });
      });
      if (cur.length) words.push(cur);
      doc.setFontSize(size); const sp = doc.getTextWidth(' ');
      let line = [], lw = 0;
      const wOf = rs => rs.reduce((a, r) => a + runW(doc, r, size), 0);
      words.forEach(wd => {
        const ww = wOf(wd);
        // a word wider than the line is broken (after ')' or before '(' when possible); its pieces join without a space
        (ww > width ? breakWord(doc, wd, width, size) : [wd]).forEach((pc, pi) => {
          const pw = pi ? wOf(pc) : (pc === wd ? ww : wOf(pc)), sep = pi ? 0 : sp;
          if (line.length && lw + sep + pw > width) { lines.push({ runs: line }); line = []; lw = 0; }
          if (line.length && sep) { line.push({ t: ' ', k: 0 }); lw += sp; }
          line.push(...pc); lw += pw;
        });
      });
      if (line.length) lines.push({ runs: line });
    });
    doc.setFontSize(size);
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines;
  }
  // split one over-long word (array of runs) into pieces no wider than width: breaks after ')' or before '(' first, then anywhere
  function breakWord(doc, wd, width, size) {
    const segs = []; let cur = [];
    wd.forEach(r => {
      if (r.k) { cur.push(r); return; }
      r.t.split(/(?<=\))|(?=\()/).forEach((f, i) => { if (!f) return; if (i && cur.length) { segs.push(cur); cur = []; } cur.push({ t: f, k: 0 }); });
    });
    if (cur.length) segs.push(cur);
    const wOf = rs => rs.reduce((a, r) => a + runW(doc, r, size), 0);
    const pieces = []; let pc = [], pw = 0;
    const flush = () => { if (pc.length) pieces.push(pc); pc = []; pw = 0; };
    segs.forEach(sg => {
      const w = wOf(sg);
      if (pw + w <= width) { pc.push(...sg); pw += w; return; }
      flush();
      if (w <= width) { pc.push(...sg); pw = w; return; }
      sg.forEach(r => r.k === 3 ? (pw + runW(doc, r, size) > width && pc.length && flush(), pc.push(r), pw += runW(doc, r, size)) : [...r.t].forEach(ch => {   // a segment wider than the line: break between characters
        const c = { t: ch, k: r.k }, cw = runW(doc, c, size);
        if (pw + cw > width && pc.length) flush();
        const last = pc[pc.length - 1];
        if (last && last.k === c.k) last.t += ch; else pc.push(c);
        pw += cw;
      }));
    });
    flush();
    return pieces;
  }
  function drawRuns(doc, runs, x, y, size) {
    runs.forEach(r => {
      if (r.k === 3) { const b = mathBox(r, size); try { doc.addImage(r.m.src, 'PNG', x, y + b.d - b.h, b.w, b.h, 'm:' + r.tex); } catch (e) { console.error('math', e); } x += b.w + 0.4; return; }
      doc.setFontSize(r.k ? size * SCRIPT : size);
      const dy = r.k === 1 ? -size * 0.36 * PTMM : r.k === -1 ? size * 0.2 * PTMM : 0;
      doc.text(r.t, x, y + dy);
      x += doc.getTextWidth(r.t);
    });
    doc.setFontSize(size);
  }

  // ---------- text helpers ----------
  // width of one line of (rich) text in mm
  function textW(doc, text, size, uni) {
    if (!String(text || '').trim()) return 0;
    if (hasMarkup(text)) { setF(doc, 'normal', uni); const ln = richWrap(doc, text, 1e5, size, 'normal', uni)[0]; return ln && ln.runs ? ln.runs.reduce((a, r) => a + runW(doc, r, size), 0) : 0; }
    setF(doc, 'normal', uni); doc.setFontSize(size);
    return doc.getTextWidth(uni ? String(text) : U.pdfText(text));
  }
  function wrap(doc, text, width, size, style = 'normal', uni = false) {
    if (hasMarkup(text)) return richWrap(doc, text, width, size, style, uni);
    setF(doc, style, uni); doc.setFontSize(size);
    // a token wider than the line: the rich wrapper breaks it at a sensible place (never past the column edge)
    if ((uni ? String(text || '') : U.pdfText(text)).split(/\s+/).some(t => t && doc.getTextWidth(t) > width)) return richWrap(doc, text, width, size, style, uni);
    const paras = (uni ? String(text || '') : U.pdfText(text)).replace(/\r/g, '').split('\n');
    const lines = [];
    for (const p of paras) {
      if (!p.trim()) { lines.push(''); continue; }
      lines.push(...doc.splitTextToSize(p, width));
    }
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines;
  }


  // ---------- math: $...$ LaTeX rendered once to a crisp PNG (MathJax 3 SVG output, no fonts to embed) ----------
  const MJ_URL = 'https://cdnjs.cloudflare.com/ajax/libs/mathjax/3.2.2/es5/tex-svg.min.js';
  let mjLoading = null;
  function loadMJ() {
    if (window.MathJax && window.MathJax.tex2svg) return Promise.resolve(true);
    if (!mjLoading) {
      window.MathJax = { startup: { typeset: false }, svg: { fontCache: 'none' } };
      mjLoading = new Promise(res => {
        const sc = document.createElement('script'); sc.src = MJ_URL; sc.async = true;
        sc.onload = () => { const pr = window.MathJax.startup && window.MathJax.startup.promise; (pr || Promise.resolve()).then(() => res(true), () => res(false)); };
        sc.onerror = () => { mjLoading = null; res(false); };
        document.head.appendChild(sc);
      });
    }
    return mjLoading;
  }
  async function renderMath(tex) {
    if (mathCache.has(tex)) return mathCache.get(tex);
    if (!(await loadMJ())) return null;
    try {
      const node = window.MathJax.tex2svg(tex, { display: false });
      if (node.querySelector('[data-mjx-error]')) return null;
      const svg = node.querySelector('svg');
      const wEx = parseFloat(svg.getAttribute('width')), hEx = parseFloat(svg.getAttribute('height'));
      const va = /vertical-align:\s*(-?[\d.]+)ex/.exec(svg.getAttribute('style') || ''), vEx = va ? +va[1] : 0;
      const S = 40;   // pixels per ex
      svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      svg.setAttribute('width', (wEx * S) + 'px'); svg.setAttribute('height', (hEx * S) + 'px');
      svg.setAttribute('style', 'color:#000');
      const xml = new XMLSerializer().serializeToString(svg);
      const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
      await img.decode();
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(wEx * S)); c.height = Math.max(1, Math.ceil(hEx * S));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const e = { src: c.toDataURL('image/png'), wEx, hEx, vEx };
      mathCache.set(tex, e); return e;
    } catch (err) { console.error('math', tex, err); return null; }
  }
  function mathTexts(exam) {
    const out = new Set(), add = t => { String(t || '').replace(/\$([^$\n]+)\$/g, (_, x) => { out.add(x); return ''; }); };
    (exam.mc || []).forEach(q => { add(q.stem); (q.choices || []).forEach(add); });
    (exam.sa || []).forEach(q => { add(q.prompt); (q.parts || []).forEach(add); });
    return [...out];
  }
  // render every $...$ of the exam (call before compute / buildPDF); resolves true when all rendered
  async function prepareMath(exam) {
    const need = mathTexts(exam).filter(t => !mathCache.has(t));
    if (!need.length) return true;
    const r = await Promise.all(need.map(renderMath));
    return r.every(Boolean);
  }
  async function mathPreview(tex) { const e = await renderMath(tex); return e ? { src: e.src, w: e.wEx * 8, h: e.hEx * 8 } : null; }

  // ---------- versions ----------
  function versionRoot(exam) { return (exam && exam.versionOf) || (exam && exam.id); }
  function makeVersion(exam, letter, opts = {}) {
    const v = JSON.parse(JSON.stringify(exam));
    ['layout', 'layoutSig', 'printedSig', 'created', 'updated'].forEach(k => delete v[k]);
    v.id = U.uid('e_'); v.version = letter || 'B'; v.versionOf = versionRoot(exam);
    const rnd = U.rng(v.id + '|' + v.version);
    const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    let order = shuffle((v.mc || []).map((q, i) => i));
    if (order.length > 1 && order.every((o, i) => o === i)) order.push(order.shift());   // never the same order as A
    v.mc = order.map(i => v.mc[i]);
    if (opts.shuffleWritten) { const so = shuffle((v.sa || []).map((q, i) => i)); v.sa = so.map(i => v.sa[i]); }
    return v;
  }

  // ---------- layout computation ----------
  // homework / quiz (Nov 25 2026): ten multiple choice on page 1, no exception. Try two columns with smaller and smaller type, then one
  // full-width column (choices side by side), then smaller pictures; the first arrangement that fits is used.
  function compute(exam) {
    const L0 = compute0(exam);
    if (!L0._over || !isCompact(exam) || exam._mcScale) { delete L0._over; return L0; }
    const cfg = [];
    [0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65].forEach(m => cfg.push({ _mcScale: m }));
    [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65].forEach(m => cfg.push({ _wide: true, _mcScale: m }));
    [0.85, 0.7, 0.55, 0.45, 0.35, 0.28, 0.22, 0.17].forEach(k => { cfg.push({ _mcScale: 0.65, _picK: k }); cfg.push({ _wide: true, _mcScale: 0.65, _picK: k }); });
    for (const c of cfg) { const L = compute0(Object.assign({}, exam, c)); if (!L._over) { delete L._over; L.hash = L0.hash; L.hash16 = L0.hash16; return L; } }
    delete L0._over; return L0;
  }
  function compute0(exam) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'letter' });
    const L = {
      version: 2, page: PAGE, dpi: DPI, markers: MARKERS, markerSize: MK.size, code: CODE,
      hash: examHash(exam), hash16: examHash16(exam), pages: [], mc: [], sa: [], cover: null, texts: [], issues: []
    };
    const PT = 25.4 / 72;   // mm per PDF point (pictures cut from the teacher's PDF)
    // ---- cover (exam) or a compact header strip on page 1 (homework, quiz) ----
    const S2 = exam.style === 2;   // new standard (Dec 2026): minimal cover, nothing repeated on inner pages, black rule, two-column multiple choice
    const nd = S2 && exam.idDigits === 0 ? 0 : Math.max(1, Math.min(12, exam.idDigits | 0 || 7));
    const compact = isCompact(exam), head = compact || !!exam.noCover;   // exam.noCover (Dec 2026): exam starts on page 1 under a header strip, no cover page
    L.kind = kindOf(exam); L.style = S2 ? 2 : 1;
    const TC = compact || (S2 && exam.mcColumns !== 1);   // multiple choice in two columns
    let headEnd = null;
    if (head) {
      const cover = { page: 1, compact: true };
      cover.name = { x: CONTENT.left, y: 37.4, w: 110, h: 8 };       // writing area; the Name line is its bottom edge
      cover.score = { x: 146, y: 36.6, w: 50, h: 9.6 };
      if (L.kind === 'homework' || L.kind === 'quiz') {
        // homework and quiz (Nov 25 2026): the student ID in single-digit boxes beside the label (typed online, or one digit per box on paper); no bubbles
        const ND = Math.max(4, Math.min(10, exam.idDigits | 0 || 6)), CW = 7.6, CX = CONTENT.left + 22;
        cover.idCells = Array.from({ length: ND }, (_, i) => ({ x: CX + i * CW, y: 49.6, w: CW, h: 9.4 }));
        cover.idText = { x: CX, y: 49.6, w: ND * CW, h: 9.4 };
        cover.idBox = { x: CONTENT.left, y: 49.6, w: 22 + ND * CW, h: 9.4 };
        cover.id = { r: BUB_R, cols: [], flat: true, none: true };
        cover.end = 62.4;
        L.cover = cover; L.pages.push({ no: 1, kind: 'head' }); headEnd = cover.end + 3.4;
      } else if (exam.noId) {
        cover.name = { x: CONTENT.left, y: 44.4, w: 110, h: 8 }; cover.score = { x: 146, y: 43.6, w: 50, h: 9.6 };
        cover.id = { r: BUB_R, cols: [], flat: true, none: true }; cover.end = 56.4; cover.school = true;
        L.cover = cover; L.pages.push({ no: 1, kind: 'head' }); headEnd = cover.end + 3.4;
      } else {
      // flat student ID: one horizontal row of bubbles 0-9 per digit, rows stacked in up to two blocks side by side
      const idTop = 52.4, rowH = 6.2, pitch = 6.0, blockW = 86;
      const per = nd <= 3 ? nd : Math.ceil(nd / 2);
      cover.idBox = { x: CONTENT.left, y: idTop, w: CONTENT.right - CONTENT.left, h: per * rowH + 1.6 };
      cover.id = { r: BUB_R, cols: [], flat: true };
      for (let c = 0; c < nd; c++) {
        const bx = CONTENT.left + Math.floor(c / per) * blockW, cy = idTop + 0.8 + rowH / 2 + (c % per) * rowH;
        const write = { x: bx + 6, y: cy - 2.9, w: 6, h: 5.8 };
        const bubbles = [];
        for (let d = 0; d < 10; d++) bubbles.push({ d, x: bx + 17.5 + d * pitch, y: cy });
        cover.id.cols.push({ c, x: write.x + write.w / 2, y: cy, label: { x: bx + 2.6, y: cy }, write, bubbles });
      }
      cover.end = cover.idBox.y + cover.idBox.h + 2.6;   // separator line under the strip
      L.cover = cover;
      L.pages.push({ no: 1, kind: 'head' });
      headEnd = cover.end + 3.4;
      }
    } else {
      const cover = { page: 1 };
      cover.name = { x: CONTENT.left, y: 74, w: 112, h: 14 };
      cover.score = { x: 146, y: 74, w: 50, h: 30 };
      let idTop = 110;
      if (S2) { cover.name = { x: CONTENT.left, y: 140, w: CONTENT.right - CONTENT.left, h: 12 }; cover.score = { x: 146, y: 32, w: 50, h: 30 }; idTop = 186; }   // Dec 9 2026: no score box printed; the graded total is written top right   // Dec 9 2026: block centred on the page
      const colW = 7.2;
      const idX0 = CONTENT.left + 4;
      cover.idBox = { x: CONTENT.left, y: idTop, w: nd * colW + 8, h: 0 };
      cover.id = { r: BUB_R, cols: [] };
      for (let c = 0; c < nd; c++) {
        const x = idX0 + c * colW + colW / 2;
        const write = { x: x - 3, y: idTop + 7, w: 6, h: 7 };
        const bubbles = [];
        for (let d = 0; d < 10; d++) bubbles.push({ d, x, y: idTop + 19 + d * 6.2 });
        cover.id.cols.push({ c, x, write, bubbles });
      }
      cover.idBox.h = nd ? 19 + 10 * 6.2 + 1 : 0;
      if (!nd) { cover.id.none = true; cover.idBox.w = 0; }
      if (S2 && nd) {   // style 2 (Dec 7 2026, teacher): no bubble grid, one box where the student writes the ID
        cover.id = { r: BUB_R, cols: [], none: true };
        cover.idBox = { x: CONTENT.left, y: idTop, w: 80, h: 12 };
        cover.idWrite = { x: CONTENT.left, y: idTop, w: 80, h: 12 };
      }
      cover.instr = { x: cover.idBox.x + cover.idBox.w + 8, y: idTop, w: CONTENT.right - (cover.idBox.x + cover.idBox.w + 8) };
      L.cover = cover;
      L.pages.push({ no: 1, kind: 'cover' });
    }

    // ---- pages kept from the teacher's document in front of the questions (for example the original cover) ----
    let page = 1, y = CONTENT.bottom + 1;
    const newPage = (kind) => { page++; L.pages.push({ no: page, kind }); y = CONTENT.top; };
    const fitBox = (img, maxW, maxH) => { const w0 = img.wpt * PT, h0 = img.hpt * PT, k = Math.min(1, maxW / w0, maxH / h0); return { w: w0 * k, h: h0 * k }; };
    L.extra = [];
    // homework / quiz: the questions start under the header strip; pages kept from the teacher's document go after the questions
    const frontPages = () => (exam.frontPages || []).forEach(fp => {
      newPage('extra');
      const f = fitBox(fp.img, CONTENT.right - CONTENT.left, CONTENT.bottom - CONTENT.top);
      L.extra.push({ id: fp.id, page, kind: 'extra', img: { x: CONTENT.left + (CONTENT.right - CONTENT.left - f.w) / 2, y: CONTENT.top, w: f.w, h: f.h } });
      y = CONTENT.bottom + 1;
    });
    if (head) y = headEnd; else frontPages();

    // ---- MC pages ----
    const mcs = exam.mc || [];
    // homework / quiz: type and rows get smaller when ten questions do not fit on their page (MS < 1)
    const MS = compact ? (exam._mcScale || 1) : 1, RH6 = Math.max(MS < 0.8 ? 4.6 : 4.7, 6.4 * MS), MR = compact && MS < 0.8 ? 2.0 : BUB_R;   // small type: slightly smaller bubbles
    const STEM_PT = 10.5 * MS, CH_PT = 10 * MS, STEM_LH = lh(STEM_PT), CH_LH = lh(CH_PT);
    L.mcScale = MS;
    // homework / quiz: two columns filled column by column (a question never splits); exam: one column
    const stemX = 31, bubX = 34, chX = 39.5;
    const COLDX = 89, COL2_X0 = 108.5;
    const FLAT_TXT = BUB_R + (chX - bubX), FLAT_GAP = 5.2;  // side-by-side choices: bubble edge to text, text end to the next bubble edge (room for marks)                     // column 2 offset; left edge of column 2's mark lane
    const WIDE = compact && !!exam._wide;   // ten questions that do not fit in two columns: one full-width column, choices side by side on one line
    const stemW = TC && !WIDE ? 76 : CONTENT.right - stemX, chW = stemW - (chX - stemX);
    // original look: one scale for every cut-out so the type size stays even (shrunk only when the widest piece needs it)
    const lookOn = q => exam.keepLook !== false && q.look && !q.useText && (q.look.stem || (q.look.choices || []).some(Boolean));
    let maxS = 0, maxC = 0;
    mcs.filter(lookOn).forEach(q => { if (q.look.stem) maxS = Math.max(maxS, q.look.stem.wpt * PT); (q.look.choices || []).forEach(c => { if (c) maxC = Math.max(maxC, c.wpt * PT); }); });
    const LS = Math.min(1, maxS ? stemW / maxS : 1, maxC ? chW / maxC : 1);
    L.lookScale = LS;
    const PK = compact ? (exam._picK || 1) : 1;   // homework / quiz: pictures shrink with the type when ten questions need it
    const imgsH = (imgs, w) => (imgs || []).filter(Boolean).reduce((a, im) => a + fitBox(im, w, 70 * PK).h + 1.2, 0);
    const placed = [];
    mcs.forEach((q, qi) => {
      const look = lookOn(q);
      const uni = !look && exam.uniText === true && !!UNI;   // one font for every question (symbols and scripts print the same everywhere)
      const nCh = Math.max(2, Math.min(5, (q.choices || []).length || 4));
      let stemLines = [], stemH, stemImg = null, numY = null;
      const sc = look ? q.look.stem : null;
      if (sc) {
        const f = { w: sc.wpt * PT * LS, h: sc.hpt * PT * LS };
        const k = Math.min(1, stemW / f.w); f.w *= k; f.h *= k;
        const base = sc.base !== null && sc.base !== undefined ? sc.base * PT * LS * k : Math.min(f.h, 3.4);
        const off = Math.max(0.3, 3.7 - base);
        stemImg = { dy: off, w: f.w, h: f.h }; numY = off + base;
        stemH = off + f.h + 1.6;
      } else {
        stemLines = q.stem && q.stem.trim() ? wrap(doc, q.stem, stemW, STEM_PT, 'normal', uni) : [];
        stemH = Math.max(1, stemLines.length) * STEM_LH + 1.4;
      }
      const sImgs = (!look ? (q.imgs || []) : []).filter(Boolean).map(im => fitBox(im, stemW, 70 * PK));
      stemH += sImgs.reduce((a, f) => a + f.h + 1.2, 0);
      const rows = [], chs = [];
      // homework / quiz: short one-line choices side by side (A B C / D E), each bubble beside its choice
      let flat = null;
      if (false && compact && !look && !(q.choiceImgs || []).some(Boolean)) {   // Nov 25 2026: choices always one per line (no side-by-side choices)
        const texts = Array.from({ length: nCh }, (_, i) => String((q.choices || [])[i] || ''));
        const avail = stemX + stemW - (bubX - BUB_R) + FLAT_GAP;
        const cell = FLAT_TXT + Math.max(...texts.map(t => textW(doc, t, CH_PT, uni))) + FLAT_GAP;
        const per = Math.min(nCh, Math.floor(avail / cell));
        // every choice on one line, or one choice per line (never two rows of side-by-side choices)
        if (per >= nCh && !texts.some(t => /\n/.test(t))) {
          flat = { per: nCh, nRows: 1, cw: avail / nCh, lines: texts.map(t => wrap(doc, t, 1000, CH_PT, 'normal', uni)) };
          flat.xs = texts.map((t, i) => i * flat.cw);
        } else if (!texts.some(t => /\n/.test(t))) {
          // Nov 25 2026: choices of different lengths still go on one line when their real widths fit (gaps shared out evenly)
          const ws = texts.map(t => FLAT_TXT + textW(doc, t, CH_PT, uni)), tot = ws.reduce((a, b) => a + b, 0), gap = (avail - tot) / nCh;
          if (gap >= 2.6) {
            const g = Math.min(gap, 9); let acc = 0;
            flat = { per: nCh, nRows: 1, cw: 0, xs: ws.map(w => { const x0 = acc; acc += w + g; return x0; }), lines: texts.map(t => wrap(doc, t, 1000, CH_PT, 'normal', uni)) };
          }
        }
      }
      for (let i = 0; i < nCh && !flat; i++) {
        const cc = look ? (q.look.choices || [])[i] : null;
        if (cc) {
          let w = cc.wpt * PT * LS, h = cc.hpt * PT * LS; const k = Math.min(1, chW / w); w *= k; h *= k;
          let dy, by;
          if (cc.center || cc.base === null || cc.base === undefined) { dy = 0.6; by = Math.max(3.2, dy + h / 2); }
          else { const base = cc.base * PT * LS * k; dy = Math.max(0.3, 4.45 - base); by = Math.max(3.2, dy + base - 1.25); }
          chs.push({ img: { dy, w, h }, by, lines: [] });
          rows.push(Math.max(RH6, dy + h + 1.6, by + BUB_R + 1));
        } else {
          const ci = !look && q.choiceImgs && q.choiceImgs[i] ? fitBox(q.choiceImgs[i], chW, 50 * PK) : null;
          const ctext = (q.choices || [])[i] || '';
          const ls = ci && ctext === '[picture]' ? [] : wrap(doc, ctext, chW, CH_PT, 'normal', uni);
          chs.push({ lines: ls, by: ci && !ls.length ? Math.max(3.2, 1.0 + ci.h / 2) : 3.2, cimg: ci });
          rows.push(Math.max(RH6, ci && !ls.length ? ci.h + 2.6 : Math.max(1, ls.length) * CH_LH + 1.6 * Math.max(MS, .8) + (ci ? ci.h + 1.2 : 0)));
        }
      }
      // Dec 2026: choices that are only pictures go in a grid (2 or 3 per row, like A B / C D), each bubble beside its picture
      let grid = null;
      if (!look && !flat && nCh >= 2 && chs.length === nCh && chs.every(c => c.cimg && !c.lines.length)) {
        // as many per row as keep every picture at 85% of its size or more (wide pictures such as peptides: 2 per row, or 1)
        const G = chX - bubX, avail = stemX + stemW - bubX, full = q.choiceImgs.slice(0, nCh).map(im => fitBox(im, avail - G - 4, 40 * PK));
        const cands = [...new Set([nCh <= 3 ? nCh : Math.ceil(nCh / 2), 2, 1])].filter(n => n <= nCh);
        const per = cands.find(n => full.every(f => fitBox({ wpt: f.w / PT, hpt: f.h / PT }, avail / n - G - 4, 40 * PK).w >= 0.85 * f.w)) || 1, cellW = avail / per;
        const imgs = q.choiceImgs.slice(0, nCh).map(im => fitBox(im, cellW - G - 4, 40 * PK));
        grid = { per, cellW, G, imgs, nRows: Math.ceil(nCh / per), rowH: Math.max(...imgs.map(f => f.h)) + 3 };
      }
      const h = stemH + (flat ? flat.nRows * RH6 : grid ? grid.nRows * grid.rowH : rows.reduce((a, b) => a + b, 0)) + (MS < 0.8 ? 2.0 : 3.2 * Math.max(MS, .8));
      if (h > CONTENT.bottom - CONTENT.top) L.issues.push(`MC ${qi + 1} is taller than a full page; shorten its text.`);
      placed.push({ h, make: (top, page, col) => {
        const ox = col * COLDX, sx = stemX + ox;
        const item = { qid: q.id, num: qi + 1, label: q.label || String(qi + 1), page, r: MR, top, h, stem: { x: sx, y: top, lines: stemLines }, choices: [], lane: { x0: col ? COL2_X0 : 11.5, x1: bubX + ox - BUB_R - 0.6 }, uni, look };
        if (TC) { item.col = col; item.numX = 29.5 + ox; }
        if (stemImg) { item.stem.img = { x: sx, y: top + stemImg.dy, w: stemImg.w, h: stemImg.h }; item.stem.numY = top + numY; }
        let iy = top + (stemImg ? stemImg.dy + stemImg.h + 0.6 : Math.max(1, stemLines.length) * STEM_LH + 0.6);
        if (sImgs.length) item.stem.imgs = sImgs.map(f => { const r = { x: sx, y: iy, w: f.w, h: f.h }; iy += f.h + 1.2; return r; });
        let cy = top + stemH;
        if (flat) {
          item.flat = true;
          for (let i = 0; i < nCh; i++) {
            const rt = top + stemH, bx = bubX + ox + flat.xs[i];
            item.choices.push({ label: LETTERS[i], x: bx, y: rt + 3.2, text: { x: bx + (chX - bubX), y: rt + 3.2 + 1.25, lines: flat.lines[i] }, rowTop: rt, rowH: RH6 });
          }
        }
        if (grid) {
          item.flat = true;
          for (let i = 0; i < nCh; i++) {
            const rt = top + stemH + Math.floor(i / grid.per) * grid.rowH, bx = bubX + ox + (i % grid.per) * grid.cellW, f = grid.imgs[i];
            item.choices.push({ label: LETTERS[i], x: bx, y: rt + 1 + f.h / 2, text: { x: bx + grid.G, y: rt + 4.45, lines: [] }, rowTop: rt, rowH: grid.rowH,
              cimg: { x: bx + grid.G, y: rt + 1, w: f.w, h: f.h } });
          }
        }
        for (let i = 0; i < nCh && !flat && !grid; i++) {
          const c = chs[i];
          const ch = { label: LETTERS[i], x: bubX + ox, y: cy + c.by, text: { x: chX + ox, y: cy + 3.2 + 1.25, lines: c.lines }, rowTop: cy, rowH: rows[i] };
          if (c.img) ch.img = { x: chX + ox, y: cy + c.img.dy, w: c.img.w, h: c.img.h };
          if (c.cimg) ch.cimg = { x: chX + ox, y: cy + (c.lines.length ? c.lines.length * CH_LH + 1.6 : 1.0), w: c.cimg.w, h: c.cimg.h };
          item.choices.push(ch);
          cy += rows[i];
        }
        item.block = col ? { x: COL2_X0, y: top - 1, w: CONTENT.right - COL2_X0, h: h - 1.5 } : { x: 11.5, y: top - 1, w: (TC ? stemX + stemW : CONTENT.right) - 11.5, h: h - 1.5 };
        return item;
      } });
    });
    // homework / quiz (Nov 24 2026): a fixed structure, ten multiple choice per page in two columns (first half left);
    // a page of written questions follows, five per page
    if (compact && !exam._mcFlow && placed.length) {
      let mcEndC = y;
      for (let g = 0; g < placed.length; g += 10) {
        if (g > 0) newPage('mc');
        const grp = placed.slice(g, g + 10), top0 = y;
        // split point (questions stay in order, first ones left): the shortest tallest column, near the middle
        let half = Math.ceil(grp.length / 2), bestV = Infinity;
        if (WIDE) { half = grp.length; bestV = -1; }
        for (let k = Math.max(1, Math.floor(grp.length / 2) - 2); k <= Math.min(grp.length, Math.ceil(grp.length / 2) + 2); k++) {
          const a = grp.slice(0, k).reduce((x, m) => x + m.h, 0), b = grp.slice(k).reduce((x, m) => x + m.h, 0), v = Math.max(a, b) + Math.abs(k - grp.length / 2) * 0.01;
          if (!WIDE && v < bestV) { bestV = v; half = k; }
        }
        let yl = top0, yr = top0;
        grp.forEach((m, i) => {
          const colI = i < half ? 0 : 1; let t = colI ? yr : yl;
          if (t + m.h - 2.4 > CONTENT.bottom) L._mcOver = true;
          L.mc.push(m.make(t, page, colI));
          if (colI) yr += m.h; else yl += m.h;
        });
        mcEndC = Math.max(yl, yr);
      }
      y = mcEndC;
    }
    let col = 0, colTop = y;
    if (!compact || exam._mcFlow) {
    // Dec 9 2026: questions keep their order and fill each page; when that leaves a last page with only a question or two,
    // the space between questions is tightened a little (up to 1.6 mm) if that removes the page
    const flow = (d, dry) => {
      let yy = y, pg = page, c = 0, ct = y;
      const out = placed.map(m => {
        const mh = m.h - d;
        if (yy + mh > CONTENT.bottom) {
          if (TC && c === 0 && ct + mh <= CONTENT.bottom) { c = 1; yy = ct; }
          else { pg++; if (!dry) L.pages.push({ no: pg, kind: 'mc' }); c = 0; yy = CONTENT.top; ct = yy; }
        }
        const sp = { m, page: pg, col: c, top: yy, colTop: ct };
        yy += mh;
        return sp;
      });
      return { out, pg, yy, c, ct };
    };
    let tight = 0;
    if (!TC && placed.length) {
      const base = flow(0, true), lastFill = (base.yy - CONTENT.top) / (CONTENT.bottom - CONTENT.top);
      if (base.pg > page && lastFill < 0.35) for (const d of [0.4, 0.8, 1.2, 1.6]) if (flow(d, true).pg < base.pg) { tight = d; break; }
    }
    L.mcTight = tight;
    const fl = flow(tight, false), spots = fl.out;
    page = fl.pg; y = fl.yy; col = fl.c; colTop = fl.ct;
    let mcEnd = y;
    if (TC && spots.length) {
      // last page: balance the two columns (order kept: the first k questions left) so the written answers can follow below
      const last = spots.filter(sp => sp.page === page), top0 = last[0].colTop, avail = CONTENT.bottom - top0;
      const hs = last.map(sp => sp.m.h), tot = hs.reduce((a, b) => a + b, 0);
      let best = null, left = 0;
      for (let k = 1; k <= hs.length; k++) {
        left += hs[k - 1];
        if (left > avail + 1e-6 || tot - left > avail + 1e-6) continue;
        const v = Math.max(left, tot - left);
        if (!best || v < best.v - 1e-6) best = { k, v };
      }
      if (best) {
        let yl = top0, yr = top0;
        last.forEach((sp, i) => { if (i < best.k) { sp.col = 0; sp.top = yl; yl += sp.m.h; } else { sp.col = 1; sp.top = yr; yr += sp.m.h; } });
        mcEnd = top0 + best.v;
      } else mcEnd = Math.max(...last.map(sp => sp.top + sp.m.h));
    }
    spots.forEach(sp => L.mc.push(sp.m.make(sp.top, sp.page, sp.col)));
    y = mcEnd;
    }

    // ---- short-answer pages ----
    const sas = exam.sa || [];
    if (sas.length && !compact) y = CONTENT.bottom + 1;
    else if (sas.length && mcs.length) y = y + 2;
    const P_PT = 10.5, P_LH = lh(P_PT);
    // written questions: full width, one per row; each box exactly its lines tall (never stretched)
    // answer parts (Dec 2026): q.parts = labels such as ["1.","2."] or ["Equation:","Answer:","Units:"]; printed as labeled cells inside the answer box
    const partLabels = q => (Array.isArray(q.parts) ? q.parts : []).map(t => String(t == null ? '' : t).trim()).filter(Boolean).slice(0, 12);
    const partGrid = n => { const q0 = n; return q0 <= 3 ? n : n === 4 ? 2 : n <= 6 ? 3 : 4; };
    const partsNeed = q => { const n = partLabels(q).length; if (!n) return 0; const cols = Math.max(1, Math.min(n, +q.partCols || partGrid(n))); return Math.ceil(n / cols) * 11 + 3; };
    const partCells = (q, box, inner) => {
      const lb = partLabels(q), n = lb.length; if (!n) return null;
      const cols = Math.max(1, Math.min(n, +q.partCols || partGrid(n))), rows = Math.ceil(n / cols), G = 1.5;
      const x0 = box.x + 1.5, W = box.w - 3 - (inner ? 18 : 0), y0 = box.y + 1.5, H = box.h - 3;
      const cw = (W - G * (cols - 1)) / cols, ch = (H - G * (rows - 1)) / rows;
      return lb.map((label, i) => { const r = Math.floor(i / cols), c = i % cols; return { label, r, c, x: x0 + c * (cw + G), y: y0 + r * (ch + G), w: cw, h: ch }; });
    };
    const measureSA = (q, qi, wTxt) => {
      const uni = exam.uniText === true && !!UNI;
      const lines = q.prompt && q.prompt.trim() && !q.img ? wrap(doc, q.prompt, wTxt, P_PT, 'normal', uni) : (q.img ? [] : ['']);
      const pImgs = [q.img, ...(q.imgs || [])].filter(Boolean).map(im => fitBox(im, wTxt, 90));
      const boxH = Math.max(Math.max(1, q.lines || 6) * 8, partsNeed(q));
      const promptH = (lines.length ? lines.length * P_LH : 0) + pImgs.reduce((a, f) => a + f.h + 1.2, 0) + 2.0;
      return { q, qi, uni, lines, pImgs, boxH, promptH, h: promptH + boxH + 9 + 3 };
    };
    const placeSA = (m, top, col, half) => {
      const { q, qi, lines, pImgs, boxH, promptH, h } = m;
      const ox = col * COLDX, sx = stemX + ox;
      const box = { x: sx, y: top + promptH, w: half ? stemW - 16.5 : 180 - stemX, h: boxH };
      const item = {
        qid: q.id, num: mcs.length + qi + 1, label: 'SA' + (qi + 1), page, max: +q.max || 0, top, uni: m.uni,
        prompt: { x: sx, y: top, lines }, box,
        scoreBox: { x: half ? box.x + box.w + 2 : 182.5, y: box.y, w: 14.5, h: 12 },
        comment: { x: sx, y: box.y + boxH + 0.8, w: half ? stemW : 196 - stemX, h: 8 },
        region: half ? { x: col ? COL2_X0 : 11.5, y: top - 1.5, w: (col ? CONTENT.right + 2 : stemX + stemW) - (col ? COL2_X0 : 11.5), h: h - 1.5 } : { x: 11.5, y: top - 1.5, w: 196 - 11.5 + 2, h: h - 1.5 }
      };
      if (half) { item.col = col; item.numX = 29.5 + ox; }
      if (pImgs.length) { let iy = top + lines.length * P_LH + 0.4; item.prompt.imgs = pImgs.map(f => { const r = { x: sx, y: iy, w: f.w, h: f.h }; iy += f.h + 1.2; return r; }); }
      { const pc = partCells(q, box, false); if (pc) item.parts = pc; }
      L.sa.push(item);
    };
    if (compact || exam.noCover || S2) {
      // up to five per page; a question with a picture or a long text takes more of the page; leftover room is shared by the boxes
      const NC = !!exam.noCover || S2, PX = NC ? 22 : stemX, PL = lh(10.5), MINBOX = 24, GAP = 3, wTxt = (NC ? 201 : CONTENT.right) - PX, uni = exam.uniText === true && !!UNI;
      const measure = (q, qi, picH, minB) => {
        if (q.kind === 'page' && q.img) return { q, qi, page: true };
        const greedy = t => { setF(doc, 'normal', uni); doc.setFontSize(P_PT); const out = []; for (const para of (uni ? t : U.pdfText(t)).split('\n')) { let ln = ''; for (const w of para.split(/\s+/).filter(Boolean)) { const c = ln ? ln + ' ' + w : w; if (ln && doc.getTextWidth(c) > wTxt) { out.push(ln); ln = w; } else ln = c; } out.push(ln); } return out; };
        const lines = q.prompt && q.prompt.trim() && !q.img ? (NC && !hasMarkup(q.prompt) ? greedy(q.prompt) : wrap(doc, q.prompt, wTxt, P_PT, 'normal', uni)) : (q.img ? [] : ['']);
        const pImgs = [q.img, ...(q.imgs || [])].filter(Boolean).map(im => fitBox(im, wTxt, picH));
        const promptH = (lines.length ? lines.length * PL : 0) + pImgs.reduce((a, f) => a + f.h + 1.2, 0) + 1.6;
        // boxes with printed rows need room for about 7 mm per writing line
        const LWm = CONTENT.right - stemX - 24;
        const slots = (q.fillCols === 2 && (q.fill || []).length >= 4 ? 0.5 : 1) * (q.fill || []).filter(r => r && typeof r.t === 'string').reduce((a, r) => a + Math.max(1, r.t ? wrap(doc, r.t, LWm * 0.7, 9.5, 'bold', uni).length : 1) + (minB <= 10 ? 0 : Math.max(1, Math.min(4, r.lines | 0 || 1)) - 1), 0);
        const sz = Math.max(1, Math.min(3, +q.size || 2)), minBox0 = Math.max(minB * (sz === 3 ? 1.5 : sz === 1 ? 0.8 : 1), slots ? 3 + slots * (minB <= 10 ? 6.0 : minB <= 12 ? 4.8 : minB < MINBOX ? 5.4 : 6.4) : 0), minBox = partLabels(q).length ? Math.max(minBox0, partsNeed(q) + 4) : minBox0;
        return { q, qi, lines, pImgs, promptH, minBox, need: promptH + minBox + GAP };
      };
      // groups of five (a whole-page question stands alone); in each group pictures, then the empty room, shrink until all five fit on the page
      const meas = []; let run = [];
      const flush = () => {
        if (!run.length) return;
        let pick = null, fits = false;
        const CFGS = [[80, MINBOX], [60, MINBOX], [45, 20], [38, 20], [38, 17], [34, 15], [30, 13], [28, 11], [26, 9]], SPLIT = [26, 9];
        const room = !meas.length && !mcs.length ? CONTENT.bottom - headEnd : CONTENT.bottom - CONTENT.top;
        const fit = (r, c) => { const mm = r.map(([q, qi]) => measure(q, qi, c[0], c[1])); return mm.reduce((a, m) => a + m.need, 0) <= room + 1e-6 ? mm : null; };
        for (const c of CFGS) { const mm = fit(run, c); pick = mm || pick; if (mm) { fits = true; break; } }
        // his rule (Nov 25 2026): five written questions per page, no exception; boxes shrink step by step until five fit, and the spare room
        // is then shared out by how much work each question needs. Only a page that cannot hold five even at the smallest sizes takes fewer
        let rest = [];
        if (!fits && run.length > 1) {
          const last = SPLIT; let k = run.length - 1; while (k > 1 && !fit(run.slice(0, k), last)) k--;
          rest = run.slice(k); run = run.slice(0, k); pick = fit(run, last) || run.map(([q, qi]) => measure(q, qi, last[0], last[1]));
          for (const c of CFGS) { const mm = fit(run, c); if (mm) { pick = mm; break; } }
        }
        pick.forEach(m => { m.grp = meas.length; }); const gid = meas.length; meas.push(...pick.map(m => Object.assign(m, { gid }))); run = rest;
      };
      sas.forEach((q, qi) => {
        if (q.newPage && run.length) while (run.length) flush();   // the teacher's page breaks (Dec 2026)
        if (q.kind === 'page' && q.img) { while (run.length) flush(); meas.push({ q, qi, page: true }); return; }
        run.push([q, qi]); if (run.length === 5) flush();
      });
      while (run.length) flush();
      const groups = []; let cur = null, avail0 = 0;
      // when the multiple choice ran onto a second page, the written questions start under it on that page (saves a page)
      const shareTop = null;   // Nov 25 2026: the written questions always start on their own page
      const startPage = (first) => { const share = first && shareTop !== null, top = first && !mcs.length ? headEnd : share ? shareTop : CONTENT.top; cur = { top, avail: CONTENT.bottom - top, used: 0, items: [], first, share }; groups.push(cur); };
      meas.forEach((m, k) => {
        if (m.page) { cur = null; groups.push({ pageItem: m }); return; }
        if (!cur || cur.items.length >= 5 || cur.gid !== m.gid) {
          startPage(groups.length === 0); cur.gid = m.gid;
          if (cur.share && m.need > cur.avail) { groups.pop(); cur = { top: CONTENT.top, avail: CONTENT.bottom - CONTENT.top, used: 0, items: [], first: false }; groups.push(cur); }
        }
        cur.items.push(m); cur.used += m.need;
      });
      groups.forEach((g, gi) => {
        if (g.pageItem) {
          const q = g.pageItem.q, qi = g.pageItem.qi;
          newPage('wpage');
          const f = fitBox(q.img, CONTENT.right - CONTENT.left, 238 - CONTENT.top);
          const box = { x: CONTENT.left + (CONTENT.right - CONTENT.left - f.w) / 2, y: CONTENT.top, w: f.w, h: f.h }, bot = box.y + box.h;
          L.sa.push({ qid: q.id, num: mcs.length + qi + 1, label: 'SA' + (qi + 1), page, max: +q.max || 0, top: CONTENT.top, kind: 'page', prompt: { x: stemX, y: CONTENT.top, lines: [] }, box, img: box,
            scoreBox: { x: 181.5, y: bot + 1.5, w: 14.5, h: 12 }, comment: { x: CONTENT.left, y: bot + 1.5, w: 150, h: 8 }, region: { x: 11.5, y: CONTENT.top - 1.5, w: 196 - 11.5 + 2, h: bot + 17 - CONTENT.top } });
          return;
        }
        if (!(g.first && (!mcs.length || g.share))) newPage('sa');
        if (g.used > g.avail + 1e-6) L.issues.push(`Short answer ${g.items[0].qi + 1} is taller than a page; shorten it or its picture.`);
        const wsum = g.items.reduce((a, m) => a + Math.max(1, Math.min(3, +m.q.size || 2)), 0), spare = Math.max(0, g.avail - g.used);   // leftover room shared by size (1 short, 2 a few sentences, 3 calculation or drawing)
        let top = g.top;
        g.items.forEach(m => {
        const { q, qi, lines, pImgs, promptH } = m;
        const extra = spare * Math.max(1, Math.min(3, +q.size || 2)) / wsum, boxH = m.minBox + extra, SLOTH = m.need + extra;
        const bx0 = NC ? 14 : stemX, bx1 = NC ? 201 : CONTENT.right;
        const box = { x: bx0, y: top + promptH, w: bx1 - bx0, h: boxH };
        const item = { qid: q.id, num: mcs.length + qi + 1, label: 'SA' + (qi + 1), page, max: +q.max || 0, top, uni,
          prompt: { x: PX, y: top, lines }, box, inner: true,
          scoreBox: { x: box.x + box.w - 17, y: box.y + 1.4, w: 15.6, h: 10 },
          comment: { x: box.x + 2, y: box.y + box.h - 9, w: box.w - 21, h: 8 },
          region: NC ? { x: 12, y: top - 1.5, w: 191, h: SLOTH - 0.5 } : { x: 11.5, y: top - 1.5, w: 196 - 11.5 + 2, h: SLOTH - 0.5 } };
        if (NC) item.numX = 20.5;
        if (pImgs.length) { let iy = top + lines.length * PL + 0.4; item.prompt.imgs = pImgs.map(f => { const r = { x: PX, y: iy, w: f.w, h: f.h }; iy += f.h + 1.2; return r; }); }
        top += SLOTH;
        // rows printed in the box: the item the student answers about, then writing lines
        const F = (q.fill || []).filter(r => r && typeof r.t === 'string');
        if (F.length) {
          // a long label wraps (never cut): its last line carries the first writing line.
          // q.fillCols = 2 (long lists of short items, for example "draw a compound for each group"): the rows go in two columns.
          const NC = q.fillCols === 2 && F.length >= 4 ? 2 : 1, CW = (box.w - (NC - 1) * 4) / NC;
          const LW = CW - 24;
          const R = F.map(r => { const lbl = r.t ? wrap(doc, r.t, LW * 0.8, 9.5, 'bold', uni) : []; const n = Math.max(1, Math.min(4, r.lines | 0 || 1)); return { r, lbl, n, slots: Math.max(1, lbl.length) + n - 1 }; });
          const half = NC === 2 ? Math.ceil(R.length / 2) : R.length, colOf = i => i < half ? 0 : 1;
          const tall = () => Math.max(...[0, 1].map(c => R.filter((x, i) => colOf(i) === c).reduce((a, x) => a + x.slots, 0)));
          // a crowded page: fewer writing lines per row before the lines get too close to write on (at least about 5.6 mm apart)
          let nL = tall();
          while ((box.h - 3) / nL < 5.6) { const x = R.filter(x => x.n > 1).sort((a, b) => b.n - a.n)[0]; if (!x) break; x.n--; x.slots--; nL = tall(); }
          const pitch = Math.min(9.5, (box.h - 3) / nL);
          const ry0 = box.y + 1.5, RY = [ry0, ry0];
          item.fill = R.map((x, i) => {
            const c = colOf(i), cx = box.x + c * (CW + 4); let ry = RY[c];
            const m = Math.max(1, x.lbl.length), LL = x.lbl[x.lbl.length - 1];
            let lastW = 0; if (LL) { if (typeof LL === 'string') { setF(doc, 'bold', uni); doc.setFontSize(9.5); lastW = doc.getTextWidth(LL); } else lastW = (LL.runs || []).reduce((a, r) => a + runW(doc, r, 9.5), 0) * 1.06; }
            const ln = [];
            for (let k = m - 1; k < x.slots; k++) {
              const by = ry + pitch * (k + 1) - 1.4;
              const x0 = k === m - 1 && x.lbl.length ? cx + 3 + lastW + 2 : cx + 3;
              const x1 = cx + CW - 3;
              ln.push({ x0, x1, y: by });
            }
            const row = { t: x.lbl.length ? 1 : '', tl: x.lbl, k: x.r.k || '', x: cx + 3, y: ry + pitch - 2.6, pitch, h: x.slots * pitch, lines: ln };
            RY[c] = ry + x.slots * pitch; return row;
          });
        }
        { const pc = partCells(q, box, true); if (pc) item.parts = pc; }
        L.sa.push(item);
        });
      });
    } else
    for (let qi = 0; qi < sas.length; qi++) {
      const q = sas[qi];
      if (q.kind === 'page' && q.img) {
          // a written page from the teacher's document (for example a table to fill in): the page picture is the answer area
          newPage('wpage');
          const f = fitBox(q.img, CONTENT.right - CONTENT.left, 238 - CONTENT.top);
          const box = { x: CONTENT.left + (CONTENT.right - CONTENT.left - f.w) / 2, y: CONTENT.top, w: f.w, h: f.h };
          const bot = box.y + box.h;
          L.sa.push({
            qid: q.id, num: mcs.length + qi + 1, label: 'SA' + (qi + 1), page, max: +q.max || 0, top: CONTENT.top, kind: 'page',
            prompt: { x: stemX, y: CONTENT.top, lines: [] }, box, img: box,
            scoreBox: { x: 181.5, y: bot + 1.5, w: 14.5, h: 12 },
            comment: { x: CONTENT.left, y: bot + 1.5, w: 150, h: 8 },
            region: { x: 11.5, y: CONTENT.top - 1.5, w: 196 - 11.5 + 2, h: bot + 17 - CONTENT.top }
          });
          y = CONTENT.bottom + 1;
          continue;
      }
      const m = measureSA(q, qi, CONTENT.right - stemX);
      if (m.h > CONTENT.bottom - CONTENT.top) L.issues.push(`Short answer ${qi + 1} box is taller than a page; reduce its lines.`);
      if (y + m.h > CONTENT.bottom) newPage('sa');
      placeSA(m, y, 0, false);
      y += m.h;
    }
    if (compact) frontPages();
    // ---- reference pages (printed, never graded) ----
    (exam.refPages || []).forEach(rp => {
      newPage('ref');
      const f = fitBox(rp.img, CONTENT.right - CONTENT.left, CONTENT.bottom - CONTENT.top);
      L.extra.push({ id: rp.id, page, kind: 'ref', img: { x: CONTENT.left + (CONTENT.right - CONTENT.left - f.w) / 2, y: CONTENT.top, w: f.w, h: f.h } });
    });
    if (L._mcOver) {
      // ten per page, no exception (Nov 25 2026): smaller type down to about 7.5 pt, then smaller pictures
      L.issues.push('Ten multiple choice questions do not fit on one page even with small type and pictures; shorten the longest ones.');
      L._over = true;
    }
    delete L._mcOver;
    L.pageCount = page;
    // preflight checks
    preflight(L);
    return L;
  }

  // assignment type: 'exam' (cover page) | 'homework' | 'quiz' (compact header on page 1); old exams have no kind
  const KINDS = ['exam', 'quiz', 'homework'];
  function kindOf(exam) { return exam && KINDS.includes(exam.kind) ? exam.kind : 'exam'; }
  function isCompact(exam) { return kindOf(exam) !== 'exam'; }

  function inSafe(x, y) { return x >= SAFE.x0 && x <= SAFE.x1 && y >= SAFE.y0 && y <= SAFE.y1; }
  function preflight(L) {
    const rep = [];
    let nb = 0, bad = 0;
    const chk = (x, y, r, what) => {
      nb++;
      if (!inSafe(x - r, y - r) || !inSafe(x + r, y + r)) { bad++; rep.push(`${what} is outside the safe area`); }
    };
    L.cover.id.cols.forEach(c => c.bubbles.forEach(b => chk(b.x, b.y, L.cover.id.r, `ID bubble col ${c.c + 1} digit ${b.d}`)));
    L.mc.forEach(q => q.choices.forEach(c => {
      chk(c.x, c.y, q.r, `MC ${q.num}${c.label}`);
      // text must start to the right of the bubble
      if (c.text.x < c.x + q.r + 1.5) { bad++; rep.push(`MC ${q.num}${c.label} text overlaps its bubble`); }
    }));
    // bubbles of one question must not overlap each other
    L.mc.forEach(q => { for (let i = 1; i < q.choices.length; i++) if (Math.hypot(q.choices[i].x - q.choices[i - 1].x, q.choices[i].y - q.choices[i - 1].y) < 2 * q.r + 0.8) { bad++; rep.push(`MC ${q.num} bubbles too close`); } });
    L.sa.forEach(s => {
      const b = s.box;
      if (!inSafe(b.x, b.y) || !inSafe(b.x + b.w, b.y + b.h)) { bad++; rep.push(`SA ${s.label} box outside the safe area`); }
    });
    // marker/code regions must stay clear of content
    L.mc.forEach(q => { if (q.top < CONTENT.top - 0.01 || q.top + q.h > CONTENT.bottom + 0.01) { bad++; rep.push(`MC ${q.num} crosses the page edge zone`); } });
    L.preflight = { ok: bad === 0 && L.issues.length === 0, bubbles: nb, problems: bad + L.issues.length, messages: [...L.issues, ...rep], pageCount: L.pageCount };
    return L.preflight;
  }

  // ---------- PDF drawing ----------
  function drawFrame(doc, L, exam, pageNo) {
    doc.setFillColor(0, 0, 0);
    L.markers.forEach(m => doc.rect(m.x - MK.size / 2, m.y - MK.size / 2, MK.size, MK.size, 'F'));
    const bits = codeBits(L.hash, pageNo);
    codeCells().forEach((c, i) => { if (bits[i]) doc.rect(c.x - CODE.cell / 2, c.y - CODE.cell / 2, CODE.cell, CODE.cell, 'F'); });
    const h16 = L.hash16 != null ? L.hash16 : examHash16(exam);
    const bits2 = codeBits2(h16);
    codeCells2().forEach((c, i) => { if (bits2[i]) doc.rect(c.x - CODE.cell / 2, c.y - CODE.cell / 2, CODE.cell, CODE.cell, 'F'); });
    doc.setTextColor(90); doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
    doc.text(`Page ${pageNo} of ${L.pageCount}`, CONTENT.left, PAGE.h - 13.2);
    if (pageNo > 1 && L.style === 2) {
      doc.setDrawColor(0); doc.setLineWidth(0.4); doc.line(CONTENT.left, 25.6, CONTENT.right, 25.6);   // style 2: only a black rule; no title, no Name
    } else if (pageNo > 1) {
      doc.setTextColor(40); doc.setFontSize(9); doc.setFont('helvetica', 'bold');
      const head = U.pdfText([exam.title, exam.course].filter(Boolean).join('  |  ')).slice(0, 80);
      doc.text(head, CONTENT.left, 23.2);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
      doc.text('Name', 128, 23.2);
      doc.setDrawColor(120); doc.setLineWidth(0.25); doc.line(138, 23.8, CONTENT.right, 23.8);
      doc.setDrawColor(190); doc.line(CONTENT.left, 25.6, CONTENT.right, 25.6);
    }
  }

  function bubble(doc, x, y, r, label, filled) {
    doc.setLineWidth(0.28); doc.setDrawColor(70);
    if (filled) { doc.setFillColor(25, 25, 25); doc.circle(x, y, r, 'FD'); }
    else doc.circle(x, y, r, 'S');
    if (!filled) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(6.6); doc.setTextColor(135);
      doc.text(String(label), x, y + 0.85, { align: 'center' });
    }
  }

  function textLines(doc, lines, x, y0, size, style, lineH, color = 20, uni = false) {
    setF(doc, style, uni); doc.setFontSize(size); doc.setTextColor(color);
    lines.forEach((ln, i) => { if (!ln) return; if (typeof ln === 'string') doc.text(ln, x, y0 + i * lineH); else drawRuns(doc, ln.runs, x, y0 + i * lineH, size); });
  }

  function buildPDF(exam, L, opts = {}) {
    const { jsPDF } = window.jspdf;
    const PT = 25.4 / 72;
    const key = !!opts.key;
    const doc = new jsPDF({ unit: 'mm', format: 'letter', compress: true });
    doc.setProperties({ title: (exam.title || 'Exam') + (key ? ' - Answer Key' : ''), creator: 'Exam Tool' });
    const correct = {};
    (exam.mc || []).forEach(q => { correct[q.id] = q.answer; });
    for (let p = 1; p <= L.pageCount; p++) {
      if (p > 1) doc.addPage('letter', 'portrait');
      drawFrame(doc, L, exam, p);
      if (p === 1) { if (L.cover.compact) drawHead(doc, L, exam, key); else if (L.style === 2) drawCover2(doc, L, exam, key); else drawCover(doc, L, exam, key); }
      const mcById = {}; (exam.mc || []).forEach(q => { mcById[q.id] = q; });
      const pic = (im, r, alias) => { if (im && im.src && r) { try { doc.addImage(im.src, imgFmt(im.src), r.x, r.y, r.w, r.h, alias); } catch (e) { console.error('image', alias, e); } } };
      L.mc.filter(q => q.page === p).forEach(q => {
        const src = mcById[q.qid] || {};
        const ms = L.mcScale || 1;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(10.5 * ms); doc.setTextColor(20);
        doc.text((q.label || q.num) + '.', q.numX || 29.5, q.stem.numY || q.stem.y + 3.7 * ms, { align: 'right' });
        if (q.stem.img) pic(src.look && src.look.stem, q.stem.img, q.qid + ':s');
        else textLines(doc, q.stem.lines, q.stem.x, q.stem.y + 3.7 * ms, 10.5 * ms, 'normal', lh(10.5 * ms), 20, q.uni);
        (q.stem.imgs || []).forEach((r, k) => pic((src.imgs || [])[k], r, q.qid + ':si' + k));
        q.choices.forEach((c, k) => {
          bubble(doc, c.x, c.y, q.r, c.label, key && correct[q.qid] === c.label);
          if (c.img) pic(src.look && src.look.choices[k], c.img, q.qid + ':c' + k);
          else textLines(doc, c.text.lines, c.text.x, c.text.y, 10 * ms, 'normal', lh(10 * ms), 30, q.uni);
          if (c.cimg) pic((src.choiceImgs || [])[k], c.cimg, q.qid + ':ci' + k);
        });
      });
      (L.extra || []).filter(x => x.page === p).forEach(x => {
        const src = x.kind === 'ref' ? (exam.refPages || []).find(r => r.id === x.id) : (exam.frontPages || []).find(r => r.id === x.id);
        if (src) pic(src.img, x.img, x.id);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(110);
        doc.text(x.kind === 'ref' ? 'Reference page: not graded' : 'From the original exam: not graded', CONTENT.right, PAGE.h - 13.2, { align: 'right' });   // starts about 3 mm right of the bottom code strip
      });
      L.sa.filter(s => s.page === p).forEach((s, i) => {
        const q = (exam.sa || []).find(z => z.id === s.qid) || {};
        if (s.kind === 'page') {
          pic(q.img, s.img, s.qid + ':p');
          doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(90);
          doc.setDrawColor(130); doc.setLineWidth(0.22);
          doc.rect(s.scoreBox.x, s.scoreBox.y, s.scoreBox.w, s.scoreBox.h, 'S');
          doc.setFontSize(6.5); if (!exam.noPts) doc.text('pts', s.scoreBox.x + 1.2, s.scoreBox.y + 2.6);
          doc.setFontSize(7.5); if (!exam.noPts) doc.text('max ' + U.fmt(s.max), s.scoreBox.x + s.scoreBox.w / 2, s.scoreBox.y + s.scoreBox.h + 3.2, { align: 'center' });
          if (key && q.key) { doc.setTextColor(0, 85, 58); doc.setFontSize(9); textLines(doc, wrap(doc, 'Key: ' + q.key, 150, 9, 'normal', needsUni(q.key)), s.comment.x, s.comment.y + 4, 9, 'normal', lh(9), 60, needsUni(q.key)); }
          return;
        }
        doc.setFont('helvetica', 'bold'); doc.setFontSize(10.5); doc.setTextColor(20);
        doc.text(s.num + '.', s.numX || 29.5, s.prompt.y + 3.7, { align: 'right' });
        textLines(doc, s.prompt.lines, s.prompt.x, s.prompt.y + 3.7, 10.5, 'normal', lh(10.5), 20, s.uni);
        (s.prompt.imgs || []).forEach((r, k) => pic([q.img, ...(q.imgs || [])].filter(Boolean)[k], r, s.qid + ':pi' + k));
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(90);
        doc.setDrawColor(60); doc.setLineWidth(0.3);
        doc.rect(s.box.x, s.box.y, s.box.w, s.box.h, 'S');
        if (s.parts) {
          doc.setDrawColor(150); doc.setLineWidth(0.2);
          s.parts.forEach(c => { doc.rect(c.x, c.y, c.w, c.h, 'S'); doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(70); doc.text(U.pdfText(c.label), c.x + 1.2, c.y + 3.2); });
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(90); doc.setDrawColor(60); doc.setLineWidth(0.3);
        }
        const sb = s.scoreBox;
        if (s.inner) {
          // points box inside the answer box (top right): "pts" and "/ max"
          // Nov 25 2026: no points box printed for students; the teacher's marked copy writes the points in this corner
          if (exam.noCover || L.style === 2) { doc.setDrawColor(60); doc.setLineWidth(0.3); doc.rect(sb.x, sb.y, sb.w, sb.h, 'S');
            doc.setFont('helvetica', 'normal'); doc.setTextColor(90); doc.setFontSize(6.5); doc.text('pts', sb.x + 1.2, sb.y + 2.6);
            doc.setFontSize(8.5); doc.setTextColor(40); doc.text('/ ' + U.fmt(s.max), sb.x + sb.w - 1.2, sb.y + sb.h - 1.4, { align: 'right' }); }   // exams (Dec 2026): a points box for grading
          (s.fill || []).forEach(r => {
            if (r.t) { doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.setTextColor(30); (r.tl || [r.t]).forEach((t, k) => textLines(doc, [t], r.x, r.y + k * (r.pitch || lh(9.5)), 9.5, 'bold', lh(9.5), 30, s.uni)); }
            doc.setDrawColor(175); doc.setLineWidth(0.2);
            r.lines.forEach(l => doc.line(l.x0, l.y, l.x1, l.y));
            if (key && r.k) {
              doc.setFont('helvetica', 'normal'); doc.setTextColor(0, 85, 58); doc.setFontSize(9);
              const l0 = r.lines[0], ku = needsUni(r.k);
              const kl = wrap(doc, r.k, Math.max(20, l0.x1 - l0.x0 - 1), 9, 'normal', ku).slice(0, r.lines.length);
              kl.forEach((t, i) => { const L1 = r.lines[i]; textLines(doc, [t], L1.x0 + 0.5, L1.y - 1.2, 9, 'normal', lh(9), 60, ku); });
            }
          });
          if (key && q.key && !(s.fill || []).some(r => r.k)) {
            doc.setTextColor(0, 85, 58); doc.setFontSize(9.5);
            const ku = needsUni(q.key);
            let kl = wrap(doc, 'Key: ' + q.key, s.box.w - 24, 9.5, 'normal', ku);
            const room = Math.max(1, Math.floor((s.box.h - 4) / lh(9.5))); if (kl.length > room) kl = kl.slice(0, room);
            textLines(doc, kl, s.box.x + 3, s.box.y + 5, 9.5, 'normal', lh(9.5), 60, ku);
          }
          if (key && (q.keyImgs || []).length && !(s.fill || []).length) {
            let iy = s.box.y + 6 + (q.key ? Math.min(3, wrap(doc, 'Key: ' + q.key, s.box.w - 24, 9.5).length) * lh(9.5) : 0);
            q.keyImgs.forEach((im, k) => { const maxH = s.box.y + s.box.h - 1.5 - iy; if (maxH < 8) return;
              const sc = Math.min(1, (s.box.w - 24) / (im.wpt * PT), maxH / (im.hpt * PT)), w = im.wpt * PT * sc, h = im.hpt * PT * sc;
              pic(im, { x: s.box.x + 3, y: iy, w, h }, s.qid + ':k' + k); iy += h + 1; });
          }
          return;
        }
        doc.setDrawColor(130); doc.setLineWidth(0.22);
        doc.rect(sb.x, sb.y, sb.w, sb.h, 'S');
        doc.setFontSize(6.5);
        if (!exam.noPts) doc.text('pts', sb.x + 1.2, sb.y + 2.6);
        doc.setFontSize(7.5);
        if (!exam.noPts) doc.text('max ' + U.fmt(s.max), sb.x + sb.w / 2, sb.y + sb.h + 3.2, { align: 'center' });
        let ky = s.box.y + 5;
        if (key && q.key) {
          doc.setTextColor(0, 85, 58); doc.setFontSize(9.5);
          const ku = needsUni(q.key);
          let kl = wrap(doc, 'Key: ' + q.key, s.box.w - 6, 9.5, 'normal', ku);
          const room = Math.max(1, Math.floor((s.box.h - 4) / lh(9.5)));
          if (kl.length > room) kl = kl.slice(0, room);
          textLines(doc, kl, s.box.x + 3, ky, 9.5, 'normal', lh(9.5), 60, ku);
          ky += kl.length * lh(9.5);
        }
        // answer drawings from the teacher's key copy (answer key PDF only), fitted into the rest of the box
        if (key && (q.keyImgs || []).length) {
          let iy = ky - 2;
          q.keyImgs.forEach((im, k) => {
            const maxH = s.box.y + s.box.h - 1.5 - iy; if (maxH < 8) return;
            const sc = Math.min(1, (s.box.w - 6) / (im.wpt * PT), maxH / (im.hpt * PT)), w = im.wpt * PT * sc, h = im.hpt * PT * sc;
            pic(im, { x: s.box.x + 3, y: iy, w, h }, s.qid + ':k' + k); iy += h + 1;
          });
        }
      });
    }
    return doc;
  }

  function drawCover(doc, L, exam, key) {
    const C = L.cover;
    doc.setTextColor(0, 85, 58);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
    doc.text(U.pdfText(exam.school || ''), PAGE.w / 2, 31, { align: 'center', maxWidth: 170 });
    doc.setTextColor(30); doc.setFont('helvetica', 'normal'); doc.setFontSize(11.5);
    const sub = [exam.course, exam.teacher].filter(Boolean).join('   |   ');
    doc.text(U.pdfText(sub), PAGE.w / 2, 38.5, { align: 'center', maxWidth: 170 });
    doc.setFont('helvetica', 'bold'); doc.setTextColor(15);
    // a long title: smaller type on up to two lines, kept clear of the date line below it
    const title = U.pdfText(exam.title || 'Exam') + (key ? '  (ANSWER KEY)' : '');
    let tsz = 19, tl;
    for (; tsz >= 12; tsz -= 1) { doc.setFontSize(tsz); tl = doc.splitTextToSize(title, 175); if (tl.length === 1 || (tl.length === 2 && tsz <= 16)) break; }
    doc.setFontSize(tsz); tl = tl.slice(0, 2);
    const tlh = tsz * PTMM * 1.15;
    tl.forEach((ln, i) => doc.text(ln, PAGE.w / 2, (tl.length === 1 ? 50 : 46.2) + i * tlh, { align: 'center' }));
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); doc.setTextColor(60);
    const meta = [exam.date ? 'Date: ' + exam.date : '', exam.version ? 'Version ' + exam.version : '', `${L.pageCount} pages`].filter(Boolean).join('     ');
    doc.text(U.pdfText(meta), PAGE.w / 2, 58, { align: 'center' });
    doc.setDrawColor(0, 85, 58); doc.setLineWidth(0.5); doc.line(CONTENT.left, 63, CONTENT.right, 63);
    // name box
    doc.setTextColor(30); doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
    doc.text('Name', C.name.x, C.name.y - 1.6);
    doc.setDrawColor(60); doc.setLineWidth(0.35); doc.rect(C.name.x, C.name.y, C.name.w, C.name.h, 'S');
    // score box
    doc.text('Score', C.score.x, C.score.y - 1.6);
    doc.rect(C.score.x, C.score.y, C.score.w, C.score.h, 'S');
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(120);
    doc.text('For instructor use', C.score.x + C.score.w - 1.5, C.score.y + C.score.h - 1.5, { align: 'right' });
    // ID grid
    doc.setTextColor(30); doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
    doc.text('Student ID', C.idBox.x, C.idBox.y - 1.6);
    doc.setDrawColor(150); doc.setLineWidth(0.25); doc.rect(C.idBox.x, C.idBox.y, C.idBox.w, C.idBox.h, 'S');
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(110);
    doc.text('Write digits, then fill one bubble per column', C.idBox.x + 1.5, C.idBox.y + 4.2);
    C.id.cols.forEach(col => {
      doc.setDrawColor(110); doc.setLineWidth(0.25);
      doc.rect(col.write.x, col.write.y, col.write.w, col.write.h, 'S');
      col.bubbles.forEach(b => bubble(doc, b.x, b.y, C.id.r, b.d, false));
    });
    // instructions
    doc.setTextColor(30); doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
    doc.text('Instructions', C.instr.x, C.instr.y - 1.6);
    const instr = exam.instructions || defaultInstructions(exam);
    const lines = wrap(doc, instr, C.instr.w, 9.5);
    textLines(doc, lines, C.instr.x, C.instr.y + 4, 9.5, 'normal', lh(9.5, 1.3), 40);
    // example of correct fill
    const ey = C.idBox.y + C.idBox.h + 10;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(30);
    doc.text('Fill bubbles like this:', CONTENT.left, ey);
    doc.setFillColor(25, 25, 25); doc.setDrawColor(70); doc.circle(CONTENT.left + 40, ey - 1.2, 2.2, 'FD');
    doc.setFont('helvetica', 'normal'); doc.text('Not like this:', CONTENT.left + 50, ey);
    doc.setDrawColor(70); doc.setLineWidth(0.28); doc.circle(CONTENT.left + 76, ey - 1.2, 2.2, 'S');
    doc.setLineWidth(0.5); doc.line(CONTENT.left + 74.6, ey - 1.2, CONTENT.left + 75.6, ey); doc.line(CONTENT.left + 75.6, ey, CONTENT.left + 77.6, ey - 2.6);
    doc.setLineWidth(0.28); doc.circle(CONTENT.left + 84, ey - 1.2, 2.2, 'S');
    doc.setLineWidth(0.5); doc.line(CONTENT.left + 82.4, ey - 2.8, CONTENT.left + 85.6, ey + 0.4); doc.line(CONTENT.left + 85.6, ey - 2.8, CONTENT.left + 82.4, ey + 0.4);
    // summary of sections
    const nMC = (exam.mc || []).length, nSA = (exam.sa || []).length;
    const mcPts = (exam.mc || []).reduce((a, q) => a + (+q.points || 0), 0);
    const saPts = (exam.sa || []).reduce((a, q) => a + (+q.max || 0), 0);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(50);
    const sy = ey + 9;
    if (nMC) doc.text(`Multiple choice: ${nMC} questions, ${U.fmt(mcPts)} points`, CONTENT.left, sy);
    if (nSA) doc.text(`Written response: ${nSA} questions, ${U.fmt(saPts)} points`, CONTENT.left, sy + 5.5);
    doc.text(`Total: ${U.fmt(mcPts + saPts)} points`, CONTENT.left, sy + 11);
    doc.setFontSize(8); doc.setTextColor(120);
    doc.text('Do not write on the black squares or the small code squares at the top and bottom of each page.', CONTENT.left, 252);
  }

  // style 2 cover: minimal. School, course, teacher, title, version, Name, Date (blank), Student ID grid (if any), score box, one short line.
  function drawCover2(doc, L, exam, key) {
    const C = L.cover;
    doc.setTextColor(15); doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
    doc.text(U.pdfText(exam.school || ''), PAGE.w / 2, 76, { align: 'center', maxWidth: 170 });
    doc.setTextColor(30); doc.setFont('helvetica', 'normal'); doc.setFontSize(11.5);
    doc.text(U.pdfText([exam.course, exam.teacher].filter(Boolean).join('   |   ')), PAGE.w / 2, 84, { align: 'center', maxWidth: 170 });
    doc.setFont('helvetica', 'bold'); doc.setTextColor(0);
    const title = U.pdfText(exam.title || 'Exam') + (key ? '  (ANSWER KEY)' : '');
    let tsz = 19, tl;
    for (; tsz >= 12; tsz -= 1) { doc.setFontSize(tsz); tl = doc.splitTextToSize(title, 175); if (tl.length === 1 || (tl.length === 2 && tsz <= 16)) break; }
    doc.setFontSize(tsz); tl = tl.slice(0, 2);
    const tlh = tsz * PTMM * 1.15;
    tl.forEach((ln, i) => doc.text(ln, PAGE.w / 2, (tl.length === 1 ? 99 : 95.2) + i * tlh, { align: 'center' }));
    if (exam.term) { doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.setTextColor(40); doc.text(U.pdfText(exam.term), PAGE.w / 2, 108, { align: 'center' }); }   // Dec 9 2026: term, not version
    doc.setDrawColor(0); doc.setLineWidth(0.5); doc.line(CONTENT.left, 116, CONTENT.right, 116);
    // name and date lines
    const n = C.name;
    doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
    doc.text('Name', n.x, n.y + n.h - 1.4);
    doc.setDrawColor(0); doc.setLineWidth(0.35); doc.line(n.x + 14, n.y + n.h - 0.6, n.x + n.w, n.y + n.h - 0.6);
    const dy = n.y + n.h + 13;
    doc.text('Date', n.x, dy);
    doc.line(n.x + 14, dy + 0.8, n.x + n.w, dy + 0.8);   // Date line as long as the Name line
    // score box
    // style 2: student ID written in one box
    if (C.idWrite) {
      doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
      doc.text('Student ID', C.idWrite.x, C.idWrite.y - 1.6);
      doc.setDrawColor(0); doc.setLineWidth(0.35); doc.rect(C.idWrite.x, C.idWrite.y, C.idWrite.w, C.idWrite.h, 'S');
    }
    // student ID grid
    if (C.id.cols.length) {
      doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
      doc.text('Student ID', C.idBox.x, C.idBox.y - 1.6);
      doc.setDrawColor(90); doc.setLineWidth(0.25); doc.rect(C.idBox.x, C.idBox.y, C.idBox.w, C.idBox.h, 'S');
      C.id.cols.forEach(col => {
        doc.setDrawColor(90); doc.setLineWidth(0.25);
        doc.rect(col.write.x, col.write.y, col.write.w, col.write.h, 'S');
        col.bubbles.forEach(b => bubble(doc, b.x, b.y, C.id.r, b.d, false));
      });
    }
    if (C.id.cols.length) { doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(40); doc.text('Write your ID and fill one bubble per digit.', CONTENT.left, 252); }
  }

  // homework / quiz page 1: title, date, version; name and score; flat student ID grid
  function drawHead(doc, L, exam, key) {
    const C = L.cover, S2 = L.style === 2, RULE = S2 ? 0 : 190;
    doc.setTextColor(15); doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
    const meta = [S2 || !exam.date ? 'Date ____________' : 'Date: ' + exam.date, exam.version ? 'Version ' + exam.version : ''].filter(Boolean).join('     ');
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    const metaW = meta ? doc.getTextWidth(U.pdfText(meta)) + 6 : 0;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
    const title = U.pdfText(exam.title || (L.kind === 'quiz' ? 'Quiz' : 'Homework')) + (key ? '  (ANSWER KEY)' : '');
    if (C.school) {   // exam without a cover: school, course and teacher on top, then the title
      doc.text(U.pdfText(exam.school || ''), CONTENT.left, 33.4);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); doc.setTextColor(40);
      doc.text(U.pdfText([exam.course, exam.teacher].filter(Boolean).join('   |   ')), CONTENT.left, 39.2);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(15);
      doc.text(U.pdfText(title), CONTENT.right, 39.2, { align: 'right' });
    } else
    doc.text(doc.splitTextToSize(title, CONTENT.right - CONTENT.left - metaW)[0] || '', CONTENT.left, 33.4);
    if (meta) { doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(50); doc.text(U.pdfText(meta), CONTENT.right, 33.4, { align: 'right' }); }
    // name line
    const n = C.name;
    doc.setTextColor(30); doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
    doc.text('Name', n.x, n.y + n.h - 1.2);
    doc.setDrawColor(60); doc.setLineWidth(0.3); doc.line(n.x + 11, n.y + n.h - 0.6, n.x + n.w, n.y + n.h - 0.6);
    // score box: Score ____ / total
    const sb = C.score;
    const total = (exam.mc || []).reduce((a, q) => a + (+q.points || 0), 0) + (exam.sa || []).reduce((a, q) => a + (+q.max || 0), 0);
    doc.setDrawColor(60); doc.setLineWidth(0.35); doc.rect(sb.x, sb.y, sb.w, sb.h, 'S');
    doc.text('Score', sb.x + 2, sb.y + 6.4);
    doc.setLineWidth(0.25); doc.line(sb.x + 15, sb.y + 7.2, sb.x + 31, sb.y + 7.2);
    doc.setFont('helvetica', 'normal'); doc.text('/ ' + U.fmt(total), sb.x + 32.5, sb.y + 6.4);
    if (C.idText) {
      // homework: Student ID box (typed online, or written on paper)
      const T = C.idText;
      doc.setTextColor(30); doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
      doc.text('Student ID', C.idBox.x, T.y + T.h - 2.4);
      doc.setDrawColor(60); doc.setLineWidth(0.35);
      if (C.idCells) C.idCells.forEach(c => doc.rect(c.x, c.y, c.w, c.h, 'S')); else doc.rect(T.x, T.y, T.w, T.h, 'S');
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(110);
      doc.setDrawColor(RULE); doc.setLineWidth(S2 ? 0.4 : 0.25); doc.line(CONTENT.left, C.end, CONTENT.right, C.end);
      return;
    }
    if (C.id && C.id.none) { doc.setDrawColor(RULE); doc.setLineWidth(S2 ? 0.4 : 0.25); doc.line(CONTENT.left, C.end, CONTENT.right, C.end); return; }
    // student ID: one row of bubbles per digit
    const B = C.idBox;
    doc.setTextColor(30); doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5);
    doc.text('Student ID', B.x, B.y - 1.6);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(110);
    doc.text('Write each digit in its box, then fill the bubble for that digit in the same row (row 1 = first digit).', B.x + 20, B.y - 1.6);
    doc.setDrawColor(150); doc.setLineWidth(0.25); doc.rect(B.x, B.y, B.w, B.h, 'S');
    C.id.cols.forEach(col => {
      doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(90);
      doc.text(String(col.c + 1), col.label.x, col.label.y + 1, { align: 'center' });
      doc.setDrawColor(110); doc.setLineWidth(0.25);
      doc.rect(col.write.x, col.write.y, col.write.w, col.write.h, 'S');
      col.bubbles.forEach(b => bubble(doc, b.x, b.y, C.id.r, b.d, false));
    });
    doc.setDrawColor(RULE); doc.setLineWidth(S2 ? 0.4 : 0.25); doc.line(CONTENT.left, C.end, CONTENT.right, C.end);
  }

  function defaultInstructions(exam) {
    return 'Write your name in the box and your student ID in the grid, filling one bubble per digit.\n' +
      'For multiple choice, completely fill the one bubble next to your answer with a dark pencil or pen. Erase changes cleanly.\n' +
      'Write short answers inside the boxes. Work outside the boxes may not be graded.\n' +
      'Keep all pages together and do not fold the pages.';
  }

  // ---------- coordinate utilities ----------
  const mm2px = v => v * PX;
  const px2mm = v => v / PX;

  // pages that are printed but never graded (kept cover art, reference pages): a student may hand them in or not
  function ungradedPage(L, p) { const pg = (L.pages || []).find(x => x.no === p); return !!pg && (pg.kind === 'ref' || pg.kind === 'extra'); }

  return { prepareMath, mathPreview, makeVersion, versionRoot, PAGE, DPI, PX, RW, RH, MK, MARKERS, CODE, SAFE, CONTENT, BUB_R, LETTERS, compute, buildPDF, preflight, codeBits, decodeBits, codeCells, codeBits2, decodeBits2, codeCells2, examHash, examHash16, mm2px, px2mm, loadFont, needsUni, ungradedPage, kindOf, isCompact, KINDS, fontReady: () => !!UNI, runsOf, hasMarkup };
})();
