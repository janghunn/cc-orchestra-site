/* The kit supplies the link and theme button. This site remembers the selected language. */
(function () {
  'use strict';
  var doc = document;
  var root = doc.documentElement;
  var link = doc.querySelector('a[data-pk="lang-link"]');
  var controls = doc.querySelector('[data-site-controls]');
  if (link && controls) {
    var twin = link.getAttribute('data-twin');
    var lang = link.getAttribute('hreflang');
    link.setAttribute('aria-label', controls.dataset.otherName + ' (' + controls.dataset.otherLabel + ')');
    function syncLink() {
      var next = new URL(twin, location.href);
      var requestedTheme = new URLSearchParams(location.search).get('theme');
      if (requestedTheme === 'light' || requestedTheme === 'dark') next.searchParams.set('theme', requestedTheme);
      link.setAttribute('href', twin.split('?')[0] + next.search + location.hash);
    }
    function saveLanguage() {
      syncLink();
      try { localStorage.setItem('ppk-lang', lang); } catch (e) { /* navigation still works */ }
    }
    ['mousedown', 'pointerdown', 'touchstart', 'focus', 'contextmenu', 'keydown'].forEach(function (name) {
      link.addEventListener(name, syncLink, name === 'touchstart' ? { passive: true } : false);
    });
    link.addEventListener('click', saveLanguage);
    link.addEventListener('auxclick', function (event) { if (event.button === 1) saveLanguage(); });
    ['hashchange', 'popstate', 'pageshow'].forEach(function (name) {
      window.addEventListener(name, syncLink);
    });
    syncLink();
  }
  var colorScheme = doc.querySelector('meta[name="color-scheme"]');
  if (colorScheme) {
    function syncColorScheme() {
      var dark = root.dataset.theme === 'dark';
      colorScheme.setAttribute('content', dark ? 'dark' : 'light');
    }
    new MutationObserver(syncColorScheme).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    syncColorScheme();
  }

  function syncVisibility() { root.classList.toggle('is-hidden', doc.hidden); }
  doc.addEventListener('visibilitychange', syncVisibility);
  syncVisibility();
  if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    var reveal = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          reveal.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -6% 0px' });
    root.classList.add('reveal-ready');
    doc.querySelectorAll('.rv').forEach(function (node) { reveal.observe(node); });
  }
}());
