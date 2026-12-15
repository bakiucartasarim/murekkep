package app.murekkep;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipInputStream;

/**
 * İçe aktarma — windows/handlers/import.js'in karşılığı. Dosya düzeni aynı:
 * books/&lt;id&gt;/content/ (EPUB içeriği ya da TXT/MD → cNNNN.html + book.json).
 * Kimlik: dosya içeriğinin SHA-256'sının ilk 8 baytı (16 küçük hex).
 * EPUB'u ayrıştırmak (OPF, içindekiler) arayüzün işi (web/app.js readOPF); burada yalnızca açılır.
 */
final class Importer {
    static final class ImportError extends Exception {
        ImportError(String m) { super(m); }
    }

    // ZIP bombası sınırları (açılmış toplam boyut, girdi sayısı).
    private static final long MAX_UNZIPPED = 1536L << 20;
    private static final int MAX_ENTRIES = 50000;

    private final Store store;
    private final ContentResolver resolver;
    private final File cacheDir;

    Importer(Store store, ContentResolver resolver, File cacheDir) {
        this.store = store;
        this.resolver = resolver;
        this.cacheDir = cacheDir;
    }

    /** content:// ya da file:// adresindeki kitabı rafa ekler; kayıt döner. */
    JSONObject importUri(Uri uri) throws ImportError {
        String name = displayName(uri);
        String ext = extOf(name);
        String format;
        switch (ext) {
            case "epub": format = "epub"; break;
            case "txt": case "text": format = "txt"; break;
            case "md": case "markdown": format = "md"; break;
            case "pdf": throw new ImportError("PDF desteği Android sürümüne henüz eklenmedi: " + name);
            default:
                throw new ImportError(ext.isEmpty() ? "Dosya türü anlaşılamadı: " + name
                        : "Bu dosya türü desteklenmiyor: ." + ext + " (şimdilik EPUB, TXT, MD açılır)");
        }

        // Önce önbelleğe kopyala: content:// akışı bir kez okunabilir, ZipFile ise rastgele erişim ister.
        File tmpDir = new File(cacheDir, "import");
        //noinspection ResultOfMethodCallIgnored
        tmpDir.mkdirs();
        File tmp = new File(tmpDir, "in-" + System.nanoTime());
        String id;
        try {
            id = copyAndHash(uri, tmp);
        } catch (IOException e) {
            tmp.delete();
            throw new ImportError("Dosya okunamadı: " + name);
        }

        try {
            double now = System.currentTimeMillis() / 1000.0;
            File dir = new File(store.booksDir, id);
            int i0 = store.index(id);
            if (i0 >= 0 && dir.isDirectory()) {   // zaten rafta: yalnızca "son açılma"
                put(store.books.get(i0), "opened", now);
                store.save();
                return store.books.get(i0);
            }

            deleteTree(dir);
            File content = new File(dir, "content");
            String title = null, author = null;
            try {
                if (!content.mkdirs()) throw new ImportError("Kitap klasörü oluşturulamadı.");
                if (format.equals("epub")) {
                    extractZip(tmp, content);
                    if (!new File(content, "META-INF/container.xml").isFile())
                        throw new ImportError("Geçerli bir EPUB değil (ya da DRM korumalı): " + name);
                } else {
                    String[] meta = convertText(Files.readAllBytes(tmp.toPath()), content, format.equals("md"));
                    title = meta[0];
                    author = meta[1];
                }
            } catch (ImportError e) {
                deleteTree(dir);
                throw e;
            } catch (Exception e) {
                deleteTree(dir);
                throw new ImportError("Açılamadı: " + name);
            }

            JSONObject entry = new JSONObject();
            put(entry, "id", id);
            put(entry, "format", format);
            put(entry, "title", title != null ? title : stripExt(name));
            put(entry, "author", author != null ? author : "");
            put(entry, "path", uri.toString());
            put(entry, "added", now);
            put(entry, "opened", now);
            put(entry, "progress", 0);
            int i = store.index(id);
            if (i >= 0) store.books.set(i, entry); else store.books.add(entry);
            store.save();
            return entry;
        } finally {
            tmp.delete();
        }
    }

    // ---------- Yardımcılar ----------

    private String displayName(Uri uri) {
        String n = null;
        if ("content".equals(uri.getScheme())) {
            try (Cursor c = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) n = c.getString(0);
            } catch (Exception ignored) {}
        }
        if (n == null) n = uri.getLastPathSegment();
        return n == null ? "kitap" : n;
    }

    static String extOf(String name) {
        int d = name.lastIndexOf('.');
        return d < 0 ? "" : name.substring(d + 1).toLowerCase(Locale.ROOT);
    }

    private static String stripExt(String name) {
        int d = name.lastIndexOf('.');
        return d > 0 ? name.substring(0, d) : name;
    }

    private String copyAndHash(Uri uri, File dest) throws IOException {
        MessageDigest md;
        try { md = MessageDigest.getInstance("SHA-256"); } catch (Exception e) { throw new IOException(e); }
        try (InputStream in = resolver.openInputStream(uri); OutputStream out = new FileOutputStream(dest)) {
            if (in == null) throw new IOException("akış yok");
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) {
                md.update(buf, 0, n);
                out.write(buf, 0, n);
            }
        }
        byte[] h = md.digest();
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 8; i++) sb.append(String.format(Locale.ROOT, "%02x", h[i] & 0xff));
        return sb.toString();
    }

    static void put(JSONObject o, String k, Object v) {
        try { o.put(k, v); } catch (Exception ignored) {}
    }

    static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] l = f.listFiles();
        if (l != null) for (File c : l) deleteTree(c);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    // ---------- ZIP açma ----------
    // "..", "." ve baştaki "/" atılır; ters bölü ayırıcı sayılır; __MACOSX/ ve AppleDouble "._" atlanır;
    // hedef her zaman content/ içinde kalır (zip-slip). Önce merkez dizini (ZipFile), olmazsa akış (ZipInputStream).

    private static File target(File root, String rawName) throws IOException {
        String name = rawName.replace('\\', '/');
        List<String> comps = new ArrayList<>();
        for (String c : name.split("/")) {
            if (c.isEmpty() || c.equals(".") || c.equals("..")) continue;
            comps.add(c);
        }
        if (comps.isEmpty() || comps.get(0).equals("__MACOSX") || comps.get(comps.size() - 1).startsWith("._")) return null;
        File t = new File(root, String.join("/", comps));
        String r = root.getCanonicalPath() + File.separator;
        return t.getCanonicalPath().startsWith(r) ? t : null;
    }

    private static void extractZip(File zip, File dest) throws IOException, ImportError {
        try (ZipFile zf = new ZipFile(zip)) {
            long total = 0;
            int count = 0;
            Enumeration<? extends ZipEntry> en = zf.entries();
            while (en.hasMoreElements()) {
                ZipEntry e = en.nextElement();
                if (++count > MAX_ENTRIES) throw new ImportError("EPUB çok fazla dosya içeriyor.");
                File t = target(dest, e.getName());
                if (t == null) continue;
                if (e.isDirectory()) { t.mkdirs(); continue; }
                t.getParentFile().mkdirs();
                try (InputStream in = zf.getInputStream(e)) { total = write(in, t, total); }
            }
            return;
        } catch (ImportError e) {
            throw e;
        } catch (Exception e) {
            // Merkez dizini bozuk / yarım inmiş dosya: yerel başlıklardan dene.
        }
        try (ZipInputStream zin = new ZipInputStream(new FileInputStream(zip))) {
            long total = 0;
            int count = 0;
            ZipEntry e;
            while ((e = zin.getNextEntry()) != null) {
                if (++count > MAX_ENTRIES) throw new ImportError("EPUB çok fazla dosya içeriyor.");
                File t = target(dest, e.getName());
                if (t == null) continue;
                if (e.isDirectory()) { t.mkdirs(); continue; }
                t.getParentFile().mkdirs();
                total = write(zin, t, total);
            }
        }
    }

    private static long write(InputStream in, File t, long total) throws IOException, ImportError {
        byte[] buf = new byte[1 << 16];
        try (OutputStream out = new FileOutputStream(t)) {
            int n;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > MAX_UNZIPPED) throw new ImportError("EPUB açıldığında çok büyük (ZIP bombası olabilir).");
                out.write(buf, 0, n);
            }
        }
        return total;
    }

    // ---------- Metin çözme (Swift: decodeText) ----------
    // Sıra: UTF-8 (BOM atılır) → BOM'lu UTF-16 → Windows-1254 → kayıplı UTF-8.

    private static String strict(byte[] b, Charset cs) {
        CharsetDecoder d = cs.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT);
        try {
            CharBuffer c = d.decode(ByteBuffer.wrap(b));
            return c.toString();
        } catch (CharacterCodingException e) { return null; }
    }

    static String decodeText(byte[] b) {
        String s = strict(b, StandardCharsets.UTF_8);
        if (s != null) return s.startsWith("﻿") ? s.substring(1) : s;
        boolean le = b.length >= 2 && (b[0] & 0xff) == 0xff && (b[1] & 0xff) == 0xfe;
        boolean be = b.length >= 2 && (b[0] & 0xff) == 0xfe && (b[1] & 0xff) == 0xff;
        if (le || be) {
            s = strict(Arrays.copyOfRange(b, 2, b.length & ~1), le ? StandardCharsets.UTF_16LE : StandardCharsets.UTF_16BE);
            if (s != null) return s;
        }
        try {
            s = strict(b, Charset.forName("windows-1254"));
            if (s != null) return s;
        } catch (Exception ignored) {}
        return new String(b, StandardCharsets.UTF_8);
    }

    // ---------- TXT / MD → HTML bölümleri (Swift: convertText) ----------

    private static final Pattern CHAPTER = Pattern.compile(
            "^(chapter|book|part|bölüm|kısım|kitap)[\\t\\n\\x0B\\f\\r\\x85\\p{Z}]+" +
            "([ivxlcdm]+|\\p{Nd}{1,4}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last)" +
            "[.:]?\\]?$", Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    private static final Pattern ITALIC = Pattern.compile("(?<![\\p{L}\\p{N}_])_([^_\\n]+?)_(?![\\p{L}\\p{N}_])");
    private static final Pattern WS_TRIM = Pattern.compile("^[\\t \\u00a0\\u1680\\u2000-\\u200b\\u202f\\u205f\\u3000]+|[\\t \\u00a0\\u1680\\u2000-\\u200b\\u202f\\u205f\\u3000]+$");

    private static String trimWS(String s) { return WS_TRIM.matcher(s).replaceAll(""); }
    private static int gcount(String s) { return s.codePointCount(0, s.length()); }
    private static boolean isChapterHeading(String s) { return gcount(s) <= 40 && CHAPTER.matcher(s).matches(); }

    private static String esc(String s) { return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"); }

    private static String italicize(String s) {
        return s.indexOf('_') < 0 ? s : ITALIC.matcher(s).replaceAll("<i>$1</i>");
    }

    private static boolean gutenberg(String l, String w) {
        String u = l.toUpperCase(Locale.ROOT);
        return u.startsWith("*** " + w + " OF") && u.contains("PROJECT GUTENBERG");
    }

    /** Paragraflar: {metin, bölüm başlığı mı ("1"/"0")}. */
    private static List<String[]> paragraphs(List<String> lines, boolean headings, boolean markdown) {
        List<String[]> paras = new ArrayList<>();
        List<String> t = new ArrayList<>();
        int blank = 0;
        for (String l : lines) { String x = trimWS(l); t.add(x); if (x.isEmpty()) blank++; }
        if (blank * 12 >= t.size()) {
            StringBuilder cur = new StringBuilder();
            for (int i = 0; i < t.size(); i++) {
                String x = t.get(i);
                boolean standalone = (i == 0 || t.get(i - 1).isEmpty()) && (i + 1 >= t.size() || t.get(i + 1).isEmpty());
                if (x.isEmpty()) {
                    if (cur.length() > 0) { paras.add(new String[]{cur.toString(), "0"}); cur.setLength(0); }
                } else if (headings && standalone && isChapterHeading(x)) {
                    if (cur.length() > 0) { paras.add(new String[]{cur.toString(), "0"}); cur.setLength(0); }
                    paras.add(new String[]{x, "1"});
                } else if (markdown && x.startsWith("#")) {
                    if (cur.length() > 0) { paras.add(new String[]{cur.toString(), "0"}); cur.setLength(0); }
                    paras.add(new String[]{x, "0"});
                } else {
                    if (cur.length() > 0) cur.append(' ');
                    cur.append(x);
                }
            }
            if (cur.length() > 0) paras.add(new String[]{cur.toString(), "0"});
        } else {
            for (String x : t) if (!x.isEmpty()) paras.add(new String[]{x, headings && isChapterHeading(x) ? "1" : "0"});
        }
        return paras;
    }

    /** Döner: {başlık, yazar} (bilinmeyen null). Boş dosyada ImportError. */
    static String[] convertText(byte[] buf, File content, boolean markdown) throws IOException, ImportError {
        String text = decodeText(buf).replace("\r\n", "\n").replace('\r', '\n');
        List<String> lines = new ArrayList<>(Arrays.asList(text.split("\n", -1)));
        String title = null, author = null;
        for (int i = 0; i < Math.min(80, lines.size()); i++) {
            String x = trimWS(lines.get(i));
            if (title == null && x.startsWith("Title:")) title = trimWS(x.substring(6));
            if (author == null && x.startsWith("Author:")) author = trimWS(x.substring(7));
        }
        if (title != null && title.isEmpty()) title = null;
        if (author != null && author.isEmpty()) author = null;

        // Project Gutenberg: lisans metni kitabın sonuna ayrı bölüm olur.
        List<String> license = new ArrayList<>();
        int s = -1;
        for (int i = 0; i < lines.size(); i++) if (gutenberg(lines.get(i), "START")) { s = i; break; }
        if (s >= 0) {
            int e = lines.size();
            for (int i = s + 1; i < lines.size(); i++) if (gutenberg(lines.get(i), "END")) { e = i; break; }
            license.addAll(lines.subList(0, s));
            license.add("");
            license.addAll(lines.subList(e, lines.size()));
            lines = new ArrayList<>(lines.subList(s + 1, e));
        }

        List<String[]> paras = paragraphs(lines, !markdown, markdown);
        if (paras.isEmpty()) throw new ImportError("Dosya boş görünüyor.");
        boolean chapters = false;
        for (String[] p : paras) if (p[1].equals("1")) { chapters = true; break; }

        Chunker c = new Chunker(content);
        for (String[] pp : paras) {
            String p = pp[0];
            if (pp[1].equals("1")) {
                if (c.spine.isEmpty() && c.toc.length() == 0 && c.hasBody) c.toc(c.spine.size(), "Başlangıç");
                if (c.hasBody) c.flush();
                String label = p.endsWith("]") ? p.substring(0, p.length() - 1) : p;
                c.toc(c.spine.size(), label);
                c.chunk.append("<h2>").append(esc(label)).append("</h2>\n");
                continue;
            }
            int level = 0;
            if (markdown) { while (level < p.length() && p.charAt(level) == '#') level++; level = Math.min(6, level); }
            if (level > 0) {
                if (c.count > 4000) c.flush();
                String h = trimWS(p.replaceFirst("^#+", ""));
                if (level <= 2) c.toc(c.spine.size(), h);
                c.chunk.append("<h").append(level).append('>').append(esc(h)).append("</h").append(level).append(">\n");
            } else {
                if (!chapters && !markdown && c.chunk.length() == 0) c.toc(c.spine.size(), "Kısım " + (c.spine.size() + 1));
                c.chunk.append("<p>").append(italicize(esc(p))).append("</p>\n");
                c.hasBody = true;
            }
            c.count += gcount(p);
            if (c.count > (chapters ? 60000 : 24000)) c.flush();   // çok uzun bölüm: devamı ayrı dosya
        }
        c.flush();
        if (markdown && c.toc.length() == 0) for (int i = 0; i < c.spine.size(); i++) c.toc(i, "Kısım " + (i + 1));
        List<String[]> lic = paragraphs(license, false, false);
        if (!lic.isEmpty()) {
            c.toc(c.spine.size(), "Lisans");
            c.chunk.append("<h2>Lisans</h2>\n");
            for (String[] p : lic) c.chunk.append("<p>").append(italicize(esc(p[0]))).append("</p>\n");
            c.flush();
        }

        JSONObject info = new JSONObject();
        put(info, "spine", new JSONArray(c.spine));
        put(info, "toc", c.toc);
        if (title != null) put(info, "title", title);
        if (author != null) put(info, "author", author);
        Files.write(new File(content, "book.json").toPath(), info.toString().getBytes(StandardCharsets.UTF_8));
        return new String[]{title, author};
    }

    private static final class Chunker {
        final File content;
        final List<String> spine = new ArrayList<>();
        final JSONArray toc = new JSONArray();
        final StringBuilder chunk = new StringBuilder();
        int count = 0;
        boolean hasBody = false;

        Chunker(File content) { this.content = content; }

        void toc(int idx, String label) {
            JSONObject o = new JSONObject();
            put(o, "label", label);
            put(o, "idx", idx);
            toc.put(o);
        }

        void flush() throws IOException {
            if (chunk.length() == 0) return;
            String name = String.format(Locale.ROOT, "c%04d.html", spine.size());
            String html = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title></title></head><body>\n" + chunk + "</body></html>";
            Files.write(new File(content, name).toPath(), html.getBytes(StandardCharsets.UTF_8));
            spine.add(name);
            chunk.setLength(0);
            count = 0;
            hasBody = false;
        }
    }
}
