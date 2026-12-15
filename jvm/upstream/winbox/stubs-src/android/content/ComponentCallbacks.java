package android.content;

import android.content.res.Configuration;

/**
 * ComponentCallbacks stub —— 组件级配置/内存回调接口。
 *
 * <p>加固壳和第三方库会在初始化时 `Class.forName`/实现这些接口；
 * 类型必须存在才能链接。桌面端不产生系统回调，注册方不会收到事件。
 */
public interface ComponentCallbacks {
    void onConfigurationChanged(Configuration newConfig);

    void onLowMemory();
}
