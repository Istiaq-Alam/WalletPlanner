import 'package:flutter/material.dart';

/// Native offline card shown when the first WebView load fails with no cache.
class OfflineScreen extends StatelessWidget {
  const OfflineScreen({
    super.key,
    required this.online,
    required this.onRetry,
    required this.onScanCard,
    required this.scanning,
    required this.scanResult,
    required this.scanSupported,
  });

  final bool online;
  final VoidCallback onRetry;
  final VoidCallback onScanCard;
  final bool scanning;
  final Map<String, dynamic>? scanResult;
  final bool scanSupported;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final surface = isDark ? const Color(0xFF19211E) : Colors.white;
    final border = isDark ? const Color(0xFF26312D) : const Color(0xFFE8ECEA);
    final textPrimary = isDark
        ? const Color(0xFFF1F5F3)
        : const Color(0xFF1E2422);
    final textSecondary = isDark
        ? const Color(0xFF9EABA5)
        : const Color(0xFF64706B);
    final accent = isDark ? const Color(0xFF14B892) : const Color(0xFF078A6E);
    final scanText = _scanSummary(scanResult);

    return Container(
      color: Theme.of(context).scaffoldBackgroundColor,
      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 16),
      child: Center(
        child: SingleChildScrollView(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 480),
            child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 64,
                height: 64,
                decoration: BoxDecoration(
                  color: isDark
                      ? const Color(0xFF16362E)
                      : const Color(0xFFE7F6F2),
                  borderRadius: BorderRadius.circular(18),
                ),
                child: Icon(Icons.wifi_off_rounded, color: accent, size: 30),
              ),
              const SizedBox(height: 20),
              Text(
                online ? 'WalletPlanner could not load' : 'You are offline',
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: textPrimary,
                  fontSize: 22,
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.4,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                online
                    ? 'Check your connection and try again. Your saved data stays on this device.'
                    : 'WalletPlanner needs one online visit first. After that, your ledger works offline.',
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: textSecondary,
                  fontSize: 14,
                  height: 1.45,
                ),
              ),
              const SizedBox(height: 24),
              SizedBox(
                width: double.infinity,
                height: 48,
                child: FilledButton.icon(
                  onPressed: onRetry,
                  style: FilledButton.styleFrom(
                    backgroundColor: accent,
                    foregroundColor: Colors.white,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                  icon: const Icon(Icons.refresh_rounded, size: 20),
                  label: const Text(
                    'Retry',
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                  ),
                ),
              ),
              if (scanSupported) ...[
                const SizedBox(height: 16),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(
                    color: surface,
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(color: border),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Icon(
                            Icons.contactless_rounded,
                            color: accent,
                            size: 22,
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              'Scan MRT Card Offline',
                              style: TextStyle(
                                color: textPrimary,
                                fontSize: 15,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 6),
                      Text(
                        'Read your MRT Pass or Rapid Pass balance without the network.',
                        style: TextStyle(
                          color: textSecondary,
                          fontSize: 13,
                          height: 1.4,
                        ),
                      ),
                      const SizedBox(height: 12),
                      SizedBox(
                        width: double.infinity,
                        height: 44,
                        child: OutlinedButton.icon(
                          onPressed: scanning ? null : onScanCard,
                          style: OutlinedButton.styleFrom(
                            foregroundColor: accent,
                            side: BorderSide(
                              color: accent.withValues(alpha: 0.45),
                            ),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(12),
                            ),
                          ),
                          icon: scanning
                              ? SizedBox(
                                  width: 16,
                                  height: 16,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: accent,
                                  ),
                                )
                              : const Icon(Icons.nfc_rounded, size: 19),
                          label: Text(
                            scanning
                                ? 'Hold your card on the phone...'
                                : 'Scan MRT Card',
                            style: const TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ),
                      if (scanText.isNotEmpty) ...[
                        const SizedBox(height: 12),
                        Text(
                          scanText,
                          style: TextStyle(
                            color: scanText.startsWith('Card:')
                                ? textPrimary
                                : const Color(0xFFDC2626),
                            fontSize: 13,
                            height: 1.4,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ],
          ),
          ),
        ),
      ),
    );
  }

  String _scanSummary(Map<String, dynamic>? result) {
    if (result == null) return '';
    final error = result['error'];
    if (error != null) {
      return switch (error.toString()) {
        'disabled' => 'NFC is off. Turn it on in phone settings.',
        'timeout' => 'No card answered. Hold the card steady and try again.',
        'removed' => 'Card moved too fast. Hold it steady for one second.',
        'unsupported' => 'This device cannot read FeliCa cards.',
        _ => 'Could not read the card. Try again.',
      };
    }
    final balance = result['balanceBdt'];
    final idm = result['idm']?.toString() ?? '';
    final trips = result['trips'] is List
        ? (result['trips'] as List).length
        : 0;
    final parts = <String>[];
    if (balance != null) parts.add('Balance BDT $balance');
    if (idm.isNotEmpty) parts.add('ID $idm');
    parts.add('$trips trips read');
    return 'Card: ${parts.join(' · ')}';
  }
}
