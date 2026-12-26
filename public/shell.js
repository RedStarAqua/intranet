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

    document.body.insertBefore(bar, document.body.firstChild);

    fetch(HUB + '/api/modules', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data || !data.groups) return;
        data.groups.forEach(function (g, gi) {
          if (gi) menu.appendChild(mk('span', 'ib-sep'));
          g.items.forEach(function (m) {
            var a = mk('a', 'ib-link', m.short || m.name);
            a.href = m.href;
            a.title = m.name + (m.desc ? ' — ' + m.desc : '');
            if (location.href.indexOf(m.href) === 0) a.className += ' active';
            menu.appendChild(a);
          });
        });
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
