package app.murekkep;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.util.Xml;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONArray;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Mürekkep — Android ana etkinliği. main.swift / windows/main.js'in karşılığı:
 * pencere (WebView), dosya sunucusu (ink:// yerine https://ink.local/), JS köprüsü (komutlar).
 * Komutlar tek bir arka iş parçacığında sırayla çalışır (Swift'te ana iş parçacığı; Store kilitsizdir).
 */
public class MainActivity extends Activity {
    static final String TAG = "Murekkep";
    static final String HOST = "ink.local";
    static final String ORIGIN = "https://" + HOST + "/";
    private static final int REQ_PICK = 1;
    private static final String BOOK_CSP = "default-src https://ink.local data: blob: 'unsafe-inline'; script-src 'none'; object-src 'none'";

    private WebView web;
    private FrameLayout root;
    private Store store;
    private Importer importer;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    // 'state' komutu ilk geldiğinde sayfa hazır sayılır; o ana kadar gelen dosyalar burada bekler.
    private boolean ready = false;
    private final List<Uri> pending = new ArrayList<>();

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = new Store(getFilesDir());
        importer = new Importer(store, getContentResolver(), getCacheDir());

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#e4e2da"));
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#e4e2da"));
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        edgeToEdge();

        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        WebSettings ws = web.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(false);
        ws.setTextZoom(100);              // sistem yazı boyutu düzeni bozmasın; boyutu okuyucu ayarı belirler
        ws.setSupportZoom(false);
        ws.setMediaPlaybackRequiresUserGesture(false);

        web.addJavascriptInterface(new Bridge(), "InkHost");
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage m) {
                Log.i(TAG, "console: " + m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!HOST.equals(u.getHost())) return null;
                try { return serve(u); } catch (Exception e) {
                    Log.e(TAG, "serve " + u, e);
                    return respond(500, null, "text/plain", false);
                }
            }

            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (HOST.equals(u.getHost())) return false;
                if (req.isForMainFrame()) openExternal(u.toString());
                return true;
            }
        });

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }

        takeIntent(getIntent());
        web.loadUrl(ORIGIN + "index.html");
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        takeIntent(intent);
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { back(); }   // API < 33

    /** Geri: açık paneli kapat → kitaptan rafa dön → uygulamayı arka plana al. */
    private void back() {
        String js = "(function(){var A=window.App;if(!A)return 0;" +
                "if(A.panelOpen&&A.panelOpen()){A.closePanels();return 1}" +
                "if(A.cur){A.showLibrary();return 1}return 0})()";
        web.evaluateJavascript(js, r -> { if (!"1".equals(r)) moveTaskToBack(true); });
    }

    @Override protected void onDestroy() {
        worker.shutdown();
        web.destroy();
        super.onDestroy();
    }

    // ---------- Kenardan kenara + sistem çubukları ----------

    @SuppressWarnings("deprecation")
    private void edgeToEdge() {
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        else root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        if (Build.VERSION.SDK_INT < 35) {
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
        }
        // Sistem çubukları ve çentik kadar iç boşluk: arka plan (kâğıt rengi) çubukların altına uzanır, metin uzanmaz.
        root.setOnApplyWindowInsetsListener((v, in) -> {
            int l, t, r, b;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                l = i.left; t = i.top; r = i.right; b = i.bottom;
            } else {
                l = in.getSystemWindowInsetLeft(); t = in.getSystemWindowInsetTop();
                r = in.getSystemWindowInsetRight(); b = in.getSystemWindowInsetBottom();
            }
            v.setPadding(l, t, r, b);
            return in;
        });
        setBarsLight(true);
    }

    @SuppressWarnings("deprecation")
    private void setBarsLight(boolean light) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c == null) return;
            int m = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            c.setSystemBarsAppearance(light ? m : 0, m);
        } else {
            int f = root.getSystemUiVisibility();
            int m = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            root.setSystemUiVisibility(light ? f | m : f & ~m);
        }
    }

    // ---------- Dosya sunucusu (Swift: InkScheme, Electron: handleInk) ----------

    private static final Map<String, String> MIMES = new HashMap<>();
    static {
        String[] m = {
                "xhtml", "application/xhtml+xml", "xht", "application/xhtml+xml", "html", "text/html", "htm", "text/html",
                "css", "text/css", "js", "text/javascript", "mjs", "text/javascript", "json", "application/json",
                "svg", "image/svg+xml", "ncx", "application/xml", "opf", "application/xml", "xml", "application/xml",
                "png", "image/png", "jpg", "image/jpeg", "jpeg", "image/jpeg", "gif", "image/gif", "webp", "image/webp",
                "bmp", "image/bmp", "avif", "image/avif", "ico", "image/x-icon",
                "ttf", "font/ttf", "otf", "font/otf", "woff", "font/woff", "woff2", "font/woff2",
                "txt", "text/plain", "md", "text/markdown", "smil", "application/smil+xml",
                "mp3", "audio/mpeg", "m4a", "audio/mp4", "wav", "audio/wav", "ogg", "audio/ogg", "mp4", "video/mp4", "webm", "video/webm",
        };
        for (int i = 0; i < m.length; i += 2) MIMES.put(m[i], m[i + 1]);
    }

    private static WebResourceResponse respond(int status, byte[] data, String mime, boolean book) {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        h.put("Access-Control-Allow-Origin", ORIGIN.substring(0, ORIGIN.length() - 1));
        if (book) h.put("Content-Security-Policy", BOOK_CSP);   // kitap içeriği: betik ve dış ağ kapalı
        String reason = status == 200 ? "OK" : status == 404 ? "Not Found" : "Error";
        String type = mime, enc = null;
        int semi = mime.indexOf(';');
        if (semi > 0) { type = mime.substring(0, semi).trim(); enc = "utf-8"; }
        InputStream in = new ByteArrayInputStream(data == null ? new byte[0] : data);
        return new WebResourceResponse(type, enc, status, reason, h, in);
    }

    private WebResourceResponse serve(Uri u) throws IOException {
        List<String> comps = new ArrayList<>(u.getPathSegments());   // çözülmüş (%xx açılmış) bileşenler
        for (String c : comps) if (c.indexOf('\0') >= 0) return respond(404, null, "text/plain", false);

        if (!comps.isEmpty() && comps.get(0).equals("pdf")) return respond(404, null, "image/png", false);   // sonraki aşama

        if (comps.size() >= 3 && comps.get(0).equals("book") && Store.isValidId(comps.get(1))) {
            File base = new File(new File(store.booksDir, comps.get(1)), "content");
            File f = resolveInside(base, comps.subList(2, comps.size()));
            if (f == null) return respond(404, null, "text/plain", true);
            byte[] data = Files.readAllBytes(f.toPath());
            String ext = Importer.extOf(f.getName());
            String mime = MIMES.getOrDefault(ext, "application/octet-stream");
            // .html uzantılı ama iyi biçimli XHTML bölümler (Gutenberg EPUB2) XHTML olarak sunulur (Swift: looksXHTML).
            if ((ext.equals("html") || ext.equals("htm")) && looksXHTML(data)) mime = "application/xhtml+xml";
            return respond(200, data, mime, true);
        }

        // Arayüz dosyaları: APK assets (= ../../web + android-bridge.js).
        String path = comps.isEmpty() ? "index.html" : String.join("/", comps);
        if (path.contains("..")) return respond(404, null, "text/plain", false);
        byte[] data;
        try (InputStream in = getAssets().open(path)) { data = readAll(in); } catch (IOException e) {
            return respond(404, null, "text/plain", false);
        }
        if (path.equals("index.html")) {
            // Köprü app.js'ten önce yüklensin (Electron'da preload.js'in yaptığı iş); telefon stili ve dokunma
            // davranışı en sonda (app.css'i ve eklentileri ezebilsin, App hazır olsun).
            String html = new String(data, StandardCharsets.UTF_8);
            html = html.replaceFirst("<script ", "<script src=\"android-bridge.js\"></script>\n<script ");
            html = html.replace("</head>", "<link rel=\"stylesheet\" href=\"android.css\">\n</head>");
            html = html.replace("</body>", "<script src=\"android.js\"></script>\n</body>");
            data = html.getBytes(StandardCharsets.UTF_8);
        }
        String mime = MIMES.getOrDefault(Importer.extOf(path), "application/octet-stream");
        if (mime.startsWith("text/") || mime.equals("application/json")) mime += "; charset=utf-8";
        return respond(200, data, mime, false);
    }

    /** base içinde comps yolunu çözer; birebir bulunamazsa büyük/küçük harf ve Unicode biçiminden bağımsız (tek eşleşme) arar.
     *  Sembolik bağ / ".." ile kök dışına çıkan yollar null. */
    private static File resolveInside(File base, List<String> comps) throws IOException {
        String rootPath = base.getCanonicalPath() + File.separator;
        File dir = base;
        for (String c : comps) {
            if (c.equals(".") || c.equals("..") || c.isEmpty()) return null;
            File next = new File(dir, c);
            if (!next.exists()) {
                String[] names = dir.list();
                if (names == null) return null;
                String want = fold(c);
                File hit = null;
                for (String n : names) if (fold(n).equals(want)) { if (hit != null) return null; hit = new File(dir, n); }
                if (hit == null) return null;
                next = hit;
            }
            dir = next;
        }
        if (!dir.isFile() || !dir.getCanonicalPath().startsWith(rootPath)) return null;
        return dir;
    }

    private static String fold(String s) { return Normalizer.normalize(s, Normalizer.Form.NFC).toLowerCase(Locale.ROOT); }

    private static boolean looksXHTML(byte[] data) {
        String head = new String(data, 0, Math.min(1024, data.length), StandardCharsets.UTF_8);
        if (head.startsWith("﻿")) head = head.substring(1);
        if (!(head.startsWith("<?xml") || head.contains("xmlns=\"http://www.w3.org/1999/xhtml\""))) return false;
        // İyi biçimli değilse XML ayrıştırıcı sayfayı göstermez → HTML kalsın.
        try {
            XmlPullParser p = Xml.newPullParser();
            p.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, true);
            p.setInput(new StringReader(new String(data, StandardCharsets.UTF_8)));
            while (p.next() != XmlPullParser.END_DOCUMENT) { /* yalnızca doğrula */ }
            return true;
        } catch (Exception e) { return false; }
    }

    private static byte[] readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] b = new byte[1 << 16];
        int n;
        while ((n = in.read(b)) > 0) out.write(b, 0, n);
        return out.toByteArray();
    }

    // ---------- Yerel → JS ----------

    private void toJS(JSONObject msg) {
        String js = "window.__inkNative&&__inkNative(" + msg + ")";
        runOnUiThread(() -> web.evaluateJavascript(js, null));
    }

    private void toJSError(String message) {
        JSONObject o = new JSONObject();
        Importer.put(o, "type", "error");
        Importer.put(o, "message", message);
        toJS(o);
    }

    private static String encode(Object v) {
        if (v == null || v == JSONObject.NULL) return "null";
        if (v instanceof String) return JSONObject.quote((String) v);
        if (v instanceof Number && !(v instanceof Integer || v instanceof Long)) {
            double d = ((Number) v).doubleValue();
            if (Double.isNaN(d) || Double.isInfinite(d)) return "null";
        }
        return v.toString();   // JSONObject / JSONArray / Boolean / Number
    }

    // ---------- Kitap açma (Swift: openFiles / importFilesCounted) ----------

    private void takeIntent(Intent i) {
        if (i == null || !Intent.ACTION_VIEW.equals(i.getAction()) || i.getData() == null) return;
        List<Uri> l = new ArrayList<>();
        l.add(i.getData());
        worker.execute(() -> openUris(l));
    }

    /** Ekler ve sonuncuyu okuyucuda açar; birden çok dosyada "eklendi" bildirir. Yalnızca worker'da çağrılır. */
    private void openUris(List<Uri> uris) {
        if (!ready) { pending.addAll(uris); return; }
        JSONObject last = null;
        int n = 0;
        for (Uri u : uris) {
            try { last = importer.importUri(u); n++; } catch (Importer.ImportError e) { toJSError(e.getMessage()); }
        }
        if (last == null) return;
        JSONObject o = new JSONObject();
        if (n > 1) { Importer.put(o, "type", "added"); Importer.put(o, "count", n); }
        else { Importer.put(o, "type", "open"); Importer.put(o, "book", last); }
        toJS(o);
    }

    private void pick() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/epub+zip", "text/plain", "text/markdown", "application/octet-stream"});
        i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try { startActivityForResult(i, REQ_PICK); } catch (Exception e) { toJSError("Dosya seçici açılamadı."); }
    }

    @SuppressWarnings("deprecation")
    @Override protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != REQ_PICK || res != RESULT_OK || data == null) return;
        List<Uri> l = new ArrayList<>();
        ClipData clip = data.getClipData();
        if (clip != null) for (int k = 0; k < clip.getItemCount(); k++) l.add(clip.getItemAt(k).getUri());
        else if (data.getData() != null) l.add(data.getData());
        if (!l.isEmpty()) worker.execute(() -> openUris(l));
    }

    private void openExternal(String url) {
        Uri u = Uri.parse(url);
        String s = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        if (!s.equals("http") && !s.equals("https") && !s.equals("mailto")) return;
        runOnUiThread(() -> {
            try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception e) {
                toJSError(s.equals("mailto") ? "E-posta uygulaması açılamadı." : "Bağlantı tarayıcıda açılamadı.");
            }
        });
    }

    // ---------- JS → yerel: komutlar (windows/handlers/*.js) ----------

    private final class Bridge {
        @JavascriptInterface
        public void post(int no, String json) {
            worker.execute(() -> {
                String reply;
                try {
                    JSONObject msg = new JSONObject(json);
                    Object v = handle(msg.optString("cmd"), msg);
                    reply = "__inkReply(" + no + ",true," + encode(v) + ")";
                } catch (CommandError e) {
                    reply = "__inkReply(" + no + ",false," + JSONObject.quote(e.getMessage()) + ")";
                } catch (Exception e) {
                    Log.e(TAG, "api", e);
                    reply = "__inkReply(" + no + ",false," + JSONObject.quote(String.valueOf(e.getMessage())) + ")";
                }
                String js = reply;
                runOnUiThread(() -> web.evaluateJavascript(js, null));
            });
        }
    }

    private static final class CommandError extends Exception {
        CommandError(String m) { super(m); }
    }

    private Object handle(String cmd, JSONObject a) throws Exception {
        switch (cmd) {
            case "state": {   // sayfa hazır: ayarlar + kitaplar; bekleyen dosya varsa içe aktarılıp `pending` olarak döner
                ready = true;
                JSONObject r = new JSONObject();
                r.put("settings", store.settings);
                if (!pending.isEmpty()) {
                    List<Uri> l = new ArrayList<>(pending);
                    pending.clear();
                    JSONObject last = null;
                    for (Uri u : l) {
                        try { last = importer.importUri(u); } catch (Importer.ImportError e) { toJSError(e.getMessage()); }
                    }
                    if (last != null) r.put("pending", last);
                }
                r.put("books", store.sorted());
                return r;
            }
            case "pick":
                runOnUiThread(MainActivity.this::pick);
                return true;
            case "update": {
                int i = store.index(a.optString("id"));
                JSONObject f = a.optJSONObject("fields");
                if (i >= 0 && f != null) {
                    JSONObject b = store.books.get(i);
                    for (Iterator<String> it = f.keys(); it.hasNext(); ) {
                        String k = it.next();
                        if (!k.equals("id")) b.put(k, f.get(k));
                    }
                    store.save();
                }
                return true;
            }
            case "remove": {
                String id = a.optString("id");
                if (Store.isValidId(id)) {
                    int i = store.index(id);
                    if (i >= 0) {
                        store.books.remove(i);
                        Importer.deleteTree(new File(store.booksDir, id));
                        store.save();
                    }
                }
                return store.sorted();
            }
            case "settings": {
                JSONObject s = a.optJSONObject("settings");
                if (s != null) { store.settings = s; store.save(); }
                return true;
            }
            case "sizes": {   // {id, paths:[göreli yol]} → bayt boyutları (okunamayan için 1)
                JSONArray out = new JSONArray();
                JSONArray paths = a.optJSONArray("paths");
                String id = a.optString("id");
                if (Store.isValidId(id) && paths != null) {
                    File base = new File(new File(store.booksDir, id), "content");
                    for (int k = 0; k < paths.length(); k++) {
                        long n = 1;
                        String p = paths.optString(k, null);
                        if (p != null) {
                            List<String> comps = new ArrayList<>();
                            for (String c : p.split("/")) if (!c.isEmpty()) comps.add(c);
                            File f = resolveInside(base, comps);
                            if (f != null) n = f.length();
                        }
                        out.put(n);
                    }
                }
                return out;
            }
            case "external":
                openExternal(a.optString("url"));
                return true;
            case "theme": {   // {paper:"#rrggbb", dark} → arka plan ve sistem çubuklarının simge rengi
                String hex = a.optString("paper");
                boolean dark = a.optBoolean("dark");
                if (hex.matches("#[0-9a-fA-F]{6}")) {
                    int col = Color.parseColor(hex);
                    runOnUiThread(() -> {
                        root.setBackgroundColor(col);
                        web.setBackgroundColor(col);
                        setBarsLight(!dark);
                    });
                }
                return true;
            }
            case "keepAwake": {
                boolean on = a.optBoolean("on");
                runOnUiThread(() -> {
                    if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                });
                JSONObject r = new JSONObject();
                r.put("supported", true);
                r.put("held", on);
                return r;
            }
            case "kvGet": {
                Object v = store.kv.opt(a.optString("key"));
                return v == null ? JSONObject.NULL : v;
            }
            case "kvSet": {
                String k = a.optString("key", null);
                if (k != null) {
                    Object v = a.opt("value");
                    if (v == null || v == JSONObject.NULL) store.kv.remove(k); else store.kv.put(k, v);
                    store.save();
                }
                return true;
            }
            case "log":
                Log.i(TAG, "JS: " + a.optString("msg"));
                return true;
            // Masaüstü pencere komutları: telefonda karşılığı yok.
            case "widen": case "title": case "drag":
            // Kâğıt kıvrılma efekti (Mac'te Core Animation): şimdilik yer tutucu — sayfa yine çevrilir.
            case "flip": case "flipGo":
                return true;
            case "reextract":
                return false;
            default:
                throw new CommandError("unknown command");   // Swift: replyHandler(nil, "unknown command")
        }
    }
}
