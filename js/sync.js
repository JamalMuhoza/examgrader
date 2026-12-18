/* Exam Tool - saving exams to the instructor's Google Drive (Exam Tool/Exams on the server's Drive), save status, and merging a Drive copy.
 * Local saving (IndexedDB) always happens first. The Drive copy is pushed in the background about 8 s after the last change, at once on
 * Save / approve / when the page is left, never blocks the screen, and on failure the exam stays safe on this device.
 * Scan images go to Drive separately (Exam Tool/Scans/<exam id>/<scan id>.jpg), so any device that opens the exam shows the scanned pages. */
'use strict';

const Sync = (() => {
  const DEBOUNCE = 8000, RETRY = 60000, LIST_TTL = 30000;
  const KV = 'drivesync';                       // { examId: { stamp, at } } = what was last pushed or pulled
  let host = null;
  const st = {
    dev: 0,                                      // time of the last save on this device
    drive: { state: 'idle', at: 0, msg: '' },    // idle | saving | ok | fail | off
    dirty: new Set(), chain: new Map(), quiet: 0, timer: 0, retry: 0,
    list: null, listAt: 0, listError: '', gradebook: '', sync: null
  };

  const pad = n => String(n).padStart(2, '0');
  const hhmm = t => { const d = new Date(t || Date.now()); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const $ = id => document.getElementById(id);

  function render() {
    const bar = $('saveBar'); if (!bar) return;
    const open = !!(host && host.exam());
    bar.classList.toggle('hidden', !open);
    if (!open) return;
    $('saveDev').textContent = st.dev ? 'Saved on this device ' + hhmm(st.dev) : 'Saved on this device';
    const d = st.drive, el = $('saveDrive');
    el.classList.toggle('bad', d.state === 'fail');
    if (!host.cloudOk()) el.textContent = 'Google Drive not set up';
    else if (d.state === 'saving') el.textContent = 'Saving to Google Drive...';
    else if (d.state === 'ok') el.textContent = 'Saved to Google Drive ' + hhmm(d.at);
    else if (d.state === 'fail') el.textContent = 'Drive save failed: ' + d.msg + ' (saved on this device)';
    else el.textContent = st.dirty.size ? 'Waiting to save to Google Drive' : 'Not yet saved to Google Drive';
  }
  function devSaved(t) { st.dev = t || Date.now(); render(); }
  function setDrive(state, msg, at) { st.drive = { state, msg: msg || '', at: at || Date.now() }; render(); }

  async function syncState() { if (!st.sync) st.sync = (await DB.getKV(KV, {})) || {}; return st.sync; }
  async function remember(id, stamp, at) { const s = await syncState(); s[id] = { stamp, at: at || Date.now() }; await DB.setKV(KV, s); }
  async function pushedInfo(id) { return (await syncState())[id] || null; }

  function stampOf(exam, students) {
    let s = Number(exam && exam.updated) || 0;
    (students || []).forEach(x => { if (Number(x.updated) > s) s = Number(x.updated); });
    return s;
  }

  // ---------- push ----------
  function markDirty(id) {
    if (st.quiet || !id) return;
    st.dirty.add(id);
    clearTimeout(st.timer);
    st.timer = setTimeout(() => flush(), DEBOUNCE);
    if (host && host.exam() && host.exam().id === id && st.drive.state !== 'saving') render();
  }
  async function payload(id) {
    const exam = await DB.get('exams', id);
    if (!exam) return null;
    const { layout, ...def } = exam;               // the page layout is recomputed from the exam on any device
    const students = await DB.byExam('students', id);
    const scans = await DB.scanMetas(id);
    return { exam: def, students, scans, stamp: stampOf(exam, students) };
  }
  // push one exam now. opts.force: even when nothing changed. opts.keepalive: the page is being left.
  function pushNow(id, opts) {
    opts = opts || {};
    const prev = st.chain.get(id) || Promise.resolve();
    const run = prev.catch(() => { }).then(() => doPush(id, opts));
    st.chain.set(id, run);
    return run;
  }
  async function doPush(id, opts) {
    if (!host.cloudOk()) { if (!host.exam() || host.exam().id === id) setDrive('off', ''); return { ok: false, skipped: true }; }
    if (!st.dirty.has(id) && !opts.force) return { ok: true, skipped: true };
    st.dirty.delete(id);
    const cur = host.exam() && host.exam().id === id;
    if (cur) setDrive('saving');
    try {
      const p = await payload(id);
      if (!p) return { ok: false, skipped: true };
      const r = await Export.cloudPost(host.settings().cloudUrl, host.settings().cloudToken, { action: 'saveExam', exam: p.exam, students: p.students, scans: p.scans }, opts);
      await remember(id, p.stamp);
      if (st.list) {
        const e = st.list.find(x => x.id === id), row = { id, fileId: r.fileId, title: p.exam.title || '', course: p.exam.course || '', date: p.exam.date || '', version: p.exam.version || '', updated: r.updated || p.stamp, examUpdated: p.exam.updated || 0, size: r.size, url: r.url };
        if (e) Object.assign(e, row); else st.list.unshift(row);
      }
      if (host.exam() && host.exam().id === id) setDrive('ok', '', Date.now());
      host.changed && host.changed('pushed', id);
      pushImages(id);   // the scanned page images follow (only the ones Drive does not have yet)
      if (p.exam.uid) regQueue(id);   // the shared registry copy follows the Drive copy (sent only when the definition or key changed)
      return { ok: true, result: r };
    } catch (err) {
      st.dirty.add(id);
      if (host.exam() && host.exam().id === id) setDrive('fail', err.message || String(err));
      clearTimeout(st.retry); st.retry = setTimeout(() => flush(), RETRY);
      return { ok: false, error: err.message || String(err) };
    }
  }
  function flush(keepalive) {
    clearTimeout(st.timer);
    return Promise.all([...st.dirty].map(id => pushNow(id, { keepalive: !!keepalive })));
  }

  // ---------- list ----------
  async function list(force) {
    if (!host.cloudOk()) { st.list = null; return null; }
    if (!force && st.list && Date.now() - st.listAt < LIST_TTL) return st.list;
    try {
      const r = await Export.cloudPost(host.settings().cloudUrl, host.settings().cloudToken, { action: 'listExams' });
      st.list = r.exams || []; st.gradebook = r.gradebook || ''; st.listAt = Date.now(); st.listError = '';
    } catch (err) { st.listError = err.message || String(err); }
    return st.list;
  }
  const entry = id => (st.list || []).find(x => x.id === id) || null;

  // ---------- pull / merge ----------
  // Download a saved exam and merge it into this device. A new exam is copied as it is (scan records without images).
  // An exam that exists here: the newer exam definition wins; each student record is taken from whichever side is newer, records only
  // here are kept, records only in Drive are added. Nothing newer on this device is dropped.
  async function pull(id) {
    const r = await Export.cloudPost(host.settings().cloudUrl, host.settings().cloudToken, { action: 'loadExam', id });
    const rem = r.exam;
    if (!rem || !rem.id) throw new Error('The saved exam has no id');
    const out = { id: rem.id, created: false, added: 0, updated: 0, kept: 0, localOnly: 0, defFromDrive: false };
    st.quiet++;
    try {
      const local = await DB.get('exams', rem.id);
      let exam = rem, keepLocalDef = false;
      if (local) {
        keepLocalDef = (Number(rem.updated) || 0) <= (Number(local.updated) || 0) || !!r.examImagesRemoved;
        exam = keepLocalDef ? local : { ...rem };
        out.defFromDrive = !keepLocalDef;
        if (!keepLocalDef && !exam.uid && local.uid) exam.uid = local.uid;   // the registry id stays the same once made
        if (!keepLocalDef && exam.cls === undefined && local.cls) exam.cls = local.cls;
      } else out.created = true;
      const ls = local ? await DB.byExam('students', rem.id) : [];
      const lmap = new Map(ls.map(s => [s.id, s]));
      const rids = new Set((r.students || []).map(s => s.id));
      const put = [], taken = new Set();
      (r.students || []).forEach(rs => {
        const l = lmap.get(rs.id);
        if (!l) { put.push(rs); taken.add(rs.id); out.added++; }
        else if ((Number(rs.updated) || 0) > (Number(l.updated) || 0)) { put.push(rs); taken.add(rs.id); out.updated++; }
        else out.kept++;
      });
      out.localOnly = ls.filter(s => !rids.has(s.id)).length;
      const lscans = local ? await DB.byExam('scans', rem.id) : [];
      const smap = new Map(lscans.map(s => [s.id, s]));
      const sput = [];
      (r.scans || []).forEach(rs => {
        const l = smap.get(rs.id);
        if (!l) { if (!rs.studentId || taken.has(rs.studentId) || !lmap.has(rs.studentId)) sput.push({ ...rs, noImage: true }); }
        else if (rs.studentId && taken.has(rs.studentId)) sput.push({ ...rs, blob: l.blob, thumb: l.thumb, nameCrop: l.nameCrop, noImage: l.blob ? undefined : true });
      });
      if (put.length) await DB.putMany('students', put, true);
      if (sput.length) await DB.putMany('scans', sput, true);
      if (!local || !keepLocalDef) {
        if (local && local.layout && out.defFromDrive === false) exam.layout = local.layout;
        else delete exam.layout;                    // recomputed when the exam is opened
        await DB.put('exams', exam);
      }
      const merged = await DB.byExam('students', rem.id);
      const stamp = stampOf(exam, merged);
      if (out.kept || out.localOnly || (local && keepLocalDef && (Number(local.updated) || 0) > (Number(rem.updated) || 0))) { await remember(rem.id, Number(r.updated) || 0); st.dirty.add(rem.id); markDirty(rem.id); }
      else await remember(rem.id, stamp);
    } finally { st.quiet--; }
    pullImages(rem.id);   // scanned pages this device lacks come from Drive in the background
    out.pending = st.dirty.has(rem.id);
    return out;
  }

  // newer in Drive than what this device last pushed or pulled
  function driveNewer(id, localExam, info) {
    const d = entry(id); if (!d) return false;
    const base = info ? Number(info.stamp) || 0 : 0;
    return (Number(d.updated) || 0) > Math.max(base, 0) + 1000 && (!localExam || (Number(d.updated) || 0) > (Number(localExam.updated) || 0));
  }

  // after sign-in: learn what is in Drive, queue every exam on this device that Drive does not have in its latest state
  async function start() {
    if (!host.cloudOk()) { render(); return; }
    await list(true);
    if (!st.list) { render(); return; }   // Drive could not be read now: queue nothing
    const sy = await syncState(), exams = await DB.all('exams'), studs = await DB.all('students');
    const by = new Map();
    studs.forEach(s => { by.set(s.examId, Math.max(by.get(s.examId) || 0, Number(s.updated) || 0)); });
    for (const e of exams) {
      const stamp = Math.max(Number(e.updated) || 0, by.get(e.id) || 0);
      const d = entry(e.id), info = sy[e.id];
      // push when Drive lacks this exam, or this device changed it after the last push (or, with no record of a push, after Drive's copy)
      if (!d || (info ? stamp > Number(info.stamp) : stamp > Number(d.updated))) st.dirty.add(e.id);
    }
    if (st.dirty.size) { clearTimeout(st.timer); st.timer = setTimeout(() => flush(), 3000); }
    (async () => { for (const e of exams) await pushImages(e.id); })();   // images scanned on this device before they were kept in Drive
    const cur = host.exam();
    if (cur) { const i = sy[cur.id]; if (i && !st.dirty.has(cur.id)) st.drive = { state: 'ok', at: i.at, msg: '' }; }
    render();
    host.changed && host.changed('listed');
  }
  function showFor(exam) {
    if (!exam) { render(); return; }
    pullImages(exam.id).then(() => pushImages(exam.id));
    syncState().then(sy => {
      const i = sy[exam.id];
      st.drive = i && !st.dirty.has(exam.id) ? { state: 'ok', at: i.at, msg: '' } : { state: 'idle', at: 0, msg: '' };
      render();
    });
  }

  // run fn without queuing a Drive save for what it writes (derived data such as a recomputed page layout)
  async function quietly(fn) { st.quiet++; try { return await fn(); } finally { st.quiet--; } }

  // ---------- scanned page images in Drive (Exam Tool/Scans/<exam id>/<scan id>.jpg) ----------
  // Every device uploads the pages it scanned and downloads the pages it lacks, so an exam opened anywhere shows its scans.
  const IMG_KV = 'scanup', IMG_BATCH = 3 * 1024 * 1024, IMG_GET = 10;
  const img = { up: null, push: new Map(), pull: new Map() };
  async function upMap() { if (!img.up) img.up = (await DB.getKV(IMG_KV, {})) || {}; return img.up; }
  const b64of = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
  function blobOf(b64) { const bin = atob(b64), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type: 'image/jpeg' }); }
  async function thumbOfBlob(blob) {
    const bm = await createImageBitmap(blob), c = document.createElement('canvas');
    c.width = 150; c.height = Math.max(1, Math.round(150 * bm.height / bm.width));
    c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height); if (bm.close) bm.close();
    return c.toDataURL('image/jpeg', 0.7);
  }
  function pushImages(examId) {
    if (!host || !host.cloudOk() || !examId) return Promise.resolve();
    if (img.push.has(examId)) return img.push.get(examId);
    const run = (async () => {
      const up = await upMap(), done = up[examId] = up[examId] || {};
      const todo = (await DB.byExam('scans', examId)).filter(s => s.blob && !done[s.id]);
      let batch = [], size = 0;
      const send = async () => {
        if (!batch.length) return;
        await post({ action: 'scanPut', examId, items: batch });
        batch.forEach(b => { done[b.id] = 1; }); batch = []; size = 0;
        await DB.setKV(IMG_KV, up);
      };
      for (const s of todo) {
        const b64 = await b64of(s.blob);
        if (size && size + b64.length > IMG_BATCH) await send();
        batch.push({ id: s.id, b64 }); size += b64.length;
      }
      await send();
    })().catch(err => console.warn('scan images to Drive:', err.message || err)).finally(() => img.push.delete(examId));
    img.push.set(examId, run);
    return run;
  }
  function pullImages(examId) {
    if (!host || !host.cloudOk() || !examId) return Promise.resolve(0);
    if (img.pull.has(examId)) return img.pull.get(examId);
    const run = (async () => {
      const need = (await DB.byExam('scans', examId)).filter(s => !s.blob);
      if (!need.length) return 0;
      let got = 0;
      for (let i = 0; i < need.length; i += IMG_GET) {
        const part = need.slice(i, i + IMG_GET);
        const r = await post({ action: 'scanGet', examId, ids: part.map(s => s.id) });
        const put = [];
        for (const it of (r.items || [])) {
          const s = part.find(x => x.id === it.id);
          if (!s || !it.b64) continue;
          s.blob = blobOf(it.b64); s.thumb = await thumbOfBlob(s.blob); delete s.noImage;
          put.push(s);
        }
        if (put.length) {
          await DB.putMany('scans', put, true);
          const up = await upMap(); up[examId] = up[examId] || {}; put.forEach(s => { up[examId][s.id] = 1; }); await DB.setKV(IMG_KV, up);
          got += put.length;
          host.changed && host.changed('images', examId, put);
        }
      }
      return got;
    })().catch(err => { console.warn('scan images from Drive:', err.message || err); return 0; }).finally(() => img.pull.delete(examId));
    img.pull.set(examId, run);
    return run;
  }

  // ---------- shared registry, class rosters and class results (Exam Tool/Shared on the server's Drive) ----------
  // Every exam version has a permanent uid ('A' + 9 of 0-9 A-Z). Its definition and key go to the shared registry when they change,
  // so a class site (and this page on another device) can find the exam from a scanned page code (hash8 + hash16).
  const REG_TTL = 5 * 60 * 1000, REG_DEBOUNCE = 4000;
  const UIDCH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const reg = { sigs: null, dirty: new Set(), timer: 0, index: null, indexAt: 0, indexP: null, rosters: null, rostersAt: 0, rostersP: null };
  function newUid() {
    const a = new Uint8Array(9); (window.crypto || window.msCrypto).getRandomValues(a);
    return 'A' + Array.from(a, b => UIDCH[b % 36]).join('');
  }
  // gives the exam its uid once (never changed afterwards); true when one was added
  function ensureUid(exam) { if (!exam || /^A[0-9A-Z]{9}$/.test(String(exam.uid || ''))) return false; exam.uid = newUid(); return true; }
  const post = payload => Export.cloudPost(host.settings().cloudUrl, host.settings().cloudToken, payload);
  // the exam definition as it goes to the registry: questions, keys, rubrics, guide, rules, instructions (no layout, roster, scans or local state)
  const REG_DROP = ['layout', 'layoutSig', 'printedSig', 'keyHold', 'roster', 'curve', 'acceptHashes', 'acceptHashes16', 'fromRegistry', 'created', 'updated'];
  function regExam(exam) {
    const d = JSON.parse(JSON.stringify(exam));
    REG_DROP.forEach(k => delete d[k]);
    if (d.keyScan) {   // the written-answer key pictures travel as keyBoxes
      d.keyScan.sa = {};
      Object.values(d.keyScan.mc || {}).forEach(r => { if (r) delete r.crop; });
    }
    return d;
  }
  function keyBoxesOf(exam) {
    const out = {}, sa = (exam.keyScan && exam.keyScan.sa) || {};
    Object.keys(sa).forEach(q => { const v = sa[q]; if (typeof v === 'string' && v) out[q] = v.replace(/^data:[^,]*,/, ''); });
    return out;
  }
  async function regSigs() { if (!reg.sigs) reg.sigs = (await DB.getKV('regsig', {})) || {}; return reg.sigs; }
  // queue a registry update for an exam (sent a few seconds later, and only when its definition or key changed)
  function regQueue(id) {
    if (!id) return;
    reg.dirty.add(id);
    clearTimeout(reg.timer);
    reg.timer = setTimeout(() => regFlush().catch(() => { }), REG_DEBOUNCE);
  }
  async function regFlush() {
    clearTimeout(reg.timer);
    if (!host || !host.cloudOk()) return;
    const ids = [...reg.dirty]; reg.dirty.clear();
    for (const id of ids) {
      try { await regPushNow(id); } catch (err) { reg.dirty.add(id); clearTimeout(reg.timer); reg.timer = setTimeout(() => regFlush().catch(() => { }), RETRY); }
    }
  }
  const sigOf = (def, keyBoxes) => U.fnv(JSON.stringify([def, keyBoxes])) + ':' + JSON.stringify(def).length;
  // an exam copied from the registry: remember its signature so it is not sent straight back
  async function regAdopt(exam) {
    if (!exam || !exam.uid) return;
    const sigs = await regSigs(); sigs[exam.uid] = sigOf(regExam(exam), keyBoxesOf(exam)); await DB.setKV('regsig', sigs);
  }
  async function regPushNow(id, force) {
    const exam = await DB.get('exams', id);
    if (!exam || !exam.uid || exam.keyHold) return { ok: true, skipped: true };   // a key waiting for confirmation is not shared yet
    const def = regExam(exam), keyBoxes = keyBoxesOf(exam);
    const sig = sigOf(def, keyBoxes);
    const sigs = await regSigs();
    if (!force && sigs[exam.uid] === sig) return { ok: true, skipped: true };
    const kind = Layout.kindOf ? Layout.kindOf(exam) : (exam.kind || 'exam');
    const key = exam.id + '|' + (exam.version || '');
    const entry = {
      uid: exam.uid, cls: exam.cls || '', kind, title: exam.title || '', version: exam.version || '', hash8: U.hash8(key), hash16: U.hash16(key),
      pageCount: exam.layout ? exam.layout.pageCount : null,
      source: exam.fromRegistry && exam.fromRegistry.source === 'class' ? 'class' : 'examtool', classItemId: (exam.fromRegistry && exam.fromRegistry.classItemId) || '', examId: exam.id, updated: new Date().toISOString()
    };
    def.updated = exam.updated || Date.now();
    const r = await post({ action: 'regPut', entry, exam: def, keyBoxes });
    sigs[exam.uid] = sig; await DB.setKV('regsig', sigs);
    if (reg.index) { const row = Object.assign({}, entry, r.entry || {}); const k = reg.index.findIndex(x => x.uid === row.uid); if (k >= 0) reg.index[k] = row; else reg.index.unshift(row); }
    return { ok: true, result: r };
  }
  // registry index (entries without the exam definitions): kept in memory, read again at most every 5 minutes, stored on this device for offline use
  async function regIndex(force) {
    if (!force && reg.index && Date.now() - reg.indexAt < REG_TTL) return reg.index;
    if (!reg.index) { const c = await DB.getKV('regindex', null); if (c && Array.isArray(c.entries)) { reg.index = c.entries; reg.indexAt = Math.min(Number(c.at) || 0, Date.now() - REG_TTL + 1); } }
    if (!force && reg.index && Date.now() - reg.indexAt < REG_TTL) return reg.index;
    if (!host || !host.cloudOk()) return reg.index || [];
    if (!reg.indexP) reg.indexP = (async () => {
      try {
        const r = await post({ action: 'regIndex' });
        reg.index = Array.isArray(r.entries) ? r.entries : []; reg.indexAt = Date.now();
        await DB.setKV('regindex', { at: reg.indexAt, entries: reg.index });
      } catch (err) { console.warn('registry index', err); if (reg.index) reg.indexAt = Date.now() - REG_TTL + 60000; }   // offline: the stored copy, tried again in a minute
      finally { reg.indexP = null; }
      return reg.index || [];
    })();
    return reg.indexP;
  }
  async function regGet(uid) {
    const r = await post({ action: 'regGet', uid });
    if (!r.entry || !r.entry.exam) throw new Error('The shared registry has no exam ' + uid);
    return r.entry;
  }
  // class rosters { cls: { cls, updated, students: [{ sid, name, email }] } }: read at most every 5 minutes, stored on this device
  async function rosters(force) {
    if (!force && reg.rosters && Date.now() - reg.rostersAt < REG_TTL) return reg.rosters;
    if (!reg.rosters) { const c = await DB.getKV('rosters', null); if (c && c.rosters) { reg.rosters = c.rosters; reg.rostersAt = Math.min(Number(c.at) || 0, Date.now() - REG_TTL + 1); } }
    if (!force && reg.rosters && Date.now() - reg.rostersAt < REG_TTL) return reg.rosters;
    if (!host || !host.cloudOk()) return reg.rosters || {};
    if (!reg.rostersP) reg.rostersP = (async () => {
      try {
        const r = await post({ action: 'rostersAll' });
        reg.rosters = r.rosters && typeof r.rosters === 'object' ? r.rosters : {}; reg.rostersAt = Date.now();
        await DB.setKV('rosters', { at: reg.rostersAt, rosters: reg.rosters });
      } catch (err) { console.warn('rosters', err); if (reg.rosters) reg.rostersAt = Date.now() - REG_TTL + 60000; }
      finally { reg.rostersP = null; }
      return reg.rosters || {};
    })();
    return reg.rostersP;
  }
  const rostersNow = () => reg.rosters || {};

  function init(h) {
    host = h;
    DB.onWrite((store, id) => { devSaved(); markDirty(id); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(true); });
    window.addEventListener('pagehide', () => { flush(true); });
    render();
  }

  return {
    init, render, devSaved, setDrive, pushNow, flush, list, entry, pull, start, showFor, quietly, pushedInfo, driveNewer, markDirty, stampOf, state: st, hhmm,
    newUid, ensureUid, pushImages, pullImages, regAdopt, regQueue, regFlush, regPushNow, regIndex, regGet, rosters, rostersNow, post, regState: reg
  };
})();
