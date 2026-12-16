import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'screens/webview_shell.dart';

const Color kMintCanvas = Color(0xFFF6F8F7);
const Color kMintEmerald = Color(0xFF078A6E);
const Color kForestCanvas = Color(0xFF0F1412);

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  SystemChrome.setSystemUIOverlayStyle(
    const SystemUiOverlayStyle(
      statusBarColor: Colors.transparent,
      statusBarIconBrightness: Brightness.dark,
      statusBarBrightness: Brightness.light,
      systemNavigationBarColor: kMintCanvas,
      systemNavigationBarIconBrightness: Brightness.dark,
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
