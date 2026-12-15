package android.webkit;

/**
 * RenderProcessGoneDetail stub —— WebView 渲染进程退出详情。
 *
 * <p>桌面没有独立渲染进程；类型存在以便 WebViewClient 回调签名可链接。
 */
public class RenderProcessGoneDetail {

    private final boolean crashed;
    private final int priority;

    public RenderProcessGoneDetail(boolean crashed, int rendererPriority) {
        this.crashed = crashed;
        this.priority = rendererPriority;
    }

    public boolean didCrash() {
        return crashed;
    }

    public int rendererPriorityAtExit() {
        return priority;
    }
}
