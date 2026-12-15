package android.os;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

/**
 * LocaleList stub —— Configuration.getLocales() 的返回类型。
 *
 * <p>AOSP 的 LocaleList 是不可变、去重、至少含一个默认 Locale 的列表；
 * 桌面只支持进程默认 Locale，这里按同样语义构造，供按语言分支的库读取。
 */
public final class LocaleList {

    private static final LocaleList DEFAULT = new LocaleList(Locale.getDefault());
    private static final LocaleList EMPTY = new LocaleList(new Locale[0]);

    private final Locale[] locales;

    public LocaleList(Locale... list) {
        List<Locale> unique = new ArrayList<Locale>();
        if (list != null) {
            for (Locale locale : list) {
                if (locale != null && !unique.contains(locale)) unique.add(locale);
            }
        }
        this.locales = unique.toArray(new Locale[0]);
    }

    public static LocaleList forLanguageTags(String list) {
        if (list == null || list.trim().isEmpty()) return getEmptyLocaleList();
        String[] tags = list.split(",");
        Locale[] out = new Locale[tags.length];
        for (int i = 0; i < tags.length; i++) {
            String tag = tags[i].trim().replace('_', '-');
            out[i] = tag.isEmpty() ? Locale.ROOT : Locale.forLanguageTag(tag);
        }
        return new LocaleList(out);
    }

    public static LocaleList getDefault() {
        return DEFAULT;
    }

    /** AOSP：系统按“最匹配用户偏好”调整后的默认列表；桌面只有一个默认 Locale。 */
    public static LocaleList getAdjustedDefault() {
        return DEFAULT;
    }

    public static LocaleList getEmptyLocaleList() {
        return EMPTY;
    }

    /** AOSP：返回与 supportedLocales 中第一个匹配的 Locale；没有匹配返回 null。 */
    public Locale getFirstMatch(String[] supportedLocales) {
        if (supportedLocales == null) return null;
        for (Locale locale : locales) {
            for (String tag : supportedLocales) {
                if (tag == null) continue;
                Locale candidate = Locale.forLanguageTag(tag.replace('_', '-'));
                if (candidate.equals(locale)
                        || candidate.getLanguage().equals(locale.getLanguage())) {
                    return locale;
                }
            }
        }
        return null;
    }

    public Locale get(int index) {
        return index >= 0 && index < locales.length ? locales[index] : null;
    }

    public int size() {
        return locales.length;
    }

    public boolean isEmpty() {
        return locales.length == 0;
    }

    public int indexOf(Locale locale) {
        for (int i = 0; i < locales.length; i++) {
            if (locales[i].equals(locale)) return i;
        }
        return -1;
    }

    public String toLanguageTags() {
        StringBuilder sb = new StringBuilder();
        for (Locale locale : locales) {
            if (sb.length() > 0) sb.append(',');
            sb.append(locale.toLanguageTag());
        }
        return sb.toString();
    }

    @Override
    public String toString() {
        return Arrays.toString(locales);
    }

    @Override
    public boolean equals(Object other) {
        if (!(other instanceof LocaleList)) return false;
        return Arrays.equals(locales, ((LocaleList) other).locales);
    }

    @Override
    public int hashCode() {
        return Arrays.hashCode(locales);
    }
}
