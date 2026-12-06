# Keep empty rules cleanly for debug/release builds without stripping bridge methods
-keepclassmembers class com.panlauncher.mobile.PanAndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}
