package android.net;

import android.util.Pair;
import java.io.UnsupportedEncodingException;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

// Covariant override emits the legacy ()Landroid/net/Uri; descriptor as a
// compiler-generated bridge, alongside Android's ()Landroid/net/Uri$Builder;.
abstract class LegacyUriBuilderApi {
    public abstract Uri buildUpon();
}

/** Small desktop-compatible subset of Android's Uri API used by converted spiders. */
public class Uri extends LegacyUriBuilderApi {
    private final String s;

    private Uri(String value) {
        this.s = value == null ? "" : value;
    }

    public static Uri parse(String value) { return new Uri(value); }
    @Override public String toString() { return s; }

    public String getScheme() {
        int i = s.indexOf(':');
        return i > 0 ? s.substring(0, i) : null;
    }

    public String getHost() {
        String authority = authority();
        if (authority == null) return null;
        int at = authority.indexOf('@');
        if (at >= 0) authority = authority.substring(at + 1);
        int end = firstOf(authority, '/', '?', '#', ':');
        return authority.substring(0, end < 0 ? authority.length() : end);
    }

    public int getPort() {
        String authority = authority();
        if (authority == null) return -1;
        int at = authority.lastIndexOf('@');
        if (at >= 0) authority = authority.substring(at + 1);
        int end = firstOf(authority, '/', '?', '#');
        if (end >= 0) authority = authority.substring(0, end);
        int colon = authority.lastIndexOf(':');
        if (colon < 0) return -1;
        try { return Integer.parseInt(authority.substring(colon + 1)); }
        catch (Exception ignored) { return -1; }
    }

    public String getPath() {
        int start = s.indexOf("://");
        if (start >= 0) {
            start = firstOf(s, start + 3, '/', '?', '#');
            if (start < 0 || s.charAt(start) != '/') return "";
        } else {
            start = s.indexOf(':') + 1;
        }
        if (start < 0) return "";
        int q = s.indexOf('?', start), h = s.indexOf('#', start);
        int end = q < 0 ? h : h < 0 ? q : Math.min(q, h);
        return s.substring(start, end < 0 ? s.length() : end);
    }

    /** Returns the final decoded path segment, or null when the path is empty. */
    public String getLastPathSegment() {
        String path = getPath();
        if (path == null || path.isEmpty()) return null;
        int end = path.length();
        while (end > 0 && path.charAt(end - 1) == '/') end--;
        if (end == 0) return null;
        int start = path.lastIndexOf('/', end - 1) + 1;
        // Unlike a form query, '+' is a literal character in a path segment.
        return decode(path.substring(start, end).replace("+", "%2B"));
    }

    public String getQuery() {
        int q = s.indexOf('?');
        if (q < 0) return null;
        int h = s.indexOf('#', q + 1);
        return s.substring(q + 1, h >= 0 ? h : s.length());
    }

    /** AOSP：解码后的 authority（含 userinfo，若有）。 */
    public String getAuthority() {
        String authority = authority();
        return authority == null ? null : decode(authority);
    }

    /** 原始（未解码）的 path；与 getPath() 当前实现一致。 */
    public String getEncodedPath() {
        return getPath();
    }

    /** 原始（未解码）的 query。 */
    public String getEncodedQuery() {
        return getQuery();
    }

    public String getUserInfo() {
        String authority = authority();
        if (authority == null) return null;
        int at = authority.indexOf('@');
        return at < 0 ? null : decode(authority.substring(0, at));
    }

    /** 解码后的路径段；空路径返回空列表（AOSP 语义）。 */
    public List<String> getPathSegments() {
        String path = getPath();
        if (path == null || path.isEmpty()) return Collections.emptyList();
        List<String> out = new ArrayList<>();
        for (String segment : path.split("/")) {
            if (!segment.isEmpty()) out.add(decode(segment));
        }
        return out;
    }

    public static Uri fromFile(java.io.File file) {
        if (file == null) {
            throw new NullPointerException("file");
        }
        // File.toURI() 会正确处理 Windows 盘符与空格（AOSP 的 file:// + absolutePath 在 Windows 上会错位）。
        return parse(file.toURI().toString());
    }

    public String getQueryParameter(String key) {
        for (Pair<String, String> pair : queryPairs()) if (key == null ? pair.first == null : key.equals(pair.first)) return pair.second;
        return null;
    }

    public Set<String> getQueryParameterNames() {
        Set<String> out = new LinkedHashSet<>();
        for (String[] pair : rawPairs()) out.add(pair[0]);
        return Collections.unmodifiableSet(out);
    }

    /** Android's public API returns a mutable Builder from buildUpon(). */
    public Builder buildUpon() { return new Builder(s); }
    /** Compatibility alias retained for older converted spiders in this tree. */
    public Builder buildUpon2() { return new Builder(s); }

    public static String encode(String value) {
        try { return URLEncoder.encode(value, "UTF-8"); }
        catch (UnsupportedEncodingException e) { return value; }
    }

    public static String encode(String value, String charset) {
        try {
            return URLEncoder.encode(value, charset == null || charset.isEmpty() ? "UTF-8" : charset);
        } catch (Exception e) {
            return value;
        }
    }

    public static String decode(String value) {
        try { return URLDecoder.decode(value, "UTF-8"); }
        catch (Exception e) { return value; }
    }

    private String authority() {
        int scheme = s.indexOf("://");
        if (scheme < 0) return null;
        int start = scheme + 3;
        int end = firstOf(s, start, '/', '?', '#');
        return s.substring(start, end < 0 ? s.length() : end);
    }

    private List<String[]> rawPairs() {
        List<String[]> out = new ArrayList<>();
        String query = getQuery();
        if (query == null || query.isEmpty()) return out;
        for (String item : query.split("&")) {
            if (item.isEmpty()) continue;
            int eq = item.indexOf('=');
            out.add(new String[]{decode(eq < 0 ? item : item.substring(0, eq)), decode(eq < 0 ? "" : item.substring(eq + 1))});
        }
        return out;
    }

    private List<Pair<String, String>> queryPairs() {
        List<Pair<String, String>> out = new ArrayList<>();
        for (String[] pair : rawPairs()) out.add(Pair.create(pair[0], pair[1]));
        return out;
    }

    private static int firstOf(String value, char... chars) { return firstOf(value, 0, chars); }
    private static int firstOf(String value, int start, char... chars) {
        for (int i = start; i < value.length(); i++) for (char c : chars) if (value.charAt(i) == c) return i;
        return -1;
    }

    public static class Builder extends Uri {
        private final String base;
        public Builder() { super(""); this.base = ""; }

        Builder(String base) { super(base); this.base = base; }

        public Builder encodedPath(String path) {
            if (path == null || path.isEmpty()) return this;
            StringBuilder sb = new StringBuilder(base);
            if (!base.isEmpty() && !base.endsWith("/") && !path.startsWith("/")) sb.append('/');
            sb.append(path);
            return new Builder(sb.toString());
        }

        public Builder encodedQuery(String query) { return query(query); }

        public Builder appendEncodedPath(String path) { return encodedPath(path); }

        public Builder encodedAuthority(String authority) { return new Builder(base); }
        public Builder appendQueryParameter(String key, String value) {
            String sep = base.contains("?") ? "&" : "?";
            return new Builder(base + sep + encode(key) + "=" + encode(value == null ? "" : value));
        }
        public Builder query(String query) {
            int hash = base.indexOf('#');
            String root = hash < 0 ? base : base.substring(0, hash);
            return new Builder(root + (query == null ? "" : "?" + query));
        }
        public Builder authority(String ignored) { return this; }
        public Builder path(String ignored) { return this; }
        public Builder scheme(String ignored) { return this; }
        public Uri build() { return new Uri(base); }
    }
}
