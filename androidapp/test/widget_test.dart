import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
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
}
