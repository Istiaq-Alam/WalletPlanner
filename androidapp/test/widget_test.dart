import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:walletplanner/theme/native_palette.dart';
import 'package:walletplanner/widgets/app_dialog.dart';
import 'package:walletplanner/widgets/offline_loading_screen.dart';
import 'package:walletplanner/widgets/offline_screen.dart';

void main() {
  testWidgets('offline screen retries and offers card scan', (tester) async {
    var retried = false;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: OfflineScreen(
            online: false,
            onRetry: () => retried = true,
            onScanCard: () {},
            scanning: false,
            scanResult: null,
            scanSupported: true,
          ),
        ),
      ),
    );

    expect(find.text('You are offline'), findsOneWidget);
    expect(find.text('Scan MRT Card Offline'), findsOneWidget);

    await tester.tap(find.text('Retry'));
    expect(retried, isTrue);
  });

  testWidgets('offline loading screen shows a circle loader', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(body: OfflineLoadingScreen()),
      ),
    );

    expect(find.text('Offline mode is loading'), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
  });

  test('native palette parses web CSS colors', () {
    expect(NativePalette.parseCssColor('#078A6E'), const Color(0xFF078A6E));
    expect(
      NativePalette.parseCssColor('rgba(17, 24, 21, 0.45)'),
      const Color(0x73111815),
    );
    final palette = NativePalette.fromWeb(
      <String, dynamic>{
        'dark': false,
        'skin': 'liquidglass',
        'accent': '#1a6fe0',
        'surface': '#FFFFFF',
      },
      Brightness.dark,
    );
    expect(palette.isDark, isFalse);
    expect(palette.skin, 'liquidglass');
    expect(palette.accent, const Color(0xFF1A6FE0));
  });

  testWidgets('app dialog shows themed actions', (tester) async {
    final palette = NativePalette.fallback(Brightness.light);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: AppConfirmDialog(
            palette: palette,
            icon: Icons.power_settings_new_rounded,
            title: 'Close WalletPlanner?',
            message: 'Your data stays saved on this device.',
            cancelLabel: 'Stay',
            confirmLabel: 'Close',
          ),
        ),
      ),
    );

    expect(find.text('Close WalletPlanner?'), findsOneWidget);
    expect(find.text('Stay'), findsOneWidget);
    expect(find.text('Close'), findsOneWidget);
  });
}
