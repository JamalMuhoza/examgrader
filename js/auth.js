/* Exam Tool - sign-in for one user (the instructor), with the same email and password as the class sites.
 * The password is never stored: only h = SHA-256("email:password") is kept in this browser, exactly as the class pages keep it.
 * Every request to the Exam Tool server carries { email, h }; the server checks it against the class server.
 * Before the server is switched to sign-in (script property OWNER_EMAILS), it answers { legacy: true } and the old shared token still works. */
'use strict';

const Auth = (() => {
  const KEY = 'examtool_session';
  const DAYS = 7;                      // idle limit, like the class pages' instructor sign-in
  const DEFAULT_SERVER = 'https://script.google.com/macros/s/AKfycbytdM6mTITD4lncZ7icqcHFpOywEtvx_jQhd-e010EQzgqRZbEmLvp8mX1wEfpGFO1h/exec';           // optional: the Exam Tool server address (Apps Script web app URL ending in /exec); otherwise asked once on the sign-in screen
  const TIMEOUT = 45000;
  let sess = null;

  function sha256(m) {   // used only when crypto.subtle is missing (plain http); same routine the class pages carry
    const K = [], H = []; let i, j, p = 2;
    const f = x => (x - Math.floor(x)) * 4294967296 | 0;
    for (let c = 0; c < 64; p++) { for (j = 2; j * j <= p; j++) if (p % j === 0) break; if (j * j > p) { if (c < 8) H[c] = f(Math.pow(p, 1 / 2)); K[c++] = f(Math.pow(p, 1 / 3)); } }
    let b = unescape(encodeURIComponent(m)); const l = b.length * 8, w = [];
    b += '\x80'; while (b.length % 64 - 56) b += '\x00';
    for (i = 0; i < b.length; i++) w[i >> 2] |= b.charCodeAt(i) << ((3 - i % 4) * 8);
    w.push(0, l);
    const r = (x, n) => x >>> n | x << (32 - n);
    for (i = 0; i < w.length; i += 16) {
      const W = w.slice(i, i + 16); let a = H.slice(0);
      for (j = 0; j < 64; j++) {
        if (j > 15) { const x = W[j - 15], y = W[j - 2]; W[j] = (r(x, 7) ^ r(x, 18) ^ x >>> 3) + W[j - 16] + (r(y, 17) ^ r(y, 19) ^ y >>> 10) + W[j - 7] | 0; }
        const t1 = a[7] + (r(a[4], 6) ^ r(a[4], 11) ^ r(a[4], 25)) + (a[4] & a[5] ^ ~a[4] & a[6]) + K[j] + W[j] | 0, t2 = (r(a[0], 2) ^ r(a[0], 13) ^ r(a[0], 22)) + (a[0] & a[1] ^ a[0] & a[2] ^ a[1] & a[2]) | 0;
        a = [t1 + t2 | 0].concat(a); a[4] = a[4] + t1 | 0; a.pop();
      }
      for (j = 0; j < 8; j++) H[j] = H[j] + a[j] | 0;
    }
    return H.map(v => ('00000000' + (v >>> 0).toString(16)).slice(-8)).join('');
  }
  async function sha(t) {
    if (!window.crypto || !crypto.subtle) return sha256(t);
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
    return Array.prototype.map.call(new Uint8Array(d), x => ('0' + x.toString(16)).slice(-2)).join('');
  }

  function read() {
    try {
      const w = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!w || !w.e || !(w.h || w.legacy)) return null;
      if (w.t && Date.now() - w.t > DAYS * 864e5) { localStorage.removeItem(KEY); return null; }
      return w;
    } catch (e) { return null; }
  }
  function write(w) { try { localStorage.setItem(KEY, JSON.stringify(w)); } catch (e) { /* kept in memory only */ } sess = w; }
  function session() { if (!sess) sess = read(); if (sess) { sess.t = Date.now(); try { localStorage.setItem(KEY, JSON.stringify(sess)); } catch (e) { } } return sess; }
  function signedIn() { return !!session(); }
  function name() { const s = session(); return s ? (s.n || s.e) : ''; }
  function signOut() { sess = null; try { localStorage.removeItem(KEY); } catch (e) { } }

  // the sign-in part of every server request: { email, h }, or { token } for the pre-setup shared-token mode
  function fields(token) {
    const s = session();
    if (s && !s.legacy) return { email: s.e, h: s.h };
    return { token: token || '' };
  }
  // can requests to the server be made? (signed in, or token mode with a token)
  function ready(settings) {
    const s = session();
    if (!s) return false;
    return s.legacy ? !!(settings && settings.cloudToken) : true;
  }
  // the server rejected the sign-in (expired, owner changed, wrong password): sign out and show the sign-in screen again
  function rejected(r) {
    if (r && r.auth && session() && !session().legacy) { signOut(); setTimeout(() => location.reload(), 600); return true; }
    return false;
  }

  async function login(url, email, password) {
    email = String(email || '').trim().toLowerCase();
    if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url || '')) return { ok: false, error: 'Enter the Exam Tool server address (the web app URL that ends in /exec).' };
    if (!email || !password) return { ok: false, error: 'Enter your email and password.' };
    const h = await sha(email + ':' + password);
    const ctl = window.AbortController ? new AbortController() : null, tm = ctl ? setTimeout(() => ctl.abort(), TIMEOUT) : 0;
    let j;
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'login', email, h }), redirect: 'follow', signal: ctl ? ctl.signal : undefined });
      const txt = await r.text();
      try { j = JSON.parse(txt); } catch (e) { return { ok: false, error: 'The server did not answer with JSON. Check the address.' }; }
    } catch (e) {
      return { ok: false, error: e && e.name === 'AbortError' ? 'The server took too long to answer.' : 'Could not reach the server. Check the address and the internet connection.' };
    } finally { clearTimeout(tm); }
    if (j.legacy) return { ok: false, legacy: true, error: j.error };
    if (!j.ok || !j.user) return { ok: false, error: j.error || 'Sign-in failed.' };
    write({ e: email, h, n: j.user.name || '', t: Date.now() });
    return { ok: true };
  }
  function useToken(email) { write({ e: email || 'token', legacy: true, n: '', t: Date.now() }); }

  // full-page sign-in; resolves when signed in. settings.cloudUrl is remembered after a successful sign-in.
  function gate(settings, saveSettings) {
    return new Promise(resolve => {
      document.body.classList.add('locked');
      const g = document.getElementById('gate');
      g.classList.remove('hidden');
      const known = settings.cloudUrl || DEFAULT_SERVER;
      g.innerHTML = '';
      const form = U.el('form', { class: 'gatebox', autocomplete: 'on', id: 'gateForm' },
        U.el('img', { src: 'icons/icon.svg', alt: '', width: 44, height: 44 }),
        U.el('h1', {}, 'Exam Tool'),
        U.el('p', { class: 'muted' }, 'Grader and creator for paper exams'),
        U.el('label', { for: 'g_email' }, 'Email'),
        U.el('input', { id: 'g_email', type: 'email', required: true, autocomplete: 'username', name: 'username' }),
        U.el('label', { for: 'g_pw' }, 'Password'),
        U.el('input', { id: 'g_pw', type: 'password', required: true, autocomplete: 'current-password', name: 'password' }),
        known ? null : U.el('label', { for: 'g_url' }, 'Exam Tool server address (asked once)'),
        known ? null : U.el('input', { id: 'g_url', type: 'url', placeholder: 'https://script.google.com/macros/s/.../exec', autocomplete: 'off', name: 'eg-server' }),
        U.el('button', { class: 'btn primary', id: 'g_go', type: 'submit' }, 'Sign in'),
        U.el('div', { class: 'gateerr', id: 'g_err', role: 'alert' }),
        U.el('div', { id: 'g_legacy' }),
        U.el('p', { class: 'small muted' }, 'Use the email and password of your class sites. The password is not stored on this device.'));
      g.appendChild(form);
      const err = g.querySelector('#g_err'), btn = g.querySelector('#g_go');
      form.addEventListener('submit', async ev => {
        ev.preventDefault();
        err.textContent = ''; g.querySelector('#g_legacy').innerHTML = '';
        const url = (g.querySelector('#g_url') ? g.querySelector('#g_url').value.trim() : known);
        const email = g.querySelector('#g_email').value.trim();
        btn.disabled = true; btn.textContent = 'Signing in...';
        const r = await login(url, email, g.querySelector('#g_pw').value);
        g.querySelector('#g_pw').value = '';
        btn.disabled = false; btn.textContent = 'Sign in';
        if (r.legacy) {
          err.textContent = r.error;
          g.querySelector('#g_legacy').appendChild(U.el('button', { class: 'btn', id: 'g_token', type: 'button', onclick: async () => {
            settings.cloudUrl = url; await saveSettings(); useToken(email); g.classList.add('hidden'); document.body.classList.remove('locked'); resolve();
          } }, 'Continue with the shared token'));
          return;
        }
        if (!r.ok) { err.textContent = r.error; return; }
        if (settings.cloudUrl !== url) { settings.cloudUrl = url; await saveSettings(); }
        g.classList.add('hidden'); g.innerHTML = ''; document.body.classList.remove('locked');
        resolve();
      });
      g.querySelector('#g_email').focus();
    });
  }

  return { session, signedIn, name, signOut, fields, ready, rejected, login, gate, sha, useToken, DEFAULT_SERVER };
})();
