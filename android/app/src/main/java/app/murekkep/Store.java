package app.murekkep;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;

/**
 * Kalıcı durum — windows/lib/store.js'in karşılığı. state.json biçimi Swift/Electron ile AYNIDIR:
 * { "settings": {...}, "books": [...], "kv": {...} }
 * Yalnızca köprünün tek iş parçacığından kullanılır (eşzamanlılık kilidi gerekmez).
 */
final class Store {
    final File supportDir, booksDir;
    private final File stateFile, prevFile;

    JSONObject settings = new JSONObject();
    final List<JSONObject> books = new ArrayList<>();
    JSONObject kv = new JSONObject();

    Store(File filesDir) {
        supportDir = filesDir;
        booksDir = new File(filesDir, "books");
        //noinspection ResultOfMethodCallIgnored
        booksDir.mkdirs();
        stateFile = new File(filesDir, "state.json");
        prevFile = new File(filesDir, "state.prev.json");

        JSONObject o = read(stateFile);
        if (o == null) o = read(prevFile);   // yok ya da bozuk: son başarılı açılıştaki kopya
        else copy(stateFile, prevFile);
        if (o == null) return;
        JSONObject s = o.optJSONObject("settings");
        if (s != null) settings = s;
        JSONArray b = o.optJSONArray("books");
        if (b != null) for (int i = 0; i < b.length(); i++) {
            JSONObject e = b.optJSONObject(i);
            if (e != null) books.add(e);
        }
        JSONObject k = o.optJSONObject("kv");
        if (k != null) kv = k;
    }

    static boolean isValidId(Object id) {
        return id instanceof String && !((String) id).isEmpty() && ((String) id).matches("[0-9a-fA-F]+");
    }

    int index(String id) {
        for (int i = 0; i < books.size(); i++) if (id.equals(books.get(i).optString("id"))) return i;
        return -1;
    }

    /** Son açılana göre sıralı kitap listesi (Swift: store.sorted). */
    JSONArray sorted() {
        List<JSONObject> l = new ArrayList<>(books);
        l.sort((a, b) -> Double.compare(b.optDouble("opened", 0), a.optDouble("opened", 0)));
        return new JSONArray(l);
    }

    /** Atomik yazma: geçici dosyaya yaz, diske boşalt, üstüne taşı. */
    void save() {
        JSONObject o = new JSONObject();
        try {
            o.put("settings", settings);
            o.put("books", new JSONArray(books));
            o.put("kv", kv);
        } catch (JSONException e) { return; }
        File tmp = new File(supportDir, "state.json.tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(o.toString().getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        } catch (Exception e) { tmp.delete(); return; }
        if (!tmp.renameTo(stateFile)) tmp.delete();
    }

    private static JSONObject read(File f) {
        if (!f.isFile()) return null;
        try {
            String s = new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
            if (s.startsWith("﻿")) s = s.substring(1);
            return new JSONObject(s);
        } catch (Exception e) { return null; }
    }

    private static void copy(File a, File b) {
        try { Files.copy(a.toPath(), b.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING); } catch (Exception ignored) {}
    }
}
