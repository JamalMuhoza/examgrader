/* Exam Tool - IndexedDB storage */
'use strict';

const DB = (() => {
  const NAME = 'examgrader';
  const VERSION = 1;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('exams')) db.createObjectStore('exams', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('scans')) {
          const s = db.createObjectStore('scans', { keyPath: 'id' });
          s.createIndex('examId', 'examId');
        }
        if (!db.objectStoreNames.contains('students')) {
          const s = db.createObjectStore('students', { keyPath: 'id' });
          s.createIndex('examId', 'examId');
        }
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'k' });
      };
      req.onsuccess = () => {
        const db = req.result;
        // the browser can remove this database while the page is open (storage cleanup): forget the dead connection and tell the app
        const lost = () => { dbp = null; try { window.dispatchEvent(new Event('eg-db-lost')); } catch (e) { } };
        db.onclose = lost;
        db.onversionchange = () => { try { db.close(); } catch (e) { } lost(); };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }

  async function tx(store, mode, fn, retry = true) {
    const db = await open();
    let t;
    try { t = db.transaction(store, mode); }
    catch (e) { if (retry && e && e.name === 'InvalidStateError') { dbp = null; return tx(store, mode, fn, false); } throw e; }
    return new Promise((resolve, reject) => {
      const s = t.objectStore(store);
      let out;
      Promise.resolve(fn(s)).then(v => { out = v; });
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  function reqP(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }

  // change notifications for the Google Drive sync: fn(store, examId) after every write to exams, students or scans
  const listeners = [];
  function onWrite(fn) { listeners.push(fn); }
  function notify(store, objs) {
    if (store !== 'exams' && store !== 'students' && store !== 'scans') return;
    const ids = new Set(objs.map(o => (store === 'exams' ? o.id : o.examId)).filter(Boolean));
    ids.forEach(id => listeners.forEach(fn => { try { fn(store, id); } catch (e) { /* a listener must never break saving */ } }));
  }
  const put = async (store, obj) => {
    if (store === 'students') obj.updated = Date.now();   // per-student stamp: lets the Drive merge keep the newer record
    const r = await tx(store, 'readwrite', s => reqP(s.put(obj)));
    notify(store, [obj]);
    return r;
  };
  const get = (store, key) => tx(store, 'readonly', s => reqP(s.get(key)));
  const del = (store, key) => tx(store, 'readwrite', s => reqP(s.delete(key)));
  const all = (store) => tx(store, 'readonly', s => reqP(s.getAll()));
  const countBy = (store, examId) => tx(store, 'readonly', s => reqP(s.index('examId').count(examId)));
  const byExam = (store, examId) => tx(store, 'readonly', s => reqP(s.index('examId').getAll(examId)));

  // keep = true: write the records exactly as given (no student stamp, no change notification): used when a copy from Google Drive is merged in
  async function putMany(store, arr, keep) {
    if (store === 'students' && !keep) { const now = Date.now(); arr.forEach(o => { o.updated = now; }); }
    const r = await tx(store, 'readwrite', s => Promise.all(arr.map(o => reqP(s.put(o)))));
    if (!keep) notify(store, arr);
    return r;
  }
  // scan records of one exam without the images (blob, thumbnail, name crop): for gradebooks and the Drive copy
  async function scanMetas(examId) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const out = [], req = db.transaction('scans', 'readonly').objectStore('scans').index('examId').openCursor(IDBKeyRange.only(examId));
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return resolve(out);
        const { blob, thumb, nameCrop, ...meta } = c.value;
        out.push(meta); c.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }
  async function deleteExam(examId) {
    const scans = await byExam('scans', examId);
    const studs = await byExam('students', examId);
    await tx('scans', 'readwrite', s => Promise.all(scans.map(o => reqP(s.delete(o.id)))));
    await tx('students', 'readwrite', s => Promise.all(studs.map(o => reqP(s.delete(o.id)))));
    await del('exams', examId);
  }
  async function getKV(k, dflt) { const r = await get('kv', k); return r ? r.v : dflt; }
  async function setKV(k, v) { return put('kv', { k, v }); }

  async function estimate() {
    if (navigator.storage && navigator.storage.estimate) return navigator.storage.estimate();
    return null;
  }

  return { open, put, get, del, all, byExam, putMany, deleteExam, getKV, setKV, estimate, onWrite, scanMetas, countBy };
})();
