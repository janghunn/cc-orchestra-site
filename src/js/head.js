/* Pre-paint preferences and route handling. The build includes only the blocks needed by the page. */
(function (d, w) {
  try {
    var saved = w.localStorage.getItem("paper-kit-theme");
    var legacy = w.localStorage.getItem("ppk-theme");
    if (saved === null && (legacy === "light" || legacy === "dark")) {
      w.localStorage.setItem("paper-kit-theme", legacy);
    }
    if (w.localStorage.getItem("ppk-motion") === "off") d.documentElement.classList.add("motion-off");
  } catch (e) {}
}(document, window));
/* Use local fallback metrics until the Latin web fonts are ready. */
(function (d, w) {
  var r = d.documentElement, K = "cc-geistfont";
  r.classList.add("js");
  function on() {
    try { w.localStorage.setItem(K, "1"); } catch (e) {}
    var width = w.innerWidth, height = w.innerHeight;
    // Measure the switch in one task so an unstable layout never reaches paint.
    // Keep the fallback for this view if the swap would visibly move content.
    if (d.body && d.body.querySelectorAll && w.getComputedStyle && r.classList.remove && width && height) {
      try {
        var elements = d.body.querySelectorAll("*"), visible = [];
        for (var i = 0; i < elements.length; i++) {
          var element = elements[i], box = element.getBoundingClientRect();
          if ((box.width || box.height) && box.right > 0 && box.bottom > 0 &&
              box.left < width && box.top < height && w.getComputedStyle(element).display.indexOf("inline") !== 0) {
            visible.push([element, box]);
          }
        }
        r.classList.add("geist-font");
        var score = 0, viewportArea = width * height, distance = Math.max(width, height);
        var area = function (left, top, right, bottom) {
          return Math.max(0, Math.min(right, width) - Math.max(left, 0)) *
            Math.max(0, Math.min(bottom, height) - Math.max(top, 0));
        };
        for (var j = 0; j < visible.length; j++) {
          var before = visible[j][1], after = visible[j][0].getBoundingClientRect();
          var move = Math.max(Math.abs(after.left - before.left), Math.abs(after.top - before.top));
          if (move < 3) continue;
          var overlap = area(Math.max(before.left, after.left), Math.max(before.top, after.top),
            Math.min(before.right, after.right), Math.min(before.bottom, after.bottom));
          var impact = area(before.left, before.top, before.right, before.bottom) +
            area(after.left, after.top, after.right, after.bottom) - overlap;
          score += impact / viewportArea * move / distance;
        }
        if (score > 0.001) {
          r.classList.remove("geist-font");
          r.classList.add("geist-later");
        }
        return;
      } catch (e) {}
    }
    r.classList.add("geist-font");
  }
  try { if (w.localStorage.getItem(K) === "1") { r.classList.add("geist-font"); return; } } catch (e) {}
  var fonts = d.fonts, P = w.performance, O = w.PerformanceObserver;
  if (!fonts || !fonts.load || !w.Promise) { on(); return; }
  function loadFonts() {
    try {
      w.Promise.all([
        fonts.load('400 1em "Geist Variable"'),
        fonts.load('700 1em "Geist Variable"'),
        fonts.load('400 1em "Geist Mono"')
      ]).then(on, on);
    } catch (e) { on(); }
  }
  w.addEventListener("load", function () {
    try {
      if (P && P.getEntriesByName && P.getEntriesByName("first-contentful-paint").length) {
        w.setTimeout(loadFonts, 0);
        return;
      }
      if (O && (!O.supportedEntryTypes || O.supportedEntryTypes.indexOf("paint") !== -1)) {
        var observer = new O(function (entries) {
          if (entries.getEntriesByName("first-contentful-paint").length) {
            observer.disconnect();
            w.setTimeout(loadFonts, 0);
          }
        });
        observer.observe({ type: "paint", buffered: true });
        return;
      }
    } catch (e) {}
    // Browsers without paint timing can give the fallback a frame before loading fonts.
    if (w.requestAnimationFrame) {
      w.requestAnimationFrame(function () { w.requestAnimationFrame(loadFonts); });
    } else {
      w.setTimeout(loadFonts, 0);
    }
  });
}(document, window));
/* @project-only */
(function (w) {
  var ids = /* @old-ids */[];
  function forward() {
    var h = w.location.hash.slice(1);
    try { h = decodeURIComponent(h); } catch (e) {}
    if (h && ids.indexOf(h) > -1) w.location.replace("cc-orch/" + w.location.search + w.location.hash);
  }
  forward();
  /* an old address typed into the open project page changes only the hash: forward it too */
  w.addEventListener("hashchange", forward);
}(window));
/* @end-project-only */
/* @en-only */
(function (w) {
  try {
    if (/(?:^|[?&])lang=en(?:&|$)/.test(w.location.search)) w.localStorage.setItem("ppk-lang", "en");
    else if (w.localStorage.getItem("ppk-lang") === "ko") w.location.replace(/* @ko-target */"ko/" + w.location.hash);
  } catch (e) {}
}(window));
/* @end-en-only */
/* @ko-only */
(function (d, w) {
  var r = d.documentElement, K = "cc-kofont";
  function on() {
    r.classList.add("ko-font");
    try { w.localStorage.setItem(K, "1"); } catch (e) {}
  }
  try { if (w.localStorage.getItem(K) === "1") { r.classList.add("ko-font"); return; } } catch (e) {}
  var started = false;
  function go() {
    var f = d.fonts;
    if (started) return;
    started = true;
    if (!f || !f.load || !w.Promise) { on(); return; }
    w.Promise.all([f.load('400 1em "SCDream"'), f.load('700 1em "SCDream"')]).then(on, on);
  }
  /* start only once the page has painted (first contentful paint), so the 1.47 MB of OTF never
     delays first paint; the load event can come before the first frame on a fast connection */
  w.addEventListener("load", function () {
    var P = w.performance, O = w.PerformanceObserver;
    try {
      if (P && P.getEntriesByName && P.getEntriesByName("first-contentful-paint").length) { w.setTimeout(go, 0); return; }
      if (O) {
        var o = new O(function (l) {
          if (l.getEntriesByName("first-contentful-paint").length) { o.disconnect(); w.setTimeout(go, 0); }
        });
        o.observe({ type: "paint", buffered: true });
      }
    } catch (e) {}
    w.setTimeout(go, 3000);
  });
}(document, window));
/* @end-ko-only */
