import 'dart:ui';

import 'package:flutter/material.dart';

import '../theme/native_palette.dart';

/// Themed confirmation dialog for native Android and iOS screens.
Future<bool?> showAppConfirmDialog(
  BuildContext context, {
  required NativePalette palette,
  required IconData icon,
  required String title,
  required String message,
  required String cancelLabel,
  required String confirmLabel,
}) {
  return showDialog<bool>(
    context: context,
    barrierColor: palette.overlay,
    builder: (dialogContext) => AppConfirmDialog(
      palette: palette,
      icon: icon,
      title: title,
      message: message,
      cancelLabel: cancelLabel,
      confirmLabel: confirmLabel,
    ),
  );
}

class AppConfirmDialog extends StatelessWidget {
  const AppConfirmDialog({
    super.key,
    required this.palette,
    required this.icon,
    required this.title,
    required this.message,
    required this.cancelLabel,
    required this.confirmLabel,
  });

  final NativePalette palette;
  final IconData icon;
  final String title;
  final String message;
  final String cancelLabel;
  final String confirmLabel;

  @override
  Widget build(BuildContext context) {
    final isGlass = palette.skin == 'liquidglass';
    final isVertex = palette.skin == 'vertexone';
    final radius = isVertex ? 14.0 : 26.0;
    final buttonShape = isVertex
        ? RoundedRectangleBorder(borderRadius: BorderRadius.circular(10))
        : const StadiumBorder();
    final cardColor = isGlass
        ? palette.surface.withValues(alpha: palette.isDark ? 0.82 : 0.88)
        : palette.surface;

    Widget surface = Container(
      decoration: BoxDecoration(
        color: cardColor,
        border: Border.all(
          color: Color.alphaBlend(
            palette.accent.withValues(alpha: 0.18),
            palette.border,
          ),
          width: 1,
        ),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            height: 4,
            decoration: BoxDecoration(
              gradient: LinearGradient(
                colors: [palette.accentBright, palette.accent],
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(22, 22, 22, 18),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      width: 46,
                      height: 46,
                      decoration: BoxDecoration(
                        color: palette.accentWeak,
                        borderRadius: BorderRadius.circular(
                          isVertex ? 10 : 15,
                        ),
                      ),
                      child: Icon(icon, color: palette.accent, size: 22),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            title,
                            style: TextStyle(
                              color: palette.text,
                              fontSize: 20,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -0.3,
                              height: 1.2,
                            ),
                          ),
                          const SizedBox(height: 6),
                          Text(
                            message,
                            style: TextStyle(
                              color: palette.textSecondary,
                              fontSize: 14,
                              height: 1.45,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 24),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    TextButton(
                      onPressed: () => Navigator.of(context).pop(false),
                      style: TextButton.styleFrom(
                        foregroundColor: palette.accentStrong,
                        minimumSize: const Size(84, 46),
                        padding: const EdgeInsets.symmetric(horizontal: 18),
                        shape: buttonShape,
                        textStyle: const TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      child: Text(cancelLabel),
                    ),
                    const SizedBox(width: 8),
                    FilledButton(
                      onPressed: () => Navigator.of(context).pop(true),
                      style: FilledButton.styleFrom(
                        backgroundColor: palette.accent,
                        foregroundColor: palette.accentContrast,
                        minimumSize: const Size(96, 46),
                        padding: const EdgeInsets.symmetric(horizontal: 22),
                        shape: buttonShape,
                        elevation: 0,
                        textStyle: const TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      child: Text(confirmLabel),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );

    if (isGlass) {
      surface = BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 24, sigmaY: 24),
        child: surface,
      );
    }

    return Dialog(
      backgroundColor: Colors.transparent,
      surfaceTintColor: Colors.transparent,
      shadowColor: Colors.transparent,
      elevation: 0,
      insetPadding: const EdgeInsets.symmetric(horizontal: 24, vertical: 24),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 420),
        child: Container(
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(radius),
            boxShadow: [
              BoxShadow(
                color: palette.accent.withValues(
                  alpha: palette.isDark ? 0.22 : 0.18,
                ),
                blurRadius: 36,
                spreadRadius: 1,
                offset: const Offset(0, 14),
              ),
              BoxShadow(
                color: Colors.black.withValues(
                  alpha: palette.isDark ? 0.36 : 0.12,
                ),
                blurRadius: 28,
                offset: const Offset(0, 10),
              ),
            ],
          ),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(radius),
            child: surface,
          ),
        ),
      ),
    );
  }
}
