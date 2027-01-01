/* IntraNet shell — the shared module bar (rail 2).
   Any module page includes this one script; the module list is the hub's /api/modules (modules.json). */
(function () {
  if (window.__intranetShellLoaded) return;
  window.__intranetShellLoaded = true;

  // the hub is wherever this script was loaded from (works for any domain)
  var HUB = (function () {
    try { if (document.currentScript && document.currentScript.src) return new URL(document.currentScript.src).origin; } catch (e) {}
    return location.origin;
  })();

  function mk(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // avatar — a coloured initials circle; a photo replaces the colour when one arrives
  var AV_COLORS = ['#2f6f5c', '#3a6ea5', '#73559c', '#a3495c', '#a06a25', '#4e7c3a', '#54628f', '#8a4f7f', '#2f7a80', '#8a6a2f'];
  function avWords(name) {
    var s = String(name == null ? '' : name).trim();
    if (s.indexOf(',') >= 0) { var t = s.split(','); s = (t[1] || '') + ' ' + (t[0] || ''); }
    return s.replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/).filter(Boolean);
  }
  function avInit(name) {
    var w = avWords(name);
    if (!w.length) return '?';
    var a = Array.from(w[0])[0] || '?';
    var b = w.length > 1 ? (Array.from(w[w.length - 1])[0] || '') : '';
    return (a + b).toUpperCase();
  }
  function avColor(name) {
    var w = avWords(name);
    var s = (w[0] || '').toLowerCase();
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return AV_COLORS[h % AV_COLORS.length];
  }
  function avNode(name) {
    var e = mk('span', 'ib-av', avInit(name));
    e.style.background = avColor(name);
    e.setAttribute('aria-hidden', 'true');
    return e;
  }
  // HTML-string form for the modules that build rows with innerHTML
  window.ibAvatar = function (name, size) {
    return '<span class="ib-av' + (size ? ' ib-av-' + size : '') + '" style="background:' + avColor(name) + '" aria-hidden="true">' + avInit(name) + '</span>';
  };

  // Phones: the Chat bar link opens the Element app when installed (matrix: URI);
  // if the page is still in front after a moment, fall back to Element Web.
  var CHAT_APP_URI = 'matrix:r/intranet:mesh.internal';
  function isPhone() { return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || ''); }
  function openChatApp(deep, web) {
    var left = false;
    function onVis() { if (document.hidden) left = true; }
    document.addEventListener('visibilitychange', onVis);
    setTimeout(function () {
      document.removeEventListener('visibilitychange', onVis);
      if (!left && !document.hidden) location.href = web;
    }, 1300);
    location.href = deep;
  }
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    var a = t && t.closest ? t.closest('a[data-chat-app]') : null;
    if (!a) return;
    ev.preventDefault();
    openChatApp(a.dataset.chatApp, a.href);
  });

  // Usage analytics: only the sanitized contract (module, action class, outcome,
  // duration bucket). No page text, notes, names or identifiers leave the page.
  var usageModule = null;
  var usageStartedAt = 0;
  var usageDwellSent = false;
  var usagePending = [];

  function usageBucket(ms) {
    if (ms < 30000) return 'lt30s';
    if (ms < 120000) return '30s_2m';
    if (ms < 600000) return '2m_10m';
    return 'gt10m';
  }

  function sendUsage(module, action, outcome, bucket) {
    try {
      fetch(HUB + '/api/usage/event', {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({
          module: module,
          action: action,
          outcome: outcome || 'ok',
          duration_bucket: bucket || 'none'
        })
      }).catch(function () {});
    } catch (e) {}
  }

  function startUsage(module) {
    if (usageModule) return;
    usageModule = module || location.hostname.split('.')[0] || 'intranet';
    usageStartedAt = Date.now();
    sendUsage(usageModule, 'module_open', 'ok', 'none');
    var q = usagePending;
    usagePending = [];
    q.forEach(function (x) { sendUsage(usageModule, x[0], x[1], x[2]); });
  }

  function flushUsageDwell() {
    if (!usageModule || usageDwellSent) return;
    var ms = Date.now() - usageStartedAt;
    if (ms < 5000) return;
    usageDwellSent = true;
    sendUsage(usageModule, 'module_dwell', 'ok', usageBucket(ms));
  }

  function fallbackModule() {
    return location.hostname.split('.')[0] || 'intranet';
  }

  window.intranetUsage = {
    track: function (action, opts) {
      var outcome = (opts && opts.outcome) || 'ok';
      var bucket = (opts && opts.bucket) || 'none';
      if (usageModule) sendUsage(usageModule, action, outcome, bucket);
      else usagePending.push([action, outcome, bucket]);
    }
  };
  window.addEventListener('pagehide', flushUsageDwell);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushUsageDwell();
  });

  function start() {
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = HUB + '/shell.css';
    document.head.appendChild(link);

    var bar = mk('nav', 'intranet-bar');
    bar.setAttribute('aria-label', 'IntraNet');

    // back button — the app window has no browser chrome, so give it one here
    var back = mk('button', 'ib-back', '\u2190');
    back.type = 'button';
    back.title = 'Back';
    back.setAttribute('aria-label', 'Back');
    if (history.length <= 1) back.style.display = 'none';
    back.addEventListener('click', function () { history.back(); });
    bar.appendChild(back);

    var brand = mk('a', 'ib-brand', 'IntraNet');
    brand.href = HUB + '/';
    bar.appendChild(brand);

    var menu = mk('span', 'ib-items');
    bar.appendChild(menu);
    var me = mk('span', 'ib-me');
    bar.appendChild(me);

    // One Idea button per module: files a Platform Issue through the hub (POST /api/idea).
    var ideaModule = window.INTRANET_IDEA_MODULE || document.title || 'IntraNet';
    var ideaBtn = mk('button', 'ib-idea', 'Idea');
    // small lightbulb beside the label
    ideaBtn.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true" focusable="false"'
      + ' style="vertical-align:-1.5px;margin-right:4px"><path fill="currentColor"'
      + ' d="M9 21c0 .55.45 1 1 1h4c.55 0 1-.45 1-1v-1H9v1zm3-19C8.14 2 5 5.14 5 9c0 2.38 1.19 4.47 3 5.74V17c0 .55.45 1 1 1h6c.55 0 1-.45 1-1v-2.26c1.81-1.27 3-3.36 3-5.74 0-3.86-3.14-7-7-7z"/></svg>Idea';
    ideaBtn.type = 'button';
    ideaBtn.title = 'Send an idea about this module';
    bar.appendChild(ideaBtn);

    var ideaDlg = null;
    var ideaTa = null;
    var ideaWhere = null;
    var ideaErr = null;
    var ideaSend = null;
    var ideaCancel = null;
    var ideaFiles = null;
    var ideaFilesNote = null;
    var IDEA_MAX_FILES = 3;
    var IDEA_MAX_FILE = 4 * 1024 * 1024;
    var IDEA_MAX_TOTAL = 8 * 1024 * 1024;

    function ideaFileError(files) {
      if (files.length > IDEA_MAX_FILES) return 'Attach at most 3 files.';
      var total = 0;
      for (var i = 0; i < files.length; i++) {
        if (files[i].size > IDEA_MAX_FILE) return files[i].name + ' is larger than 4 MB.';
        total += files[i].size;
      }
      if (total > IDEA_MAX_TOTAL) return 'Attachments total more than 8 MB.';
      return '';
    }

    function ideaFileSummary(files) {
      if (!files.length) return 'Optional — up to 3 files, 4 MB each.';
      var total = 0;
      for (var i = 0; i < files.length; i++) total += files[i].size;
      return files.length + (files.length === 1 ? ' file' : ' files') + ' selected · '
        + Math.max(0.1, total / (1024 * 1024)).toFixed(1) + ' MB';
    }

    function readIdeaFile(f) {
      return new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () {
          var s = String(fr.result || '');
          var comma = s.indexOf(',');
          if (comma < 0) { reject(new Error('Could not read ' + f.name + '.')); return; }
          resolve({
            name: f.name,
            type: f.type || 'application/octet-stream',
            size: f.size,
            lastModified: f.lastModified || Date.now(),
            data: s.slice(comma + 1)
          });
        };
        fr.onerror = function () { reject(new Error('Could not read ' + f.name + '.')); };
        fr.readAsDataURL(f);
      });
    }

    function ensureIdeaDlg() {
      if (ideaDlg) return;
      ideaDlg = mk('dialog', 'ib-idea-dlg');
      var form = mk('form', 'ib-idea-form');
      var h = mk('h3', null, 'Send an idea');
      ideaWhere = mk('p', 'ib-idea-where');
      ideaTa = document.createElement('textarea');
      ideaTa.className = 'ib-idea-what';
      ideaTa.rows = 4;
      ideaTa.placeholder = 'What is missing or could be better in this module?';
      ideaTa.setAttribute('aria-label', 'Your idea');
      var fileLabel = mk('label', 'ib-idea-file-label', 'Attach files (optional)');
      ideaFiles = document.createElement('input');
      ideaFiles.type = 'file';
      ideaFiles.multiple = true;
      ideaFiles.className = 'ib-idea-files';
      ideaFiles.setAttribute('aria-label', 'Attach files to this idea');
      ideaFilesNote = mk('div', 'ib-idea-files-note', 'Optional — up to 3 files, 4 MB each.');
      ideaFiles.addEventListener('change', function () {
        var files = Array.prototype.slice.call(ideaFiles.files || []);
        var fileErr = ideaFileError(files);
        ideaErr.textContent = fileErr || '';
        ideaFilesNote.textContent = ideaFileSummary(files);
      });
      ideaErr = mk('div', 'ib-idea-err');
      var row = mk('div', 'ib-idea-row');
      ideaCancel = mk('button', 'ib-idea-cancel', 'Cancel');
      ideaCancel.type = 'button';
      ideaSend = mk('button', 'ib-idea-send', 'Send');
      ideaSend.type = 'submit';
      row.appendChild(ideaCancel);
      row.appendChild(ideaSend);
      form.appendChild(h);
      form.appendChild(ideaWhere);
      form.appendChild(ideaTa);
      form.appendChild(fileLabel);
      fileLabel.appendChild(ideaFiles);
      form.appendChild(ideaFilesNote);
      form.appendChild(ideaErr);
      form.appendChild(row);
      ideaDlg.appendChild(form);
      document.body.appendChild(ideaDlg);
      ideaCancel.addEventListener('click', function () { ideaDlg.close(); });
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var what = ideaTa.value.trim();
        ideaErr.textContent = '';
        if (!what) { ideaErr.textContent = 'Write a line first.'; return; }
        var files = Array.prototype.slice.call(ideaFiles.files || []);
        var fileErr = ideaFileError(files);
        if (fileErr) { ideaErr.textContent = fileErr; return; }
        ideaSend.disabled = true;
        ideaSend.textContent = 'Sending…';
        Promise.all(files.map(readIdeaFile))
          .then(function (payloads) {
            var payload = { where: ideaModule, what: what };
            if (payloads.length) payload.attachments = payloads;
            return fetch(HUB + '/api/idea', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
              body: JSON.stringify(payload)
            });
          })
          .then(function (r) {
            return r.json().catch(function () { return null; }).then(function (d) {
              if (r.status === 401) throw new Error('Sign in at the hub first.');
              if (!r.ok) throw new Error((d && d.error) || ('Could not send the idea (' + r.status + ').'));
              return d;
            });
          })
          .then(function (d) {
            ideaDlg.close();
            var failed = d && d.attachments && d.attachments.failed;
            var skipped = !!(failed && failed.length);
            ideaBtn.textContent = skipped ? 'Idea sent (file skipped)' : 'Idea sent';
            setTimeout(function () { ideaBtn.textContent = 'Idea'; }, skipped ? 4600 : 2600);
          })
          .catch(function (ex) { ideaErr.textContent = ex.message || String(ex); })
          .finally(function () { ideaSend.disabled = false; ideaSend.textContent = 'Send'; });
      });
    }

    ideaBtn.addEventListener('click', function () {
      ensureIdeaDlg();
      ideaWhere.textContent = 'Module: ' + ideaModule;
      ideaTa.value = '';
      ideaErr.textContent = '';
      ideaFiles.value = '';
      ideaFilesNote.textContent = 'Optional — up to 3 files, 4 MB each.';
      if (ideaDlg.showModal) ideaDlg.showModal();
      else ideaDlg.setAttribute('open', '');
      setTimeout(function () { ideaTa.focus(); }, 30);
    });

    document.body.insertBefore(bar, document.body.firstChild);

    fetch(HUB + '/api/modules', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data) { startUsage(fallbackModule()); return; }
        // modules.json is a gate tree (gates -> categories -> items) plus a centre node;
        // the bar is flat: one run of links per gate, then the centre (Chat).
        var groups = [];
        (data.gates || []).forEach(function (g) {
          var items = [];
          (g.categories || []).forEach(function (c) { (c.items || []).forEach(function (m) { items.push(m); }); });
          groups.push({ title: g.title, items: items });
        });
        if (data.center) groups.push({ title: data.center.name || 'Chat', items: [data.center] });
        if (data.groups && !groups.length) groups = data.groups;
        var active = null;
        groups.forEach(function (g, gi) {
          if (gi) menu.appendChild(mk('span', 'ib-sep'));
          g.items.forEach(function (m) {
            if (!m || !m.href) return;   // planned module: no page yet
            var a = mk('a', 'ib-link', m.short || m.name);
            a.href = m.href;
            if (m.id === 'chat' && isPhone()) a.dataset.chatApp = CHAT_APP_URI;
            a.title = m.name + (m.desc ? ' — ' + m.desc : '');
            if (location.href.indexOf(m.href) === 0) {
              a.className += ' active';
              if (!active || m.href.length > active.href.length) active = m;
            }
            menu.appendChild(a);
          });
        });
        if (active) {
          ideaModule = active.name;
          ideaBtn.title = 'Send an idea about ' + active.name;
          startUsage(active.id || active.name);
        } else {
          startUsage(fallbackModule());
        }
      })
      .catch(function () { startUsage(fallbackModule()); });

    fetch(HUB + '/api/sso/me', { cache: 'no-store', credentials: 'include' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (d && (d.name || d.email)) {
          var nm = d.name || d.email;
          me.textContent = '';
          me.appendChild(avNode(nm));
          me.appendChild(mk('span', 'ib-me-nm', nm));
          me.title = d.email || '';
          me.className += ' ib-on';
        } else {
          var a = mk('a', 'ib-link', 'Sign in');
          a.href = HUB + '/';
          me.appendChild(a);
        }
      })
      .catch(function () {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
