'use strict';
// Mürekkep — okuyucu arayüzü. Swift tarafı dosyaları ink:// üzerinden sunar.

// Mac/Windows/Linux: ink://app/. Android: WebView özel şema desteklemez; sayfa https://ink.local/ adresinden sunulur.
const BASE = location.protocol === 'ink:' ? 'ink://app/' : location.origin + '/';
const XHTML = 'http://www.w3.org/1999/xhtml';
const $ = s => document.querySelector(s);
const api = (cmd, args = {}) => window.webkit.messageHandlers.app.postMessage({ cmd, ...args });
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const DEFAULTS = {
  fontSize: 19, font: 'charter', lineHeight: 1.6, width: 34, weight: 0,
  dark: false, light: 3, warmth: 0, autoWarm: false,
  twoPage: true, justify: true, hyphen: true, turn: 'paper', rate: 1, voice: null, grain: true, last: null, cpm: 1000,
  flow: 'paged',   // 'paged' = sayfa sayfa, 'scroll' = dikey kaydırma (EPUB/TXT/MD)
};
const FONTS = {
  literata: ['Literata', '"Ink Literata", Charter, Georgia, serif'],
  atkinson: ['Atkinson', '"Ink Atkinson", "Avenir Next", Helvetica, sans-serif'],
  charter: ['Charter', 'Charter, "Bitstream Charter", Georgia, serif'],
  iowan: ['Iowan', '"Iowan Old Style", Palatino, Georgia, serif'],
  newyork: ['New York', 'ui-serif, "New York", Georgia, serif'],
  georgia: ['Georgia', 'Georgia, serif'],
  palatino: ['Palatino', 'Palatino, "Palatino Linotype", serif'],
  avenir: ['Avenir', '"Avenir Next", Avenir, Helvetica, sans-serif'],
  book: ['Kitabınki', null],
};

const ICON_SUN = '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="10" cy="10" r="3.4"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/></svg>';
const ICON_MOON = '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M16 12.2A6.6 6.6 0 0 1 7.8 4a6.6 6.6 0 1 0 8.2 8.2z"/></svg>';

let S = { ...DEFAULTS };
let books = [];
let cur = null;        // açık kitap
let colors = { paper: '#e4e2da', ink: '#161616' };
const errors = [];

// ---------- Eklenti kancaları ----------
// Özellik dosyaları (web/features/*.js) çekirdeğe dokunmadan buraya bağlanır. Bkz. FEATURES.md.
const hooks = {};
function on(ev, fn) { (hooks[ev] = hooks[ev] || []).push(fn); }
function emit(ev, ...a) {   // bir dinleyici true döndürürse olay "tüketilmiş" sayılır
  let used = false;
  for (const f of hooks[ev] || []) { try { if (f(...a) === true) used = true; } catch (e) { log(`hook ${ev}: ${e.message}`); } }
  return used;
}
function collect(ev, ...a) {
  return (hooks[ev] || []).map(f => { try { return f(...a); } catch (e) { log(`hook ${ev}: ${e.message}`); return null; } }).filter(x => x != null);
}
const libFilters = [];      // (liste) => liste; raftaki kitapları süzmek/sıralamak için
const panelRenderers = {};  // '#id' => render(el)
const kv = { get: key => api('kvGet', { key }), set: (key, value) => api('kvSet', { key, value }) };

const frame = $('#frame'), pdfEl = $('#pdf'), reader = $('#reader');

function log(m) { errors.push(String(m)); api('log', { msg: String(m) }); }
window.addEventListener('error', e => log(`${e.message} @${e.lineno}`));
window.addEventListener('unhandledrejection', e => log('promise: ' + (e.reason && e.reason.message || e.reason)));

// Kısayol yazımı: arayüz metinleri Mac simgeleriyle (⌘F) yazılır; Windows'ta (Electron) "Ctrl+F" olarak gösterilir.
const IS_MAC = /Mac/i.test(navigator.platform || navigator.userAgent);
function keyText(s) {
  if (IS_MAC || typeof s !== 'string') return s;
  return s.replace(/⌃⌘F/g, 'F11').replace(/⌘([+−])/g, 'Ctrl $1').replace(/⌘/g, 'Ctrl+')
    .replace(/⇧/g, 'Shift+').replace(/⌥/g, 'Alt+').replace(/⌃/g, 'Ctrl+');
}

// Linux (Electron): Mac'in yazı tipleri (Charter, Iowan, New York, Avenir…) ve Windows'un Georgia/Palatino'su
// genellikle yok; seçilince hepsi aynı genel serife (DejaVu Serif) düşerdi. Bu bilgisayarda gerçekten bulunanları
// (ya da yaygın özgür eşdeğerlerini) göster, olmayanları listeden kaldır; ayar değişmez (veri klasörü Mac'e taşınırsa
// aynı yazı tipi döner), kaldırılmış bir yazı tipi seçiliyse uygulamayla gelen Literata kullanılır. Mac'te hiçbir şey değişmez.
const IS_LINUX = !IS_MAC && /Linux/i.test(navigator.platform || '') && !/Android/i.test(navigator.userAgent);
const LITERATA_FACES = F => `@font-face{font-family:"Ink Literata";src:url(${F}Literata.ttf);font-weight:200 900;font-style:normal}
@font-face{font-family:"Ink Literata";src:url(${F}Literata-Italic.ttf);font-weight:200 900;font-style:italic}`;
if (IS_LINUX) {
  const ctx2d = document.createElement('canvas').getContext('2d');
  const sample = 'mmmmmmmmmmlliiWWQ@ğüşıöç 0123456789';
  const width = font => { ctx2d.font = font; return ctx2d.measureText(sample).width; };
  const base = { monospace: width('72px monospace'), serif: width('72px serif'), 'sans-serif': width('72px sans-serif') };
  // Yazı tipi yüklü mü: üç farklı yedek aileyle ölçülen genişlik yedeklerden en az birinden farklıysa.
  const has = name => Object.keys(base).some(g => width(`72px "${name}", ${g}`) !== base[g]);
  // [etiket, aile] adayları; ilk bulunan kullanılır. Etiket, yerine geçen ailenin adını dürüstçe söyler.
  const LX = {
    charter: [['Charter', 'Charter'], ['Charter', 'Bitstream Charter'], ['Charis', 'Charis SIL']],
    iowan: [['Iowan', 'Iowan Old Style']],
    newyork: [['New York', 'New York']],
    georgia: [['Georgia', 'Georgia'], ['Gelasio', 'Gelasio']],
    palatino: [['Palatino', 'Palatino'], ['Palatino', 'Palatino Linotype'], ['Pagella', 'TeX Gyre Pagella'], ['P052', 'P052'], ['Palladio', 'URW Palladio L']],
    avenir: [['Avenir', 'Avenir Next'], ['Avenir', 'Avenir']],
  };
  for (const [k, cands] of Object.entries(LX)) {
    const hit = cands.find(c => has(c[1]));
    if (!hit) { delete FONTS[k]; continue; }
    FONTS[k] = [hit[0], `"${hit[1]}", ${k === 'avenir' ? 'sans-serif' : '"Ink Literata", serif'}`];
  }
  // Arayüz yazısı (Charter → Georgia → serif): Linux'ta yoksa Literata.
  const st = document.createElement('style');
  st.textContent = LITERATA_FACES(BASE + 'fonts/') + '\n:root{--ui:Charter,"Bitstream Charter","Charis SIL","Ink Literata",serif}';
  document.head.append(st);
}
/** Kullanılan yazı tipi anahtarı: Linux'ta listeden kaldırılmış bir seçim (ör. varsayılan Charter) → Literata. */
const fontKey = () => (IS_LINUX && !FONTS[S.font] ? 'literata' : S.font);

function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (k === 'class') e.className = v;
    else if (k === 'title' && typeof v === 'string') e.title = keyText(v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    e.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return e;
}

function toast(text) {
  const t = $('#toast');
  t.textContent = keyText(text);
  t.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), 4500);
}

// ---------- Göz konforu: kâğıt rengi ----------
// Saf beyaz ve saf siyah yok. "Işık" kâğıdın parlaklığını, "sıcaklık" mavi ışığı azaltır.

function effectiveWarmth() {
  let w = S.warmth;
  if (S.autoWarm) {
    const hr = new Date().getHours();
    if (hr >= 22 || hr < 6) w += 2; else if (hr >= 19) w += 1;
  }
  return clamp(w, 0, 5);
}

function computeColors() {
  const themed = collect('theme')[0];   // tema eklentisi renkleri belirleyebilir
  if (themed) return themed;
  const w = effectiveWarmth();
  const hex = (r, g, b) => '#' + [r, g, b].map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
  if (S.dark) {
    // Metin her ışık/sıcaklıkta kâğıda karşı en az 7:1 kontrastta kalsın (gerekirse yazı açılır).
    const k0 = [150, 166, 182, 198, 214][clamp(S.light, 1, 5) - 1];
    const ink = k => hex(k, k * (1 - 0.004 - 0.022 * w), k * (1 - 0.02 - 0.075 * w));
    let k = k0;
    while (k < 255 && contrast(ink(k), '#121212') < 7) k += 2;
    return { paper: '#121212', ink: ink(k), mid: hex(k0 * .6, k0 * .58, k0 * .52) };
  }
  const g = [188, 204, 218, 229, 238][clamp(S.light, 1, 5) - 1];
  return { paper: hex(g, g * (1 - 0.002 - 0.022 * w), g * (1 - 0.018 - 0.066 * w)), ink: '#1a1a19', mid: hex(g * .47, g * .46, g * .42) };
}
// WCAG göreli parlaklık ve kontrast oranı (#rrggbb).
function luminance(c) {
  const v = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255).map(x => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
}
function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function applyTheme() {
  colors = computeColors();
  const st = document.documentElement.style;
  st.setProperty('--paper', colors.paper);
  st.setProperty('--ink', colors.ink);
  st.setProperty('--mid', colors.mid);
  document.body.classList.toggle('dark', !!S.dark);
  document.body.classList.toggle('no-grain', !S.grain);
  api('theme', { paper: colors.paper, dark: !!S.dark });
  $('#btn-dark-lib').textContent = S.dark ? '☀ Açık' : '☾ Koyu';
  $('#btn-dark').innerHTML = S.dark ? ICON_SUN : ICON_MOON;
  $('#btn-two').classList.toggle('on', !!S.twoPage && S.flow !== 'scroll');
}

function setS(patch, opts = {}) {
  Object.assign(S, patch);
  api('settings', { settings: S });
  applyTheme();
  if (!opts.quiet) {
    if ($('#prefs').classList.contains('open')) renderPrefs();
    relayout();
  }
  emit('settings', patch);
}

// ---------- Kitaplık ----------

const bookURL = (id, rel) => `${BASE}book/${id}/` + rel.split('/').map(encodeURIComponent).join('/');

// Kitaplıkta görünen biçim: dönüştürülmüş kitaplarda özgün biçim (MOBI, DOCX…), yoksa EPUB/PDF/TXT/MD.
const fmtLabel = b => String(b.source || b.format || '').toUpperCase();

function coverEl(b) {
  const src = b.format === 'pdf' ? `${BASE}pdf/${b.id}/0?h=520` : (b.cover ? bookURL(b.id, b.cover) : null);
  if (src) {
    const img = h('img', { src, alt: '', draggable: 'false' });
    const el = h('div', { class: 'cover' }, img);
    img.addEventListener('error', () => el.replaceWith(genCover(b)));
    return el;
  }
  return genCover(b);
}
function genCover(b) {
  const v = [...(b.title || b.id)].reduce((n, c) => (n * 31 + c.codePointAt(0)) % 9973, 7) % 3;
  return h('div', { class: 'cover gen v' + v },
    h('div', { class: 'g-title' + ((b.title || '').length > 48 ? ' long' : '') }, b.title),
    h('div', { class: 'g-orn' }, ['❦', '✦', '❧'][v]),
    h('div', { class: 'g-author' }, b.author || fmtLabel(b)));
}

function renderLibrary() {
  const g = $('#grid'), hero = $('#hero');
  g.replaceChildren();
  $('#empty').hidden = books.length > 0;
  $('#shelf-title').classList.toggle('hidden', !books.length);
  $('#lib-count').textContent = books.length ? `Kitaplık · ${books.length} kitap` : 'Kitaplık';

  // En son okunan kitap: "okumaya devam et"
  const last = books.find(b => b.pos && (b.progress || 0) < 0.995);
  hero.classList.toggle('hidden', !last);
  if (last) {
    const pct = Math.round((last.progress || 0) * 100);
    hero.replaceChildren(coverEl(last), h('div', { class: 'hero-info' },
      h('div', { class: 'kicker' }, 'Okumaya devam et'),
      h('h2', {}, last.title),
      h('div', { class: 'author' }, last.author || ' '),
      h('div', { class: 'hero-bar' }, h('i', { style: `width:${pct}%` })),
      h('div', { class: 'pct' }, `%${pct} okundu · ${fmtLabel(last)}`),
      h('button', {}, 'Kaldığım yerden aç')));
    hero.onclick = () => openBook(last);
  }

  for (const b of libFilters.reduce((l, f) => f(l), books.slice())) {
    const pct = Math.round((b.progress || 0) * 100);
    const del = h('button', { class: 'del', title: 'Kitaplıktan kaldır' }, '×');
    del.addEventListener('click', async ev => {
      ev.stopPropagation();
      if (del.dataset.arm) {
        books = await api('remove', { id: b.id });
        if (S.last === b.id) setS({ last: null }, { quiet: true });
        renderLibrary();
      } else {
        del.dataset.arm = '1';
        del.textContent = 'Kaldır?';
        setTimeout(() => { delete del.dataset.arm; del.textContent = '×'; }, 2500);
      }
    });
    const card = h('div', { class: 'book', title: b.title, onclick: () => openBook(b) },
      h('div', { class: 'stand' }, coverEl(b)), del,
      h('div', { class: 'cap' },
        h('div', { class: 'b-title' }, b.title),
        h('div', { class: 'b-author' }, b.author || ' '),
        h('div', { class: 'b-meta' }, `${fmtLabel(b)} · ${pct >= 100 ? 'bitti' : pct ? '%' + pct : 'yeni'}`),
        h('div', { class: 'b-bar' }, h('i', { style: `width:${pct}%` }))));
    g.append(card);
    emit('bookcard', card, b);
  }
  emit('library');
  scanCovers();
}

// Henüz açılmamış EPUB'ların adını, yazarını ve kapağını arka planda oku.
let scanning = false;
async function scanCovers() {
  if (scanning) return;
  scanning = true;
  let changed = false;
  try {
    for (const b of books.filter(x => x.format === 'epub' && !x.scanned)) {
      let fields = { scanned: true };
      try { fields = { ...(await readOPF(b.id)).meta, scanned: true }; } catch (e) { /* bozuk kitap: olduğu gibi kalsın */ }
      for (const k in fields) if (fields[k] === '' ) delete fields[k];
      Object.assign(b, fields);
      await api('update', { id: b.id, fields });
      changed = true;
    }
  } finally { scanning = false; }
  if (changed && !cur) renderLibrary();
}

async function showLibrary() {
  closePanels();
  $('#hl-btn').classList.add('hidden');
  if (cur && cur.speaking) api('stopSpeak');
  if (cur) emit('close', cur.entry);
  cur = null;
  loadToken++;
  frame.src = 'about:blank';
  pdfEl.replaceChildren();
  reader.classList.add('hidden');
  reader.classList.remove('bar');
  $('#library').classList.remove('hidden');
  api('title', { title: 'Mürekkep' });
  if (S.last) setS({ last: null }, { quiet: true });
  const st = await api('state');
  books = st.books;
  renderLibrary();
}

// ---------- Kitap açma ----------

function xhrText(url) {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    x.open('GET', url);
    x.onload = () => (x.status === 200 ? res(x.responseText) : rej(new Error('Bulunamadı: ' + url)));
    x.onerror = () => rej(new Error('Okunamadı: ' + url));
    x.send();
  });
}
async function fetchXML(url) {
  const d = new DOMParser().parseFromString(await xhrText(url), 'application/xml');
  if (d.querySelector('parsererror')) throw new Error('Bozuk XML: ' + url);
  return d;
}
const pathKey = url => { try { return decodeURIComponent(new URL(url).pathname); } catch (e) { return url; } };
const kids = (el, name) => [...el.children].filter(c => c.localName === name);

async function openBook(entry) {
  closePanels();
  if (cur) { if (cur.speaking) api('stopSpeak'); emit('close', cur.entry); }   // başka kitap açıkken (Finder'dan açma)
  loadToken++;
  runSearch.tok++;
  $('#search').replaceChildren();   // eski kitabın arama sonuçları yeni kitapta kalmasın
  $('#btn-speak').classList.remove('on');
  $('#hl-btn').classList.add('hidden');
  cur = { entry, spine: [], toc: [], sizes: [], total: 1, idx: 0, page: 0, pages: 1, back: null };
  $('#library').classList.add('hidden');
  reader.classList.remove('hidden', 'bar', 'spread', 'scroll');
  $('#msg').classList.add('hidden');
  $('#st-left').textContent = $('#st-right').textContent = $('#st-top').textContent = '';
  $('#st-back').classList.add('hidden');
  $('#progress').style.width = '0';
  const isPDF = entry.format === 'pdf';
  frame.classList.toggle('hidden', isPDF);
  pdfEl.classList.toggle('hidden', !isPDF);
  pdfEl.classList.remove('fxl');
  frame.style.visibility = 'hidden';
  setBarTitle();
  api('update', { id: entry.id, fields: { opened: Date.now() / 1000 } });
  // Kitap açılınca üst çubuğu birkaç saniye göster ki düğmeler fark edilsin.
  reader.classList.add('bar');
  clearTimeout(openBook.t);
  openBook.t = setTimeout(() => { if (!panelOpen() && !hoverBar) reader.classList.remove('bar'); }, 6000);
  setS({ last: entry.id }, { quiet: true });
  const book = cur;
  try {
    if (isPDF) {
      await openPDF();
    } else {
      if (entry.format === 'epub') await loadEPUB(); else await loadText();
      if (cur !== book) return;
      if (!cur.spine.length) throw new Error('Kitapta okunacak bölüm bulunamadı.');
      if (cur.fxl) await openFXL();   // sabit sayfalı (çizgi roman): sayfa sayfa, PDF görünümüyle
      else {
        const pos = entry.pos || {};
        await showChapter(clamp(pos.idx || 0, 0, cur.spine.length - 1), { frac: pos.frac || 0 });
        measureChars(book).catch(() => {});
      }
    }
    if (cur === book) emit('open', entry);
  } catch (e) {
    if (cur !== book) return;
    log(e.message || e);
    const m = $('#msg');
    m.replaceChildren(h('div', {}, h('p', {}, h('b', {}, 'Kitap açılamadı.')), h('p', {}, String(e.message || e)),
      h('p', {}, h('button', { onclick: showLibrary }, '‹ Kitaplık'))));
    m.classList.remove('hidden');
  }
}

function setBarTitle() {
  const e = cur.entry, t = $('#bar-title');
  t.replaceChildren(e.title, e.author ? h('i', {}, ' — ' + e.author) : '');
  api('title', { title: e.title });
}

function setMeta(fields) {
  const e = cur.entry;
  let changed = false;
  for (const k in fields) if (fields[k] && fields[k] !== e[k]) { e[k] = fields[k]; changed = true; }
  if (changed) { api('update', { id: e.id, fields }); setBarTitle(); }
}

// Yükleme sürerken başka kitap açıldıysa ya da kitaplığa dönüldüyse eski kitabın verisi yenisine karışmasın.
const alive = book => { if (cur !== book) throw new Error('iptal'); };

async function loadText() {
  const book = cur, root = `${BASE}book/${cur.entry.id}/`;
  const meta = JSON.parse(await xhrText(root + 'book.json'));
  alive(book);
  cur.spine = meta.spine.map(f => ({ url: root + f }));
  cur.toc = (meta.toc || []).filter(t => t && t.label).map(t => ({ label: String(t.label), level: 0, idx: t.idx >= 0 && t.idx < cur.spine.length ? t.idx : -1, frag: null }));
  await finishSpine();
}

async function readOPF(id) {
  const root = `${BASE}book/${id}/`;
  const rf = (await fetchXML(root + 'META-INF/container.xml')).querySelector('rootfile');
  if (!rf) throw new Error('EPUB içinde container.xml okunamadı.');
  const opfURL = new URL(rf.getAttribute('full-path'), root).href;
  const opf = await fetchXML(opfURL);
  const res = href => new URL(href, opfURL).href;
  const items = {};
  for (const it of opf.querySelectorAll('manifest > item')) {
    items[it.getAttribute('id')] = {
      href: it.getAttribute('href') || '',
      type: it.getAttribute('media-type') || '',
      props: (it.getAttribute('properties') || '').split(/\s+/),
    };
  }
  const text = sel => { const e = opf.querySelector(sel); return e ? e.textContent.trim().replace(/\s+/g, ' ') : ''; };
  let cover = null;
  const cm = opf.querySelector('metadata meta[name="cover"]');
  if (cm && items[cm.getAttribute('content')]) cover = items[cm.getAttribute('content')];
  cover = cover || Object.values(items).find(i => i.props.includes('cover-image'))
    || Object.entries(items).filter(([k, i]) => /cover/i.test(k) && i.type.startsWith('image/')).map(x => x[1])[0];
  const prefix = `/book/${id}/`;
  return { opf, items, res, lang: text('metadata language'), meta: {
    title: text('metadata title'),
    author: [...opf.querySelectorAll('metadata creator')].map(e => e.textContent.trim()).filter(Boolean).slice(0, 3).join(', '),
    cover: cover && cover.type.startsWith('image/') ? pathKey(res(cover.href)).slice(prefix.length) : '',
  } };
}

async function loadEPUB() {
  const book = cur;
  const { opf, items, res, lang, meta } = await readOPF(cur.entry.id);
  alive(book);
  const spineEl = opf.querySelector('spine');
  // Sabit sayfa düzeni (EPUB3 rendition:layout pre-paginated; eski Kindle/iBooks işaretleri de).
  const metaProp = n => { const e = opf.querySelector(`metadata meta[property="${n}"]`); return e ? e.textContent.trim() : ''; };
  const metaName = n => { const e = opf.querySelector(`metadata meta[name="${n}"]`); return e ? (e.getAttribute('content') || '').trim() : ''; };
  const fixed = metaProp('rendition:layout') === 'pre-paginated' || metaName('fixed-layout') === 'true';
  for (const r of opf.querySelectorAll('spine > itemref')) {
    const it = items[r.getAttribute('idref')];
    if (!it || !it.href) continue;
    const props = (r.getAttribute('properties') || '').split(/\s+/).concat(it.props);
    const side = props.map(x => x.replace(/^rendition:/, '')).find(x => /^page-spread-(left|right|center)$/.test(x));
    cur.spine.push(fixed ? { url: res(it.href), side: side ? side.slice(12) : '' } : { url: res(it.href) });
  }
  cur.fxl = fixed ? {
    rtl: (spineEl && spineEl.getAttribute('page-progression-direction')) === 'rtl',
    spread: metaProp('rendition:spread') || 'auto',
  } : null;
  // Arşiv eksik açılmışsa (bölüm dosyaları yoksa) özgün dosyadan bir kez yeniden çıkarmayı dene.
  if (cur.spine.length) {
    const probe = cur.spine[Math.min(1, cur.spine.length - 1)].url;
    try { await xhrText(probe); }
    catch (e) {
      const ok = await api('reextract', { id: cur.entry.id }).catch(() => false);
      if (!ok) throw new Error('Kitabın bölüm dosyaları eksik. Kitabı raftan kaldırıp yeniden ekleyin.');
    }
  }
  await finishSpine();
  alive(book);
  cur.lang = lang;
  setMeta({ ...meta, scanned: true });

  // İçindekiler: önce EPUB3 nav, yoksa EPUB2 ncx.
  try {
    const nav = Object.values(items).find(i => i.props.includes('nav'));
    let toc = nav ? await parseNav(res(nav.href), book) : [];
    if (!toc.length) {
      const ncx = items[spineEl && spineEl.getAttribute('toc')] || Object.values(items).find(i => i.type === 'application/x-dtbncx+xml');
      if (ncx) toc = await parseNCX(res(ncx.href), book);
    }
    book.toc = toc;
  } catch (e) { if (cur === book) log('toc: ' + e.message); }
}

async function finishSpine() {
  cur.spineMap = new Map(cur.spine.map((s, i) => [pathKey(s.url), i]));
  const prefix = `/book/${cur.entry.id}/`;
  const book = cur, sizes = await api('sizes', { id: cur.entry.id, paths: cur.spine.map(s => pathKey(s.url).slice(prefix.length)) });
  alive(book);
  cur.sizes = sizes;
  cur.total = cur.sizes.reduce((a, b) => a + b, 0) || 1;
}

function tocEntry(label, url, level, book) {
  const u = url ? url.split('#') : [null], map = book.spineMap;
  return {
    label: label.trim().replace(/\s+/g, ' ') || '—', level,
    idx: u[0] && map.has(pathKey(u[0])) ? map.get(pathKey(u[0])) : -1,
    frag: u[1] ? decodeURIComponent(u[1]) : null,
  };
}

async function parseNav(url, book) {
  const src = await xhrText(url);
  let d = new DOMParser().parseFromString(src, 'application/xhtml+xml');
  if (d.querySelector('parsererror')) d = new DOMParser().parseFromString(src, 'text/html');
  const navs = [...d.querySelectorAll('nav')];
  const nav = navs.find(n => (n.getAttribute('epub:type') || n.getAttribute('type') || '').includes('toc')) || navs[0];
  const out = [];
  const walk = (ol, level) => {
    for (const li of kids(ol, 'li')) {
      const a = [...li.children].find(c => c.localName === 'a' || c.localName === 'span');
      if (a) {
        const href = a.getAttribute('href');
        out.push(tocEntry(a.textContent, href ? new URL(href, url).href : null, level, book));
      }
      for (const sub of kids(li, 'ol')) walk(sub, level + 1);
    }
  };
  if (nav) for (const ol of kids(nav, 'ol')) walk(ol, 0);
  return out;
}

async function parseNCX(url, book) {
  const d = await fetchXML(url);
  const out = [];
  const walk = (parent, level) => {
    for (const np of kids(parent, 'navPoint')) {
      const lab = kids(np, 'navLabel')[0], c = kids(np, 'content')[0];
      const src = c && c.getAttribute('src');
      out.push(tocEntry(lab ? lab.textContent : '', src ? new URL(src, url).href : null, level, book));
      walk(np, level + 1);
    }
  };
  const map = d.querySelector('navMap');
  if (map) walk(map, 0);
  return out;
}

// ---------- Türkçe heceleme ----------
// WebKit Türkçe için satır sonu tirelemesi yapmıyor; hece sınırlarına görünmez tire koyuyoruz.

const SHY = '­';
const clean = s => s.replace(/­/g, '');
const TR_VOWELS = 'aeıioöuüâîûAEIİOÖUÜÂÎÛ';
const TR_WORD = /[A-Za-zçğıöşüÇĞİÖŞÜâîûÂÎÛ]{6,}/g;

function hyphenateTR(word) {
  let out = '', last = 0, seen = false;
  for (let i = 0; i < word.length; i++) {
    if (!TR_VOWELS.includes(word[i])) continue;
    if (seen) {
      const b = TR_VOWELS.includes(word[i - 1]) ? i : i - 1;
      if (b >= 2 && word.length - b >= 3 && b > last) { out += word.slice(last, b) + SHY; last = b; }
    }
    seen = true;
  }
  return out + word.slice(last);
}

function hyphenateDoc(doc) {
  const w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (w.nextNode()) nodes.push(w.currentNode);
  for (const n of nodes) {
    const p = n.parentNode && n.parentNode.closest ? n.parentNode.closest('pre,code,kbd,samp,script,style,h1,h2,h3,h4,h5,h6,svg,math') : null;
    if (p || n.data.length < 6 || n.data.includes(SHY)) continue;
    const t = n.data.replace(TR_WORD, hyphenateTR);
    if (t !== n.data) n.data = t;
  }
}

// ---------- Bölüm gösterme ve sayfalama ----------

let loadToken = 0;

function showChapter(i, target) {
  // Önceki yükleme yarıda kesildiyse onun sözünü de çöz (yoksa bekleyen withFlip/openBook asılı kalır).
  if (showChapter.done) showChapter.done();
  return new Promise(resolve => {
    showChapter.done = resolve;
    const token = ++loadToken;
    cur.idx = i;
    cur.target = target || {};
    cur.moved = false;
    cur.spokenEnd = null;
    cur.loading = Date.now();   // yüklenirken next/prev eski bölümün sayfa sayısıyla bölüm atlamasın
    clearTimeout(onScroll.t); onScroll.t = 0;
    frame.style.visibility = 'hidden';
    frame.onload = () => {
      if (token !== loadToken || !cur) return resolve();
      cur.loading = 0;
      try {
        setupDoc();
        layout();
        applyTarget(cur.target);
        const doc = frame.contentDocument;
        if (doc.fonts && doc.fonts.ready) {
          doc.fonts.ready.then(() => {
            if (token !== loadToken || !cur) return;
            layout();
            if (!cur.moved) applyTarget(cur.target);
            else if (cur.scroll) scrollToY(cur.offset, true);
            else gotoPage(cur.page, true);
          });
        }
      } catch (e) { log('chapter: ' + e.message); }
      frame.style.visibility = 'visible';
      doFlash();
      resolve();
    };
    frame.src = cur.spine[i].url;
  });
}

function setupDoc() {
  const doc = frame.contentDocument;
  if (!doc || !doc.documentElement) return;
  const st = doc.createElementNS(XHTML, 'style');
  st.id = 'ink-style';
  (doc.head || doc.documentElement).appendChild(st);
  if (cur.lang && !doc.documentElement.getAttribute('lang')) doc.documentElement.setAttribute('lang', cur.lang);
  if (!doc.documentElement.getAttribute('lang')) doc.documentElement.setAttribute('lang', 'tr');
  if (doc.body) {
    const lang = (doc.documentElement.getAttribute('lang') || '').toLowerCase();
    if (S.hyphen && lang.startsWith('tr')) { try { hyphenateDoc(doc); } catch (e) { log('hyphen: ' + e.message); } }
    cur.chars = clean(doc.body.textContent).length;
    // Sağdan sola / dikey yazılı bölümler: sütunlar ters yöne taşıp sayfalar kaybolmasın diye düzende ele alınır.
    const cs = frame.contentWindow.getComputedStyle(doc.body);
    cur.rtl = cs.direction === 'rtl';
    cur.vert = /vertical/.test(cs.writingMode || '');
    // Resimler sayfa çevrilince boş görünmesin: çizimden önce çözülsün (tembel çözme ekran dışı sütunları boş bırakıyordu).
    for (const im of doc.images) im.decoding = 'sync';
    // Şiir gibi düz metin taşıyan <pre>'ler okuma yazı tipiyle dizilir; kod blokları eş aralıklı kalır.
    for (const p of doc.body.querySelectorAll('pre')) {
      if (p.querySelector('code,kbd,samp,tt,var')) continue;
      const t = p.textContent;
      if ((t.match(/[{};=<>$\\|]|\/\//g) || []).length > Math.max(2, t.length / 150)) continue;
      p.setAttribute('data-ink-verse', '');
    }
  }
  cur.nodes = [];
  if (doc.body) {
    const w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) cur.nodes.push(w.currentNode);
  }
  applyHighlights();
  doc.addEventListener('selectionchange', () => {
    const sel = frame.contentWindow.getSelection();
    const ok = sel.rangeCount && !sel.isCollapsed && String(sel).trim().length > 1;
    cur.selRange = ok ? sel.getRangeAt(0).cloneRange() : null;
    $('#hl-btn').classList.toggle('hidden', !ok);
  });
  doc.addEventListener('copy', e => {
    const t = clean(String(frame.contentWindow.getSelection()));
    if (t) { e.clipboardData.setData('text/plain', t); e.preventDefault(); }
  });
  doc.addEventListener('keydown', onKey);
  doc.addEventListener('click', onFrameClick);
  doc.addEventListener('wheel', onWheel, { passive: false });
  doc.addEventListener('mousemove', e => { onHover(e.clientY + frame.offsetTop); updateEdge(e.clientX); });
  doc.addEventListener('mouseleave', () => updateEdge(null));
  doc.addEventListener('dblclick', () => cancelClick(true));
  frame.contentWindow.addEventListener('scroll', onScroll, { passive: true });
  emit('doc', doc);
}

function layout() {
  const doc = frame.contentDocument;
  if (!doc || !doc.body) { cur.pages = 1; return; }
  const scroll = S.flow === 'scroll';   // kaydırma modu: tek dikey sütun, iframe içinde doğal kaydırma
  reader.classList.toggle('scroll', scroll);   // (iframe'i durum satırının üstünde bitirir; ölçümden önce)
  const vw = frame.clientWidth, vh = frame.clientHeight;
  const fs = S.fontSize, maxW = Math.round(S.width * fs), minPad = 40;
  const two = !scroll && S.twoPage && vw >= 1000;
  let colW, padH;
  if (two) { colW = Math.min(maxW, Math.floor((vw - 4 * minPad) / 2)); padH = (vw - 2 * colW) / 4; }
  else { colW = Math.min(maxW, vw - 2 * minPad); padH = (vw - colW) / 2; }
  const padT = scroll ? 30 : 54, padB = scroll ? 44 : 58;
  const { paper, ink, mid } = colors;
  const fk = fontKey();
  const ff = FONTS[fk] && FONTS[fk][1];
  const img = S.dark
    ? 'filter:grayscale(1) brightness(.78)!important;'
    : 'filter:grayscale(1) contrast(1.06)!important;mix-blend-mode:multiply;';

  const F = BASE + 'fonts/';
  // Linux: Literata, yerine geçen yazı tiplerinin ve "Sonraki bölüm" etiketinin yedeği olarak hep tanımlı.
  const faces = fk === 'literata'
    ? LITERATA_FACES(F)
    : fk === 'atkinson'
      ? [['Regular', 400, 'normal'], ['Bold', 700, 'normal'], ['Italic', 400, 'italic'], ['BoldItalic', 700, 'italic']]
        .map(([f, w, st]) => `@font-face{font-family:"Ink Atkinson";src:url(${F}Atkinson-${f}.ttf);font-weight:${w};font-style:${st}}`).join('\n')
        + (IS_LINUX ? '\n' + LITERATA_FACES(F) : '')
      : IS_LINUX ? LITERATA_FACES(F) : '';

  doc.getElementById('ink-style').textContent = `${faces}
::highlight(ink){background-color:${S.dark ? 'rgba(255,255,255,.22)' : 'rgba(0,0,0,.15)'};text-decoration:underline;text-decoration-thickness:2px}
html{height:100%!important;width:100%!important;margin:0!important;padding:0!important;overflow:hidden!important;
  background:${paper}!important;font-size:${fs}px!important;-webkit-text-size-adjust:none!important;scroll-behavior:auto!important}
body{margin:0!important;padding:${padT}px ${padH}px ${padB}px!important;box-sizing:border-box!important;
  height:100vh!important;width:100vw!important;max-width:none!important;min-width:0!important;
  column-count:${two ? 2 : 1}!important;column-width:auto!important;column-gap:${2 * padH}px!important;column-fill:auto!important;
  overflow:visible!important;font-size:1rem!important;line-height:${S.lineHeight}!important;
  text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased;
  -webkit-text-stroke:${(S.weight * 0.22).toFixed(2)}px ${ink};font-kerning:normal;overflow-wrap:break-word}
body,body *{color:${ink}!important;background-color:transparent!important;background-image:none!important;
  border-color:${ink}!important;text-shadow:none!important;box-shadow:none!important;
  animation:none!important;transition:none!important}
body *:not(img):not(svg):not(svg *):not(video):not(canvas){opacity:1!important;filter:none!important;mix-blend-mode:normal!important;
  -webkit-text-fill-color:currentColor!important;visibility:visible}
${ff ? `body,body *:not(pre):not(code):not(kbd):not(samp):not(tt){font-family:${ff}!important}` : ''}
p,li,blockquote,dd,dt,div,span,td{line-height:${S.lineHeight}!important}
p{orphans:2;widows:2;${S.justify ? 'text-align:justify!important;-webkit-hyphens:auto!important;hyphens:auto!important;' : ''}}
h1,h2,h3,h4,h5,h6{break-after:avoid;break-inside:avoid;-webkit-hyphens:none!important;line-height:1.25!important}
img,svg,video,canvas{max-width:100%!important;max-height:${vh - padT - padB}px!important;object-fit:contain;break-inside:avoid;${img}}
svg image{filter:none!important}
a[href]{text-decoration:underline!important;text-decoration-thickness:1px!important;text-underline-offset:2px}
a:not([href]){text-decoration:none!important}
pre{white-space:pre-wrap!important;text-align:left!important}
pre[data-ink-verse]{font-family:${ff || 'inherit'}!important;font-style:normal!important;font-size:1em!important}
${S.dark ? '' : `body{background-color:${paper}!important;box-shadow:0 0 0 100000px ${paper}!important}`}
table{max-width:100%!important}
:root ::selection,::selection{background:${ink}!important;color:${paper}!important;-webkit-text-fill-color:${paper}!important}
/* Kitabın kendi CSS'i seçimi, tıklamayı ya da sürüklemeyi kapatmasın (kopya korumalı EPUB'lar: user-select:none) */
:root,:root body{pointer-events:auto!important}
:root body,:root body *{-webkit-user-select:text!important;user-select:text!important}
:root body a[href],:root body img{-webkit-user-drag:none!important}
${cur.vert ? 'html,body{writing-mode:horizontal-tb!important;-webkit-writing-mode:horizontal-tb!important}' : ''}
${cur.rtl ? 'html,body{direction:ltr!important} body>*:not([dir]){direction:rtl}' : ''}
${scroll ? `html{height:auto!important;min-height:100%!important;overflow-x:hidden!important;overflow-y:auto!important}
html::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}
body{height:auto!important;min-height:100vh!important;width:${vw}px!important;column-count:auto!important;column-gap:normal!important}
body::after{content:"${cur.idx < cur.spine.length - 1 ? 'Sonraki bölüm →' : '❦ Kitabın sonu'}"!important;display:block!important;box-sizing:border-box!important;
  width:${NEXT_W}px!important;height:${NEXT_H}px!important;margin:${Math.round(fs * 2.4)}px auto 0!important;padding:0!important;
  border:${cur.idx < cur.spine.length - 1 ? `1.5px solid ${ink}` : '0'}!important;text-align:center!important;text-indent:0!important;
  font:400 14px/${NEXT_H - 3}px Charter,"Iowan Old Style",Georgia,${IS_LINUX ? '"Ink Literata",' : ''}serif!important;letter-spacing:.04em!important;
  color:${cur.idx < cur.spine.length - 1 ? ink : mid}!important;-webkit-text-stroke:0!important;
  cursor:${cur.idx < cur.spine.length - 1 ? 'pointer' : 'default'}!important;-webkit-user-select:none!important}` : ''}

${collect('layoutcss').join('\n')}`;
  doc.body.style.setProperty('transform', 'none', 'important');
  cur.offset = 0;
  reader.classList.toggle('spread', two);
  cur.padH = padH;
  cur.vw = vw;
  cur.scroll = scroll;
  cur.vh = vh;
  cur.padB = padB;
  cur.padT = padT;
  cur.colW = colW;
  if (scroll) {
    // Sayfalar dikeyde taklit edilir: bir "sayfa" = bir ekran eksi bir-iki satırlık bindirme.
    cur.step = Math.max(Math.round(vh / 2), vh - Math.round(fs * S.lineHeight * 1.5));
    measureScroll();
    cur.offset = clamp(Math.round(frame.contentWindow.scrollY), 0, maxScroll());   // yeniden yerleşimde kaydırma konumu korunur
    return;
  }
  cur.pages = Math.max(1, Math.ceil((doc.documentElement.scrollWidth - 2) / vw));
  // Sondaki boşluk/kenar payı bazen fazladan boş bir sütun açar; sayfa sayısını gerçek içeriğin bittiği yere göre kıs.
  try {
    const all = doc.createRange();
    all.selectNodeContents(doc.body);
    const right = all.getBoundingClientRect().right;
    if (right > 1) cur.pages = Math.max(1, Math.min(cur.pages, Math.ceil((right - 1) / vw)));
  } catch (e) {}
}

// ---------- Kaydırma modu (S.flow === 'scroll') ----------
// cur.scroll doğruyken: cur.offset = dikey kaydırma konumu (px), cur.step = bir ekranlık adım,
// cur.pages = ekran sayısı, cur.page = bulunulan ekran. Çekirdeğin geri kalanı ve eklentiler aynı alanları kullanır.

const NEXT_W = 220, NEXT_H = 38;   // bölüm sonundaki "Sonraki bölüm →" kutusu (body::after)
const maxScroll = () => Math.max(0, frame.contentDocument.documentElement.scrollHeight - frame.clientHeight);

function measureScroll() {
  const max = maxScroll();
  cur.pages = max > 1 ? 1 + Math.ceil((max - 0.5) / cur.step) : 1;
}
function pageOfY(y) {
  const max = maxScroll();
  if (max <= 1 || y >= max - 1) return cur.pages - 1;
  return clamp(Math.round(y / cur.step), 0, Math.max(0, cur.pages - 2));
}
// Bölüm içindeki konum, 0..1 (pos.frac, ayraçlar, "geri dön"). Sayfalı modda page/pages ile aynıdır.
function fracNow() {
  return cur.scroll ? cur.offset / (cur.pages * cur.step) : cur.page / cur.pages;
}
function gotoFrac(f, quiet) {
  if (cur.scroll) scrollToY(f * cur.pages * cur.step, quiet); else gotoPage(Math.round(f * cur.pages), quiet);
}
function scrollToY(y, quiet) {
  clearTimeout(onScroll.t); onScroll.t = 0;
  measureScroll();
  y = clamp(Math.round(y), 0, maxScroll());
  if (!quiet) cur.moved = true;
  frame.contentWindow.scrollTo(0, y);
  cur.offset = y;
  cur.page = pageOfY(y);
  cur.shownAt = Date.now();
  if (!quiet) doFlash();
  updateStatus();
  savePos();
  if (cur.speaking) speakPage();
  emit('page');
}
// Tekerlek / izleme dörtgeniyle kaydırma: konumu hemen, durum satırını ve kaydı aralıklı güncelle.
function onScroll() {
  if (!cur || !cur.scroll || !frame.contentWindow) return;
  const y = clamp(Math.round(frame.contentWindow.scrollY), 0, maxScroll());
  if (y === cur.offset) return;
  cur.offset = y;
  cur.moved = true;
  if (onScroll.t) return;
  const book = cur, idx = cur.idx;
  onScroll.t = setTimeout(() => {
    onScroll.t = 0;
    if (cur !== book || cur.idx !== idx || !cur.scroll) return;
    measureScroll();
    const p = pageOfY(cur.offset), changed = p !== cur.page;
    cur.page = p;
    updateStatus();
    savePos();
    if (changed) {
      cur.shownAt = Date.now();
      if (cur.speaking) { cur.spokenEnd = null; speakPage(); }
      emit('page');
    }
    emit('scroll');
  }, 120);
}

// Bir öğenin/aralığın dikdörtgeninden sayfa numarası (her iki modda).
function rectPage(rect) {
  if (cur.scroll) return clamp(Math.floor((rect.top + cur.offset) / cur.step), 0, cur.pages - 1);
  return clamp(Math.floor((rect.left + cur.offset + 1) / cur.vw), 0, cur.pages - 1);
}
// Dikdörtgeni göster: sayfalı modda sayfasına git, kaydırma modunda üstten `lead` px aşağıya getir.
function showRect(rect, quiet, lead) {
  if (!cur.scroll) return gotoPage(rectPage(rect), quiet);
  scrollToY(rect.top + cur.offset - (lead != null ? lead : Math.round(cur.vh * 0.18)), quiet);
}
// Görünen ilk satırın konumu: düzen/mod değişince aynı satıra dönmek için.
function topAnchor() {
  const d = frame.contentDocument;
  if (!d || !d.body || !d.caretRangeFromPoint) return null;
  const px = (cur.padH || 40) + 3, y0 = cur.scroll ? 6 : 58;
  const c = d.caretRangeFromPoint(px, y0);
  if (!c || c.startContainer.nodeType !== 3) return null;
  const top = anchorRect(c.startContainer, c.startOffset);
  return top ? { node: c.startContainer, off: c.startOffset, top: cur.scroll ? top.top : 24 } : null;
}
function anchorRect(node, off) {
  if (!node.isConnected) return null;
  const r = frame.contentDocument.createRange(), n = node.data.length;
  try { r.setStart(node, Math.min(off, Math.max(0, n - 1))); r.setEnd(node, Math.min(n, Math.min(off, Math.max(0, n - 1)) + 1)); } catch (e) { return null; }
  const b = r.getBoundingClientRect();
  return b.width || b.height ? b : null;
}

function anchorPage(frag) {
  const doc = frame.contentDocument;
  let el = doc.getElementById(frag);
  if (!el) { try { el = doc.querySelector(`[name="${CSS.escape(frag)}"]`); } catch (e) { /* yok say */ } }
  if (!el) return -1;
  if (cur.scroll) return rectPage(el.getBoundingClientRect());
  const x = el.getBoundingClientRect().left + cur.offset;
  return clamp(Math.floor((x + 1) / cur.vw), 0, cur.pages - 1);
}
function anchorEl(frag) {
  const doc = frame.contentDocument;
  let el = doc.getElementById(frag);
  if (!el) { try { el = doc.querySelector(`[name="${CSS.escape(frag)}"]`); } catch (e) { /* yok say */ } }
  return el;
}
const HEAD_LEAD = 26;   // kaydırma modunda başlığa gidince üstte kalan boşluk

function applyTarget(t) {
  if (cur.scroll) {
    let r = null;
    if (t.frag) { const el = anchorEl(t.frag); r = el && el.getBoundingClientRect(); }
    else if (t.find) { const g = findRange(t.find, t.n); r = g && g.getBoundingClientRect(); }
    else if (t.hl) { const g = hlRange(t.hl); r = g && g.getBoundingClientRect(); }
    if (r) showRect(r, true, t.frag ? HEAD_LEAD : undefined);
    else if (t.end) scrollToY(maxScroll(), true);
    else gotoFrac(t.frac || 0, true);
    return;
  }
  let p = 0;
  if (t.frag) p = Math.max(0, anchorPage(t.frag));
  else if (t.find) p = Math.max(0, findInDoc(t.find, t.n));
  else if (t.hl) { const r = hlRange(t.hl); p = r ? clamp(Math.floor((r.getBoundingClientRect().left + cur.offset + 1) / cur.vw), 0, cur.pages - 1) : 0; }
  else if (t.end) p = cur.pages - 1;
  else if (t.frac) p = Math.round(t.frac * cur.pages);
  gotoPage(p, true);
}

function gotoPage(p, quiet) {
  if (cur.scroll) return scrollToY(clamp(p, 0, cur.pages - 1) * cur.step, quiet);
  if (!frame.contentDocument || !frame.contentDocument.body) return;   // bölüm henüz yüklenmedi
  if (!quiet) cur.moved = true;   // kullanıcı gitti: geç yüklenen yazı tipi ilk hedefe geri atmasın
  cur.page = clamp(p, 0, cur.pages - 1);
  cur.offset = cur.page * cur.vw;
  frame.contentWindow.scrollTo(0, 0);
  frame.contentDocument.body.style.setProperty('transform', `translateX(${-cur.offset}px)`, 'important');
  cur.shownAt = Date.now();
  if (!quiet) doFlash();
  updateStatus();
  savePos();
  if (cur.speaking) speakPage();
  emit('page');
}

// Okuma hızını sayfa çevirme aralıklarından öğren (kalan süre tahmini için).
function learnSpeed() {
  if (!cur.shownAt || !cur.chars || cur.speaking) return;
  const dt = (Date.now() - cur.shownAt) / 1000;
  if (dt < 5 || dt > 300) return;
  const sample = clamp((cur.chars / cur.pages) / (dt / 60), 300, 3500);
  S.cpm = Math.round(S.cpm * 0.85 + sample * 0.15);
}

// Canlı belgede aramanın n. eşleşmesini bulur, seçer ve sayfasını döndürür.
function findInDoc(q, n) {
  const r = findRange(q, n);
  return r ? rectPage(r.getBoundingClientRect()) : -1;
}
// Arama için katlama: büyük/küçük harf ve aksan duyarsız ("Natasha" "Natásha"yı bulur). Türkçe kitapta ç/ş/ğ/ö/ü/ı
// ayrı harf olarak kalır ve İ/I dönüşümü Türkçe kurala göre yapılır. Her karakter tek karaktere eşlenir (konumlar korunur).
const searchTR = () => /^tr/i.test((cur && cur.lang) || 'tr');
function fold(s, tr) {
  const low = c => (tr ? c.toLocaleLowerCase('tr') : c.toLowerCase());
  if (!/[^\x00-\x7f]/.test(s)) return low(s);
  let out = '';
  for (const ch of s) {
    let f = low(ch);
    if (f.length !== ch.length) f = ch.toLowerCase().length === ch.length ? ch.toLowerCase() : ch;
    if (!(tr && 'çşğöüı'.includes(f))) { const g = f.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); if (g.length === f.length) f = g; }
    out += f;
  }
  return out;
}

function findRange(q, n) {
  const tr = searchTR(), doc = frame.contentDocument, ql = fold(q, tr);
  const w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let count = 0;
  while (w.nextNode()) {
    const node = w.currentNode, raw = node.data;
    const map = [];
    let text = '';
    for (let i = 0; i < raw.length; i++) if (raw[i] !== SHY) { map.push(i); text += raw[i]; }
    const tl = fold(text, tr);
    if (tl.length !== text.length) continue;
    for (let at = tl.indexOf(ql); at >= 0; at = tl.indexOf(ql, at + ql.length)) {
      if (count++ === n) {
        const r = doc.createRange();
        r.setStart(node, map[at]);
        r.setEnd(node, map[at + ql.length - 1] + 1);
        const sel = frame.contentWindow.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        return r;
      }
    }
  }
  return null;
}

function doFlash() {
  if (S.turn !== 'flash') return;
  const f = $('#flash');
  f.classList.add('on');
  setTimeout(() => f.classList.remove('on'), 70);
}

function relayout() {
  if (!cur) return;
  if (cur.pdf) { showPDF(cur.pdf.page, true); return; }
  if (!frame.contentDocument || !frame.contentDocument.getElementById('ink-style')) return;
  const f = fracNow(), book = cur, idx = cur.idx;
  // Kaydırma modunda (ya da mod değişirken) görünen ilk satıra göre konumlan; sayfalı modda eskisi gibi orana göre.
  const anchor = cur.scroll || S.flow === 'scroll' ? topAnchor() : null;
  const atStart = f === 0;
  const place = () => {
    const r = anchor && !atStart && anchorRect(anchor.node, anchor.off);
    if (!r) gotoFrac(f, true);
    else if (cur.scroll) scrollToY(r.top + cur.offset - anchor.top, true);
    else gotoPage(rectPage(r), true);
  };
  layout();
  place();
  const fonts = frame.contentDocument.fonts;
  if (fonts && fonts.status === 'loading') {
    fonts.ready.then(() => { if (cur === book && cur.idx === idx) { layout(); place(); } });
  }
}

// Kâğıt gibi sayfa çevirme: Swift eski sayfanın görüntüsünü üste koyar, alttaki sayfa
// değişir, sonra yaprak dönerek yeni sayfayı açar.
let flipping = false;
async function withFlip(forward, fn) {
  if (S.turn !== 'paper' || flipping) return fn();
  flipping = true;
  try {
    const wide = (cur.pdf ? pdfEl.clientWidth : frame.clientWidth) >= 1000;
    const spread = cur.pdf && cur.pdf.fxl ? pdfSpread(cur.pdf.page).two
      : S.twoPage && wide && !(cur.pdf && (cur.pdf.zoom > 1 || (forward && cur.pdf.page === 0)));
    // Sağdan sola kitapta (manga) ileri sayfa soldan açılır: yaprak ters yöne döner.
    await api('flip', { forward: fxlRTL() ? !forward : forward, spread, dark: !!S.dark });
    await fn();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    await api('flipGo');
  } catch (e) { log('flip: ' + (e.message || e)); } finally { flipping = false; }
}

const chapterLoading = () => cur.loading && Date.now() - cur.loading < 3000;
function next() {
  if (!cur) return;
  if (cur.pdf) return pdfStep(1);
  if (chapterLoading()) return;
  cur.moved = true;
  learnSpeed();
  if (cur.scroll) {   // bir ekran ileri; bölümün en sonundaysa sonraki bölümün başı
    const max = maxScroll();
    if (cur.offset < max - 1) scrollToY(Math.min(cur.offset + cur.step, max));
    else if (cur.idx < cur.spine.length - 1) showChapter(cur.idx + 1, {});
    else if (cur.speaking) toggleSpeak();
    return;
  }
  if (cur.page < cur.pages - 1) withFlip(true, () => gotoPage(cur.page + 1));
  else if (cur.idx < cur.spine.length - 1) withFlip(true, () => showChapter(cur.idx + 1, {}));
  else if (cur.speaking) toggleSpeak();
}
function prev() {
  if (!cur) return;
  if (cur.pdf) return pdfStep(-1);
  if (chapterLoading()) return;
  cur.moved = true;
  if (cur.scroll) {   // bir ekran geri; bölümün en başındaysa önceki bölümün sonu
    if (cur.offset > 1) scrollToY(Math.max(0, cur.offset - cur.step));
    else if (cur.idx > 0) showChapter(cur.idx - 1, { end: true });
    return;
  }
  if (cur.page > 0) withFlip(false, () => gotoPage(cur.page - 1));
  else if (cur.idx > 0) withFlip(false, () => showChapter(cur.idx - 1, { end: true }));
}
function chapterStep(d) {
  if (!cur) return;
  if (cur.pdf) return showPDF(cur.pdf.page + d * 10);
  const i = cur.idx + d;
  if (i >= 0 && i < cur.spine.length) showChapter(i, {});
}

function goTo(idx, frag, remember) {
  if (remember && !cur.pdf) {
    cur.back = { idx: cur.idx, frac: fracNow() };
    $('#st-back').classList.remove('hidden');
  }
  cur.moved = true;
  if (idx === cur.idx && cur.scroll) { const el = frag && anchorEl(frag); if (el) showRect(el.getBoundingClientRect(), false, HEAD_LEAD); else gotoPage(0); }
  else if (idx === cur.idx) gotoPage(frag ? Math.max(0, anchorPage(frag)) : 0);
  else showChapter(idx, frag ? { frag } : {});
}

function goBack() {
  if (!cur || !cur.back) return;
  const b = cur.back;
  cur.back = null;
  $('#st-back').classList.add('hidden');
  if (b.idx === cur.idx) gotoFrac(b.frac); else showChapter(b.idx, { frac: b.frac });
}

function currentLabel() {
  let label = '';
  for (const t of cur.toc) {
    if (t.idx < 0) continue;
    if (t.idx < cur.idx) label = t.label;
    else if (t.idx === cur.idx && cur.scroll) {   // başlık ekranın üst yarısına geldiyse (ya da bölüm sonundaysak) o başlıktayız
      const el = t.frag ? anchorEl(t.frag) : null;
      if (!el || el.getBoundingClientRect().top <= cur.vh * 0.45 || cur.offset >= maxScroll() - 1) label = t.label;
    }
    else if (t.idx === cur.idx) {
      const p = t.frag ? anchorPage(t.frag) : 0;
      if (p <= cur.page) label = t.label;
    }
  }
  return label;
}

function progress() {
  if (cur.pdf) return (cur.pdf.page + 1) / cur.pdf.count;
  let before = 0;
  for (let i = 0; i < cur.idx; i++) before += cur.sizes[i] || 0;
  if (cur.scroll) {
    const max = maxScroll(), end = cur.offset >= max - 1;
    if (end && cur.idx === cur.spine.length - 1) return 1;
    return (before + (cur.sizes[cur.idx] || 0) * (cur.offset / (max + cur.vh))) / cur.total;
  }
  const last = cur.idx === cur.spine.length - 1 && cur.page === cur.pages - 1;
  return last ? 1 : (before + (cur.sizes[cur.idx] || 0) * (cur.page / cur.pages)) / cur.total;
}

// ---------- Kitap geneli sayfa numarası ----------
// Bölüm uzunlukları (karakter) bir kez ölçülür ve kitap kaydında (entry.chars) saklanır. Geçerli düzende
// "sayfa başına karakter" ölçülüp her bölümün kaç sayfa tutacağı tahmin edilir; geçerli bölüm gerçek sayısıyla sayılır.
const textLen = body => (body ? clean(body.textContent).replace(/\s+/g, ' ').trim().length : 0);
async function measureChars(book) {
  const e = book.entry;
  if (Array.isArray(e.chars) && e.chars.length === book.spine.length) { book.lens = e.chars; if (cur === book) updateStatus(); return; }
  const out = [];
  for (const s of book.spine) {
    let n = 0;
    try { n = textLen(new DOMParser().parseFromString(await xhrText(s.url), 'text/html').body); } catch (err) { /* okunamayan bölüm: 0 */ }
    if (cur !== book) return;
    out.push(n);
  }
  book.lens = e.chars = out;
  api('update', { id: e.id, fields: { chars: out } });
  if (cur === book) updateStatus();
}
function bookPages() {
  const L = cur.lens;
  if (!L || cur.pdf || cur.loading || !cur.pages || !cur.colW) return null;
  const cols = !cur.scroll && reader.classList.contains('spread') ? 2 : 1;
  const here = cur.pages * cols;
  const sig = [cur.vw, cur.vh, S.fontSize, S.lineHeight, S.font, S.width, S.weight, cols, !!cur.scroll].join('|');
  // Ölçü, bu düzende görülen en uzun bölümden alınır (kısa/resimli bölümler yanıltır) ve kitap kaydında saklanır,
  // böylece toplam sayfa sayısı bölümden bölüme ve açılıştan açılışa oynamaz.
  if (cur.cpcSig !== sig) {
    const cal = cur.entry.pageCal, fs = S.fontSize, h = cur.scroll ? cur.step : cur.vh - cur.padT - cur.padB;
    cur.cpcSig = sig;
    if (cal && cal.sig === sig) { cur.cpc = cal.cpc; cur.cpcN = cal.n; }
    else { cur.cpc = Math.max(200, (h / (fs * S.lineHeight)) * (cur.colW / (fs * 0.5))); cur.cpcN = 0; }
  }
  if (L[cur.idx] > 0 && here >= 4 && here > cur.cpcN) {
    cur.cpc = L[cur.idx] / (here - 0.5);
    cur.cpcN = here;
    cur.entry.pageCal = { sig, cpc: cur.cpc, n: here };
    api('update', { id: cur.entry.id, fields: { pageCal: cur.entry.pageCal } });
  }
  const pg = j => cols * Math.max(1, Math.ceil(L[j] / cur.cpc / cols));   // her bölüm yeni sayfada (çiftte yeni açılışta) başlar
  let start = 0, total = here;
  for (let j = 0; j < L.length; j++) { if (j < cur.idx) start += pg(j); if (j !== cur.idx) total += pg(j); }
  const at = start + cur.page * cols + 1;
  return { at, to: Math.min(at + cols - 1, total), total };
}
const pageNo = (a, b, n) => `Sayfa ${a}${b > a ? '–' + b : ''} / ${n}`;

function updateStatus() {
  const pr = progress();
  if (cur.pdf) {
    $('#st-left').textContent = cur.entry.title;
    const ps = pdfSpread(cur.pdf.page).pages;
    $('#st-top').textContent = pageNo(ps[0] + 1, ps[ps.length - 1] + 1, cur.pdf.count);
    $('#st-right').textContent = `%${Math.round(pr * 100)}`;
  } else {
    $('#st-left').textContent = currentLabel() || cur.entry.title;
    const left = cur.scroll ? clamp(1 - (cur.offset + cur.vh) / (maxScroll() + cur.vh), 0, 1) : 1 - (cur.page + 1) / cur.pages;
    const mins = cur.chars ? Math.round((cur.chars * left) / (S.cpm || 1000)) : 0;
    const bp = bookPages();   // bölüm uzunlukları ölçülene kadar numara gösterme
    $('#st-top').textContent = bp ? pageNo(bp.at, bp.to, bp.total) : '';
    $('#st-right').textContent = [mins > 0 && `bölüm sonuna ~${mins} dk`, `%${Math.round(pr * 100)}`]
      .filter(Boolean).join(' · ');
  }
  const marked = markIndex() >= 0;
  $('#ribbon').classList.toggle('set', marked);
  $('#btn-mark').classList.toggle('on', marked);
  $('#progress').style.width = (pr * 100).toFixed(2) + '%';
}

function savePos() {
  clearTimeout(savePos.t);
  const book = cur;
  savePos.t = setTimeout(() => {
    if (cur !== book) return;
    const fields = { progress: progress(), pos: cur.pdf ? { page: cur.pdf.page } : { idx: cur.idx, frac: fracNow() } };
    Object.assign(cur.entry, fields);
    api('update', { id: cur.entry.id, fields });
    api('settings', { settings: S });
  }, 400);
}

// ---------- Yer imleri ----------

function markIndex() {
  const marks = cur.entry.marks || [];
  if (cur.pdf) return marks.findIndex(m => m.page === cur.pdf.page);
  if (cur.scroll) return marks.findIndex(m => m.idx === cur.idx && pageOfY(Math.min(m.frac * cur.pages * cur.step, maxScroll())) === cur.page);
  return marks.findIndex(m => m.idx === cur.idx && clamp(Math.round(m.frac * cur.pages), 0, cur.pages - 1) === cur.page);
}

// Ekranda görünen metnin aralığı (kaydırma modunda: görünen dikey dilim).
function viewRange() {
  const d = frame.contentDocument;
  if (!d || !d.body || !d.caretRangeFromPoint) return null;
  const px = (cur.padH || 40) + 3;
  const a = d.caretRangeFromPoint(px, cur.scroll ? 3 : 58);
  const b = d.caretRangeFromPoint(frame.clientWidth - px, frame.clientHeight - (cur.scroll ? 3 : 62));
  if (!a || !b) return null;
  const r = d.createRange();
  try { r.setStart(a.startContainer, a.startOffset); r.setEnd(b.startContainer, b.startOffset); } catch (e) { return null; }
  if (r.collapsed) { try { r.setStart(b.startContainer, b.startOffset); r.setEnd(a.startContainer, a.startOffset); } catch (e) { return null; } }
  return r;
}
// Sayfadaki metin, paragraflar boş satırla ayrılmış olarak (çeviri gibi eklentiler için).
function pageParas() {
  const r = viewRange();
  if (!r) return '';
  const frag = r.cloneContents();
  for (const el of frag.querySelectorAll('p,div,h1,h2,h3,h4,h5,h6,li,blockquote,td')) el.after('\n\n');
  for (const el of frag.querySelectorAll('br')) el.after('\n');
  return clean(frag.textContent).replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function pageText(r) {
  r = r || viewRange();
  if (!r) return '';
  const frag = r.cloneContents();
  for (const el of frag.querySelectorAll('p,div,h1,h2,h3,h4,h5,h6,li,br,blockquote,td')) el.after(' ');
  return clean(frag.textContent).replace(/\s+/g, ' ').trim();
}

function toggleMark() {
  if (!cur) return;
  const marks = cur.entry.marks = cur.entry.marks || [];
  const i = markIndex();
  if (i >= 0) marks.splice(i, 1);
  else if (cur.pdf) marks.push({ page: cur.pdf.page, label: `Sayfa ${cur.pdf.page + 1}`, pct: progress() });
  else marks.push({ idx: cur.idx, frac: cur.scroll ? fracNow() : (cur.page + 0.01) / cur.pages, label: currentLabel() || cur.entry.title,
    text: pageText().slice(0, 90), pct: progress() });
  marks.sort((x, y) => x.pct - y.pct);
  api('update', { id: cur.entry.id, fields: { marks } });
  updateStatus();
  toast(i >= 0 ? 'Ayraç kaldırıldı' : 'Ayraç kondu');
  if ($('#toc').classList.contains('open')) renderTOC();
}

// ---------- Altını çizme ----------
// Konumlar "kaçıncı metin düğümü + tiresiz metindeki sıra" olarak saklanır; heceleme açılıp kapansa da bozulmaz.

const toClean = (node, off) => off - (node.data.slice(0, off).split(SHY).length - 1);
function toRaw(node, c) {
  const d = node.data;
  let i = 0;
  for (let seen = 0; i < d.length && seen < c; i++) if (d[i] !== SHY) seen++;
  return i;
}

function hlRange(x) {
  const a = cur.nodes[x.sn], b = cur.nodes[x.en];
  if (!a || !b) return null;
  const r = frame.contentDocument.createRange();
  try { r.setStart(a, toRaw(a, x.so)); r.setEnd(b, toRaw(b, x.eo)); } catch (e) { return null; }
  return r;
}

function applyHighlights() {
  const win = frame.contentWindow;
  if (!win || !win.CSS || !win.CSS.highlights || !win.Highlight) return;
  const ranges = (cur.entry.hl || []).filter(x => x.idx === cur.idx).map(hlRange).filter(Boolean);
  win.CSS.highlights.set('ink', new win.Highlight(...ranges));
}

function addHighlight() {
  if (!cur || cur.pdf) return;
  const r = cur.selRange;
  const sn = r ? cur.nodes.indexOf(r.startContainer) : -1, en = r ? cur.nodes.indexOf(r.endContainer) : -1;
  if (sn < 0 || en < 0) { toast('Önce altını çizeceğin metni seç.'); return; }
  const hl = cur.entry.hl = cur.entry.hl || [];
  hl.push({ idx: cur.idx, sn, so: toClean(r.startContainer, r.startOffset), en, eo: toClean(r.endContainer, r.endOffset),
    text: clean(r.toString()).replace(/\s+/g, ' ').trim().slice(0, 160), label: currentLabel(), pct: progress() });
  hl.sort((x, y) => x.pct - y.pct || x.sn - y.sn);
  api('update', { id: cur.entry.id, fields: { hl } });
  frame.contentWindow.getSelection().removeAllRanges();
  cur.selRange = null;
  $('#hl-btn').classList.add('hidden');
  applyHighlights();
}

// ---------- Kitapta arama ----------

async function runSearch(q, list) {
  const tok = ++runSearch.tok;
  list.replaceChildren(h('p', { class: 'hint' }, 'Aranıyor…'));
  if (cur.pdf) {
    const book = cur, res = cur.pdf.fxl ? await fxlSearch(q) : await api('pdfSearch', { id: cur.entry.id, q });
    if (tok !== runSearch.tok || cur !== book) return;
    list.replaceChildren(h('p', { class: 'hint', style: 'margin-top:10px' },
      res.length ? `${res.length}${res.length >= 300 ? '+' : ''} sonuç` : 'Sonuç bulunamadı. (Taranmış, resim hâlindeki PDF\'lerde metin aranamaz.)'));
    for (const x of res) {
      const at = x.text.toLocaleLowerCase('tr').indexOf(x.hit.toLocaleLowerCase('tr'));
      list.append(h('div', { class: 'hit', onclick: () => showPDF(x.page) }, h('small', {}, `Sayfa ${x.page + 1}`),
        at < 0 ? x.text : ['…' + x.text.slice(0, at), h('b', {}, x.text.slice(at, at + x.hit.length)), x.text.slice(at + x.hit.length) + '…']));
    }
    return;
  }
  const tr = searchTR(), ql = fold(q, tr), hits = [], MAX = 300;
  for (let i = 0; i < cur.spine.length && hits.length < MAX; i++) {
    let d;
    try { d = new DOMParser().parseFromString(await xhrText(cur.spine[i].url), 'text/html'); } catch (e) { continue; }
    if (tok !== runSearch.tok || !cur) return;
    if (!d.body) continue;
    const w = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT);
    let n = 0;
    while (hits.length < MAX && w.nextNode()) {   // sınır toplamda: bölüm içinde de durur
      const text = clean(w.currentNode.data), tl = fold(text, tr);
      if (tl.length !== text.length) continue;
      for (let at = tl.indexOf(ql); at >= 0 && hits.length < MAX; at = tl.indexOf(ql, at + ql.length)) {
        hits.push({ idx: i, n: n++, pre: text.slice(Math.max(0, at - 40), at), hit: text.slice(at, at + ql.length), post: text.slice(at + ql.length, at + ql.length + 50) });
      }
    }
  }
  list.replaceChildren(h('p', { class: 'hint', style: 'margin-top:10px' }, hits.length ? `${hits.length}${hits.length >= MAX ? '+' : ''} sonuç` : 'Sonuç bulunamadı.'));
  const chapterName = i => { let l = ''; for (const t of cur.toc) if (t.idx >= 0 && t.idx <= i) l = t.label; return l || `Bölüm ${i + 1}`; };
  for (const x of hits) {
    list.append(h('div', { class: 'hit', onclick: () => {
      cur.back = { idx: cur.idx, frac: fracNow() };
      $('#st-back').classList.remove('hidden');
      cur.moved = true;
      if (x.idx === cur.idx) { const g = findRange(q, x.n); if (g) showRect(g.getBoundingClientRect()); else gotoPage(0); } else showChapter(x.idx, { find: q, n: x.n });
    } }, h('small', {}, chapterName(x.idx)), '…' + x.pre, h('b', {}, x.hit), x.post + '…'));
  }
}
runSearch.tok = 0;

function renderSearch() {
  const el = $('#search');
  if (el.querySelector('input')) { el.querySelector('input').select(); return; }
  const list = h('div', {});
  const input = h('input', { type: 'search', placeholder: 'Kelime ya da cümle…', spellcheck: 'false' });
  input.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter' && input.value.trim().length >= 2) runSearch(input.value.trim(), list);
    if (e.key === 'Escape') { closePanels(); reader.classList.remove('bar'); }
  });
  el.replaceChildren(h('h2', {}, 'Kitapta ara'), input, list);
  setTimeout(() => input.focus(), 0);
}

// ---------- Sesli okuma ----------

async function speakPage() {
  const key = cur.pdf ? 'p' + cur.pdf.page : cur.scroll ? cur.idx + ':y' + cur.offset : cur.idx + ':' + cur.page;
  if (cur.spokenKey === key) return;
  cur.spokenKey = key;
  let text;
  if (cur.pdf) {
    const book = cur;
    const pages = pdfSpread(cur.pdf.page).pages;
    text = (cur.pdf.fxl ? await fxlText(pages) : await api('pdfText', { id: cur.entry.id, pages })).replace(/\s+/g, ' ').trim();
    if (cur !== book || !cur.speaking || cur.spokenKey !== key) return;
  } else if (cur.scroll) {
    // Ekranlar bindirmeli ilerler: önceki okumanın bittiği yer hâlâ görünüyorsa oradan devam et, satır yinelenmesin.
    const r = viewRange(), e = cur.spokenEnd;
    if (r && e && e.node.isConnected) { try { if (r.comparePoint(e.node, e.off) === 0) r.setStart(e.node, e.off); } catch (err) { /* yok say */ } }
    cur.spokenEnd = r ? { node: r.endContainer, off: r.endOffset } : null;
    text = r ? pageText(r) : '';
  } else text = pageText();
  api('speak', { text, lang: speechLang(), rate: S.rate, voice: S.voice });
}

function speechLang() {
  const lang = ((cur && cur.lang) || 'tr').toLowerCase();
  if (lang.startsWith('tr')) return 'tr-TR';
  return lang.includes('-') ? cur.lang : ({ en: 'en-US', de: 'de-DE', fr: 'fr-FR', es: 'es-ES', ar: 'ar-SA', ru: 'ru-RU' }[lang] || 'tr-TR');
}

const voiceCache = {};

function toggleSpeak() {
  if (!cur) return;
  cur.speaking = !cur.speaking;
  $('#btn-speak').classList.toggle('on', cur.speaking);
  if (cur.speaking) { cur.spokenKey = null; cur.spokenEnd = null; speakPage(); } else api('stopSpeak');
}

// ---------- PDF ----------

async function openPDF() {
  const info = await api('pdfInfo', { id: cur.entry.id });
  cur.pdf = { count: info.pages, page: 0, zoom: 1, tok: 0 };
  cur.toc = info.outline.map(o => ({ label: o.label, level: o.level, pdfPage: o.page, idx: 0 }));
  if (info.title && info.title.length > 2) setMeta({ title: info.title, author: info.author });
  await showPDF((cur.entry.pos && cur.entry.pos.page) || 0, true);
}

function pdfSpread(p) {
  if (cur.pdf.fxl) return fxlSpread(p);
  const two = S.twoPage && pdfEl.clientWidth >= 1000 && cur.pdf.zoom === 1;
  if (!two || p === 0) return { two, pages: [p] };
  const start = p % 2 === 1 ? p : p - 1;
  return { two, pages: [start, start + 1].filter(n => n < cur.pdf.count) };
}

async function showPDF(p, quiet) {
  if (cur.pdf.fxl) return showFXL(p, quiet);
  const pd = cur.pdf, book = cur;
  p = clamp(p, 0, pd.count - 1);
  const sp = pdfSpread(p);
  pd.page = sp.pages[0];
  const hpx = Math.round(clamp(pdfEl.clientHeight * pd.zoom * devicePixelRatio, 400, 4400));
  const url = n => `${BASE}pdf/${cur.entry.id}/${n}?h=${hpx}`;
  const tok = ++pd.tok;
  const imgs = sp.pages.map(n => { const i = new Image(); i.src = url(n); i.draggable = false; return i; });
  await Promise.all(imgs.map(i => i.decode().catch(() => {})));
  if (cur !== book || tok !== pd.tok) return;
  for (const i of imgs) i.style.height = (pd.zoom * 100) + '%';
  pdfEl.classList.toggle('two', sp.two);
  reader.classList.toggle('spread', sp.two && sp.pages.length === 2);
  pdfEl.classList.toggle('zoomed', pd.zoom > 1);
  pdfEl.replaceChildren(...imgs);
  pdfEl.scrollTop = 0;
  if (!quiet) doFlash();
  updateStatus();
  savePos();
  if (cur.speaking) speakPage();
  emit('page');
  pdfLayers(sp.pages, imgs, tok);
  const nx = sp.pages[sp.pages.length - 1] + 1;
  if (nx < pd.count) { new Image().src = url(nx); pdfWords(nx); }
}

// ---------- PDF metin katmanı ----------
// Sayfa görüntüsünün üstüne, aynı boyutta saydam bir iframe: sözcükler görünmez yazıyla kutularına oturtulur.
// Böylece çift tıklama (kelime anlamı), sürükleyerek seçme (文A çeviri), kopyalama ve sağ tık sözlüğü PDF'te de çalışır.
// Belge kabuk tarafından yazılır (srcdoc, script-src 'none' CSP; metin textContent ile); eklentiler 'doc' olayıyla bağlanır.
// Metni olmayan (taranmış) sayfada katman kurulmaz: eskisi gibi yalnızca görüntü.
const pdfWordsCache = new Map();   // 'kitap:sayfa' → Promise<{w,h,items}|null>
function pdfWords(n) {
  const key = cur.entry.id + ':' + n;
  let p = pdfWordsCache.get(key);
  if (!p) {
    p = Promise.resolve().then(() => api('pdfWords', { id: cur.entry.id, page: n })).catch(() => null);
    pdfWordsCache.set(key, p);
    while (pdfWordsCache.size > 16) pdfWordsCache.delete(pdfWordsCache.keys().next().value);
  }
  return p;
}

async function pdfLayers(pages, imgs, tok) {
  const book = cur;
  const data = await Promise.all(pages.map(pdfWords));
  if (cur !== book || !cur.pdf || tok !== cur.pdf.tok) return;
  if (!cur.lang) {   // PDF'te dil bilgisi yok: ilk metinden tahmin et (kelime anlamı/çeviri yönü için)
    const g = guessLang(data.map(d => (d && d.items || []).map(i => i.t).join(' ')).join(' '));
    if (g) cur.lang = g;
  }
  pages.forEach((n, j) => {
    const d = data[j];
    if (d && Array.isArray(d.items) && d.items.length && imgs[j].isConnected) {
      try { pdfLayer(n, imgs[j], d.items); } catch (e) { log('pdf metin: ' + e.message); }
    }
  });
}

// Çok kaba bir dil tahmini: sık geçen kısa sözcükler ve Türkçeye özgü harfler. Emin değilse ''.
function guessLang(text) {
  const w = (text.toLocaleLowerCase('tr').match(/\p{L}+/gu) || []).slice(0, 3000);
  if (w.length < 20) return '';
  const SW = {
    tr: 've bir bu da de için ile çok ne gibi daha olan ama sonra kadar değil ki mi ben sen o onun diye her şey',
    en: 'the and of to in is that it was for with as he on be at by this his had not are but from or have you',
    de: 'der die und das ist nicht sie ich er es den mit sich des auf ein eine dem zu von für auch wie',
    fr: 'le la les et des est une pas que qui dans pour il elle du au sur ne se en avec son plus',
    es: 'el la los las que de y en un una por con no se su para es al lo como más pero',
  };
  const score = {};
  for (const [k, list] of Object.entries(SW)) { const set = new Set(list.split(' ')); score[k] = w.filter(x => set.has(x)).length / w.length; }
  score.tr += (text.match(/[ğışĞİŞ]/g) || []).length / Math.max(1, w.length) * 0.5;
  const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
  return best[1] >= 0.05 ? best[0] : '';
}

function pdfLayer(n, img, items) {
  // Görüntünün çizildiği alan (object-fit: contain), #pdf'in içerik koordinatlarında.
  const bw = img.offsetWidth, bh = img.offsetHeight, ar = img.naturalWidth / img.naturalHeight;
  if (!bw || !bh || !(ar > 0)) return;
  let PW = bw, PH = bh;
  if (bw / bh > ar) PW = bh * ar; else PH = bw / ar;
  const fr = document.createElement('iframe');
  fr.className = 'pdf-text';
  // sandbox yok: WebKit, betiği kapalı (sandbox) belgede kabuğun dinleyicilerini de çalıştırmıyor. Bölüm iframe'i gibi
  // betik CSP ile kapalı; içerik yalnızca textContent ile yazılır (HTML ayrıştırılmaz).
  fr.setAttribute('scrolling', 'no');
  fr.tabIndex = -1;
  fr.title = `Sayfa ${n + 1} metni`;
  Object.assign(fr.style, { left: img.offsetLeft + (bw - PW) / 2 + 'px', top: img.offsetTop + (bh - PH) / 2 + 'px', width: PW + 'px', height: PH + 'px' });
  const sel = S.dark ? 'rgba(255,255,255,.3)' : 'rgba(0,0,0,.24)';
  fr.srcdoc = '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'none\'">' +
    '<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}' +
    'body{position:relative;font-family:sans-serif;line-height:1;white-space:pre;color:transparent;-webkit-text-fill-color:transparent;' +
    '-webkit-user-select:text;user-select:text;cursor:default;-webkit-touch-callout:default}' +
    '.l{position:absolute;transform-origin:0 0;white-space:pre}.w{cursor:text}' +
    `::selection{background:${sel};color:transparent;-webkit-text-fill-color:transparent}</style></head><body></body></html>`;
  fr.addEventListener('load', () => {
    const doc = fr.contentDocument;
    if (!doc || !doc.body || doc.body.firstChild || !fr.isConnected) return;
    doc.documentElement.setAttribute('lang', cur.lang || 'tr');
    doc.documentElement.setAttribute('data-ink-pdf', String(n));
    pdfTextBuild(doc, items, PW, PH);
    const win = fr.contentWindow;
    doc.addEventListener('click', e => onPdfTextClick(e, fr));
    doc.addEventListener('dblclick', cancelClick);
    doc.addEventListener('keydown', onKey);
    doc.addEventListener('wheel', onWheel, { passive: false });
    doc.addEventListener('mousemove', e => onHover(e.clientY + fr.getBoundingClientRect().top));
    doc.addEventListener('copy', e => {
      const t = clean(String(win.getSelection())).replace(/\s+/g, ' ').trim();
      if (t) { e.clipboardData.setData('text/plain', t); e.preventDefault(); }
    });
    // Bir sayfada seçim başlayınca öbür sayfadaki eski seçim kalksın (çift sayfa).
    doc.addEventListener('mousedown', () => {
      for (const f of pdfEl.querySelectorAll('iframe.pdf-text')) if (f !== fr) { try { f.contentWindow.getSelection().removeAllRanges(); } catch (err) { /* yok say */ } }
    });
    emit('doc', doc);
  });
  pdfEl.append(fr);
}

// Metin katmanını kurar. Aynı satırdaki sözcükler tek bir satır öğesinde (blok) art arda dizilir; her sözcüğün
// genişliği letter-spacing ile kutusuna, aradaki boşluk da tam aralığa getirilir. (Sözcük başına ayrı blok olsaydı
// Chromium her bloğun sonuna "satır sonu" seçim vurgusu çizip sözcükleri üst üste karartıyordu.)
// Döndürülmüş yazı (r = 90/180/270) tek parça bir blokta rotate + scaleX ile kutusuna oturur.
function pdfTextBuild(doc, items, PW, PH) {
  const rows = [];
  for (const it of items) {
    const r = [90, 180, 270].includes(it.r) ? it.r : 0;
    const o = { t: String(it.t), x: it.x * PW, y: it.y * PH, w: Math.max(0, it.w * PW), h: Math.max(1, it.h * PH), r };
    const row = rows[rows.length - 1], p = row && row.items[row.items.length - 1];
    const same = p && !r && !p.r && Math.abs(o.y - p.y) < p.h * 0.4 && Math.abs(o.h - row.h) < row.h * 0.25 && o.x > p.x + p.w - p.h * 0.5;
    if (same) row.items.push(o); else rows.push({ items: [o], h: o.h, r });
  }
  const reads = [];   // {el, want, n} ölçülecek öğe, hedef genişlik, karakter sayısı — önce hepsi okunur, sonra yazılır
  for (const row of rows) {
    const el = doc.createElement('div');
    el.className = 'l';
    const f = row.items[0];
    if (row.r) {   // döndürülmüş: tek parça
      const side = row.r % 180 ? f.w : f.h, len = row.r % 180 ? f.h : f.w;
      const ox = row.r === 90 || row.r === 180 ? f.x + f.w : f.x, oy = row.r === 180 || row.r === 270 ? f.y + f.h : f.y;
      Object.assign(el.style, { left: ox.toFixed(2) + 'px', top: oy.toFixed(2) + 'px', fontSize: side.toFixed(2) + 'px' });
      const w = doc.createElement('span'); w.className = 'w'; w.textContent = f.t; el.append(w, ' ');
      doc.body.append(el);
      reads.push({ el: w, box: el, rot: row.r, len });   // ölçülen: sözcük; döndürülen: satır öğesi
      continue;
    }
    Object.assign(el.style, { left: f.x.toFixed(2) + 'px', top: Math.min(...row.items.map(o => o.y)).toFixed(2) + 'px', fontSize: row.h.toFixed(2) + 'px' });
    row.items.forEach((o, i) => {
      const prev = row.items[i - 1];
      if (prev && !/\s$/.test(prev.t) && !/^\s/.test(o.t)) {
        const gap = o.x - (prev.x + prev.w);
        if (gap > prev.h * 0.12) { const g = doc.createElement('span'); g.textContent = ' '; el.append(g); reads.push({ el: g, want: gap, n: 1 }); }
        else if (Math.abs(gap) > 0.3) { reads.push({ shift: true, gap }); }   // bitişik parça (yazı tipi değişimi): kaydırma
      }
      const w = doc.createElement('span');
      w.className = 'w';
      w.textContent = o.t;
      const sh = reads[reads.length - 1];
      if (sh && sh.shift && !sh.el) { sh.el = w; }
      el.append(w);
      reads.push({ el: w, want: o.w, n: [...o.t].length || 1 });
    });
    const end = doc.createElement('span'); end.textContent = ' ';   // satırlar arası boşluk (seçilen metinde), genişliği sıfır
    el.append(end);
    reads.push({ el: end, want: 0, n: 1 });
    doc.body.append(el);
  }
  const widths = reads.map(x => (x.el && !x.shift ? x.el.getBoundingClientRect().width : 0));
  reads.forEach((x, i) => {
    if (x.shift) { if (x.el) x.el.style.marginLeft = x.gap.toFixed(2) + 'px'; return; }
    if (x.rot) { const k = widths[i] > 0 ? x.len / widths[i] : 1; x.box.style.transform = `rotate(${x.rot}deg) scaleX(${k.toFixed(4)})`; return; }
    if (widths[i] > 0 || x.want > 0) x.el.style.letterSpacing = ((x.want - widths[i]) / x.n).toFixed(3) + 'px';
  });
}

// Metin katmanındaki tıklama: #pdf'teki tıklamanın aynısı (kenarlar sayfa çevirir, orta üst menü), ama
// çift tıklama ve seçim tıklaması bir şey yapmaz. Sözcüğün üstündeki tek tık kısa gecikmeyle işlenir ki
// çift tıklamanın ilk tıkı sayfayı çevirmesin.
function onPdfTextClick(e, fr) {
  if (!cur || !cur.pdf) return;
  if (emit('frameclick', e)) return;
  clearTimeout(clickT);
  if (e.detail > 1) return;
  try { if (String(fr.contentWindow.getSelection()).trim()) return; } catch (err) { return; }
  const x = fr.getBoundingClientRect().left + e.clientX - pdfEl.getBoundingClientRect().left, w = pdfEl.clientWidth;
  if (!(e.target && e.target.closest && e.target.closest('.w'))) return pageClick(x, w);
  clickT = setTimeout(() => { if (cur && cur.pdf) pageClick(x, w); }, 260);
}

function pdfStep(d) {
  const pd = cur.pdf, sp = pdfSpread(pd.page);
  if (d > 0) { const n = sp.pages[sp.pages.length - 1] + 1; if (n < pd.count) withFlip(true, () => showPDF(n)); else if (cur.speaking) toggleSpeak(); }
  else if (pd.page > 0) withFlip(false, () => showPDF(pd.fxl ? pd.page - 1 : pd.page - (sp.two ? 2 : 1)));
}

// ---------- Sabit sayfa düzeni (rendition:layout pre-paginated: çizgi roman, resimli kitap) ----------
// PDF görünümü yeniden kullanılır (cur.pdf, fxl alanıyla): her omurga öğesi bir sayfa; sayfa, kendi görünüm
// alanı boyutunda (meta viewport) bir iframe'de dizilir ve ekrana sığacak biçimde ölçeklenir. İki sayfa kipinde
// rendition:spread ve page-spread-left/right/center'a göre açılış; page-progression-direction="rtl" sağdan sola.

async function openFXL() {
  const f = cur.fxl, n = cur.spine.length;
  frame.classList.add('hidden');
  pdfEl.classList.remove('hidden');
  pdfEl.classList.add('fxl');
  f.sizes = new Array(n).fill(null);
  // Açılışlar okuma sırasında: [ilk, ikinci]. Kapak ve "center" sayfalar tek başına durur.
  const first = f.rtl ? 'right' : 'left', second = f.rtl ? 'left' : 'right';
  const spreads = []; let open = null;
  const close = () => { if (open) { spreads.push(open); open = null; } };
  cur.spine.forEach((s, i) => {
    if (s.side === 'center') { close(); spreads.push([i]); }
    else if (s.side === first) { close(); open = [i]; }
    else if (s.side === second) { if (open) { open.push(i); close(); } else spreads.push([i]); }
    else if (i === 0) spreads.push([i]);
    else if (open) { open.push(i); close(); }
    else open = [i];
  });
  close();
  f.spreads = spreads;
  f.spreadOf = [];
  spreads.forEach((sp, k) => sp.forEach(i => { f.spreadOf[i] = k; }));
  cur.pdf = { count: n, page: 0, zoom: 1, tok: 0, fxl: f };
  cur.toc = cur.toc.filter(t => t.idx >= 0).map(t => ({ ...t, pdfPage: t.idx }));
  const pos = cur.entry.pos || {};
  await showFXL(pos.page != null ? pos.page : (pos.idx || 0), true);
}

function fxlSpread(p) {
  const pd = cur.pdf, f = pd.fxl, w = pdfEl.clientWidth, hgt = pdfEl.clientHeight;
  const two = S.twoPage && w >= 1000 && pd.zoom === 1 && f.spread !== 'none' && (f.spread !== 'landscape' || w > hgt);
  if (!two) return { two, pages: [p] };
  return { two, pages: f.spreads[f.spreadOf[p]].slice() };
}

// Sayfanın doğal boyutu: <meta name="viewport" content="width=…, height=…">, yoksa ilk resmin/SVG'nin boyutu.
async function fxlSize(i) {
  const f = cur.pdf.fxl;
  if (f.sizes[i]) return f.sizes[i];
  let size = { w: 0, h: 0 };
  try {
    const src = await xhrText(cur.spine[i].url);
    const vp = /<meta\s[^>]*name=["']viewport["'][^>]*>/i.exec(src);
    const c = vp && /content=["']([^"']*)["']/i.exec(vp[0]);
    if (c) {
      const w = /width\s*=\s*([\d.]+)/i.exec(c[1]), hh = /height\s*=\s*([\d.]+)/i.exec(c[1]);
      if (w && hh) size = { w: +w[1], h: +hh[1] };
    }
    if (!size.w) {
      const d = new DOMParser().parseFromString(src, 'text/html');
      const img = d.querySelector('img'), svg = d.querySelector('svg');
      if (img && +img.getAttribute('width') && +img.getAttribute('height')) size = { w: +img.getAttribute('width'), h: +img.getAttribute('height') };
      else if (img && img.getAttribute('src')) {
        const im = new Image(); im.src = new URL(img.getAttribute('src'), cur.spine[i].url).href;
        await im.decode().catch(() => {});
        if (im.naturalWidth) size = { w: im.naturalWidth, h: im.naturalHeight };
      } else if (svg) {
        const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
        if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) size = { w: vb[2], h: vb[3] };
      }
    }
  } catch (e) { log('fxl: ' + e.message); }
  if (!size.w || !size.h) size = { w: 1200, h: 1700 };   // bilinmiyor: dikey bir sayfa varsay
  f.sizes[i] = size;
  return size;
}

// Bir sayfayı (ölçekli iframe) hazırlar; yüklenince çözülür. Betik çalışmaz (sandbox), bağlantı/seçim yok.
function fxlPage(i, size, scale) {
  const box = h('div', { class: 'fxl-page' });
  box.style.width = Math.round(size.w * scale) + 'px';
  box.style.height = Math.round(size.h * scale) + 'px';
  const fr = document.createElement('iframe');
  fr.setAttribute('sandbox', 'allow-same-origin');
  fr.setAttribute('scrolling', 'no');
  fr.tabIndex = -1;
  fr.title = `Sayfa ${i + 1}`;
  fr.style.width = size.w + 'px';
  fr.style.height = size.h + 'px';
  fr.style.transform = `scale(${scale})`;
  box.append(fr);
  const ready = new Promise(res => {
    const t = setTimeout(res, 4000);
    fr.onload = () => {
      try {
        const d = fr.contentDocument;
        const st = d.createElementNS(XHTML, 'style');
        st.textContent = 'html,body{overflow:hidden!important;margin:0!important}';
        (d.head || d.documentElement).appendChild(st);
        Promise.all([...d.images].map(im => im.decode().catch(() => {}))).then(() => { clearTimeout(t); res(); });
      } catch (e) { clearTimeout(t); res(); }
    };
  });
  fr.src = cur.spine[i].url;
  return { box, ready };
}

async function showFXL(p, quiet) {
  const pd = cur.pdf, f = pd.fxl, book = cur;
  p = clamp(p, 0, pd.count - 1);
  const sp = fxlSpread(p);
  pd.page = sp.pages[0];
  const tok = ++pd.tok;
  const sizes = await Promise.all(sp.pages.map(fxlSize));
  if (cur !== book || tok !== pd.tok) return;
  const W = pdfEl.clientWidth, H = pdfEl.clientHeight, k = sp.pages.length;
  // Açılışta iki sayfa aynı yükseklikte, birbirine bitişik; tek sayfa ekrana sığar.
  const hMax = Math.max(...sizes.map(s => s.h));
  const pages = sp.pages.map((n, j) => {
    const s = sizes[j], fit = Math.min((W / (sp.two ? 2 : 1)) / s.w, H / (k > 1 ? hMax : s.h));
    return fxlPage(n, s, fit * pd.zoom);
  });
  // Yeni sayfalar görünmez bir katmanda yüklenir; hazır olunca eskilerin yerine geçer (çevirme boş sayfa göstermesin).
  const stage = h('div', { class: 'fxl-stage' }, ...pages.map(x => x.box));
  stage.classList.add('loading');
  pdfEl.append(stage);
  await Promise.all(pages.map(x => x.ready));
  if (cur !== book || tok !== pd.tok) { stage.remove(); return; }
  stage.classList.remove('loading');
  pdfEl.classList.toggle('two', sp.two);
  pdfEl.classList.toggle('rtl', f.rtl);
  pdfEl.classList.toggle('zoomed', pd.zoom > 1);
  reader.classList.toggle('spread', sp.two && sp.pages.length === 2);
  pdfEl.replaceChildren(stage);
  pdfEl.scrollTop = 0;
  if (!quiet) doFlash();
  updateStatus();
  savePos();
  if (cur.speaking) speakPage();
  emit('page');
}

// Sabit sayfa kitabında metin (sesli okuma) ve arama: sayfaların XHTML'inden.
async function fxlText(pages) {
  const out = [];
  for (const n of pages) {
    try { out.push(new DOMParser().parseFromString(await xhrText(cur.spine[n].url), 'text/html').body.textContent); } catch (e) { /* yok say */ }
  }
  return out.join(' ');
}
async function fxlSearch(q) {
  const tr = searchTR(), ql = fold(q, tr), res = [];
  for (let i = 0; i < cur.spine.length && res.length < 300; i++) {
    const t = (await fxlText([i])).replace(/\s+/g, ' ').trim(), tl = fold(t, tr);
    if (tl.length !== t.length) continue;
    for (let at = tl.indexOf(ql); at >= 0 && res.length < 300; at = tl.indexOf(ql, at + ql.length)) {
      res.push({ page: i, hit: t.slice(at, at + q.length), text: t.slice(Math.max(0, at - 40), at + q.length + 60) });
    }
  }
  return res;
}
const fxlRTL = () => !!(cur && cur.pdf && cur.pdf.fxl && cur.pdf.fxl.rtl);

// ---------- Paneller ----------

const panelOpen = () => !!document.querySelector('.panel.open');
function closePanels() {
  for (const p of document.querySelectorAll('.panel.open')) p.classList.remove('open');
}
function togglePanel(id) {
  const el = $(id), open = !el.classList.contains('open');
  closePanels();
  if (open) {
    el.classList.add('open');
    if (panelRenderers[id]) panelRenderers[id](el); else if (id === '#toc') renderTOC(); else if (id === '#search') renderSearch(); else renderPrefs();
    reader.classList.add('bar');
  }
}

// Eklentiler için: yeni bir yan panel ve (istenirse) üst çubuk düğmesi ekler.
function registerPanel({ id, side = 'left', icon, title, render }) {
  const el = h('aside', { id, class: 'panel ' + side });
  reader.insertBefore(el, $('#status'));
  panelRenderers['#' + id] = render;
  if (icon) addToolButton({ id: 'btn-' + id, icon, title, onclick: () => togglePanel('#' + id) });
  return el;
}
function addToolButton({ id, icon, title, onclick }) {
  const b = h('button', { id, title });
  b.innerHTML = icon;
  b.addEventListener('click', onclick);
  $('#bar .tools').insertBefore(b, $('#bar .sep'));
  return b;
}

function gotoHighlight(x) {
  cur.moved = true;
  if (x.idx === cur.idx) { const r = hlRange(x); if (r) showRect(r.getBoundingClientRect()); else gotoPage(0); }
  else showChapter(x.idx, { hl: x });
}

function renderTOC() {
  const el = $('#toc');
  el.replaceChildren();
  const marks = cur.entry.marks || [];
  if (marks.length) {
    el.append(h('h2', {}, 'Ayraçlar'));
    marks.forEach((m, i) => {
      const del = h('button', { class: 'mark-del', title: 'Kaldır' }, '×');
      del.addEventListener('click', ev => {
        ev.stopPropagation();
        marks.splice(i, 1);
        api('update', { id: cur.entry.id, fields: { marks } });
        updateStatus();
        renderTOC();
      });
      el.append(h('div', { class: 'hit', onclick: () => {
        closePanels();
        reader.classList.remove('bar');
        if (cur.pdf) return showPDF(m.page);
        cur.moved = true;
        if (m.idx === cur.idx) gotoFrac(m.frac); else showChapter(m.idx, { frac: m.frac });
      } }, del, h('small', {}, `${m.label} · %${Math.round((m.pct || 0) * 100)}`), m.text ? m.text + '…' : ''));
    });
    el.append(h('div', { style: 'height:22px' }));
  }
  const hl = cur.entry.hl || [];
  if (hl.length) {
    el.append(h('h2', {}, 'Altı çizilenler'));
    hl.forEach((x, i) => {
      const del = h('button', { class: 'mark-del', title: 'Kaldır' }, '×');
      del.addEventListener('click', ev => {
        ev.stopPropagation();
        hl.splice(i, 1);
        api('update', { id: cur.entry.id, fields: { hl } });
        applyHighlights();
        renderTOC();
      });
      el.append(h('div', { class: 'hit', onclick: () => {
        closePanels();
        reader.classList.remove('bar');
        gotoHighlight(x);
      } }, del, h('small', {}, `${x.label || ''} · %${Math.round((x.pct || 0) * 100)}`), '“' + x.text + '”'));
    });
    el.append(h('div', { style: 'height:22px' }));
  }
  el.append(h('h2', {}, 'İçindekiler'));
  if (!cur.toc.length) { el.append(h('p', { class: 'hint' }, 'Bu kitapta içindekiler tablosu yok.')); return; }
  const label = cur.pdf ? null : currentLabel();
  let marked = false;
  for (const t of cur.toc) {
    const dead = !cur.pdf && t.idx < 0;
    const isCur = !marked && label && t.label === label && t.idx === cur.idx;
    if (isCur) marked = true;
    el.append(h('div', {
      class: 'toc-item' + (dead ? ' dead' : '') + (isCur ? ' cur' : ''),
      style: `padding-left:${6 + t.level * 16}px`,
      onclick: () => {
        if (dead) return;
        closePanels();
        reader.classList.remove('bar');
        if (cur.pdf) showPDF(t.pdfPage); else goTo(t.idx, t.frag, true);
      },
    }, t.label));
  }
  const c = el.querySelector('.cur');
  if (c) c.scrollIntoView({ block: 'center' });
}

function renderPrefs() {
  const el = $('#prefs');
  const kb = s => h('b', {}, keyText(s));   // kısayol (Windows'ta Ctrl+…)
  const vl = speechLang();
  if (!voiceCache[vl]) {
    voiceCache[vl] = [];
    api('voices', { lang: vl }).then(v => { voiceCache[vl] = v; if (el.classList.contains('open')) renderPrefs(); });
  }
  const row = (label, ...ctl) => h('div', { class: 'row' }, h('label', {}, label), h('div', { class: 'ctl' }, ctl));
  const btn = (text, on, fn) => h('button', { class: on ? 'on' : '', onclick: fn }, text);
  const stepper = (key, step, lo, hi, fmt) => [
    btn('−', false, () => setS({ [key]: clamp(+(S[key] - step).toFixed(2), lo, hi) })),
    h('span', { class: 'val' }, fmt ? fmt(S[key]) : S[key]),
    btn('+', false, () => setS({ [key]: clamp(+(S[key] + step).toFixed(2), lo, hi) })),
  ];
  const toggle = (key, text) => btn(text, S[key], () => setS({ [key]: !S[key] }));
  const w = effectiveWarmth();
  el.replaceChildren(
    h('h2', {}, 'Göz konforu'),
    row('Ekran', btn('Açık kâğıt', !S.dark, () => setS({ dark: false })), btn('Koyu', S.dark, () => setS({ dark: true }))),
    row(S.dark ? 'Yazı parlaklığı' : 'Kâğıt parlaklığı', stepper('light', 1, 1, 5)),
    row('Sıcak ışık (0 = nötr gri; artınca sararır, mavi ışık azalır)', stepper('warmth', 1, 0, 5),
      toggle('autoWarm', 'Akşam otomatik')),
    S.autoWarm && w !== S.warmth ? h('p', { class: 'hint', style: 'margin-top:-8px;border:0;padding:0' }, `Şu an akşam ayarı etkin: sıcaklık ${w}.`) : '',
    row('Yazı kalınlığı', stepper('weight', 1, 0, 4)),
    row('Sayfa çevirme', btn('Kâğıt gibi', S.turn === 'paper', () => setS({ turn: 'paper' })), btn('Anında', S.turn === 'none', () => setS({ turn: 'none' })),
      btn('E-ink yanıp sönmesi', S.turn === 'flash', () => setS({ turn: 'flash' }))),
    row('Diğer', toggle('grain', 'Kâğıt dokusu')),
    h('h2', { style: 'margin-top:26px' }, 'Sesli okuma'),
    row('Okuma hızı', stepper('rate', 0.1, 0.6, 1.6, v => v.toFixed(1) + '×')),
    row('Ses', (voiceCache[speechLang()] || []).map((v, i) =>
      btn(v.name + (v.quality >= 2 ? ' ★' : ''), S.voice ? S.voice === v.id : i === 0, () => setS({ voice: v.id })))),
    h('h2', { style: 'margin-top:26px' }, 'Sayfa düzeni'),
    row('Okuma biçimi', btn('Sayfa sayfa', S.flow !== 'scroll', () => setS({ flow: 'paged' })), btn('Kaydırarak', S.flow === 'scroll', () => setS({ flow: 'scroll' }))),
    cur && cur.pdf ? h('p', { class: 'hint', style: 'margin-top:-8px;border:0;padding:0' }, cur.pdf.fxl
      ? 'Sabit sayfalı kitaplar (çizgi roman, resimli kitap) her zaman sayfa sayfa gösterilir; yazı ayarları bu kitaplara uygulanmaz. ⌘+ / ⌘− yakınlaştırır.'
      : 'PDF kitaplar her zaman sayfa sayfa gösterilir.') : '',
    ...(cur && cur.pdf && cur.pdf.fxl ? [row('Düzen', toggle('twoPage', 'İki sayfa (geniş pencerede)'))] : [
      row('Yazı boyutu', stepper('fontSize', 1, 12, 40)),
      row('Yazı tipi', Object.entries(FONTS).map(([k, v]) => btn(v[0], fontKey() === k, () => setS({ font: k })))),
      row('Satır aralığı', stepper('lineHeight', 0.05, 1.2, 2.2, v => v.toFixed(2))),
      row('Sütun genişliği', stepper('width', 2, 22, 50)),
      row('Düzen', toggle('twoPage', 'İki sayfa (geniş pencerede)'), toggle('justify', 'İki yana yasla'),
        btn('Türkçe heceleme', S.hyphen, () => { setS({ hyphen: !S.hyphen }); if (cur && !cur.pdf) showChapter(cur.idx, { frac: fracNow() }); }))]),
    h('div', { class: 'hint' },
      kb('→ / Boşluk'), ' sonraki sayfa · ', kb('←'), ' önceki', h('br'),
      kb('⌘+ / ⌘−'), ' yazı boyutu · ', kb('⌘T'), ' içindekiler', h('br'),
      kb('⌘F'), ' ara · ', kb('⌘B'), ' yer imi · ', kb('⌘U'), ' altını çiz · ', kb('⌘R'), ' sesli oku', h('br'),
      kb('⌘D'), ' koyu/açık · ', kb('⌘L'), ' kitaplık · ', kb('⌃⌘F'), ' tam ekran', h('br'),
      S.flow === 'scroll' && !(cur && cur.pdf)
        ? ['Kaydırarak okurken: tekerlek ya da ' + (IS_MAC ? 'izleme dörtgeniyle' : 'dokunmatik yüzeyle') + ' kaydır; ', kb('Boşluk / ↓'), ' bir ekran ilerletir, ', kb('⇧Boşluk / ↑'),
          ' geri alır; bölüm sonunda bir kez daha basmak sonraki bölümü açar. Sayfanın ortasına tıklamak menüyü açar.']
        : 'Sayfanın sağına/soluna tıklamak da sayfa çevirir; ortası menüyü açar.'));
  emit('prefs', el, { row, btn, stepper, toggle });
}

// ---------- Girdi ----------

function bigger() {
  if (cur && cur.pdf) { cur.pdf.zoom = clamp(+(cur.pdf.zoom + 0.25).toFixed(2), 1, 3); showPDF(cur.pdf.page, true); }
  else setS({ fontSize: clamp(S.fontSize + 1, 12, 40) });
}
function smaller() {
  if (cur && cur.pdf) { cur.pdf.zoom = clamp(+(cur.pdf.zoom - 0.25).toFixed(2), 1, 3); showPDF(cur.pdf.page, true); }
  else setS({ fontSize: clamp(S.fontSize - 1, 12, 40) });
}

// Çift sayfa: pencere darsa iki sayfa sığacak kadar genişlet.
function toggleTwo() {
  const on = !S.twoPage;
  setS({ twoPage: on });
  if (on && cur && innerWidth < 1000 && !cur.scroll) api('widen');
}

function doCmd(name) {
  if (emit('cmd', name)) return;
  if (name === 'library') return showLibrary();
  if (name === 'dark') return setS({ dark: !S.dark });
  if (name === 'flash') return setS({ turn: S.turn === 'paper' ? 'none' : 'paper' });
  if (name === 'two') return toggleTwo();
  if (!cur) return;
  if (name === 'toc') togglePanel('#toc');
  else if (name === 'search') togglePanel('#search');
  else if (name === 'mark') toggleMark();
  else if (name === 'highlight') addHighlight();
  else if (name === 'speak') toggleSpeak();
  else if (name === 'prefs') togglePanel('#prefs');
  else if (name === 'bigger') bigger();
  else if (name === 'smaller') smaller();
  else if (name === 'nextCh') chapterStep(1);
  else if (name === 'prevCh') chapterStep(-1);
}

function onKey(e) {
  if (emit('key', e)) { e.preventDefault(); return; }
  if (!cur) return;
  // Yazı alanında (arama, not, API anahtarı…) basılan tuşlar sayfa çevirmesin.
  const t = e.target, tn = t && t.tagName ? t.tagName.toLowerCase() : '';
  if (tn === 'input' || tn === 'textarea' || tn === 'select' || (t && t.isContentEditable)) return;
  // Windows'ta AltGr = Ctrl+Alt (Türkçe Q'da @ € ₺ { } …): karakter yazımıdır, kısayol değil.
  if (e.ctrlKey && e.altKey && !IS_MAC) return;
  if (e.getModifierState && e.getModifierState('AltGraph')) return;
  const k = e.key;
  if (e.metaKey || e.ctrlKey) {
    if (k === '=' || k === '+') { bigger(); e.preventDefault(); }
    else if (k === '-') { smaller(); e.preventDefault(); }
    return;
  }
  if (e.altKey) return;
  const zoomed = cur.pdf && cur.pdf.zoom > 1;
  let used = true;
  const rtl = fxlRTL(), fwdKey = rtl ? 'ArrowLeft' : 'ArrowRight', backKey = rtl ? 'ArrowRight' : 'ArrowLeft';   // manga: ← ileri
  if (k === fwdKey || k === 'PageDown' || (k === ' ' && !e.shiftKey) || (k === 'ArrowDown' && !zoomed)) next();
  else if (k === backKey || k === 'PageUp' || (k === ' ' && e.shiftKey) || (k === 'ArrowUp' && !zoomed)) prev();
  else if (k === 'Home') { if (cur.pdf) showPDF(0); else gotoPage(0); }
  else if (k === 'End') { if (cur.pdf) showPDF(cur.pdf.count - 1); else gotoPage(cur.pages - 1); }
  else if (k === 'Escape') {
    if (panelOpen()) closePanels();
    else if (reader.classList.contains('bar')) reader.classList.remove('bar');
    else showLibrary();
  } else used = false;
  if (used) e.preventDefault();
}

function pageClick(x, width) {
  if (panelOpen()) { closePanels(); reader.classList.remove('bar'); return; }
  const r = x / width;
  if (cur && cur.scroll) { if (r >= 0.3 && r <= 0.7) reader.classList.toggle('bar'); return; }   // kaydırma modunda kenarlar sayfa çevirmez
  const rtl = fxlRTL();   // sağdan sola kitapta sol kenar ileri çevirir
  if (r < 0.3) { if (rtl) next(); else prev(); }
  else if (r > 0.7) { if (rtl) prev(); else next(); }
  else reader.classList.toggle('bar');
}

function onFrameClick(e) {
  if (!cur) return;
  if (emit('frameclick', e)) return;
  // Yalnızca hedefi olan bağlantılar: HTML olarak sunulan bölümlerde <a id="x"/> bütün metni sarabilir; tıklama sayfa çevirmeli.
  const a = e.target.closest ? e.target.closest('a[href], a[*|href]') : null;
  const raw = a && (a.getAttribute('href') || a.getAttributeNS('http://www.w3.org/1999/xlink', 'href'));
  if (raw) {
    e.preventDefault();
    let url;
    try { url = new URL(raw, frame.contentDocument.baseURI).href; } catch (err) { return; }
    if (url.startsWith(BASE)) {
      const [path, frag] = url.split('#');
      const idx = cur.spineMap.get(pathKey(path));
      if (idx != null) goTo(idx, frag ? decodeURIComponent(frag) : null, true);
    } else {
      api('external', { url });
    }
    return;
  }
  if (cur.scroll && cur.idx < cur.spine.length - 1 && !panelOpen()) {   // bölüm sonundaki "Sonraki bölüm →" kutusu
    const bottom = frame.contentDocument.body.getBoundingClientRect().bottom - cur.padB;
    if (e.clientY <= bottom && e.clientY >= bottom - NEXT_H && Math.abs(e.clientX - cur.vw / 2) <= NEXT_W / 2) { cur.moved = true; showChapter(cur.idx + 1, {}); return; }
  }
  clearTimeout(clickT);
  if (e.detail <= 1) lastTextClick = null;   // yeni tek tık: önceki tıklamanın menü değişikliği artık geri alınmaz
  if (e.detail > 1) return;   // çift tıklama: kelime seçilir (anlamı çıkar), sayfa çevrilmez, menü açılmaz
  if (String(frame.contentWindow.getSelection()).trim()) return;
  textClick(e.clientX);
}

// Kitap metninde tıklama: sayfayı yalnızca kenar boşlukları çevirir; yazının üstüne tek tık üst menüyü açar/kapatır.
// Menü kısa bir gecikmeyle açılır ki çift tıklama (kelime anlamı) onu tetiklemesin.
let clickT = 0;
function edgeW() {
  const w = (cur && cur.vw) || frame.clientWidth;
  return Math.round(Math.max(28, Math.min(((cur && cur.padH) || 40) - 6, w * 0.2)));
}
function textClick(x) {
  lastTextClick = null;
  if (panelOpen()) { closePanels(); reader.classList.remove('bar'); return; }
  const w = (cur && cur.vw) || frame.clientWidth, ew = edgeW();
  if (cur && !cur.scroll && !cur.pdf) {
    if (x < ew) return prev();
    if (x > w - ew) return next();
  }
  clearTimeout(clickT);
  const t = { at: Date.now() };
  clickT = setTimeout(() => { reader.classList.toggle('bar'); t.fired = true; }, 260);
  lastTextClick = t;
}
// Çift tıklamada bekleyen menü açma/kapama iptal edilir. İnsan çift tıklaması 260 ms'den yavaş olabilir
// (Windows'ta sistem sınırı varsayılan 500 ms): ilk tık menüyü çoktan değiştirdiyse dblclick onu geri alır.
let lastTextClick = null;
function cancelClick(undo) {
  clearTimeout(clickT);
  if (undo !== true) return;
  const t = lastTextClick;
  lastTextClick = null;
  if (t && t.fired && Date.now() - t.at < 1500) reader.classList.toggle('bar');
}
// Kenara gelince hafif bir ‹ › oku: sayfanın oradan çevrildiğini gösterir.
const edgeL = h('div', { class: 'edge-hint l' }, '‹'), edgeR = h('div', { class: 'edge-hint r' }, '›');
$('#stage').append(edgeL, edgeR);
function updateEdge(x) {
  const off = !cur || cur.scroll || cur.pdf || x == null;
  const ew = edgeW(), w = (cur && cur.vw) || frame.clientWidth;
  const l = !off && x < ew, r = !off && x > w - ew;
  edgeL.style.width = edgeR.style.width = ew + 'px';
  edgeL.classList.toggle('show', l); edgeR.classList.toggle('show', r);
  const d = frame.contentDocument;
  if (d && d.documentElement) d.documentElement.style.cursor = l || r ? 'pointer' : '';
  return l || r;
}

let wheelLast = 0;
function onWheel(e) {
  if (!cur) return;
  if (cur.pdf && cur.pdf.zoom > 1) return;
  if (cur.scroll) return;   // kaydırma modu: doğal kaydırma; bölüm sonunda kendiliğinden bölüm atlamaz
  e.preventDefault();
  const now = Date.now(), gap = now - wheelLast;
  wheelLast = now;
  const horiz = Math.abs(e.deltaX) > Math.abs(e.deltaY);
  const d = (horiz ? e.deltaX : e.deltaY) * (horiz && fxlRTL() ? -1 : 1);   // manga: yatay kaydırma ters yön
  if (gap < 160 || Math.abs(d) < 4) return;   // bir kaydırma hareketi = tek sayfa
  if (d > 0) next(); else prev();
}

let hoverBar = false;
function onHover(y) {
  const panel = panelOpen();
  if (y < 10 && !reader.classList.contains('bar')) { reader.classList.add('bar'); hoverBar = true; }
  else if (hoverBar && y > 130 && !panel) { reader.classList.remove('bar'); hoverBar = false; }
}

// ---------- Başlangıç ----------

const App = {
  native(msg) {
    if (msg.type === 'open') openBook(msg.book);
    else if (msg.type === 'added') { if (cur) toast(`${msg.count} kitap rafa eklendi`); else api('state').then(st => { books = st.books; renderLibrary(); }); }
    else if (msg.type === 'cmd') doCmd(msg.name);
    else if (msg.type === 'error') toast(msg.message);
    else if (msg.type === 'speakError') { toast(msg.message); if (cur && cur.speaking) { cur.speaking = false; $('#btn-speak').classList.remove('on'); } }   // Electron: ses yok
    else if (msg.type === 'spoken') { if (cur && cur.speaking) next(); }
    else emit('native', msg);
  },
  debug() {
    return JSON.stringify({
      view: cur ? 'reader' : 'library', books: books.length, colors,
      book: cur && { title: cur.entry.title, author: cur.entry.author, format: cur.entry.format, spine: cur.spine.length,
        toc: cur.toc.length, idx: cur.idx, page: cur.page, pages: cur.pages, scroll: !!cur.scroll, offset: cur.offset, pdf: cur.pdf, label: cur.pdf ? '' : currentLabel() },
      status: [$('#st-top').textContent, $('#st-right').textContent].filter(Boolean).join(' · '), errors,
    });
  },
  next, prev, goTo, setS, doCmd, pageClick, textClick, cancelClick, edgeW, updateEdge, toggleTwo, runSearch, pageText, hyphenateTR, addHighlight,
  // --- eklenti API'si (FEATURES.md) ---
  pageParas,
  on, emit, api, h, $, kv, toast, keyText, isMac: IS_MAC, log, clean, clamp, libFilters, registerPanel, addToolButton,
  togglePanel, closePanels, panelOpen, openBook, showLibrary, renderLibrary, relayout, showChapter, gotoPage, showPDF,
  hlRange, applyHighlights, gotoHighlight, progress, currentLabel, speechLang, coverEl, bookURL,
  xhrText,
  rectPage, showRect, scrollToY, fracNow, gotoFrac,   // kaydırma modunu da bilen konum yardımcıları
  BASE, DEFAULTS, frame, reader,
  frameOf: doc => { try { return (doc && doc.defaultView && doc.defaultView.frameElement) || frame; } catch (e) { return frame; } },   // belgenin iframe'i (PDF metin katmanı ya da bölüm)
  get S() { return S; }, get cur() { return cur; }, get colors() { return colors; },
  get books() { return books; }, set books(v) { books = v; },
};
window.App = App;

document.addEventListener('keydown', onKey);
if (!IS_MAC) for (const el of document.querySelectorAll('[title]')) el.title = keyText(el.title);   // index.html ipuçları
document.addEventListener('mousemove', e => { if (cur) onHover(e.clientY); });
pdfEl.addEventListener('click', e => pageClick(e.clientX, pdfEl.clientWidth));
pdfEl.addEventListener('wheel', onWheel, { passive: false });
// Dokunmatik ekranda sabit sayfa kitabı: yatay kaydırma sayfa çevirir (sağdan sola kitapta ters yön).
let swipe = null;
pdfEl.addEventListener('pointerdown', e => { swipe = cur && cur.pdf && cur.pdf.fxl && e.pointerType === 'touch' && cur.pdf.zoom === 1 ? { x: e.clientX, y: e.clientY } : null; });
pdfEl.addEventListener('pointerup', e => {
  if (!swipe) return;
  const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
  swipe = null;
  if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
  pdfEl.addEventListener('click', ev => { ev.stopImmediatePropagation(); }, { capture: true, once: true });   // kaydırma tıklama sayılmasın
  if ((dx < 0) !== fxlRTL()) next(); else prev();
});
$('#btn-open').addEventListener('click', () => api('pick'));
$('#btn-lib').addEventListener('click', showLibrary);
$('#btn-toc').addEventListener('click', () => togglePanel('#toc'));
$('#btn-search').addEventListener('click', () => togglePanel('#search'));
$('#btn-two').addEventListener('click', toggleTwo);
$('#btn-dark').addEventListener('click', () => setS({ dark: !S.dark }));
$('#btn-dark-lib').addEventListener('click', () => setS({ dark: !S.dark }));
$('#btn-mark').addEventListener('click', toggleMark);
$('#ribbon').addEventListener('click', toggleMark);
$('#hl-btn').addEventListener('mousedown', e => e.preventDefault());
$('#hl-btn').addEventListener('click', addHighlight);
$('#btn-speak').addEventListener('click', toggleSpeak);
$('#btn-prefs').addEventListener('click', () => togglePanel('#prefs'));
$('#st-back').addEventListener('click', goBack);
for (const sel of ['#bar', '#lib-head']) {
  $(sel).addEventListener('mousedown', e => { if (!e.target.closest('button')) api('drag'); });
}
let resizeT;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(relayout, 120); });
// Akşam sıcak ışığı saat ilerledikçe kendiliğinden devreye girsin.
setInterval(() => { if (S.autoWarm && computeColors().paper !== colors.paper) { applyTheme(); relayout(); } }, 60000);

(async () => {
  const st = await api('state');
  S = { ...DEFAULTS, ...st.settings };
  books = st.books;
  applyTheme();
  renderLibrary();
  const resume = st.pending;   // açılışta her zaman kitap rafı; dosyayla açıldıysa doğrudan kitap
  if (resume) openBook(resume);
})();
