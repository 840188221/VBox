package tvbox.compat;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassVisitor;
import org.objectweb.asm.MethodVisitor;
import org.objectweb.asm.Opcodes;

/**
 * stubs.jar 的类/方法索引：判断某个方法在类、父类或接口链上是否已经可解析。
 *
 * <p>缺口生成必须避免「父类已经实现、却被子类覆盖成默认值」——那会把本来能工作的
 * 继承方法换成降级替代值。
 */
final class ClassIndex {

  static final class Info {
    String superName;
    String[] interfaces;
    int access;
    final Set<String> methods = new HashSet<String>();
  }

  private final Map<String, byte[]> classes;
  private final Map<String, Info> cache = new HashMap<String, Info>();

  private ClassIndex(Map<String, byte[]> classes) {
    this.classes = classes;
  }

  static ClassIndex load(File jar) throws IOException {
    return load(java.util.Collections.singletonList(jar));
  }

  static ClassIndex load(Iterable<File> jars) throws IOException {
    Map<String, byte[]> classes = new HashMap<String, byte[]>();
    for (File jar : jars) {
      ZipFile zip = new ZipFile(jar);
      try {
        Enumeration<? extends ZipEntry> entries = zip.entries();
        while (entries.hasMoreElements()) {
          ZipEntry entry = entries.nextElement();
          String name = entry.getName();
          if (!name.endsWith(".class")) continue;
          // 先加载的优先（stubs 在 libs 前）：同名类以 stubs 为准。
          classes.putIfAbsent(
              name.substring(0, name.length() - 6), readAll(zip.getInputStream(entry)));
        }
      } finally {
        zip.close();
      }
    }
    return new ClassIndex(classes);
  }

  boolean hasClass(String internalName) {
    return classes.containsKey(internalName);
  }

  byte[] bytes(String internalName) {
    return classes.get(internalName);
  }

  boolean hasMethod(String owner, String name, String proto) {
    return hasMethod(owner, name, proto, new HashSet<String>());
  }

  private boolean hasMethod(String owner, String name, String proto, Set<String> visited) {
    if (owner == null || !visited.add(owner)) return false;
    Info info = info(owner);
    if (info == null) return false;
    if (info.methods.contains(name + proto)) return true;
    if (info.superName != null && hasMethod(info.superName, name, proto, visited)) return true;
    if (info.interfaces != null) {
      for (String itf : info.interfaces) {
        if (hasMethod(itf, name, proto, visited)) return true;
      }
    }
    return false;
  }

  private Info info(String internalName) {
    if (cache.containsKey(internalName)) return cache.get(internalName);
    byte[] bytes = classes.get(internalName);
    if (bytes == null) {
      cache.put(internalName, null);
      return null;
    }
    final Info info = new Info();
    ClassReader reader = new ClassReader(bytes);
    info.superName = reader.getSuperName();
    info.interfaces = reader.getInterfaces();
    info.access = reader.getAccess();
    reader.accept(new ClassVisitor(Opcodes.ASM9) {
      @Override
      public MethodVisitor visitMethod(int access, String name, String descriptor,
                                       String signature, String[] exceptions) {
        info.methods.add(name + descriptor);
        return null;
      }
    }, ClassReader.SKIP_CODE | ClassReader.SKIP_DEBUG | ClassReader.SKIP_FRAMES);
    cache.put(internalName, info);
    return info;
  }

  static byte[] readAll(InputStream in) throws IOException {
    try {
      java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
      byte[] buf = new byte[8192];
      int n;
      while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
      return out.toByteArray();
    } finally {
      in.close();
    }
  }
}
