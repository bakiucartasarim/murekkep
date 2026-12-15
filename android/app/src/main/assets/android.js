// Mürekkep — Android'e özgü dokunma davranışı. index.html sunulurken eklentilerden sonra yüklenir (MainActivity.serve).
// Ortak web/ koduna dokunmaz; yalnızca eklenti API'sini (App.on, App.next/prev, FEATURES.md) kullanır.
'use strict';
(function () {
  const App = window.App;
  if (!App) return;

  /**
   * Parmak hareketi sayfa çevirme mi? dx/dy: başlangıçtan bitişe CSS piksel, dt: milisaniye.
   * Yanlış pozitif (okurken yanlışlıkla sayfa kaçması) yanlış negatiften daha rahatsız edici: eşikler biraz sıkı.
   *  - en az 50 px yatay (web/app.js'teki PDF kaydırmasıyla aynı eşik)
   *  - yatay hareket dikeyin en az 1,5 katı (aşağı kaydırma / seçim tutamacı sayılmasın)
   *  - 700 ms'den uzun basılı tutma kaydırma değil, uzun basış (kelime seçimi) sayılır
   */
  function isPageSwipe(dx, dy, dt) {
    const ax = Math.abs(dx), ay = Math.abs(dy);
    return ax >= 50 && ax >= ay * 1.5 && dt <= 700;
  }

  function hookSwipe(doc) {
    let start = null;
    doc.addEventListener('touchstart', e => {
      start = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, at: Date.now() } : null;
    }, { passive: true });
    doc.addEventListener('touchmove', e => { if (e.touches.length !== 1) start = null; }, { passive: true });   // iki parmak: yakınlaştırma
    doc.addEventListener('touchcancel', () => { start = null; }, { passive: true });
    doc.addEventListener('touchend', e => {
      const s = start;
      start = null;
      const cur = App.cur;
      if (!s || !cur || cur.scroll || App.panelOpen()) return;   // kaydırma modunda dikey akış: yatay hareket çevirmez
      const t = e.changedTouches[0];
      if (!isPageSwipe(t.clientX - s.x, t.clientY - s.y, Date.now() - s.at)) return;
      const sel = doc.defaultView.getSelection();
      if (sel && !sel.isCollapsed) return;   // metin seçerken tutamacı sürüklemek sayfa çevirmesin
      // Sola kaydırma = sonraki sayfa; sağdan sola yazılan kitapta tersi.
      if ((t.clientX < s.x) !== !!cur.rtl) App.next(); else App.prev();
    }, { passive: true });
  }

  App.on('doc', hookSwipe);
  // Bu betik yüklenmeden açılmış bölüm (ör. "Birlikte aç" ile gelen kitap) de kaydırılabilsin.
  try { const d = App.frame && App.frame.contentDocument; if (App.cur && d && d.body) hookSwipe(d); } catch (e) { /* çerçeve hazır değil */ }
})();
