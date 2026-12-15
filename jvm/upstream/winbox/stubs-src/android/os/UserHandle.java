package android.os;

/**
 * UserHandle stub —— Android 多用户句柄。
 *
 * <p>桌面只有一个用户（userId=0）；保留 AOSP 的常量与构造方式，
 * 让引用它的壳/库能链接，避免 ClassNotFoundException。
 */
public final class UserHandle implements Parcelable {

    public static final UserHandle SYSTEM = new UserHandle(0);
    public static final UserHandle ALL = new UserHandle(-1);
    public static final UserHandle CURRENT = new UserHandle(-2);
    public static final UserHandle CURRENT_OR_SELF = new UserHandle(-3);

    public static final int USER_NULL = -10000;

    public static final Parcelable.Creator<UserHandle> CREATOR =
            new Parcelable.Creator<UserHandle>() {
                @Override
                public UserHandle createFromParcel(Parcel source) {
                    return new UserHandle(source.readInt());
                }

                @Override
                public UserHandle[] newArray(int size) {
                    return new UserHandle[size];
                }
            };

    private final int userId;

    public UserHandle(int userId) {
        this.userId = userId;
    }

    public int getUserId() {
        return userId;
    }

    public int getIdentifier() {
        return userId;
    }

    public static UserHandle of(int userId) {
        return userId == 0 ? SYSTEM : new UserHandle(userId);
    }

    public static int myUserId() {
        return 0;
    }

    public static UserHandle getCurrentUser() {
        return SYSTEM;
    }

    public static int getUserId(int uid) {
        return 0;
    }

    public static int getUid(int userId, int appId) {
        return appId;
    }

    @Override
    public int describeContents() {
        return 0;
    }

    @Override
    public void writeToParcel(Parcel dest, int flags) {
        dest.writeInt(userId);
    }

    @Override
    public boolean equals(Object other) {
        return other instanceof UserHandle && ((UserHandle) other).userId == userId;
    }

    @Override
    public int hashCode() {
        return userId;
    }

    @Override
    public String toString() {
        return "UserHandle{" + userId + "}";
    }
}
