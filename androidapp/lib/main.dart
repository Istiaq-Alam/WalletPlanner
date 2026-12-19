import 'dart:io' show Platform;

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'screens/webview_shell.dart';
import 'services/push_service.dart';

const Color kMintCanvas = Color(0xFFF6F8F7);
const Color kMintEmerald = Color(0xFF078A6E);
const Color kForestCanvas = Color(0xFF0F1412);

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  if (Platform.isAndroid || Platform.isIOS) {
    FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);
  }
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  final isDark =
      WidgetsBinding.instance.platformDispatcher.platformBrightness ==
      Brightness.dark;
  SystemChrome.setSystemUIOverlayStyle(
    SystemUiOverlayStyle(
      statusBarColor: Colors.transparent,
      statusBarIconBrightness: isDark ? Brightness.light : Brightness.dark,
      statusBarBrightness: isDark ? Brightness.dark : Brightness.light,
      systemNavigationBarColor: isDark ? kForestCanvas : kMintCanvas,
      systemNavigationBarIconBrightness: isDark
          ? Brightness.light
          : Brightness.dark,
    ),
  );
  runApp(const WalletPlannerApp());
}

class WalletPlannerApp extends StatelessWidget {
  const WalletPlannerApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'WalletPlanner',
      debugShowCheckedModeBanner: false,
      themeMode: ThemeMode.system,
      theme: ThemeData(
        useMaterial3: true,
        fontFamily: 'Manrope',
        scaffoldBackgroundColor: kMintCanvas,
        colorScheme: ColorScheme.fromSeed(
          seedColor: kMintEmerald,
          brightness: Brightness.light,
          surface: Colors.white,
          primary: kMintEmerald,
        ),
      ),
      darkTheme: ThemeData(
        useMaterial3: true,
        fontFamily: 'Manrope',
        scaffoldBackgroundColor: kForestCanvas,
        colorScheme: ColorScheme.fromSeed(
          seedColor: kMintEmerald,
          brightness: Brightness.dark,
          surface: const Color(0xFF19211E),
          primary: const Color(0xFF14B892),
        ),
      ),
      home: const WebViewShell(),
    );
  }
}
