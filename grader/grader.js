/* Exam Tool - shared grader for the class sites.
   Loaded by every class site with ONE script tag (teacher view only does anything):
     <script src="https://jamalmuhoza.github.io/examgrader/grader/grader.js" defer></script>
   Adds a "Grade" button to each homework / quiz / exam item in the teacher lists and opens a full-window grader in the page.
   Nothing is loaded or computed until Grade is pressed; then the Exam Tool's own engine files (../js/) are loaded by URL.
   Class server actions used: egSubmissions, egPut, regIndex, regGet (through the page's own api()).
   TA #1 (written answers) calls the Exam Tool server action aiGrade, only when the teacher presses a button. */
(() => {
  'use strict';
  if (window.EGGrader) return;
  const SCRIPT = document.currentScript;
  const ME = (SCRIPT && SCRIPT.src) || '';
  const GBASE = ME ? new URL('./', ME).href : new URL('/examgrader/grader/', location.href).href;
  const ENG = new URL('../js/', GBASE).href, APPB = new URL('../', GBASE).href;
  const CDN = 'https://cdnjs.cloudflare.com/ajax/libs/';
  const LIBS = { jspdf: CDN + 'jspdf/2.5.1/jspdf.umd.min.js', pdf: CDN + 'pdf.js/3.11.174/pdf.min.js', worker: CDN + 'pdf.js/3.11.174/pdf.worker.min.js' };
  const TA_FALLBACK = 'https://script.google.com/macros/s/AKfycbytdM6mTITD4lncZ7icqcHFpOywEtvx_jQhd-e010EQzgqRZbEmLvp8mX1wEfpGFO1h/exec';
  const NAMES = { iob: 'IOB', bio1: 'Biochemistry I', introchem: 'Intro Chem', biochem2: 'Biochemistry II' };
  const CLS = (() => {
    const d = SCRIPT && SCRIPT.dataset && SCRIPT.dataset.cls; if (d) return d;
    const m = location.pathname.toLowerCase().match(/\/(iob|bio1|introchem|biochem2)(\/|$)/);
    return m ? m[1] : '';
  })();
  const RPM = 12;   // TA #1 pacing, as the Exam Tool (ai.js DEFAULTS.rpm)

  // ---------------- small helpers ----------------
  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) { if (kid === null || kid === undefined || kid === false) continue; e.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid))); }
    return e;
  }
  const fmt = n => (Math.round((+n || 0) * 100) / 100).toString();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const uid = p => p + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const digits = s => String(s == null ? '' : s).replace(/\D/g, '');
  const sameId = (a, b) => { a = digits(a); b = digits(b); return !!a && !!b && (a === b || a.replace(/^0+/, '') === b.replace(/^0+/, '')); };
  const isTeacher = () => !!(window.UAMUSER && window.UAMUSER.r === 'admin');
  const roundUp = x => Math.ceil((x || 0) * 2 - 1e-6) / 2;   // totals: up to the next half point (32.24 -> 32.5)
  const lsGet = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } };

  // class server: the page's own api() (same auth fields and retries), else the same request format
  function call(action, extra) {
    if (typeof window.api === 'function') return window.api(action, extra);
    const u = window.UAMUSER || {};
    return fetch(window.UAMAPI, { method: 'POST', body: JSON.stringify(Object.assign({ action, email: u.e, h: u.h }, extra || {})) }).then(r => r.json());
  }

  // ---------------- lazy engine ----------------
  const loadJS = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('Could not load ' + src.split('/').pop())); document.head.appendChild(s); });
  async function css() {
    if (document.getElementById('egg-css')) return;
    let t = '';
    try { t = await (await fetch(GBASE + 'grader.css')).text(); } catch (e) { /* unstyled */ }
    document.head.appendChild(el('style', { id: 'egg-css' }, t));   // inline <style>: the class pages' CSP allows only inline styles
  }
  async function caveat() {   // font-src is data: only on the class pages; FontFace from bytes is allowed
    if (!window.FontFace || !document.fonts) return;
    await Promise.all([['400', 'caveat-400.woff2'], ['600', 'caveat-600.woff2']].map(async ([w, f]) => {
      try { const b = await (await fetch(APPB + 'fonts/' + f)).arrayBuffer(); const ff = new FontFace('Caveat', b, { weight: w }); await ff.load(); document.fonts.add(ff); } catch (e) { /* cursive fallback */ }
    }));
  }
  let engineP = null;
  function engine() {
    if (!engineP) engineP = (async () => {
      await css();
      if (!window.jspdf) await loadJS(LIBS.jspdf);
      if (!window.pdfjsLib) { if (typeof window.needPdf === 'function') await window.needPdf(); else await loadJS(LIBS.pdf); }
      if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) window.pdfjsLib.GlobalWorkerOptions.workerSrc = LIBS.worker;
      if (typeof U === 'undefined') await loadJS(ENG + 'util.js');
      if (typeof Layout === 'undefined') await loadJS(ENG + 'layout.js');
      if (typeof CV === 'undefined') await loadJS(ENG + 'cv.js');
      if (typeof Grade === 'undefined') await loadJS(ENG + 'grade.js');
      if (typeof Annot === 'undefined') await loadJS(ENG + 'annot.js');
      if (typeof window.EGLib === 'undefined') await loadJS(ENG + 'eglib.js');
      if (typeof window.WSRender === 'undefined') { try { await loadJS(ENG + 'wsrender.js'); } catch (e) { /* online records cannot be drawn */ } }
      if (typeof Auth === 'undefined') { try { await loadJS(ENG + 'auth.js'); } catch (e) { /* fallback address */ } }
      await Promise.all([window.EGLib.init(), caveat()]);
    })();
    engineP.catch(() => { engineP = null; });
    return engineP;
  }

  // ---------------- state ----------------
  const G = { open: false, item: null, def: null, L: null, keyBoxes: {}, studs: [], foreign: [], roster: [], qs: [], mode: 'question', q: 0, s: 0, tool: 'pen', instr: {}, replaceMine: false, undo: new Map(), curve: 0, token: 0, root: null, io: null, cards: new Set(), reg: null };
  const IMGS = new Map();    // 'stu:page' -> decoded image (small LRU)
  const CROPS = new Map();   // 'stu:qid' -> { ver, canvas } last drawn crop
  const PX = () => Layout.PX;

  function gradeOf(stu) {
    const g = Grade.compute(G.def, G.L, stu, stu.scans, G.roster);
    if (stu.name) g.name = stu.name;
    g.rawTotal = g.total; g.curve = +G.curve || 0;
    g.total = roundUp((g.total || 0) + g.curve);
    return g;
  }
  async function imgOf(stu, page) {
    const b = stu.img[page]; if (!b) return null;
    const k = stu.id + ':' + page + ':' + (stu.imgVer[page] || 0);
    if (IMGS.has(k)) return IMGS.get(k);
    const im = await U.blobToImage(b);
    IMGS.set(k, im); if (IMGS.size > 40) IMGS.delete(IMGS.keys().next().value);
    return im;
  }
  const draftKey = () => 'egg:' + CLS + ':' + G.item.id;
  const stuKey = s => s.email ? 'e:' + s.email.toLowerCase() : 's:' + digits(s.sid);
  let draftT = 0;
  function saveDraft() {
    clearTimeout(draftT);
    draftT = setTimeout(() => {
      if (!G.item) return;
      const s = {};
      G.studs.forEach(x => { s[stuKey(x)] = { mcOverride: x.mcOverride, sa: x.sa, ink: x.ink, status: x.status, comment: x.comment || '' }; });
      lsSet(draftKey(), { curve: G.curve, s, at: Date.now() });
    }, 400);
  }
  function markDraft(stu) { if (stu.status === 'approved') stu.status = 'draft'; }
  function touch(stu) { stu.ver++; markDraft(stu); saveDraft(); refreshRow(stu); }
  function teacherEdit(stu, qid) {
    const sa = stu.sa[qid];
    if (sa) { sa.source = 'teacher'; sa.edited = true; delete sa.flag; }
    dropJob(stu.id, qid);
    touch(stu);
  }

  function mkStu(it, i) {
    return { id: 'u' + i, email: it.email || '', sid: digits(it.sid), name: it.name || '', src: it.src || 'online', rec: it.rec || null, pdfB64: it.pdfB64 || '', grade: it.grade || null, inkCrops: (it.ink && typeof it.ink === 'object') ? it.ink : null,
      idOverride: digits(it.sid) || '', nameOverride: it.name || '', mcOverride: {}, sa: {}, ink: {}, status: 'draft', comment: '', scans: [], img: {}, imgVer: {}, ver: 0, ready: false, warn: '' };
  }
  function restore(stu, d) {
    const x = d && d.s && d.s[stuKey(stu)];
    if (x) { Object.assign(stu, { mcOverride: x.mcOverride || {}, sa: x.sa || {}, ink: x.ink || {}, status: x.status || 'draft', comment: x.comment || '' }); return; }
    const g = stu.grade;   // the grade on file: its written-answer points count as the teacher's
    if (g && g.sa) Object.entries(g.sa).forEach(([qid, v]) => { const pts = typeof v === 'object' && v ? v.pts : v; if (pts !== null && pts !== undefined && pts !== '') stu.sa[qid] = { pts: +pts, comments: [], note: '', source: 'teacher' }; });
    if (g && g.comment) stu.comment = g.comment;
  }

  // ---------------- reading the papers ----------------
  async function pdfCanvases(b64, width = 1700) {
    const bin = atob(String(b64).replace(/^data:[^,]*,/, '')), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return pdfDocCanvases(u8, width);
  }
  async function pdfDocCanvases(u8, width) {
    const doc = await window.pdfjsLib.getDocument({ data: u8, isEvalSupported: false }).promise, out = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const pg = await doc.getPage(n), v = pg.getViewport({ scale: width / pg.getViewport({ scale: 1 }).width });
      const c = document.createElement('canvas'); c.width = Math.round(v.width); c.height = Math.round(v.height);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      await pg.render({ canvasContext: x, viewport: v }).promise; out.push(c);
    }
    return out;
  }
  const toBlob = c => new Promise(r => c.toBlob(b => r(b), 'image/jpeg', 0.9));
  async function putPage(stu, rd, seq) {
    stu.scans = stu.scans.filter(s => s.page !== rd.page);
    stu.scans.push({ studentId: stu.id, page: rd.page, omr: rd.omr, idRead: rd.idRead, batchSeq: 0, seq });
    stu.img[rd.page] = await toBlob(rd.canvas);
    stu.imgVer[rd.page] = (stu.imgVer[rd.page] || 0) + 1;
  }
  // a page already rectified by CV.processSource, read with one exam's layout (as EGLib.readPage does)
  function readRes(res, L) {
    const canvas = CV.canvasOf(Layout.RW, Layout.RH);
    canvas.getContext('2d').putImageData(res.rect, 0, 0);
    const a = CV.analyzePage(res.rg, L, res.page, CV.DEFAULT_TH);
    return { page: res.page, omr: a.mc, idRead: a.id, canvas };
  }
  async function readStu(stu) {
    let pages = [];
    try {
      if (stu.pdfB64) pages = await pdfCanvases(stu.pdfB64);
      else if (stu.rec && window.WSRender) pages = await window.WSRender.pages(G.def, stu.rec, { sid: stu.sid, name: stu.name, crops: stu.inkCrops || undefined });
      else if (stu.rec) stu.warn = 'The online answers could not be drawn (wsrender.js is missing).';
    } catch (e) { stu.warn = 'Could not read this submission: ' + e.message; }
    let seq = 0;
    for (const c of pages) {
      const r = window.EGLib.readPage(c, G.def, G.L);
      if (r.ok && r.pageNo && r.examHashOk && r.pageNo <= G.L.pageCount) await putPage(stu, { page: r.pageNo, omr: r.omr, idRead: r.idRead, canvas: r.canvas }, seq++);
      await sleep(0);
    }
    if (pages.length && !stu.scans.length) stu.warn = stu.warn || 'No page of this assignment could be read.';
    if (!stu.idOverride) { const g = gradeOf(stu); if (g.id && !/\?/.test(g.id)) stu.idOverride = g.id; }
    stu.ready = true; stu.ver++;
  }
  async function readAll(tok) {
    let n = 0;
    for (const stu of G.studs) {
      if (tok !== G.token) return;
      status(`Reading papers: ${++n} of ${G.studs.length}`);
      await readStu(stu);
      if (tok !== G.token) return;
      paintStu(stu); refreshRow(stu);
    }
    status(G.studs.length ? `${G.studs.length} submission(s) read.` : 'No submissions yet.');
    renderSide();
  }

  // ---------------- open / close ----------------
  let stEl = null;
  const status = t => { if (stEl) stEl.textContent = t; };
  async function open(item, focus) {
    if (G.open) return;
    Object.assign(G, { open: true, item, def: null, L: null, studs: [], foreign: [], mode: focus ? 'student' : 'question', q: 0, s: 0, curve: 0, undo: new Map() });
    G.token++;
    const tok = G.token;
    TQ.jobs = []; TQ.done = 0; TQ.total = 0; TQ.msg = '';
    stEl = el('span', { class: 'egg-status', role: 'status' }, 'Loading the grader...');
    const cname = document.title || NAMES[CLS] || '';
    G.root = el('div', { id: 'egg', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Grader' },
      el('header', { class: 'egg-top' }, el('div', { class: 'egg-title' }, el('span', { class: 'egg-cls' }, cname), el('strong', {}, item.title || item.id)), stEl,
        el('button', { class: 'egg-btn', id: 'eggClose', onclick: close }, 'Close')),
      el('div', { class: 'egg-body', id: 'eggBody' }));
    document.body.appendChild(G.root);
    document.documentElement.classList.add('egg-lock');
    const body = G.root.querySelector('#eggBody');
    try {
      await engine();
      if (tok !== G.token) return;
      status('Loading submissions...');
      const r = await call('egSubmissions', { id: item.id });
      if (!r || !r.ok) throw new Error((r && r.error) || 'Could not load the submissions.');
      let def = r.def || r.exam, keyBoxes = r.keyBoxes || {};
      const ruid = r.uid || item.uid || (def && def.uid);
      if ((!def || !Object.keys(keyBoxes).length) && ruid) {
        try { const g = await call('regGet', { uid: ruid }); if (g && g.ok && g.entry) { if (!def) def = g.entry.exam; keyBoxes = g.entry.keyBoxes || keyBoxes; } } catch (e) { /* key boxes are optional */ }
      }
      if (!def || !Array.isArray(def.mc)) throw new Error('This assignment has no Exam Tool definition yet, so it cannot be graded here.');
      def.sa = def.sa || [];
      G.def = def; G.keyBoxes = keyBoxes;
      G.L = await window.EGLib.layout(def);
      G.hash16 = U.hash16(def.id + '|' + (def.version || ''));
      G.qs = [...def.sa.map((q, i) => ({ t: 'sa', q, i })), ...def.mc.map((q, i) => ({ t: 'mc', q, i }))];
      const d = lsGet(draftKey());
      G.curve = d && +d.curve || 0;
      G.studs = (r.items || r.subs || []).map(mkStu);
      G.studs.forEach(s => restore(s, d));
      G.roster = G.studs.filter(s => s.sid).map(s => ({ id: s.sid, name: s.name }));
      if (focus) { const k = G.studs.findIndex(s => s.email && s.email.toLowerCase() === String(focus).toLowerCase()); if (k >= 0) G.s = k; }
      if (tok !== G.token) return;
      render();
      readAll(tok);
    } catch (e) {
      body.innerHTML = '';
      body.appendChild(el('div', { class: 'egg-card egg-warn' }, e.message || String(e)));
      status('');
    }
  }
  function close() {
    G.token++; TQ.jobs = []; G.open = false;
    if (G.io) G.io.disconnect();
    if (G.keyH) document.removeEventListener('keydown', G.keyH);
    if (G.root) G.root.remove();
    G.root = null; G.cards.clear(); IMGS.clear(); CROPS.clear();
    document.documentElement.classList.remove('egg-lock');
    saveDraft();
    scanSoon();
  }

  // ---------------- main screen ----------------
  const qLabel = e => e.t === 'sa' ? `SA${e.i + 1}` : `Q${e.q.label || e.i + 1}`;
  const maxOf = e => e.t === 'sa' ? +e.q.max || 0 : +e.q.points || 0;
  function render() {
    const body = G.root.querySelector('#eggBody');
    body.innerHTML = '';
    if (G.io) G.io.disconnect();
    G.cards.clear();
    G.io = new IntersectionObserver(ents => ents.forEach(en => { if (en.isIntersecting && en.target.paint) { en.target.seen = true; en.target.paint(); } }), { root: G.root, rootMargin: '700px 0px' });
    const modeSel = el('select', { id: 'eggMode', 'aria-label': 'Mode' }, el('option', { value: 'question', selected: G.mode === 'question' }, 'By question'), el('option', { value: 'student', selected: G.mode === 'student' }, 'By student'));
    modeSel.onchange = () => { G.mode = modeSel.value; render(); };
    const pick = el('select', { id: 'eggPick', 'aria-label': G.mode === 'question' ? 'Question' : 'Student' });
    if (G.mode === 'question') G.qs.forEach((e, k) => pick.appendChild(el('option', { value: k, selected: k === G.q }, `${qLabel(e)} (${fmt(maxOf(e))} pts) ${String(e.q.prompt || e.q.stem || '').slice(0, 40)}`)));
    else G.studs.forEach((s, k) => pick.appendChild(el('option', { value: k, selected: k === G.s }, `${s.name || 'Student'}${s.sid ? ' (' + s.sid + ')' : ''}`)));
    pick.onchange = () => { if (G.mode === 'question') G.q = +pick.value; else G.s = +pick.value; render(); };
    const n = G.mode === 'question' ? G.qs.length : G.studs.length, at = G.mode === 'question' ? G.q : G.s;
    const step = d => { const k = at + d; if (k < 0 || k >= n) return; if (G.mode === 'question') G.q = k; else G.s = k; render(); G.root.scrollTop = 0; };
    const bar = el('div', { class: 'egg-card egg-bar' },
      el('label', { class: 'egg-field' }, el('span', {}, 'Mode'), modeSel),
      el('label', { class: 'egg-field' }, el('span', {}, G.mode === 'question' ? 'Question' : 'Student'), pick),
      el('div', { class: 'egg-row' }, el('button', { class: 'egg-btn small', id: 'eggPrev', disabled: at <= 0, onclick: () => step(-1) }, 'Previous'),
        el('span', { class: 'egg-small' }, n ? `${at + 1} of ${n}` : ''),
        el('button', { class: 'egg-btn small primary', id: 'eggNext', disabled: at >= n - 1, onclick: () => step(1) }, 'Next')));
    const main = el('div', { class: 'egg-main', id: 'eggList' }), side = el('aside', { class: 'egg-side', id: 'eggSide' });
    body.appendChild(el('div', { class: 'egg-grid' }, el('div', {}, bar, main), side));
    if (G.keyH) document.removeEventListener('keydown', G.keyH);
    G.keyH = ev => { const t = ev.target; if (!G.open || /INPUT|TEXTAREA|SELECT/.test(t && t.tagName || '') || ev.ctrlKey || ev.metaKey || ev.altKey) return; if (ev.key === 'ArrowRight') step(1); else if (ev.key === 'ArrowLeft') step(-1); };
    document.addEventListener('keydown', G.keyH);
    if (!G.studs.length) main.appendChild(el('div', { class: 'egg-card' }, 'No submissions yet. Drop scanned pages in the box on the right to grade paper copies.'));
    else if (G.mode === 'question') {
      const e = G.qs[G.q];
      if (!e) main.appendChild(el('div', { class: 'egg-card' }, 'This assignment has no questions.'));
      else {
        if (e.t === 'sa') { main.appendChild(taQuestionBar(e.q)); main.appendChild(keyBlock(e.q, e.i)); }
        G.studs.forEach(s => main.appendChild(e.t === 'sa' ? saCard(s, e.q, e.i) : mcCard(s, e.q, e.i)));
      }
    } else {
      const s = G.studs[G.s];
      if (s) {
        main.appendChild(studentHead(s));
        G.def.sa.forEach((q, i) => main.appendChild(saCard(s, q, i, true)));
        G.def.mc.forEach((q, i) => main.appendChild(mcCard(s, q, i)));
      }
    }
    renderSide();
  }
  function track(card) { G.cards.add(card); G.io.observe(card); return card; }
  function paintStu(stu) { G.cards.forEach(c => { if (c.stu === stu && c.seen && c.paint) c.paint(); }); }

  function studentHead(stu) {
    const g = stu.ready ? gradeOf(stu) : null;
    const cm = el('input', { class: 'egg-in wide', id: 'eggComment', placeholder: 'Comment to the student (optional)', maxlength: 2000 });
    cm.value = stu.comment || '';
    cm.oninput = () => { stu.comment = cm.value; saveDraft(); };
    const msg = el('span', { class: 'egg-small', role: 'status' });
    return el('div', { class: 'egg-card egg-stuhead' },
      el('div', { class: 'egg-row between' }, el('strong', {}, `${stu.name || 'Student'}${stu.sid ? ' (' + stu.sid + ')' : ''}`),
        el('span', { class: 'egg-total', 'data-total': stu.id }, g ? `${fmt(g.total)} / ${fmt(g.max)}` : 'Reading...')),
      stu.warn ? el('p', { class: 'egg-warntext' }, stu.warn) : null,
      el('div', { class: 'egg-row wrap' }, cm, el('button', { class: 'egg-btn primary', id: 'eggApproveOne', onclick: async ev => { ev.target.disabled = true; msg.textContent = 'Saving...'; try { await approve(stu); msg.textContent = 'Approved and saved to the gradebook.'; } catch (e) { msg.textContent = e.message; } ev.target.disabled = false; } }, 'Approve'), msg));
  }

  // the key for the graders under a written question (model answer, rubric, key box)
  function keyBlock(q, qi) {
    const key = String(q.modelAnswer || q.key || '').trim(), rub = String(q.rubric || '').trim(), kb = G.keyBoxes[q.id];
    const body = el('div', { class: 'egg-small' }, el('div', {}, el('strong', {}, `SA${qi + 1} (${fmt(q.max)} pts): `), q.prompt || ''));
    if (key) body.appendChild(el('div', { class: 'egg-keyline' }, el('strong', {}, 'Model answer: '), key));
    if (rub) body.appendChild(el('div', { class: 'egg-keyline' }, el('strong', {}, 'Rubric (points): '), rub));
    if (kb) body.appendChild(el('img', { class: 'egg-keyimg', alt: 'Key box from the answer key copy', src: 'data:image/jpeg;base64,' + (kb.b64 || kb) }));
    if (!key && !rub && !kb) body.appendChild(el('div', { class: 'egg-muted' }, 'No key text for this question.'));
    return el('details', { class: 'egg-card egg-key', open: true }, el('summary', {}, 'Key for graders'), body);
  }

  // ---------------- multiple choice ----------------
  function mcCard(stu, q, qi) {
    const lq = G.L.mc.find(m => m.qid === q.id);
    const card = el('div', { class: 'egg-card egg-item egg-mc', 'data-stu': stu.id, 'data-q': q.id });
    card.stu = stu;
    const pts = el('span', { class: 'egg-ptsnow' }, '');
    card.appendChild(el('div', { class: 'egg-row between' }, el('strong', {}, `${stu.name || 'Student'}${stu.sid ? ' (' + stu.sid + ')' : ''} - Q${q.label || qi + 1}`), pts));
    const box = el('div', { class: 'egg-cropbox' }, el('div', { class: 'egg-muted egg-small' }, 'Reading...'));
    card.appendChild(box);
    const sel = el('select', { class: 'egg-mcsel', 'aria-label': 'Answer' });
    sel.onchange = () => { if (sel.value) stu.mcOverride[q.id] = sel.value; else delete stu.mcOverride[q.id]; touch(stu); card.paint(true); };
    card.appendChild(el('div', { class: 'egg-row wrap' }, el('span', { class: 'egg-small' }, `Key ${q.answer || '?'}`), sel));
    let cv = null;
    card.paint = async force => {
      if (!stu.ready) return;
      const g = gradeOf(stu), r = g.mc[q.id];
      sel.innerHTML = '';
      sel.appendChild(el('option', { value: '' }, 'Read: ' + (r.override ? '-' : r.read === 'single' ? (r.answer || '?') : r.read)));
      q.choices.forEach((c, k) => sel.appendChild(el('option', { value: Layout.LETTERS[k], selected: r.override === Layout.LETTERS[k] }, Layout.LETTERS[k])));
      sel.appendChild(el('option', { value: 'BLANK', selected: r.override === 'BLANK' }, 'Blank'));
      sel.appendChild(el('option', { value: 'MULTI', selected: r.override === 'MULTI' }, 'Multiple (wrong)'));
      pts.textContent = `${fmt(r.pts)} / ${fmt(q.points)}`;
      card.dataset.state = r.state;
      if (!lq || !stu.img[lq.page]) { box.innerHTML = ''; box.appendChild(el('p', { class: 'egg-warntext' }, lq ? `Page ${lq.page} was not turned in.` : 'Question not on the printed pages.')); return; }
      const b = lq.block, R = { x: b.x - 0.5, y: b.y - 0.5, w: b.w + 1, h: b.h + 1 };
      if (!cv) { cv = CV.canvasOf(Math.round(R.w * PX()), Math.round(R.h * PX())); cv.className = 'egg-crop'; box.innerHTML = ''; box.appendChild(cv); }
      await drawCrop(cv, stu, q.id, lq.page, R, force);
    };
    return track(card);
  }
  async function drawCrop(cv, stu, qid, page, R, force) {
    const ck = stu.id + ':' + qid, c = CROPS.get(ck);
    const ctx = cv.getContext('2d');
    if (!force && c && c.ver === stu.ver && c.curve === G.curve) { ctx.drawImage(c.canvas, 0, 0); return; }
    const full = CV.canvasOf(Layout.RW, Layout.RH);
    await Annot.renderPage(await imgOf(stu, page), G.def, G.L, gradeOf(stu), stu, page, { canvas: full });
    ctx.drawImage(full, R.x * PX(), R.y * PX(), cv.width, cv.height, 0, 0, cv.width, cv.height);
    const keep = CV.canvasOf(cv.width, cv.height); keep.getContext('2d').drawImage(cv, 0, 0);
    CROPS.set(ck, { ver: stu.ver, curve: G.curve, canvas: keep });
    if (CROPS.size > 150) CROPS.delete(CROPS.keys().next().value);
  }

  // ---------------- written answers (as the Exam Tool's gradeItem) ----------------
  function segDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0; t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  }
  function stampAnchor(lq) {
    const b = lq.box, sb = lq.scoreBox;
    let x = b.x + b.w - 5;
    if (sb && sb.x + sb.w > b.x + b.w - 20 && sb.x < b.x + b.w && sb.y < b.y + 14 && sb.y + sb.h > b.y) x = sb.x - 3.5;
    return { x: x * PX(), y: (b.y + 6) * PX() };
  }
  const isMine = g => !!g && g.pts !== null && g.pts !== undefined && g.pts !== '' && (g.source === 'teacher' || (!g.source && g.ai !== 'accepted'));

  function saCard(stu, q, qi, withKey) {
    const lq = G.L.sa.find(s => s.qid === q.id);
    const card = el('div', { class: 'egg-card egg-item egg-sa', 'data-stu': stu.id, 'data-q': q.id });
    card.stu = stu;
    const badges = el('span', { class: 'egg-row tight wrap' }), ptsNow = el('span', { class: 'egg-ptsnow egg-muted' }, '');
    card.appendChild(el('div', { class: 'egg-row between wrap' }, el('strong', {}, `${stu.name || 'Student'}${stu.sid ? ' (' + stu.sid + ')' : ''} - SA${qi + 1}`), el('span', { class: 'egg-row tight wrap' }, badges, ptsNow)));
    if (withKey) card.appendChild(keyBlock(q, qi));
    const box = el('div', { class: 'egg-cropbox' }, el('div', { class: 'egg-muted egg-small' }, 'Reading...'));
    card.appendChild(box);
    const sa = () => (stu.sa[q.id] = stu.sa[q.id] || { pts: null, comments: [], note: '' });
    const R = lq.region;
    let cv = null, built = false;
    const inkOf = page => (stu.ink[page] = stu.ink[page] || []);
    const ukey = stu.id + ':' + q.id;
    const stack = () => { let s = G.undo.get(ukey); if (!s) G.undo.set(ukey, s = []); return s; };
    const pushUndo = a => { const s = stack(); s.push(a); if (s.length > 60) s.shift(); };
    const takeOut = items => items.forEach(k => { const ink = inkOf(lq.page), i = ink.indexOf(k); if (i >= 0) ink.splice(i, 1); });
    const drawBadges = () => {
      badges.innerHTML = '';
      const g = sa(), queued = TQ.jobs.some(j => j.stu === stu.id && j.q === q.id);
      if (queued) badges.appendChild(el('span', { class: 'egg-badge mid' }, 'Queued for TA #1'));
      if (g.pts === null || g.pts === undefined) badges.appendChild(el('span', { class: 'egg-badge bad', 'data-src': 'none' }, g.flag === 'error' ? 'TA #1 failed: needs grading' : 'Needs grading'));
      else badges.appendChild(el('span', { class: 'egg-badge' + (g.source === 'ai' ? ' ta' : ''), 'data-src': g.source || 'teacher' }, g.source === 'ai' ? 'TA #1' : 'Teacher'));
      if (g.flag === 'low') badges.appendChild(el('span', { class: 'egg-badge bad' }, 'Low confidence'));
      if (g.flag === 'illegible') badges.appendChild(el('span', { class: 'egg-badge bad' }, 'Illegible or blank'));
      ptsNow.textContent = g.pts === null || g.pts === undefined ? 'not graded' : `${fmt(g.pts)} / ${fmt(q.max)}`;
    };
    const redraw = async force => { if (cv) await drawCrop(cv, stu, q.id, lq.page, R, force); drawBadges(); if (ptsIn && document.activeElement !== ptsIn) ptsIn.value = sa().pts ?? ''; };
    const save = async () => { teacherEdit(stu, q.id); await redraw(true); };
    const toPage = ev => { const r = cv.getBoundingClientRect(); return [R.x * PX() + (ev.clientX - r.left) / r.width * cv.width, R.y * PX() + (ev.clientY - r.top) / r.height * cv.height]; };
    const placedNow = () => Annot.PLACED.get(stu.id + ':' + lq.page) || {};
    const hitTest = p => {
      const P1 = PX(); let best = null, bd = 1e9;
      const consider = (what, d) => { if (d < bd) { bd = d; best = what; } };
      const P = placedNow(), s = sa();
      const inR = r => r && p[0] >= r.x - P1 && p[0] <= r.x + r.w + P1 && p[1] >= r.y - P1 && p[1] <= r.y + r.h + P1;
      for (const k of inkOf(lq.page)) {
        if (k.q !== q.id) continue;
        if (k.type === 'check' || k.type === 'cross' || k.type === 'note') {
          const rec = P[k.id] || {}, m = rec.mark || (k.type !== 'note' ? { x: k.x, y: k.y } : null);
          if (m) { const d = Math.hypot(p[0] - m.x, p[1] - m.y) / P1; if (d <= 5) consider({ item: k, part: 'mark' }, d); }
          if (k.text && inR(rec.text)) consider({ item: k, part: 'text' }, 0.5);
        } else if (k.pts && k.pts.length) {
          let d = k.pts.length === 1 ? Math.hypot(p[0] - k.pts[0][0], p[1] - k.pts[0][1]) : 1e9;
          for (let i = 1; i < k.pts.length; i++) d = Math.min(d, segDist(p, k.pts[i - 1], k.pts[i]));
          if (d / P1 <= 3) consider({ item: k, part: 'pen' }, d / P1 + 1);
        }
      }
      if (!best && (s.comments.length || s.note) && inR(P['c:' + q.id])) best = { text: true };
      return best;
    };
    const snap = k => ({ k, before: { type: k.type, x: k.x, y: k.y, tx: k.tx, ty: k.ty, moved: k.moved, text: k.text } });
    // the eraser takes away only what is under it
    const erase = async p => {
      const hit = hitTest(p); if (!hit) return;
      const s = sa();
      if (hit.item && hit.part === 'text') { const k = hit.item, ss = snap(k); if (k.type === 'note') { takeOut([k]); pushUndo({ rem: [{ page: lq.page, k }] }); } else { k.text = ''; pushUndo({ patch: [ss] }); } }
      else if (hit.item && hit.part === 'mark' && hit.item.text) { const k = hit.item, ss = snap(k), rec = placedNow()[k.id] || {}; if (rec.text && (k.tx === undefined || k.tx === null)) { k.tx = rec.text.x; k.ty = rec.text.y; } k.type = 'note'; pushUndo({ patch: [ss] }); }
      else if (hit.item) { takeOut([hit.item]); pushUndo({ rem: [{ page: lq.page, k: hit.item }] }); }
      else { pushUndo({ text: { comments: s.comments.slice(), note: s.note || '', cpos: s.cpos } }); s.comments = []; s.note = ''; drawChips(); note.value = ''; }
      await save();
    };
    // Move: drag a mark, its words, or the comment
    let drag = null, raf = 0, cur = null;
    const startMove = p => {
      const hit = hitTest(p); if (!hit || hit.part === 'pen') return;
      const P = placedNow(), s = sa();
      if (hit.text) { const r0 = P['c:' + q.id]; drag = { comment: true, p0: p, before: s.cpos, base: s.cpos || (r0 ? { x: r0.x, y: r0.y } : null) }; if (!drag.base) drag = null; return; }
      const k = hit.item, rec = P[k.id] || {};
      if (hit.part === 'text') { const t = rec.text; if (!t) return; drag = { k, part: 'text', p0: p, ss: snap(k), base: { x: k.tx ?? t.x, y: k.ty ?? t.y } }; }
      else { const m = rec.mark || { x: k.x, y: k.y }; drag = { k, part: 'mark', p0: p, ss: snap(k), base: { x: m.x, y: m.y }, tbase: rec.text && (k.tx === undefined || k.tx === null) ? { x: rec.text.x, y: rec.text.y } : null }; }
    };
    const moveTo = p => {
      if (!drag) return;
      const dx = p[0] - drag.p0[0], dy = p[1] - drag.p0[1];
      if (drag.comment) sa().cpos = { x: drag.base.x + dx, y: drag.base.y + dy };
      else if (drag.part === 'text') { drag.k.tx = drag.base.x + dx; drag.k.ty = drag.base.y + dy; }
      else { drag.k.x = drag.base.x + dx; drag.k.y = drag.base.y + dy; drag.k.moved = true; if (drag.tbase) { drag.k.tx = drag.tbase.x; drag.k.ty = drag.tbase.y; } }
      stu.ver++;
      if (!raf) raf = requestAnimationFrame(async () => { raf = 0; await redraw(true); });
    };
    const endMove = async () => {
      if (!drag) return;
      const s = sa();
      if (drag.comment) pushUndo({ text: { comments: s.comments.slice(), note: s.note || '', cpos: drag.before } }); else pushUndo({ patch: [drag.ss] });
      drag = null; stu.ver++; saveDraft(); await redraw(true);   // moving does not change the grade or who graded it
    };
    const wire = () => {
      cv.addEventListener('pointerdown', ev => {
        ev.preventDefault();
        const p = toPage(ev);
        if (G.tool === 'erase') { erase(p); return; }
        cv.setPointerCapture(ev.pointerId);
        if (G.tool === 'move') { startMove(p); return; }
        cur = { id: uid('k'), type: 'pen', pts: [p], w: 3, q: q.id };
      });
      cv.addEventListener('pointermove', ev => {
        if (drag) { moveTo(toPage(ev)); return; }
        if (!cur) return;
        const p = toPage(ev), lp = cur.pts[cur.pts.length - 1];
        if (Math.hypot(p[0] - lp[0], p[1] - lp[1]) < 1.2) return;
        cur.pts.push(p);
        const ctx = cv.getContext('2d'); ctx.strokeStyle = Annot.INK; ctx.lineWidth = 3; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(lp[0] - R.x * PX(), lp[1] - R.y * PX()); ctx.lineTo(p[0] - R.x * PX(), p[1] - R.y * PX()); ctx.stroke();
      });
      const end = () => {
        if (drag) { endMove(); return; }
        if (!cur) return;
        const it = { ...cur, pts: cur.pts.map(p => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]) };
        cur = null; inkOf(lq.page).push(it); pushUndo({ add: [it.id] }); save();
      };
      cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
      cv.style.touchAction = 'none';
    };
    // check / cross stamp at the top right of the answer box (a new one replaces the old one); notes are free text
    const addStamp = async (kind, text) => {
      const b = lq.box, ink = inkOf(lq.page), at = stampAnchor(lq);
      if (kind === 'note') {
        const it = { id: uid('k'), type: 'note', x: at.x, y: at.y, q: q.id, text: String(text).trim().slice(0, 160), tw: Math.min(b.w * 0.6, 120) * PX() };
        ink.push(it); pushUndo({ add: [it.id] }); await save(); return;
      }
      const old = ink.filter(k => k.q === q.id && k.slot === 'tr');
      old.forEach(k => ink.splice(ink.indexOf(k), 1));
      const it = { id: uid('k'), type: kind, x: at.x, y: at.y, q: q.id, slot: 'tr' };
      if (kind === 'cross' && String(text || '').trim()) { it.text = String(text).trim().slice(0, 80); it.tw = Math.min(b.w * 0.55, 110) * PX(); }
      ink.push(it);
      pushUndo({ add: [it.id], rem: old.map(k => ({ page: lq.page, k })) });
      await save();
    };
    const undo = async () => {
      const a = stack().pop(), s = sa();
      if (!a) { const ink = inkOf(lq.page); for (let i = ink.length - 1; i >= 0; i--) if (ink[i].q === q.id) { ink.splice(i, 1); break; } await save(); return; }
      (a.add || []).forEach(id => { const ink = inkOf(lq.page), i = ink.findIndex(k => k.id === id); if (i >= 0) ink.splice(i, 1); });
      (a.rem || []).forEach(r => inkOf(r.page).push(r.k));
      (a.patch || []).forEach(pt => Object.entries(pt.before).forEach(([f, v]) => { if (v === undefined) delete pt.k[f]; else pt.k[f] = v; }));
      if (a.text) { s.comments = a.text.comments; s.note = a.text.note; if (a.text.cpos === undefined) delete s.cpos; else s.cpos = a.text.cpos; drawChips(); note.value = s.note; }
      if (a.pts !== undefined) { s.pts = a.pts; }
      await save();
    };
    // text boxes for Cross and Note
    const txtBox = (cls, ph, label, kind) => {
      const inp = el('input', { class: 'egg-in ' + cls, placeholder: ph, maxlength: kind === 'note' ? 160 : 80, 'aria-label': ph });
      const go = async () => { const t = inp.value; if (kind === 'note' && !t.trim()) return; inp.value = ''; wrap.classList.add('egg-hidden'); await addStamp(kind, t); };
      const wrap = el('div', { class: 'egg-row wrap egg-hidden ' + cls + 'box' }, inp, el('button', { class: 'egg-btn small primary egg-add', onclick: go }, label), el('button', { class: 'egg-btn small', onclick: () => { inp.value = ''; wrap.classList.add('egg-hidden'); } }, 'Cancel'));
      inp.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); go(); } else if (ev.key === 'Escape') { inp.value = ''; wrap.classList.add('egg-hidden'); } };
      wrap.inp = inp; return wrap;
    };
    const crossBox = txtBox('egg-crosstext', 'What was wrong (a word or two)', 'Add cross', 'cross');
    const noteBox = txtBox('egg-notetext', 'Note written on the page', 'Add note', 'note');
    const setTool = t => {
      G.tool = t;
      G.root.querySelectorAll('.egg-tool').forEach(b => b.classList.toggle('primary', b.dataset.tool === t));
      G.root.querySelectorAll('.egg-ink').forEach(c => { c.classList.toggle('erasing', t === 'erase'); c.classList.toggle('moving', t === 'move'); });
    };
    const tb = (t, label) => el('button', { class: 'egg-btn small egg-tool' + (G.tool === t ? ' primary' : ''), 'data-tool': t, onclick: () => setTool(t) }, label);
    const inkRow = el('div', { class: 'egg-row wrap egg-inkrow' },
      el('button', { class: 'egg-btn small', 'data-stamp': 'check', title: 'Check mark at the top right of the answer box', onclick: () => addStamp('check') }, 'Check'),
      el('button', { class: 'egg-btn small', 'data-stamp': 'cross', title: 'Cross with a word or two of what was wrong', onclick: () => { noteBox.classList.add('egg-hidden'); crossBox.classList.remove('egg-hidden'); crossBox.inp.focus(); } }, 'Cross'),
      el('button', { class: 'egg-btn small', 'data-stamp': 'note', title: 'Words written on the page, in an empty spot', onclick: () => { crossBox.classList.add('egg-hidden'); noteBox.classList.remove('egg-hidden'); noteBox.inp.focus(); } }, 'Note'),
      tb('pen', 'Pen'), tb('erase', 'Eraser'), tb('move', 'Move'),
      el('button', { class: 'egg-btn small', 'data-act': 'undo', onclick: undo }, 'Undo'));
    // points
    const ptsIn = el('input', { type: 'number', step: '0.5', min: '0', max: String(+q.max || 0), class: 'egg-in egg-pts', 'aria-label': `Points for SA${qi + 1}` });
    ptsIn.onchange = async () => {
      const s = sa(), v = ptsIn.value.trim(), before = s.pts;
      s.pts = v === '' || isNaN(+v) ? null : Math.max(0, Math.min(+q.max || 0, Math.round(+v * 100) / 100));
      pushUndo({ pts: before }); await save();
    };
    const ptsRow = el('div', { class: 'egg-row wrap egg-ptsrow' }, el('label', { class: 'egg-small' }, 'Points '), ptsIn, el('span', {}, `/ ${fmt(q.max)}`),
      el('button', { class: 'egg-btn small', onclick: async () => { const s = sa(); pushUndo({ pts: s.pts }); s.pts = +q.max || 0; await save(); } }, 'Full'),
      el('button', { class: 'egg-btn small', onclick: async () => { const s = sa(); pushUndo({ pts: s.pts }); s.pts = 0; await save(); } }, 'Zero'));
    // preset comments and the typed comment
    const chips = el('div', { class: 'egg-row wrap egg-chips' });
    const presets = () => Array.from(new Set([...(q.comments || []), ...(G.def.comments || [])]));
    const drawChips = () => {
      chips.innerHTML = '';
      const s = sa();
      presets().forEach(c => chips.appendChild(el('button', { class: 'egg-chip' + (s.comments.includes(c) ? ' on' : ''), onclick: async () => { s.comments = s.comments.includes(c) ? s.comments.filter(x => x !== c) : [...s.comments, c]; drawChips(); await save(); } }, c)));
    };
    const note = el('input', { class: 'egg-in wide egg-note', placeholder: 'Typed comment written on the page' });
    let nt; note.oninput = () => { sa().note = note.value; clearTimeout(nt); nt = setTimeout(save, 400); };
    // re-run TA #1 on this answer; the comments box is under the button
    const ikey = 's:' + stu.id + ':' + q.id;
    const instr = el('input', { class: 'egg-in wide egg-instr', placeholder: 'Comments (optional)', maxlength: 2000, 'aria-label': 'Comments for the rerun (optional)' });
    instr.value = G.instr[ikey] || '';
    instr.oninput = () => { G.instr[ikey] = instr.value; };
    const rmsg = el('span', { class: 'egg-small', role: 'status' });
    const rerun = el('div', { class: 'egg-rerun' },
      el('div', { class: 'egg-row wrap' }, el('button', { class: 'egg-btn small egg-tarerun', onclick: () => { enqueue([[stu, q]], true, instr.value); rmsg.textContent = 'Sent to TA #1.'; drawBadges(); runQueue(); } }, 'Re-run TA #1 on this answer'), rmsg),
      el('div', { class: 'egg-row wrap' }, instr));
    const taPanel = el('div', { class: 'egg-tapanel egg-small' });
    const drawTA = () => {
      taPanel.innerHTML = ''; const s = sa();
      if (s.source !== 'ai' || !s.aiRes) { taPanel.classList.add('egg-hidden'); return; }
      taPanel.classList.remove('egg-hidden');
      const a = s.aiRes, fb = a.feedback || a.comment || '';
      taPanel.appendChild(el('div', {}, el('strong', {}, `TA #1 draft: ${fmt(s.pts)} / ${fmt(q.max)}`), ` (${a.verdict === 'blank' ? 'blank' : a.legible === false ? 'illegible or blank' : (a.confidence || 'medium') + ' confidence'})`));
      if (fb) taPanel.appendChild(el('div', {}, fb));
      if ((a.rubricItems || []).length) taPanel.appendChild(el('ul', {}, a.rubricItems.map(r => el('li', {}, `${r.item}: ${fmt(r.earned)} / ${fmt(r.max)}` + (r.note ? ' (' + r.note + ')' : '')))));
    };
    card.refreshTA = () => { drawTA(); drawBadges(); redraw(true); };
    card.paint = async force => {
      if (!stu.ready) return;
      if (!stu.img[lq.page]) { box.innerHTML = ''; box.appendChild(el('p', { class: 'egg-warntext' }, `Page ${lq.page} was not turned in.`)); drawBadges(); return; }
      if (!cv) {
        cv = CV.canvasOf(Math.round(R.w * PX()), Math.round(R.h * PX()));
        cv.className = 'egg-crop egg-ink' + (G.tool === 'erase' ? ' erasing' : '') + (G.tool === 'move' ? ' moving' : '');
        box.innerHTML = ''; box.appendChild(cv); wire();
      }
      if (!built) { built = true; drawChips(); note.value = sa().note || ''; ptsIn.value = sa().pts ?? ''; drawTA(); }
      await redraw(force);
    };
    card.appendChild(taPanel); card.appendChild(inkRow); card.appendChild(crossBox); card.appendChild(noteBox);
    card.appendChild(ptsRow); card.appendChild(chips); card.appendChild(note); card.appendChild(rerun);
    drawBadges();
    return track(card);
  }

  // ---------------- TA #1 ----------------
  const TQ = { jobs: [], running: false, done: 0, total: 0, model: '', last: 0, msg: '' };
  const taUrl = () => (typeof Auth !== 'undefined' && Auth.DEFAULT_SERVER) || TA_FALLBACK;
  async function taPost(payload) {
    const u = window.UAMUSER || {};
    const r = await fetch(taUrl(), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ email: u.e, h: u.h }, payload)), redirect: 'follow' });
    const t = await r.text();
    try { return JSON.parse(t); } catch (e) { return { ok: false, error: 'Server did not return JSON: ' + t.slice(0, 120) }; }
  }
  function pickDefault(names) {   // as ai.js: highest stable flash-lite, else flash, else gemma
    names = (names || []).map(n => typeof n === 'string' ? n : (n && (n.name || n.id)) || '').filter(n => n && !/(tts|image|live|audio|embed|thinking|computer|vision|aqa|learnlm|nano|banana)/i.test(n));
    const ver = n => { const m = n.match(/(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : -1; };
    for (const re of [/flash-lite/i, /flash/i, /gemma/i]) {
      const c = names.filter(n => re.test(n)); if (!c.length) continue;
      const st = c.filter(n => !/(preview|exp|experimental)/i.test(n)), pool = st.length ? st : c;
      pool.sort((a, b) => (ver(b) - ver(a)) || (/latest/.test(a) - /latest/.test(b)) || (a.length - b.length) || a.localeCompare(b));
      return pool[0];
    }
    return names[0] || '';
  }
  function setTA(t) { TQ.msg = t; const m = G.root && G.root.querySelector('#eggTaMsg'); if (m) m.textContent = t; }
  function enqueue(pairs, force, instr) {
    const ins = String(instr || '').trim().slice(0, 2000);
    if (!TQ.jobs.length) { TQ.total = 0; TQ.done = 0; }
    let n = 0;
    for (const [stu, q] of pairs) {
      const ex = TQ.jobs.find(j => j.stu === stu.id && j.q === q.id);
      if (ex) { if (force) ex.force = true; if (ins) ex.instr = ins; continue; }
      const job = { stu: stu.id, q: q.id, force: !!force, n: 0 }; if (ins) job.instr = ins;
      TQ.jobs.push(job); n++;
    }
    TQ.total += n;
    return n;
  }
  function dropJob(stuId, qid) { const i = TQ.jobs.findIndex(j => j.stu === stuId && j.q === qid); if (i > 0 || (i === 0 && !TQ.inflight)) TQ.jobs.splice(i, 1); else if (i === 0) TQ.jobs[0].cancel = true; }
  const NOT_A_COMMENT = /^\s*incomplete answer\.?\s*$/i;
  const POLICY = { attemptCredit: 0.1, setupCredit: 0.8 };
  const attemptPts = max => !(max > 0) ? 0 : Math.min(max, Math.max(0.5, Math.floor(max * POLICY.attemptCredit * 2) / 2));
  function guideFull() {
    const e = G.def, g = String(e.guide || '').trim(), r = String(e.rules || '').trim();
    return [g, r ? '## Teacher rules\nThese rules have the highest priority. They override the guide and everything else.\n' + r : ''].filter(Boolean).join('\n\n');
  }
  function applyAI(stu, q, p, lq, instr) {
    const max = +q.max || 0;
    const sa = stu.sa[q.id] = { pts: null, comments: [], note: '' };
    let pts = Math.max(0, Math.min(max, Math.round((+p.points || 0) * 2) / 2));
    let verdict = ['correct', 'partial', 'wrong', 'blank'].includes(p.verdict) ? p.verdict : '';
    const had = !!verdict;
    if (!verdict) verdict = p.legible === false ? 'blank' : pts >= max && max > 0 ? 'correct' : pts <= 0 ? 'wrong' : 'partial';
    if (verdict === 'blank') pts = 0;
    else if (had && p.legible !== false && pts < attemptPts(max)) pts = attemptPts(max);
    let fb = String(p.feedback || p.comment || '').trim(); if (NOT_A_COMMENT.test(fb)) fb = '';
    sa.pts = pts; sa.source = 'ai'; sa.edited = false;
    sa.aiRes = { points: p.points, rubricItems: p.rubricItems || [], comment: fb, feedback: fb, verdict, legible: p.legible !== false, confidence: p.confidence, model: p.model || '', at: Date.now() };
    if (instr) sa.aiRes.instructions = String(instr).slice(0, 2000);
    if (p.legible === false && !(had && verdict === 'blank')) sa.flag = 'illegible'; else if (p.confidence === 'low' && verdict !== 'blank') sa.flag = 'low';
    const ink = stu.ink[lq.page] = (stu.ink[lq.page] || []).filter(k => !(k.q === q.id && (k.ai || k.slot === 'tr')));
    const at = stampAnchor(lq);
    const st = { id: uid('k'), type: verdict === 'correct' ? 'check' : 'cross', x: at.x, y: at.y, q: q.id, slot: 'tr', ai: true };
    if (st.type === 'cross' && verdict !== 'blank' && fb) { st.text = fb.slice(0, 160); st.tw = Math.min(lq.box.w * 0.55, 110) * PX(); }
    ink.push(st);
    touch(stu);
  }
  async function runQueue() {
    if (TQ.running || !TQ.jobs.length) return;
    if (!window.UAMUSER || !window.UAMUSER.h) { setTA('TA #1 needs the teacher sign-in of this class site.'); return; }
    TQ.running = true;
    const tok = G.token, retries = new Map();
    let errs = 0;
    try {
      if (!TQ.model) {
        setTA('Loading models...');
        const r = await taPost({ action: 'aiModels' });
        if (!r.ok) { setTA('Could not load models: ' + (r.error || '')); return; }
        TQ.model = pickDefault(r.models);
        if (!TQ.model) { setTA('No TA #1 model available.'); return; }
      }
      while (TQ.jobs.length && tok === G.token) {
        const job = TQ.jobs[0];
        const stu = G.studs.find(s => s.id === job.stu), q = G.def.sa.find(x => x.id === job.q), lq = q && G.L.sa.find(s => s.qid === q.id);
        if (!stu || !q || !stu.ready || !stu.img[lq.page] || job.cancel || (!job.force && stu.sa[q.id] && stu.sa[q.id].pts != null)) { TQ.jobs.shift(); TQ.total = Math.max(TQ.done, TQ.total - 1); continue; }
        const gap = 60000 / RPM;
        while (Date.now() < TQ.last + gap) { if (tok !== G.token) return; setTA(`waiting ${Math.ceil((TQ.last + gap - Date.now()) / 1000)} s (pacing)`); await sleep(250); }
        TQ.last = Date.now();
        setTA(`TA #1 grading written answers: ${TQ.done} of ${TQ.total}`);
        const crop = CV.boxCrop(await imgOf(stu, lq.page), lq);
        const kb = G.keyBoxes[q.id];
        TQ.inflight = true;
        let r;
        try {
          r = await taPost({ action: 'aiGrade', model: TQ.model, prompt: q.prompt || '', maxPoints: +q.max || 0, answerKey: q.modelAnswer || q.key || '', rubric: q.rubric || '',
            context: [G.def.classContext, q.context].map(x => String(x || '').trim()).filter(Boolean).join('\n\n'),
            presetComments: Array.from(new Set([...(q.comments || []), ...(G.def.comments || [])])), examples: [], imageB64: crop.b64,
            keyImageB64: kb ? (kb.b64 || kb) : undefined, guide: guideFull() || undefined, instructions: job.instr || undefined, policy: POLICY });
        } catch (e) { r = { ok: false, error: 'Network error: ' + e.message }; } finally { TQ.inflight = false; }
        if (tok !== G.token) return;
        if (!r.ok && r.rateLimited) {
          if (r.dailyQuota) { setTA('The daily free quota is used up. Resume tomorrow.'); break; }
          retries.set(job, (retries.get(job) || 0) + 1);
          if (retries.get(job) > 4) { setTA('Still rate limited after several pauses.'); break; }
          const until = Date.now() + Math.min(120, Math.max(2, +r.retryAfter || 30)) * 1000;
          while (Date.now() < until && tok === G.token) { setTA(`rate limited, resuming in ${Math.ceil((until - Date.now()) / 1000)} s`); await sleep(250); }
          continue;
        }
        TQ.jobs.shift();
        if (job.cancel) continue;
        if (!r.ok) {
          errs++; job.n++; setTA('error: ' + (r.error || ''));
          if (job.n >= 3) { const s = stu.sa[q.id] = stu.sa[q.id] || { pts: null, comments: [], note: '' }; if (s.pts == null) { s.flag = 'error'; touch(stu); } TQ.done++; } else TQ.jobs.push(job);
          if (errs >= 5) { setTA('Stopped after repeated errors: ' + r.error); break; }
          continue;
        }
        errs = 0;
        applyAI(stu, q, Object.assign({}, r.result || r, { model: TQ.model }), lq, job.instr);
        TQ.done++;
        G.cards.forEach(c => { if (c.stu === stu && c.dataset.q === q.id && c.refreshTA) c.refreshTA(); });
      }
      if (!TQ.jobs.length && TQ.total) setTA(`TA #1 finished: ${TQ.done} answer(s) graded.`);
    } finally { TQ.running = false; }
  }
  function taQuestionBar(q) {
    const note = el('input', { class: 'egg-in wide egg-instr', id: 'eggTaNoteQ', placeholder: 'Comments (optional)', maxlength: 2000, 'aria-label': 'Comments for the rerun (optional)' });
    note.value = G.instr['q:' + q.id] || '';
    note.oninput = () => { G.instr['q:' + q.id] = note.value; };
    const rep = el('input', { type: 'checkbox', id: 'eggReplaceMine', checked: G.replaceMine });
    rep.onchange = () => { G.replaceMine = rep.checked; };
    const msg = el('span', { class: 'egg-small', id: 'eggTaMsg', role: 'status' }, TQ.msg);
    return el('div', { class: 'egg-card egg-tabar' },
      el('p', { class: 'egg-small egg-muted' }, 'TA #1 does not start by itself. Press a button and it grades the written answers as drafts in red. Change anything you like: your changes mark the answer as teacher-graded.'),
      el('div', { class: 'egg-rerun' },
        el('div', { class: 'egg-row wrap' },
          el('button', { class: 'egg-btn small', id: 'eggTaQ', onclick: () => {
            const lq = G.L.sa.find(s => s.qid === q.id);
            const targets = G.studs.filter(s => s.ready && s.img[lq.page]);
            const use = rep.checked ? targets : targets.filter(s => !isMine(s.sa[q.id]));
            const n = enqueue(use.map(s => [s, q]), true, note.value);
            msg.textContent = `${n} answer(s) sent to TA #1` + (targets.length - use.length ? `; ${targets.length - use.length} of your own grades kept` : '') + '.';
            G.cards.forEach(c => c.refreshTA && c.dataset.q === q.id && c.refreshTA());
            runQueue();
          } }, 'Re-run TA #1 on this question (all students)'),
          el('label', { class: 'egg-small' }, rep, ' also replace my grades')),
        el('div', { class: 'egg-row wrap' }, note)));
  }

  // ---------------- results strip, curve, approve, scans ----------------
  function stateOf(stu) {
    if (!stu.ready) return 'Reading...';
    if (stu.status === 'approved') return 'Approved';
    const g = gradeOf(stu);
    return g.ungraded ? `${g.ungraded} written answer(s) to grade` : g.flags ? `${g.flags} MC to review` : 'Draft';
  }
  function refreshRow(stu) {
    if (!G.root) return;
    const row = G.root.querySelector(`.egg-res[data-stu="${stu.id}"]`);
    if (row && stu.ready) { const g = gradeOf(stu); row.querySelector('.egg-rtot').textContent = `${fmt(g.total)} / ${fmt(g.max)}`; row.querySelector('.egg-rst').textContent = stateOf(stu); row.classList.toggle('ok', stu.status === 'approved'); }
    const t = G.root.querySelector(`[data-total="${stu.id}"]`);
    if (t && stu.ready) { const g = gradeOf(stu); t.textContent = `${fmt(g.total)} / ${fmt(g.max)}`; }
  }
  function renderSide() {
    const side = G.root && G.root.querySelector('#eggSide'); if (!side) return;
    side.innerHTML = '';
    const add = el('input', { type: 'number', step: '0.5', id: 'eggCurve', class: 'egg-in narrow', 'aria-label': 'Points added to every student' });
    add.value = G.curve || 0;
    const cmsg = el('span', { class: 'egg-small', role: 'status' });
    const apply = () => {
      const n = Math.round((+add.value || 0) * 100) / 100; G.curve = n;
      G.studs.forEach(s => { s.ver++; markDraft(s); refreshRow(s); }); saveDraft();
      cmsg.textContent = n ? `${n > 0 ? '+' : ''}${fmt(n)} points added to every student.` : 'No class points added.';
      G.cards.forEach(c => c.seen && c.paint && c.paint());
    };
    add.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); apply(); } };
    const max = G.L ? (G.def.mc.reduce((a, q) => a + (+q.points || 0), 0) + G.def.sa.reduce((a, q) => a + (+q.max || 0), 0)) : 0;
    const rows = el('div', { class: 'egg-results', id: 'eggResults' }, G.studs.map((s, k) => {
      const g = s.ready ? gradeOf(s) : null;
      return el('div', { class: 'egg-res' + (s.status === 'approved' ? ' ok' : ''), 'data-stu': s.id },
        el('button', { class: 'egg-link', title: 'Open this student', onclick: () => { G.mode = 'student'; G.s = k; render(); } }, `${s.name || 'Student'}${s.sid ? ' (' + s.sid + ')' : ''}`),
        el('span', { class: 'egg-rtot' }, g ? `${fmt(g.total)} / ${fmt(g.max)}` : `- / ${fmt(max)}`),
        el('span', { class: 'egg-rst egg-small egg-muted' }, stateOf(s) + (s.src === 'scan' && !s.email ? ' (not on the submission list)' : '')),
        s.src === 'scan' && !s.email ? assignSel(s) : null);
    }));
    const amsg = el('span', { class: 'egg-small', id: 'eggApproveMsg', role: 'status' });
    side.appendChild(el('div', { class: 'egg-card' }, el('h3', {}, 'Results'),
      el('p', { class: 'egg-small egg-muted' }, 'Totals in points, rounded up to the next half point.'), rows,
      el('div', { class: 'egg-row wrap' }, el('button', { class: 'egg-btn primary', id: 'eggApproveAll', onclick: ev => approveAll(ev.target, amsg) }, 'Approve all'), amsg)));
    side.appendChild(el('div', { class: 'egg-card', id: 'eggCurveCard' }, el('h3', {}, 'Curve or extra credit for the whole class'),
      el('p', { class: 'egg-small egg-muted' }, 'Points added to every student in the class at once.'),
      el('div', { class: 'egg-row wrap' }, add, el('button', { class: 'egg-btn primary', id: 'eggCurveApply', onclick: apply }, 'Apply to the whole class')), cmsg));
    const fin = el('input', { type: 'file', multiple: true, accept: 'application/pdf,image/*', class: 'egg-hidden', id: 'eggScanIn' });
    const smsg = el('div', { class: 'egg-small', id: 'eggScanMsg', role: 'status' });
    fin.onchange = () => { if (fin.files.length) addScans(Array.from(fin.files), smsg); fin.value = ''; };
    const dz = el('div', { class: 'egg-drop', id: 'eggDrop', tabindex: '0', role: 'button', onclick: () => fin.click(), onkeydown: ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); fin.click(); } } },
      el('strong', {}, 'Add scanned pages'), el('div', { class: 'egg-small egg-muted' }, 'Drop scanned PDFs or photos here, or click to choose files.'));
    dz.addEventListener('dragover', ev => { ev.preventDefault(); dz.classList.add('over'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('over'));
    dz.addEventListener('drop', ev => { ev.preventDefault(); dz.classList.remove('over'); const f = Array.from(ev.dataTransfer.files || []); if (f.length) addScans(f, smsg); });
    side.appendChild(el('div', { class: 'egg-card' }, dz, fin, smsg));
    if (G.foreign.length) side.appendChild(el('div', { class: 'egg-card egg-warn', id: 'eggForeign' }, el('h3', {}, 'Pages from other assignments'),
      el('p', { class: 'egg-small' }, 'Graded anyway. Their results are not saved to this assignment: they go to their own class through the Exam Tool.'),
      G.foreign.map(f => el('div', { class: 'egg-res' }, el('span', {}, f.sid ? 'ID ' + f.sid : 'No ID'), el('span', { class: 'egg-rtot' }, `${fmt(f.score)} / ${fmt(f.max)}`),
        el('span', { class: 'egg-small egg-flag' }, `belongs to ${f.cls === CLS ? f.title : (NAMES[f.cls] || f.cls || 'another class')}`)))));
  }

  // a scanned paper whose ID could not be matched (quiz/homework pages carry a written ID only): the teacher picks the student
  function assignSel(s) {
    const sel = el('select', { class: 'egg-assign', 'aria-label': 'Assign this paper to a student' }, el('option', { value: '' }, 'Assign to...'),
      G.studs.filter(x => x !== s && x.email).map(x => el('option', { value: x.id }, `${x.name || x.email}${x.sid ? ' (' + x.sid + ')' : ''}`)));
    sel.onchange = () => {
      const t = G.studs.find(x => x.id === sel.value); if (!t) return;
      s.scans.forEach(sc => { t.scans = t.scans.filter(x => x.page !== sc.page); t.scans.push(Object.assign({}, sc, { studentId: t.id })); t.img[sc.page] = s.img[sc.page]; t.imgVer[sc.page] = (t.imgVer[sc.page] || 0) + 1; });
      t.ready = true; G.studs.splice(G.studs.indexOf(s), 1); touch(t); render();
    };
    return sel;
  }

  // the marked copy, page by page, as the Exam Tool builds it
  async function markedPdf(stu) {
    const g = gradeOf(stu), { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'pt', format: 'letter', compress: true });
    doc.setProperties({ title: `${G.def.title || G.item.title || ''} - ${g.name || g.id}`, creator: 'Exam Tool' });
    for (let p = 1; p <= G.L.pageCount; p++) {
      const im = stu.img[p] ? await imgOf(stu, p) : null;
      const c = await Annot.renderPage(im, G.def, G.L, g, stu, p, { scale: 1 });
      if (!im) { const x = c.getContext('2d'); x.fillStyle = '#888'; x.font = '40px sans-serif'; x.textAlign = 'center'; x.fillText(`Page ${p} was not turned in`, c.width / 2, c.height / 2); }
      if (p > 1) doc.addPage('letter', 'portrait');
      doc.addImage(c.toDataURL('image/jpeg', 0.86), 'JPEG', 0, 0, 612, 792, undefined, 'FAST');
    }
    return doc.output('datauristring').split(',')[1];
  }
  async function approve(stu) {
    if (!stu.ready) throw new Error('This paper is still being read.');
    const g = gradeOf(stu), sa = {};
    G.def.sa.forEach(q => { const r = g.sa[q.id]; if (r && r.pts !== null) sa[q.id] = r.pts; });
    const pdfB64 = await markedPdf(stu);
    const r = await call('egPut', { id: G.item.id, student: stu.email || stu.sid, sid: stu.sid, score: g.total, total: g.max, sa, comment: stu.comment || '', pdfB64 });
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not save the grade.');
    stu.status = 'approved'; saveDraft(); refreshRow(stu);
  }
  async function approveAll(btn, msg) {
    const list = G.studs.filter(s => s.ready && s.scans.length && s.status !== 'approved');
    const todo = list.filter(s => !gradeOf(s).ungraded), skipped = list.length - todo.length;
    btn.disabled = true; let n = 0, bad = 0;
    for (const s of todo) {
      msg.textContent = `Saving ${n + bad + 1} of ${todo.length}...`;
      try { await approve(s); n++; } catch (e) { bad++; }
    }
    btn.disabled = false;
    msg.textContent = `${n} approved and saved` + (skipped ? `; ${skipped} not approved: written answers still to grade` : '') + (bad ? `; ${bad} could not be saved` : '') + '.';
  }

  // scanned pages dropped into the grader: (hash8, hash16) decides where each page belongs
  async function regIndex() {
    if (G.reg && Date.now() - G.reg.at < 5 * 60000) return G.reg.list;
    let list = [];
    try { const r = await call('regIndex', {}); list = Array.isArray(r) ? r : (r && (r.index || r.entries || r.items)) || []; } catch (e) { /* no registry */ }
    G.reg = { at: Date.now(), list };
    return list;
  }
  const REGX = new Map();
  async function regExam(uidv) {
    if (!REGX.has(uidv)) REGX.set(uidv, (async () => { const r = await call('regGet', { uid: uidv }); if (!r || !r.ok || !r.entry || !r.entry.exam) throw new Error('not found'); const L = await window.EGLib.layout(r.entry.exam); return { entry: r.entry, L }; })());
    return REGX.get(uidv);
  }
  async function addScans(files, msg) {
    const say = t => { msg.textContent = t; };
    const res = [];
    let bad = 0, k = 0;
    for (const f of files) {
      say(`Reading ${f.name}...`);
      let srcs = [];
      try {
        if (/pdf$/i.test(f.type) || /\.pdf$/i.test(f.name)) srcs = await pdfDocCanvases(new Uint8Array(await f.arrayBuffer()), 2000);
        else srcs = [await U.blobToImage(f)];
      } catch (e) { bad++; continue; }
      for (const im of srcs) {
        say(`Reading page ${++k}...`);
        const w = im.naturalWidth || im.width, h = im.naturalHeight || im.height;
        const r = CV.processSource(im, w, h);
        if (!r.ok || !r.page) { bad++; continue; }
        res.push(r); await sleep(0);
      }
    }
    // mine: same top code (hash8) and, when printed, the same bottom code (hash16)
    const mine = [], other = [];
    res.forEach(r => (r.hash === G.L.hash && (r.hash16 == null || r.hash16 === G.hash16) && r.page <= G.L.pageCount ? mine : other).push(r));
    let added = 0, newStu = 0;
    const segs = [];
    let cur = null;
    mine.forEach(r => { if (r.page === 1 || !cur) { cur = []; segs.push(cur); } cur.push(r); });
    for (const sg of segs) {
      const reads = sg.map(r => readRes(r, G.L));
      const p1 = reads.find(x => x.page === 1), idv = p1 && p1.idRead ? digits(p1.idRead.value) : '';
      let stu = idv ? G.studs.find(s => sameId(s.sid, idv)) : null;
      if (!stu) { stu = mkStu({ sid: idv, name: '', src: 'scan' }, G.studs.length + '' + Date.now().toString(36)); stu.ready = true; G.studs.push(stu); newStu++; if (idv) G.roster.push({ id: idv, name: '' }); }
      let seq = stu.scans.length;
      for (const rd of reads) { await putPage(stu, rd, seq++); added++; }
      stu.ready = true; stu.src = stu.src === 'online' ? 'online+scan' : stu.src;
      touch(stu);
    }
    // the others: looked up in the shared registry; graded anyway, kept apart with a warning
    let foreign = 0, unknown = 0;
    if (other.length) {
      const idx = await regIndex();
      const groups = new Map();
      for (const r of other) {
        const c = idx.filter(e => +e.hash8 === r.hash && (r.hash16 == null || e.hash16 == null || +e.hash16 === r.hash16));
        c.sort((a, b) => ((b.cls === CLS) - (a.cls === CLS)) || String(b.updated || '').localeCompare(String(a.updated || '')));
        if (!c.length) { unknown++; continue; }
        const e = c[0]; if (!groups.has(e.uid)) groups.set(e.uid, { e, pages: [] }); groups.get(e.uid).pages.push(r);
      }
      for (const { e, pages } of groups.values()) {
        let X; try { X = await regExam(e.uid); } catch (er) { unknown += pages.length; continue; }
        let seg = null; const sgs = [];
        pages.forEach(r => { if (r.page === 1 || !seg) { seg = []; sgs.push(seg); } seg.push(r); });
        for (const sg of sgs) {
          const reads = sg.map(r => readRes(r, X.L)), tmp = { id: uid('f'), mcOverride: {}, sa: {}, ink: {} };
          const scans = reads.map((rd, i) => ({ studentId: tmp.id, page: rd.page, omr: rd.omr, idRead: rd.idRead, batchSeq: 0, seq: i }));
          const g = Grade.compute(X.entry.exam, X.L, tmp, scans, []);
          G.foreign.push({ uid: e.uid, cls: X.entry.cls || e.cls, title: X.entry.title || e.title || '', sid: digits(g.id), score: roundUp(g.total), max: g.max });
          foreign++;
        }
      }
    }
    say(`${added} page(s) added to this assignment` + (newStu ? `, ${newStu} new student(s) not on the submission list` : '') + (foreign ? `; ${foreign} paper(s) belong to another assignment (listed below, not saved here)` : '') + (unknown ? `; ${unknown} page(s) of an unknown assignment` : '') + (bad ? `; ${bad} page(s) could not be read` : '') + '.');
    G.roster = G.studs.filter(s => s.sid).map(s => ({ id: s.sid, name: s.name }));
    render();
    const m2 = G.root && G.root.querySelector('#eggScanMsg'); if (m2) m2.textContent = msg.textContent;
  }

  // ---------------- Grade buttons in the class teacher view ----------------
  function gbtn(item) {
    return el('button', { class: 'btn egg-gbtn', type: 'button', title: 'Open the grader for ' + (item.title || 'this item'), style: 'margin-left:8px',
      onclick: ev => { ev.preventDefault(); ev.stopPropagation(); open(item, item.focus); } }, 'Grade');
  }
  const itemId = (k, raw) => typeof window.tItemId === 'function' ? window.tItemId(k, raw) : (k === 'hw' ? 'hw:' + raw : raw);
  // the class pages keep their state private (only UAMAPI and UAMUSER are global), so titles come from the class server
  let IT = null, itP = null;
  function loadIt() { if (!itP) itP = call('items', {}).then(r => { IT = {}; ((r && r.items) || []).forEach(i => { IT[i.id] = i; }); return IT; }).catch(() => { itP = null; return {}; }); return itP; }
  const titleOf = (id, fb) => { const it = (window.ITEMS && window.ITEMS[id]) || (IT && IT[id]); return (it && it.title) || fb; };
  const KIND_H = { Homework: 'hw', Quizzes: 'quiz', Exams: 'exam' };
  function curKind() {
    const S = window.S;
    if (S && S.tc) return S.tc;
    const tcl = document.getElementById('tcl'); if (!tcl) return '';
    const h = tcl.parentElement && tcl.parentElement.querySelector('h1');
    return h ? KIND_H[h.textContent.trim()] || '' : '';
  }
  function scanPage() {
    if (G.open || !isTeacher()) return;
    fab();
    const k = curKind();
    if (/^(hw|quiz|exam)$/.test(k || '')) {
      document.querySelectorAll('tr[data-titem]').forEach(tr => {
        if (tr.querySelector('.egg-gbtn')) return;
        const td = tr.querySelector('td'); if (!td) return;
        const id = itemId(k, tr.getAttribute('data-titem'));
        td.appendChild(gbtn({ id, kind: k, title: titleOf(id, td.textContent.trim()) }));
      });
      const S = window.S || {};
      const h1 = document.querySelector('#titop h1');
      if (h1 && S.view === 'titem' && S.ti && !h1.querySelector('.egg-gbtn')) { const id = itemId(k, S.ti); h1.appendChild(gbtn({ id, kind: k, title: titleOf(id, h1.textContent.trim()) })); }
    }
    document.querySelectorAll('button[data-hg]').forEach(b => {   // homework submissions list: one row per student
      const tr = b.closest('tr'); if (!tr || tr.querySelector('.egg-gbtn') || !tr.cells[1]) return;
      const chT = tr.cells[1].textContent.trim(), em = tr.cells[0].querySelector('.dim');
      let chId = '';
      if (window.ALLCH) { const ch = window.ALLCH.find(c => String(typeof window.chNo === 'function' ? window.chNo(c.id) : c.id) === chT); chId = ch ? ch.id : ''; }
      else if (/^\d+$/.test(chT)) chId = 'ch' + chT;
      if (!chId) return;
      const id = 'hw:' + chId;
      b.insertAdjacentElement('afterend', gbtn({ id, kind: 'hw', title: titleOf(id, 'Homework ' + chT), focus: em ? em.textContent.trim() : '' }));
    });
  }
  // a Grader button always present in the teacher view: pick any homework, quiz or exam of this class
  function fab() {
    if (document.getElementById('egg-fab')) return;
    const b = el('button', { id: 'egg-fab', class: 'btn pri', type: 'button', title: 'Grade homework, quizzes and exams of this class',
      style: 'position:fixed;right:18px;bottom:18px;z-index:9000;box-shadow:0 2px 8px rgba(0,0,0,.25)', onclick: pick }, 'Grader');
    document.body.appendChild(b);
  }
  async function pick() {
    const old = document.getElementById('egg-pick'); if (old) { old.remove(); return; }
    const box = el('div', { id: 'egg-pick', style: 'position:fixed;right:18px;bottom:64px;z-index:9001;background:#fff;border:1px solid #ccc;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.25);padding:10px;max-height:60vh;overflow:auto;min-width:260px;font:14px system-ui,sans-serif' }, el('div', { style: 'color:#666' }, 'Loading...'));
    document.body.appendChild(box);
    const it = await loadIt();
    box.innerHTML = '';
    const groups = [['hw', 'Homework'], ['quiz', 'Quizzes'], ['exam', 'Exams']];
    const kindOf = i => i.kind === 'exam' ? 'exam' : (i.kind === 'homework' || /^hw:/.test(i.id)) ? 'hw' : 'quiz';
    let any = false;
    groups.forEach(([k, name]) => {
      const list = Object.values(it).filter(i => kindOf(i) === k);
      if (!list.length) return; any = true;
      box.appendChild(el('div', { style: 'font-weight:600;margin:8px 0 4px' }, name));
      list.forEach(i => box.appendChild(el('button', { type: 'button', style: 'display:block;width:100%;text-align:left;border:0;background:none;padding:5px 6px;cursor:pointer;border-radius:4px',
        onmouseover: e => { e.currentTarget.style.background = '#eef5ef'; }, onmouseout: e => { e.currentTarget.style.background = 'none'; },
        onclick: () => { box.remove(); open({ id: i.id, kind: k, title: i.title || i.id }); } }, i.title || i.id)));
    });
    if (!any) box.appendChild(el('div', { style: 'color:#666' }, 'No homework, quizzes or exams found.'));
  }
  let scanT = 0;
  function scanSoon() { clearTimeout(scanT); scanT = setTimeout(scanPage, 60); }
  function boot() {
    new MutationObserver(muts => { if (G.open) return; if (muts.some(m => m.addedNodes.length)) scanSoon(); }).observe(document.body, { childList: true, subtree: true });
    scanSoon();
  }
  if (document.body) boot(); else document.addEventListener('DOMContentLoaded', boot);

  window.EGGrader = { open, close, cls: CLS, version: 1, _G: G, _TQ: TQ };
})();
