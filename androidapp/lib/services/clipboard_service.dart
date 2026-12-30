import 'dart:convert';

import 'package:flutter/services.dart';

/// Minimal clipboard bridge for transaction SMS detection.
///
/// The native layer reads metadata first (no toast) and raw text only when
/// asked once per foreground open. Raw text is passed straight to JS and is
/// never stored or logged by Dart.
class ClipboardService {
  static const MethodChannel _channel = MethodChannel(
    'dev.pages.walletplanner/clipboard',
  );

  static void Function(String text)? onPasteSms;
  static bool _handlerReady = false;

  static void init({void Function(String text)? onPasteSms}) {
    ClipboardService.onPasteSms = onPasteSms;
    if (_handlerReady) return;
    _handlerReady = true;
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'onPasteSms') {
        final args = call.arguments;
        final text = args is Map ? (args['text'] ?? '').toString() : '';
        if (text.isNotEmpty) onPasteSmsCallback?.call(text);
        return true;
      }
      return null;
    });
  }

  static void Function(String text)? get onPasteSmsCallback => onPasteSms;

  static Map<String, dynamic> _decode(dynamic value) {
    if (value is Map) return Map<String, dynamic>.from(value);
    if (value is String && value.isNotEmpty) {
      try {
        final decoded = jsonDecode(value);
        if (decoded is Map) return Map<String, dynamic>.from(decoded);
      } catch (_) {
        return <String, dynamic>{};
      }
    }
    return <String, dynamic>{};
  }

  static Future<Map<String, dynamic>> checkClipMeta() async {
    try {
      return _decode(await _channel.invokeMethod<dynamic>('checkClipMeta'));
    } on PlatformException {
      return <String, dynamic>{};
    } on MissingPluginException {
      return <String, dynamic>{};
    }
  }

  static Future<Map<String, dynamic>> readClipText() async {
    try {
      return _decode(await _channel.invokeMethod<dynamic>('readClipText'));
    } on PlatformException {
      return <String, dynamic>{'ok': false, 'text': ''};
    } on MissingPluginException {
      return <String, dynamic>{'ok': false, 'text': ''};
    }
  }

  static Future<bool> clearClipboard() async {
    try {
      final result = await _channel.invokeMethod<dynamic>('clearClipboard');
      return result == true;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    }
  }

  static Future<bool> showPastePill({String label = ''}) async {
    try {
      final result = await _channel.invokeMethod<dynamic>('showPastePill', {
        'label': label,
      });
      return result == true;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    }
  }

  static Future<bool> hidePastePill() async {
    try {
      final result = await _channel.invokeMethod<dynamic>('hidePastePill');
      return result == true;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    }
  }
}
