import 'package:flutter/material.dart';

/// Native loading screen shown while the cached offline web app opens.
class OfflineLoadingScreen extends StatelessWidget {
  const OfflineLoadingScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final background = Theme.of(context).scaffoldBackgroundColor;
    final accent = isDark ? const Color(0xFF14B892) : const Color(0xFF078A6E);
    final textPrimary = isDark
        ? const Color(0xFFF1F5F3)
        : const Color(0xFF1E2422);
    final textSecondary = isDark
        ? const Color(0xFF9EABA5)
        : const Color(0xFF64706B);

    return ColoredBox(
      color: background,
      child: Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 24),
          child: Semantics(
            label: 'Offline mode is loading',
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                SizedBox(
                  width: 68,
                  height: 68,
                  child: Stack(
                    alignment: Alignment.center,
                    children: [
                      Container(
                        width: 68,
                        height: 68,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: accent.withValues(alpha: isDark ? 0.12 : 0.08),
                        ),
                      ),
                      SizedBox(
                        width: 44,
                        height: 44,
                        child: CircularProgressIndicator(
                          strokeWidth: 3,
                          color: accent,
                          backgroundColor: accent.withValues(alpha: 0.18),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 22),
                Text(
                  'Offline mode is loading',
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    color: textPrimary,
                    fontSize: 20,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.3,
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  'Opening your saved data on this device.',
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    color: textSecondary,
                    fontSize: 14,
                    height: 1.45,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
