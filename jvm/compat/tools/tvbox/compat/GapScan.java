package tvbox.compat;

import java.io.File;
import java.io.IOException;
import java.io.PrintStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassVisitor;
import org.objectweb.asm.FieldVisitor;
import org.objectweb.asm.MethodVisitor;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.Type;

/**
 * 开发期工具：扫描「已转成 class 的蜘蛛 jar」里对 Android/TVBox 兼容层的调用，
 * 找出 stubs.jar 里不存在的方法，生成 gaps.json 供 {@link GapStubs} 补桩。
 *
 * <p>输入必须是 dex2jar 之后的 class jar 或 classes 目录（DEX 不能直接扫）；
 * 只收 stubs.jar 里已有类的缺口——缺类要按 AOSP 人工补。
 *
 * 用法：{@code java -cp "jvm-tools.jar;asm/*;gson.jar" tvbox.compat.GapScan <stubs.jar> <input> [out.json]}
 */
public final class GapScan implements Opcodes {

  static final class Gap {
    String owner;
    String name;
    String proto;
    boolean isStatic;
    String opcode;
  }

  private GapScan() {}

  public static void main(String[] args) throws Exception {
    if (args.length < 2) {
      System.err.println("用法: GapScan <stubs.jar> <input.jar|classesDir> [out.json]");
      System.exit(2);
    }
    ClassIndex index = loadIndex(new File(args[0]));
    final Map<String, Gap> gaps = new LinkedHashMap<String, Gap>();
    final Map<String, Gap> unsafe = new LinkedHashMap<String, Gap>();
    final int[] scanned = new int[1];
    final int[] candidates = new int[1];
    final boolean includeUnsafe = hasFlag(args, "--include-unsafe");

    File input = new File(args[1]);
    if (input.isDirectory()) {
      scanDir(input, index, gaps, unsafe, includeUnsafe, scanned, candidates);
    } else {
      scanJar(input, index, gaps, unsafe, includeUnsafe, scanned, candidates);
    }

    List<Gap> rows = new ArrayList<Gap>(gaps.values());
    Collections.sort(rows, new Comparator<Gap>() {
      @Override
      public int compare(Gap a, Gap b) {
        int c = a.owner.compareTo(b.owner);
        if (c != 0) return c;
        c = a.name.compareTo(b.name);
        if (c != 0) return c;
        return a.proto.compareTo(b.proto);
      }
    });

    StringBuilder sb = new StringBuilder();
    sb.append("{\"gaps\":[");
    for (int i = 0; i < rows.size(); i++) {
      Gap g = rows.get(i);
      if (i > 0) sb.append(',');
      sb.append("{\"class\":\"").append(esc(g.owner)).append("\",")
          .append("\"name\":\"").append(esc(g.name)).append("\",")
          .append("\"proto\":\"").append(esc(g.proto)).append("\",")
          .append("\"static\":").append(g.isStatic).append(',')
          .append("\"opcode\":\"").append(esc(g.opcode)).append("\"}");
    }
    sb.append("]}");

    System.err.println("[gap-scan] 扫描 class=" + scanned[0]
        + " 兼容层调用=" + candidates[0] + " 可替代缺口=" + rows.size()
        + " 需人工实现=" + unsafe.size());

    String outArg = argValue(args, "--out");
    String manualArg = argValue(args, "--manual");
    PrintStream out = outArg != null ? new PrintStream(new java.io.FileOutputStream(outArg), true, "UTF-8") : System.out;
    out.println(sb.toString());
    if (outArg != null) out.close();
    if (manualArg != null) {
      writeGaps(manualArg, new ArrayList<Gap>(unsafe.values()));
      System.err.println("[gap-scan] 人工实现队列 " + manualArg);
    }
    String reportArg = argValue(args, "--report");
    if (reportArg != null) {
      Report report = buildReport(input, index);
      Map<String, Object> doc = new LinkedHashMap<String, Object>();
      doc.put("classRefs", Integer.valueOf(report.classRefs.size()));
      doc.put("missingClasses", Integer.valueOf(report.missingClasses.size()));
      doc.put("methodRefs", Integer.valueOf(report.methodRefs.size()));
      doc.put("missingMethods", Integer.valueOf(report.missingMethods.size()));
      doc.put("missingClassList", classRows(report.missingClasses));
      doc.put("missingMethodList", methodRows(report));
      PrintStream reportOut = new PrintStream(new java.io.FileOutputStream(reportArg), true, "UTF-8");
      try {
        reportOut.println(new com.google.gson.Gson().toJson(doc));
      } finally {
        reportOut.close();
      }
      System.err.println("[gap-scan] 映射报告 " + reportArg
          + "（类 " + report.classRefs.size() + " / 缺 " + report.missingClasses.size()
          + "，方法 " + report.methodRefs.size() + " / 缺 " + report.missingMethods.size() + "）");
    }
  }

  private static void writeGaps(String path, List<Gap> rows) throws IOException {
    Collections.sort(rows, new Comparator<Gap>() {
      @Override
      public int compare(Gap a, Gap b) {
        int c = a.owner.compareTo(b.owner);
        if (c != 0) return c;
        c = a.name.compareTo(b.name);
        if (c != 0) return c;
        return a.proto.compareTo(b.proto);
      }
    });
    StringBuilder sb = new StringBuilder();
    sb.append("{\"gaps\":[");
    for (int i = 0; i < rows.size(); i++) {
      Gap g = rows.get(i);
      if (i > 0) sb.append(',');
      sb.append("{\"class\":\"").append(esc(g.owner)).append("\",")
          .append("\"name\":\"").append(esc(g.name)).append("\",")
          .append("\"proto\":\"").append(esc(g.proto)).append("\",")
          .append("\"static\":").append(g.isStatic).append(',')
          .append("\"opcode\":\"").append(esc(g.opcode)).append("\"}");
    }
    sb.append("]}");
    PrintStream out = new PrintStream(new java.io.FileOutputStream(path), true, "UTF-8");
    try {
      out.println(sb.toString());
    } finally {
      out.close();
    }
  }

  private static ClassIndex loadIndex(File stubsJar) throws IOException {
    List<File> jars = new ArrayList<File>();
    jars.add(stubsJar);
    File libs = new File(stubsJar.getParentFile(), "libs");
    if (libs.isDirectory()) {
      File[] files = libs.listFiles();
      if (files != null) {
        java.util.Arrays.sort(files);
        for (File file : files) {
          if (file.getName().endsWith(".jar")) jars.add(file);
        }
      }
    }
    return ClassIndex.load(jars);
  }

  private static boolean hasFlag(String[] args, String flag) {
    for (String a : args) if (flag.equals(a)) return true;
    return false;
  }

  private static String argValue(String[] args, String flag) {
    for (int i = 0; i + 1 < args.length; i++) {
      if (flag.equals(args[i])) return args[i + 1];
    }
    return null;
  }

  /** 类/方法引用覆盖报告：用来回答“这只 jar 还有多少类/方法没映射”。 */
  static final class Report {
    final Set<String> defined = new HashSet<String>();
    final Map<String, Integer> classRefs = new LinkedHashMap<String, Integer>();
    final Map<String, Integer> missingClasses = new LinkedHashMap<String, Integer>();
    final Map<String, Integer> methodRefs = new LinkedHashMap<String, Integer>();
    final Map<String, Integer> missingMethods = new LinkedHashMap<String, Integer>();
    final Map<String, String> missingReason = new LinkedHashMap<String, String>();
    int scannedClasses;
  }

  private static Report buildReport(File input, final ClassIndex index) throws IOException {
    final Report report = new Report();
    if (input.isDirectory()) {
      reportDir(input, index, report);
    } else {
      ZipFile zip = new ZipFile(input);
      try {
        Enumeration<? extends ZipEntry> entries = zip.entries();
        while (entries.hasMoreElements()) {
          ZipEntry entry = entries.nextElement();
          if (entry.getName().endsWith(".class")) {
            scanReport(ClassIndex.readAll(zip.getInputStream(entry)), index, report);
          }
        }
      } finally {
        zip.close();
      }
    }
    // jar 自己定义的类由 jar 提供，不能算“缺映射”；只统计外部 compat 类/方法。
    report.classRefs.keySet().removeAll(report.defined);
    report.missingClasses.keySet().removeAll(report.defined);
    report.methodRefs.keySet().removeIf(id -> report.defined.contains(ownerOf(id)));
    report.missingMethods.keySet().removeIf(id -> report.defined.contains(ownerOf(id)));
    return report;
  }

  private static String ownerOf(String id) {
    int hash = id.indexOf('#');
    return hash < 0 ? id : id.substring(0, hash);
  }

  private static void reportDir(File dir, ClassIndex index, Report report) throws IOException {
    File[] files = dir.listFiles();
    if (files == null) return;
    for (File file : files) {
      if (file.isDirectory()) {
        reportDir(file, index, report);
      } else if (file.getName().endsWith(".class")) {
        scanReport(ClassIndex.readAll(new java.io.FileInputStream(file)), index, report);
      }
    }
  }

  private static void scanReport(byte[] bytes, final ClassIndex index, final Report report) {
    report.scannedClasses++;
    ClassVisitor visitor = new ClassVisitor(ASM9) {
      @Override
      public void visit(int version, int access, String name, String signature,
                        String superName, String[] interfaces) {
        report.defined.add(name);
        collectClass(superName, index, report);
        if (interfaces != null) {
          for (String itf : interfaces) collectClass(itf, index, report);
        }
      }

      @Override
      public FieldVisitor visitField(int access, String name, String descriptor,
                                     String signature, Object value) {
        collectType(Type.getType(descriptor), index, report);
        return null;
      }

      @Override
      public MethodVisitor visitMethod(int access, String name, String descriptor,
                                       String signature, String[] exceptions) {
        collectMethodDescriptor(descriptor, index, report);
        return new MethodVisitor(ASM9) {
          @Override
          public void visitFieldInsn(int opcode, String owner, String name, String descriptor) {
            collectClass(owner, index, report);
            collectType(Type.getType(descriptor), index, report);
          }

          @Override
          public void visitMethodInsn(int opcode, String owner, String methodName,
                                      String methodDescriptor, boolean isInterface) {
            collectClass(owner, index, report);
            if (!isReportOwner(owner)) return;
            String id = owner + "#" + methodName + methodDescriptor;
            report.methodRefs.put(id, report.methodRefs.getOrDefault(id, 0) + 1);
            if (!index.hasClass(owner)) {
              report.missingMethods.put(id, report.missingMethods.getOrDefault(id, 0) + 1);
              report.missingReason.put(id, "class");
            } else if (!index.hasMethod(owner, methodName, methodDescriptor)) {
              report.missingMethods.put(id, report.missingMethods.getOrDefault(id, 0) + 1);
              report.missingReason.put(id, "method");
            }
          }
        };
      }
    };
    new ClassReader(bytes).accept(visitor, ClassReader.SKIP_DEBUG | ClassReader.SKIP_FRAMES);
  }

  private static void collectMethodDescriptor(String descriptor, ClassIndex index, Report report) {
    Type method = Type.getMethodType(descriptor);
    for (Type type : method.getArgumentTypes()) collectType(type, index, report);
    collectType(method.getReturnType(), index, report);
  }

  private static void collectType(Type type, ClassIndex index, Report report) {
    Type current = type;
    while (current.getSort() == Type.ARRAY) current = current.getElementType();
    if (current.getSort() == Type.OBJECT) collectClass(current.getInternalName(), index, report);
  }

  private static boolean isReportOwner(String owner) {
    return isCompatOwner(owner)
        || owner.startsWith("okhttp3/")
        || owner.startsWith("okio/")
        || owner.startsWith("com/google/gson/")
        || owner.startsWith("org/jsoup/");
  }

  private static void collectClass(String owner, ClassIndex index, Report report) {
    if (owner == null || !isReportOwner(owner)) return;
    report.classRefs.put(owner, report.classRefs.getOrDefault(owner, 0) + 1);
    if (!index.hasClass(owner)) {
      report.missingClasses.put(owner, report.missingClasses.getOrDefault(owner, 0) + 1);
    }
  }

  private static java.util.List<Map<String, Object>> classRows(Map<String, Integer> counts) {
    java.util.List<Map.Entry<String, Integer>> rows =
        new java.util.ArrayList<Map.Entry<String, Integer>>(counts.entrySet());
    Collections.sort(rows, new Comparator<Map.Entry<String, Integer>>() {
      @Override
      public int compare(Map.Entry<String, Integer> a, Map.Entry<String, Integer> b) {
        int c = b.getValue().compareTo(a.getValue());
        return c != 0 ? c : a.getKey().compareTo(b.getKey());
      }
    });
    java.util.List<Map<String, Object>> out = new java.util.ArrayList<Map<String, Object>>();
    for (Map.Entry<String, Integer> row : rows) {
      Map<String, Object> item = new LinkedHashMap<String, Object>();
      item.put("class", row.getKey().replace('/', '.'));
      item.put("refs", row.getValue());
      out.add(item);
    }
    return out;
  }

  private static java.util.List<Map<String, Object>> methodRows(final Report report) {
    java.util.List<Map.Entry<String, Integer>> rows =
        new java.util.ArrayList<Map.Entry<String, Integer>>(report.missingMethods.entrySet());
    Collections.sort(rows, new Comparator<Map.Entry<String, Integer>>() {
      @Override
      public int compare(Map.Entry<String, Integer> a, Map.Entry<String, Integer> b) {
        int c = b.getValue().compareTo(a.getValue());
        return c != 0 ? c : a.getKey().compareTo(b.getKey());
      }
    });
    java.util.List<Map<String, Object>> out = new java.util.ArrayList<Map<String, Object>>();
    for (Map.Entry<String, Integer> row : rows) {
      int hash = row.getKey().indexOf('#');
      String owner = hash < 0 ? row.getKey() : row.getKey().substring(0, hash);
      String member = hash < 0 ? "" : row.getKey().substring(hash + 1);
      int open = member.indexOf('(');
      Map<String, Object> item = new LinkedHashMap<String, Object>();
      item.put("class", owner.replace('/', '.'));
      item.put("name", open < 0 ? member : member.substring(0, open));
      item.put("proto", open < 0 ? "" : member.substring(open));
      item.put("refs", row.getValue());
      item.put("reason", report.missingReason.getOrDefault(row.getKey(), "method"));
      out.add(item);
    }
    return out;
  }

  /**
   * Java 源码无法同时声明「同参数、不同返回类型」的方法（如 Context.startService 的
   * void 版和 ComponentName 版），只能由 stubs-gap.jar 在字节码层补。返回 null 与
   * AOSP「没有 ServiceManager / 服务不存在」语义一致，因此允许走替代值（会标 degraded）。
   */
  private static boolean alwaysSafe(String owner, String name, String proto) {
    if (!"android/content/Context".equals(owner)) return false;
    if (!"(Landroid/content/Intent;)Landroid/content/ComponentName;".equals(proto)) return false;
    return "startService".equals(name) || "startForegroundService".equals(name);
  }

  /**
   * 默认值替代是否安全：
   * - void → 安全；
   * - 基本类型 → 0/false，通常安全（最多是空结果）；
   * - 对象/数组 → 只有 UI 路径（view/widget/graphics/text/animation）才安全，
   *   core 的 Context / Uri / os / net / database / provider 必须人工实现，不能返回 null。
   */
  private static boolean safeToSubstitute(String owner, String name, String proto) {
    if (alwaysSafe(owner, name, proto)) return true;
    int sort = org.objectweb.asm.Type.getReturnType(proto).getSort();
    if (sort == org.objectweb.asm.Type.VOID) return true;
    if (sort >= org.objectweb.asm.Type.BOOLEAN && sort <= org.objectweb.asm.Type.DOUBLE) return true;
    if (owner.startsWith("android/net/ssl/")) return false;
    return owner.startsWith("android/view/")
        || owner.startsWith("android/widget/")
        || owner.startsWith("android/graphics/")
        || owner.startsWith("android/animation/")
        || owner.startsWith("android/text/")
        || owner.startsWith("android/app/Activity")
        || owner.startsWith("android/app/Dialog")
        || owner.startsWith("android/app/AlertDialog");
  }

  private static void scanDir(final File dir, final ClassIndex index, final Map<String, Gap> gaps,
                              final Map<String, Gap> unsafe, final boolean includeUnsafe,
                              final int[] scanned, final int[] candidates) throws IOException {
    File[] files = dir.listFiles();
    if (files == null) return;
    for (File file : files) {
      if (file.isDirectory()) {
        scanDir(file, index, gaps, unsafe, includeUnsafe, scanned, candidates);
      } else if (file.getName().endsWith(".class")) {
        scan(bytesOf(file), index, gaps, unsafe, includeUnsafe, scanned, candidates);
      }
    }
  }

  private static void scanJar(final File jar, final ClassIndex index, final Map<String, Gap> gaps,
                              final Map<String, Gap> unsafe, final boolean includeUnsafe,
                              final int[] scanned, final int[] candidates) throws IOException {
    boolean sawClass = false;
    ZipFile zip = new ZipFile(jar);
    try {
      Enumeration<? extends ZipEntry> entries = zip.entries();
      while (entries.hasMoreElements()) {
        ZipEntry entry = entries.nextElement();
        String name = entry.getName();
        if (name.endsWith(".class")) {
          sawClass = true;
          scan(ClassIndex.readAll(zip.getInputStream(entry)), index, gaps, unsafe, includeUnsafe,
              scanned, candidates);
        }
      }
    } finally {
      zip.close();
    }
    if (!sawClass) {
      System.err.println("[gap-scan] 输入里没有 .class（如果是 DEX 伪装 jar，先用 dex2jar 转换）：" + jar);
    }
  }

  private static void scan(byte[] bytes, final ClassIndex index, final Map<String, Gap> gaps,
                           final Map<String, Gap> unsafe, final boolean includeUnsafe,
                           final int[] scanned, final int[] candidates) {
    scanned[0]++;
    final String[] currentClass = new String[1];
    ClassVisitor visitor = new ClassVisitor(ASM9) {
      @Override
      public void visit(int version, int access, String name, String signature,
                        String superName, String[] interfaces) {
        currentClass[0] = name;
      }

      @Override
      public MethodVisitor visitMethod(int access, String name, String descriptor,
                                       String signature, String[] exceptions) {
        return new MethodVisitor(ASM9) {
          @Override
          public void visitMethodInsn(int opcode, String owner, String methodName,
                                      String methodDescriptor, boolean isInterface) {
            if (!isCompatOwner(owner) || !index.hasClass(owner)) return;
            if ("<init>".equals(methodName) || "<clinit>".equals(methodName)) return;
            candidates[0]++;
            if (index.hasMethod(owner, methodName, methodDescriptor)) return;
            Gap gap = new Gap();
            gap.owner = owner;
            gap.name = methodName;
            gap.proto = methodDescriptor;
            gap.isStatic = opcode == INVOKESTATIC;
            gap.opcode = opcodeName(opcode);
            String id = owner + "#" + methodName + methodDescriptor;
            if (includeUnsafe || safeToSubstitute(owner, methodName, methodDescriptor)) {
              gaps.put(id, gap);
            } else {
              unsafe.put(id, gap);
            }
          }
        };
      }
    };
    new ClassReader(bytes).accept(visitor, ClassReader.SKIP_DEBUG | ClassReader.SKIP_FRAMES);
  }

  private static boolean isCompatOwner(String owner) {
    return owner.startsWith("android/")
        || owner.startsWith("androidx/")
        || owner.startsWith("com/github/catvod/")
        || owner.startsWith("dalvik/")
        || owner.startsWith("org/json/");
  }

  private static String opcodeName(int opcode) {
    switch (opcode) {
      case INVOKESTATIC: return "invoke-static";
      case INVOKESPECIAL: return "invoke-direct";
      case INVOKEINTERFACE: return "invoke-interface";
      default: return "invoke-virtual";
    }
  }

  private static byte[] bytesOf(File file) throws IOException {
    return ClassIndex.readAll(new java.io.FileInputStream(file));
  }

  private static String esc(String s) {
    if (s == null) return "";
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
