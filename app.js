// Plant ID: a home-screen web app that identifies plants with the Pl@ntNet API.
// Everything runs on the phone: the API key and the history of finds never leave it,
// except for the photos and key sent to Pl@ntNet to identify a plant.
'use strict';
{
const API = 'https://my-api.plantnet.org/v2/identify/all';
const MAX_PHOTOS = 5;
const ORGANS = [['auto', 'Auto'], ['leaf', 'Leaf'], ['flower', 'Flower'], ['fruit', 'Fruit'], ['bark', 'Bark']];
const LANGS = ['en', 'fr', 'es', 'pt', 'de', 'it', 'nl', 'ca', 'pl', 'cs', 'tr', 'ja', 'zh', 'ar'];

// Live mode: the app watches the viewfinder and asks Pl@ntNet on its own when the view is
// steady, detailed enough, and different from what it last identified. Every request counts
// against the daily Pl@ntNet allowance, so these limits keep it from asking too often.
// They are first guesses: adjust them after trying the app on a real phone.
const LIVE = {
  every: 200,      // ms between looks at the viewfinder
  still: 9,        // average change in brightness (0-255) between looks that still counts as steady
  steadyFor: 4,    // steady looks in a row before identifying (4 × 200 ms ≈ 0.8 s)
  changed: 16,     // how different the view must be from the last identified one to ask again
  texture: 4,      // least detail worth sending: blank walls, sky and pockets fall below it
  dark: 20,        // average brightness below which the view is too dark
  gap: 3500,       // ms between automatic requests, at the least
  pauseAfter: 12,  // automatic requests in a row, with no tap on the screen, before Live pauses
  save: 0.4,       // a live match at or above this score is saved to your finds...
  again: 600000    // ...unless the same plant was saved in the last 10 minutes
};

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = v => typeof v === 'string' ? v.trim() : (v == null ? '' : String(v));
const https = u => typeof u === 'string' && u.startsWith('https://') ? u : '';
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = {
  get(k, d) { try { const v = localStorage.getItem('plantid:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('plantid:' + k, JSON.stringify(v)); } catch {} }
};
const navLang = (navigator.language || 'en').slice(0, 2).toLowerCase();
const settings = { key: store.get('key', ''), lang: store.get('lang', LANGS.includes(navLang) ? navLang : 'en') };

const st = {
  stream: null, resume: false, organ: store.get('organ', 'auto'),
  plantId: null, photos: [], busy: false, ctl: null,
  cur: null, finds: [], filter: '', urls: [], resultUrls: [], note: ''
};
// Live state: last look, steadiness, what was last sent and shown, and the request in flight.
const lv = {
  on: store.get('live', true), timer: 0, prev: null, steady: 0, sent: null, lastAt: 0,
  auto: 0, paused: '', busy: false, ctl: null, shown: null, msg: null, hud: ''
};
const frame = $('#frame'), video = $('#video'), still = $('#still'), out = $('#result'), grid = $('#grid');

const say = (t, retry) => {
  const m = $('#msg'); m.textContent = t || '';
  if (retry) { const b = document.createElement('button'); b.className = 'btn small'; b.type = 'button'; b.textContent = retry[0]; b.onclick = retry[1]; m.append(document.createElement('br'), b); }
};
const note = t => { st.note = t || ''; const n = $('#note'); if (n) n.textContent = st.note; };
const day = ms => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const pct = s => Math.round(s * 1000) / 10;
const word = s => s >= 0.7 ? 'Very likely' : s >= 0.4 ? 'Likely' : s >= 0.15 ? 'Possible match' : 'Low confidence';
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const isLive = () => frame.classList.contains('live');
const flash = () => { frame.classList.remove('flash'); void frame.offsetWidth; frame.classList.add('flash'); };

/* ---------- camera ---------- */
function mode(m) {
  frame.classList.remove('idle', 'live', 'still');
  frame.classList.add(m);
  $('#shutter').setAttribute('aria-label', m !== 'live' ? 'Start camera' : lv.on ? 'Identify now' : 'Take photo');
  if (m === 'live') startLoop(); else stopLoop();
  hud();
}
async function startCamera() {
  if (st.stream) return mode('live');
  if (!navigator.mediaDevices?.getUserMedia) {
    $('#ph-text').textContent = 'This browser can’t show a live camera here. Use Photos to take or pick a picture.';
    return mode('idle');
  }
  try {
    st.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } } });
    video.srcObject = st.stream;
    await video.play().catch(() => {});
    store.set('camOK', true);
    lv.prev = null; lv.sent = null; lv.steady = 0;
    mode('live');
  } catch (e) {
    st.stream = null;
    $('#ph-text').textContent = e?.name === 'NotAllowedError'
      ? 'Camera access is off for this app. Allow it in your browser or phone settings, or use Photos.'
      : 'No camera could be opened. Use Photos to take or pick a picture.';
    mode('idle');
  }
}
function stopCamera() {
  stopLoop();
  st.stream?.getTracks().forEach(t => t.stop());
  st.stream = null; video.srcObject = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { st.resume = !!st.stream; stopCamera(); }
  else if (st.resume && isLive()) { st.resume = false; startCamera(); }
});

// The part of the camera picture that the frame shows (the video fills it, cropped).
function crop() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  const box = frame.getBoundingClientRect(), want = box.width / box.height;
  let sw = vw, sh = vh;
  if (vw / vh > want) sw = vh * want; else sh = vw / want;
  return { sx: (vw - sw) / 2, sy: (vh - sh) / 2, sw, sh };
}
// Grab what the viewfinder shows as a JPEG at most 1600px long.
function grab() {
  const c = crop();
  if (!c) return Promise.resolve(null);
  const k = Math.min(1, 1600 / Math.max(c.sw, c.sh));
  const cv = document.createElement('canvas');
  cv.width = Math.round(c.sw * k); cv.height = Math.round(c.sh * k);
  cv.getContext('2d').drawImage(video, c.sx, c.sy, c.sw, c.sh, 0, 0, cv.width, cv.height);
  return new Promise(r => cv.toBlob(r, 'image/jpeg', .9));
}
function fromFile(file) {
  return new Promise(ok => {
    const u = URL.createObjectURL(file), i = new Image();
    i.onload = () => {
      const k = Math.min(1, 1600 / Math.max(i.naturalWidth, i.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(i.naturalWidth * k)); c.height = Math.max(1, Math.round(i.naturalHeight * k));
      c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u);
      c.toBlob(ok, 'image/jpeg', .9);
    };
    i.onerror = () => { URL.revokeObjectURL(u); ok(null); };
    i.src = u;
  });
}
function thumbOf(blob) {
  return new Promise(ok => {
    if (!blob) return ok(null);
    const u = URL.createObjectURL(blob), i = new Image();
    i.onload = () => {
      const k = Math.min(1, 400 / Math.max(i.naturalWidth, i.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(i.naturalWidth * k); c.height = Math.round(i.naturalHeight * k);
      c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u);
      c.toBlob(ok, 'image/jpeg', .8);
    };
    i.onerror = () => { URL.revokeObjectURL(u); ok(null); };
    i.src = u;
  });
}

/* ---------- asking Pl@ntNet ---------- */
function parse(b) {
  const list = (Array.isArray(b?.results) ? b.results : []).slice(0, 5).map((x, i) => {
    const s = x?.species || {};
    return {
      score: Math.max(0, Math.min(1, Number(x?.score) || 0)),
      sci: S(s.scientificNameWithoutAuthor || s.scientificName),
      author: S(s.scientificNameAuthorship),
      family: S(s.family?.scientificNameWithoutAuthor || s.family?.scientificName),
      common: (Array.isArray(s.commonNames) ? s.commonNames : []).map(S).filter(Boolean).slice(0, 5),
      gbif: S(x?.gbif?.id), powo: S(x?.powo?.id),
      images: (Array.isArray(x?.images) ? x.images : [])
        .map(im => ({ m: https(im?.url?.m), s: https(im?.url?.s), organ: S(im?.organ), cite: S(im?.citation) }))
        .filter(im => im.m || im.s).slice(0, i ? 1 : 8)
    };
  }).filter(r => r.sci);
  return { list, remaining: Number.isFinite(b?.remainingIdentificationRequests) ? b.remainingIdentificationRequests : null };
}
// One request: resolves {list} or {none: true}; rejects {status, message}, {timeout: true} or a network error.
async function ask(photos, signal) {
  const ctl = new AbortController(), stop = () => ctl.abort();
  signal?.addEventListener('abort', stop);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, 45000);
  const url = new URL(API);
  url.searchParams.set('include-related-images', 'true');
  url.searchParams.set('lang', settings.lang);
  url.searchParams.set('api-key', settings.key);
  const form = new FormData();
  for (const p of photos) { form.append('organs', p.organ); form.append('images', p.blob, 'plant.jpg'); }
  try {
    const res = await fetch(url, { method: 'POST', body: form, signal: ctl.signal });
    let body = null;
    try { body = await res.json(); } catch {}
    if (res.status === 404) return { none: true };
    if (!res.ok) throw { status: res.status, message: S(body?.message || body?.error) };
    const r = parse(body);
    if (r.remaining != null) { store.set('left', { n: r.remaining, day: new Date().toISOString().slice(0, 10) }); showQuota(); }
    return r.list.length ? r : { none: true };
  } catch (e) {
    throw timedOut ? { timeout: true } : e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
function failText(e) {
  const host = location.origin;
  if (e?.status === 401) return 'Pl@ntNet didn’t accept your API key. Check it in Settings.';
  if (e?.status === 403) return `Pl@ntNet refused this app. In your Pl@ntNet API key settings, make sure “Expose my API key” is ticked and ${host} is under Authorized domains.`;
  if (e?.status === 429) return 'You’ve reached today’s Pl@ntNet limit, or sent too many at once. The daily count resets at midnight UTC.';
  if (e?.status === 413) return 'Those photos are too large for Pl@ntNet. Try fewer photos.';
  if (e?.status === 400 || e?.status === 415) return 'Pl@ntNet couldn’t read this request' + (e.message ? `: ${e.message}` : '.');
  if (e?.status) return `Pl@ntNet had a problem (error ${e.status}). Try again in a moment.`;
  if (e?.timeout) return 'Pl@ntNet took too long to answer. Try again.';
  if (!navigator.onLine) return 'You’re offline. Connect to the internet and try again.';
  return `Couldn’t reach Pl@ntNet. If this keeps happening, check in your Pl@ntNet API key settings that “Expose my API key” is ticked and ${host} is listed under Authorized domains.`;
}
function showQuota() {
  const q = store.get('left', null);
  $('#quota').textContent = q && q.day === new Date().toISOString().slice(0, 10) ? `${q.n} left today` : '';
}
function needKey() {
  if (settings.key) return false;
  say('Add your Pl@ntNet API key to start identifying.');
  openSettings();
  return true;
}

/* ---------- photo mode: take one or more photos of the same plant ---------- */
async function addPhoto(blob) {
  if (!blob) return say('That photo couldn’t be read. Try another one.');
  if (!st.plantId || st.cur?.fromHistory || st.cur?.live) newPlant(false);
  if (st.photos.length >= MAX_PHOTOS) return say(`Pl@ntNet takes up to ${MAX_PHOTOS} photos of one plant. Tap New plant to start over.`);
  const thumb = await thumbOf(blob);
  st.photos.push({ blob, thumb, organ: st.organ, url: URL.createObjectURL(blob) });
  stopCamera();
  still.src = st.photos.at(-1).url;
  mode('still');
  renderTray();
}
function newPlant(restart = true) {
  st.photos.forEach(p => URL.revokeObjectURL(p.url));
  st.photos = []; st.plantId = newId(); st.cur = null; st.note = '';
  renderTray(); renderResult(); renderLog(); say('');
  if (restart) startCamera(); else mode('idle');
}
function renderTray() {
  const t = $('#tray');
  t.hidden = !st.photos.length;
  const left = MAX_PHOTOS - st.photos.length;
  t.innerHTML = st.photos.map(p => `<figure><img src="${p.url}" alt=""><figcaption>${esc(ORGANS.find(o => o[0] === p.organ)?.[1] || '')}</figcaption></figure>`).join('')
    + (st.photos.length ? `<p>${left > 0 ? `Add a photo of another part to sharpen the match. ${left} more allowed.` : 'That’s the most Pl@ntNet takes for one plant.'}</p><button class="btn small" id="tray-new" type="button">New plant</button>` : '');
}
$('#tray').addEventListener('click', e => { if (e.target.closest('#tray-new')) newPlant(true); });
async function identify() {
  if (st.busy || !st.photos.length || needKey()) return;
  lv.ctl?.abort();
  st.busy = true; st.ctl = new AbortController();
  frame.classList.add('busy'); $('#controls').classList.add('off'); say('');
  try {
    const r = await ask(st.photos, st.ctl.signal);
    if (r.none) { st.cur = { id: st.plantId, none: true }; renderResult(); reveal(); return; }
    st.cur = { id: st.plantId, at: st.cur?.id === st.plantId && st.cur.at ? st.cur.at : Date.now(), list: r.list, organs: st.photos.map(p => p.organ) };
    st.note = '';
    renderResult(); reveal();
    save(st.cur, st.photos.map(p => p.thumb).filter(Boolean));
  } catch (e) {
    if (st.ctl.signal.aborted) say('Stopped.', ['Try again', identify]);
    else say(failText(e), ['Try again', identify]);
  } finally {
    st.busy = false; frame.classList.remove('busy'); $('#controls').classList.remove('off');
  }
}
function reveal() { out.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' }); }
$('#stop').onclick = () => st.ctl?.abort();

/* ---------- live mode: identify whatever the camera is held steady on ---------- */
const mid = Object.assign(document.createElement('canvas'), { width: 128, height: 96 });
const probe = Object.assign(document.createElement('canvas'), { width: 32, height: 24 });
const mctx = mid.getContext('2d'), pctx = probe.getContext('2d', { willReadFrequently: true });
// A tiny grey copy of the view (two steps down, so it averages rather than skips pixels),
// with its brightness and how much detail it holds.
function look() {
  const c = crop();
  if (!c) return null;
  mctx.drawImage(video, c.sx, c.sy, c.sw, c.sh, 0, 0, 128, 96);
  pctx.drawImage(mid, 0, 0, 32, 24);
  const d = pctx.getImageData(0, 0, 32, 24).data, g = new Float32Array(768);
  let sum = 0, tex = 0;
  for (let i = 0; i < 768; i++) { g[i] = d[i * 4] * .299 + d[i * 4 + 1] * .587 + d[i * 4 + 2] * .114; sum += g[i]; }
  for (let y = 0; y < 24; y++) for (let x = 0; x < 32; x++) {
    const i = y * 32 + x;
    if (x < 31) tex += Math.abs(g[i + 1] - g[i]);
    if (y < 23) tex += Math.abs(g[i + 32] - g[i]);
  }
  return { g, mean: sum / 768, tex: tex / (24 * 31 + 23 * 32) };
}
const differ = (a, b) => { let s = 0; for (let i = 0; i < 768; i++) s += Math.abs(a.g[i] - b.g[i]); return s / 768; };

function startLoop() { if (lv.on && !lv.timer && st.stream) lv.timer = setTimeout(tick, LIVE.every); }
function stopLoop() { clearTimeout(lv.timer); lv.timer = 0; frame.classList.remove('lock'); }
function tick() {
  lv.timer = 0;
  if (!lv.on || !st.stream || document.hidden || !isLive()) return;
  lv.timer = setTimeout(tick, LIVE.every);
  const s = look();
  if (!s) return;
  const moved = lv.prev ? differ(s, lv.prev) : 255;
  lv.prev = s;
  lv.steady = moved < LIVE.still ? lv.steady + 1 : 0;
  const steady = lv.steady >= LIVE.steadyFor;
  const usable = s.mean >= LIVE.dark && s.tex >= LIVE.texture;
  frame.classList.toggle('lock', steady && usable && !lv.paused);
  let hint = '';
  if (s.mean < LIVE.dark) hint = 'Too dark to see. Find more light.';
  else if (s.tex < LIVE.texture) hint = 'Point at a plant: a leaf or flower up close works best.';
  else if (!steady) hint = 'Hold steady on a plant…';
  hud(hint);
  if (lv.busy || lv.paused || !usable || !steady || !settings.key) return;
  if (lv.sent && differ(s, lv.sent) < LIVE.changed) return; // same view as last time: nothing new to ask
  if (Date.now() - lv.lastAt < LIVE.gap) return;
  if (lv.auto >= LIVE.pauseAfter) { lv.paused = 'quota'; return hud(); }
  lv.auto++;
  liveIdentify(s);
}
async function liveIdentify(s) {
  if (lv.busy || needKey()) return;
  lv.busy = true; lv.sent = s || look(); lv.lastAt = Date.now(); lv.msg = null;
  lv.ctl = new AbortController();
  frame.classList.add('asking'); say(''); hud();
  try {
    const blob = await grab();
    if (!blob || !lv.on || !isLive()) return;
    const r = await ask([{ blob, organ: st.organ }], lv.ctl.signal);
    if (r.none) {
      lv.shown = null;
      lv.msg = { text: 'No plant recognised here. Try closer to a leaf or flower.', until: Date.now() + 4000 };
      return;
    }
    const top = r.list[0];
    lv.shown = top;
    const cur = { id: newId(), at: Date.now(), list: r.list, organs: [st.organ], live: true };
    if (st.photos.length) { st.photos.forEach(p => URL.revokeObjectURL(p.url)); st.photos = []; renderTray(); }
    st.cur = cur; st.note = ''; renderResult();
    const recent = st.finds.some(f => f.list?.[0]?.sci === top.sci && Date.now() - f.at < LIVE.again);
    if (top.score >= LIVE.save && !recent) {
      save(cur, [await thumbOf(blob)].filter(Boolean));
    } else if (st.cur === cur) {
      note(top.score < LIVE.save ? 'Not saved to your finds: not a confident match.' : 'Already saved to your finds.');
    }
  } catch (e) {
    if (lv.ctl.signal.aborted) return;
    lv.paused = 'error';
    say(failText(e), ['Resume Live', resumeLive]);
  } finally {
    lv.busy = false; frame.classList.remove('asking'); hud();
  }
}
function resumeLive() {
  lv.paused = ''; lv.auto = 0; lv.sent = null; lv.msg = null; say('');
  if (isLive()) hud(); else startCamera();
}
// The card over the viewfinder: the latest match, and what Live is doing.
function hud(hint = '') {
  const card = $('#hud');
  const show = lv.on && isLive();
  card.hidden = !show;
  if (!show) { lv.hud = ''; return; }
  const r = lv.shown;
  const status = !settings.key ? 'Add your Pl@ntNet API key in Settings to start.'
    : lv.busy ? 'Identifying…'
    : lv.paused === 'quota' ? 'Live paused to save your daily identifications. Tap to resume.'
    : lv.paused === 'error' ? 'Live paused: Pl@ntNet couldn’t be reached. Tap to retry.'
    : lv.msg && Date.now() < lv.msg.until ? lv.msg.text
    : r ? 'Tap for details' : hint || 'Hold steady on a plant…';
  const key = [r?.sci, r?.score, status].join('|');
  if (key === lv.hud) return;
  lv.hud = key;
  card.classList.toggle('has', !!r);
  card.classList.toggle('busy', lv.busy);
  $('#hud-name').textContent = r ? (r.common[0] || r.sci) : '';
  $('#hud-pct').textContent = r ? `${pct(r.score)}%` : '';
  $('#hud-sci').textContent = r && r.common[0] ? r.sci : '';
  $('#hud-status').textContent = status;
}
$('#hud').onclick = () => {
  if (lv.paused) return resumeLive();
  if (lv.shown && !out.hidden) reveal();
};
function setLive(on) {
  lv.on = on; store.set('live', on);
  $('#live').setAttribute('aria-pressed', String(on));
  lv.paused = ''; lv.auto = 0; lv.sent = null; lv.shown = null; lv.msg = null;
  if (!on) { lv.ctl?.abort(); stopLoop(); }
  if (on) startCamera();
  else if (isLive()) mode('live');
  else hud();
}
$('#live').onclick = () => setLive(!lv.on);
// Any touch means someone is using the app, so Live may keep going.
$('.stage').addEventListener('pointerdown', () => { lv.auto = 0; }, true);

/* ---------- history, kept on this phone in IndexedDB ---------- */
const db = (() => {
  let p;
  const open = () => p ||= new Promise((ok, no) => {
    const r = indexedDB.open('plantid', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('finds', { keyPath: 'id' });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  const run = async (mode, fn) => {
    const d = await open();
    return new Promise((ok, no) => {
      const t = d.transaction('finds', mode), q = fn(t.objectStore('finds'));
      t.oncomplete = () => ok(q?.result);
      t.onerror = t.onabort = () => no(t.error);
    });
  };
  return { all: () => run('readonly', s => s.getAll()), put: v => run('readwrite', s => s.put(v)), del: id => run('readwrite', s => s.delete(id)) };
})();
async function loadFinds() {
  try { st.finds = (await db.all()).sort((a, b) => b.at - a.at); }
  catch { grid.innerHTML = '<p class="empty">Your finds can’t be kept in this browser (private browsing may be on).</p>'; return; }
  renderLog();
}
async function save(cur, thumbs) {
  try {
    await db.put({ id: cur.id, at: cur.at, organs: cur.organs, thumbs, list: cur.list });
    navigator.storage?.persist?.().catch(() => {});
    if (st.cur === cur) note('Saved to your finds.');
    await loadFinds();
  } catch {
    if (st.cur === cur) note('Couldn’t save this one to your finds.');
  }
}
async function remove(btn) {
  if (!btn.dataset.arm) {
    btn.dataset.arm = '1'; btn.textContent = 'Tap again to remove';
    setTimeout(() => { if (btn.isConnected) { delete btn.dataset.arm; btn.textContent = 'Remove from finds'; } }, 3000);
    return;
  }
  btn.disabled = true;
  try {
    await db.del(st.cur.id);
    newPlant(false); await loadFinds();
  } catch { btn.disabled = false; note('Couldn’t remove it. Try again.'); }
}
function renderLog() {
  st.urls.forEach(URL.revokeObjectURL); st.urls = [];
  const q = st.filter.trim().toLowerCase();
  const name = f => f.list?.[0]?.common?.[0] || f.list?.[0]?.sci || 'Unknown';
  const list = st.finds.filter(f => !q || f.list?.some(r => `${r.sci} ${r.common.join(' ')}`.toLowerCase().includes(q)));
  const n = st.finds.length;
  $('#count').textContent = n ? `${n} plant${n > 1 ? 's' : ''}` : '';
  $('#q').hidden = n < 6;
  if (!list.length) { grid.innerHTML = `<p class="empty">${n ? 'No finds match that search.' : 'Nothing yet. Every plant you identify is kept here, on this phone.'}</p>`; return; }
  grid.innerHTML = list.map(f => {
    const blob = f.thumbs?.[0];
    const src = blob instanceof Blob ? URL.createObjectURL(blob) : '';
    if (src) st.urls.push(src);
    const top = f.list?.[0];
    return `<button class="find${st.cur?.id === f.id ? ' on' : ''}" type="button" data-id="${esc(f.id)}">${src ? `<img src="${src}" alt="">` : '<span class="noimg"></span>'}<b>${esc(name(f))}</b><i>${esc(top?.common?.length ? top.sci : '')}</i><small>${esc(day(f.at))}</small></button>`;
  }).join('');
}
grid.addEventListener('click', e => {
  const b = e.target.closest('.find'); if (!b || st.busy) return;
  const f = st.finds.find(x => x.id === b.dataset.id); if (!f) return;
  st.photos.forEach(p => URL.revokeObjectURL(p.url));
  st.photos = []; st.plantId = null; renderTray(); say('');
  stopCamera(); mode('idle');
  st.cur = { id: f.id, at: f.at, list: f.list || [], organs: f.organs || [], thumbs: f.thumbs || [], fromHistory: true };
  st.note = '';
  renderResult(); renderLog(); reveal();
});
$('#q').addEventListener('input', e => { st.filter = e.target.value; renderLog(); });

/* ---------- the answer ---------- */
function renderResult() {
  st.resultUrls.forEach(URL.revokeObjectURL); st.resultUrls = [];
  const c = st.cur;
  if (!c) { out.hidden = true; out.innerHTML = ''; return; }
  out.hidden = false;
  const photoMode = !c.fromHistory && !c.live;
  const acts = [
    photoMode && st.photos.length < MAX_PHOTOS ? '<button class="btn" id="more" type="button">Add another photo</button>' : '',
    !c.none ? `<button class="btn ghost" id="share" type="button">${navigator.share ? 'Share' : 'Copy'}</button>` : '',
    c.fromHistory ? '<button class="btn ghost" id="del" type="button">Remove from finds</button>' : '',
    photoMode ? '<button class="btn ghost" id="again" type="button">New plant</button>' : ''
  ].join('');
  if (c.none) {
    out.innerHTML = `<p class="lead">No match</p><h2>Pl@ntNet didn’t recognise a plant</h2>
      <p class="tip">Get closer so one leaf or flower fills most of the frame, in good light and in focus, against a plain background if you can. Then try again, or add a photo of another part.</p>
      <div class="acts">${acts}</div>`;
    return;
  }
  const top = c.list[0];
  const lang = LANGS.includes(settings.lang) ? settings.lang : 'en';
  const links = [
    top.gbif && /^\d+$/.test(top.gbif) ? `<a href="https://www.gbif.org/species/${top.gbif}" target="_blank" rel="noopener">GBIF</a>` : '',
    `<a href="https://${lang}.wikipedia.org/wiki/${encodeURIComponent(top.sci.replace(/ /g, '_'))}" target="_blank" rel="noopener">Wikipedia</a>`,
    top.powo && /^[\w.-]+$/.test(top.powo) ? `<a href="https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:${top.powo}" target="_blank" rel="noopener">Plants of the World</a>` : ''
  ].join('');
  let mine = '';
  if (c.fromHistory && c.thumbs.length) {
    mine = '<h3>Your photos</h3><div class="mine">' + c.thumbs.filter(t => t instanceof Blob).map(t => { const u = URL.createObjectURL(t); st.resultUrls.push(u); return `<img src="${u}" alt="">`; }).join('') + '</div>';
  }
  const weak = top.score < 0.4 && !c.fromHistory
    ? `<p class="tip">${c.live
      ? 'Not a confident match. Get closer to one leaf or flower, or turn Live off to combine photos of several parts of the plant.'
      : 'Not a confident match. A photo of a different part of the same plant, such as a flower, fruit or the back of a leaf, usually settles it.'}</p>` : '';
  out.innerHTML = `
    <p class="lead">${word(top.score)} · ${pct(top.score)}% match${c.live ? ' · Live' : ''}</p>
    <h2>${esc(top.common[0] || top.sci)}</h2>
    <p class="sci"><i>${esc(top.sci)}</i>${top.author ? ` <small>${esc(top.author)}</small>` : ''}${top.family ? ` · ${esc(top.family)}` : ''}</p>
    ${top.common.length > 1 ? `<p class="also">Also called ${top.common.slice(1).map(esc).join(', ')}</p>` : ''}
    ${top.images.length ? `<div class="refs" aria-label="Reference photos of ${esc(top.sci)}">${top.images.map(im => `<figure><img src="${esc(im.m || im.s)}" alt="${esc(top.sci)} ${esc(im.organ)}" loading="lazy"><figcaption>${esc(im.organ ? im.organ[0].toUpperCase() + im.organ.slice(1) : '')}${im.cite ? ' · ' + esc(im.cite) : ''}</figcaption></figure>`).join('')}</div>` : ''}
    ${mine}
    <h3>${c.list.length > 1 ? 'Best match and lookalikes' : 'Match'}</h3>
    <div class="bars">${c.list.map((r, i) => `<div class="bar-row${i ? '' : ' top'}">${r.images[0]?.s || r.images[0]?.m ? `<img src="${esc(r.images[0].s || r.images[0].m)}" alt="" loading="lazy">` : '<span class="noimg"></span>'}<span><b>${esc(r.common[0] || r.sci)}</b>${r.common[0] ? ` <i>${esc(r.sci)}</i>` : ''}</span><span class="bv">${pct(r.score)}%</span><span class="bt"><span style="width:${pct(r.score)}%"></span></span></div>`).join('')}</div>
    <div class="links">${links}</div>
    ${weak}
    <div class="acts">${acts}</div>
    <p class="note" id="note">${esc(st.note)}</p>`;
}
out.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const top = () => frame.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' });
  if (b.id === 'more') { top(); setLiveQuiet(false); startCamera(); }
  else if (b.id === 'again') { top(); newPlant(true); }
  else if (b.id === 'del') remove(b);
  else if (b.id === 'share') {
    const r = st.cur.list[0];
    const text = `${r.common[0] ? `${r.common[0]} (${r.sci})` : r.sci}: ${pct(r.score)}% match on Pl@ntNet`;
    const url = `https://${settings.lang}.wikipedia.org/wiki/${encodeURIComponent(r.sci.replace(/ /g, '_'))}`;
    if (navigator.share) { navigator.share({ title: r.common[0] || r.sci, text, url }).catch(() => {}); return; }
    try { await navigator.clipboard.writeText(`${text}\n${url}`); b.textContent = 'Copied'; } catch { b.textContent = 'Couldn’t copy'; }
  }
});
// "Add another photo" belongs to photo mode, so it turns Live off for the next shot.
function setLiveQuiet(on) { if (lv.on !== on) { lv.on = on; store.set('live', on); $('#live').setAttribute('aria-pressed', String(on)); stopLoop(); } }

/* ---------- controls ---------- */
function renderOrgans() {
  $('#organs').innerHTML = ORGANS.map(([v, l]) => `<button type="button" role="radio" aria-checked="${st.organ === v}" data-v="${v}">${l}</button>`).join('');
}
$('#organs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  st.organ = b.dataset.v; store.set('organ', st.organ); renderOrgans();
  lv.sent = null; // a different plant part is a new question, even for the same view
});
$('#shutter').onclick = async () => {
  if (st.busy) return;
  if (!isLive()) return startCamera();
  if (lv.on) { // Live: ask now about whatever is in view
    if (lv.busy) return;
    lv.paused = ''; flash();
    return liveIdentify(look());
  }
  const blob = await grab();
  flash();
  await addPhoto(blob);
  if (blob) identify();
};
$('#start-cam').onclick = () => startCamera();
$('#files').addEventListener('change', async e => {
  const files = [...(e.target.files || [])]; e.target.value = '';
  if (!files.length) return;
  lv.ctl?.abort();
  if (st.cur?.fromHistory || st.cur?.live || !st.plantId) newPlant(false);
  const room = MAX_PHOTOS - st.photos.length;
  if (files.length > room) say(`Only the first ${room} photo${room === 1 ? '' : 's'} were used: Pl@ntNet takes ${MAX_PHOTOS} per plant.`);
  for (const f of files.slice(0, room)) await addPhoto(await fromFile(f));
  if (st.photos.length) identify();
});
frame.addEventListener('dragover', e => { e.preventDefault(); frame.classList.add('drag'); });
frame.addEventListener('dragleave', () => frame.classList.remove('drag'));
frame.addEventListener('drop', async e => {
  e.preventDefault(); frame.classList.remove('drag');
  const f = [...(e.dataTransfer?.files || [])].find(x => x.type.startsWith('image/'));
  if (f) { lv.ctl?.abort(); await addPhoto(await fromFile(f)); identify(); }
});

/* ---------- settings ---------- */
const dlg = $('#settings');
function openSettings() {
  if (dlg.open) return;
  $('#origin').textContent = location.origin;
  $('#key').value = settings.key; $('#key').type = 'password'; $('#show-key').textContent = 'Show';
  $('#lang').value = settings.lang;
  dlg.returnValue = '';
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent), standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#install-hint').textContent = standalone ? '' : ios
    ? 'To put Plant ID on your home screen: tap the Share button in Safari, then Add to Home Screen.'
    : 'To put Plant ID on your home screen: open your browser menu and choose Install app or Add to Home screen.';
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
}
$('#open-settings').onclick = openSettings;
$('#show-key').onclick = () => { const k = $('#key'); const show = k.type === 'password'; k.type = show ? 'text' : 'password'; $('#show-key').textContent = show ? 'Hide' : 'Show'; };
$('#copy-origin').onclick = async e => {
  try { await navigator.clipboard.writeText(location.origin); e.target.textContent = 'Copied'; } catch { e.target.textContent = 'Select and copy it'; }
};
dlg.addEventListener('close', () => {
  if (dlg.returnValue !== 'save') return;
  settings.key = $('#key').value.trim();
  settings.lang = $('#lang').value;
  store.set('key', settings.key); store.set('lang', settings.lang);
  if (settings.key && /API key/.test($('#msg').textContent)) say('');
});

/* ---------- install ---------- */
let installEvt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('#install').hidden = false; });
$('#install').onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; $('#install').hidden = true; };
addEventListener('appinstalled', () => { $('#install').hidden = true; });
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

/* ---------- start ---------- */
renderOrgans(); showQuota(); loadFinds();
$('#live').setAttribute('aria-pressed', String(lv.on));
st.plantId = newId();
if (!settings.key) openSettings();
else if (store.get('camOK', false)) {
  // Only start the camera without a tap when it was allowed before and the browser says it still is.
  navigator.permissions?.query({ name: 'camera' }).then(p => { if (p.state === 'granted') startCamera(); }).catch(() => {});
}
}
