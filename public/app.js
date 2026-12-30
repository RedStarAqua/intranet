/* IntraNet Hub — the door. Module list comes from /api/modules (modules.json — same source as the shell bar). */
const groupsEl = document.getElementById('groups');
const gatesEl = document.getElementById('gates');
const gateHeadEl = document.getElementById('gate-head');
const gateTitleEl = document.getElementById('gate-title');
const gateSubEl = document.getElementById('gate-sub');
const crumbEl = document.getElementById('crumb');
const emptyEl = document.getElementById('empty');
const qEl = document.getElementById('q');
const statusEl = document.getElementById('statusline');
const cards = [];
const hrefs = {};
let todayData = null;
let captureItems = [];
let captureOwner = null;
let outboxItems = [];
let flushingOutbox = false;

/* Phase 0 of Field Sync: an offline outbox for capture.
   Intent is queued locally under the signed-in account and flushed with an idempotent
   op_id; the server remains the source of truth. The hub has no IndexedDB/Huly token. */
const OUTBOX_DB = 'intranet-outbox';
const OUTBOX_STORE = 'captures';
const OUTBOX_MAX = 100;
const ACCOUNT_KEY = 'intranet.account';
const MODULES_KEY = 'intranet.modules';

function cachedAccount() {
  try {
    const d = JSON.parse(localStorage.getItem(ACCOUNT_KEY) || 'null');
    return d && d.email ? d.email : null;
  } catch (e) { return null; }
}

function setCachedAccount(email) {
  try {
    if (email) localStorage.setItem(ACCOUNT_KEY, JSON.stringify({ email }));
    else localStorage.removeItem(ACCOUNT_KEY);
  } catch (e) {}
}

function newOpId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'op-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

function outboxOpen() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(OUTBOX_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) db.createObjectStore(OUTBOX_STORE, { keyPath: 'op_id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('outbox open failed'));
  });
}

function outboxReq(mode, fn) {
  return outboxOpen().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX_STORE, mode);
    const req = fn(tx.objectStore(OUTBOX_STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('outbox request failed'));
    tx.oncomplete = () => db.close();
    tx.onabort = () => reject(tx.error || new Error('outbox transaction aborted'));
  }));
}

async function outboxList(owner) {
  const rows = await outboxReq('readonly', (s) => s.getAll());
  return (rows || []).filter((x) => x && x.owner === owner).sort((a, b) => (b.at || 0) - (a.at || 0));
}

function outboxPut(item) { return outboxReq('readwrite', (s) => s.put(item)); }
function outboxDelete(opId) { return outboxReq('readwrite', (s) => s.delete(opId)); }

async function resolveCaptureOwner() {
  try {
    const r = await fetch('/api/sso/me', { cache: 'no-store' });
    if (r.ok) {
      const d = await r.json();
      if (d && d.email) { setCachedAccount(d.email); return d.email; }
    }
    if (r.status === 401) { setCachedAccount(null); return null; }
  } catch (e) {}
  return cachedAccount();
}

/* Phones: the Chat centre opens the Element app when it is installed. A page cannot
   detect an installed app, so we try the matrix: URI and fall back to Element Web if
   the page is still in front after a moment. */
const CHAT_APP_URI = 'matrix:r/intranet:mesh.internal';
function isPhone() { return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || ''); }
function openChatApp(deep, web) {
  let left = false;
  const onVis = () => { if (document.hidden) left = true; };
  document.addEventListener('visibilitychange', onVis);
  setTimeout(() => {
    document.removeEventListener('visibilitychange', onVis);
    if (!left && !document.hidden) location.href = web;
  }, 1300);
  location.href = deep;
}
document.addEventListener('click', (ev) => {
  const a = ev.target && ev.target.closest ? ev.target.closest('a[data-chat-app]') : null;
  if (!a) return;
  ev.preventDefault();
  openChatApp(a.dataset.chatApp, a.href);
});

// "/" is the gates screen (three doors, Chat in the middle); /gate/<id> is one gate's page
const gateId = (location.pathname.match(/^\/gate\/([a-z0-9_-]+)\/?$/i) || [])[1] || null;

function hrefOf(id) {
  return hrefs[id] || '#';
}

function buildTiles(groups) {
  for (const g of groups) {
    const sec = document.createElement('section');
    sec.className = 'group';
    sec.dataset.group = g.title;
    const h = document.createElement('h2');
    h.textContent = g.title;
    sec.appendChild(h);
    const grid = document.createElement('div');
    grid.className = 'grid';
    for (const m of g.items) {
      const planned = !m.href || m.status === 'planned';
      const a = document.createElement(planned ? 'div' : 'a');
      a.className = 'card' + (planned ? ' planned' : '');
      if (!planned) a.href = m.href;
      a.dataset.id = m.id;
      a.dataset.search = (m.name + ' ' + (m.desc || '') + ' ' + g.title + ' ' + m.id).toLowerCase();
      a.innerHTML = '<img src="' + m.icon + '" alt="" width="30" height="30" loading="lazy">' +
        '<span><span class="name"></span><span class="desc"></span></span>' +
        (planned ? '<span class="soon">planned</span>' : '<span class="dot" data-id="' + m.id + '" title="status unknown"></span>');
      a.querySelector('.name').textContent = m.name;
      a.querySelector('.desc').textContent = m.desc || '';
      grid.appendChild(a);
      cards.push(a);
    }
    sec.appendChild(grid);
    groupsEl.appendChild(sec);
  }
}

/* --- search / filter --- */
function applyFilter() {
  const q = qEl.value.trim().toLowerCase();
  let shown = 0;
  for (const c of cards) {
    const hit = !q || c.dataset.search.includes(q);
    c.style.display = hit ? '' : 'none';
    if (hit) shown++;
  }
  for (const sec of groupsEl.querySelectorAll('.group')) {
    const any = [...sec.querySelectorAll('.card')].some(c => c.style.display !== 'none');
    sec.style.display = any ? '' : 'none';
  }
  emptyEl.hidden = shown > 0;
  if (!gateId) {
    // the gates screen is the empty-query view; search results replace it while typing
    gatesEl.hidden = !!q;
    groupsEl.hidden = !q;
  }
}

qEl.addEventListener('input', applyFilter);

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); qEl.focus(); qEl.select(); return; }
  if (e.key === 'Escape' && document.activeElement === qEl) { qEl.value = ''; applyFilter(); qEl.blur(); return; }
  if (e.key === 'Enter' && document.activeElement === qEl) {
    const first = cards.find(c => c.style.display !== 'none');
    if (first) window.location.href = first.href;
  }
  if (e.key === '/' && document.activeElement !== qEl && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault(); qEl.focus();
  }
  if (e.key === 'c' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const tag = ((document.activeElement && document.activeElement.tagName) || '').toLowerCase();
    if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
      const ci = document.getElementById('capture-input');
      const cap = document.getElementById('capture');
      if (ci && cap && !cap.hidden) { e.preventDefault(); ci.focus(); }
    }
  }
});
if (/mac|iphone|ipad/i.test(navigator.platform || '')) document.getElementById('kbd').textContent = '\u2318 K';

/* --- live status dots --- */
async function loadStatus() {
  try {
    const r = await fetch('/api/status', { cache: 'no-store' });
    const data = await r.json();
    const svc = data.services || {};
    let up = 0, total = 0;
    for (const [id, ok] of Object.entries(svc)) {
      total++; if (ok) up++;
      const d = document.querySelector('.dot[data-id="' + id + '"]');
      if (d) { d.classList.toggle('up', !!ok); d.classList.toggle('down', !ok); d.title = ok ? 'reachable' : 'unreachable'; }
    }
    statusEl.textContent = up + ' of ' + total + ' modules reachable';
  } catch (e) {
    statusEl.textContent = 'status unavailable';
  }
}

/* --- the today line (rail 4): live numbers under the shared session --- */
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function loadToday() {
  const el = document.getElementById('today');
  if (!el) return;
  if (gateId) { el.hidden = true; return; }   // Today lives on the front page only
  try {
    const r = await fetch('/api/today', { cache: 'no-store' });
    const d = await r.json();
    if (!d.signedIn) { el.hidden = true; return; }
    todayData = d;
    const parts = [];
    if (d.ap) {
      if (d.ap.overdue) parts.push('<a class="warn" href="' + hrefOf('ap') + '">' + d.ap.overdue + ' overdue</a>');
      if (d.ap.dueToday) parts.push('<a href="' + hrefOf('ap') + '">' + d.ap.dueToday + ' due today</a>');
      if (!d.ap.overdue && !d.ap.dueToday) parts.push('<a href="' + hrefOf('ap') + '">' + d.ap.open + ' open APs</a>');
    }
    if (d.time) {
      let t = '<a href="' + hrefOf('time') + '">' + (d.time.seconds ? d.time.label + ' tracked' : 'nothing tracked') + ' today</a>';
      if (d.time.active) t += ' <span class="rec">&#9679; recording' + (d.time.active.description ? ': ' + escapeHtml(d.time.active.description) : '') + '</span>';
      parts.push(t);
    }
    if (d.captures) parts.push('<a href="#capture">' + d.captures + ' captured</a>');
    if (!parts.length) { el.hidden = true; return; }
    el.innerHTML = '<span class="tlabel">Today</span>' + parts.join('<span class="tsep">&middot;</span>');
    el.hidden = false;
  } catch (e) {
    el.hidden = true;
  }
}

/* --- capture box (rail 4): one inbox, triage later --- */
function captureMsg(text, ok) {
  const m = document.getElementById('capture-msg');
  if (!m) return;
  m.textContent = text;
  m.className = 'cmsg' + (ok ? ' ok' : (text ? ' err' : ''));
  clearTimeout(captureMsg._t);
  if (text) captureMsg._t = setTimeout(() => { m.textContent = ''; m.className = 'cmsg'; }, 6000);
}

function fmtAge(ts) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return new Date(ts * 1000).toLocaleDateString();
}

function renderCaptures() {
  const ul = document.getElementById('capture-list');
  if (!ul) return;
  ul.innerHTML = '';
  const pending = (outboxItems || []).map((i) => Object.assign({}, i, { __pending: true }));
  const fresh = captureItems.filter(i => i.status === 'new').slice(0, 8);
  const rows = pending.concat(fresh).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 12);
  ul.hidden = rows.length === 0;
  const projects = (todayData && todayData.ap && todayData.ap.projects) || [];
  for (const it of rows) {
    const li = document.createElement('li');
    if (it.__pending) li.className = 'pending';
    const t = document.createElement('span'); t.className = 'ctext'; t.textContent = it.text;
    const age = document.createElement('span'); age.className = 'cage'; age.textContent = fmtAge(it.capturedAt || it.at);
    li.append(t, age);
    if (it.__pending) {
      const tag = document.createElement('span'); tag.className = 'cqueued'; tag.textContent = 'queued'; tag.title = 'Saved on this device; sends when IntraNet is reachable';
      const del = document.createElement('button'); del.type = 'button'; del.className = 'cbtn cdel'; del.textContent = '\u00d7'; del.title = 'Delete from outbox';
      del.addEventListener('click', async () => {
        try { await outboxDelete(it.op_id); } catch (e) {}
        outboxItems = outboxItems.filter(x => x.op_id !== it.op_id);
        renderCaptures();
      });
      li.append(tag, del);
      ul.appendChild(li);
      continue;
    }
    const sel = document.createElement('select'); sel.className = 'cproj'; sel.title = 'Which commission project to log this AP in';
    const ph = document.createElement('option'); ph.value = ''; ph.textContent = 'project...'; sel.appendChild(ph);
    for (const p of projects) {
      const o = document.createElement('option'); o.value = p.id; o.textContent = p.id; o.title = p.name; sel.appendChild(o);
    }
    const ap = document.createElement('button'); ap.type = 'button'; ap.className = 'cbtn'; ap.textContent = '\u2192 AP';
    ap.addEventListener('click', async () => {
      if (!sel.value) { sel.focus(); return; }
      ap.disabled = true;
      try {
        const r = await fetch('/api/capture/ap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: it.id, project: sel.value }) });
        const d = await r.json();
        if (d.ok) { captureItems = captureItems.filter(x => x.id !== it.id); renderCaptures(); captureMsg('Logged as ' + d.identifier, true); loadToday(); }
        else { captureMsg(d.error || 'AP Log refused it', false); ap.disabled = false; }
      } catch (e) { captureMsg('hub unreachable', false); ap.disabled = false; }
    });
    const del = document.createElement('button'); del.type = 'button'; del.className = 'cbtn cdel'; del.textContent = '\u00d7'; del.title = 'Delete';
    del.addEventListener('click', async () => {
      await fetch('/api/capture/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: it.id }) });
      captureItems = captureItems.filter(x => x.id !== it.id);
      renderCaptures();
      loadToday();
    });
    li.append(sel, ap, del);
    ul.appendChild(li);
  }
}

async function flushOutbox() {
  if (flushingOutbox || !captureOwner) return 0;
  if (!outboxItems.length) return 0;
  if (navigator.onLine === false) return 0;
  flushingOutbox = true;
  let sent = 0;
  let stopReason = '';
  try {
    const queue = outboxItems.slice().sort((a, b) => (a.at || 0) - (b.at || 0));
    for (const it of queue) {
      let r, d;
      try {
        r = await fetch('/api/capture', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: it.text, op_id: it.op_id, client_at: it.at })
        });
        d = await r.json().catch(() => ({}));
      } catch (e) { stopReason = 'offline'; break; }
      if (r.ok && d.ok) {
        try { await outboxDelete(it.op_id); } catch (e) {}
        outboxItems = outboxItems.filter(x => x.op_id !== it.op_id);
        if (d.item && !captureItems.some(x => x.id === d.item.id)) captureItems.unshift(d.item);
        sent += 1;
        continue;
      }
      if (r.status === 401) { stopReason = 'auth'; break; }
      stopReason = 'refused';
      captureMsg(d.error || ('Hub refused a queued capture (' + r.status + '); it stays queued.'), false);
      break;
    }
  } finally { flushingOutbox = false; }
  if (sent) {
    try {
      const rr = await fetch('/api/capture', { cache: 'no-store' });
      if (rr.ok) { const dd = await rr.json(); captureItems = dd.items || []; }
    } catch (e) {}
  }
  renderCaptures();
  if (sent) {
    captureMsg(sent === 1 ? 'Captured' : 'Sent ' + sent + ' queued captures', true);
    loadToday();
  } else if (stopReason === 'auth') {
    captureMsg('Sign in to send queued captures.', false);
  } else if (stopReason === 'offline' && outboxItems.length) {
    captureMsg('Offline. Saved on this device; will send when IntraNet is back.', true);
  }
  if (sent && outboxItems.length) setTimeout(() => { flushOutbox(); }, 0);
  return sent;
}

async function loadCaptures() {
  const sec = document.getElementById('capture');
  if (!sec) return;
  if (gateId) { sec.hidden = true; return; }  // Capture lives on the front page only
  const owner = await resolveCaptureOwner();
  if (!owner) { captureOwner = null; outboxItems = []; sec.hidden = true; return; }
  captureOwner = owner;
  try {
    const r = await fetch('/api/capture', { cache: 'no-store' });
    if (r.status === 401) {
      setCachedAccount(null);
      captureOwner = null; outboxItems = [];
      sec.hidden = true;
      return;
    }
    if (r.ok) {
      const d = await r.json();
      captureItems = d.items || [];
    }
  } catch (e) { /* offline: cached account + shared shell keep the outbox usable */ }
  try { outboxItems = await outboxList(owner); } catch (e) { outboxItems = []; }
  sec.hidden = false;
  renderCaptures();
  if (outboxItems.length) await flushOutbox();
}

document.getElementById('capture-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const inp = document.getElementById('capture-input');
  const text = inp.value.trim();
  if (!text) return;
  if (!captureOwner) { captureMsg('Sign in first.', false); return; }
  if (outboxItems.length >= OUTBOX_MAX) { captureMsg('Outbox full; reconnect and sync first.', false); return; }
  const item = { op_id: newOpId(), owner: captureOwner, text: text, at: Math.floor(Date.now() / 1000) };
  try {
    await outboxPut(item);
  } catch (e) {
    // No local queue (storage blocked): try a direct send so online capture still works.
    try {
      const r = await fetch('/api/capture', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text, op_id: item.op_id, client_at: item.at })
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.ok) {
        inp.value = '';
        if (d.item && !captureItems.some(x => x.id === d.item.id)) captureItems.unshift(d.item);
        renderCaptures();
        captureMsg('Captured', true);
        loadToday();
        return;
      }
      captureMsg(d.error || 'Could not capture.', false);
      return;
    } catch (e2) {
      captureMsg('Offline and this browser cannot queue locally.', false);
      return;
    }
  }
  outboxItems.unshift(item);
  inp.value = '';
  renderCaptures();
  if (navigator.onLine === false) {
    captureMsg('Offline. Saved on this device; will send when IntraNet is back.', true);
    return;
  }
  const sent = await flushOutbox();
  if (!sent && outboxItems.some(x => x.op_id === item.op_id)) {
    const m = document.getElementById('capture-msg');
    if (m && !m.textContent) captureMsg('Saved on this device; will send when IntraNet is back.', true);
  }
});

window.addEventListener('online', () => { if (captureOwner) flushOutbox(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && captureOwner) flushOutbox(); });

/* --- the gates screen: three doors in a triangle, Chat at the hub --- */
function drawGateWeb() {
  if (!gatesEl || gatesEl.hidden) return;
  const svg = gatesEl.querySelector('.gate-web');
  if (!svg) return;
  const box = gatesEl.getBoundingClientRect();
  if (!box.width || !box.height) return;
  svg.setAttribute('viewBox', '0 0 ' + box.width + ' ' + box.height);
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  const cimg = gatesEl.querySelector('.gate-center .gate-pic');
  if (!cimg) return;
  const cr = cimg.getBoundingClientRect();
  const cx = cr.left + cr.width / 2 - box.left;
  const cy = cr.top + cr.height / 2 - box.top;
  const GAP = 6;                   // a millimetre or two of air between wire and pictogram
  const NS = 'http://www.w3.org/2000/svg';
  gatesEl.querySelectorAll('.gate').forEach((a, i) => {
    const img = a.querySelector('.gate-pic');
    if (!img) return;
    const r = img.getBoundingClientRect();
    const L = r.left - box.left, T = r.top - box.top;
    const R = L + r.width, B = T + r.height;
    const k = r.width * 0.10;      // the tip of the pictogram's rounded corner
    let tx, ty;
    if (i === 0) {
      // the apex wire ends under its caption block, so it never strikes through the words
      tx = cx; ty = a.getBoundingClientRect().bottom - box.top;
    } else if (i === 1) { tx = R - k; ty = T + k; }   // inner corner, bottom-left door
    else { tx = L + k; ty = T + k; }                  // inner corner, bottom-right door
    const dx = tx - cx, dy = ty - cy;
    const len = Math.hypot(dx, dy) || 1;
    const l = document.createElementNS(NS, 'line');
    l.setAttribute('x1', cx.toFixed(1)); l.setAttribute('y1', cy.toFixed(1));
    l.setAttribute('x2', (tx - dx / len * GAP).toFixed(1));
    l.setAttribute('y2', (ty - dy / len * GAP).toFixed(1));
    svg.appendChild(l);
  });
}

function renderGates(data) {
  if (!gatesEl) return;
  const gates = data.gates || [];
  if (!gates.length) return;
  gatesEl.innerHTML = '';

  const NS = 'http://www.w3.org/2000/svg';
  const web = document.createElementNS(NS, 'svg');
  web.setAttribute('class', 'gate-web');
  web.setAttribute('aria-hidden', 'true');
  gatesEl.appendChild(web);

  function gateAnchor(g, cls) {
    const a = document.createElement('a');
    a.className = 'gate ' + cls;
    a.href = '/gate/' + encodeURIComponent(g.id);
    a.dataset.gate = g.id;
    a.innerHTML = '<img class="gate-pic" src="' + g.icon + '" alt="" width="104" height="104">' +
      '<span class="gate-name"></span>' +
      (g.desc ? '<span class="gate-desc"></span>' : '');
    a.querySelector('.gate-name').textContent = g.title;
    if (g.desc) a.querySelector('.gate-desc').textContent = g.desc;
    return a;
  }

  // the three rows are flex children: caption text counts in the spacing
  const top = document.createElement('div');
  top.className = 'gate-row';
  top.appendChild(gateAnchor(gates[0], 'gate-0'));
  gatesEl.appendChild(top);

  if (data.center && data.center.href) {
    const c = data.center;
    const mid = document.createElement('div');
    mid.className = 'gate-row';
    const a = document.createElement('a');
    a.className = 'gate-center';
    a.href = c.href;
    a.title = c.desc || c.name;
    if (c.id === 'chat' && isPhone()) a.dataset.chatApp = CHAT_APP_URI;
    a.innerHTML = '<img class="gate-pic" src="' + c.icon + '" alt="" width="76" height="76"><span class="gate-name"></span>';
    a.querySelector('.gate-name').textContent = c.name || 'Chat';
    mid.appendChild(a);
    gatesEl.appendChild(mid);
  }

  const bottom = document.createElement('div');
  bottom.className = 'gate-row gate-row-bottom';
  gates.slice(1).forEach((g, i) => bottom.appendChild(gateAnchor(g, 'gate-' + (i + 1))));
  gatesEl.appendChild(bottom);

  gatesEl.hidden = false;
  drawGateWeb();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(drawGateWeb);
  if (window.ResizeObserver && !gatesEl.__webObs) {
    gatesEl.__webObs = new ResizeObserver(drawGateWeb);
    gatesEl.__webObs.observe(gatesEl);
  }
}

window.addEventListener('resize', drawGateWeb);

function initPage(data) {
  const gates = data.gates || [];
  for (const g of gates) {
    for (const c of g.categories || []) {
      for (const m of c.items || []) if (m.id && m.href) hrefs[m.id] = m.href;
    }
  }
  if (data.center && data.center.id && data.center.href) hrefs[data.center.id] = data.center.href;

  if (gateId) {
    const gate = gates.find(g => g.id === gateId);
    if (gate) {
      document.title = gate.title + ' · IntraNet';
      window.INTRANET_IDEA_MODULE = gate.title;
      // every level below the front page carries the shell bar (the front page keeps Today + Capture)
      const shell = document.createElement('script');
      shell.src = '/shell.js';
      document.body.appendChild(shell);
      qEl.placeholder = 'Search in ' + gate.title;
      if (crumbEl) crumbEl.hidden = false;
      if (gateHeadEl) {
        gateHeadEl.hidden = false;
        gateTitleEl.textContent = gate.title;
        gateSubEl.textContent = gate.desc || '';
      }
      const lead = document.querySelector('.leadrow');
      if (lead) lead.hidden = true;
      buildTiles((gate.categories || []).map(c => ({ title: c.title, items: c.items || [] })));
      groupsEl.hidden = false;
      return;
    }
  }

  // home: the gates screen; the same modules feed the search results that replace it while typing
  const searchGroups = gates.map(g => ({
    title: g.title,
    items: (g.categories || []).flatMap(c => c.items || [])
  }));
  if (data.center) searchGroups.push({ title: data.center.name || 'Chat', items: [data.center] });
  buildTiles(searchGroups);
  renderGates(data);
  groupsEl.hidden = true;
}

(async () => {
  try {
    const r = await fetch('/api/modules', { cache: 'no-store' });
    if (!r.ok) throw new Error('modules unavailable');
    const data = await r.json();
    try { localStorage.setItem(MODULES_KEY, JSON.stringify(data)); } catch (e) {}
    initPage(data);
  } catch (e) {
    try {
      const cached = JSON.parse(localStorage.getItem(MODULES_KEY) || 'null');
      if (cached) initPage(cached);
    } catch (_) {}
  }
  applyFilter();
  loadStatus();
  if (!gateId) { await loadToday(); await loadCaptures(); }
  const shared = !gateId && new URLSearchParams(location.search).get('text');
  if (shared) {
    const ci = document.getElementById('capture-input');
    ci.value = shared;
    const cap = document.getElementById('capture');
    if (cap && !cap.hidden) ci.focus();
  }
})();

/* Offline shell: the service worker caches the hub page; /api/* stays live-only. */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

/* --- shared session (rail 3): one sign-in, Huly as IdP --- */
(function () {
  const meEl = document.getElementById('me');
  const dlg = document.getElementById('signin');
  const form = document.getElementById('signin-form');
  const errEl = document.getElementById('li-err');
  const codeRow = document.getElementById('li-code-row');
  const goBtn = document.getElementById('li-go');

  async function render() {
    try {
      const r = await fetch('/api/sso/me', { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        setCachedAccount(d.email);
        meEl.innerHTML = '';
        const who = document.createElement('span');
        who.className = 'who';
        who.textContent = (d.name || d.email) + (d.role ? ' · ' + d.role.toLowerCase() : '');
        who.title = d.email;
        const out = document.createElement('button');
        out.type = 'button';
        out.className = 'linkish';
        out.textContent = 'Sign out';
        out.addEventListener('click', async () => {
          setCachedAccount(null);
          captureOwner = null;
          outboxItems = [];
          try { await fetch('/api/sso/logout', { method: 'POST' }); } catch (e) {}
          location.reload();
        });
        meEl.append(who, out);
        return;
      }
      if (r.status === 401) setCachedAccount(null);
    } catch (e) {}
    meEl.innerHTML = '';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'linkish';
    btn.textContent = 'Sign in';
    btn.addEventListener('click', () => {
      errEl.hidden = true; codeRow.hidden = true;
      dlg.showModal();
      document.getElementById('li-email').focus();
    });
    meEl.appendChild(btn);
  }

  document.getElementById('li-cancel').addEventListener('click', () => dlg.close());
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    errEl.hidden = true;
    goBtn.disabled = true;
    try {
      const body = {
        email: document.getElementById('li-email').value.trim(),
        password: document.getElementById('li-pass').value,
        code: document.getElementById('li-code').value.trim() || undefined
      };
      const r = await fetch('/api/sso/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      const d = await r.json().catch(() => ({}));
      if (d.tfaRequired) { codeRow.hidden = false; document.getElementById('li-code').focus(); return; }
      if (!r.ok || !d.ok) throw new Error(d.error || 'Sign-in failed.');
      dlg.close();
      await render();
      await loadToday();
      await loadCaptures();
    } catch (e) {
      errEl.textContent = e.message || String(e);
      errEl.hidden = false;
    } finally {
      goBtn.disabled = false;
    }
  });
  render();
})();

/* --- welcome page switch: the landing page's Enter sets this flag to off --- */
(function () {
  const b = document.getElementById('welcome-toggle');
  if (!b) return;
  b.addEventListener('click', () => {
    try { localStorage.removeItem('intranet.welcome'); } catch (e) {}
    location.href = '/welcome.html';
  });
})();
