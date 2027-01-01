import 'dart:io';

import 'package:flutter/services.dart';

/// Render report HTML to a real A4 PDF with the Android WebView print engine.
///
/// The engine uses the same print CSS as a desktop browser, so the file keeps
/// real text, A4 pages and page headers/footers on every page. Other platforms
/// return null and the web page keeps its own PDF fallback.
class PdfPrinterService {
  static const MethodChannel _channel = MethodChannel(
    'dev.pages.walletplanner/pdf',
  );

  static Future<Uint8List?> render(String html) async {
    if (!Platform.isAndroid) return null;
    if (html.trim().isEmpty) return null;
    try {
      final result = await _channel.invokeMethod<Uint8List>(
        'renderPdf',
        <String, dynamic>{'html': html},
      );
      if (result == null || result.isEmpty) return null;
      return result;
    } catch (_) {
      return null;
    }
  }
}
