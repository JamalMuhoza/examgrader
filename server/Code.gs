/**
 * Exam Tool - Google Apps Script web app for saving graded PDFs to Drive and grades to Sheets.
 *
 * Sign-in: every request carries { email, h } where h = SHA-256 of "email:password" (the same value the class sites keep).
 * { action: 'login', email, h } checks it against the class server (server to server) and answers { ok, user: { email, name } }.
 * Only an admin account whose email is in the script property OWNER_EMAILS is accepted. While OWNER_EMAILS is not set,
 * the old shared TOKEN is accepted instead ({ token, action: ... }) so nothing breaks before setup (see setOwner below).
 *
 * Requests: HTTP POST, body = JSON text (sent as text/plain to avoid a CORS preflight); every request also carries { email, h } or { token }:
 *   { action: 'ping' }
 *   { action: 'savePdf',    exam: {id,title,...}, filename, b64 }
 *   { action: 'saveGrades', exam: {id,title,...}, header: [...], rows: [[...], ...] }
 *     -> writes the exam's tab in the Gradebook sheet, then rebuilds the tab "All exams" from the per-exam tabs
 *   { action: 'saveExam',   exam: {id,title,...}, students: [...], scans: [...] (optional, metadata only) }
 *     -> one JSON file per exam in Exam Tool/Exams (replaced on each save). Data URLs and blobs are stripped, limit about 20 MB.
 *   { action: 'listExams' } -> { ok, exams: [{ id (the exam id), fileId, title, course, date, version, updated, size }], gradebook: url|'' }
 *   { action: 'loadExam', id } (exam id or Drive file id) -> { ok, exam, students, scans, updated }
 *   { action: 'aiModels' }
 *   { action: 'aiKey', model, prompt, maxPoints, typedKey, images: [jpegB64, ... up to 6 student answer boxes] }
 *     -> { ok, result: { answer, rubric: [{ item, points }], confidence: 'high'|'medium'|'low', note } }
 *   { action: 'aiGrade', model, prompt, maxPoints, answerKey, rubric, presetComments: [...],
 *     examples: [{ imageB64, points, comment }], imageB64, keyImageB64 }
 *     optional: guide (grading guide markdown, up to 30000 chars), instructions (teacher's note for this run, up to 2000 chars),
 *     policy { attemptCredit (fraction of max, default 0.1), setupCredit (default 0.8) }
 *     -> result also has verdict ('correct'|'partial'|'wrong'|'blank') and feedback; rubricItems may carry note; marks is always []
 *   { action: 'aiGuide', model, title, course, questions: [{ n, prompt, max, key, rubric }], context (up to 60000 chars) } -> { ok, guide: markdown }
 *   keyImageB64 (optional): the teacher's answer-key copy of the same answer box (model answer + rubric written in it).
 *   { action: 'aiExtract', model, text, images: [jpegB64, ...] (optional, max 8), figures: [{ id, where }] (optional), part, parts }
 *   Reads exam questions from a teacher's document text and/or page images and returns them verbatim:
 *   { ok, result: { title, mc: [{ number, stem, choices: [..], correct: index|null, points, stemFigures: [id], choiceFigures: [{ choice, figure }] }], sa: [{ number, prompt, points, key, rubric, lines }] } }
 * Shared grader (Dec 2026), folder "Exam Tool/Shared" (see the section "shared grader registry" below):
 *   { action: 'regPut', entry: { uid, cls, kind, title, version, pageCount, source, classItemId }, exam, keyBoxes } -> { ok, uid, fileId, entry, dups }
 *   { action: 'regIndex' } -> { ok, entries: [ index entries, newest first ] }
 *   { action: 'regGet', uid } -> { ok, entry: { ...index fields, exam, keyBoxes } }
 *   { action: 'rosterGet', cls } -> { ok, roster: { cls, updated, students: [{ sid, name, email }] } | null }
 *   { action: 'rostersAll' } -> { ok, rosters: { <cls>: roster } }
 *   { action: 'resultsPut', cls, uid, title, kind, max, rows: [...], pdfs: { <sid|email|name>: pdfB64 } } -> { ok, fileId, rows, pdfs }
 *   { action: 'resultsGet', cls, uid? } -> { ok, results: doc } (with uid) or { ok, results: [doc, ...] }
 * Responses: JSON { ok: true, ... } or { ok: false, error }.
 *
 * Script properties (Project Settings > Script properties):
 *   OWNER_EMAILS = <the one admin email>         (written by setOwner(); never typed)
 *   CLASS_LOGIN_URL = <class server /exec URL>   (optional; defaults to the Introduction to Organic and Biochemistry class server)
 *   TOKEN      = <your shared secret>            (only needed before OWNER_EMAILS is set)
 *   GEMINI_KEY = <Google AI Studio API key>      (only for the optional AI grading suggestions)
 * The Gemini key stays on the server; the web app never sees it.
 */

var ROOT_FOLDER = 'Exam Tool';
var EXAMS_FOLDER = 'Exams';                  // subfolder of ROOT_FOLDER: one JSON file per exam
var MAX_EXAM_BYTES = 20 * 1024 * 1024;
var ALL_TAB = 'All exams';
var BOOK_NAME = 'Exam Tool - Gradebook';
var OLD_ROOT_FOLDER = 'Exam Grader';        // earlier names: renamed in place so existing PDFs and the gradebook stay together
var OLD_BOOK_NAME = 'Exam Grader - Gradebook';
var CLASS_LOGIN_URL = 'https://script.google.com/macros/s/AKfycbwDXT7WhWJizNnd-s_oCLefpYPnvI1e_GrrsAm7c4cE3iHUCexUN6aIi6L_zwRJmZmN0w/exec';

function doPost(e) {
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (req.action === 'login') return out_(login_(req));
    var auth = auth_(req);
    if (!auth.ok) return out_(auth);
    // AI actions only call Google's API: no Drive/Sheets writes, so they do not take the lock
    if (req.action === 'aiModels') return out_(aiModels_());
    if (req.action === 'aiGrade') return out_(aiGrade_(req));
    if (req.action === 'aiExtract') return out_(aiExtract_(req));
    if (req.action === 'aiKey') return out_(aiKey_(req));
    if (req.action === 'aiGuide') return out_(aiGuide_(req));
    if (req.action === 'aiName') return out_(aiName_(req));
    // shared grader reads: no lock (the files are replaced whole, a read sees the old or the new version)
    if (req.action === 'regIndex') return out_(regIndex_());
    if (req.action === 'regGet') return out_(regGet_(req));
    if (req.action === 'rosterGet') return out_(rosterGet_(req));
    if (req.action === 'rostersAll') return out_(rostersAll_());
    if (req.action === 'resultsGet') return out_(resultsGet_(req));
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      switch (req.action) {
        case 'ping': return out_({ ok: true, message: 'Exam Tool server ready', user: Session.getEffectiveUser().getEmail(), signedInAs: auth.email || '', mode: auth.legacy ? 'token' : 'sign-in' });
        case 'savePdf': return out_(savePdf_(req));
        case 'saveGrades': return out_(saveGrades_(req));
        case 'saveExam': return out_(saveExam_(req));
        case 'listExams': return out_(listExams_());
        case 'loadExam': return out_(loadExam_(req));
        case 'regPut': return out_(regPut_(req));
        case 'resultsPut': return out_(resultsPut_(req));
        default: return out_({ ok: false, error: 'Unknown action: ' + req.action });
      }
    } finally { lock.releaseLock(); }
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err) });
  }
}

// ======================= sign-in (one user: the instructor, same email and password as the class sites) =======================

function sha_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function owners_() { return prop_('OWNER_EMAILS').split(',').map(function (x) { return x.trim().toLowerCase(); }).filter(String); }
function authFail_(msg) { return { ok: false, auth: true, error: msg }; }

// the class server's own login action, called server to server with the same email and h the class pages send
function classLogin_(email, h) {
  var res = UrlFetchApp.fetch(prop_('CLASS_LOGIN_URL') || CLASS_LOGIN_URL, {
    method: 'post', contentType: 'text/plain;charset=utf-8', payload: JSON.stringify({ action: 'login', email: email, h: h }),
    muteHttpExceptions: true, followRedirects: true
  });
  if (res.getResponseCode() !== 200) return { ok: false, unreachable: true };
  var j = parseJson_(res.getContentText());
  return j && j.ok && j.user ? { ok: true, user: j.user } : { ok: false };
}

// full check of email + h: owner list, cache (6 hours, keyed by sha(email:h)), attempt limit, class server. ownerCheck=false only for the first login before setOwner().
function verify_(email, h, ownerCheck) {
  email = String(email || '').trim().toLowerCase();
  h = String(h || '').trim().toLowerCase();
  if (!email || !/^[0-9a-f]{64}$/.test(h)) return authFail_('Sign in with your email and password.');
  if (ownerCheck && owners_().indexOf(email) < 0) return authFail_('This account is not allowed to use Exam Tool.');
  var cache = CacheService.getScriptCache(), ck = 'eg_' + sha_(email + ':' + h);
  var hit = cache.get(ck);
  if (hit && ownerCheck) { var c = parseJson_(hit); return { ok: true, email: email, name: c.n || '' }; }
  var fk = 'egfail_' + sha_(email).slice(0, 24), fails = Number(cache.get(fk) || 0);
  if (fails >= 12) return authFail_('Too many sign-in attempts. Wait 10 minutes and try again.');
  var r = classLogin_(email, h);
  if (r.unreachable) return { ok: false, error: 'Could not reach the class server to check the sign-in. Try again in a minute.' };
  if (!r.ok || String(r.user.email || '').trim().toLowerCase() !== email) { cache.put(fk, String(fails + 1), 600); return authFail_('Email and password do not match the class list.'); }
  if (r.user.role !== 'admin') return authFail_('This account is not an instructor account.');
  if (ownerCheck) cache.put(ck, JSON.stringify({ n: r.user.name || '' }), 21600);
  return { ok: true, email: email, name: String(r.user.name || '') };
}

function login_(req) {
  var email = String(req.email || '').trim().toLowerCase();
  if (!owners_().length) {
    // not locked to an owner yet: the first valid instructor sign-in is remembered so that setOwner() can store it
    var v0 = verify_(email, req.h, false);
    if (!v0.ok) return v0;
    // the first verified instructor (class admin) becomes the one and only owner
    PropertiesService.getScriptProperties().setProperty('OWNER_EMAILS', v0.email);
    return { ok: true, user: { email: v0.email, name: v0.name } };
  }
  var v = verify_(email, req.h, true);
  if (!v.ok) return v;
  return { ok: true, user: { email: v.email, name: v.name } };
}

function auth_(req) {
  if (!owners_().length) {
    // before setup: the old shared token
    var token = prop_('TOKEN');
    if (!token) return { ok: false, error: 'Script property TOKEN is not set' };
    if (req.token !== token) return { ok: false, auth: true, error: 'Invalid token' };
    return { ok: true, legacy: true };
  }
  return verify_(req.email, req.h, true);
}

// Run once in the Apps Script editor after signing in to Exam Tool one time: stores the admin email that the class server
// returned for that sign-in as the one and only user (nothing is typed). Replaces any earlier owner.
function setOwner() {
  var p = PropertiesService.getScriptProperties(), pend = p.getProperty('PENDING_OWNER');
  if (!pend) throw new Error('Open Exam Tool and sign in once with your class email and password, then run setOwner() again.');
  p.setProperty('OWNER_EMAILS', pend);
  p.deleteProperty('PENDING_OWNER');
  Logger.log('Exam Tool is now limited to ' + pend + '. The shared TOKEN no longer works.');
}
// Back to the shared-token mode (for recovery only).
function clearOwner() {
  var p = PropertiesService.getScriptProperties();
  p.deleteProperty('OWNER_EMAILS'); p.deleteProperty('PENDING_OWNER');
  Logger.log('Exam Tool accepts the shared TOKEN again.');
}

function doGet() {
  return out_({ ok: true, message: 'Exam Tool server. Use POST.' });
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function folder_(parent, name) {
  var it = parent ? parent.getFoldersByName(name) : DriveApp.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  if (!parent && name === ROOT_FOLDER) {   // earlier name: rename in place
    var old = DriveApp.getFoldersByName(OLD_ROOT_FOLDER);
    if (old.hasNext()) { var f = old.next(); f.setName(ROOT_FOLDER); return f; }
  }
  return parent ? parent.createFolder(name) : DriveApp.createFolder(name);
}

function examName_(exam) {
  var t = String((exam && exam.title) || 'Exam').replace(/[\\\/:*?"<>|]+/g, '-').trim();
  if (exam && exam.version) t += ' (' + exam.version + ')';
  return t.slice(0, 90);
}

function savePdf_(req) {
  if (!req.b64 || !req.filename) return { ok: false, error: 'filename and b64 are required' };
  var root = folder_(null, ROOT_FOLDER);
  var dir = folder_(root, examName_(req.exam));
  var name = String(req.filename).replace(/[\\\/:*?"<>|]+/g, '-');
  var old = dir.getFilesByName(name);
  while (old.hasNext()) old.next().setTrashed(true);   // replace an earlier version
  var blob = Utilities.newBlob(Utilities.base64Decode(req.b64), 'application/pdf', name);
  var file = dir.createFile(blob);
  return { ok: true, id: file.getId(), url: file.getUrl(), folder: dir.getUrl() };
}

function book_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('BOOK_ID');
  if (id) {
    try {
      var ex = SpreadsheetApp.openById(id);
      if (ex.getName() === OLD_BOOK_NAME) ex.rename(BOOK_NAME);
      return ex;
    } catch (e) { /* recreate */ }
  }
  var ss = SpreadsheetApp.create(BOOK_NAME);
  var root = folder_(null, ROOT_FOLDER);
  DriveApp.getFileById(ss.getId()).moveTo(root);
  props.setProperty('BOOK_ID', ss.getId());
  return ss;
}

function saveGrades_(req) {
  var header = req.header || [], rows = req.rows || [];
  if (!header.length) return { ok: false, error: 'header is required' };
  var ss = book_();
  var tab = examName_(req.exam).replace(/[\[\]\*\?\/\\:]/g, ' ').slice(0, 95);
  var sh = ss.getSheetByName(tab) || ss.insertSheet(tab);
  // rows are written in the order sent (the app sends roster order); rows already on the sheet that are not in this save follow them.
  // Match key: 'Student ID' (older sheets), else 'Email', else 'Name' (new gradebook: Name, Email, Exam grade (%), Total points, Curve/extra, MC subtotal, items)
  var keyCol = header.indexOf('Student ID'), keyName = 'Student ID';
  if (keyCol < 0) { keyCol = header.indexOf('Email'); keyName = 'Email'; }
  if (keyCol < 0) { keyCol = header.indexOf('Name'); keyName = 'Name'; }
  var data = sh.getLastRow() > 0 ? sh.getRange(1, 1, sh.getLastRow(), Math.max(sh.getLastColumn(), 1)).getValues() : [];
  var keyOf = function (row) { return keyCol >= 0 ? String(row[keyCol] === null || row[keyCol] === undefined ? '' : row[keyCol]).trim().toLowerCase() : ''; };
  var sentKeys = {};
  rows.forEach(function (row) { var k = keyOf(row); if (k) sentKeys[k] = true; });
  var out = [header];
  rows.forEach(function (row) { out.push(row); });
  if (data.length > 1 && keyCol >= 0 && String(data[0][keyCol]) === keyName) {
    for (var r = 1; r < data.length; r++) { var k0 = keyOf(data[r]); if (k0 && !sentKeys[k0]) out.push(data[r]); }
  }
  data = out;
  var width = header.length;
  data = data.map(function (row) { var x = row.slice(0, width); while (x.length < width) x.push(''); return x; });
  sh.clearContents();
  sh.getRange(1, 1, data.length, width).setValues(data);
  sh.getRange(1, 1, 1, width).setFontWeight('bold');
  sh.setFrozenRows(1);
  var all = false;
  try { all = updateAllExams_(ss); } catch (err) { all = false; }   // the per-exam tab is already saved; the summary tab is rebuilt on the next save
  return { ok: true, url: ss.getUrl(), gid: sh.getSheetId(), sheet: tab, rows: data.length - 1, allExams: all };
}

// "All exams" tab: one row per student (matched by Student ID, else by name), one % and one pts column per exam tab, and the average.
// Rebuilt from the per-exam tabs each time; green (high) - yellow (50) - red (low) colour scale on the percent columns.
function updateAllExams_(ss) {
  var exams = [], people = {}, order = [], hasIds = false;
  ss.getSheets().forEach(function (sh) {
    var name = sh.getName();
    if (name === ALL_TAB || sh.getLastRow() < 2) return;
    var data = sh.getRange(1, 1, sh.getLastRow(), Math.max(sh.getLastColumn(), 1)).getValues();
    var h = data[0].map(String);
    var iId = h.indexOf('Student ID'), iName = h.indexOf('Name (roster)'), iPct = h.indexOf('Percent'), iTot = h.indexOf('Total');
    var iEmail = h.indexOf('Email');
    if (iName < 0) iName = h.indexOf('Name');
    if (iPct < 0) iPct = h.indexOf('Exam grade (%)');
    if (iTot < 0) iTot = h.indexOf('Total points');
    if (iId < 0 && iEmail < 0) return;
    if (iId >= 0) hasIds = true;
    if (iPct < 0) return;
    var ei = exams.length; exams.push(name);
    for (var r = 1; r < data.length; r++) {
      var idc = iId >= 0 ? iId : iEmail;
      var id = String(data[r][idc] === null || data[r][idc] === undefined ? '' : data[r][idc]).trim();
      if (iId < 0) id = id.toLowerCase();
      var nm = iName >= 0 ? String(data[r][iName] || '').trim() : '';
      var key = id || (nm ? 'name:' + nm.toLowerCase() : '');
      if (!key) continue;
      if (!people[key]) { people[key] = { id: id, name: nm, v: {} }; order.push(key); }
      if (!people[key].name && nm) people[key].name = nm;
      var pct = Number(data[r][iPct]);
      people[key].v[ei] = { pct: data[r][iPct] === '' || !isFinite(pct) ? '' : pct, pts: iTot >= 0 ? data[r][iTot] : '' };
    }
  });
  var header = [hasIds ? 'Student ID' : 'Email', 'Name', 'Average %'];
  exams.forEach(function (n) { header.push(n + ' %', n + ' pts'); });
  order.sort(function (a, b) { return (people[a].name || '~').toLowerCase() < (people[b].name || '~').toLowerCase() ? -1 : 1; });
  var rows = order.map(function (k) {
    var p = people[k], sum = 0, n = 0, row = [p.id, p.name, ''];
    exams.forEach(function (x, i) {
      var v = p.v[i];
      row.push(v ? v.pct : '', v ? v.pts : '');
      if (v && v.pct !== '') { sum += v.pct; n++; }
    });
    row[2] = n ? Math.round(sum / n * 10) / 10 : '';
    return row;
  });
  var sh = ss.getSheetByName(ALL_TAB) || ss.insertSheet(ALL_TAB);
  sh.clearContents();
  var data2 = [header].concat(rows), width = header.length;
  sh.getRange(1, 1, data2.length, width).setValues(data2);
  sh.getRange(1, 1, 1, width).setFontWeight('bold');
  sh.setFrozenRows(1);
  var note = data2.length + 2;
  sh.getRange(note, 1, 1, 1).setValues([['Colour scale on the percent columns: green = high, yellow = 50, red = 0 (Excel and Sheets conditional formatting).']]);
  if (rows.length) {
    var rules = [];
    for (var c = 3; c <= width; c += (c === 3 ? 1 : 2)) {
      rules.push(SpreadsheetApp.newConditionalFormatRule()
        .setGradientMinpointWithValue('#F8696B', SpreadsheetApp.InterpolationType.NUMBER, '0')
        .setGradientMidpointWithValue('#FFEB84', SpreadsheetApp.InterpolationType.NUMBER, '50')
        .setGradientMaxpointWithValue('#63BE7B', SpreadsheetApp.InterpolationType.NUMBER, '100')
        .setRanges([sh.getRange(2, c, rows.length, 1)]).build());
    }
    sh.setConditionalFormatRules(rules);
  }
  ss.setActiveSheet(sh);
  ss.moveActiveSheet(1);
  return true;
}

// ======================= exams saved to Drive (Exam Tool/Exams, one JSON file per exam) =======================

function examsDir_() { return folder_(folder_(null, ROOT_FOLDER), EXAMS_FOLDER); }

// copy without Blob values and without data: URLs (scan images stay on the device); n counts what was left out
function strip_(v, st, depth) {
  depth = depth || 0;
  if (typeof v === 'string') { if (v.length > 4 && v.substr(0, 5) === 'data:') { st.n++; return ''; } return v; }
  if (!v || typeof v !== 'object' || depth > 40) return v;
  if (Array.isArray(v)) return v.map(function (x) { return strip_(x, st, depth + 1); });
  var o = {};
  Object.keys(v).forEach(function (k) {
    if (k === 'blob') { st.n++; return; }
    o[k] = strip_(v[k], st, depth + 1);
  });
  return o;
}

function examMeta_(exam, students) {
  var stamp = Number(exam.updated) || 0;
  (students || []).forEach(function (s) { if (s && Number(s.updated) > stamp) stamp = Number(s.updated); });
  return { id: String(exam.id), title: String(exam.title || ''), course: String(exam.course || ''), date: String(exam.date || ''), version: String(exam.version || ''), updated: stamp, examUpdated: Number(exam.updated) || 0 };
}
function metaOf_(file) {
  var d = '';
  try { d = file.getDescription() || ''; } catch (e) { d = ''; }
  if (d.indexOf('examtool ') !== 0) return null;
  try { var m = JSON.parse(d.slice(9)); return m && m.id ? m : null; } catch (e) { return null; }
}
function examFileById_(dir, id) {
  var props = PropertiesService.getScriptProperties(), fid = props.getProperty('EXAMFILE_' + id);
  if (fid) {
    try { var f = DriveApp.getFileById(fid); if (!f.isTrashed()) { var m = metaOf_(f); if (m && m.id === id) return f; } } catch (e) { /* look it up */ }
  }
  var it = dir.getFiles();
  while (it.hasNext()) {
    var g = it.next(), gm = metaOf_(g);
    if (gm && gm.id === id) { props.setProperty('EXAMFILE_' + id, g.getId()); return g; }
  }
  return null;
}

function saveExam_(req) {
  var ex = req.exam;
  if (!ex || typeof ex !== 'object' || !ex.id) return { ok: false, error: 'exam with an id is required' };
  if (req.students !== undefined && !Array.isArray(req.students)) return { ok: false, error: 'students must be a list' };
  var st = { n: 0 };
  var students = strip_(req.students || [], st), scans = strip_(req.scans || [], st);
  var doc = { format: 'examtool-exam', version: 1, saved: Date.now(), exam: ex, students: students, scans: scans };
  var json = JSON.stringify(doc), examImages = false;
  if (json.length > MAX_EXAM_BYTES) { doc.exam = strip_(ex, st); doc.examImagesRemoved = true; examImages = true; json = JSON.stringify(doc); }
  if (json.length > MAX_EXAM_BYTES) return { ok: false, error: 'This exam is too large to save to Drive (' + (json.length / 1048576).toFixed(1) + ' MB; the limit is ' + (MAX_EXAM_BYTES / 1048576) + ' MB). It is saved on this device.' };
  var meta = examMeta_(doc.exam, students);
  var dir = examsDir_();
  var file = examFileById_(dir, meta.id);
  var base = examName_(ex), name = base + '.json';
  var clash = dir.getFilesByName(name);
  while (clash.hasNext()) { var c = clash.next(); if (!file || c.getId() !== file.getId()) { name = base + ' [' + meta.id + '].json'; break; } }
  if (file) { file.setContent(json); if (file.getName() !== name) file.setName(name); }
  else { file = dir.createFile(name, json, 'application/json'); }
  file.setDescription('examtool ' + JSON.stringify(meta));
  PropertiesService.getScriptProperties().setProperty('EXAMFILE_' + meta.id, file.getId());
  return { ok: true, id: meta.id, fileId: file.getId(), name: name, url: file.getUrl(), size: json.length, updated: meta.updated, stripped: st.n, examImagesRemoved: examImages, folder: dir.getUrl() };
}

function listExams_() {
  var dir = examsDir_(), out = [], it = dir.getFiles();
  while (it.hasNext()) {
    var f = it.next(), m = metaOf_(f);
    if (!m) continue;
    out.push({ id: m.id, fileId: f.getId(), title: m.title, course: m.course, date: m.date, version: m.version, updated: m.updated, examUpdated: m.examUpdated, size: f.getSize(), url: f.getUrl() });
  }
  out.sort(function (a, b) { return b.updated - a.updated; });
  var book = '';
  try { var bid = prop_('BOOK_ID'); if (bid) book = SpreadsheetApp.openById(bid).getUrl(); } catch (e) { book = ''; }
  return { ok: true, exams: out, gradebook: book, folder: dir.getUrl() };
}

function loadExam_(req) {
  var id = String(req.id || '');
  if (!id) return { ok: false, error: 'id is required' };
  var dir = examsDir_(), file = examFileById_(dir, id);
  if (!file) {   // a Drive file id: only files of the Exams folder
    var it = dir.getFiles();
    while (it.hasNext()) { var g = it.next(); if (g.getId() === id && metaOf_(g)) { file = g; break; } }
  }
  if (!file) return { ok: false, error: 'No saved exam with this id in Google Drive' };
  var doc;
  try { doc = JSON.parse(file.getBlob().getDataAsString()); } catch (e) { return { ok: false, error: 'The saved exam file could not be read' }; }
  if (!doc || !doc.exam) return { ok: false, error: 'The saved exam file is not an Exam Tool exam' };
  var m = metaOf_(file) || examMeta_(doc.exam, doc.students);
  return { ok: true, exam: doc.exam, students: doc.students || [], scans: doc.scans || [], updated: m.updated, saved: doc.saved || 0, examImagesRemoved: !!doc.examImagesRemoved };
}

// ======================= AI grading suggestions (Google Gemini API) =======================

var GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/';

function geminiKey_() {
  var k = PropertiesService.getScriptProperties().getProperty('GEMINI_KEY');
  if (!k) throw new Error('Script property GEMINI_KEY is not set (Project Settings > Script properties)');
  return k;
}

// List models that support generateContent. Returns { ok, models: ['gemini-2.5-flash-lite', ...] }
function aiModels_() {
  var key = geminiKey_();
  var names = [], pageToken = '', guard = 0;
  do {
    var url = GEMINI_BASE + 'models?pageSize=1000&key=' + encodeURIComponent(key) + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
    var res = UrlFetchApp.fetch(url, { method: 'get', muteHttpExceptions: true });
    var code = res.getResponseCode(), body = parseJson_(res.getContentText());
    if (code !== 200) return apiError_(code, body, res);
    (body.models || []).forEach(function (m) {
      var methods = m.supportedGenerationMethods || [];
      if (methods.indexOf('generateContent') >= 0) names.push(String(m.name || '').replace(/^models\//, ''));
    });
    pageToken = body.nextPageToken || '';
  } while (pageToken && ++guard < 10);
  return { ok: true, models: names };
}

var AI_RULES = [
  'You are assisting a teacher who grades handwritten answers on paper exams. Your grade is applied as a draft grade; the teacher can review and correct it before approving. Be fair: a student who knows the material must not lose points because the key lists fewer answers than the student gave or because the writing is in a different form.',
  'PRIORITY OF SOURCES: (1) TEACHER INSTRUCTIONS FOR THIS RUN, if given, override everything else below for this request. (2) A "## Teacher rules" section in the GRADING GUIDE, if present, is the teacher\'s standing rules and ranks next, above the rest of the guide. (3) The GRADING GUIDE and the CLASS CONTEXT are the standard for what is correct, what is accepted and how points are split. (4) The key image / typed key and rubric. (5) Your own subject knowledge.',
  'If an ANSWER KEY AND RUBRIC image is given, it is the teacher\'s own key copy of this answer box: it contains the model answer and the grading rubric (points per element). Read it first and grade the student answer against it; it takes precedence over any typed answer key or rubric. Award points only for what the student wrote in the student image, never for the content of the key image itself.',
  'Grade ONLY what is actually written or drawn in the answer image. Do not give credit for ideas the student did not write, and do not guess or infer text you cannot read.',
  'ANY CORRECT ANSWER COUNTS. A key list is a set of examples, not the only accepted answers. When the question asks for "N differences", "N examples", "N steps", "name N ..." and the student gives N correct items, give full credit even if some or all of them are not on the key. Use your biochemistry and chemistry knowledge and the grading guide to decide whether an item is correct. Accept the class\'s wording, standard textbook wording and any equivalent wording, spelling variants and abbreviations. Never mark a correct statement wrong because it is not in the key.',
  'READ DRAWINGS AS MEANING. Arrows, labels, boxes, diagrams, tables and sketches carry meaning: an arrow pointing into a process (for example "endothermic -> energy in", or energy drawn entering the system) means energy enters; an arrow pointing out means energy is released. Interpret what the student drew and wrote together before deciding that something is missing. Do not give 0 because you could not see a sentence when a labelled arrow or diagram shows the idea.',
  'DISTRIBUTE POINTS EVENLY. Split the maximum points evenly across the rubric elements (for example 5 points over 5 required items is 1 point each; 10 points over 5 parts is 2 each), unless the key, the rubric or the grading guide states a different split. Do not give one element most of the points and do not take off more than the element is worth. points must equal the sum of rubricItems earned, between 0 and the maximum, in steps of 0.5.',
  'SETUP CREDIT. When the student uses the correct method, equation or setup and substitutes the right numbers or values and only the final number, rounding or unit is wrong, they keep most of the credit: award the share of the points given as SETUP CREDIT in the POLICY line (default 80 percent of the points for that part) and take off only the final-answer portion. Do not cut such an answer in half. A wrong equation or wrong setup does not get setup credit.',
  'ATTEMPT CREDIT. The teacher told students that anything written earns some credit. Any answer with writing or a drawing that is not blank earns at least the ATTEMPT CREDIT points shown in the POLICY line, even if it is entirely wrong. Never give a non-blank attempt 0.',
  'BLANK ANSWERS GET 0. If the answer box is empty (no writing, no drawing, only printed labels, stray marks or smudges), or crossed out entirely, or completely unreadable, set verdict="blank", legible=false, points=0, confidence="low", feedback="" and comment="". A blank answer never gets attempt credit. Do not describe a blank box as incomplete.',
  'verdict: "correct" when the answer earns full or essentially full credit; "partial" when some required elements are right and some are missing or wrong; "wrong" when the content is incorrect or does not answer the question; "blank" only for an empty or unreadable box. An answer that is complete but wrong is "wrong", never "incomplete". Do not call an answer incomplete unless required elements are really missing, and then name them.',
  'feedback: when verdict is "partial" or "wrong", one short note to the student of at most about 25 words that says exactly what is wrong or missing AND gives the correct word, equation, unit, value or fact they missed (for example "Product is NADH, not NAD+; the unit is kJ/mol."). Be specific to this answer. NEVER write the bare phrase "Incomplete answer" or "Show your work" as feedback. When verdict is "correct", feedback may be empty. When blank, feedback is empty.',
  'Use the rubric (from the key image and/or the typed rubric): award each rubric element only when it is clearly present, and give each rubricItems entry a short note (a few words) saying why it earned or lost its points.',
  'Be aware of chemistry and biochemistry notation: subscripts and superscripts (H2O, Ca2+, 10^-5), charges, arrows (->, <=>), states (s), (l), (g), (aq), significant figures, units, structural sketches, graphs with labelled axes. Accept equivalent correct notation; check units and balancing when the rubric asks for them.',
  'comment: one short sentence in the teacher\'s voice addressed to the student (at most about 12 words). If one of the preset comments fits, use it exactly, word for word. Never use "Incomplete answer".',
  'marks: always return an empty list. The app places its own check or cross.',
  'confidence: "high" only when the handwriting is clear and the rubric applies unambiguously; otherwise "medium" or "low".',
  'The teacher-graded examples (if any) show how this teacher applies the rubric; match their strictness.',
  'GRADING GUIDE (if given) is the teacher\'s document for this exam: what full credit looks like, all acceptable answers and alternatives, common errors and what they cost, how partial credit is split. CLASS CONTEXT (if given) is what the teacher taught for this question. Treat both as the standard: accept answers that match them (also in the class\'s own wording or order), do not require details the class did not cover, and do not give credit for statements that contradict them. Where the guide lists acceptable answers, any other answer that is correct in the subject still counts.'
].join('\n');

var AI_SCHEMA = {
  type: 'OBJECT',
  properties: {
    verdict: { type: 'STRING', enum: ['correct', 'partial', 'wrong', 'blank'] },
    points: { type: 'NUMBER' },
    rubricItems: { type: 'ARRAY', items: { type: 'OBJECT', properties: { item: { type: 'STRING' }, earned: { type: 'NUMBER' }, max: { type: 'NUMBER' }, note: { type: 'STRING' } }, required: ['item', 'earned', 'max'] } },
    feedback: { type: 'STRING' },
    comment: { type: 'STRING' },
    legible: { type: 'BOOLEAN' },
    confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
    marks: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      type: { type: 'STRING', enum: ['check', 'cross', 'circle', 'underline'] },
      x: { type: 'NUMBER' }, y: { type: 'NUMBER' }, w: { type: 'NUMBER' }, h: { type: 'NUMBER' } }, required: ['type', 'x', 'y'] } }
  },
  required: ['verdict', 'points', 'rubricItems', 'feedback', 'comment', 'legible', 'confidence']
};

// attempt credit in points: fraction of max, rounded down to 0.5, at least 0.5 when max > 0
function policy_(p) {
  p = p && typeof p === 'object' ? p : {};
  var a = Number(p.attemptCredit), s = Number(p.setupCredit);
  if (!isFinite(a) || a < 0) a = 0.1;
  if (!isFinite(s) || s < 0) s = 0.8;
  return { attemptCredit: Math.min(1, a), setupCredit: Math.min(1, s) };
}
function attemptPoints_(max, pol) {
  if (!(max > 0)) return 0;
  var v = Math.floor(max * pol.attemptCredit * 2) / 2;
  return Math.min(max, Math.max(0.5, v));
}

function aiGrade_(req) {
  var key = geminiKey_();
  var model = String(req.model || '').replace(/^models\//, '');
  if (!/^[\w.\-]+$/.test(model)) return { ok: false, error: 'No valid model name given' };
  if (!req.imageB64) return { ok: false, error: 'imageB64 (the answer box image) is required' };
  var max = Math.max(0, Number(req.maxPoints) || 0);
  var gemma = /gemma/i.test(model);
  var presets = (req.presetComments || []).map(String).filter(function (c) { return c.trim(); }).slice(0, 30);
  var keyImg = req.keyImageB64 ? String(req.keyImageB64) : '';
  var pol = policy_(req.policy), attempt = attemptPoints_(max, pol);
  var guide = String(req.guide || '').trim().slice(0, 30000), instr = String(req.instructions || '').trim().slice(0, 2000);
  var ctx = [
    'QUESTION: ' + String(req.prompt || '(not given)'),
    'MAXIMUM POINTS: ' + max,
    'ANSWER KEY / MODEL ANSWER: ' + (String(req.answerKey || '').trim() || (keyImg ? '(see the ANSWER KEY AND RUBRIC image)' : '(none given; use your subject knowledge)')),
    'RUBRIC: ' + (String(req.rubric || '').trim() || (keyImg ? '(see the ANSWER KEY AND RUBRIC image)' : '(none given; award points for correctness and completeness)')),
    'PRESET COMMENTS: ' + (presets.length ? presets.map(function (c) { return '"' + c + '"'; }).join('; ') : '(none)'),
    'CLASS CONTEXT (what was taught in class): ' + (String(req.context || '').trim().slice(0, 8000) || '(none given)'),
    'POLICY: ATTEMPT CREDIT = ' + attempt + ' points (the minimum for any non-blank answer); SETUP CREDIT = ' + Math.round(pol.setupCredit * 100) + ' percent of the points for a part whose method, equation and setup are correct but whose final answer is wrong; a blank answer gets 0.'
  ].join('\n');
  var parts = [];
  if (gemma) parts.push({ text: AI_RULES + '\n\nReply with ONLY one JSON object, no other text, with exactly these keys: ' +
    '{"verdict": "correct"|"partial"|"wrong"|"blank", "points": number, "rubricItems": [{"item": string, "earned": number, "max": number, "note": string}], "feedback": string, "comment": string, "legible": boolean, ' +
    '"confidence": "high"|"medium"|"low", "marks": []}' });
  if (instr) parts.push({ text: 'TEACHER INSTRUCTIONS FOR THIS RUN (these override every other rule and the guide):\n' + instr });
  if (guide) parts.push({ text: 'GRADING GUIDE (the teacher\'s standard for this exam; use the section for this question; a "## Teacher rules" section here has top priority after the teacher instructions):\n' + guide });
  parts.push({ text: ctx });
  (req.examples || []).slice(0, 4).forEach(function (ex, i) {
    if (!ex || !ex.imageB64) return;
    parts.push({ text: 'TEACHER-GRADED EXAMPLE ' + (i + 1) + ': the teacher gave ' + Number(ex.points) + ' / ' + max + ' points' + (ex.comment ? ' with the comment "' + String(ex.comment) + '"' : '') + '.' });
    parts.push({ inline_data: { mime_type: 'image/jpeg', data: String(ex.imageB64) } });
  });
  if (keyImg) {
    parts.push({ text: 'ANSWER KEY AND RUBRIC written by the teacher (image of the teacher\'s key copy of this answer box: the model answer and the points for each rubric element). This is NOT the student answer:' });
    parts.push({ inline_data: { mime_type: 'image/jpeg', data: keyImg } });
  }
  parts.push({ text: 'STUDENT ANSWER TO GRADE (image of the student\'s answer box only; grade this image against the answer key and rubric):' });
  parts.push({ inline_data: { mime_type: 'image/jpeg', data: String(req.imageB64) } });

  var body = { contents: [{ role: 'user', parts: parts }], generationConfig: { temperature: 0 } };
  if (!gemma) {
    body.systemInstruction = { parts: [{ text: AI_RULES }] };
    body.generationConfig.responseMimeType = 'application/json';
    body.generationConfig.responseSchema = AI_SCHEMA;
  }
  var res = UrlFetchApp.fetch(GEMINI_BASE + 'models/' + model + ':generateContent?key=' + encodeURIComponent(key), {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true
  });
  var code = res.getResponseCode(), data = parseJson_(res.getContentText());
  if (code !== 200) return apiError_(code, data, res);
  if (data.promptFeedback && data.promptFeedback.blockReason) return { ok: false, error: 'Gemini blocked the request: ' + data.promptFeedback.blockReason };
  var cand = (data.candidates || [])[0];
  var text = cand && cand.content && cand.content.parts ? cand.content.parts.map(function (p) { return p.text || ''; }).join('') : '';
  if (!text) return { ok: false, error: 'Gemini returned no answer' + (cand && cand.finishReason ? ' (finish reason ' + cand.finishReason + ')' : '') };
  var obj = extractJson_(text);
  if (!obj) return { ok: false, error: 'Could not read JSON from the model reply: ' + text.slice(0, 160) };
  return { ok: true, result: normalizeAi_(obj, max, pol), usage: data.usageMetadata || null, model: model };
}

// ======================= grading guide from the exam questions and the class material =======================
var GUIDE_RULES = [
  'You write a grading guide (markdown) that a grader or an AI teaching assistant will use to grade handwritten answers on one exam fairly. You receive the exam title, course, the written questions with their maximum points, key and rubric, and the class material text (chapter notes, slides, lists, terms taught).',
  'Use "## Q<n>" for each question (n = the question number given), in the order given, then these items in short bullet lists:',
  '- Full credit: what a full-credit answer contains.',
  '- Acceptable answers: ALL acceptable answers and alternative wordings, from the class material and your subject knowledge. For questions that ask for "N differences", "N examples", "N steps" or similar, give a LONG list (at least twice N items when the subject has that many) and say that the key list is only examples and any other correct item earns the point. Include accepted notation, synonyms, abbreviations and diagrams or arrows that show the same idea.',
  '- Common errors: typical wrong answers and how many points each costs.',
  '- Partial credit: the steps and how the points are split. Split the maximum evenly across the required elements unless the key says otherwise. For calculations: correct equation, correct setup with the right numbers, correct final answer with units; correct method with only a wrong final number keeps most of the credit (about 80 percent).',
  '- Attempt and blank: any non-blank attempt earns the attempt credit (0.5 of 5 points, 1 of 10 points); a blank answer earns 0.',
  '- Show when wrong: the exact correct answer (word, equation, unit or value) the feedback should give the student.',
  'Start the guide with a short "# Grading guide" title line and a "## General rules" section: accept any correct answer even if not listed; read arrows, labels and diagrams as meaning; distribute points evenly; setup credit; attempt credit; blank gets 0; feedback names what is wrong and gives the correct answer; complete but wrong is wrong, not incomplete.',
  'Stay faithful to the class material: use its terms and examples, do not require content it does not cover, and do not contradict it. Do not invent questions. Plain text and markdown only, no tables.'
].join('\n');

var GUIDE_SCHEMA = { type: 'OBJECT', properties: { guide: { type: 'STRING' } }, required: ['guide'] };

function aiGuide_(req) {
  var key = geminiKey_();
  var model = String(req.model || '').replace(/^models\//, '');
  if (!/^[\w.\-]+$/.test(model)) return { ok: false, error: 'No valid model name given' };
  var qs = (Array.isArray(req.questions) ? req.questions : []).slice(0, 120).filter(function (q) { return q && String(q.prompt || '').trim(); });
  if (!qs.length) return { ok: false, error: 'questions are required' };
  var gemma = /gemma/i.test(model);
  var lines = qs.map(function (q, i) {
    var n = String(q.n === undefined || q.n === null || q.n === '' ? (i + 1) : q.n);
    return ['Q' + n + ' (' + (Number(q.max) || 0) + ' points)', 'QUESTION: ' + String(q.prompt).trim().slice(0, 1500),
      'KEY: ' + (String(q.key || '').trim().slice(0, 1500) || '(none)'), 'RUBRIC: ' + (String(q.rubric || '').trim().slice(0, 1000) || '(none)')].join('\n');
  });
  var parts = [];
  if (gemma) parts.push({ text: GUIDE_RULES + '\n\nReply with ONLY one JSON object, no other text: {"guide": string}' });
  parts.push({ text: 'WRITE THE GRADING GUIDE FOR THIS EXAM.\nEXAM: ' + String(req.title || '(untitled)').slice(0, 200) + '\nCOURSE: ' + String(req.course || '(not given)').slice(0, 200) +
    '\nNUMBER OF WRITTEN QUESTIONS: ' + qs.length + '\n\nWRITTEN QUESTIONS:\n' + lines.join('\n\n') +
    '\n\nCLASS MATERIAL (what was taught in class):\n' + (String(req.context || '').trim().slice(0, 60000) || '(none given; use your subject knowledge)') });
  var body = { contents: [{ role: 'user', parts: parts }], generationConfig: { temperature: 0.2 } };
  if (!gemma) {
    body.systemInstruction = { parts: [{ text: GUIDE_RULES }] };
    body.generationConfig.responseMimeType = 'application/json';
    body.generationConfig.responseSchema = GUIDE_SCHEMA;
    body.generationConfig.maxOutputTokens = 32000;
  }
  var res = UrlFetchApp.fetch(GEMINI_BASE + 'models/' + model + ':generateContent?key=' + encodeURIComponent(key), {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true
  });
  var code = res.getResponseCode(), data = parseJson_(res.getContentText());
  if (code !== 200) return apiError_(code, data, res);
  if (data.promptFeedback && data.promptFeedback.blockReason) return { ok: false, error: 'Gemini blocked the request: ' + data.promptFeedback.blockReason };
  var cand = (data.candidates || [])[0];
  var text = cand && cand.content && cand.content.parts ? cand.content.parts.map(function (p) { return p.text || ''; }).join('') : '';
  if (!text) return { ok: false, error: 'Gemini returned no answer' + (cand && cand.finishReason ? ' (finish reason ' + cand.finishReason + ')' : '') };
  var obj = extractJson_(text), guide = obj && typeof obj.guide === 'string' ? obj.guide.trim() : '';
  if (!guide) return { ok: false, error: 'Could not read a guide from the model reply' + (cand && cand.finishReason === 'MAX_TOKENS' ? ' (reply too long: try fewer questions or less class material)' : '') + ': ' + text.slice(0, 160) };
  return { ok: true, guide: guide.slice(0, 60000), usage: data.usageMetadata || null, model: model, truncated: !!(cand && cand.finishReason === 'MAX_TOKENS') };
}

// ======================= AI proposal of an answer key from the students' written work =======================

var KEY_RULES = [
  'You help a teacher build the answer key for a written (short-answer) exam question from the students\' own handwritten answers. The teacher will read, edit and confirm your proposal before anything is graded.',
  'You receive the question, the maximum points, an optional typed answer from the teacher, and several images of different students\' answer boxes (the strongest answers are sent first).',
  'Propose the CORRECT model answer using your subject knowledge, the question text and what the best answers have in common. Do not copy mistakes, and do not simply repeat the most common answer when it is wrong. When the teacher typed an answer, keep it and only complete what is missing.',
  'answer: the model answer in plain text, complete but short (at most about 80 words). Use chemistry and biochemistry notation as plain text: H2O, Ca2+, 10^-5, ->, <=>.',
  'rubric: 2 to 6 elements a grader can check, each with a short item text and its points. The points must add up to exactly the maximum points, in steps of 0.5.',
  'confidence: "high" only when the question and the answers agree on one clear correct answer; "medium" when the answer is right in substance but details (units, numbers, wording) are uncertain or the handwriting was hard to read; "low" when the students disagree, the question is ambiguous, or you could not read the answers.',
  'note: one short sentence for the teacher about what you based the answer on or what to check (for example "3 of 4 readable answers use the Henderson-Hasselbalch equation").'
].join('\n');

var KEY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    answer: { type: 'STRING' },
    rubric: { type: 'ARRAY', items: { type: 'OBJECT', properties: { item: { type: 'STRING' }, points: { type: 'NUMBER' } }, required: ['item', 'points'] } },
    confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
    note: { type: 'STRING' }
  },
  required: ['answer', 'rubric', 'confidence', 'note']
};

function aiKey_(req) {
  var key = geminiKey_();
  var model = String(req.model || '').replace(/^models\//, '');
  if (!/^[\w.\-]+$/.test(model)) return { ok: false, error: 'No valid model name given' };
  var images = (req.images || []).map(String).filter(function (s) { return s; }).slice(0, 6);
  if (!images.length) return { ok: false, error: 'images (student answer boxes) are required' };
  var max = Math.max(0, Number(req.maxPoints) || 0);
  var gemma = /gemma/i.test(model);
  var parts = [];
  if (gemma) parts.push({ text: KEY_RULES + '\n\nReply with ONLY one JSON object, no other text: {"answer": string, "rubric": [{"item": string, "points": number}], "confidence": "high"|"medium"|"low", "note": string}' });
  parts.push({ text: [
    'PROPOSE A MODEL ANSWER AND RUBRIC FOR THIS QUESTION.',
    'QUESTION: ' + String(req.prompt || '(not given)'),
    'MAXIMUM POINTS: ' + max,
    'TEACHER TYPED ANSWER: ' + (String(req.typedKey || '').trim() || '(none)'),
    'CLASS CONTEXT (what was taught in class; the answer must follow it): ' + (String(req.context || '').trim().slice(0, 8000) || '(none given)'),
    'NUMBER OF STUDENT ANSWER IMAGES: ' + images.length
  ].join('\n') });
  images.forEach(function (b64, i) {
    parts.push({ text: 'STUDENT ANSWER ' + (i + 1) + ' of ' + images.length + ' (a different student each time):' });
    parts.push({ inline_data: { mime_type: 'image/jpeg', data: b64 } });
  });
  var body = { contents: [{ role: 'user', parts: parts }], generationConfig: { temperature: 0 } };
  if (!gemma) {
    body.systemInstruction = { parts: [{ text: KEY_RULES }] };
    body.generationConfig.responseMimeType = 'application/json';
    body.generationConfig.responseSchema = KEY_SCHEMA;
  }
  var res = UrlFetchApp.fetch(GEMINI_BASE + 'models/' + model + ':generateContent?key=' + encodeURIComponent(key), {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true
  });
  var code = res.getResponseCode(), data = parseJson_(res.getContentText());
  if (code !== 200) return apiError_(code, data, res);
  if (data.promptFeedback && data.promptFeedback.blockReason) return { ok: false, error: 'Gemini blocked the request: ' + data.promptFeedback.blockReason };
  var cand = (data.candidates || [])[0];
  var text = cand && cand.content && cand.content.parts ? cand.content.parts.map(function (p) { return p.text || ''; }).join('') : '';
  if (!text) return { ok: false, error: 'Gemini returned no answer' + (cand && cand.finishReason ? ' (finish reason ' + cand.finishReason + ')' : '') };
  var obj = extractJson_(text);
  if (!obj) return { ok: false, error: 'Could not read JSON from the model reply: ' + text.slice(0, 160) };
  return { ok: true, result: normalizeKey_(obj, max), usage: data.usageMetadata || null, model: model };
}

function normalizeKey_(o, max) {
  var items = (Array.isArray(o.rubric) ? o.rubric : []).slice(0, 8).map(function (r) {
    return { item: String((r && r.item) || '').trim().slice(0, 200), points: half_(r && r.points, max || 100) };
  }).filter(function (r) { return r.item; });
  // the points of the elements must add up to the maximum: put the difference on the last element
  if (items.length && max) {
    var sum = items.reduce(function (a, r) { return a + r.points; }, 0), last = items[items.length - 1];
    if (sum !== max) last.points = Math.max(0, Math.round((last.points + max - sum) * 2) / 2);
  }
  var conf = ['high', 'medium', 'low'].indexOf(o.confidence) >= 0 ? o.confidence : 'low';
  var answer = String(o.answer || '').trim().slice(0, 1200);
  return { answer: answer, rubric: items, confidence: answer ? conf : 'low', note: String(o.note || '').trim().slice(0, 240) };
}

// ======================= AI reading of a teacher's exam document =======================

var EXTRACT_RULES = [
  'You copy exam questions from a teacher\'s document into a structured list so they can be printed on a bubble-sheet exam.',
  'Copy every question VERBATIM: the exact wording, numbers, units and punctuation of the document. Do not rewrite, shorten, summarize, correct, translate or reorder anything. Do not invent questions and do not add questions that are not in the document. Do not answer the questions.',
  'Superscripts and subscripts: write raised text as ^{..} and lowered text as _{..}, exactly as printed: 10^{−3}, H_{2}O, Ca^{2+}, SO_{4}^{2−}, cm^{3}, 1s^{2}2s^{2}. Look at the page images to see which characters are raised or lowered; the text layer alone does not show it. Characters that are already superscript or subscript symbols in the text (such as ⁻ ¹ ₂) may stay as they are.',
  'Keep every other symbol as printed (×, −, ÷, →, ⇌, ±, °, Greek letters, (aq), units, significant figures). Join lines that only wrap; keep a line break only where the document starts a new line on purpose (for example an equation on its own line).',
  'mc: multiple-choice questions in document order. stem = the question text without its number. choices = the answer choices in order, WITHOUT their letter labels (no "A.", "b)"). Keep all choices, even if there are more than 5. Every labelled choice is its own element: never merge two choices into one, never split one choice into two, never drop a choice. Choices printed side by side or in two columns are still listed in letter order (A, B, C, D).',
  'number = the question number exactly as printed, even when the document repeats or skips a number. Never renumber.',
  'Figures: the request lists the pictures and drawings found in the PDF by id (F1, F2, ...). For each question, stemFigures = the ids of figures that belong to the question text, and choiceFigures = [{choice: 0-based choice index, figure: id}] for choices that are (or contain) a picture. A choice that is only a picture has the text "" (empty). Use only the listed ids; never describe a figure in words instead.',
  'correct = the 0-based index of the correct choice ONLY if the document marks it (a circled letter or choice, an asterisk, "(correct)", a bold, coloured, highlighted or underlined choice, an "Answer: C" line, or an answer key list). If the correct answer is not marked in the document, set correct to null. Never work out the answer yourself.',
  'A teacher\'s KEY copy has the answers written into it, often in another colour (blue, red) or by hand: text, letters on blanks and drawings after a written question are its key (model answer), never part of its prompt. Put them in key; prompt holds only what the student reads. A question with parts (a, b, c) and answer space under each part is ONE sa question whose prompt lists the parts. A matching list with blanks ("____ Phospholipid head") is ONE sa question: prompt = the list with empty blanks, key = each item with its letter.',
  'points = the points printed for the question (for example "(2 pts)"), otherwise omit it. number = the question number as printed.',
  'sa: written / short-answer / essay questions in document order. prompt = the question text WITHOUT its number (never start the prompt with "21." or "Q21"). points, key (model answer), rubric and lines (answer-box height) only when the document gives them; otherwise omit them.',
  'Ignore names/ID lines, page headers and footers, and general directions. title = the exam title if the document shows one.',
  'The document may arrive in several parts; this request holds one part. A question cut off at the start or end of a part: copy the part that is present.'
].join('\n');

var EXTRACT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    mc: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      number: { type: 'STRING' }, stem: { type: 'STRING' }, choices: { type: 'ARRAY', items: { type: 'STRING' } },
      correct: { type: 'INTEGER', nullable: true }, points: { type: 'NUMBER' },
      stemFigures: { type: 'ARRAY', items: { type: 'STRING' } },
      choiceFigures: { type: 'ARRAY', items: { type: 'OBJECT', properties: { choice: { type: 'INTEGER' }, figure: { type: 'STRING' } }, required: ['choice', 'figure'] } } },
      required: ['number', 'stem', 'choices', 'correct'] } },
    sa: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      number: { type: 'STRING' }, prompt: { type: 'STRING' }, points: { type: 'NUMBER' }, key: { type: 'STRING' },
      rubric: { type: 'STRING' }, lines: { type: 'INTEGER' } }, required: ['prompt'] } }
  },
  required: ['mc', 'sa']
};

function aiExtract_(req) {
  var key = geminiKey_();
  var model = String(req.model || '').replace(/^models\//, '');
  if (!/^[\w.\-]+$/.test(model)) return { ok: false, error: 'No valid model name given' };
  var text = String(req.text || '');
  var images = (req.images || []).map(String).filter(function (s) { return s; }).slice(0, 8);
  if (!text.trim() && !images.length) return { ok: false, error: 'text or images are required' };
  if (text.length > 60000) return { ok: false, error: 'text is too long for one request (max 60000 characters); send it in parts' };
  var gemma = /gemma/i.test(model);
  var part = Number(req.part) || 1, parts = Number(req.parts) || 1;
  var p = [];
  if (gemma) p.push({ text: EXTRACT_RULES + '\n\nReply with ONLY one JSON object, no other text: {"title": string, "mc": [{"number": string, "stem": string, "choices": [string], "correct": number|null, "points": number, "stemFigures": [string], "choiceFigures": [{"choice": number, "figure": string}]}], ' +
    '"sa": [{"number": string, "prompt": string, "points": number, "key": string, "rubric": string, "lines": number}]}' });
  var figures = (req.figures || []).slice(0, 200).map(function (f) { return f && f.id ? String(f.id) + ': ' + String(f.where || '').slice(0, 160) : ''; }).filter(String);
  if (figures.length) p.push({ text: 'FIGURES FOUND IN THE PDF (refer to them only by these ids):\n' + figures.join('\n') });
  if (text.trim()) p.push({ text: 'EXAM DOCUMENT TEXT (part ' + part + ' of ' + parts + '):\n' + text });
  images.forEach(function (b64, i) {
    p.push({ text: 'EXAM PAGE IMAGE ' + (i + 1) + ' of ' + images.length + ' (part ' + part + ' of ' + parts + '):' });
    p.push({ inline_data: { mime_type: 'image/jpeg', data: b64 } });
  });
  var body = { contents: [{ role: 'user', parts: p }], generationConfig: { temperature: 0 } };
  if (!gemma) {
    body.systemInstruction = { parts: [{ text: EXTRACT_RULES }] };
    body.generationConfig.responseMimeType = 'application/json';
    body.generationConfig.responseSchema = EXTRACT_SCHEMA;
  }
  var res = UrlFetchApp.fetch(GEMINI_BASE + 'models/' + model + ':generateContent?key=' + encodeURIComponent(key), {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true
  });
  var code = res.getResponseCode(), data = parseJson_(res.getContentText());
  if (code !== 200) return apiError_(code, data, res);
  if (data.promptFeedback && data.promptFeedback.blockReason) return { ok: false, error: 'Gemini blocked the request: ' + data.promptFeedback.blockReason };
  var cand = (data.candidates || [])[0];
  var out = cand && cand.content && cand.content.parts ? cand.content.parts.map(function (x) { return x.text || ''; }).join('') : '';
  if (!out) return { ok: false, error: 'Gemini returned no answer' + (cand && cand.finishReason ? ' (finish reason ' + cand.finishReason + ')' : '') };
  var obj = extractJson_(out);
  if (!obj) return { ok: false, error: 'Could not read JSON from the model reply' + (cand && cand.finishReason === 'MAX_TOKENS' ? ' (reply too long: try a shorter document part)' : '') + ': ' + out.slice(0, 160) };
  return { ok: true, result: normalizeExtract_(obj), usage: data.usageMetadata || null, model: model, truncated: !!(cand && cand.finishReason === 'MAX_TOKENS') };
}

function normalizeExtract_(o) {
  var str = function (v) { return v === null || v === undefined ? '' : String(v).trim(); };
  var num = function (v) { v = Number(v); return isFinite(v) && v > 0 ? v : null; };
  var mc = (Array.isArray(o.mc) ? o.mc : []).map(function (q) {
    var ch = (Array.isArray(q && q.choices) ? q.choices : []).map(str);
    // strip letter labels only when every choice carries the next letter in order ("A. ..", "B. ..")
    var labelled = ch.length > 1 && ch.every(function (c, i) { return new RegExp('^\\(?' + 'ABCDEFGH'.charAt(i) + '\\s*[.)]\\s', 'i').test(c); });
    if (labelled) ch = ch.map(function (c) { return c.replace(/^\(?[A-H]\s*[.)]\s*/i, ''); });
    var c = q && q.correct;
    c = (c === null || c === undefined || c === '' || !isFinite(Number(c))) ? null : Math.round(Number(c));
    if (c !== null && (c < 0 || c >= ch.length)) c = null;
    var sf = (Array.isArray(q && q.stemFigures) ? q.stemFigures : []).map(str).filter(function (x) { return /^F\d+$/.test(x); });
    var cf = (Array.isArray(q && q.choiceFigures) ? q.choiceFigures : []).filter(function (x) { return x && /^F\d+$/.test(str(x.figure)) && Number(x.choice) >= 0 && Number(x.choice) < ch.length; })
      .map(function (x) { return { choice: Math.round(Number(x.choice)), figure: str(x.figure) }; });
    return { number: str(q && q.number), stem: str(q && q.stem), choices: ch, correct: c, points: num(q && q.points), stemFigures: sf, choiceFigures: cf };
  });
  var sa = (Array.isArray(o.sa) ? o.sa : []).map(function (q) {
    var l = Math.round(Number(q && q.lines));
    return { number: str(q && q.number), prompt: str(q && q.prompt), points: num(q && q.points), key: str(q && q.key), rubric: str(q && q.rubric), lines: isFinite(l) && l > 0 ? Math.min(28, l) : null };
  });
  return { title: str(o.title), mc: mc, sa: sa };
}

function parseJson_(t) { try { return JSON.parse(t); } catch (e) { return {}; } }

// Robust JSON extraction for models without a JSON mode (Gemma): strips code fences and prose around the object
function extractJson_(text) {
  var t = String(text).replace(/```(?:json)?/gi, '').trim();
  try { return JSON.parse(t); } catch (e) { /* continue */ }
  var start = t.indexOf('{');
  while (start >= 0) {
    var depth = 0, inStr = false, esc = false;
    for (var i = start; i < t.length; i++) {
      var c = t.charAt(i);
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        try { return JSON.parse(t.slice(start, i + 1)); } catch (e2) { break; }
      }
    }
    start = t.indexOf('{', start + 1);
  }
  return null;
}

function clamp01_(v) { v = Number(v); return isFinite(v) ? Math.max(0, Math.min(1, v)) : 0; }
function half_(v, max) { v = Number(v); if (!isFinite(v)) v = 0; return Math.max(0, Math.min(max, Math.round(v * 2) / 2)); }

function normalizeAi_(o, max, policy) {
  o = o || {};
  var pol = policy_(policy), attempt = attemptPoints_(max, pol);
  var verdict = ['correct', 'partial', 'wrong', 'blank'].indexOf(o.verdict) >= 0 ? o.verdict : '';
  var blank = verdict === 'blank' || o.legible === false;
  var conf = ['high', 'medium', 'low'].indexOf(o.confidence) >= 0 ? o.confidence : 'low';
  var items = (Array.isArray(o.rubricItems) ? o.rubricItems : []).slice(0, 12).map(function (r) {
    var m = Math.max(0, Number(r && r.max) || 0);
    var it = { item: String((r && r.item) || '').slice(0, 160), earned: Math.max(0, Math.min(m || max, Number(r && r.earned) || 0)), max: m };
    var note = String((r && r.note) || '').trim().slice(0, 80);
    if (note) it.note = note;
    return it;
  });
  if (blank) {
    return { points: 0, verdict: 'blank', rubricItems: items, comment: '', feedback: '', legible: false, confidence: 'low', marks: [] };
  }
  var points = Math.max(half_(o.points, max), attempt);
  if (!verdict) verdict = points >= max ? 'correct' : (points > attempt ? 'partial' : 'wrong');
  var feedback = String(o.feedback || '').trim().slice(0, 240), comment = String(o.comment || '').trim().slice(0, 200);
  var bare = function (t) { return /^\s*incomplete(\s+answer)?\s*[.!]?\s*$/i.test(t); };
  var missing = '';
  if (verdict !== 'correct') {
    var missed = items.filter(function (r) { return r.earned < r.max; }).map(function (r) { return r.item.replace(/[.\s]+$/, ''); }).filter(String);
    missing = missed.length ? ('Missing or wrong: ' + missed.join('; ')).slice(0, 240) : 'Not correct. Compare with the answer key.';
  }
  if (bare(feedback) || (!feedback && verdict !== 'correct')) feedback = missing;
  if (bare(comment)) comment = feedback ? feedback.slice(0, 200) : '';
  return { points: points, verdict: verdict, rubricItems: items, comment: comment, feedback: feedback, legible: true, confidence: conf, marks: [] };
}

function apiError_(code, body, res) {
  var err = (body && body.error) || {};
  var msg = err.message || ('HTTP ' + code);
  if (code === 429) {
    var retry = 0;
    (err.details || []).forEach(function (d) {
      if (d && /RetryInfo/.test(d['@type'] || '') && d.retryDelay) retry = parseFloat(d.retryDelay) || retry;
    });
    if (!retry) { var h = res.getHeaders ? res.getHeaders() : {}; retry = parseFloat(h['Retry-After'] || h['retry-after']) || 30; }
    var daily = /PerDay|per day|daily/i.test(JSON.stringify(err.details || []) + ' ' + msg);
    return { ok: false, rateLimited: true, dailyQuota: daily, retryAfter: Math.ceil(retry), error: 'Gemini rate limit: ' + msg };
  }
  if (code === 400 && /API key not valid/i.test(msg)) return { ok: false, error: 'GEMINI_KEY is not a valid API key' };
  return { ok: false, status: code, error: 'Gemini error ' + code + ': ' + msg };
}


// ======================= AI reading of the handwritten name on page 1 =======================
// { action: 'aiName', model, imageB64 (the name line), names: [roster names] } -> { ok, result: { name, match, confidence } }
var NAME_SCHEMA = { type: 'OBJECT', properties: { name: { type: 'STRING' }, match: { type: 'STRING' }, confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] } }, required: ['name', 'match', 'confidence'] };
function aiName_(req) {
  var key = geminiKey_();
  var model = String(req.model || '').replace(/^models\//, '');
  if (!/^[\w.\-]+$/.test(model)) return { ok: false, error: 'No valid model name given' };
  if (!req.imageB64) return { ok: false, error: 'imageB64 (the name line) is required' };
  var names = (req.names || []).map(String).filter(function (n) { return n.trim(); }).slice(0, 300);
  var gemma = /gemma/i.test(model);
  var rules = 'Read the handwritten student name on this exam name line. name: the name exactly as written (empty if nothing is written). ' +
    'match: if a CLASS ROSTER is given, the one roster entry (copied exactly) that is this student, allowing for nicknames, missing first or last name, initials and spelling slips; empty when no entry clearly fits. ' +
    'confidence: "high" when the writing is clear and the match is certain, otherwise "medium" or "low".';
  var parts = [];
  if (gemma) parts.push({ text: rules + '\n\nReply with ONLY one JSON object: {"name": string, "match": string, "confidence": "high"|"medium"|"low"}' });
  parts.push({ text: 'CLASS ROSTER: ' + (names.length ? names.join('; ') : '(none)') });
  parts.push({ inline_data: { mime_type: 'image/jpeg', data: String(req.imageB64) } });
  var body = { contents: [{ role: 'user', parts: parts }], generationConfig: { temperature: 0 } };
  if (!gemma) { body.systemInstruction = { parts: [{ text: rules }] }; body.generationConfig.responseMimeType = 'application/json'; body.generationConfig.responseSchema = NAME_SCHEMA; }
  var res = UrlFetchApp.fetch(GEMINI_BASE + 'models/' + model + ':generateContent?key=' + encodeURIComponent(key), {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true
  });
  var code = res.getResponseCode(), data = parseJson_(res.getContentText());
  if (code !== 200) return apiError_(code, data, res);
  var cand = (data.candidates || [])[0];
  var text = cand && cand.content && cand.content.parts ? cand.content.parts.map(function (p) { return p.text || ''; }).join('') : '';
  var obj = extractJson_(text);
  if (!obj) return { ok: false, error: 'Could not read JSON from the model reply: ' + String(text).slice(0, 160) };
  var match = String(obj.match || '');
  if (match && names.indexOf(match) < 0) match = '';
  return { ok: true, result: { name: String(obj.name || '').slice(0, 80), match: match, confidence: ['high', 'medium', 'low'].indexOf(obj.confidence) >= 0 ? obj.confidence : 'low' } };
}


// ======================= shared grader registry (Exam Tool/Shared, Dec 2026) =======================
// The Exam Tool server and the 4 class servers (same Google account) read and write one Drive folder "Exam Tool/Shared":
//   registry/<uid>.json        one assignment version: index fields + exam (EGLib definition with keys) + keyBoxes
//   registry/index.json        index written by this server (uid entries without exam/keyBoxes, plus fileId and examId)
//   registry/index_<cls>.json  index written by that class server (Apps Script locks do not reach across projects,
//                              so every server owns one index file; regIndex merges them)
//   rosters/<cls>.json         { cls, updated, students: [{ sid, name, email }] } written by the class server
//   results/<cls>/<uid>.json   graded results for a class, written here; results/<cls>/pdf/ holds the graded PDFs
// The folder id is cached in the script property SHARED_ID.

var SHARED_FOLDER = 'Shared';
var SHARED_CLASSES = ['iob', 'bio1', 'introchem', 'biochem2'];
var SHARED_UID_RE = /^A[0-9A-Z]{9}$/;
var MAX_REG_BYTES = 20 * 1024 * 1024;        // one registry file (exam + key pictures)
var MAX_RESULTS_PDF_B64 = 45 * 1024 * 1024;  // PDFs in one resultsPut request (Apps Script takes about 50 MB per request)

function sharedFnv_(str) {
  var h = 0x811c9dc5;
  for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
// same as U.hash8 in js/util.js (top page code)
function sharedHash8_(str) { var h = sharedFnv_(str); return ((h >>> 24) ^ (h >>> 16) ^ (h >>> 8) ^ h) & 255; }
// same as U.hash16 in js/util.js (bottom page code): FNV-1a over the UTF-8 bytes, folded to 16 bits
function sharedHash16_(str) {
  var b = [];
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < str.length) { var d = str.charCodeAt(i + 1); if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; } }
    if (c < 0x80) b.push(c);
    else if (c < 0x800) b.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) b.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else b.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  var h = 0x811c9dc5;
  for (var j = 0; j < b.length; j++) { h ^= b[j]; h = Math.imul(h, 0x01000193) >>> 0; }
  return ((h >>> 16) ^ (h & 0xffff)) >>> 0;
}

// oldest folder of that name inside parent (several servers may race to create it; all of them pick the oldest)
function sharedSub_(parent, name) {
  var it = parent.getFoldersByName(name), best = null;
  while (it.hasNext()) {
    var f = it.next();
    if (f.isTrashed && f.isTrashed()) continue;
    if (!best || (f.getDateCreated && best.getDateCreated && f.getDateCreated() < best.getDateCreated())) best = f;
  }
  return best || parent.createFolder(name);
}
// "Exam Tool/Shared": cached id; otherwise the oldest "Shared" in any "Exam Tool" folder; otherwise created in the Exam Tool folder
function sharedDir_() {
  var p = PropertiesService.getScriptProperties(), id = p.getProperty('SHARED_ID');
  if (id) {
    try { var f = DriveApp.getFolderById(id); if (!(f.isTrashed && f.isTrashed())) return f; } catch (e) { /* look it up again */ }
  }
  var best = null, roots = DriveApp.getFoldersByName(ROOT_FOLDER);
  while (roots.hasNext()) {
    var r = roots.next();
    if (r.isTrashed && r.isTrashed()) continue;
    var it = r.getFoldersByName(SHARED_FOLDER);
    while (it.hasNext()) {
      var s = it.next();
      if (s.isTrashed && s.isTrashed()) continue;
      if (!best || (s.getDateCreated && best.getDateCreated && s.getDateCreated() < best.getDateCreated())) best = s;
    }
  }
  if (!best) best = folder_(null, ROOT_FOLDER).createFolder(SHARED_FOLDER);
  p.setProperty('SHARED_ID', best.getId());
  return best;
}
function sharedPath_(names) { var f = sharedDir_(); names.forEach(function (n) { f = sharedSub_(f, n); }); return f; }

// newest non-trashed file of that name: { file, data } or null
function sharedRead_(dir, name) {
  var it = dir.getFilesByName(name), best = null;
  while (it.hasNext()) {
    var f = it.next();
    if (f.isTrashed && f.isTrashed()) continue;
    if (!best || f.getLastUpdated() > best.getLastUpdated()) best = f;
  }
  if (!best) return null;
  var data = null;
  try { data = JSON.parse(best.getBlob().getDataAsString('UTF-8')); } catch (e) { data = null; }
  return { file: best, data: data };
}
function sharedWrite_(dir, name, obj) {
  var text = typeof obj === 'string' ? obj : JSON.stringify(obj), old = sharedRead_(dir, name);
  if (old) { old.file.setContent(text); return old.file; }
  return dir.createFile(name, text, 'application/json');
}
// files are never deleted: a replaced file moves to "Old versions" next to it
function sharedRetire_(file, dir) {
  try { file.moveTo(sharedSub_(dir, 'Old versions')); } catch (e) { /* leave it */ }
}

function sharedCls_(v, allowEmpty) {
  var c = String(v == null ? '' : v);
  if (!c && allowEmpty) return '';
  return SHARED_CLASSES.indexOf(c) >= 0 ? c : null;
}

// every index file merged: one entry per uid (newest wins); class entries marked linked only add their class item to the Exam Tool entry
function regIndexAll_(dir) {
  var base = {}, links = [];
  ['index.json'].concat(SHARED_CLASSES.map(function (c) { return 'index_' + c + '.json'; })).forEach(function (n) {
    var r = sharedRead_(dir, n);
    (r && Array.isArray(r.data) ? r.data : []).forEach(function (e) {
      if (!e || !SHARED_UID_RE.test(String(e.uid || ''))) return;
      if (e.linked) { links.push(e); return; }
      var b = base[e.uid];
      if (!b || String(e.updated || '') > String(b.updated || '')) base[e.uid] = e;
    });
  });
  links.forEach(function (l) {
    var b = base[l.uid];
    if (!b) return;
    b.links = (b.links || []).concat([{ cls: l.cls, classItemId: l.classItemId }]);
    if (!b.classItemId && (!b.cls || b.cls === l.cls)) { b.classItemId = l.classItemId; b.cls = l.cls; }
  });
  var out = Object.keys(base).map(function (k) { return base[k]; });
  out.sort(function (a, b) { return String(b.updated || '') < String(a.updated || '') ? -1 : String(b.updated || '') > String(a.updated || '') ? 1 : 0; });
  return out;
}
// replace one uid in this server's own index file (the caller holds the script lock)
function regIndexPut_(dir, name, entry) {
  var r = sharedRead_(dir, name), list = r && Array.isArray(r.data) ? r.data : [];
  list = list.filter(function (e) { return e && e.uid !== entry.uid; });
  list.push(entry);
  sharedWrite_(dir, name, list);
}

function regPut_(req) {
  var e = req.entry && typeof req.entry === 'object' ? req.entry : {}, exam = req.exam;
  if (!exam || typeof exam !== 'object' || !exam.id) return { ok: false, error: 'exam with an id is required' };
  var uid = String(e.uid || exam.uid || '');
  if (!SHARED_UID_RE.test(uid)) return { ok: false, error: 'uid must be A followed by 9 characters 0-9 A-Z' };
  var cls = sharedCls_(e.cls != null ? e.cls : exam.cls, true);
  if (cls === null) return { ok: false, error: 'Unknown class code' };
  var version = String(e.version != null ? e.version : (exam.version || '')), key = String(exam.id) + '|' + String(exam.version || '');
  var kind = ['exam', 'quiz', 'homework'].indexOf(e.kind || exam.kind) >= 0 ? (e.kind || exam.kind) : 'exam';
  var entry = {
    uid: uid, cls: cls, kind: kind, title: String(e.title || exam.title || '').slice(0, 200), version: version,
    hash8: sharedHash8_(key), hash16: sharedHash16_(key), pageCount: Number(e.pageCount) || null,
    source: e.source === 'class' ? 'class' : 'examtool', classItemId: String(e.classItemId || ''), examId: String(exam.id),
    updated: new Date().toISOString()
  };
  var keyBoxes = {};
  if (req.keyBoxes && typeof req.keyBoxes === 'object') Object.keys(req.keyBoxes).forEach(function (q) { if (typeof req.keyBoxes[q] === 'string') keyBoxes[q] = req.keyBoxes[q]; });
  var doc = JSON.parse(JSON.stringify(entry)); doc.exam = exam; doc.keyBoxes = keyBoxes;
  var json = JSON.stringify(doc);
  if (json.length > MAX_REG_BYTES) return { ok: false, error: 'This exam is too large for the shared registry (' + (json.length / 1048576).toFixed(1) + ' MB; the limit is ' + (MAX_REG_BYTES / 1048576) + ' MB).' };
  var dir = sharedPath_(['registry']);
  var file = sharedWrite_(dir, uid + '.json', json);
  entry.fileId = file.getId();
  regIndexPut_(dir, 'index.json', entry);
  // other uids for the same exam id + version (the same printed pages): the app decides which one to keep
  var dups = regIndexAll_(dir).filter(function (x) { return x.uid !== uid && x.examId === entry.examId && String(x.version || '') === version; })
    .map(function (x) { return { uid: x.uid, cls: x.cls, source: x.source, classItemId: x.classItemId || '', updated: x.updated }; });
  return { ok: true, uid: uid, fileId: entry.fileId, entry: entry, dups: dups };
}

function regIndex_() {
  return { ok: true, entries: regIndexAll_(sharedPath_(['registry'])) };
}

function regGet_(req) {
  var uid = String(req.uid || '');
  if (!SHARED_UID_RE.test(uid)) return { ok: false, error: 'uid is required' };
  var dir = sharedPath_(['registry']), r = sharedRead_(dir, uid + '.json');
  if (!r || !r.data || !r.data.exam) return { ok: false, error: 'No registry entry ' + uid };
  var doc = r.data, idx = null;
  regIndexAll_(dir).forEach(function (x) { if (x.uid === uid) idx = x; });
  if (idx) { if (!doc.classItemId && idx.classItemId) { doc.classItemId = idx.classItemId; doc.cls = idx.cls; } if (idx.links) doc.links = idx.links; }
  doc.fileId = r.file.getId();
  return { ok: true, entry: doc };
}

function rosterGet_(req) {
  var cls = sharedCls_(req.cls, false);
  if (!cls) return { ok: false, error: 'Unknown class code' };
  var r = sharedRead_(sharedPath_(['rosters']), cls + '.json');
  return { ok: true, roster: r && r.data ? r.data : null };
}
function rostersAll_() {
  var dir = sharedPath_(['rosters']), out = {};
  SHARED_CLASSES.forEach(function (c) { var r = sharedRead_(dir, c + '.json'); if (r && r.data) out[c] = r.data; });
  return { ok: true, rosters: out };
}

function sharedNum_(v) { v = Number(v); return isFinite(v) ? v : 0; }
function sharedObj_(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
function sharedRowKey_(r) { return r.sid ? 's:' + r.sid : r.email ? 'e:' + r.email : 'n:' + String(r.name || '').trim().toLowerCase(); }

function resultsPut_(req) {
  var cls = sharedCls_(req.cls, false), uid = String(req.uid || '');
  if (!cls) return { ok: false, error: 'Unknown class code' };
  if (!SHARED_UID_RE.test(uid)) return { ok: false, error: 'uid is required' };
  if (!Array.isArray(req.rows)) return { ok: false, error: 'rows must be a list' };
  var pdfs = sharedObj_(req.pdfs), pdfLen = 0;
  Object.keys(pdfs).forEach(function (k) { pdfLen += String(pdfs[k] || '').length; });
  if (pdfLen > MAX_RESULTS_PDF_B64) return { ok: false, error: 'Too many PDFs in one request (' + (pdfLen / 1048576).toFixed(1) + ' MB). Send the students in smaller groups.' };
  var dir = sharedPath_(['results', cls]), old = sharedRead_(dir, uid + '.json'), byKey = {}, order = [];
  ((old && old.data && Array.isArray(old.data.rows)) ? old.data.rows : []).forEach(function (r) { var k = sharedRowKey_(r); if (!byKey[k]) order.push(k); byKey[k] = r; });
  var pdfDir = null, saved = 0;
  req.rows.slice(0, 1000).forEach(function (x) {
    if (!x || typeof x !== 'object') return;
    var row = {
      sid: String(x.sid == null ? '' : x.sid).replace(/\D/g, '').slice(0, 12), name: String(x.name || '').slice(0, 120),
      email: String(x.email || '').trim().toLowerCase().slice(0, 200), score: sharedNum_(x.score), max: sharedNum_(x.max != null ? x.max : req.max),
      mc: sharedObj_(x.mc), sa: sharedObj_(x.sa), comment: String(x.comment || '').slice(0, 2000), pdfFileId: '',
      status: x.status ? String(x.status).slice(0, 20) : 'approved', wrongClass: String(x.wrongClass || '').slice(0, 20)
    };
    if (!row.sid && !row.email && !row.name) return;
    var k = sharedRowKey_(row), prev = byKey[k];
    var pk = [x.sid, row.sid, row.email, row.name].filter(function (v) { return v && pdfs[v]; })[0];
    if (pk) {
      var b64 = String(pdfs[pk]);
      if (!/^[A-Za-z0-9+\/=]+$/.test(b64)) return;
      pdfDir = pdfDir || sharedSub_(dir, 'pdf');
      var name = (uid + ' - ' + (row.sid || row.email || row.name) + ' - ' + (row.name || 'student')).replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, '-').slice(0, 150) + '.pdf';
      var olds = pdfDir.getFilesByName(name);
      while (olds.hasNext()) sharedRetire_(olds.next(), pdfDir);
      row.pdfFileId = pdfDir.createFile(Utilities.newBlob(Utilities.base64Decode(b64), 'application/pdf', name)).getId();
      saved++;
    } else if (prev && prev.pdfFileId) row.pdfFileId = prev.pdfFileId;
    if (!prev) order.push(k);
    byKey[k] = row;
  });
  var od = old && old.data ? old.data : {};
  var doc = {
    uid: uid, cls: cls, title: String(req.title || od.title || '').slice(0, 200), kind: String(req.kind || od.kind || 'exam'),
    max: sharedNum_(req.max != null ? req.max : od.max), updated: new Date().toISOString(), from: 'examtool',
    rows: order.map(function (k) { return byKey[k]; })
  };
  var file = sharedWrite_(dir, uid + '.json', doc);
  return { ok: true, fileId: file.getId(), rows: doc.rows.length, pdfs: saved, updated: doc.updated };
}

function resultsGet_(req) {
  var cls = sharedCls_(req.cls, false);
  if (!cls) return { ok: false, error: 'Unknown class code' };
  var dir = sharedPath_(['results', cls]);
  if (req.uid) {
    var uid = String(req.uid);
    if (!SHARED_UID_RE.test(uid)) return { ok: false, error: 'Bad uid' };
    var r = sharedRead_(dir, uid + '.json');
    return { ok: true, results: r && r.data ? r.data : null };
  }
  var out = [], it = dir.getFiles();
  while (it.hasNext()) {
    var f = it.next();
    if ((f.isTrashed && f.isTrashed()) || !/^A[0-9A-Z]{9}\.json$/.test(f.getName())) continue;
    try { out.push(JSON.parse(f.getBlob().getDataAsString('UTF-8'))); } catch (e) { /* skip */ }
  }
  return { ok: true, results: out };
}
