// Köprü (Android): web/ kodu WKWebView'deymiş gibi çalışsın diye Swift köprüsünü taklit eder — windows/preload.js'in karşılığı.
//   JS → yerel:  window.webkit.messageHandlers.app.postMessage({cmd, ...}) → Promise
//                (InkHost.post(no, json) — Java tarafı yanıtı __inkReply(no, ok, değer) ile döndürür)
//   yerel → JS:  Java __inkNative(nesne) çağırır → App.native(nesne)
// index.html sunulurken app.js'ten önce eklenir (MainActivity.serveAsset).
'use strict';
(function () {
  let seq = 0;
  const waiting = new Map();

  window.__inkReply = (no, ok, value) => {
    const w = waiting.get(no);
    if (!w) return;
    waiting.delete(no);
    if (ok) w.resolve(value === undefined ? null : value);
    else w.reject(new Error(typeof value === 'string' ? value : 'error'));
  };

  function postMessage(msg) {
    return new Promise((resolve, reject) => {
      let json;
      try { json = JSON.stringify(msg); } catch (e) { reject(new Error('bad message')); return; }
      const no = ++seq;
      waiting.set(no, { resolve, reject });
      try { window.InkHost.post(no, json); } catch (e) { waiting.delete(no); reject(new Error('bad message')); }
    });
  }
  window.webkit = { messageHandlers: { app: { postMessage } } };

  // Sayfa betikleri (App) hazır olmadan gelen iletiler kuyrukta bekler.
  let queue = [];
  const deliver = m => { if (window.App && typeof window.App.native === 'function') window.App.native(m); };
  window.__inkNative = m => { if (queue) queue.push(m); else deliver(m); };
  const flush = () => { const q = queue || []; queue = null; q.forEach(deliver); };
  if (document.readyState === 'complete') flush();
  else window.addEventListener('load', flush, { once: true });
})();
