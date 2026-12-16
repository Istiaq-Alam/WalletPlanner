import 'package:flutter/material.dart';

/// Colors and skin that the native app UI takes from the web app.
///
/// The web app owns the theme, accent color and skin. Native screens read the
/// computed CSS variables so dialogs and messages match the page behind them.
class NativePalette {
  const NativePalette({
    required this.isDark,
    required this.skin,
    required this.surface,
    required this.text,
    required this.textSecondary,
    required this.border,
    required this.accent,
    required this.accentStrong,
    required this.accentBright,
    required this.accentWeak,
    required this.accentContrast,
    required this.overlay,
  });

  final bool isDark;
  final String skin;
  final Color surface;
  final Color text;
  final Color textSecondary;
  final Color border;
  final Color accent;
  final Color accentStrong;
  final Color accentBright;
  final Color accentWeak;
  final Color accentContrast;
  final Color overlay;

  factory NativePalette.fallback(Brightness brightness) {
    final dark = brightness == Brightness.dark;
    return NativePalette(
      isDark: dark,
      skin: 'classic',
      surface: dark ? const Color(0xFF19211E) : Colors.white,
      text: dark ? const Color(0xFFF1F5F3) : const Color(0xFF1E2422),
      textSecondary: dark
          ? const Color(0xFF9EABA5)
          : const Color(0xFF64706B),
      border: dark ? const Color(0xFF26312D) : const Color(0xFFE8ECEA),
      accent: dark ? const Color(0xFF14B892) : const Color(0xFF078A6E),
      accentStrong: dark ? const Color(0xFF0E9E7C) : const Color(0xFF056B55),
      accentBright: dark ? const Color(0xFF5FE0C2) : const Color(0xFF00C698),
      accentWeak: dark ? const Color(0xFF16362E) : const Color(0xFFE7F6F2),
      accentContrast: dark ? const Color(0xFF06110D) : Colors.white,
      overlay: dark ? const Color(0x990A0F0D) : const Color(0x73111815),
    );
  }

  factory NativePalette.fromWeb(
    Map<String, dynamic> data,
    Brightness fallbackBrightness,
  ) {
    final darkValue = data['dark'];
    final isDark = darkValue is bool
        ? darkValue
        : fallbackBrightness == Brightness.dark;
    final base = NativePalette.fallback(
      isDark ? Brightness.dark : Brightness.light,
    );
    final skinValue = data['skin']?.toString().trim() ?? '';
    return NativePalette(
      isDark: isDark,
      skin: skinValue.isEmpty ? base.skin : skinValue,
      surface: parseCssColor(data['surface']) ?? base.surface,
      text: parseCssColor(data['text']) ?? base.text,
      textSecondary:
          parseCssColor(data['textSecondary']) ?? base.textSecondary,
      border: parseCssColor(data['border']) ?? base.border,
      accent: parseCssColor(data['accent']) ?? base.accent,
      accentStrong: parseCssColor(data['accentStrong']) ?? base.accentStrong,
      accentBright: parseCssColor(data['accentBright']) ?? base.accentBright,
      accentWeak: parseCssColor(data['accentWeak']) ?? base.accentWeak,
      accentContrast:
          parseCssColor(data['accentContrast']) ?? base.accentContrast,
      overlay: parseCssColor(data['overlay']) ?? base.overlay,
    );
  }

  static Color? parseCssColor(dynamic value) {
    if (value == null) return null;
    var raw = value.toString().trim().toLowerCase();
    if (raw.isEmpty) return null;
    if (raw.startsWith('#')) {
      var hex = raw.substring(1);
      if (hex.length == 3) {
        hex = hex.split('').map((char) => '$char$char').join();
      }
      if (hex.length == 6) {
        final parsed = int.tryParse('ff$hex', radix: 16);
        return parsed == null ? null : Color(parsed);
      }
      if (hex.length == 8) {
        final rgb = hex.substring(0, 6);
        final alpha = hex.substring(6, 8);
        final parsed = int.tryParse('$alpha$rgb', radix: 16);
        return parsed == null ? null : Color(parsed);
      }
      return null;
    }
    final match = RegExp(r'rgba?\(([^)]+)\)').firstMatch(raw);
    if (match == null) return null;
    final parts = match.group(1)!.split(',').map((part) => part.trim()).toList();
    if (parts.length < 3) return null;
    int channel(String part) =>
        (double.tryParse(part) ?? 0).round().clamp(0, 255);
    final alpha = parts.length >= 4
        ? ((double.tryParse(parts[3]) ?? 1) * 255).round().clamp(0, 255)
        : 255;
    return Color.fromARGB(
      alpha,
      channel(parts[0]),
      channel(parts[1]),
      channel(parts[2]),
    );
  }
}
