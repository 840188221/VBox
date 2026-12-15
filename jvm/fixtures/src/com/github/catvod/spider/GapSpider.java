package com.github.catvod.spider;

import android.content.Context;

import com.github.catvod.crawler.Spider;

import java.util.HashMap;
import java.util.List;

/**
 * 降级链路夹具：homeContent 主动调用一个兼容层缺口方法（Proxy.I），
 * 用来验证「替代值 + degraded 徽标 + 遥测记录」不会把降级结果当成完整实现。
 * 只在 `node scripts/build-jvm.mjs --fixtures` 时编译，不随包分发。
 */
public class GapSpider extends Spider {

    @Override
    public void init(Context context, String extend) {
    }

    @Override
    public String homeContent(boolean filter) {
        try {
            Class.forName("com.github.catvod.spider.Proxy")
                .getMethod("I")
                .invoke(null);
        } catch (java.lang.reflect.InvocationTargetException e) {
            // 严格模式下 CompatMissing 会抛错：透出给宿主，验证错误码归到 method_missing。
            Throwable cause = e.getCause() == null ? e : e.getCause();
            throw new RuntimeException(cause);
        } catch (Throwable t) {
            throw new RuntimeException(t);
        }
        return "{\"class\":[{\"type_id\":\"1\",\"type_name\":\"降级\"}],\"filters\":{}}";
    }

    @Override
    public String categoryContent(String tid, String pg, boolean filter, HashMap<String, String> extend) {
        return "{\"page\":1,\"pagecount\":1,\"limit\":20,\"total\":1,\"list\":[]}";
    }

    @Override
    public String detailContent(List<String> ids) {
        return "{\"list\":[]}";
    }

    @Override
    public String searchContent(String key, boolean quick) {
        return "{\"list\":[]}";
    }

    @Override
    public String playerContent(String flag, String id, List<String> vipFlags) {
        return "{\"parse\":0,\"url\":\"\"}";
    }
}
