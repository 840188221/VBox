package android.content;

/**
 * BroadcastReceiver stub —— 广播接收器基类。
 *
 * <p>桌面没有系统广播；类型存在是为了让 SDK/蜘蛛的注册代码能链接，
 * Context.registerReceiver 返回 null（没有 sticky intent），回调永不触发。
 */
public abstract class BroadcastReceiver {

    public abstract void onReceive(Context context, Intent intent);

    public final PendingResult goAsync() {
        return new PendingResult();
    }

    public final boolean isOrderedBroadcast() {
        return false;
    }

    public final boolean isInitialStickyBroadcast() {
        return false;
    }

    public static class PendingResult {
        public void finish() {
        }
    }
}
