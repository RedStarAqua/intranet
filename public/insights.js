/* IntraNet insights — You / Commissions / Org (metadata only; no notes or titles). */
(function () {
  var app = document.getElementById('app');
  var notice = document.getElementById('notice');

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtDur(secs) {
    if (secs == null) return '—';
    var mins = Math.round(Number(secs) / 60);
    var h = Math.floor(mins / 60), m = mins % 60;
    if (h && m) return h + 'h ' + m + 'm';
    if (h) return h + 'h';
    return m + 'm';
  }

  function stat(n, l, cls) {
    return '<div class="stat' + (cls ? ' ' + cls : '') + '">' +
      '<span class="n">' + esc(n) + '</span>' +
      '<span class="l">' + esc(l) + '</span></div>';
  }

  function avatar(name) {
    if (window.ibAvatar) return window.ibAvatar(name, 'sm');
    var init = String(name || '').trim().split(/\s+/).map(function (w) { return w.charAt(0); }).join('').slice(0, 2).toUpperCase();
    return '<span class="av">' + esc(init) + '</span>';
  }

  function avatars(list) {
    return (list || []).map(function (n) { return avatar(n); }).join('');
  }

  function render(d) {
    var you = d.you || {};
    var org = d.org || {};
    var comms = d.commissions || [];

    document.getElementById('you-name').textContent = 'Hello, ' + (you.name || 'you');
    var byCode = {};
    comms.forEach(function (c) { byCode[c.code] = c; });
    var teams = (you.teams || []).map(function (code) {
      return byCode[code] || { code: code, name: '', team: [] };
    });
    document.getElementById('you-sub').textContent = teams.length
      ? 'Your commission spaces, with the people in them.'
      : 'Your work at a glance.';

    document.getElementById('you-stats').innerHTML =
      stat(you.open, 'open APs') +
      stat(you.done, 'done') +
      stat(you.overdue, 'overdue', you.overdue ? 'warn' : '') +
      stat(fmtDur(you.seconds), 'tracked this month');

    var chips = teams.map(function (c) {
      return '<span class="chip teamchip" title="' + esc((c.team || []).join(', ')) + '">' +
        '<span class="ccode">' + esc(c.code) + '</span>' +
        '<span class="tname">' + esc(c.name) + '</span>' +
        '<span class="avs">' + avatars(c.team) + '</span></span>';
    });
    if (you.captures) {
      chips.push('<span class="chip hot">' + you.captures + ' captured thought' +
        (you.captures === 1 ? '' : 's') + ' waiting</span>');
    }
    document.getElementById('you-chips').innerHTML = chips.join('');

    var maxOpen = 1;
    comms.forEach(function (c) { if (c.open > maxOpen) maxOpen = c.open; });
    document.getElementById('comm-list').innerHTML = comms.map(function (c) {
      var pct = Math.max(3, Math.round(c.open / maxOpen * 100));
      var bits = [];
      if (c.members != null) bits.push(c.members + (c.members === 1 ? ' member' : ' members'));
      bits.push(c.done + ' done');
      if (c.seconds != null) bits.push(fmtDur(c.seconds) + ' tracked');
      if (c.overdue) bits.push(c.overdue + ' overdue');
      return '<div class="crow">' +
        '<div class="crowtop">' +
          '<span class="ccode">' + esc(c.code) + '</span>' +
          '<span class="cname">' + esc(c.name) + '</span>' +
          '<span class="cteam">' + avatars(c.team) + '</span>' +
          '<span class="cnum' + (c.overdue ? ' warn' : '') + '">' + c.open + ' open</span>' +
        '</div>' +
        '<div class="cbar"><span style="width:' + pct + '%"></span></div>' +
        '<div class="csub">' + esc(bits.join(' · ')) + '</div>' +
      '</div>';
    }).join('') || '<p class="sub">No commissions found.</p>';

    document.getElementById('org-stats').innerHTML =
      stat(org.people != null ? org.people : '—', 'people') +
      stat(org.commissions != null ? org.commissions : '—', 'commissions') +
      stat((org.officesHeld != null ? org.officesHeld : '—') + '/' +
           (org.officesTotal != null ? org.officesTotal : '—'), 'offices held') +
      stat(org.open != null ? org.open : '—', 'open APs');

    var weeks = org.weeks || [];
    var maxN = 1;
    weeks.forEach(function (w) { if (w.n > maxN) maxN = w.n; });
    document.getElementById('org-weeks').innerHTML = weeks.map(function (w, i) {
      var h = Math.round(w.n / maxN * 100);
      return '<span class="bar' + (i === weeks.length - 1 ? ' now' : '') +
        '" style="height:' + Math.max(h, 3) + '%" title="' +
        esc(w.label) + ': ' + w.n + '"></span>';
    }).join('');
    if (weeks.length) document.getElementById('spark-a').textContent = weeks[0].label;

    document.getElementById('org-foot').textContent =
      (org.doneThisMonth != null ? org.doneThisMonth + ' done this month · ' : '') +
      (org.done != null ? org.done + ' done all-time' : '') +
      (org.seconds != null ? ' · ' + fmtDur(org.seconds) + ' tracked this month' : '');
  }

  fetch('/api/insights', { cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d.signedIn) {
        notice.hidden = false;
        notice.innerHTML = 'Sign in on the <a href="/">hub</a> to see your insights.';
        return;
      }
      render(d);
      app.hidden = false;
    })
    .catch(function (e) {
      notice.hidden = false;
      notice.textContent = 'Could not load insights (' + ((e && e.message) || 'error') + ').';
    });
})();
