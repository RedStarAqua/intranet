/* IntraNet bar injector (chromium extension content script)
   Third-party apps (Huly, SolidTime, Actual, Element, Headplane) get the same module bar
   as the hub's own modules: back button, brand, module links (/api/modules), signed-in name.
   Layout is not touched except: fixed bar at top + 34px body padding (border-box). */
(function () {
  if (window.top !== window) return;
  if (window.__intranetBarInjected) return;
  window.__intranetBarInjected = true;

  var HUB = 'https://intranet.mesh.internal';
  var BAR_H = 34;
  var HOST = location.hostname.split('.')[0];

  var SHIM = [
    /* Huly rewrites <html class> after boot, so select by the data attribute we set once */
    'html[data-ib-host] body { padding-top: ' + BAR_H + 'px !important; box-sizing: border-box !important; }',
    'html[data-ib-host] .intranet-bar { position: fixed; top: 0; left: 0; right: 0; height: ' + BAR_H + 'px;',
    '  box-sizing: border-box; z-index: 2147483000; background: transparent; }',
    /* 100vh shells leave 34px clipped unless capped */
    'html[data-ib-host="admin"] body > div.h-screen { height: calc(100vh - ' + BAR_H + 'px) !important; }',
    'html[data-ib-host="time"] #app { height: calc(100vh - ' + BAR_H + 'px) !important; }',
    'html[data-ib-host="time"] #app .min-h-screen { min-height: calc(100vh - ' + BAR_H + 'px) !important; }',
    /* Element auth page is 100vh too (only rendered on the login screen) */
    'html[data-ib-host="element"] .mx_AuthPage { height: calc(100vh - ' + BAR_H + 'px) !important; min-height: 0 !important; }',
    /* Headplane: swap the indigo accent for the IntraNet green (Tailwind v4 colour tokens) */
    'html[data-ib-host="admin"] {',
    '  --color-indigo-50: #eaf6f2; --color-indigo-100: #d3ece4; --color-indigo-200: #aadacb;',
    '  --color-indigo-300: #7fc8b3; --color-indigo-400: #6dc0a8; --color-indigo-500: #59b79c;',
    '  --color-indigo-600: #46957f; --color-indigo-700: #377666; --color-indigo-800: #2b5c50;',
    '  --color-indigo-900: #23493f; --color-indigo-950: #12261f; }'
  ].join('\n');

  function mk(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // Same sanitized usage contract as shell.js (counts only; no page content).
  var usageModule = null;
  var usageStartedAt = 0;
  var usageDwellSent = false;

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
    usageModule = module || HOST || 'intranet';
    usageStartedAt = Date.now();
    sendUsage(usageModule, 'module_open', 'ok', 'none');
  }

  function flushUsageDwell() {
    if (!usageModule || usageDwellSent) return;
    var ms = Date.now() - usageStartedAt;
    if (ms < 5000) return;
    usageDwellSent = true;
    sendUsage(usageModule, 'module_dwell', 'ok', usageBucket(ms));
  }

  window.addEventListener('pagehide', flushUsageDwell);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushUsageDwell();
  });

  function injectStyle(id, css) {
    if (document.getElementById(id)) return;
    var s = document.createElement('style');
    s.id = id;
    s.textContent = css;
    (document.head || document.documentElement).appendChild(s);
  }

  function build() {
    if (!document.body) return;
    if (document.querySelector('.intranet-bar')) return;  // page already runs the shell
    if (document.getElementById('intranet-bar-ext')) return;

    document.documentElement.classList.add('ib-bar-on');
    document.documentElement.setAttribute('data-ib-host', HOST);
    injectStyle('intranet-bar-shim', SHIM);

    var bar = mk('nav', 'intranet-bar');
    bar.id = 'intranet-bar-ext';
    bar.setAttribute('aria-label', 'IntraNet');

    var back = mk('button', 'ib-back', '\u2190');
    back.type = 'button';
    back.title = 'Back';
    back.setAttribute('aria-label', 'Back');
    if (history.length <= 1) back.style.display = 'none';
    back.addEventListener('click', function () {
      var before = location.href;
      history.back();
      // SPA routers can eat a back (redirect straight to where you were); if the URL
      // has not moved, step out to the referring mesh page, else to the hub.
      setTimeout(function () {
        if (location.href !== before) return;
        var ref = document.referrer || '';
        location.href = /^https:\/\/([a-z0-9-]+\.)?mesh\.internal([:\/]|$)/.test(ref) ? ref : HUB + '/';
      }, 450);
    });
    bar.appendChild(back);

    var brand = mk('a', 'ib-brand', 'IntraNet');
    brand.href = HUB + '/';
    bar.appendChild(brand);

    var menu = mk('span', 'ib-items');
    bar.appendChild(menu);
    var me = mk('span', 'ib-me');
    bar.appendChild(me);

    document.body.appendChild(bar);

    function loadCss() {
      return fetch(HUB + '/shell.css', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.text() : null; })
        .catch(function () { return null; })
        .then(function (t) {
          if (t) { injectStyle('intranet-bar-css', t); return; }
          // Hub unreachable: fall back to the copy bundled with the extension
          if (chrome && chrome.runtime && chrome.runtime.getURL) {
            fetch(chrome.runtime.getURL('shell.css')).then(function (r) { return r.text(); })
              .then(function (c) { injectStyle('intranet-bar-css', c); }).catch(function () {});
          }
        });
    }
    loadCss();

    fetch(HUB + '/api/modules', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data || !data.groups) { startUsage(HOST); return; }
        var active = null;
        data.groups.forEach(function (g, gi) {
          if (gi) menu.appendChild(mk('span', 'ib-sep'));
          g.items.forEach(function (m) {
            var a = mk('a', 'ib-link', m.short || m.name);
            a.href = m.href;
            a.title = m.name + (m.desc ? ' \u2014 ' + m.desc : '');
            if (location.href.indexOf(m.href) === 0) {
              a.className += ' active';
              if (!active || m.href.length > active.href.length) active = m;
            }
            menu.appendChild(a);
          });
        });
        startUsage(active && (active.id || active.name) || HOST);
      })
      .catch(function () { startUsage(HOST); });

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

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();
})();
