package tvbox.compat;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 兼容层缺口报告器：给「类在、方法缺」的占位实现统一记一笔，并把替代值显式标成降级。
 *
 * <p>由 {@code scripts/build-jvm.mjs} 生成的 {@code stubs-gap.jar} 调用：
 * 每个缺口方法先 {@link #report(String)}，再按声明返回类型返回 null / 0 / false / void。
 * 因此「蜘蛛跑通了」不等于「兼容层实现了」——调用方必须把结果标成 degraded。
 *
 * <p>模式（系统属性 {@code vbox.compat.mode}）：
 * <ul>
 *   <li>{@code best-effort}（默认）：记录 + 返回替代值；</li>
 *   <li>{@code strict}：直接抛 {@link UnsupportedOperationException}，供回归/一致性套件使用。</li>
 * </ul>
 *
 * <p>只记录 {@code owner.name(proto)} 这类稳定键，不记录站点配置、URL、ext 等用户数据。
 */
public final class CompatMissing {

  private static final boolean STRICT =
      "strict".equalsIgnoreCase(System.getProperty("vbox.compat.mode", "best-effort"));

  /** 进程内累计命中（key → 次数）。 */
  private static final ConcurrentHashMap<String, AtomicLong> HITS = new ConcurrentHashMap<String, AtomicLong>();

  /** 每次调用命中的键（宿主线程池按线程隔离，回信时一并返回）。 */
  private static final ThreadLocal<LinkedHashMap<String, Long>> CALL =
      new ThreadLocal<LinkedHashMap<String, Long>>() {
        @Override
        protected LinkedHashMap<String, Long> initialValue() {
          return new LinkedHashMap<String, Long>();
        }
      };

  /** 只打一次 stderr，避免热路径刷日志。 */
  private static final Set<String> SEEN = ConcurrentHashMap.newKeySet();

  private CompatMissing() {}

  public static boolean strict() {
    return STRICT;
  }

  /** 一次调用开始：清空当前线程的命中表。 */
  public static void beginCall() {
    CALL.get().clear();
  }

  /** 缺口方法被调用：计数、登记、必要时抛错。 */
  public static void report(String key) {
    if (key == null || key.isEmpty()) {
      return;
    }
    HITS.computeIfAbsent(key, new java.util.function.Function<String, AtomicLong>() {
      @Override
      public AtomicLong apply(String k) {
        return new AtomicLong();
      }
    }).incrementAndGet();
    CALL.get().merge(key, Long.valueOf(1L), new java.util.function.BiFunction<Long, Long, Long>() {
      @Override
      public Long apply(Long a, Long b) {
        return Long.valueOf(a.longValue() + b.longValue());
      }
    });
    if (SEEN.add(key)) {
      System.err.println("[compat] substituted: " + key);
    }
    if (STRICT) {
      throw new UnsupportedOperationException("compat missing: " + key);
    }
  }

  /** 一次调用结束：返回本次命中的键（按首次出现顺序），并清空线程状态。 */
  public static List<String> endCall() {
    LinkedHashMap<String, Long> map = CALL.get();
    List<String> keys = new ArrayList<String>(map.keySet());
    CALL.remove();
    return keys;
  }

  /** 进程内累计命中的只读快照。 */
  public static Map<String, Long> snapshot() {
    Map<String, Long> out = new LinkedHashMap<String, Long>();
    for (Map.Entry<String, AtomicLong> e : HITS.entrySet()) {
      out.put(e.getKey(), Long.valueOf(e.getValue().get()));
    }
    return out;
  }

  /** 诊断探针用：单行 JSON（不依赖 gson，避免 stubs 引入额外依赖）。 */
  public static String snapshotJson() {
    StringBuilder sb = new StringBuilder();
    sb.append('{');
    boolean first = true;
    for (Map.Entry<String, Long> e : snapshot().entrySet()) {
      if (!first) sb.append(',');
      first = false;
      sb.append('"').append(escape(e.getKey())).append("\":").append(e.getValue().longValue());
    }
    sb.append('}');
    return sb.toString();
  }

  private static String escape(String s) {
    StringBuilder sb = new StringBuilder(s.length() + 8);
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      switch (c) {
        case '"': sb.append("\\\""); break;
        case '\\': sb.append("\\\\"); break;
        case '\n': sb.append("\\n"); break;
        case '\r': sb.append("\\r"); break;
        case '\t': sb.append("\\t"); break;
        default:
          if (c < 0x20) sb.append(String.format("\\u%04x", Integer.valueOf(c)));
          else sb.append(c);
      }
    }
    return sb.toString();
  }
}
