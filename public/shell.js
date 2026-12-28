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
    var ideaModule = document.title || 'IntraNet';
    var ideaBtn = mk('button', 'ib-idea', 'Idea');
    ideaBtn.type = 'button';
    ideaBtn.title = 'Send an idea about this module';
    bar.appendChild(ideaBtn);

    var ideaDlg = null;
    var ideaTa = null;
    var ideaWhere = null;
    var ideaErr = null;
    var ideaSend = null;
    var ideaCancel = null;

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
        ideaSend.disabled = true;
        fetch(HUB + '/api/idea', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
          body: JSON.stringify({ where: ideaModule, what: what })
        })
          .then(function (r) {
            return r.json().catch(function () { return null; }).then(function (d) {
              if (r.status === 401) throw new Error('Sign in at the hub first.');
              if (!r.ok) throw new Error((d && d.error) || ('Could not send the idea (' + r.status + ').'));
              return d;
            });
          })
          .then(function () {
            ideaDlg.close();
            ideaBtn.textContent = 'Idea sent';
            setTimeout(function () { ideaBtn.textContent = 'Idea'; }, 2600);
          })
          .catch(function (ex) { ideaErr.textContent = ex.message || String(ex); })
          .finally(function () { ideaSend.disabled = false; });
      });
    }

    ideaBtn.addEventListener('click', function () {
      ensureIdeaDlg();
      ideaWhere.textContent = 'Module: ' + ideaModule;
      ideaTa.value = '';
      ideaErr.textContent = '';
      if (ideaDlg.showModal) ideaDlg.showModal();
      else ideaDlg.setAttribute('open', '');
      setTimeout(function () { ideaTa.focus(); }, 30);
    });

    document.body.insertBefore(bar, document.body.firstChild);

    fetch(HUB + '/api/modules', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data || !data.groups) return;
        var active = null;
        data.groups.forEach(function (g, gi) {
          if (gi) menu.appendChild(mk('span', 'ib-sep'));
          g.items.forEach(function (m) {
            var a = mk('a', 'ib-link', m.short || m.name);
            a.href = m.href;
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
        }
      })
      .catch(function () {});

    fetch(HUB + '/api/sso/me', { cache: 'no-store', credentials: 'include' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (d && (d.name || d.email)) {
          me.textContent = d.name || d.email;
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
