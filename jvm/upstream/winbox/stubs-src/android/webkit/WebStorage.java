package android.webkit;

import java.util.Map;

/**
 * WebStorage stub —— WebView 的 localStorage/IndexedDB 管理入口。
 *
 * <p>桌面没有 WebView 存储引擎；类型存在并且返回非 null 单例，
 * 删除/查询操作是 no-op / 空结果。
 */
public class WebStorage {

    private static final WebStorage INSTANCE = new WebStorage();

    private WebStorage() {
    }

    public static WebStorage getInstance() {
        return INSTANCE;
    }

    public void deleteAllData() {
    }

    public void deleteOrigin(String origin) {
    }

    public void getOrigins(ValueCallback<Map> callback) {
        if (callback != null) callback.onReceiveValue(new java.util.HashMap<String, String>());
    }

    public void getUsageForOrigin(String origin, ValueCallback<Long> callback) {
        if (callback != null) callback.onReceiveValue(Long.valueOf(0L));
    }

    public void getQuotaForOrigin(String origin, ValueCallback<Long> callback) {
        if (callback != null) callback.onReceiveValue(Long.valueOf(0L));
    }

    public void setQuotaForOrigin(String origin, long quota) {
    }
}
