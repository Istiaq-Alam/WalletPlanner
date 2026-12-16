# WalletPlanner native FeliCa reader and its MethodChannel entry point.
-keep class dev.pages.walletplanner.MainActivity { *; }
-keep class dev.pages.walletplanner.MrtFelicaReader { *; }

# flutter_inappwebview keeps JavaScript handlers and WebView callbacks.
-keep class com.pichillilorenzo.flutter_inappwebview_android.** { *; }
-keep class com.pichillilorenzo.flutter_inappwebview_platform_interface.** { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Flutter embedding classes used by plugins.
-keep class io.flutter.app.** { *; }
-keep class io.flutter.plugin.** { *; }
-keep class io.flutter.util.** { *; }
-keep class io.flutter.view.** { *; }
-keep class io.flutter.** { *; }
-keep class io.flutter.plugins.** { *; }

-dontwarn io.flutter.embedding.**
