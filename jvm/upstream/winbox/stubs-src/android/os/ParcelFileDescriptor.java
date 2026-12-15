package android.os;

import java.io.File;
import java.io.FileDescriptor;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.RandomAccessFile;

/**
 * ParcelFileDescriptor stub —— ContentResolver.openFileDescriptor 的返回类型。
 *
 * <p>桌面没有 Binder/文件描述符传递，但 `file://` 仍可真实打开。
 * content:// 由调用方拿到 null（宿主没有 ContentProvider），与 AOSP 找不到 provider 的语义一致。
 */
public class ParcelFileDescriptor implements java.io.Closeable {

    public static final int MODE_READ_ONLY = 0x10000000;
    public static final int MODE_WRITE_ONLY = 0x20000000;
    public static final int MODE_READ_WRITE = 0x30000000;
    public static final int MODE_CREATE = 0x80000000;
    public static final int MODE_TRUNCATE = 0x40000000;
    /** AOSP 的 append 标志（与 access mode 位分离）。 */
    public static final int MODE_APPEND = 0x00020000;

    private final FileDescriptor fd;
    private final java.io.Closeable owner;

    public ParcelFileDescriptor(FileDescriptor fd) {
        this(fd, null);
    }

    private ParcelFileDescriptor(FileDescriptor fd, java.io.Closeable owner) {
        this.fd = fd;
        this.owner = owner;
    }

    public static ParcelFileDescriptor open(File file, int mode) throws FileNotFoundException {
        if (file == null) throw new FileNotFoundException("null file");
        int access = mode & 0x30000000;
        boolean append = (mode & MODE_APPEND) != 0;
        try {
            if (access == MODE_READ_WRITE) {
                RandomAccessFile raf = new RandomAccessFile(file, "rw");
                return new ParcelFileDescriptor(raf.getFD(), raf);
            }
            if (access == MODE_READ_ONLY) {
                FileInputStream in = new FileInputStream(file);
                return new ParcelFileDescriptor(in.getFD(), in);
            }
            File parent = file.getParentFile();
            if (parent != null) parent.mkdirs();
            FileOutputStream out = new FileOutputStream(file, append);
            return new ParcelFileDescriptor(out.getFD(), out);
        } catch (java.io.IOException e) {
            throw new FileNotFoundException(file + ": " + e.getMessage());
        }
    }

    public static int parseMode(String mode) {
        if (mode == null || mode.isEmpty()) return MODE_READ_ONLY;
        if ("r".equals(mode)) return MODE_READ_ONLY;
        if ("w".equals(mode) || "wt".equals(mode)) {
            return MODE_WRITE_ONLY | MODE_CREATE | MODE_TRUNCATE;
        }
        if ("wa".equals(mode)) return MODE_WRITE_ONLY | MODE_CREATE | MODE_APPEND;
        if ("rw".equals(mode)) return MODE_READ_WRITE | MODE_CREATE;
        if ("rwt".equals(mode)) return MODE_READ_WRITE | MODE_CREATE | MODE_TRUNCATE;
        return MODE_READ_ONLY;
    }

    public FileDescriptor getFileDescriptor() {
        return fd;
    }

    public long getStatSize() {
        return -1;
    }

    @Override
    public void close() throws java.io.IOException {
        if (owner != null) owner.close();
    }

    @Override
    public String toString() {
        return "ParcelFileDescriptor{" + fd + "}";
    }
}
