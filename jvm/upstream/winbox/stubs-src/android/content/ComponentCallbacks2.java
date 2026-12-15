package android.content;

/**
 * ComponentCallbacks2 stub —— API 14+ 的组件内存回调（带 trim 级别）。
 *
 * <p>常量值按 AOSP 定义；桌面没有系统内存压力，回调永不触发。
 */
public interface ComponentCallbacks2 extends ComponentCallbacks {

    int TRIM_MEMORY_COMPLETE = 80;
    int TRIM_MEMORY_MODERATE = 60;
    int TRIM_MEMORY_BACKGROUND = 40;
    int TRIM_MEMORY_UI_HIDDEN = 20;
    int TRIM_MEMORY_RUNNING_CRITICAL = 15;
    int TRIM_MEMORY_RUNNING_LOW = 10;
    int TRIM_MEMORY_RUNNING_MODERATE = 5;

    void onTrimMemory(int level);
}
