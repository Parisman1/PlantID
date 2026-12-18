// Plant ID: a home-screen web app that identifies plants with the Pl@ntNet API.
// Everything runs on the phone: the API key and the history of finds never leave it,
// except for the photos and key sent to Pl@ntNet to identify a plant.
'use strict';
{
const API = 'https://my-api.plantnet.org/v2/identify/all';
const MAX_PHOTOS = 5;
const ORGANS = [['auto', 'Auto'], ['leaf', 'Leaf'], ['flower', 'Flower'], ['fruit', 'Fruit'], ['bark', 'Bark']];
const LANGS = ['en', 'fr', 'es', 'pt', 'de', 'it', 'nl', 'ca', 'pl', 'cs', 'tr', 'ja', 'zh', 'ar'];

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
  plantId: null, photos: [], busy: false, ctl: null, timedOut: false,
  cur: null, finds: [], filter: '', urls: [], resultUrls: [], note: ''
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

/* ---------- camera ---------- */
function mode(m) {
  frame.classList.remove('idle', 'live', 'still');
  frame.classList.add(m);
  $('#shutter').setAttribute('aria-label', m === 'live' ? 'Take photo' : 'Start camera');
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
  st.stream?.getTracks().forEach(t => t.stop());
  st.stream = null; video.srcObject = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { st.resume = !!st.stream; stopCamera(); }
  else if (st.resume && frame.classList.contains('live')) { st.resume = false; startCamera(); }
});

// Grab what the viewfinder shows (cropped to the frame), as a JPEG at most 1600px long.
function grab() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return Promise.resolve(null);
  const box = frame.getBoundingClientRect(), want = box.width / box.height;
  let sw = vw, sh = vh;
  if (vw / vh > want) sw = vh * want; else sh = vw / want;
  const sx = (vw - sw) / 2, sy = (vh - sh) / 2, k = Math.min(1, 1600 / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  c.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, 'image/jpeg', .9));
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

/* ---------- the photos of the current plant ---------- */
async function addPhoto(blob) {
  if (!blob) return say('That photo couldn’t be read. Try another one.');
  if (!st.plantId || st.cur?.fromHistory) newPlant(false);
  if (st.photos.length >= MAX_PHOTOS) return say(`Pl@ntNet takes up to ${MAX_PHOTOS} photos of one plant. Tap New plant to start over.`);
  const thumb = await thumbOf(blob);
  st.photos.push({ blob, thumb, organ: st.organ, url: URL.createObjectURL(blob) });
  showStill(st.photos.at(-1).url);
  renderTray();
}
function showStill(url) {
  stopCamera();
  still.src = url;
  mode('still');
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
    + (left > 0 && st.photos.length ? `<p>Add a photo of another part (leaf, flower, fruit, bark) to sharpen the match. ${left} more allowed.</p>` : '');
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
function failText(e) {
  const host = location.origin;
  if (e?.status === 401) return 'Pl@ntNet didn’t accept your API key. Check it in Settings.';
  if (e?.status === 403) return `Pl@ntNet refused this app. In your Pl@ntNet API key settings, make sure “Expose my API key” is ticked and ${host} is under Authorized domains.`;
  if (e?.status === 429) return 'You’ve reached today’s Pl@ntNet limit, or sent too many at once. The daily count resets at midnight UTC.';
  if (e?.status === 413) return 'Those photos are too large for Pl@ntNet. Try fewer photos.';
  if (e?.status === 400 || e?.status === 415) return 'Pl@ntNet couldn’t read this request' + (e.message ? `: ${e.message}` : '.');
  if (e?.status) return `Pl@ntNet had a problem (error ${e.status}). Try again in a moment.`;
  if (st.timedOut) return 'Pl@ntNet took too long to answer. Try again.';
  if (!navigator.onLine) return 'You’re offline. Connect to the internet and try again.';
  return `Couldn’t reach Pl@ntNet. If this keeps happening, check in your Pl@ntNet API key settings that “Expose my API key” is ticked and ${host} is listed under Authorized domains.`;
}
async function identify() {
  if (st.busy || !st.photos.length) return;
  if (!settings.key) { say('Add your Pl@ntNet API key to start identifying.'); return openSettings(); }
  st.busy = true; st.timedOut = false; st.ctl = new AbortController();
  frame.classList.add('busy'); $('#controls').classList.add('off'); say('');
  const timer = setTimeout(() => { st.timedOut = true; st.ctl.abort(); }, 45000);
  const url = new URL(API);
  url.searchParams.set('include-related-images', 'true');
  url.searchParams.set('lang', settings.lang);
  url.searchParams.set('api-key', settings.key);
  const form = new FormData();
  for (const p of st.photos) { form.append('organs', p.organ); form.append('images', p.blob, 'plant.jpg'); }
  try {
    const res = await fetch(url, { method: 'POST', body: form, signal: st.ctl.signal });
    let body = null;
    try { body = await res.json(); } catch {}
    if (res.status === 404) {
      st.cur = { id: st.plantId, none: true };
      renderResult(); reveal();
      return;
    }
    if (!res.ok) throw { status: res.status, message: S(body?.message || body?.error) };
    const r = parse(body);
    if (r.remaining != null) { store.set('left', { n: r.remaining, day: new Date().toISOString().slice(0, 10) }); showQuota(); }
    if (!r.list.length) { st.cur = { id: st.plantId, none: true }; renderResult(); reveal(); return; }
    st.cur = { id: st.plantId, at: st.cur?.id === st.plantId && st.cur.at ? st.cur.at : Date.now(), list: r.list, organs: st.photos.map(p => p.organ) };
    st.note = '';
    renderResult(); reveal();
    save(st.cur, st.photos.map(p => p.thumb).filter(Boolean));
  } catch (e) {
    if (st.ctl.signal.aborted && !st.timedOut) say('Stopped.', ['Try again', identify]);
    else say(failText(e), ['Try again', identify]);
  } finally {
    clearTimeout(timer);
    st.busy = false; frame.classList.remove('busy'); $('#controls').classList.remove('off');
  }
}
function reveal() { out.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' }); }
$('#stop').onclick = () => st.ctl?.abort();

function showQuota() {
  const q = store.get('left', null);
  $('#quota').textContent = q && q.day === new Date().toISOString().slice(0, 10) ? `${q.n} left today` : '';
}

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
  try { await db.del(st.cur.id); newPlant(false); await loadFinds(); }
  catch { btn.disabled = false; note('Couldn’t remove it. Try again.'); }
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
  const acts = [
    !c.fromHistory && st.photos.length < MAX_PHOTOS ? '<button class="btn" id="more" type="button">Add another photo</button>' : '',
    !c.none ? `<button class="btn ghost" id="share" type="button">${navigator.share ? 'Share' : 'Copy'}</button>` : '',
    c.fromHistory ? '<button class="btn ghost" id="del" type="button">Remove from finds</button>' : '',
    '<button class="btn ghost" id="again" type="button">New plant</button>'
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
  out.innerHTML = `
    <p class="lead">${word(top.score)} · ${pct(top.score)}% match</p>
    <h2>${esc(top.common[0] || top.sci)}</h2>
    <p class="sci"><i>${esc(top.sci)}</i>${top.author ? ` <small>${esc(top.author)}</small>` : ''}${top.family ? ` · ${esc(top.family)}` : ''}</p>
    ${top.common.length > 1 ? `<p class="also">Also called ${top.common.slice(1).map(esc).join(', ')}</p>` : ''}
    ${top.images.length ? `<div class="refs" aria-label="Reference photos of ${esc(top.sci)}">${top.images.map(im => `<figure><img src="${esc(im.m || im.s)}" alt="${esc(top.sci)} ${esc(im.organ)}" loading="lazy"><figcaption>${esc(im.organ ? im.organ[0].toUpperCase() + im.organ.slice(1) : '')}${im.cite ? ' · ' + esc(im.cite) : ''}</figcaption></figure>`).join('')}</div>` : ''}
    ${mine}
    <h3>${c.list.length > 1 ? 'Best match and lookalikes' : 'Match'}</h3>
    <div class="bars">${c.list.map((r, i) => `<div class="bar-row${i ? '' : ' top'}">${r.images[0]?.s || r.images[0]?.m ? `<img src="${esc(r.images[0].s || r.images[0].m)}" alt="" loading="lazy">` : '<span class="noimg"></span>'}<span><b>${esc(r.common[0] || r.sci)}</b>${r.common[0] ? ` <i>${esc(r.sci)}</i>` : ''}</span><span class="bv">${pct(r.score)}%</span><span class="bt"><span style="width:${pct(r.score)}%"></span></span></div>`).join('')}</div>
    <div class="links">${links}</div>
    ${top.score < 0.4 && !c.fromHistory ? `<p class="tip">Not a confident match. A photo of a different part of the same plant, such as a flower, fruit or the back of a leaf, usually settles it.</p>` : ''}
    <div class="acts">${acts}</div>
    <p class="note" id="note">${esc(st.note)}</p>`;
}
out.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'more') { frame.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' }); startCamera(); }
  else if (b.id === 'again') { frame.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' }); newPlant(true); }
  else if (b.id === 'del') remove(b);
  else if (b.id === 'share') {
    const r = st.cur.list[0];
    const text = `${r.common[0] ? `${r.common[0]} (${r.sci})` : r.sci}: ${pct(r.score)}% match on Pl@ntNet`;
    const url = `https://${settings.lang}.wikipedia.org/wiki/${encodeURIComponent(r.sci.replace(/ /g, '_'))}`;
    if (navigator.share) { navigator.share({ title: r.common[0] || r.sci, text, url }).catch(() => {}); return; }
    try { await navigator.clipboard.writeText(`${text}\n${url}`); b.textContent = 'Copied'; } catch { b.textContent = 'Couldn’t copy'; }
  }
});

/* ---------- controls ---------- */
function renderOrgans() {
  $('#organs').innerHTML = ORGANS.map(([v, l]) => `<button type="button" role="radio" aria-checked="${st.organ === v}" data-v="${v}">${l}</button>`).join('');
}
$('#organs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  st.organ = b.dataset.v; store.set('organ', st.organ); renderOrgans();
});
$('#shutter').onclick = async () => {
  if (st.busy) return;
  if (!frame.classList.contains('live')) return startCamera();
  const blob = await grab();
  frame.classList.remove('flash'); void frame.offsetWidth; frame.classList.add('flash');
  await addPhoto(blob);
  if (blob) identify();
};
$('#start-cam').onclick = () => startCamera();
$('#new-plant').onclick = () => newPlant(true);
$('#files').addEventListener('change', async e => {
  const files = [...(e.target.files || [])]; e.target.value = '';
  if (!files.length) return;
  if (st.cur?.fromHistory || !st.plantId) newPlant(false);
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
  if (f) { await addPhoto(await fromFile(f)); identify(); }
});

/* ---------- settings ---------- */
const dlg = $('#settings');
function openSettings() {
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
st.plantId = newId();
if (!settings.key) openSettings();
else if (store.get('camOK', false)) {
  // Only start the camera without a tap when it was allowed before and the browser says it still is.
  navigator.permissions?.query({ name: 'camera' }).then(p => { if (p.state === 'granted') startCamera(); }).catch(() => {});
}
}
