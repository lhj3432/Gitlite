package com.githublite.app;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 一份设置文件 —— 落在 A 目录里、由 JSON 承载的 SharedPreferences。
 *
 * <h3>为什么不再用系统的 shared_prefs</h3>
 * 系统那份 XML 是「应用私有目录」里的一堆碎片：设置、缓存、令牌混在
 * dataDir 各处（shared_prefs / databases / files / cache / app_webview），
 * 想「只清缓存、保住设置」只能靠一张白名单逐个键去猜，猜漏一个就把用户
 * 自己的东西删了（Star 收藏夹就这么丢过一次）。
 *
 * 现在存储按「删了会不会出事」分两棵目录：
 *   A = filesDir/a  —— 删了会出事的：设置、令牌、用户自建数据
 *   B = 外部缓存/b  —— 删了没事的：下载残骸、APK 中转副本、临时文件
 * 两棵树互不包含，清缓存就是「把 B 整个删掉」，A 一个字节都不碰。
 *
 * <h3>实现要点</h3>
 *  · 文件名 = 原 SharedPreferences 名，内容是 {@code {"键":"值"}} 的 JSON；
 *    值一律存字符串（数字/布尔/集合都序列化进去），读时按调用的类型解析。
 *  · 写入是「先写 .tmp 再 rename」，掉电不会留下半截文件把设置读废。
 *  · 老版本把设置写在同一名字的 XML 里：文件不存在时先把那份抄进来
 *    （抄完存盘成功才清空旧的），用户升级不用重新设一遍。
 */
final class PrefsFile implements SharedPreferences {

    private final Context ctx;
    private final String name;
    private final File file;
    private final Map<String, String> map = new HashMap<>();
    private final List<OnSharedPreferenceChangeListener> listeners = new ArrayList<>();
    private boolean loaded = false;

    PrefsFile(Context ctx, String name) {
        this(ctx, name, true);
    }

    /**
     * @param keep true=放 A（设置，不能删）；false=放 B（缓存性质，随清缓存一起没）
     */
    PrefsFile(Context ctx, String name, boolean keep) {
        this.ctx = ctx.getApplicationContext();
        this.name = name;
        this.file = new File(keep ? AppStore.dirA(this.ctx) : AppStore.dirB(this.ctx), name + ".json");
    }

    /* ---------------- 读写底子 ---------------- */

    private synchronized void ensureLoaded() {
        if (loaded) return;
        loaded = true;
        String raw = null;
        try {
            if (file.exists()) raw = AppStore.readText(file);
        } catch (Throwable ignored) { }
        if (raw != null) {
            try {
                JSONObject o = new JSONObject(raw);
                Iterator<String> it = o.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    map.put(k, o.optString(k, ""));
                }
                return;
            } catch (Throwable ignored) { }
        }
        migrateLegacy();
    }

    /** 老版本的同名 SharedPreferences（dataDir/shared_prefs/<name>.xml）→ 抄进 A 的那份文件 */
    private void migrateLegacy() {
        try {
            SharedPreferences old = ctx.getSharedPreferences(name, Context.MODE_PRIVATE);
            Map<String, ?> all = old.getAll();
            if (all == null || all.isEmpty()) return;
            for (Map.Entry<String, ?> e : all.entrySet()) {
                Object v = e.getValue();
                if (v == null) continue;
                if (v instanceof java.util.Set) {
                    map.put(e.getKey(), new JSONArray((Set<?>) v).toString());
                } else {
                    map.put(e.getKey(), String.valueOf(v));
                }
            }
            /* 存盘成功（文件真的落在 A 里）才清旧账，否则宁可留着重复也不要丢设置 */
            if (flush()) old.edit().clear().apply();
        } catch (Throwable ignored) { }
    }

    /** 整份写盘：.tmp → rename，掉电不会留半截 */
    private boolean flush() {
        try {
            File dir = file.getParentFile();
            if (dir != null && !dir.exists() && !dir.mkdirs()) return false;
            JSONObject o = new JSONObject();
            for (Map.Entry<String, String> e : map.entrySet()) o.put(e.getKey(), e.getValue());
            File tmp = new File(file.getPath() + ".tmp");
            FileOutputStream out = new FileOutputStream(tmp);
            try {
                out.write(o.toString().getBytes(StandardCharsets.UTF_8));
                out.flush();
                out.getFD().sync();
            } finally {
                out.close();
            }
            if (file.exists() && !file.delete()) return false;
            return tmp.renameTo(file);
        } catch (Throwable t) {
            return false;
        }
    }

    private synchronized String raw(String key) {
        ensureLoaded();
        return map.get(key);
    }

    /* ---------------- SharedPreferences ---------------- */

    @Override
    public Map<String, ?> getAll() {
        ensureLoaded();
        Map<String, Object> out = new HashMap<>();
        synchronized (this) {
            for (Map.Entry<String, String> e : map.entrySet()) out.put(e.getKey(), e.getValue());
        }
        return out;
    }

    @Override
    public String getString(String key, String defValue) {
        String v = raw(key);
        return v == null ? defValue : v;
    }

    @Override
    @SuppressWarnings("unchecked")
    public Set<String> getStringSet(String key, Set<String> defValues) {
        String v = raw(key);
        if (v == null) return defValues;
        try {
            JSONArray a = new JSONArray(v);
            Set<String> set = new LinkedHashSet<>();
            for (int i = 0; i < a.length(); i++) set.add(a.optString(i, ""));
            return set;
        } catch (Throwable ignored) {
            return defValues;
        }
    }

    @Override
    public int getInt(String key, int defValue) {
        try {
            String v = raw(key);
            return v == null ? defValue : Integer.parseInt(v.trim());
        } catch (Throwable ignored) {
            return defValue;
        }
    }

    @Override
    public long getLong(String key, long defValue) {
        try {
            String v = raw(key);
            return v == null ? defValue : Long.parseLong(v.trim());
        } catch (Throwable ignored) {
            return defValue;
        }
    }

    @Override
    public float getFloat(String key, float defValue) {
        try {
            String v = raw(key);
            return v == null ? defValue : Float.parseFloat(v.trim());
        } catch (Throwable ignored) {
            return defValue;
        }
    }

    @Override
    public boolean getBoolean(String key, boolean defValue) {
        String v = raw(key);
        if (v == null) return defValue;
        return "true".equalsIgnoreCase(v.trim());
    }

    @Override
    public boolean contains(String key) {
        return raw(key) != null;
    }

    @Override
    public Editor edit() {
        return new Edit();
    }

    @Override
    public void registerOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener l) {
        if (l == null) return;
        synchronized (listeners) { listeners.add(l); }
    }

    @Override
    public void unregisterOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener l) {
        synchronized (listeners) { listeners.remove(l); }
    }

    /** 改完统一写盘 + 通知监听者（本应用里几乎没人监听，留着是为了接口完整） */
    private void applyChanges(Map<String, String> changed, Set<String> removed) {
        ensureLoaded();
        synchronized (this) {
            for (String k : removed) map.remove(k);
            map.putAll(changed);
        }
        flush();
        synchronized (listeners) {
            for (String k : changed.keySet()) {
                for (OnSharedPreferenceChangeListener l : new ArrayList<>(listeners)) {
                    try { l.onSharedPreferenceChanged(this, k); } catch (Throwable ignored) { }
                }
            }
        }
    }

    private final class Edit implements Editor {
        private final Map<String, String> changed = new HashMap<>();
        private final Set<String> removed = new HashSet<>();
        private boolean clear = false;

        @Override public Editor putString(String key, String value) {
            if (value == null) removed.add(key); else changed.put(key, value);
            return this;
        }

        @Override public Editor putStringSet(String key, Set<String> values) {
            if (values == null) removed.add(key);
            else changed.put(key, new JSONArray(values).toString());
            return this;
        }

        @Override public Editor putInt(String key, int value) { changed.put(key, String.valueOf(value)); return this; }
        @Override public Editor putLong(String key, long value) { changed.put(key, String.valueOf(value)); return this; }
        @Override public Editor putFloat(String key, float value) { changed.put(key, String.valueOf(value)); return this; }
        @Override public Editor putBoolean(String key, boolean value) { changed.put(key, String.valueOf(value)); return this; }

        @Override public Editor remove(String key) { removed.add(key); return this; }

        @Override public Editor clear() { clear = true; return this; }

        @Override public boolean commit() {
            if (clear) removed.addAll(new ArrayList<>(allKeys()));
            applyChanges(changed, removed);
            return true;
        }

        @Override public void apply() { commit(); }

        private Set<String> allKeys() {
            ensureLoaded();
            synchronized (PrefsFile.this) { return new HashSet<>(map.keySet()); }
        }
    }
}
