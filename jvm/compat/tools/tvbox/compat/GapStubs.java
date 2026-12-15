package tvbox.compat;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassVisitor;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.MethodVisitor;
import org.objectweb.asm.Opcodes;

/**
 * 构建期工具：给 stubs.jar 里已有类补上缺失方法，产出 stubs-gap.jar。
 *
 * <p>输入 {@code gaps.json}（由 {@link GapScan} 生成或人工维护）：
 * <pre>
 * {"gaps":[{"class":"android/os/Handler","name":"foo","proto":"()V","static":true}]}
 * </pre>
 *
 * <p>生成的每个方法先调用 {@code tvbox.compat.CompatMissing.report(key)}，再按声明返回类型
 * 返回 null / 0 / false / void。缺口 jar 必须在 classpath 上排在 stubs.jar 之前
 * （见 {@code crates/vbox_jvm/src/runtime.rs}）。
 *
 * <p>跳过规则：
 * <ul>
 *   <li>类不在 stubs.jar（新增类需要人工按 AOSP 写，不能凭空生成）；</li>
 *   <li>构造器 / 静态初始化块；</li>
 *   <li>方法在类、父类或接口链上已经存在（不能覆盖可用实现）；</li>
 *   <li>同一 (class,name,proto) 重复。</li>
 * </ul>
 */
public final class GapStubs implements Opcodes {

  static final class Gap {
    @com.google.gson.annotations.SerializedName("class")
    String owner;
    String name;
    String proto;
    @com.google.gson.annotations.SerializedName("static")
    boolean isStatic;
    String opcode;
  }

  static final class GapList {
    List<Gap> gaps;
  }

  private GapStubs() {}

  public static void main(String[] args) throws Exception {
    if (args.length < 3) {
      System.err.println("用法: GapStubs <stubs.jar> <gaps.json> <out.jar>");
      System.exit(2);
    }
    ClassIndex index = ClassIndex.load(new File(args[0]));
    GapList list = new com.google.gson.Gson().fromJson(readText(new File(args[1])), GapList.class);
    Map<String, List<Gap>> byClass = new LinkedHashMap<String, List<Gap>>();
    if (list != null && list.gaps != null) {
      for (Gap gap : list.gaps) {
        if (gap == null || gap.owner == null || gap.name == null || gap.proto == null) continue;
        gap.owner = gap.owner.replace('.', '/');
        if ("<init>".equals(gap.name) || "<clinit>".equals(gap.name)) continue;
        List<Gap> bucket = byClass.get(gap.owner);
        if (bucket == null) {
          bucket = new ArrayList<Gap>();
          byClass.put(gap.owner, bucket);
        }
        bucket.add(gap);
      }
    }

    int added = 0;
    int skipped = 0;
    List<String> skipDetail = new ArrayList<String>();
    Set<String> seen = new HashSet<String>();
    Set<String> presentClasses = new HashSet<String>();

    ZipFile src = new ZipFile(args[0]);
    try {
      ZipOutputStream out =
          new ZipOutputStream(new java.io.BufferedOutputStream(new java.io.FileOutputStream(args[2])));
      try {
        Enumeration<? extends ZipEntry> entries = src.entries();
        while (entries.hasMoreElements()) {
          ZipEntry entry = entries.nextElement();
          byte[] bytes = readAll(src.getInputStream(entry));
          if (entry.getName().endsWith(".class")) {
            String internal = entry.getName().substring(0, entry.getName().length() - 6);
            List<Gap> gaps = byClass.get(internal);
            if (gaps != null) {
              presentClasses.add(internal);
              PatchResult result = patchClass(bytes, gaps, index, seen, skipDetail);
              bytes = result.bytes;
              added += result.added;
              skipped += result.skipped;
            }
          }
          ZipEntry copy = new ZipEntry(entry.getName());
          copy.setTime(entry.getTime());
          out.putNextEntry(copy);
          out.write(bytes);
          out.closeEntry();
        }
        for (Map.Entry<String, List<Gap>> e : byClass.entrySet()) {
          if (!presentClasses.contains(e.getKey())) {
            if (skipDetail.size() < 20) {
              skipDetail.add(e.getKey() + " (class not in stubs.jar)");
            }
            skipped += e.getValue().size();
          }
        }
      } finally {
        out.close();
      }
    } finally {
      src.close();
    }

    Map<String, Object> summary = new LinkedHashMap<String, Object>();
    summary.put("ok", Boolean.TRUE);
    summary.put("added", Integer.valueOf(added));
    summary.put("skipped", Integer.valueOf(skipped));
    summary.put("patchedClasses", Integer.valueOf(presentClasses.size()));
    summary.put("skippedDetail", skipDetail);
    System.out.println(new com.google.gson.Gson().toJson(summary));
  }

  private static final class PatchResult {
    final byte[] bytes;
    final int added;
    final int skipped;

    PatchResult(byte[] bytes, int added, int skipped) {
      this.bytes = bytes;
      this.added = added;
      this.skipped = skipped;
    }
  }

  private static PatchResult patchClass(byte[] bytes, List<Gap> gaps, ClassIndex index,
                                        Set<String> seen, List<String> skipDetail) {
    final List<Gap> toAdd = new ArrayList<Gap>();
    int skipped = 0;
    for (Gap gap : gaps) {
      String id = gap.owner + "#" + gap.name + gap.proto;
      if (!seen.add(id)) continue;
      if (index.hasMethod(gap.owner, gap.name, gap.proto)) {
        skipped++;
        if (skipDetail.size() < 20) skipDetail.add(id + " (already resolvable)");
        continue;
      }
      toAdd.add(gap);
    }
    if (toAdd.isEmpty()) {
      return new PatchResult(bytes, 0, skipped);
    }

    ClassReader reader = new ClassReader(bytes);
    final ClassWriter writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
    ClassVisitor visitor = new ClassVisitor(ASM9, writer) {
      @Override
      public void visitEnd() {
        for (Gap gap : toAdd) {
          String key = gap.owner.replace('/', '.') + "." + gap.name + gap.proto;
          int access = ACC_PUBLIC;
          if (gap.isStatic) access |= ACC_STATIC;
          MethodVisitor mv = super.visitMethod(access, gap.name, gap.proto, null, null);
          mv.visitCode();
          mv.visitLdcInsn(key);
          mv.visitMethodInsn(INVOKESTATIC, "tvbox/compat/CompatMissing", "report",
              "(Ljava/lang/String;)V", false);
          emitDefaultReturn(mv, gap.proto);
          mv.visitMaxs(0, 0);
          mv.visitEnd();
        }
        super.visitEnd();
      }
    };
    reader.accept(visitor, 0);
    return new PatchResult(writer.toByteArray(), toAdd.size(), skipped);
  }

  private static void emitDefaultReturn(MethodVisitor mv, String proto) {
    org.objectweb.asm.Type ret = org.objectweb.asm.Type.getReturnType(proto);
    switch (ret.getSort()) {
      case org.objectweb.asm.Type.VOID:
        mv.visitInsn(RETURN);
        break;
      case org.objectweb.asm.Type.BOOLEAN:
      case org.objectweb.asm.Type.BYTE:
      case org.objectweb.asm.Type.CHAR:
      case org.objectweb.asm.Type.SHORT:
      case org.objectweb.asm.Type.INT:
        mv.visitInsn(ICONST_0);
        mv.visitInsn(IRETURN);
        break;
      case org.objectweb.asm.Type.LONG:
        mv.visitInsn(LCONST_0);
        mv.visitInsn(LRETURN);
        break;
      case org.objectweb.asm.Type.FLOAT:
        mv.visitInsn(FCONST_0);
        mv.visitInsn(FRETURN);
        break;
      case org.objectweb.asm.Type.DOUBLE:
        mv.visitInsn(DCONST_0);
        mv.visitInsn(DRETURN);
        break;
      default:
        mv.visitInsn(ACONST_NULL);
        mv.visitInsn(ARETURN);
    }
  }

  static String readText(File file) throws IOException {
    return new String(readAll(new FileInputStream(file)), "UTF-8");
  }

  static byte[] readAll(InputStream in) throws IOException {
    try {
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] buf = new byte[8192];
      int n;
      while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
      return out.toByteArray();
    } finally {
      in.close();
    }
  }
}
