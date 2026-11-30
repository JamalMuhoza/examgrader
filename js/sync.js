/* Exam Tool - saving exams to the instructor's Google Drive (Exam Tool/Exams on the server's Drive), save status, and merging a Drive copy.
 * Local saving (IndexedDB) always happens first. The Drive copy is pushed in the background about 8 s after the last change, at once on
 * Save / approve / when the page is left, never blocks the screen, and on failure the exam stays safe on this device.
 * Scan images never go to Drive (only scan records without images); marked PDFs go to Drive at approval as before. */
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
    const cur = host.exam();
    if (cur) { const i = sy[cur.id]; if (i && !st.dirty.has(cur.id)) st.drive = { state: 'ok', at: i.at, msg: '' }; }
    render();
    host.changed && host.changed('listed');
  }
  function showFor(exam) {
    if (!exam) { render(); return; }
    syncState().then(sy => {
      const i = sy[exam.id];
      st.drive = i && !st.dirty.has(exam.id) ? { state: 'ok', at: i.at, msg: '' } : { state: 'idle', at: 0, msg: '' };
      render();
    });
  }

  // run fn without queuing a Drive save for what it writes (derived data such as a recomputed page layout)
  async function quietly(fn) { st.quiet++; try { return await fn(); } finally { st.quiet--; } }

  function init(h) {
    host = h;
    DB.onWrite((store, id) => { devSaved(); markDirty(id); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(true); });
    window.addEventListener('pagehide', () => { flush(true); });
    render();
  }

  return { init, render, devSaved, setDrive, pushNow, flush, list, entry, pull, start, showFor, quietly, pushedInfo, driveNewer, markDirty, stampOf, state: st, hhmm };
})();
