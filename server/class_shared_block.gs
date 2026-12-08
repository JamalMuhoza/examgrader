/* ======================= SHARED GRADER BLOCK (Dec 2026) =======================
   Paste this whole block at the end of Code.gs of a class server and set SHARED_CLS for that server:
     iob server: 'iob'   Biochemistry I: 'bio1'   Introduction to Chemistry: 'introchem'   Biochemistry II: 'biochem2'
   Two hook lines in doPost call it (see HOOKS.md). Nothing here changes existing data:
   - rosters/<cls>.json in "Exam Tool/Shared" is rewritten when the Roster tab changed (checked on teacher boot) and on sharedSync
   - every quiz / homework with an Exam Tool worksheet is registered in registry/ when it is changed (settings, wsput) and on sharedSync
   - teacher actions: sharedSync, regIndex, regGet, egSubmissions, egPut, importResults (importResults also runs on teacher boot, at most every 2 minutes)
   - an Exam Tool exam that is not yet a class item gets one class exam item (made like 'newitem' makes one, closed, no chapters),
     linked by the script property SHEG_<uid>; its scores are Quizzes rows, so it is a gradebook column like every other exam
   Grades are written through the same functions the teacher's own buttons use (wsSubmit_ 'paper', wsTeacher_ 'wsapprove', 'graded' / setGrade_,
   and for exams the Quizzes row the exam itself writes). */
var SHARED_CLS = 'iob';
var SHARED_CLASSES = ['iob', 'bio1', 'introchem', 'biochem2'];
var SHARED_ROOT = 'Exam Tool', SHARED_OLD_ROOT = 'Exam Grader', SHARED_NAME = 'Shared';
var SHARED_UID_RE = /^A[0-9A-Z]{9}$/;
var SHARED_BOOT_GAP = 120;            /* seconds between automatic roster checks / imports on teacher boot */
var SHARED_SUBS_BUDGET = 40000000;    /* base64 characters of PDFs/pictures in one egSubmissions answer */
var SHARED_AFTER = null;              /* item id to register after the current request (settings, wsput) */

/* ---------- Drive folder "Exam Tool/Shared" (id cached in the script property SHARED_ID) ---------- */
function sharedSub_(parent, name){ var it = parent.getFoldersByName(name), best = null;
  while (it.hasNext()){ var f = it.next(); if (f.isTrashed && f.isTrashed()) continue; if (!best || (f.getDateCreated && f.getDateCreated() < best.getDateCreated())) best = f; }
  return best || parent.createFolder(name); }
function sharedDir_(){
  var p = props_(), id = p.getProperty('SHARED_ID');
  if (id){ try { var f = DriveApp.getFolderById(id); if (!(f.isTrashed && f.isTrashed())) return f; } catch (x) {} }
  var best = null, roots = DriveApp.getFoldersByName(SHARED_ROOT), first = null;
  while (roots.hasNext()){ var r = roots.next(); if (r.isTrashed && r.isTrashed()) continue; if (!first) first = r;
    var it = r.getFoldersByName(SHARED_NAME); while (it.hasNext()){ var s = it.next(); if (s.isTrashed && s.isTrashed()) continue; if (!best || (s.getDateCreated && s.getDateCreated() < best.getDateCreated())) best = s; } }
  if (!best){
    if (!first){ var old = DriveApp.getFoldersByName(SHARED_OLD_ROOT); if (old.hasNext()){ first = old.next(); first.setName(SHARED_ROOT); } else first = DriveApp.createFolder(SHARED_ROOT); }
    best = first.createFolder(SHARED_NAME);
  }
  p.setProperty('SHARED_ID', best.getId()); _PROPS = null; return best;
}
function sharedPath_(names){ var f = sharedDir_(); names.forEach(function(n){ f = sharedSub_(f, n); }); return f; }
function sharedRead_(dir, name){ var it = dir.getFilesByName(name), best = null;
  while (it.hasNext()){ var f = it.next(); if (f.isTrashed && f.isTrashed()) continue; if (!best || f.getLastUpdated() > best.getLastUpdated()) best = f; }
  if (!best) return null; var data = null; try { data = JSON.parse(best.getBlob().getDataAsString('UTF-8')); } catch (x) {} return {file:best, data:data}; }
function sharedWrite_(dir, name, obj){ var t = typeof obj === 'string' ? obj : JSON.stringify(obj), old = sharedRead_(dir, name);
  if (old){ old.file.setContent(t); return old.file; } return dir.createFile(name, t, 'application/json'); }
function sharedOut_(o){ try { return JSON.parse(o.getContent()); } catch (x) { return {ok:false, error:'No answer'}; } }

/* ---------- page-code hashes (same as U.hash8 / U.hash16 in the Exam Tool's js/util.js) ---------- */
function sharedFnv_(s){ var h = 0x811c9dc5; for (var i = 0; i < s.length; i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; }
function sharedHash8_(s){ var h = sharedFnv_(s); return ((h >>> 24) ^ (h >>> 16) ^ (h >>> 8) ^ h) & 255; }
function sharedHash16_(s){ var b = [];
  for (var i = 0; i < s.length; i++){ var c = s.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length){ var d = s.charCodeAt(i + 1); if (d >= 0xdc00 && d < 0xe000){ c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; } }
    if (c < 0x80) b.push(c); else if (c < 0x800) b.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) b.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else b.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
  var h = 0x811c9dc5; for (var j = 0; j < b.length; j++){ h ^= b[j]; h = Math.imul(h, 0x01000193) >>> 0; }
  return ((h >>> 16) ^ (h & 0xffff)) >>> 0; }
function sharedUid_(){ var abc = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', s = 'A'; for (var i = 0; i < 9; i++) s += abc.charAt(Math.floor(Math.random() * 36)); return s; }

/* ---------- roster: rosters/<cls>.json ---------- */
function sharedSid_(v){ var s = String(v == null ? '' : v).trim(), n = typeof IDDIGITS !== 'undefined' ? IDDIGITS : 6; if (/^\d+$/.test(s) && s.length < n) s = ('000000000000' + s).slice(-n); return s; }
function sharedRosterList_(){ var out = [];
  rows_('Roster').forEach(function(r){ var e = String(r[0]).trim().toLowerCase(); if (!e || String(r[3]).toLowerCase() === 'admin') return; out.push({sid:sharedSid_(r[1]), name:String(r[2]), email:e}); });
  return out; }
/* writes the roster file when the class list changed since the last write (force: always) */
function sharedWriteRoster_(force){
  var list = sharedRosterList_(), h = sha_(JSON.stringify(list));
  if (!force && allProps_().SHARED_ROSTER_H === h) return false;
  sharedWrite_(sharedPath_(['rosters']), SHARED_CLS + '.json', {cls:SHARED_CLS, updated:new Date().toISOString(), students:list});
  setProp_('SHARED_ROSTER_H', h); return true;
}

/* the Roster tab is edited by hand in the Sheet, so there is no server action to hook: the file is checked on teacher boot and on sharedSync.
   Optional: run this from a time-driven trigger (e.g. hourly) to keep rosters/<cls>.json current without opening the teacher page. */
function sharedRosterTick(){ _SS = null; _ROWS = {}; _PROPS = null; var lk = LockService.getScriptLock(); lk.waitLock(20000);
  try { return sharedWriteRoster_(false); } finally { try { lk.releaseLock(); } catch (x) {} } }

/* ---------- registry: one entry per worksheet version; SHUID_<item id> = {"<def id>|<version>": {uid, h}} ---------- */
function sharedMap_(id){ try { return JSON.parse(allProps_()['SHUID_' + id] || '{}'); } catch (x) { return {}; } }
function sharedUidMap_(){ var P = allProps_(), out = {};
  Object.keys(P).forEach(function(k){ if (k.indexOf('SHUID_') !== 0) return; var m = {}; try { m = JSON.parse(P[k]); } catch (x) {} Object.keys(m).forEach(function(v){ if (m[v] && m[v].uid) out[m[v].uid] = k.slice(6); }); });
  return out; }
function sharedShard_(){ return 'index_' + SHARED_CLS + '.json'; }
function sharedIndexPut_(dir, entry){ var r = sharedRead_(dir, sharedShard_()), list = r && Array.isArray(r.data) ? r.data : [];
  list = list.filter(function(e){ return e && e.uid !== entry.uid; }); list.push(entry); sharedWrite_(dir, sharedShard_(), list); }
/* an Exam Tool entry (not a class one) for the same printed exam: the class item is linked to it instead of making a second uid */
function sharedFindExamTool_(dir, examId, ver){ var r = sharedRead_(dir, 'index.json'), hit = null;
  (r && Array.isArray(r.data) ? r.data : []).forEach(function(e){ if (e && e.examId === examId && String(e.version || '') === ver && e.source !== 'class' && (!hit || String(e.updated) > String(hit.updated))) hit = e; });
  return hit; }
function sharedKind_(it){ return it.kind === 'hw' ? 'homework' : it.kind === 'quiz' ? 'quiz' : 'exam'; }
/* the item's worksheet as {def (without keyBoxes), keyBoxes}, or null when the item has no Exam Tool worksheet */
function sharedDef_(it){ if (!it || !wsHas_(it)) return null; var d = wsDef_(it);
  if (!d || !d.id || !Array.isArray(d.mc) || !Array.isArray(d.sa)) return null;
  var ex = JSON.parse(JSON.stringify(d)), kb = ex.keyBoxes && typeof ex.keyBoxes === 'object' ? ex.keyBoxes : {}; delete ex.keyBoxes;
  return {def:ex, keyBoxes:kb}; }
/* the caller holds the script lock. Returns {id, uid, changed, linked} or null (no worksheet) */
function sharedRegisterItem_(id, force){
  var it = item_(String(id)), D = sharedDef_(it); if (!D) return null;
  var d = D.def, ver = String(d.version || ''), vk = String(d.id) + '|' + ver, map = sharedMap_(it.id), cur = map[vk] || null;
  var h = sha_(JSON.stringify(d) + '|' + JSON.stringify(D.keyBoxes) + '|' + it.title);
  if (cur && cur.h === h && !force) return {id:it.id, uid:cur.uid, changed:false};
  var dir = sharedPath_(['registry']), link = cur ? null : sharedFindExamTool_(dir, String(d.id), ver), uid = cur ? cur.uid : link ? link.uid : sharedUid_();
  if (cur && cur.linked) link = {uid:cur.uid, fileId:cur.fileId};
  var entry = {uid:uid, cls:SHARED_CLS, kind:sharedKind_(it), title:String(d.title || it.title || '').slice(0, 200), version:ver,
    hash8:sharedHash8_(vk), hash16:sharedHash16_(vk), pageCount:Number(d.pageCount) || null, source:link ? 'examtool' : 'class',
    classItemId:it.id, examId:String(d.id), updated:new Date().toISOString()};
  if (link){ entry.linked = true; entry.fileId = link.fileId || ''; }
  else { var doc = JSON.parse(JSON.stringify(entry)); doc.exam = d; doc.keyBoxes = D.keyBoxes; entry.fileId = sharedWrite_(dir, uid + '.json', doc).getId(); }
  sharedIndexPut_(dir, entry);
  map[vk] = {uid:uid, h:h}; if (link){ map[vk].linked = true; map[vk].fileId = entry.fileId; }
  setProp_('SHUID_' + it.id, JSON.stringify(map));
  return {id:it.id, uid:uid, changed:true, linked:!!link};
}
function sharedRegisterAll_(){ var out = [], err = [];
  itemIds_().forEach(function(id){ try { var r = sharedRegisterItem_(id); if (r) out.push(r); } catch (x) { err.push({id:id, error:String(x && x.message || x)}); } });
  return {registered:out, errors:err}; }
/* called from doPost's finally (hook 2): registers the item changed by settings / wsput, after the request released its lock */
function sharedAfter_(){ if (!SHARED_AFTER) return; var id = SHARED_AFTER; SHARED_AFTER = null;
  var lk = LockService.getScriptLock(); try { lk.waitLock(20000); _PROPS = null; sharedRegisterItem_(id); } catch (x) {} finally { try { lk.releaseLock(); } catch (x) {} } }

/* ---------- registry reads for the shared grader (teacher only): the same merge as the Exam Tool server's regIndex / regGet ---------- */
function sharedIndexAll_(dir){
  var base = {}, links = [];
  ['index.json'].concat(SHARED_CLASSES.map(function(c){ return 'index_' + c + '.json'; })).forEach(function(n){
    var r = sharedRead_(dir, n);
    (r && Array.isArray(r.data) ? r.data : []).forEach(function(e){
      if (!e || !SHARED_UID_RE.test(String(e.uid || ''))) return;
      if (e.linked){ links.push(e); return; }
      var b = base[e.uid]; if (!b || String(e.updated || '') > String(b.updated || '')) base[e.uid] = e; }); });
  links.forEach(function(l){ var b = base[l.uid]; if (!b) return;
    b.links = (b.links || []).concat([{cls:l.cls, classItemId:l.classItemId}]);
    if (!b.classItemId && (!b.cls || b.cls === l.cls)){ b.classItemId = l.classItemId; b.cls = l.cls; } });
  var out = Object.keys(base).map(function(k){ return base[k]; });
  out.sort(function(a, b){ var x = String(a.updated || ''), y = String(b.updated || ''); return x < y ? 1 : x > y ? -1 : 0; });
  return out;
}
/* this class's item for a registry uid: an Exam Tool exam linked here (SHEG_<uid>), or a class worksheet registered under that uid */
function sharedItemForUid_(uid, umap){ var id = allProps_()['SHEG_' + uid] || '';
  if (id && item_(id)) return id; id = (umap || sharedUidMap_())[uid] || ''; return id && item_(id) ? id : ''; }
function sharedRegIndex_(){ var list = sharedIndexAll_(sharedPath_(['registry']));
  var um = sharedUidMap_(); list.forEach(function(e){ e.here = sharedItemForUid_(e.uid, um) || ''; });
  return {ok:true, cls:SHARED_CLS, entries:list}; }
function sharedRegDoc_(uid){ var dir = sharedPath_(['registry']), r = sharedRead_(dir, uid + '.json'); if (!r || !r.data || !r.data.exam) return null;
  var doc = r.data; doc.fileId = r.file.getId();
  sharedIndexAll_(dir).forEach(function(x){ if (x.uid !== uid) return; if (!doc.classItemId && x.classItemId){ doc.classItemId = x.classItemId; doc.cls = x.cls; } if (x.links) doc.links = x.links; });
  return doc; }
function sharedRegGet_(q){ var uid = String(q.uid || ''); if (!SHARED_UID_RE.test(uid)) return {ok:false, error:'uid is required'};
  var doc = sharedRegDoc_(uid); if (!doc) return {ok:false, error:'No registry entry ' + uid};
  doc.here = sharedItemForUid_(uid); return {ok:true, entry:doc}; }

/* ---------- Exam Tool exams as class exam items (the caller holds the script lock) ---------- */
/* links uid -> class exam item: SHEG_<uid>, eguid on the item, and a linked entry in this class's index file */
function sharedLinkExam_(uid, it, meta){
  setProp_('SHEG_' + uid, it.id);
  var raw = itemRaw_(it.id); if (raw.eguid !== uid){ raw.eguid = uid; setProp_('ITEM_' + it.id, JSON.stringify(raw)); }
  var e = {uid:uid, cls:SHARED_CLS, kind:String(meta && meta.kind || 'exam'), title:String(meta && meta.title || it.title || '').slice(0, 200), version:String(meta && meta.version || ''),
    source:'examtool', classItemId:it.id, linked:true, updated:new Date().toISOString()};
  try { sharedIndexPut_(sharedPath_(['registry']), e); } catch (x) {}
}
/* the class exam item for an Exam Tool uid: the linked one, or a new one made the way 'newitem' makes an exam (closed, no chapters, no bank questions) */
function sharedExamItem_(uid, meta){
  if (!SHARED_UID_RE.test(String(uid || ''))) return null;
  var have = sharedItemForUid_(uid); if (have) return item_(have);
  var doc = null; try { sharedIndexAll_(sharedPath_(['registry'])).forEach(function(e){ if (e.uid === uid) doc = e; }); } catch (x) {}   /* index only: no key pictures */
  meta = meta || {}; var t = String((doc && doc.title) || meta.title || ('Exam ' + uid)).trim().slice(0, 80);
  var nid = 'exam' + new Date().getTime().toString(36), L = newIds_(); while (L.indexOf(nid) >= 0 || BANK.items[nid]) nid += 'x'; L.push(nid);
  setProp_('ITEM_' + nid, JSON.stringify({kind:'exam', title:t, ch:[], qs:[], status:'closed', proctor:false, phone:false, sheets:[], eguid:uid, egkind:String((doc && doc.kind) || meta.kind || 'exam')}));
  setProp_('NEWITEMS', JSON.stringify(L));
  var it = item_(nid); sharedLinkExam_(uid, it, {kind:(doc && doc.kind) || meta.kind, title:t, version:doc && doc.version}); return it;
}
/* one exam score: the student's Quizzes row (the gradebook column of every exam), the marked copy and comment in a Grades row (item 'exam') */
function sharedExamPut_(who, it, P, pdf, comment){
  var st = who.email, score = Math.round((Number(P.score) || 0) * 100) / 100, total = Number(P.total) || 0, pts = sharedPts_(P.sa);
  var qs = ss_().getSheetByName('Quizzes'), qv = qs.getDataRange().getValues(), row = 0;
  for (var r = 1; r < qv.length; r++) if (String(qv[r][1]).toLowerCase() === st && qv[r][3] === it.id) row = r + 1;
  if (row){
    /* an exam taken on the site: per-question credit for the questions the grader sent points for, the score as sent */
    var ids = [], cred = []; try { ids = JSON.parse(qv[row - 1][11] || '[]'); cred = JSON.parse(qv[row - 1][7] || '[]'); } catch (x) {}
    var mx = P.sa && typeof P.sa === 'object' ? P.sa : {};
    ids.forEach(function(id, i){ if (!pts.hasOwnProperty(id)) return; var m = mx[id] && typeof mx[id] === 'object' && Number(mx[id].max) > 0 ? Number(mx[id].max) : 1; cred[i] = Math.max(0, Math.min(1, Math.round(pts[id] / m * 100) / 100)); });
    if (!total) total = Number(qv[row - 1][5]) || 0;
    qs.getRange(row, 5).setValue(score); qs.getRange(row, 6).setValue(total); qs.getRange(row, 8).setValue(JSON.stringify(cred)); qs.getRange(row, 10).setValue(new Date());
  } else {
    qs.appendRow([new Date(), st, who.name || nameOf_(st), it.id, score, total, '[]', '[]', '[]', new Date(),
      JSON.stringify({proctored:false, paper:true, from:'examtool', warnings:0, events:[], photos:0, start:0, end:new Date().getTime(), auto:false}), '[]']);
  }
  var copy = null;
  if (pdf){ var gf = gradedFolder_(), old = ''; rows_('Grades').forEach(function(g){ if (String(g[0]).toLowerCase() === st && g[1] === it.id && g[2] !== 'homework' && g[7]) old = String(g[7]); });
    copy = gf.createFile(Utilities.newBlob(Utilities.base64Decode(pdf), 'application/pdf', nameOf_(st) + ' - ' + it.title + ' - graded.pdf')).getId(); if (old) retire_(old, gf); }
  setGrade_(st, it.id, it.kind === 'quiz' ? 'quiz' : 'exam', score, total, comment, copy);
  dirty_(st);
  return {ok:true, path:row ? 'exam-row' : 'exam-new', score:score, total:total, copy:!!copy};
}

/* ---------- grading one student through the teacher's own code path ---------- */
var SHARED_NOLOCK = {waitLock:function(){}, tryLock:function(){ return true; }, hasLock:function(){ return true; }, releaseLock:function(){}};
function sharedPts_(sa){ var o = {}; sa = sa && typeof sa === 'object' ? sa : {};
  Object.keys(sa).forEach(function(k){ var v = sa[k] && typeof sa[k] === 'object' ? sa[k].pts : sa[k]; v = Number(v); if (isFinite(v)) o[k] = v; }); return o; }
function sharedMc_(mc){ var o = {}; mc = mc && typeof mc === 'object' ? mc : {};
  Object.keys(mc).forEach(function(k){ var v = mc[k] && typeof mc[k] === 'object' ? mc[k].answer : mc[k]; v = String(v == null ? '' : v).toUpperCase(); o[k] = /^[A-E]$/.test(v) ? v : ''; }); return o; }
/* the Exam Tool read different bubbles than the stored record: update the record (and the quiz row) before approving */
function sharedMcFix_(it, d, w, mc, email){
  var rec = w.rec, changed = false, mcs = 0; rec.mc = rec.mc || {};
  (d.mc || []).forEach(function(q){ if (mc.hasOwnProperty(q.id) && (rec.mc[q.id] || '') !== mc[q.id]){ rec.mc[q.id] = mc[q.id]; changed = true; }
    var p = Number(q.points) || 1; if (rec.mc[q.id] && rec.mc[q.id] === q.answer) mcs += p; });
  if (!changed) return false;
  rec.mcs = Math.round(mcs * 100) / 100; wsWrite_(w.sid, w.st, rec);
  if (it.kind === 'quiz'){ var qs = ss_().getSheetByName('Quizzes'), qv = qs.getDataRange().getValues();
    for (var r = 1; r < qv.length; r++) if (String(qv[r][1]).toLowerCase() === email && qv[r][3] === it.id){
      var ids = [], ans = [], cred = []; try { ids = JSON.parse(qv[r][11] || '[]'); ans = JSON.parse(qv[r][6] || '[]'); cred = JSON.parse(qv[r][7] || '[]'); } catch (x) {}
      ids.forEach(function(id, i){ if (!mc.hasOwnProperty(id)) return; var bq = qById_(id, it); if (!bq || bq.t === 'sa') return; var v = rec.mc[id], ix = v ? 'ABCDE'.indexOf(v) : -1; ans[i] = ix >= 0 ? ix : null; cred[i] = ix >= 0 && ix === bq.a ? 1 : 0; });
      qs.getRange(r + 1, 7).setValue(JSON.stringify(ans)); qs.getRange(r + 1, 8).setValue(JSON.stringify(cred)); break; } }
  _ROWS = {}; return true;
}
/* who = {email, name} on the class list; P = {score, total, sa, mc, comment, pdfB64}. The caller holds the script lock. */
function sharedPut_(who, it, P){
  var st = String(who.email).toLowerCase();
  var pts = sharedPts_(P.sa), mc = sharedMc_(P.mc), pdf = String(P.pdfB64 || ''), comment = String(P.comment || '').slice(0, 2000);
  if (pdf && !/^[A-Za-z0-9+\/=]+$/.test(pdf)) return {ok:false, error:'Bad PDF.'};
  if (pdf.length > 21000000) return {ok:false, error:'The marked copy is too large.'};
  who = {email:st, name:who.name || nameOf_(st)};
  if (it.kind === 'exam') return sharedExamPut_(who, it, P, pdf, comment);
  var D = sharedDef_(it), w = D ? wsLatest_(st, it.id) : null;
  if (!D && it.kind !== 'hw') return {ok:false, error:'This item has no Exam Tool worksheet.'};
  if (!w && it.kind === 'hw' && D && pdf){
    /* a worksheet homework on paper that was never turned in on the site: filed the way 'wspaper' files a scanned paper, then approved below */
    var h0 = sharedOut_(wsSubmit_(who, it, {ws:{mc:mc, sa:{}}, b64:pdf}, 'paper')); AI_AFTER = null;
    if (!h0.ok) return h0;
    _ROWS = {}; w = wsLatest_(st, it.id); if (!w) return {ok:false, error:'The paper could not be filed.'};
  }
  if (!w && it.kind === 'hw'){
    /* homework turned in as a plain file (or not at all): the teacher's 'graded' action */
    var ch = String(it.id).slice(3), copy = null;
    if (pdf){ var gf = gradedFolder_(), old = gradedId_(st, ch);
      copy = gf.createFile(Utilities.newBlob(Utilities.base64Decode(pdf), 'application/pdf', nameOf_(st) + ' - ' + it.title + ' - graded.pdf')).getId(); if (old) retire_(old, gf); }
    setGrade_(st, ch, 'homework', Number(P.score) || 0, Number(P.total) || 0, comment, copy); dirty_(st);
    return {ok:true, path:'graded', score:Number(P.score) || 0, total:Number(P.total) || 0};
  }
  if (!w && rows_('Quizzes').some(function(r){ return String(r[1]).toLowerCase() === st && r[3] === it.id; }))
    return sharedExamPut_(who, it, P, pdf, comment);   /* a quiz taken on the site before worksheets: its Quizzes row, like an exam */
  if (!w){
    /* a quiz on paper that was never turned in on the site: filed the way the teacher's 'wspaper' files a scanned paper */
    var r0 = sharedOut_(wsSubmit_({email:st, name:who.name || nameOf_(st)}, it, {ws:{mc:mc, sa:{}}, b64:pdf}, 'paper')); AI_AFTER = null;
    if (!r0.ok) return r0;
    _ROWS = {}; w = wsLatest_(st, it.id); if (!w) return {ok:false, error:'The paper could not be filed.'};
  } else if (Object.keys(mc).length) sharedMcFix_(it, D.def, w, mc, st);
  var r = sharedOut_(wsTeacher_('wsapprove', {id:it.id, student:st, pts:pts, b64:pdf, comment:comment}, SHARED_NOLOCK));
  delete r.data;
  if (r.ok){ r.path = 'wsapprove'; if (P.score != null && P.score !== '' && Math.abs(Number(P.score) - Number(r.score)) > 0.01) r.mismatch = {sent:Number(P.score), saved:r.score}; }
  return r;
}

/* ---------- egSubmissions: every student's latest work on one item ---------- */
function sharedB64_(id){ return Utilities.base64Encode(DriveApp.getFileById(id).getBlob().getBytes()); }
/* exam items (and an Exam Tool uid with or without a class item): the key from the registry, every student's Quizzes row and marked copy */
function sharedExamSubs_(it, uid, q){
  uid = uid || (it && it.eguid) || ''; var doc = null; if (SHARED_UID_RE.test(uid)){ try { doc = sharedRegDoc_(uid); } catch (x) {} }
  var roster = sharedRosterList_(), sidOf = {}, nameOf = {}; roster.forEach(function(s){ sidOf[s.email] = s.sid; nameOf[s.email] = s.name; });
  var res = {ok:true, cls:SHARED_CLS, item:it ? {id:it.id, kind:it.kind, title:it.title} : null, uid:uid, hash8:doc ? doc.hash8 : null, hash16:doc ? doc.hash16 : null,
    exam:doc ? doc.exam : null, keyBoxes:doc ? (doc.keyBoxes || {}) : {}, questions:null, roster:roster, subs:[], omitted:[]};
  if (!it) return res;
  if (!doc && it.qs && it.qs.length) res.questions = it.qs.map(function(id){ return qById_(id, it); }).filter(Boolean);   /* a site exam from the question bank (teacher only) */
  var only = Array.isArray(q.only) ? q.only.map(function(e){ return String(e).toLowerCase(); }) : null, wantFiles = q.pdfs !== false, budget = SHARED_SUBS_BUDGET;
  var gl = it.kind === 'quiz' ? 'quiz' : 'exam', extra = {};
  rows_('Grades').forEach(function(g){ if (g[1] === it.id && g[2] === gl) extra[String(g[0]).toLowerCase()] = {comment:String(g[5] || ''), copy:String(g[7] || '')}; });
  rows_('Quizzes').forEach(function(r){ if (r[3] !== it.id) return; var e = String(r[1]).toLowerCase(); if (only && only.indexOf(e) < 0) return;
    var log = null, ids = null, ans = null, cred = null; try { log = r[10] ? JSON.parse(r[10]) : null; ids = r[11] ? JSON.parse(r[11]) : null; ans = JSON.parse(r[6] || '[]'); cred = JSON.parse(r[7] || '[]'); } catch (x) {}
    var paper = !!(log && log.paper), x = extra[e] || {}, s = {email:e, sid:sidOf[e] || '', name:nameOf[e] || String(r[2]), src:paper ? 'paper' : 'online', st:'', date:new Date(r[0]).getTime(),
      rec:paper ? null : {qids:ids || [], ans:ans || [], cred:cred || []}, pdfB64:'', grade:{score:Number(r[4]), total:Number(r[5]), comment:x.comment || '', date:new Date(r[9] || r[0]).getTime(), copy:!!x.copy}};
    if (x.copy && wantFiles){ var b = ''; try { b = sharedB64_(x.copy); } catch (y) {} if (b && b.length <= budget){ budget -= b.length; s.pdfB64 = b; s.marked = true; } else if (b) res.omitted.push(e); }
    res.subs = res.subs.filter(function(o){ return o.email !== e; }); res.subs.push(s); });
  return res;
}
function sharedSubmissions_(q){
  var qid = String(q.id || ''), uid = String(q.uid || ''); if (SHARED_UID_RE.test(qid)){ uid = qid; qid = ''; }
  if (!qid && SHARED_UID_RE.test(uid)) qid = sharedItemForUid_(uid);
  var it = qid ? item_(qid) : null;
  if (!it && !uid) return {ok:false, error:'Unknown item.'};
  if (!it || it.kind === 'exam') return sharedExamSubs_(it, uid, q);
  var D = sharedDef_(it); if (!D && it.kind !== 'hw') return {ok:false, error:'This item has no Exam Tool worksheet.'};
  var reg = null; if (D){ try { reg = sharedRegisterItem_(it.id); } catch (x) {} }   /* homework without a worksheet: its uploaded files only */
  var d = D ? D.def : null, vk = d ? String(d.id) + '|' + String(d.version || '') : '', roster = sharedRosterList_(), sidOf = {}, nameOf = {};
  roster.forEach(function(s){ sidOf[s.email] = s.sid; nameOf[s.email] = s.name; });
  var only = Array.isArray(q.only) ? q.only.map(function(e){ return String(e).toLowerCase(); }) : null, wantFiles = q.pdfs !== false;
  var latest = {}, ch = it.kind === 'hw' ? String(it.id).slice(3) : '';
  wsRows_().forEach(function(r){ if (r[3] !== it.id) return; var rec = null; try { rec = JSON.parse(r[5]); } catch (x) {} if (rec) latest[String(r[1]).toLowerCase()] = {date:new Date(r[0]).getTime(), st:String(r[4]), rec:rec}; });
  var grades = {};
  if (it.kind === 'hw') rows_('Grades').forEach(function(r){ if (r[1] === ch && r[2] === 'homework') grades[String(r[0]).toLowerCase()] = {score:Number(r[3]), total:Number(r[4]), comment:String(r[5] || ''), date:new Date(r[6]).getTime(), copy:!!r[7]}; });
  else rows_('Quizzes').forEach(function(r){ if (r[3] === it.id) grades[String(r[1]).toLowerCase()] = {score:Number(r[4]), total:Number(r[5]), comment:'', date:new Date(r[0]).getTime(), copy:false}; });
  var uploads = {};
  if (it.kind === 'hw') rows_('Homework').forEach(function(r){ if (String(r[3]) !== ch) return; var e = String(r[1]).toLowerCase(); (uploads[e] = uploads[e] || []).push({date:new Date(r[0]).getTime(), name:String(r[4]), id:String(r[6]), mime:String(r[7] || '')}); });
  var emails = Object.keys(latest); Object.keys(uploads).forEach(function(e){ if (emails.indexOf(e) < 0) emails.push(e); });
  var budget = SHARED_SUBS_BUDGET, subs = [], omitted = [];
  emails.forEach(function(e){
    if (only && only.indexOf(e) < 0) return;
    var w = latest[e], g = grades[e] || null, s = {email:e, sid:sidOf[e] || '', name:nameOf[e] || nameOf_(e), src:w ? (w.rec.src || 'online') : 'scan', st:w ? w.st : '', date:w ? w.date : 0, rec:w ? w.rec : null, pdfB64:'', grade:g};
    if (g && w) g.approved = w.st === 'ok';
    if (w && w.rec.copy && g) g.copy = true;
    var files = [];
    if (w && w.rec.pdf) files.push({k:'pdf', id:w.rec.pdf});
    if (w && w.rec.ink) files.push({k:'ink', id:w.rec.ink});
    if (!w && uploads[e]){ s.plain = true; s.date = uploads[e][uploads[e].length - 1].date; uploads[e].forEach(function(f){ files.push({k:'file', id:f.id, name:f.name, mime:f.mime}); }); }
    if (wantFiles) files.forEach(function(f){
      if (budget <= 0){ if (omitted.indexOf(e) < 0) omitted.push(e); return; }
      var b = ''; try { b = sharedB64_(f.id); } catch (x) { return; }
      if (b.length > budget){ if (omitted.indexOf(e) < 0) omitted.push(e); budget = 0; return; } budget -= b.length;
      if (f.k === 'pdf') s.pdfB64 = b;
      else if (f.k === 'ink'){ try { s.ink = JSON.parse(Utilities.newBlob(Utilities.base64Decode(b)).getDataAsString('UTF-8')); } catch (x) {} }
      else { (s.files = s.files || []).push({name:f.name, mime:f.mime, b64:b}); if (f.mime === 'application/pdf' && !s.pdfB64) s.pdfB64 = b; }
    });
    subs.push(s);
  });
  return {ok:true, cls:SHARED_CLS, item:{id:it.id, kind:sharedKind_(it), title:it.title}, uid:reg ? reg.uid : (vk ? ((sharedMap_(it.id)[vk] || {}).uid || '') : ''),
    hash8:vk ? sharedHash8_(vk) : null, hash16:vk ? sharedHash16_(vk) : null, exam:d, keyBoxes:D ? D.keyBoxes : {}, questions:null, roster:roster, subs:subs, omitted:omitted};
}

/* ---------- importResults: results/<cls>/<uid>.json written by the Exam Tool, newer than the last import ---------- */
function sharedNorm_(t){ return String(t || '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(function(w){ return w.length > 1; }); }
/* class-list student for a results row: by student ID, then email, then name ({email, name, by} or null) */
function sharedMatch_(row, R){
  var hit = null, sid = String(row.sid || '').replace(/\D/g, ''), em = String(row.email || '').trim().toLowerCase();
  var S = R.filter(function(r){ return String(r[0]).trim() && String(r[3]).toLowerCase() !== 'admin'; });
  if (sid) S.forEach(function(r){ if (!hit && (ids_(r[1]).indexOf(sid) >= 0 || ids_(sid).indexOf(String(r[1]).trim()) >= 0)) hit = {email:String(r[0]).trim().toLowerCase(), name:String(r[2]), by:'sid'}; });
  if (!hit && em) S.forEach(function(r){ if (!hit && String(r[0]).trim().toLowerCase() === em) hit = {email:em, name:String(r[2]), by:'email'}; });
  if (!hit && row.name){ var w = sharedNorm_(row.name), cands = [];
    if (w.length) S.forEach(function(r){ var n = sharedNorm_(r[2]); if (n.join(' ') === w.join(' ') || (w.length >= 2 && w.every(function(t){ return n.indexOf(t) >= 0; }))) cands.push(r); });
    if (cands.length === 1) hit = {email:String(cands[0][0]).trim().toLowerCase(), name:String(cands[0][2]), by:'name'}; }
  return hit;
}
/* per student: which shared uid was imported into which class item ("Shared imports" tab, one row per student and uid) */
function sharedLog_(who, doc, row, it, r){
  var ss = ss_(), sh = ss.getSheetByName('Shared imports');
  if (!sh){ sh = ss.insertSheet('Shared imports'); sh.appendRow(['Imported','Email','Name','Student ID','Shared uid','Title','Kind','Class item','Score','Max','Matched by','Results updated','Wrong class']); sh.setFrozenRows(1); sh.getRange(1,1,1,13).setFontWeight('bold'); }
  var vals = [[new Date(), who.email, who.name, String(row.sid || ''), doc.uid, String(doc.title || ''), String(doc.kind || ''), it ? it.id : '', Number(r.score != null ? r.score : row.score) || 0, Number(r.total != null ? r.total : (row.max || doc.max)) || 0, who.by, String(doc.updated || ''), String(row.wrongClass || '')]];
  var v = sh.getDataRange().getValues();
  for (var i = 1; i < v.length; i++) if (String(v[i][1]).toLowerCase() === who.email && String(v[i][4]) === doc.uid){ sh.getRange(i + 1, 1, 1, 13).setValues(vals); return; }
  sh.appendRow(vals[0]);
}
/* the caller holds the script lock */
function sharedImport_(budgetMs){
  budgetMs = budgetMs || 200000; var t0 = new Date().getTime(), dir = sharedPath_(['results', SHARED_CLS]), last = Number(allProps_().SHARED_IMPORT_T || 0), files = [], fit = dir.getFiles();
  while (fit.hasNext()){ var f = fit.next(); if (f.isTrashed && f.isTrashed()) continue; var nm = String(f.getName()); if (!/^A[0-9A-Z]{9}\.json$/.test(nm)) continue;
    var tu = f.getLastUpdated().getTime(); if (tu > last) files.push({f:f, t:tu, uid:nm.slice(0, 10)}); }
  files.sort(function(a, b){ return a.t - b.t; });
  var out = {ok:true, files:0, imported:0, unmatched:[], errors:[], more:false}, done = last, umap = sharedUidMap_(), R = rows_('Roster'), pdfDir = null;
  for (var i = 0; i < files.length; i++){
    if (new Date().getTime() - t0 > budgetMs){ out.more = true; break; }
    var doc = null; try { doc = JSON.parse(files[i].f.getBlob().getDataAsString('UTF-8')); } catch (x) {}
    if (doc && doc.uid === files[i].uid && Array.isArray(doc.rows)){
      /* the class item for this uid: linked or registered here, otherwise a new class exam item (a gradebook column, made the way 'newitem' makes one) */
      var itemId = sharedItemForUid_(doc.uid) || umap[doc.uid] || '', it = itemId ? item_(itemId) : null;
      if (!it && doc.rows.some(function(x){ return x && (!x.status || x.status === 'approved') && sharedMatch_(x, R); })) it = sharedExamItem_(doc.uid, {title:doc.title, kind:doc.kind});
      doc.rows.forEach(function(row){
        if (!row || (row.status && row.status !== 'approved')) return;
        var who = sharedMatch_(row, R); if (!who){ out.unmatched.push({uid:doc.uid, sid:String(row.sid || ''), name:String(row.name || ''), email:String(row.email || '')}); return; }
        var r;
        try {
          if (!it) r = {ok:false, error:'No class item for ' + doc.uid};
          else {
            var pdf = '';
            if (row.pdfFileId){ try { pdfDir = pdfDir || sharedSub_(dir, 'pdf'); var pf = DriveApp.getFileById(String(row.pdfFileId)), ok = false, ps = pf.getParents(); while (ps.hasNext()) if (ps.next().getId() === pdfDir.getId()) ok = true; if (ok) pdf = Utilities.base64Encode(pf.getBlob().getBytes()); } catch (x) {} }
            r = sharedPut_(who, it, {score:row.score, total:row.max != null ? row.max : doc.max, sa:row.sa, mc:row.mc, comment:row.comment, pdfB64:pdf});
          }
        } catch (x) { r = {ok:false, error:String(x && x.message || x)}; }
        if (r.ok){ out.imported++; sharedLog_(who, doc, row, it, r); _ROWS = {}; } else out.errors.push({uid:doc.uid, email:who.email, error:r.error});
      });
    }
    out.files++; done = Math.max(done, files[i].t);
  }
  if (done > last) setProp_('SHARED_IMPORT_T', String(done));
  out.last = done; return out;
}
/* teacher boot: roster file when the class list changed, then new results (at most every SHARED_BOOT_GAP seconds) */
function sharedBoot_(lock){
  var c = cache_(); if (c.get('sh_boot')) return; c.put('sh_boot', '1', SHARED_BOOT_GAP);
  lock.waitLock(20000); sharedWriteRoster_(false); sharedImport_(20000);
}

/* ---------- teacher actions (hook 1: called in doPost after the teacher-only check, before wsTeacher_) ---------- */
function sharedTeacher_(a, q, lock){
  if (a === 'settings' || a === 'wsput'){ SHARED_AFTER = String(q.id || ''); return null; }
  if (a === 'tboot'){ try { sharedBoot_(lock); } catch (x) {} return null; }
  /* registry reads: no lock (each file is replaced whole) */
  if (a === 'regIndex'){ try { return json_(sharedRegIndex_()); } catch (x) { return json_({ok:false, error:String(x && x.message || x)}); } }
  if (a === 'regGet'){ try { return json_(sharedRegGet_(q)); } catch (x) { return json_({ok:false, error:String(x && x.message || x)}); } }
  if (a !== 'sharedSync' && a !== 'egSubmissions' && a !== 'egPut' && a !== 'importResults') return null;
  try {
    lock.waitLock(25000);
    if (a === 'sharedSync'){ var rw = sharedWriteRoster_(true), rg = sharedRegisterAll_(); return json_({ok:true, cls:SHARED_CLS, roster:sharedRosterList_().length, rosterWritten:rw, registered:rg.registered, errors:rg.errors}); }
    if (a === 'egSubmissions') return json_(sharedSubmissions_(q));
    if (a === 'importResults') return json_(sharedImport_());
    /* egPut */
    var em = String(q.student || '').trim().toLowerCase(), who = null;
    rows_('Roster').forEach(function(r){ if (String(r[0]).trim().toLowerCase() === em && String(r[3]).toLowerCase() !== 'admin') who = {email:em, name:String(r[2])}; });
    if (!who) return json_({ok:false, error:'That student is not on the class list.'});
    var pid = String(q.id || ''), puid = String(q.uid || ''); if (SHARED_UID_RE.test(pid)){ puid = pid; pid = ''; }
    var it = pid ? item_(pid) : null;
    if (pid && !it) return json_({ok:false, error:'Unknown item.'});
    if (!it && SHARED_UID_RE.test(puid)) it = sharedExamItem_(puid, {title:q.title, kind:q.kind});   /* an exam that exists only in the registry */
    else if (it && it.kind === 'exam' && SHARED_UID_RE.test(puid) && !sharedItemForUid_(puid)) sharedLinkExam_(puid, it, {title:q.title, kind:q.kind});   /* attach */
    if (!it) return json_({ok:false, error:'Unknown item.'});
    var pr = sharedPut_(who, it, {score:q.score, total:q.total, sa:q.sa, mc:q.mc, comment:q.comment, pdfB64:q.pdfB64}); pr.id = it.id;
    return json_(pr);
  } catch (x) { return json_({ok:false, error:String(x && x.message || x)}); }
}
/* ======================= END SHARED GRADER BLOCK ======================= */
