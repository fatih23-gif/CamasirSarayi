# Tersine muhendislige karsi R8 karartma ve kucultme kurallari
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# ViewBinding siniflarini koru
-keep class com.camasirsarayi.app.databinding.** { *; }

# Cronet yerel (JNI) cagrilari ve callback siniflarini koru
-keep class org.chromium.net.** { *; }
-dontwarn org.chromium.net.**

# Release surumde debug log ciktilarini temizle
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
    public static int i(...);
}
