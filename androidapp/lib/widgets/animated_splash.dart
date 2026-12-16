import 'dart:math' as math;

import 'package:flutter/material.dart';

/// Native launch animation for the Android app.
///
/// The real app icon appears first, then the app name swipes in with a glossy
/// highlight sweep. The web app splash is hidden inside the WebView, so this is
/// the only splash the Android user sees.
class AnimatedSplash extends StatefulWidget {
  const AnimatedSplash({super.key, required this.onFinished});

  final VoidCallback onFinished;

  @override
  State<AnimatedSplash> createState() => _AnimatedSplashState();
}

class _AnimatedSplashState extends State<AnimatedSplash>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller;
  late final Animation<double> _iconScale;
  late final Animation<double> _iconFade;
  late final Animation<Offset> _nameSlide;
  late final Animation<double> _nameFade;
  late final Animation<double> _tagFade;
  late final Animation<double> _barFade;

  @override
  void initState() {
    super.initState();
    _controller = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1900),
    );
    _iconScale = Tween<double>(begin: 0.72, end: 1.0).animate(
      CurvedAnimation(
        parent: _controller,
        curve: const Interval(0.0, 0.45, curve: Curves.easeOutBack),
      ),
    );
    _iconFade = CurvedAnimation(
      parent: _controller,
      curve: const Interval(0.0, 0.28, curve: Curves.easeOut),
    );
    _nameSlide = Tween<Offset>(
      begin: const Offset(0.38, 0),
      end: Offset.zero,
    ).animate(
      CurvedAnimation(
        parent: _controller,
        curve: const Interval(0.30, 0.72, curve: Curves.easeOutCubic),
      ),
    );
    _nameFade = CurvedAnimation(
      parent: _controller,
      curve: const Interval(0.30, 0.58, curve: Curves.easeOut),
    );
    _tagFade = CurvedAnimation(
      parent: _controller,
      curve: const Interval(0.55, 0.85, curve: Curves.easeOut),
    );
    _barFade = CurvedAnimation(
      parent: _controller,
      curve: const Interval(0.45, 0.75, curve: Curves.easeOut),
    );
    _controller.addStatusListener((status) {
      if (status == AnimationStatus.completed) widget.onFinished();
    });
    _controller.forward();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final background = isDark
        ? const Color(0xFF0F1412)
        : const Color(0xFFF6F8F7);
    final accent = isDark ? const Color(0xFF14B892) : const Color(0xFF078A6E);
    final textColor = isDark ? Colors.white : const Color(0xFF0B1F1A);
    final highlight = isDark
        ? const Color(0xFF9BFFE8)
        : const Color(0xFF7FE7D0);

    return ColoredBox(
      color: background,
      child: Stack(
        fit: StackFit.expand,
        children: [
          Positioned(
            top: -90,
            left: -80,
            child: _GlowBlob(
              size: 320,
              color: accent.withValues(alpha: isDark ? 0.22 : 0.16),
            ),
          ),
          Positioned(
            bottom: -90,
            right: -80,
            child: _GlowBlob(
              size: 300,
              color: const Color(
                0xFF1A6FE0,
              ).withValues(alpha: isDark ? 0.18 : 0.12),
            ),
          ),
          Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                AnimatedBuilder(
                  animation: _controller,
                  builder: (context, child) {
                    final pulse =
                        0.5 + 0.5 * math.sin(_controller.value * math.pi * 2);
                    return FadeTransition(
                      opacity: _iconFade,
                      child: ScaleTransition(
                        scale: _iconScale,
                        child: Container(
                          width: 104,
                          height: 104,
                          decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(28),
                            boxShadow: [
                              BoxShadow(
                                color: accent.withValues(
                                  alpha: 0.35 + 0.15 * pulse,
                                ),
                                blurRadius: 38 + 10 * pulse,
                                spreadRadius: 4 + 4 * pulse,
                              ),
                              BoxShadow(
                                color: Colors.black.withValues(
                                  alpha: isDark ? 0.35 : 0.14,
                                ),
                                blurRadius: 22,
                                offset: const Offset(0, 12),
                              ),
                            ],
                          ),
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(28),
                            child: Image.asset(
                              'assets/icon/app_icon.png',
                              fit: BoxFit.cover,
                              filterQuality: FilterQuality.high,
                            ),
                          ),
                        ),
                      ),
                    );
                  },
                ),
                const SizedBox(height: 26),
                FadeTransition(
                  opacity: _nameFade,
                  child: SlideTransition(
                    position: _nameSlide,
                    child: AnimatedBuilder(
                      animation: _controller,
                      builder: (context, child) {
                        final t = _controller.value;
                        final begin = Alignment(-1.6 + 2.8 * t, -0.2);
                        final end = Alignment(-0.6 + 2.8 * t, 0.2);
                        return ShaderMask(
                          blendMode: BlendMode.srcIn,
                          shaderCallback: (bounds) => LinearGradient(
                            begin: begin,
                            end: end,
                            colors: [textColor, highlight, textColor],
                            stops: const [0.0, 0.5, 1.0],
                          ).createShader(bounds),
                          child: child,
                        );
                      },
                      child: const Text(
                        'WalletPlanner',
                        style: TextStyle(
                          fontSize: 31,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.8,
                          color: Colors.white,
                          height: 1.0,
                        ),
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 10),
                FadeTransition(
                  opacity: _tagFade,
                  child: Text(
                    'YOUR MONEY, IN ORDER',
                    style: TextStyle(
                      fontSize: 11.5,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 1.6,
                      color: isDark
                          ? const Color(0xFF9EABA5)
                          : const Color(0xFF64706B),
                    ),
                  ),
                ),
                const SizedBox(height: 30),
                FadeTransition(
                  opacity: _barFade,
                  child: SizedBox(
                    width: 118,
                    height: 3,
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(99),
                      child: ColoredBox(
                        color: textColor.withValues(alpha: 0.10),
                        child: AnimatedBuilder(
                          animation: _controller,
                          builder: (context, child) {
                            final t = _controller.value;
                            return Align(
                              alignment: Alignment(-1.0 + 2.0 * t, 0),
                              child: FractionallySizedBox(
                                widthFactor: 0.42,
                                heightFactor: 1,
                                child: DecoratedBox(
                                  decoration: BoxDecoration(
                                    gradient: LinearGradient(
                                      colors: [
                                        accent.withValues(alpha: 0.2),
                                        accent,
                                        accent.withValues(alpha: 0.2),
                                      ],
                                    ),
                                    borderRadius: BorderRadius.circular(99),
                                  ),
                                ),
                              ),
                            );
                          },
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _GlowBlob extends StatelessWidget {
  const _GlowBlob({required this.size, required this.color});

  final double size;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return IgnorePointer(
      child: Container(
        width: size,
        height: size,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          gradient: RadialGradient(
            colors: [color, color.withValues(alpha: 0)],
          ),
        ),
      ),
    );
  }
}
