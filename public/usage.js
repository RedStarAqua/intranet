/* IntraNet usage reports viewer — safe display of local markdown reports. */
(function () {
  var dailyEl = document.getElementById('daily');
  var weeklyEl = document.getElementById('weekly');
  var viewEl = document.getElementById('view');
  var noticeEl = document.getElementById('notice');
  var currentPath = null;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  }

  function renderMarkdown(md) {
    var lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
    var html = [];
    var listOpen = false;
    var para = [];
    function flushPara() {
      if (para.length) { html.push('<p>' + inline(para.join(' ')) + '</p>'); para = []; }
    }
    function closeList() {
      if (listOpen) { html.push('</ul>'); listOpen = false; }
    }
    lines.forEach(function (line) {
      if (!line.trim()) { flushPara(); closeList(); return; }
      var h = line.match(/^(#{1,4})\s+(.*)$/);
      if (h) {
        flushPara(); closeList();
        var n = h[1].length;
        html.push('<h' + n + '>' + inline(h[2]) + '</h' + n + '>');
        return;
      }
      if (/^\s*---+\s*$/.test(line)) { flushPara(); closeList(); html.push('<hr>'); return; }
      var b = line.match(/^\s*[-*]\s+(.*)$/);
      if (b) {
        flushPara();
        if (!listOpen) { html.push('<ul>'); listOpen = true; }
        html.push('<li>' + inline(b[1]) + '</li>');
        return;
      }
      var q = line.match(/^\s*>\s?(.*)$/);
      if (q) { flushPara(); closeList(); html.push('<blockquote>' + inline(q[1]) + '</blockquote>'); return; }
      if (/^\s*\|/.test(line)) {
        flushPara(); closeList();
        html.push('<pre>' + esc(line) + '</pre>');
        return;
      }
      closeList();
      para.push(line.trim());
    });
    flushPara(); closeList();
    return html.join('\n') || '<p class="muted">This report is empty.</p>';
  }

  function showNotice(html) {
    noticeEl.innerHTML = html;
    noticeEl.hidden = false;
  }

  function setActive(kind, name) {
    currentPath = kind + '/' + name;
    document.querySelectorAll('.list button').forEach(function (btn) {
      var on = btn.getAttribute('data-path') === currentPath;
      btn.className = on ? 'active' : '';
    });
  }

  function loadReport(kind, name) {
    setActive(kind, name);
    viewEl.innerHTML = '<p class="muted">Loading&hellip;</p>';
    fetch('/api/usage/report?path=' + encodeURIComponent(kind + '/' + name), { credentials: 'include', cache: 'no-store' })
      .then(function (r) {
        return r.json().catch(function () { return null; }).then(function (d) {
          if (r.status === 401) throw new Error('Sign in at the Hub first, then open Usage reports again.');
          if (!r.ok || !d || !d.ok) throw new Error((d && d.error) || 'Could not load this report.');
          return d;
        });
      })
      .then(function (d) { viewEl.innerHTML = renderMarkdown(d.content || ''); })
      .catch(function (ex) { viewEl.innerHTML = '<p class="muted">' + esc(ex.message || String(ex)) + '</p>'; });
  }

  function fillList(el, kind, items) {
    el.innerHTML = '';
    if (!items || !items.length) {
      var li = document.createElement('li');
      li.className = 'muted';
      li.textContent = kind === 'daily' ? 'No daily reports yet.' : 'No weekly dossiers yet.';
      el.appendChild(li);
      return;
    }
    items.forEach(function (it) {
      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-path', kind + '/' + it.name);
      var d = document.createElement('span');
      d.className = 'rdate';
      d.textContent = it.date || it.name;
      var t = document.createElement('span');
      t.className = 'rtitle';
      t.textContent = it.title || it.name;
      btn.appendChild(d);
      btn.appendChild(t);
      btn.addEventListener('click', function () { loadReport(kind, it.name); });
      li.appendChild(btn);
      el.appendChild(li);
    });
  }

  fetch('/api/usage/reports', { credentials: 'include', cache: 'no-store' })
    .then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) {
        if (r.status === 401) throw new Error('Sign in at the Hub first to read usage reports.');
        if (!r.ok || !d || !d.ok) throw new Error((d && d.error) || 'Could not load reports.');
        return d;
      });
    })
    .then(function (d) {
      var reports = d.reports || { daily: [], weekly: [] };
      fillList(dailyEl, 'daily', reports.daily);
      fillList(weeklyEl, 'weekly', reports.weekly);
      if (reports.daily.length) loadReport('daily', reports.daily[0].name);
      else if (reports.weekly.length) loadReport('weekly', reports.weekly[0].name);
      else {
        viewEl.innerHTML = '<p class="muted">No reports yet. The nightly mechanical rollup and local dream write the first daily report shortly after midnight (Europe/Berlin). Weekly dossiers run Monday morning once the DeepSeek API key is configured.</p>';
      }
    })
    .catch(function (ex) {
      showNotice(esc(ex.message || String(ex)) + ' <a href="/">Open the IntraNet Hub</a>');
      dailyEl.innerHTML = '<li class="muted">Unavailable</li>';
      weeklyEl.innerHTML = '<li class="muted">Unavailable</li>';
      viewEl.innerHTML = '<p class="muted">Reports are visible after signing in at the Hub.</p>';
    });
})();
